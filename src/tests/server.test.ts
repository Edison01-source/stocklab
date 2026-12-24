import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { createStocklabServer } from '../server/server.ts';

class TestWsClient {
  private ws: WebSocket;
  private queue: Array<Record<string, unknown>> = [];
  private waiters: Array<(msg: Record<string, unknown>) => void> = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.addEventListener('message', (ev) => {
      const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
      const waiter = this.waiters.shift();
      if (waiter) {
        waiter(parsed);
      } else {
        this.queue.push(parsed);
      }
    });
  }

  public async waitOpen(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve(), { once: true });
      this.ws.addEventListener('error', (err) => reject(err), { once: true });
    });
  }

  public send(type: string, payload: Record<string, unknown> = {}): void {
    this.ws.send(JSON.stringify({ type, payload }));
  }

  public async nextMessage(predicate?: (m: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
    while (true) {
      const msg =
        this.queue.length > 0
          ? this.queue.shift()!
          : await new Promise<Record<string, unknown>>((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error('WebSocket message timeout')), 4000);
              this.waiters.push((m) => {
                clearTimeout(timer);
                resolve(m);
              });
            });
      if (!predicate || predicate(msg)) {
        return msg;
      }
    }
  }

  public close(): void {
    this.ws.close();
  }
}

