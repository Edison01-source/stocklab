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

      // Start game
      c1.send('start_game');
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
});