describe('Live HTTP + WebSocket Multiplayer Integration', () => {
  it('supports 3-device multiplayer room, hides opponent coins over the wire, and reconnects cleanly', async () => {
    const app = createStocklabServer(0);
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    const c1 = new TestWsClient(wsUrl);
    const c2 = new TestWsClient(wsUrl);
    const c3 = new TestWsClient(wsUrl);

    try {
      // Verify HTTP health & metadata
      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);
      const metaRes = await fetch(`${baseUrl}/api/metadata`);
      assert.equal(metaRes.status, 200);

      await Promise.all([c1.waitOpen(), c2.waitOpen(), c3.waitOpen()]);

      // C1 creates room
      c1.send('create_room', { playerName: 'Raka' });
      const s1 = await c1.nextMessage((m) => m.type === 'session_joined');
      const roomCode = String(s1.roomCode);
      const p1Id = String(s1.playerId);
      const p1Token = String(s1.reconnectToken);
      assert.equal(roomCode.length, 4);

      // C2 & C3 join
      c2.send('join_room', { roomCode, playerName: 'Nadia' });
      const s2 = await c2.nextMessage((m) => m.type === 'session_joined');
      const p2Id = String(s2.playerId);

      c3.send('join_room', { roomCode, playerName: 'Bagas' });
      await c3.nextMessage((m) => m.type === 'session_joined');

      // Start game -> masuk Fase Pilih Kartu Urutan (1..3) dengan angka tersembunyi
      c1.send('start_game');
      const stOrder = (await c1.nextMessage(
        (m) => m.type === 'state_update' && (m.state as { phase: string }).phase === 'order_draw'
      )).state as {
        orderDrawSlots: Array<{ slotIndex: number; value: number | null }>;
      };
      assert.equal(stOrder.orderDrawSlots.length, 3);
      for (const slot of stOrder.orderDrawSlots) {
        assert.equal(slot.value, null, 'Angka kartu urutan wajib null sebelum semua memilih');
      }

      // Ketiga pemain memilih kartu urutan 0, 1, 2
      c1.send('pick_order_card', { slotIndex: 0 });
      c2.send('pick_order_card', { slotIndex: 1 });
      c3.send('pick_order_card', { slotIndex: 2 });

      const st1 = (await c1.nextMessage(
        (m) => m.type === 'state_update' && (m.state as { phase: string }).phase === 'bidding'
      )).state as {
        players: Array<{ id: string; coins: number | null }>;
        me: { coins: number };
      };

      // Verifikasi privasi koin over-the-wire: C1 lihat koinnya sendiri (15), koin C2 adalah null!
      assert.equal(st1.me.coins, 15);
      assert.equal(st1.players.find((p) => p.id === p1Id)?.coins, 15);
      assert.equal(st1.players.find((p) => p.id === p2Id)?.coins, null);

      // C1 disconnect lalu reconnect dengan token
      c1.close();
      const c1Re = new TestWsClient(wsUrl);
      await c1Re.waitOpen();
      c1Re.send('reconnect', {
        roomCode,
        playerId: p1Id,
        reconnectToken: p1Token,
      });
      const rejoined = await c1Re.nextMessage((m) => m.type === 'session_joined');
      assert.equal(rejoined.reconnected, true);
      c1Re.close();
    } finally {
      c1.close();
      c2.close();
      c3.close();
      await app.close();
    }
  });

  it('supports Public Spectator (strictly hiding coins) and authenticated Server Judge (full audit + live bids + upcoming economy)', async () => {
    const app = createStocklabServer(0, 'JURI99');
    await Promise.all([
      new Promise<void>((resolve) => app.publicServer.listen(0, '127.0.0.1', resolve)),
      new Promise<void>((resolve) => app.adminServer.listen(0, '127.0.0.1', resolve)),
    ]);
    const publicPort = (app.publicServer.address() as AddressInfo).port;
    const adminPort = (app.adminServer.address() as AddressInfo).port;
    assert.notEqual(publicPort, adminPort);
    const publicUrl = `http://127.0.0.1:${publicPort}`;
    const adminUrl = `http://127.0.0.1:${adminPort}`;
    const publicWsUrl = `ws://127.0.0.1:${publicPort}/ws`;
    const adminWsUrl = `ws://127.0.0.1:${adminPort}/ws`;

    const p1 = new TestWsClient(publicWsUrl);
    const p2 = new TestWsClient(publicWsUrl);
    const p3 = new TestWsClient(publicWsUrl);
    const pubSpec = new TestWsClient(publicWsUrl);
    const judgeSpec = new TestWsClient(adminWsUrl);

    try {
      // Verifikasi halaman /spectator di port Publik & /juri + /api/judge/verify di port Server
      const specPage = await fetch(`${publicUrl}/spectator`);
      assert.equal(specPage.status, 200);
      const juriPage = await fetch(`${adminUrl}/juri`);
      assert.equal(juriPage.status, 200);

      const badVerify = await (await fetch(`${adminUrl}/api/judge/verify?key=SALAH`)).json() as { valid: boolean };
      assert.equal(badVerify.valid, false);
      const okVerify = await (await fetch(`${adminUrl}/api/judge/verify?key=juri99`)).json() as { valid: boolean };
      assert.equal(okVerify.valid, true);

      await Promise.all([
        p1.waitOpen(),
        p2.waitOpen(),
        p3.waitOpen(),
        pubSpec.waitOpen(),
        judgeSpec.waitOpen(),
      ]);

      p1.send('create_room', { playerName: 'Andi' });
      const s1 = await p1.nextMessage((m) => m.type === 'session_joined');
      const roomCode = String(s1.roomCode);

      p2.send('join_room', { roomCode, playerName: 'Budi' });
      await p2.nextMessage((m) => m.type === 'session_joined');

      p3.send('join_room', { roomCode, playerName: 'Citra' });
      await p3.nextMessage((m) => m.type === 'session_joined');

      // Cek /api/rooms menampilkan room aktif
      const roomsRes = await (await fetch(`${publicUrl}/api/rooms`)).json() as {
        rooms: Array<{ roomCode: string; playerCount: number }>;
      };
      assert.equal(roomsRes.rooms.length, 1);
      assert.equal(roomsRes.rooms[0].roomCode, roomCode);

      // Mulai game -> Pilih Kartu Urutan (1..3) -> lanjut ke Fase Bidding
      p1.send('start_game');
      await p1.nextMessage(
        (m) => m.type === 'state_update' && (m.state as { phase: string }).phase === 'order_draw'
      );
      p1.send('pick_order_card', { slotIndex: 0 });
      p2.send('pick_order_card', { slotIndex: 1 });
      p3.send('pick_order_card', { slotIndex: 2 });

      await p1.nextMessage(
        (m) => m.type === 'state_update' && (m.state as { phase: string }).phase === 'bidding'
      );

      // P1 masukkan bid rahasia 4 koin (P2 & P3 belum bid)
      p1.send('submit_bid', { amount: 4 });
      await p1.nextMessage((m) => m.type === 'state_update');

      // 1a) Penonton Publik mencoba kirim judgeKey di port Publik -> wajib ditolak di level port!
      pubSpec.send('watch_room', { roomCode, judgeKey: 'JURI99' });
      const portErrMsg = await pubSpec.nextMessage((m) => m.type === 'error');
      assert.match(String(portErrMsg.message), /dinonaktifkan di port Pemain/);

      // 1b) Klien di port Server memakai kode juri salah -> wajib ditolak!
      judgeSpec.send('watch_room', { roomCode, judgeKey: 'WRONG1' });
      const errMsg = await judgeSpec.nextMessage((m) => m.type === 'error');
      assert.match(String(errMsg.message), /Kode Akses Juri tidak valid/);

      // 2) Penonton Publik masuk tanpa judgeKey -> koin & bid tetap RAHASIA!
      pubSpec.send('watch_room', { roomCode });
      const joinedPub = await pubSpec.nextMessage((m) => m.type === 'spectator_joined');
      assert.equal(joinedPub.mode, 'public');

      const pubStateMsg = await pubSpec.nextMessage((m) => m.type === 'state_update');
      const pubState = pubStateMsg.state as {
        players: Array<{ coins: number | null }>;
        isJudgeView?: boolean;
        judgeData?: unknown;
        spectatorCount: number;
      };
      assert.equal(pubState.isJudgeView, undefined);
      assert.equal(pubState.judgeData, undefined);
      assert.equal(pubState.spectatorCount, 1);
      for (const pl of pubState.players) {
        assert.equal(pl.coins, null, 'Penonton publik tidak boleh menerima koin pemain');
      }

      // Penonton publik dilarang memakai kontrol juri
      pubSpec.send('judge_advance_economy');
      const forbiddenMsg = await pubSpec.nextMessage((m) => m.type === 'error');
      assert.match(String(forbiddenMsg.message), /Hanya Juri terverifikasi/);

      // 3) Juri Lomba masuk lewat port Server dengan Kode Akses Juri yang benar -> dapat audit lengkap!
      judgeSpec.send('watch_room', { roomCode, judgeKey: 'JURI99' });
      const joinedJudge = await judgeSpec.nextMessage((m) => m.type === 'spectator_joined');
      assert.equal(joinedJudge.mode, 'judge');

      const judgeStateMsg = await judgeSpec.nextMessage((m) => m.type === 'state_update');
      const judgeState = judgeStateMsg.state as {
        isJudgeView: boolean;
        spectatorCount: number;
        judgeData: {
          playersAudit: Array<{ name: string; coins: number; currentBid: number | null; estimatedNetWorth: number }>;
          upcomingEconomyCards: Array<{ sector: string }>;
        };
      };
      assert.equal(judgeState.isJudgeView, true);
      assert.equal(judgeState.spectatorCount, 2);
      const andiAudit = judgeState.judgeData.playersAudit.find((a) => a.name === 'Andi')!;
      assert.equal(andiAudit.coins, 15);
      assert.equal(andiAudit.currentBid, 4, 'Juri melihat bid rahasia Andi sebelum dibuka');
      assert.equal(andiAudit.estimatedNetWorth, 15);
      assert.equal(judgeState.judgeData.upcomingEconomyCards.length, 4);
    } finally {
      p1.close();
      p2.close();
      p3.close();
      pubSpec.close();
      judgeSpec.close();
      await app.close();
    }
  });

  it('allows room creator to be non-playing Host & Judge (hostOnly) with full Judge view while 3-5 players play privately', async () => {
    const app = createStocklabServer(0);
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as AddressInfo).port;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    const host = new TestWsClient(wsUrl);
    const p1 = new TestWsClient(wsUrl);
    const p2 = new TestWsClient(wsUrl);
    const p3 = new TestWsClient(wsUrl);

    try {
      await Promise.all([host.waitOpen(), p1.waitOpen(), p2.waitOpen(), p3.waitOpen()]);

      // Buat room sebagai Juri / Host Saja (tidak ikut bermain)
      host.send('create_room', { playerName: 'Panitia', hostOnly: true });
      const hSession = await host.nextMessage((m) => m.type === 'session_joined');
      assert.equal(hSession.isHostOnly, true);
      const roomCode = String(hSession.roomCode);
      const hostId = String(hSession.playerId);
      const hostToken = String(hSession.reconnectToken);

      const hLobby = (await host.nextMessage((m) => m.type === 'state_update')).state as {
        hostIsPlaying: boolean;
        isHostViewer: boolean;
        players: unknown[];
      };
      assert.equal(hLobby.hostIsPlaying, false);
      assert.equal(hLobby.isHostViewer, true);
      assert.equal(hLobby.players.length, 0, 'Host-only tidak menempati kursi pemain');

      // 3 pemain nyata bergabung
      p1.send('join_room', { roomCode, playerName: 'Peserta1' });
      await p1.nextMessage((m) => m.type === 'session_joined');
      p2.send('join_room', { roomCode, playerName: 'Peserta2' });
      await p2.nextMessage((m) => m.type === 'session_joined');
      p3.send('join_room', { roomCode, playerName: 'Peserta3' });
      await p3.nextMessage((m) => m.type === 'session_joined');

      // Host-only memulai game
      host.send('start_game');
      const hostOrderState = (await host.nextMessage(
        (m) => m.type === 'state_update' && (m.state as { phase: string }).phase === 'order_draw'
      )).state as {
        isJudgeView: boolean;
        isHostViewer: boolean;
        judgeData: { orderDrawValues: Array<{ value: number }> };
      };
      assert.equal(hostOrderState.isJudgeView, true);
      assert.equal(hostOrderState.isHostViewer, true);
      assert.equal(hostOrderState.judgeData.orderDrawValues.length, 3);

      // Host-only dilarang ikut memilih kartu urutan sebagai pemain
      host.send('pick_order_card', { slotIndex: 0 });
      const err = await host.nextMessage((m) => m.type === 'error');
      assert.match(String(err.message), /hanya tersedia untuk pemain/);

      // Ketiga pemain memilih kartu urutan -> lanjut Bidding
      p1.send('pick_order_card', { slotIndex: 0 });
      p2.send('pick_order_card', { slotIndex: 1 });
      p3.send('pick_order_card', { slotIndex: 2 });

      const p1BidState = (await p1.nextMessage(
        (m) => m.type === 'state_update' && (m.state as { phase: string }).phase === 'bidding'
      )).state as {
        isJudgeView?: boolean;
        players: Array<{ name: string; coins: number | null }>;
      };
      assert.equal(p1BidState.isJudgeView, undefined);
      assert.equal(
        p1BidState.players.find((p) => p.name === 'Peserta2')?.coins,
        null,
        'Pemain tetap tidak bisa melihat koin lawan'
      );

      // Host-only disconnect & reconnect tetap kembali sebagai Host & Juri
      host.close();
      const hostRe = new TestWsClient(wsUrl);
      await hostRe.waitOpen();
      hostRe.send('reconnect', {
        roomCode,
        playerId: hostId,
        reconnectToken: hostToken,
      });
      const rejoined = await hostRe.nextMessage((m) => m.type === 'session_joined');
      assert.equal(rejoined.reconnected, true);
      assert.equal(rejoined.isHostOnly, true);
      hostRe.close();
    } finally {
      host.close();
      p1.close();
      p2.close();
      p3.close();
      await app.close();
    }
  });

  it('enforces server-authoritative phase timers, Blitz preset, pause/resume, auto-save on Action timeout, and 5s Economy read-lock', async () => {
    // Skala waktu 0.03x agar 5 dtk -> 150ms, 7 dtk -> 210ms, 20 dtk -> 600ms (cepat untuk CI/test)
    const app = createStocklabServer(0, 'JURI88', { timerScale: 0.03 });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as AddressInfo).port;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    const p1 = new TestWsClient(wsUrl);
    const p2 = new TestWsClient(wsUrl);
    const p3 = new TestWsClient(wsUrl);

    try {
      await Promise.all([p1.waitOpen(), p2.waitOpen(), p3.waitOpen()]);

      p1.send('create_room', { playerName: 'HostA' });
      const s1 = await p1.nextMessage((m) => m.type === 'session_joined');
      const roomCode = String(s1.roomCode);

      p2.send('join_room', { roomCode, playerName: 'PemainB' });
      await p2.nextMessage((m) => m.type === 'session_joined');
      p3.send('join_room', { roomCode, playerName: 'PemainC' });
      await p3.nextMessage((m) => m.type === 'session_joined');

      // Pemain non-Host dilarang mengubah preset timer
      p2.send('update_timer_config', { preset: 'blitz' });
      const denyMsg = await p2.nextMessage((m) => m.type === 'error');
      assert.match(String(denyMsg.message), /hanya dapat dilakukan oleh Host/);

      // Host memilih preset Blitz (5 / 7 / 5 / 20 dtk)
      p1.send('update_timer_config', { preset: 'blitz' });
      const blitzLobby = (await p1.nextMessage(
        (m) =>
          m.type === 'state_update' &&
          (m.state as { timerConfig: { preset: string } }).timerConfig.preset === 'blitz'
      )).state as {
        timerConfig: {
          preset: string;
          biddingSec: number;
          actionSec: number;
          sellSec: number;
          economySec: number;
          economyReadLockSec: number;
        };
      };
      assert.equal(blitzLobby.timerConfig.biddingSec, 5);
      assert.equal(blitzLobby.timerConfig.actionSec, 7);
      assert.equal(blitzLobby.timerConfig.sellSec, 5);
      assert.equal(blitzLobby.timerConfig.economySec, 20);
      assert.equal(blitzLobby.timerConfig.economyReadLockSec, 5);

      // Mulai game -> biarkan order_draw & bidding habis waktunya secara otomatis!
      p1.send('start_game');

      const actionState = (await p1.nextMessage(
        (m) =>
          m.type === 'state_update' &&
          (m.state as { phase: string }).phase === 'action'
      )).state as {
        phase: string;
        marketCards: Array<{ id: string }>;
        timer: { active: boolean; paused: boolean; remainingMs: number };
      };
      assert.equal(actionState.phase, 'action');
      assert.equal(actionState.timer.active, true);
      assert.equal(actionState.marketCards.length, 6);

      // Host menjeda timer saat Fase Aksi -> tidak boleh auto-timeout selama dijeda
      p1.send('pause_timer');
      const pausedState = (await p1.nextMessage(
        (m) =>
          m.type === 'state_update' &&
          Boolean((m.state as { timer?: { paused?: boolean } }).timer?.paused)
      )).state as { marketCards: Array<{ id: string }>; timer: { paused: boolean } };
      assert.equal(pausedState.timer.paused, true);
      const cardsWhenPaused = pausedState.marketCards.length;

      // Tunggu melebihi 1x durasi aksi (210ms -> tunggu 300ms) sambil dijeda: kartu tidak berkurang!
      await new Promise((r) => setTimeout(r, 300));
      p1.send('resume_timer');
      const resumedState = (await p1.nextMessage(
        (m) =>
          m.type === 'state_update' &&
          (m.state as { timer?: { paused?: boolean } }).timer?.paused === false
      )).state as { marketCards: Array<{ id: string }> };
      assert.equal(
        resumedState.marketCards.length,
        cardsWhenPaused,
        'Selama timer dijeda, giliran aksi tidak boleh otomatis habis'
      );

      // Biarkan seluruh giliran Aksi & Fase Jual habis waktunya otomatis hingga masuk Fase Ekonomi!
      const econState = (await p1.nextMessage(
        (m) =>
          m.type === 'state_update' &&
          (m.state as { phase: string }).phase === 'economy'
      )).state as {
        phase: string;
        week: number;
        timer: { active: boolean; readLockRemainingMs: number };
      };
      assert.equal(econState.phase, 'economy');
      assert.equal(econState.week, 1);
      assert.ok(
        econState.timer.readLockRemainingMs > 0,
        'Fase Ekonomi wajib memulai kunci baca 5 detik awal'
      );

      // Segera klik Lanjut selama masih dalam kunci baca 5 detik -> wajib ditolak server!
      p1.send('confirm_economy', { forceByHost: true });
      const lockErr = await p1.nextMessage((m) => m.type === 'error');
      assert.match(String(lockErr.message), /membaca efek 4 kartu ekonomi/);

      // Biarkan sisa timer 20 detik Fase Ekonomi habis -> otomatis masuk Minggu 2 Bidding!
      const week2State = (await p1.nextMessage(
        (m) =>
          m.type === 'state_update' &&
          (m.state as { week: number; phase: string }).week === 2 &&
          (m.state as { phase: string }).phase === 'bidding'
      )).state as { week: number; phase: string };
      assert.equal(week2State.week, 2);
      assert.equal(week2State.phase, 'bidding');
    } finally {
      p1.close();
      p2.close();
      p3.close();
      await app.close();
    }
  });

  it('transfers Host and cleans up room cleanly when players leave after game_over', async () => {
    const app = createStocklabServer(0, 'JURI77', { timerScale: 0.01 });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = (app.server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    const p1 = new TestWsClient(wsUrl);
    const p2 = new TestWsClient(wsUrl);
    const p3 = new TestWsClient(wsUrl);

    try {
      await Promise.all([p1.waitOpen(), p2.waitOpen(), p3.waitOpen()]);

      p1.send('create_room', { playerName: 'Host1' });
      const s1 = await p1.nextMessage((m) => m.type === 'session_joined');
      const roomCode = String(s1.roomCode);

      p2.send('join_room', { roomCode, playerName: 'Pemain2' });
      const s2 = await p2.nextMessage((m) => m.type === 'session_joined');
      const p2Id = String(s2.playerId);

      p3.send('join_room', { roomCode, playerName: 'Pemain3' });
      await p3.nextMessage((m) => m.type === 'session_joined');

      // Gunakan preset custom sangat cepat agar 6 minggu selesai otomatis lewat timer
      p1.send('update_timer_config', {
        preset: 'custom',
        orderDrawSec: 3,
        biddingSec: 3,
        actionSec: 3,
        sellSec: 3,
        economySec: 5,
        economyReadLockSec: 0,
      });
      await p1.nextMessage(
        (m) =>
          m.type === 'state_update' &&
          (m.state as { timerConfig: { preset: string } }).timerConfig.preset === 'custom'
      );

      p1.send('start_game');

      const gameOverState = (await p2.nextMessage(
        (m) =>
          m.type === 'state_update' &&
          (m.state as { phase: string }).phase === 'game_over'
      )).state as { finalStandings: Array<{ rank: number }> };
      assert.equal(gameOverState.finalStandings.length, 3);
      assert.deepEqual(
        gameOverState.finalStandings.map((r) => r.rank),
        [1, 2, 3]
      );

      // Host keluar setelah game selesai -> hak Host berpindah ke Pemain2
      p1.send('leave_room');
      const afterHostLeave = (await p2.nextMessage(
        (m) =>
          m.type === 'state_update' &&
          (m.state as { hostId: string }).hostId === p2Id
      )).state as { hostId: string };
      assert.equal(afterHostLeave.hostId, p2Id);

      // Semua pemain tersisa keluar -> room selesai otomatis dibersihkan dari /api/rooms
      p2.send('leave_room');
      p3.send('leave_room');
      await new Promise((r) => setTimeout(r, 80));

      const roomsAfter = (await (await fetch(`${baseUrl}/api/rooms`)).json()) as {
        rooms: unknown[];
      };
      assert.equal(roomsAfter.rooms.length, 0);
    } finally {
      p1.close();
      p2.close();
      p3.close();
      await app.close();
    }
  });

  it('manages multi-table Tournament Bracket Maker (12 players -> 3 tables -> wildcard + table winners -> Grand Final with live rooms)', async () => {
    const app = createStocklabServer(0, 'PANITIA1', { timerScale: 0.01 });
    await new Promise<void>((resolve) => app.adminServer.listen(0, '127.0.0.1', resolve));
    const port = (app.adminServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Verifikasi halaman /turnamen bisa diakses
      const pageRes = await fetch(`${baseUrl}/turnamen`);
      assert.equal(pageRes.status, 200);

      // Verifikasi struktur bracket seimbang 3–5 pemain/meja untuk berbagai jumlah peserta (3..48)
      const { planTournamentStructure } = await import('../server/tournamentManager.ts');
      for (const n of [3, 5, 6, 7, 9, 12, 15, 16, 20, 24, 30, 48]) {
        const plan = planTournamentStructure(n, 4, 4);
        assert.ok(plan.length >= 1);
        assert.equal(plan[plan.length - 1].isFinal, true);
        assert.equal(plan[plan.length - 1].tableSizes.length, 1);
        for (const r of plan) {
          for (const sz of r.tableSizes) {
            assert.ok(sz >= 3 && sz <= 5, `Ukuran meja (${sz}) harus 3–5 untuk N=${n}`);
          }
        }
      }

      // Tanpa judgeKey -> buat turnamen wajib ditolak (401)
      const unauth = await fetch(`${baseUrl}/api/tournaments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Illegal', participants: ['A', 'B', 'C'] }),
      });
      assert.equal(unauth.status, 401);

      // Buat turnamen 12 peserta (3 meja × 4 -> Grand Final 4 pemain: 3 juara meja + 1 wildcard!)
      const participants = Array.from({ length: 12 }, (_, i) => `Peserta${i + 1}`);
      const createRes = await fetch(`${baseUrl}/api/tournaments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-judge-key': 'PANITIA1',
        },
        body: JSON.stringify({
          name: 'Stocklab Cup 2026',
          participants,
          preferredTableSize: 4,
          finalTableSize: 4,
          timerConfig: { preset: 'blitz' },
          shuffleParticipants: false,
        }),
      });
      assert.equal(createRes.status, 201);
      const { tournament: t0 } = (await createRes.json()) as {
        tournament: {
          code: string;
          rounds: Array<{
            roundIndex: number;
            name: string;
            targetAdvancers: number;
            wildcardsCount: number;
            tables: Array<{ id: string; assignedPlayers: string[]; roomCode: string | null }>;
          }>;
        };
      };
      assert.equal(t0.rounds.length, 2);
      assert.equal(t0.rounds[0].name, 'Babak Penyisihan');
      assert.equal(t0.rounds[0].tables.length, 3);
      assert.equal(t0.rounds[0].targetAdvancers, 4);
      assert.equal(t0.rounds[0].wildcardsCount, 1);
      assert.equal(t0.rounds[1].name, 'Grand Final');

      // Spawn seluruh 3 room Babak Penyisihan serentak!
      const spawnRes = await fetch(
        `${baseUrl}/api/tournaments/${t0.code}/rounds/0/spawn-rooms`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-judge-key': 'PANITIA1' },
          body: '{}',
        }
      );
      assert.equal(spawnRes.status, 200);
      const { tournament: tSpawned } = (await spawnRes.json()) as {
        tournament: {
          rounds: Array<{ tables: Array<{ id: string; roomCode: string | null; status: string }> }>;
        };
      };
      for (const tbl of tSpawned.rounds[0].tables) {
        assert.ok(tbl.roomCode && tbl.roomCode.length === 4, 'Setiap meja punya kode room nyata');
        assert.equal(tbl.status, 'lobby');
      }

      // Isi Bot di Meja 1 & mulai untuk membuktikan integrasi room live nyata
      const fillRes = await fetch(
        `${baseUrl}/api/tournaments/${t0.code}/tables/r0_t1/fill-bots`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-judge-key': 'PANITIA1' },
          body: '{}',
        }
      );
      assert.equal(fillRes.status, 200);
      const startAllRes = await fetch(
        `${baseUrl}/api/tournaments/${t0.code}/rounds/0/start-all`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-judge-key': 'PANITIA1' },
          body: '{}',
        }
      );
      const startAllJson = (await startAllRes.json()) as { startedCount: number };
      assert.equal(startAllJson.startedCount, 1, 'Meja 1 siap dimulai, Meja 2-3 masih menunggu');

      // Catat hasil akhir seluruh 3 meja Babak Penyisihan (Meja 2 runner-up skor 42 harus jadi Wildcard!)
      const manualResults = [
        {
          tableId: 'r0_t1',
          entries: [
            { playerName: 'Peserta1', score: 45 },
            { playerName: 'Peserta2', score: 30 },
            { playerName: 'Peserta3', score: 20 },
            { playerName: 'Peserta4', score: 15 },
          ],
        },
        {
          tableId: 'r0_t2',
          entries: [
            { playerName: 'Peserta5', score: 50 },
            { playerName: 'Peserta6', score: 42 }, // Wildcard tertinggi!
            { playerName: 'Peserta7', score: 18 },
            { playerName: 'Peserta8', score: 12 },
          ],
        },
        {
          tableId: 'r0_t3',
          entries: [
            { playerName: 'Peserta9', score: 40 },
            { playerName: 'Peserta10', score: 31 },
            { playerName: 'Peserta11', score: 22 },
            { playerName: 'Peserta12', score: 10 },
          ],
        },
      ];
      for (const mr of manualResults) {
        const res = await fetch(
          `${baseUrl}/api/tournaments/${t0.code}/tables/${mr.tableId}/result`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-judge-key': 'PANITIA1' },
            body: JSON.stringify({ entries: mr.entries }),
          }
        );
        assert.equal(res.status, 200);
      }

      // Advance ke Grand Final -> wajib meloloskan Peserta1, Peserta5, Peserta9 + Wildcard Peserta6!
      const advRes = await fetch(
        `${baseUrl}/api/tournaments/${t0.code}/rounds/0/advance`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-judge-key': 'PANITIA1' },
          body: '{}',
        }
      );
      assert.equal(advRes.status, 200);
      const { tournament: tFinalReady } = (await advRes.json()) as {
        tournament: {
          currentRoundIndex: number;
          rounds: Array<{ tables: Array<{ id: string; assignedPlayers: string[] }> }>;
        };
      };
      assert.equal(tFinalReady.currentRoundIndex, 1);
      const finalists = [...tFinalReady.rounds[1].tables[0].assignedPlayers].sort();
      assert.deepEqual(finalists, ['Peserta1', 'Peserta5', 'Peserta6', 'Peserta9']);

      // Catat hasil Grand Final -> turnamen selesai dengan Podium 1-3!
      const finalRes = await fetch(
        `${baseUrl}/api/tournaments/${t0.code}/tables/r1_t1/result`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-judge-key': 'PANITIA1' },
          body: JSON.stringify({
            entries: [
              { playerName: 'Peserta6', score: 62 },
              { playerName: 'Peserta5', score: 54 },
              { playerName: 'Peserta1', score: 47 },
              { playerName: 'Peserta9', score: 33 },
            ],
          }),
        }
      );
      assert.equal(finalRes.status, 200);
      const { tournament: tDone } = (await finalRes.json()) as {
        tournament: {
          status: string;
          champion: { playerName: string; score: number };
          podium: Array<{ rank: number; playerName: string }>;
        };
      };
      assert.equal(tDone.status, 'completed');
      assert.equal(tDone.champion.playerName, 'Peserta6');
      assert.equal(tDone.podium.length, 3);
      assert.deepEqual(
        tDone.podium.map((p) => p.playerName),
        ['Peserta6', 'Peserta5', 'Peserta1']
      );
    } finally {
      await app.close();
    }
  });

  it('serves all visual card illustrations (.webp), sector/UI SVG icons, and FX/SFX modules with HTTP 200 and proper MIME types', async () => {
    const app = createStocklabServer(0);
    await Promise.all([
      new Promise<void>((resolve) => app.publicServer.listen(0, '127.0.0.1', resolve)),
      new Promise<void>((resolve) => app.adminServer.listen(0, '127.0.0.1', resolve)),
    ]);
    const publicPort = (app.publicServer.address() as AddressInfo).port;
    const adminPort = (app.adminServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${publicPort}`;
    const adminUrl = `http://127.0.0.1:${adminPort}`;

    try {
      const cardAssets = [
        '/assets/cards/info_bursa.webp',
        '/assets/cards/rumor.webp',
        '/assets/cards/quickbuy.webp',
        '/assets/cards/trading_fee.webp',
        '/assets/cards/akuisisi.webp',
        '/assets/cards/card_back.webp',
        '/assets/cards/eco_merah.webp',
        '/assets/cards/eco_hijau.webp',
        '/assets/cards/eco_biru.webp',
        '/assets/cards/eco_ungu.webp',
      ];
      for (const assetPath of cardAssets) {
        const res = await fetch(`${baseUrl}${assetPath}`);
        assert.equal(res.status, 200, `Expected HTTP 200 for ${assetPath}`);
        assert.equal(res.headers.get('content-type'), 'image/webp');
        assert.equal(res.headers.get('cache-control'), 'public, max-age=86400');
        const buf = Buffer.from(await res.arrayBuffer());
        assert.ok(buf.length > 5000, `Expected non-trivial WebP payload for ${assetPath}`);
        assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP');
      }

      const iconAssets = [
        '/assets/icons/keuangan.svg',
        '/assets/icons/konsumer.svg',
        '/assets/icons/agrikultur.svg',
        '/assets/icons/tambang.svg',
        '/assets/icons/reksadana.svg',
        '/assets/icons/coin.svg',
        '/assets/icons/crash.svg',
        '/assets/icons/split.svg',
        '/assets/icons/trophy.svg',
        '/assets/icons/sound_on.svg',
        '/assets/icons/sound_off.svg',
        '/assets/coins/coin_1.svg',
        '/assets/coins/coin_2.svg',
        '/assets/coins/coin_5.svg',
        '/assets/coins/coin_10.svg',
        '/assets/coins/coin_20.svg',
        '/assets/coins/coin_50.svg',
        '/assets/cards/card_back_economy.svg',
        '/assets/cards/card_back_action.svg',
      ];
      for (const iconPath of iconAssets) {
        const res = await fetch(`${baseUrl}${iconPath}`);
        assert.equal(res.status, 200, `Expected HTTP 200 for ${iconPath}`);
        assert.equal(res.headers.get('content-type'), 'image/svg+xml');
        const text = await res.text();
        assert.ok(text.includes('<svg'), `Expected <svg> markup for ${iconPath}`);
      }

      for (const scriptPath of [
        '/js/fx.js',
        '/js/sfx.js',
        '/js/economyPlayback.js',
        '/js/tabletop.js',
        '/js/tabletopFx.js',
      ]) {
        const res = await fetch(`${baseUrl}${scriptPath}`);
        assert.equal(res.status, 200, `Expected HTTP 200 for ${scriptPath}`);
        assert.match(res.headers.get('content-type') ?? '', /application\/javascript/);
      }

      const dashScriptRes = await fetch(`${adminUrl}/js/tournamentDashboard.js`);
      assert.equal(dashScriptRes.status, 200);
      assert.match(dashScriptRes.headers.get('content-type') ?? '', /application\/javascript/);
    } finally {
      await app.close();
    }
  });

  it('streams live Full Table Dashboard & Leaderboard updates over WebSocket with strict Public coin privacy vs Judge live Net Worth audit', async () => {
    const app = createStocklabServer(0, 'DASH88');
    await new Promise<void>((resolve) => app.adminServer.listen(0, '127.0.0.1', resolve));
    const port = (app.adminServer.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    const pubWs = new TestWsClient(wsUrl);
    const judgeWs = new TestWsClient(wsUrl);
    const badWs = new TestWsClient(wsUrl);

    try {
      const participants = Array.from({ length: 12 }, (_, i) => `Tim${i + 1}`);
      const createRes = await fetch(`${baseUrl}/api/tournaments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-judge-key': 'DASH88' },
        body: JSON.stringify({
          name: 'Dashboard Live Cup',
          participants,
          preferredTableSize: 4,
          finalTableSize: 4,
          shuffleParticipants: false,
        }),
      });
      assert.equal(createRes.status, 201);
      const { tournament: created } = (await createRes.json()) as {
        tournament: { code: string };
      };
      const code = created.code;

      // Spawn semua 3 room dan isi + mulai Meja 1 & Meja 2
      assert.equal(
        (
          await fetch(`${baseUrl}/api/tournaments/${code}/rounds/0/spawn-rooms`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-judge-key': 'DASH88' },
            body: '{}',
          })
        ).status,
        200
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/tournaments/${code}/tables/r0_t1/fill-bots`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-judge-key': 'DASH88' },
            body: '{}',
          })
        ).status,
        200
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/tournaments/${code}/tables/r0_t2/fill-bots`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-judge-key': 'DASH88' },
            body: '{}',
          })
        ).status,
        200
      );
      assert.equal(
        (
          await fetch(`${baseUrl}/api/tournaments/${code}/rounds/0/start-all`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-judge-key': 'DASH88' },
            body: '{}',
          })
        ).status,
        200
      );

      await Promise.all([pubWs.waitOpen(), judgeWs.waitOpen(), badWs.waitOpen()]);

      // 1. Kode juri salah pada watch_tournament wajib ditolak
      badWs.send('watch_tournament', { tournamentCode: code, judgeKey: 'SALAH99' });
      const errMsg = await badWs.nextMessage((m) => m.type === 'error');
      assert.match(String(errMsg.message), /Kode Akses Juri tidak valid/);

      // 2. Penonton Publik subscribe -> menerima live dashboard TANPA membocorkan koin meja yang bermain
      pubWs.send('watch_tournament', { tournamentCode: code });
      const pubWatched = await pubWs.nextMessage((m) => m.type === 'tournament_watched');
      assert.equal(pubWatched.mode, 'public');
      const pubUpdate = (await pubWs.nextMessage((m) => m.type === 'tournament_update'))
        .tournament as {
        isJudgeView: boolean;
        dashboardStats: { playingTables: number; lobbyTables: number; totalTables: number };
        rounds: Array<{
          tables: Array<{
            id: string;
            status: string;
            liveSectors: Array<{ sector: string; price: number }>;
            liveReksadanaPrice: number;
            livePlayers: Array<{
              playerName: string;
              coins: number | null;
              currentBid: number | null;
              liveNetWorth: number | null;
              rankMetricMode: string;
            }>;
          }>;
        }>;
        liveLeaderboard: Array<{
          overallRank: number;
          tableId: string;
          score: number | null;
          cashCoins: number | null;
          metricMode: string;
        }>;
      };

      assert.equal(pubUpdate.isJudgeView, false);
      assert.equal(pubUpdate.dashboardStats.totalTables, 3);
      assert.equal(pubUpdate.dashboardStats.playingTables, 2);
      assert.equal(pubUpdate.dashboardStats.lobbyTables, 1);

      const pubTable1 = pubUpdate.rounds[0].tables.find((tb) => tb.id === 'r0_t1')!;
      assert.equal(pubTable1.status, 'playing');
      assert.equal(pubTable1.liveSectors.length, 4);
      assert.equal(typeof pubTable1.liveReksadanaPrice, 'number');
      for (const lp of pubTable1.livePlayers) {
        assert.equal(lp.coins, null, 'Mode Publik tidak boleh menerima koin pemain saat meja bermain');
        assert.equal(lp.currentBid, null);
        assert.equal(lp.liveNetWorth, null);
        assert.equal(lp.rankMetricMode, 'public_portfolio');
      }
      for (const lbRow of pubUpdate.liveLeaderboard.filter((r) => r.tableId === 'r0_t1')) {
        assert.equal(lbRow.score, null);
        assert.equal(lbRow.cashCoins, null);
        assert.equal(lbRow.metricMode, 'public_portfolio');
      }

      // Verifikasi endpoint HTTP GET tanpa judge key juga menyembunyikan koin
      const httpPub = (await (await fetch(`${baseUrl}/api/tournaments/${code}`)).json()) as {
        tournament: { isJudgeView: boolean; liveLeaderboard: Array<{ tableId: string; cashCoins: number | null }> };
      };
      assert.equal(httpPub.tournament.isJudgeView, false);
      for (const row of httpPub.tournament.liveLeaderboard.filter((r) => r.tableId === 'r0_t1')) {
        assert.equal(row.cashCoins, null);
      }

      // 3. Panitia/Juri subscribe -> mendapat live Net Worth, koin asli, dan proyeksi lolos (termasuk Wildcard)
      judgeWs.send('watch_tournament', { tournamentCode: code, judgeKey: 'DASH88' });
      const judgeWatched = await judgeWs.nextMessage((m) => m.type === 'tournament_watched');
      assert.equal(judgeWatched.mode, 'judge');
      const judgeUpdate = (await judgeWs.nextMessage((m) => m.type === 'tournament_update'))
        .tournament as {
        isJudgeView: boolean;
        liveLeaderboard: Array<{
          tableId: string;
          score: number | null;
          cashCoins: number | null;
          metricMode: string;
          projectedQualified: boolean;
        }>;
      };
      assert.equal(judgeUpdate.isJudgeView, true);
      const judgePlayingRows = judgeUpdate.liveLeaderboard.filter((r) => r.tableId === 'r0_t1');
      assert.equal(judgePlayingRows.length, 4);
      for (const row of judgePlayingRows) {
        assert.equal(row.metricMode, 'live_net_worth');
        assert.equal(typeof row.score, 'number');
        assert.equal(typeof row.cashCoins, 'number');
      }
      assert.ok(
        judgeUpdate.liveLeaderboard.some((r) => r.projectedQualified),
        'Mode Juri wajib menghitung proyeksi zona lolos secara live'
      );

      // 4. Catat hasil Meja 3 -> kedua subscriber (Publik & Juri) langsung menerima push live update via WS!
      const manualRes = await fetch(`${baseUrl}/api/tournaments/${code}/tables/r0_t3/result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-judge-key': 'DASH88' },
        body: JSON.stringify({
          entries: [
            { playerName: 'Tim9', score: 52 },
            { playerName: 'Tim10', score: 37 },
            { playerName: 'Tim11', score: 25 },
            { playerName: 'Tim12', score: 18 },
          ],
        }),
      });
      assert.equal(manualRes.status, 200);

      // Penonton Publik otomatis menerima push dengan Tim9 (#1, skor resmi 52) di puncak leaderboard,
      // sementara pemain Meja 1 (masih playing) tetap coins: null!
      const livePubPush = (
        await pubWs.nextMessage(
          (m) =>
            m.type === 'tournament_update' &&
            ((m.tournament as { dashboardStats?: { finishedTables?: number } }).dashboardStats
              ?.finishedTables ?? 0) === 1
        )
      ).tournament as {
        liveLeaderboard: Array<{
          overallRank: number;
          playerName: string;
          tableId: string;
          score: number | null;
          cashCoins: number | null;
          metricMode: string;
        }>;
      };
      assert.equal(livePubPush.liveLeaderboard[0].playerName, 'Tim9');
      assert.equal(livePubPush.liveLeaderboard[0].score, 52);
      assert.equal(livePubPush.liveLeaderboard[0].metricMode, 'final');
      for (const r of livePubPush.liveLeaderboard.filter((x) => x.tableId === 'r0_t1')) {
        assert.equal(r.cashCoins, null);
      }

      // Juri juga menerima push live yang sama dengan skor akhir Tim9 = 52 di peringkat #1
      const liveJudgePush = (
        await judgeWs.nextMessage(
          (m) =>
            m.type === 'tournament_update' &&
            ((m.tournament as { dashboardStats?: { finishedTables?: number } }).dashboardStats
              ?.finishedTables ?? 0) === 1
        )
      ).tournament as {
        liveLeaderboard: Array<{ playerName: string; score: number | null }>;
      };
      assert.equal(liveJudgePush.liveLeaderboard[0].playerName, 'Tim9');
      assert.equal(liveJudgePush.liveLeaderboard[0].score, 52);
    } finally {
      pubWs.close();
      judgeWs.close();
      badWs.close();
      await app.close();
    }
  });

  it('supports 100-player tournament (20 tables), 20 official supervisor seats (P01-P20), incident reporting, and 1 public-safe Zoom/YouTube broadcast feed', async () => {
    const app = createStocklabServer(0, 'LOMBA100');
    await new Promise<void>((resolve) => app.adminServer.listen(0, '127.0.0.1', () => resolve()));
    const address = app.adminServer.address();
    assert.ok(address && typeof address === 'object');
    const port = address.port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    const supervisorClients: TestWsClient[] = [];
    const broadcastWs = new TestWsClient(wsUrl);
    await broadcastWs.waitOpen();

    try {
      // 1. Cek halaman /pengawas, /broadcast, dan /api/telemetry HTTP 200
      const [pengawasPage, broadcastPage, supJs, bcJs] = await Promise.all([
        fetch(`${baseUrl}/pengawas`),
        fetch(`${baseUrl}/broadcast`),
        fetch(`${baseUrl}/js/supervisors.js`),
        fetch(`${baseUrl}/js/broadcast.js`),
      ]);
      assert.equal(pengawasPage.status, 200);
      assert.equal(broadcastPage.status, 200);
      assert.equal(supJs.status, 200);
      assert.equal(bcJs.status, 200);

      // 2. Buat Turnamen 100 peserta (otomatis 20 meja x 5 pemain) & buka seluruh 20 room
      const participants = Array.from({ length: 100 }, (_, i) => `Peserta_${i + 1}`);
      const createRes = await fetch(`${baseUrl}/api/tournaments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-judge-key': 'LOMBA100' },
        body: JSON.stringify({
          name: 'Olimpiade Stocklab 100 Pemain',
          participants,
          preferredTableSize: 5,
          finalTableSize: 5,
          shuffleParticipants: false,
          timerConfig: { preset: 'off', enabled: false },
        }),
      });
      assert.equal(createRes.status, 201);
      const created = (await createRes.json()) as {
        tournament: { code: string; rounds: Array<{ tables: Array<{ id: string; tableNumber: number }> }> };
      };
      const tCode = created.tournament.code;
      assert.equal(created.tournament.rounds[0].tables.length, 20);

      const spawnRes = await fetch(`${baseUrl}/api/tournaments/${tCode}/rounds/0/spawn-rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-judge-key': 'LOMBA100' },
        body: '{}',
      });
      assert.equal(spawnRes.status, 200);

      // 3. Verifikasi 20 Sisi Pengawas Resmi (P01-P20) otomatis terpetakan ke Meja 1..20 dengan kode unik
      const supRes = await fetch(`${baseUrl}/api/supervisors`, {
        headers: { 'x-judge-key': 'LOMBA100' },
      });
      assert.equal(supRes.status, 200);
      const supData = (await supRes.json()) as {
        overview: {
          role: string;
          totalSeats: number;
          seats: Array<{
            seatId: string;
            accessCode: string | null;
            assignedRoomCode: string | null;
            assignedTableIndex: number;
            assignedTableLabel: string | null;
          }>;
        };
      };
      assert.equal(supData.overview.role, 'head_judge');
      assert.equal(supData.overview.totalSeats, 20);
      const uniqueCodes = new Set(supData.overview.seats.map((s) => s.accessCode));
      assert.equal(uniqueCodes.size, 20, 'Seluruh 20 pengawas harus memiliki kode akses unik');
      for (let i = 0; i < 20; i++) {
        const seat = supData.overview.seats[i];
        assert.equal(seat.seatId, `P${String(i + 1).padStart(2, '0')}`);
        assert.equal(seat.assignedTableIndex, i + 1);
        assert.ok(
          seat.assignedTableLabel?.includes(`Meja ${i + 1}`) && !seat.assignedTableLabel.includes('undefined'),
          `Label meja ${seat.seatId} harus memuat Meja ${i + 1}, dapat: ${seat.assignedTableLabel}`
        );
        assert.ok(seat.assignedRoomCode, `Kursi ${seat.seatId} harus otomatis terpetakan ke room Meja ${i + 1}`);
      }

      // 4. Verifikasi isolasi kode: Pengawas P01 hanya melihat kodenya sendiri (tidak melihat kode P02-P20), dan tidak bisa export CSV master
      const p01 = supData.overview.seats[0];
      const p01Code = p01.accessCode!;
      const p01OverviewRes = await fetch(`${baseUrl}/api/supervisors`, {
        headers: { 'x-judge-key': p01Code },
      });
      assert.equal(p01OverviewRes.status, 200);
      const p01Overview = (await p01OverviewRes.json()) as {
        overview: { role: string; viewerSeatId: string; seats: Array<{ seatId: string; accessCode: string | null }> };
      };
      assert.equal(p01Overview.overview.role, 'supervisor');
      assert.equal(p01Overview.overview.viewerSeatId, 'P01');
      assert.equal(p01Overview.overview.seats[0].accessCode, p01Code);
      assert.equal(p01Overview.overview.seats[1].accessCode, null, 'Pengawas P01 tidak boleh melihat kode akses P02');

      const p01CsvForbidden = await fetch(`${baseUrl}/api/supervisors/export.csv?key=${encodeURIComponent(p01Code)}`);
      assert.equal(p01CsvForbidden.status, 401);
      const masterCsv = await fetch(`${baseUrl}/api/supervisors/export.csv?key=LOMBA100`);
      assert.equal(masterCsv.status, 200);
      const csvText = await masterCsv.text();
      assert.ok(csvText.includes('P01') && csvText.includes('P20'), 'CSV harus memuat seluruh 20 kursi pengawas');

      // 5. Hubungkan SEMUA 20 Pengawas Resmi secara serentak via WebSocket ke room masing-masing!
      for (const seat of supData.overview.seats) {
        const ws = new TestWsClient(wsUrl);
        await ws.waitOpen();
        supervisorClients.push(ws);
        ws.send('watch_room', {
          roomCode: seat.assignedRoomCode,
          judgeKey: seat.accessCode,
        });
        const joined = await ws.nextMessage((m) => m.type === 'spectator_joined');
        assert.equal(joined.mode, 'judge');
        assert.equal((joined.supervisorSeat as { seatId: string }).seatId, seat.seatId);
      }

      // 6. Isi & mulai Meja 1 agar aktif bermain + hubungkan 1 feed Broadcast Zoom/YouTube (strictly public!)
      await fetch(`${baseUrl}/api/tournaments/${tCode}/tables/r0_t1/fill-bots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-judge-key': 'LOMBA100' },
        body: '{}',
      });
      await fetch(`${baseUrl}/api/tournaments/${tCode}/tables/r0_t1/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-judge-key': 'LOMBA100' },
        body: '{}',
      });

      broadcastWs.send('register_broadcast', {});
      await broadcastWs.nextMessage((m) => m.type === 'broadcast_registered');
      broadcastWs.send('watch_tournament', { tournamentCode: tCode });
      const bcTourUpdate = (await broadcastWs.nextMessage((m) => m.type === 'tournament_update'))
        .tournament as {
        isJudgeView: boolean;
        rounds: Array<{ tables: Array<{ id: string; livePlayers: Array<{ coins: number | null }> }> }>;
      };
      assert.equal(bcTourUpdate.isJudgeView, false);
      const bcTable1 = bcTourUpdate.rounds[0].tables.find((t) => t.id === 'r0_t1')!;
      for (const lp of bcTable1.livePlayers) {
        assert.equal(lp.coins, null, 'Feed Broadcast Zoom/YouTube tidak boleh pernah membocorkan koin pemain');
      }

      // 7. Pengawas P01 mengirim laporan insiden & cek telemetri jaringan lokal (20/20 pengawas online + 1 broadcast!)
      const incRes = await fetch(`${baseUrl}/api/supervisors/incidents`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-judge-key': p01Code },
        body: JSON.stringify({
          severity: 'urgent',
          message: 'HP peserta Meja 1 terputus, butuh jeda 30 detik.',
        }),
      });
      assert.equal(incRes.status, 201);

      const telRes = await fetch(`${baseUrl}/api/telemetry`);
      assert.equal(telRes.status, 200);
      const tel = ((await telRes.json()) as {
        telemetry: {
          activeRooms: number;
          supervisorsOnline: number;
          supervisorsTotal: number;
          broadcastFeeds: number;
          unresolvedIncidents: number;
        };
      }).telemetry;
      assert.equal(tel.activeRooms, 20);
      assert.equal(tel.supervisorsTotal, 20);
      assert.equal(tel.supervisorsOnline, 20);
      assert.equal(tel.broadcastFeeds, 1);
      assert.equal(tel.unresolvedIncidents, 1);
    } finally {
      for (const ws of supervisorClients) ws.close();
      broadcastWs.close();
      await app.close();
    }
  });

  it('enforces strict 2-port separation: blocks Pengawas, Broadcast, Turnamen & Judge on Public port and blocks Player gameplay on Admin port', async () => {
    // Menolak jika PORT dan ADMIN_PORT diset ke angka yang sama
    assert.throws(
      () => createStocklabServer(3000, 'SPLIT26', { adminPort: 3000 }),
      /wajib menggunakan port yang berbeda/
    );

    const app = createStocklabServer(0, 'SPLIT26');
    await Promise.all([
      new Promise<void>((resolve) => app.publicServer.listen(0, '127.0.0.1', resolve)),
      new Promise<void>((resolve) => app.adminServer.listen(0, '127.0.0.1', resolve)),
    ]);
    const publicPort = (app.publicServer.address() as AddressInfo).port;
    const adminPort = (app.adminServer.address() as AddressInfo).port;
    assert.notEqual(publicPort, adminPort);

    const publicUrl = `http://127.0.0.1:${publicPort}`;
    const adminUrl = `http://127.0.0.1:${adminPort}`;
    const publicWs = new TestWsClient(`ws://127.0.0.1:${publicPort}/ws`);
    const adminWs = new TestWsClient(`ws://127.0.0.1:${adminPort}/ws`);

    try {
      // 1. Port Publik mengizinkan / dan /spectator, namun memblokir TOTAL (403) seluruh rute & API Server
      assert.equal((await fetch(`${publicUrl}/`)).status, 200);
      assert.equal((await fetch(`${publicUrl}/spectator`)).status, 200);

      const blockedOnPublic = [
        '/pengawas',
        '/supervisors',
        '/broadcast',
        '/live',
        '/juri',
        '/judge',
        '/turnamen',
        '/tournament',
        '/supervisors.html',
        '/broadcast.html',
        '/tournament.html',
        '/js/supervisors.js',
        '/js/broadcast.js',
        '/js/tournament.js',
        '/api/supervisors',
        '/api/judge/verify?key=SPLIT26',
        '/api/tournaments',
        '/api/telemetry',
      ];
      for (const p of blockedOnPublic) {
        const res = await fetch(`${publicUrl}${p}`);
        assert.equal(res.status, 403, `Expected HTTP 403 on Public port for ${p}`);
      }

      // 2. /api/network-info di Port Publik TIDAK membocorkan adminPort ke perangkat peserta
      const pubNet = (await (await fetch(`${publicUrl}/api/network-info`)).json()) as Record<string, unknown>;
      assert.equal(pubNet.role, 'public');
      assert.equal(pubNet.port, publicPort);
      assert.equal(pubNet.adminPort, undefined);
      assert.equal(pubNet.adminLanUrls, undefined);

      // 3. Port Server: / redirect ke /pengawas, /index.html & /js/app.js diblokir 403, semua panel server 200
      const adminRoot = await fetch(`${adminUrl}/`, { redirect: 'manual' });
      assert.equal(adminRoot.status, 302);
      assert.equal(adminRoot.headers.get('location'), '/pengawas');
      assert.equal((await fetch(`${adminUrl}/index.html`)).status, 403);
      assert.equal((await fetch(`${adminUrl}/js/app.js`)).status, 403);
      assert.equal((await fetch(`${publicUrl}/pengawas/meja`)).status, 403);
      assert.equal((await fetch(`${adminUrl}/pengawas`)).status, 200);
      assert.equal((await fetch(`${adminUrl}/pengawas/meja`)).status, 200);
      assert.equal((await fetch(`${adminUrl}/broadcast`)).status, 200);
      assert.equal((await fetch(`${adminUrl}/turnamen`)).status, 200);
      assert.equal((await fetch(`${adminUrl}/juri`)).status, 200);

      // 4. /api/network-info di Port Server menampilkan kedua port secara akurat & CSV pengawas memakai port Server
      const adminNet = (await (await fetch(`${adminUrl}/api/network-info`)).json()) as {
        role: string;
        adminPort: number;
        publicPort: number;
      };
      assert.equal(adminNet.role, 'admin');
      assert.equal(adminNet.adminPort, adminPort);
      assert.equal(adminNet.publicPort, publicPort);

      const csvRes = await fetch(`${adminUrl}/api/supervisors/export.csv?key=SPLIT26`);
      assert.equal(csvRes.status, 200);
      const csvText = await csvRes.text();
      assert.ok(
        csvText.includes(`:${adminPort}/pengawas/meja`),
        `Link audit CSV pengawas wajib mengarah ke port Server (:${adminPort}/pengawas/meja)`
      );

      // 5. Isolasi WebSocket dua arah:
      //    - Port Publik menolak watch_supervisors, register_broadcast, watch_tournament, dan watch_room+judgeKey
      //    - Port Server menolak create_room & join_room dari pemain
      await Promise.all([publicWs.waitOpen(), adminWs.waitOpen()]);

      publicWs.send('watch_supervisors', { judgeKey: 'SPLIT26' });
      assert.match(String((await publicWs.nextMessage((m) => m.type === 'error')).message), /tidak tersedia di port Pemain/);

      publicWs.send('register_broadcast', {});
      assert.match(String((await publicWs.nextMessage((m) => m.type === 'error')).message), /tidak tersedia di port Pemain/);

      publicWs.send('watch_tournament', { tournamentCode: 'T1234' });
      assert.match(String((await publicWs.nextMessage((m) => m.type === 'error')).message), /tidak tersedia di port Pemain/);

      adminWs.send('create_room', { playerName: 'Penyusup' });
      assert.match(String((await adminWs.nextMessage((m) => m.type === 'error')).message), /Port ini khusus Server/);

      // Pemain tetap bisa membuat room di Port Publik dan diaudit Pengawas dari Port Server secara real-time!
      publicWs.send('create_room', { playerName: 'PemainAsli' });
      const created = await publicWs.nextMessage((m) => m.type === 'session_joined');
      const roomCode = String(created.roomCode);

      adminWs.send('watch_room', { roomCode, judgeKey: 'SPLIT26' });
      const judgeJoined = await adminWs.nextMessage((m) => m.type === 'spectator_joined');
      assert.equal(judgeJoined.mode, 'judge');
    } finally {
      publicWs.close();
      adminWs.close();
      await app.close();
    }
  });

  it('tracks 6-card gray economy sector stacks, discard pile updates, and privacy-safe tabletop animation events with coin transfers', async () => {
    const app = createStocklabServer(0, 'TTFX99');
    await new Promise<void>((resolve) => app.publicServer.listen(0, '127.0.0.1', resolve));
    const port = (app.publicServer.address() as AddressInfo).port;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;

    const c1 = new TestWsClient(wsUrl);
    const c2 = new TestWsClient(wsUrl);
    const c3 = new TestWsClient(wsUrl);

    type TabletopStateShape = {
      phase: string;
      week: number;
      activePlayerId: string | null;
      economySectorStackCounts: Record<string, number>;
      discardedMarketCount: number;
      discardedEconomyCount: number;
      lastDiscardedMarketCard: { id: string; action: string; sector: string } | null;
      lastTabletopEvent: {
        seq: number;
        kind: string;
        coinTransfers: Array<{ from: string; to: string; amount: number; reason: string }>;
      } | null;
      marketCards: Array<{ id: string; action: string; sector: string }>;
      players: Array<{ id: string; coins: number | null }>;
      me: { id: string; coins: number } | null;
    };

    try {
      await Promise.all([c1.waitOpen(), c2.waitOpen(), c3.waitOpen()]);

      c1.send('create_room', { playerName: 'Andi' });
      const joined1 = await c1.nextMessage((m) => m.type === 'session_joined');
      const roomCode = String(joined1.roomCode);
      const p1Id = String(joined1.playerId);

      c2.send('join_room', { roomCode, playerName: 'Budi' });
      const joined2 = await c2.nextMessage((m) => m.type === 'session_joined');
      const p2Id = String(joined2.playerId);

      c3.send('join_room', { roomCode, playerName: 'Citra' });
      const joined3 = await c3.nextMessage((m) => m.type === 'session_joined');
      const p3Id = String(joined3.playerId);

      c1.send('start_game', {});
      const orderDrawState = (
        await c1.nextMessage(
          (m) => m.type === 'state_update' && (m.state as TabletopStateShape).phase === 'order_draw'
        )
      ).state as TabletopStateShape;

      // Sebelum kartu urutan selesai dipilih, tumpukan 6 kartu ekonomi di bawah sektor masih 0
      for (const sec of ['keuangan', 'konsumer', 'agrikultur', 'tambang']) {
        assert.equal(orderDrawState.economySectorStackCounts[sec], 0);
      }

      // Semua 3 pemain memilih kartu urutan awal
      c1.send('pick_order_card', { slotIndex: 0 });
      c2.send('pick_order_card', { slotIndex: 1 });
      c3.send('pick_order_card', { slotIndex: 2 });

      const biddingState = (
        await c1.nextMessage(
          (m) => m.type === 'state_update' && (m.state as TabletopStateShape).phase === 'bidding'
        )
      ).state as TabletopStateShape;

      // Setelah order_draw selesai -> masing-masing 6 kartu ekonomi dibagikan ke bawah 4 sektor
      for (const sec of ['keuangan', 'konsumer', 'agrikultur', 'tambang']) {
        assert.equal(biddingState.economySectorStackCounts[sec], 6);
      }
      assert.equal(biddingState.marketCards.length, 6);
      assert.equal(biddingState.lastTabletopEvent?.kind, 'order_revealed');

      // Uji Utang -> Bank -> Pemain (+10 koin) tanpa membocorkan saldo lawan
      c2.send('take_debt', {});
      const afterDebt = (
        await c1.nextMessage(
          (m) =>
            m.type === 'state_update' &&
            (m.state as TabletopStateShape).lastTabletopEvent?.kind === 'debt_taken'
        )
      ).state as TabletopStateShape;
      assert.equal(afterDebt.lastTabletopEvent?.coinTransfers[0]?.from, 'bank');
      assert.equal(afterDebt.lastTabletopEvent?.coinTransfers[0]?.to, p2Id);
      assert.equal(afterDebt.lastTabletopEvent?.coinTransfers[0]?.amount, 10);
      assert.equal(
        afterDebt.players.find((p) => p.id === p2Id)?.coins,
        null,
        'Saldo koin pemain lain wajib tetap rahasia (null)'
      );

      // Semua 3 pemain submit bid -> seluruh bid berpindah Pemain -> Bank
      c1.send('submit_bid', { amount: 3 });
      c2.send('submit_bid', { amount: 2 });
      c3.send('submit_bid', { amount: 1 });

      const actionState = (
        await c1.nextMessage(
          (m) => m.type === 'state_update' && (m.state as TabletopStateShape).phase === 'action'
        )
      ).state as TabletopStateShape;

      assert.equal(actionState.lastTabletopEvent?.kind, 'bidding_resolved');
      assert.equal(actionState.lastTabletopEvent?.coinTransfers.length, 3);
      assert.ok(
        actionState.lastTabletopEvent?.coinTransfers.every((t) => t.to === 'bank' && t.amount >= 1)
      );

      // Mainkan semua giliran aksi hingga masuk Fase Jual (coba gunakan kartu Info Bursa / Rumor jika ada agar Discard Pile teruji!)
      const clientMap = new Map<string, TestWsClient>([
        [p1Id, c1],
        [p2Id, c2],
        [p3Id, c3],
      ]);
      let curr = actionState;
      let usedActionCard = false;

      for (let guard = 0; guard < 12 && curr.phase === 'action'; guard++) {
        const actorId = curr.activePlayerId!;
        const actorClient = clientMap.get(actorId)!;
        const ibCard = !usedActionCard
          ? curr.marketCards.find((c) => c.action === 'info_bursa')
          : undefined;
        const rumorCard =
          !usedActionCard && !ibCard
            ? curr.marketCards.find((c) => c.action === 'rumor')
            : undefined;
        if (ibCard) {
          usedActionCard = true;
          actorClient.send('play_action', {
            cardId: ibCard.id,
            mode: 'use_action',
            infoBursaSectors: ['keuangan', 'konsumer'],
          });
        } else if (rumorCard) {
          usedActionCard = true;
          actorClient.send('play_action', {
            cardId: rumorCard.id,
            mode: 'use_action',
            rumorMoves: [{ sector: 'keuangan', delta: 2 }],
          });
        } else {
          const safeCard =
            curr.marketCards.find((c) => c.action !== 'trading_fee') ?? curr.marketCards[0];
          actorClient.send('play_action', {
            cardId: safeCard.id,
            mode: 'keep',
          });
        }
        curr = (
          await c1.nextMessage(
            (m) =>
              m.type === 'state_update' &&
              ((m.state as TabletopStateShape).phase !== 'action' ||
                (m.state as TabletopStateShape).lastTabletopEvent?.seq !==
                  curr.lastTabletopEvent?.seq)
          )
        ).state as TabletopStateShape;
      }

      assert.equal(curr.phase, 'sell');
      if (usedActionCard) {
        assert.ok(curr.discardedMarketCount >= 1, 'Kartu aksi terpakai wajib masuk Pile Discard');
        assert.ok(curr.lastDiscardedMarketCard !== null);
      }

      // Semua pemain konfirmasi Fase Jual -> masuk Fase Ekonomi Minggu 1
      c1.send('submit_sell', { orders: {} });
      c2.send('submit_sell', { orders: {} });
      c3.send('submit_sell', { orders: {} });

      const econState = (
        await c1.nextMessage(
          (m) => m.type === 'state_update' && (m.state as TabletopStateShape).phase === 'economy'
        )
      ).state as TabletopStateShape;

      // Setelah Fase Ekonomi Minggu 1, tumpukan abu-abu tiap sektor berkurang dari 6 -> 5 dan discard ekonomi = 4!
      for (const sec of ['keuangan', 'konsumer', 'agrikultur', 'tambang']) {
        assert.equal(econState.economySectorStackCounts[sec], 5);
      }
      assert.equal(econState.discardedEconomyCount, 4);
    } finally {
      c1.close();
      c2.close();
      c3.close();
      await app.close();
    }
  });

  it('exposes complete Catatan Bursa after game_over via WS and HTTP TXT/CSV/JSON download archive, while blocking public access mid-game', async () => {
    const app = createStocklabServer(0, 'LOG999');
    await Promise.all([
      new Promise<void>((resolve) => app.publicServer.listen(0, '127.0.0.1', resolve)),
      new Promise<void>((resolve) => app.adminServer.listen(0, '127.0.0.1', resolve)),
    ]);
    const publicPort = (app.publicServer.address() as AddressInfo).port;
    const adminPort = (app.adminServer.address() as AddressInfo).port;
    const pubBase = `http://127.0.0.1:${publicPort}`;
    const admBase = `http://127.0.0.1:${adminPort}`;
    const pubWsUrl = `ws://127.0.0.1:${publicPort}/ws`;

    const c1 = new TestWsClient(pubWsUrl);
    const c2 = new TestWsClient(pubWsUrl);
    const c3 = new TestWsClient(pubWsUrl);

    type LogTestState = {
      roomCode: string;
      phase: string;
      week: number;
      maxWeeks: number;
      activePlayerId: string | null;
      marketCards: Array<{ id: string; action: string }>;
      logs: Array<{ id: string; week: number; phase: string; text: string }>;
      totalLogCount: number;
      finalStandings: Array<{ rank: number; playerName: string; finalScore: number }>;
    };

    try {
      // Pastikan modul frontend logExport.js tersedia di port publik
      const logJsRes = await fetch(`${pubBase}/js/logExport.js`);
      assert.equal(logJsRes.status, 200);
      assert.match(logJsRes.headers.get('content-type') ?? '', /application\/javascript/);

      await Promise.all([c1.waitOpen(), c2.waitOpen(), c3.waitOpen()]);

      c1.send('create_room', { playerName: 'Alif' });
      const created = await c1.nextMessage((m) => m.type === 'session_joined');
      const roomCode = String(created.roomCode);
      const p1Id = String(created.playerId);

      // Matikan timer agar 6 minggu dapat dimainkan seketika
      c1.send('update_timer_config', { preset: 'off', enabled: false });

      c2.send('join_room', { roomCode, playerName: 'Bima' });
      const joined2 = await c2.nextMessage((m) => m.type === 'session_joined');
      const p2Id = String(joined2.playerId);

      c3.send('join_room', { roomCode, playerName: 'Cika' });
      const joined3 = await c3.nextMessage((m) => m.type === 'session_joined');
      const p3Id = String(joined3.playerId);

      const byId = new Map<string, TestWsClient>([
        [p1Id, c1],
        [p2Id, c2],
        [p3Id, c3],
      ]);

      c1.send('start_game');
      await c1.nextMessage(
        (m) => m.type === 'state_update' && (m.state as LogTestState).phase === 'order_draw'
      );

      // Selama permainan berlangsung: Public port wajib menolak akses /api/rooms/:code/logs (403)
      const midPubRes = await fetch(`${pubBase}/api/rooms/${roomCode}/logs`);
      assert.equal(midPubRes.status, 403);

      // Sedangkan Admin port dengan Kode Juri sah dapat mengakses log live (200)
      const midJudgeRes = await fetch(`${admBase}/api/rooms/${roomCode}/logs?key=LOG999`);
      assert.equal(midJudgeRes.status, 200);

      // Selesaikan pilih kartu urutan awal
      c1.send('pick_order_card', { slotIndex: 0 });
      c2.send('pick_order_card', { slotIndex: 1 });
      c3.send('pick_order_card', { slotIndex: 2 });

      let st = (
        await c1.nextMessage(
          (m) => m.type === 'state_update' && (m.state as LogTestState).phase === 'bidding'
        )
      ).state as LogTestState;

      // Mainkan penuh 6 minggu sampai game_over
      for (let week = 1; week <= 6; week++) {
        assert.equal(st.phase, 'bidding');
        c1.send('submit_bid', { amount: 1 });
        c2.send('submit_bid', { amount: 1 });
        c3.send('submit_bid', { amount: 1 });

        st = (
          await c1.nextMessage(
            (m) => m.type === 'state_update' && (m.state as LogTestState).phase === 'action'
          )
        ).state as LogTestState;

        while (st.phase === 'action') {
          const actor = byId.get(st.activePlayerId ?? '');
          assert.ok(actor);
          const prevCount = st.marketCards.length;
          const card = st.marketCards.find((c) => c.action !== 'trading_fee') ?? st.marketCards[0];
          actor.send('play_action', { cardId: card.id, mode: 'keep' });
          st = (
            await c1.nextMessage(
              (m) =>
                m.type === 'state_update' &&
                ((m.state as LogTestState).phase !== 'action' ||
                  (m.state as LogTestState).marketCards.length !== prevCount)
            )
          ).state as LogTestState;
        }

        assert.equal(st.phase, 'sell');
        c1.send('submit_sell', { orders: {} });
        c2.send('submit_sell', { orders: {} });
        c3.send('submit_sell', { orders: {} });

        st = (
          await c1.nextMessage(
            (m) => m.type === 'state_update' && (m.state as LogTestState).phase === 'economy'
          )
        ).state as LogTestState;

        c1.send('confirm_economy', { forceByHost: true });
        const expectedNext = week === 6 ? 'game_over' : 'bidding';
        st = (
          await c1.nextMessage(
            (m) => m.type === 'state_update' && (m.state as LogTestState).phase === expectedNext
          )
        ).state as LogTestState;
      }

      assert.equal(st.phase, 'game_over');
      // Permainan 6 minggu pasti menghasilkan jauh lebih dari 45 entri log, dan SEMUANYA dikirim saat game_over
      assert.ok(
        st.logs.length > 45,
        `Expected >45 complete log entries on game_over, got ${st.logs.length}`
      );
      assert.equal(st.logs.length, st.totalLogCount);

      // Verifikasi HTTP GET JSON di port publik (200) + kronologis dari awal ke akhir
      const jsonRes = await fetch(`${pubBase}/api/rooms/${roomCode}/logs?format=json`);
      assert.equal(jsonRes.status, 200);
      const archiveJson = (await jsonRes.json()) as {
        roomCode: string;
        phase: string;
        finalStandings: Array<{ rank: number; playerName: string }>;
        logs: Array<{ week: number; phase: string; text: string }>;
      };
      assert.equal(archiveJson.roomCode, roomCode);
      assert.equal(archiveJson.phase, 'game_over');
      assert.equal(archiveJson.finalStandings.length, 3);
      assert.equal(archiveJson.logs.length, st.totalLogCount);
      // Entri pertama kronologis harus dari awal permainan (week 0 / lobby-order), entri terakhir dari game_over
      assert.ok(archiveJson.logs[0].week <= 1);
      assert.equal(archiveJson.logs[archiveJson.logs.length - 1].phase, 'game_over');

      // Verifikasi unduh TXT dengan header Content-Disposition attachment
      const txtRes = await fetch(`${pubBase}/api/rooms/${roomCode}/logs?format=txt&download=1`);
      assert.equal(txtRes.status, 200);
      assert.match(txtRes.headers.get('content-type') ?? '', /text\/plain/);
      assert.match(
        txtRes.headers.get('content-disposition') ?? '',
        new RegExp(`attachment; filename="stocklab-catatan-bursa-${roomCode}\\.txt"`)
      );
      const txtBody = await txtRes.text();
      assert.ok(txtBody.includes('STOCKLAB BY MONEY LAB — CATATAN BURSA LENGKAP'));
      assert.ok(txtBody.includes('--- KLASEMEN AKHIR ---'));
      assert.ok(txtBody.includes('#001 '));

      // Verifikasi unduh CSV dengan UTF-8 BOM (cek byte mentah karena Response.text() otomatis mengupas BOM)
      const csvRes = await fetch(`${pubBase}/api/rooms/${roomCode}/logs?format=csv&download=1`);
      assert.equal(csvRes.status, 200);
      assert.match(csvRes.headers.get('content-type') ?? '', /text\/csv/);
      assert.match(
        csvRes.headers.get('content-disposition') ?? '',
        new RegExp(`attachment; filename="stocklab-catatan-bursa-${roomCode}\\.csv"`)
      );
      const csvRaw = Buffer.from(await csvRes.arrayBuffer());
      assert.deepEqual(
        [csvRaw[0], csvRaw[1], csvRaw[2]],
        [0xef, 0xbb, 0xbf],
        'CSV wajib diawali UTF-8 BOM agar terbuka rapi di Excel'
      );
      const csvBody = csvRaw.subarray(3).toString('utf8');
      assert.ok(csvBody.startsWith('No,Waktu,ISO_Timestamp,Minggu,Fase,Tipe,Catatan'));

      // Semua pemain keluar -> room ditutup, namun arsip catatan bursa TETAP bisa diakses & diunduh!
      c1.send('leave_room');
      c2.send('leave_room');
      c3.send('leave_room');
      await new Promise((r) => setTimeout(r, 80));

      const summaryAfterLeave = (await (await fetch(`${pubBase}/api/rooms/${roomCode}`)).json()) as {
        exists: boolean;
      };
      assert.equal(summaryAfterLeave.exists, false, 'Room sudah ditutup setelah semua pemain keluar');

      const archivedAfterClose = await fetch(`${pubBase}/api/rooms/${roomCode}/logs?format=txt`);
      assert.equal(archivedAfterClose.status, 200, 'Arsip log tetap bisa diunduh setelah room ditutup');
      const archivedTxt = await archivedAfterClose.text();
      assert.ok(archivedTxt.includes(`Kode Room     : ${roomCode}`));

      // Kode room acak yang tidak pernah ada tetap 404
      const notFoundRes = await fetch(`${pubBase}/api/rooms/ZZZZ/logs`);
      assert.equal(notFoundRes.status, 404);
    } finally {
      c1.close();
      c2.close();
      c3.close();
      await app.close();
    }
  });

  it('supports adding bots with Easy/Medium/Hard difficulty and updating bot difficulty in Lobby via WebSocket', async () => {
    const app = createStocklabServer(0, 'BOTKEY');
    await Promise.all([
      new Promise<void>((resolve) => app.publicServer.listen(0, '127.0.0.1', resolve)),
      new Promise<void>((resolve) => app.adminServer.listen(0, '127.0.0.1', resolve)),
    ]);
    const publicPort = (app.publicServer.address() as AddressInfo).port;
    const pubBase = `http://127.0.0.1:${publicPort}`;
    const pubWsUrl = `ws://127.0.0.1:${publicPort}/ws`;
    const host = new TestWsClient(pubWsUrl);

    type LobbyState = {
      players: Array<{ id: string; name: string; isBot: boolean; botDifficulty?: string }>;
    };

    try {
      const metaRes = await fetch(`${pubBase}/api/metadata`);
      assert.equal(metaRes.status, 200);
      const meta = (await metaRes.json()) as {
        botDifficulties?: Record<string, { id: string; label: string }>;
      };
      assert.ok(meta.botDifficulties?.easy && meta.botDifficulties?.medium && meta.botDifficulties?.hard);

      await host.waitOpen();
      host.send('create_room', { playerName: 'HostA' });
      await host.nextMessage((m) => m.type === 'session_joined');

      host.send('add_bot', { difficulty: 'easy' });
      let st = (
        await host.nextMessage(
          (m) => m.type === 'state_update' && (m.state as LobbyState).players.length === 2
        )
      ).state as LobbyState;
      const bot1 = st.players.find((p) => p.isBot)!;
      assert.equal(bot1.botDifficulty, 'easy');

      host.send('add_bot', { difficulty: 'hard' });
      st = (
        await host.nextMessage(
          (m) => m.type === 'state_update' && (m.state as LobbyState).players.length === 3
        )
      ).state as LobbyState;
      const bot2 = st.players.find((p) => p.isBot && p.id !== bot1.id)!;
      assert.equal(bot2.botDifficulty, 'hard');

      // Ubah level bot1 dari easy -> hard di Lobby
      host.send('update_bot_difficulty', { targetPlayerId: bot1.id, difficulty: 'hard' });
      st = (
        await host.nextMessage(
          (m) =>
            m.type === 'state_update' &&
            (m.state as LobbyState).players.find((p) => p.id === bot1.id)?.botDifficulty === 'hard'
        )
      ).state as LobbyState;
      assert.equal(st.players.find((p) => p.id === bot1.id)?.botDifficulty, 'hard');
    } finally {
      host.close();
      await app.close();
    }
  });
});




