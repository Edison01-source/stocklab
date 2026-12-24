import crypto from 'node:crypto';
import { DEBT_REPAYMENT, MAX_WEEKS, cloneTimerPreset } from '../shared/constants.ts';
import type {
  AssetId,
  TimerConfig,
  TournamentDashboardStats,
  TournamentLeaderboardRow,
  TournamentListItem,
  TournamentLivePlayerRow,
  TournamentMetricMode,
  TournamentRound,
  TournamentStandingEntry,
  TournamentTable,
  TournamentView,
} from '../shared/types.ts';
import { sanitizeTimerConfig, shuffle, type RngFn } from './engine.ts';
import type { RoomManager, TournamentRoomPlayerSnapshot } from './roomManager.ts';
import type { WsClient } from './ws.ts';

export interface CreateTournamentInput {
  name: string;
  participants: string[];
  preferredTableSize?: number;
  finalTableSize?: number;
  timerConfig?: Partial<TimerConfig>;
  shuffleParticipants?: boolean;
}

export interface PlannedRoundSpec {
  roundIndex: number;
  name: string;
  isFinal: boolean;
  tableSizes: number[];
  qualifiersPerTable: number;
  targetAdvancers: number;
  wildcardsCount: number;
}

/**
 * Membagi N peserta (N >= 3) ke meja berukuran seimbang 3–5 pemain.
 * Secara matematis selalu valid untuk setiap N >= 3 karena ceil(N/5) <= floor(N/3).
 */
export function computeBalancedTableSizes(
  totalPlayers: number,
  preferredSize: 3 | 4 | 5 = 4
): number[] {
  if (!Number.isInteger(totalPlayers) || totalPlayers < 3) {
    throw new Error('Turnamen Stocklab membutuhkan minimal 3 peserta.');
  }
  const minTables = Math.ceil(totalPlayers / 5);
  const maxTables = Math.floor(totalPlayers / 3);
  const ideal = Math.max(1, Math.round(totalPlayers / preferredSize));
  const tableCount = Math.max(minTables, Math.min(maxTables, ideal));

  const base = Math.floor(totalPlayers / tableCount);
  const rem = totalPlayers % tableCount;
  return Array.from({ length: tableCount }, (_, idx) =>
    idx < rem ? base + 1 : base
  );
}

/**
 * Merencanakan seluruh babak turnamen (Penyisihan -> [Perempat Final] -> [Semifinal] -> Grand Final)
 * agar setiap meja selalu 3–5 pemain dan mengerucut ke 1 Meja Grand Final (3–5 pemain).
 */
export function planTournamentStructure(
  participantCount: number,
  preferredTableSize: 3 | 4 | 5 = 4,
  finalTableSize: 3 | 4 | 5 = 4
): PlannedRoundSpec[] {
  if (!Number.isInteger(participantCount) || participantCount < 3) {
    throw new Error('Turnamen membutuhkan minimal 3 peserta.');
  }
  if (participantCount > 100) {
    throw new Error('Maksimal 100 peserta dalam satu turnamen.');
  }

  const rawRounds: Array<{
    tableSizes: number[];
    isFinal: boolean;
    targetAdvancers: number;
    qualifiersPerTable: number;
    wildcardsCount: number;
  }> = [];

  let currentPlayers = participantCount;
  let guard = 0;

  while (guard < 8) {
    guard++;
    const tableSizes = computeBalancedTableSizes(currentPlayers, preferredTableSize);
    const tableCount = tableSizes.length;

    if (tableCount === 1) {
      rawRounds.push({
        tableSizes,
        isFinal: true,
        targetAdvancers: 0,
        qualifiersPerTable: 0,
        wildcardsCount: 0,
      });
      break;
    }

    let nextPlayers: number;
    if (tableCount <= 5) {
      // Langsung menuju Grand Final (3–5 pemain, minimal 1 juara per meja)
      const minFinal = Math.max(3, tableCount);
      const maxFinal = Math.min(5, currentPlayers - 1);
      nextPlayers = Math.max(minFinal, Math.min(maxFinal, finalTableSize));
    } else {
      // Babak antara (Semifinal / Perempat Final):
      // Jika Top 2/meja <= 20 dan < currentPlayers, ambil Top 2 agar seru & adil;
      // jika lebih besar, ambil minimal 1 pemenang per meja (dan bulatkan ke kelipatan wajar jika perlu).
      if (tableCount * 2 <= 20 && tableCount * 2 < currentPlayers) {
        nextPlayers = tableCount * 2;
      } else {
        nextPlayers = Math.min(currentPlayers - 1, Math.max(tableCount, 6));
      }
    }

    const qualifiersPerTable = Math.max(1, Math.floor(nextPlayers / tableCount));
    const wildcardsCount = Math.max(0, nextPlayers - qualifiersPerTable * tableCount);

    rawRounds.push({
      tableSizes,
      isFinal: false,
      targetAdvancers: nextPlayers,
      qualifiersPerTable,
      wildcardsCount,
    });

    currentPlayers = nextPlayers;
  }

  const totalRounds = rawRounds.length;
  return rawRounds.map((r, idx) => {
    let name: string;
    if (idx === totalRounds - 1) {
      name = 'Grand Final';
    } else if (totalRounds === 2) {
      name = 'Babak Penyisihan';
    } else if (idx === totalRounds - 2) {
      name = 'Semifinal';
    } else if (idx === 0) {
      name = 'Babak Penyisihan';
    } else if (idx === totalRounds - 3) {
      name = 'Perempat Final';
    } else {
      name = `Babak ${idx + 1}`;
    }

    return {
      roundIndex: idx,
      name,
      ...r,
    };
  });
}

function normalizeTableSize(val: unknown, fallback: 3 | 4 | 5 = 4): 3 | 4 | 5 {
  const n = Number(val);
  if (n === 3 || n === 4 || n === 5) return n;
  return fallback;
}

interface TournamentSubscriber {
  tournamentCode: string;
  isJudge: boolean;
}

function emptySharesMap(): Record<AssetId, number> {
  return {
    keuangan: 0,
    konsumer: 0,
    agrikultur: 0,
    tambang: 0,
    reksadana: 0,
  };
}

export class TournamentManager {
  private tournaments = new Map<string, TournamentView>();
  private roomToTableRef = new Map<
    string,
    { tournamentCode: string; roundIndex: number; tableId: string }
  >();
  private subscribers = new Map<WsClient, TournamentSubscriber>();
  private readonly roomManager: RoomManager;

  constructor(roomManager: RoomManager) {
    this.roomManager = roomManager;
    this.roomManager.onRoomChange((roomCode) => {
      this.syncFromRoom(roomCode);
    });
    this.roomManager.registerCustomMessageHandler(
      'watch_tournament',
      (client, payload) => {
        this.handleWatchTournament(
          client,
          String(payload.tournamentCode ?? ''),
          payload.judgeKey !== undefined ? String(payload.judgeKey) : ''
        );
      }
    );
    this.roomManager.registerCustomMessageHandler('unwatch_tournament', (client) => {
      this.subscribers.delete(client);
      client.sendJson({ type: 'tournament_unwatched' });
    });
    this.roomManager.onClientDisconnect((client) => {
      this.subscribers.delete(client);
    });
  }

  private handleWatchTournament(
    client: WsClient,
    rawCode: string,
    rawJudgeKey: string
  ): void {
    const code = rawCode.trim().toUpperCase();
    const t = this.tournaments.get(code);
    if (!t) {
      throw new Error(`Turnamen "${code}" tidak ditemukan.`);
    }

    const trimmedKey = rawJudgeKey.trim();
    let isJudge = false;
    if (trimmedKey.length > 0) {
      if (!this.roomManager.verifyJudgeKey(trimmedKey)) {
        throw new Error(
          'Kode Akses Juri tidak valid untuk Mode Turnamen. Cek terminal server.'
        );
      }
      isJudge = true;
    }

    this.subscribers.set(client, { tournamentCode: code, isJudge });
    this.refreshAllTablesInTournament(t);

    client.sendJson({
      type: 'tournament_watched',
      tournamentCode: code,
      mode: isJudge ? 'judge' : 'public',
    });
    client.sendJson({
      type: 'tournament_update',
      tournament: this.buildTournamentView(t, isJudge),
    });
  }

  public broadcastTournamentUpdate(rawCode: string): void {
    const code = rawCode.trim().toUpperCase();
    const t = this.tournaments.get(code);
    if (!t) return;

    let cachedPublic: TournamentView | null = null;
    let cachedJudge: TournamentView | null = null;

    for (const [client, sub] of this.subscribers.entries()) {
      if (sub.tournamentCode !== code) continue;
      if (sub.isJudge) {
        if (!cachedJudge) {
          cachedJudge = this.buildTournamentView(t, true);
        }
        client.sendJson({
          type: 'tournament_update',
          tournament: cachedJudge,
        });
      } else {
        if (!cachedPublic) {
          cachedPublic = this.buildTournamentView(t, false);
        }
        client.sendJson({
          type: 'tournament_update',
          tournament: cachedPublic,
        });
      }
    }
  }

  private generateTournamentCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 25; attempt++) {
      let code = 'T';
      const bytes = crypto.randomBytes(4);
      for (let i = 0; i < 4; i++) {
        code += chars[bytes[i] % chars.length];
      }
      if (!this.tournaments.has(code)) return code;
    }
    return `T${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  }

  public listTournaments(): TournamentListItem[] {
    const items: TournamentListItem[] = [];
    for (const t of this.tournaments.values()) {
      this.refreshAllTablesInTournament(t);
      const curRound = t.rounds[t.currentRoundIndex] ?? t.rounds[t.rounds.length - 1];
      const finishedCount = curRound
        ? curRound.tables.filter((tb) => tb.status === 'finished').length
        : 0;
      items.push({
        code: t.code,
        name: t.name,
        status: t.status,
        participantCount: t.participants.length,
        currentRoundName: curRound?.name ?? '-',
        totalTablesInCurrentRound: curRound?.tables.length ?? 0,
        finishedTablesInCurrentRound: finishedCount,
        championName: t.champion?.playerName ?? null,
        updatedAt: t.updatedAt,
      });
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt);
    return items;
  }

  public getTournament(
    rawCode: string,
    options?: { includeJudgeData?: boolean }
  ): TournamentView | null {
    const code = rawCode.trim().toUpperCase();
    const t = this.tournaments.get(code);
    if (!t) return null;
    this.refreshAllTablesInTournament(t);
    return this.buildTournamentView(t, Boolean(options?.includeJudgeData));
  }

  public createTournament(
    input: CreateTournamentInput,
    rng: RngFn = Math.random
  ): TournamentView {
    const name = String(input.name ?? '').trim().slice(0, 60) || 'Turnamen Stocklab';

    // Deduplikasi & bersihkan nama peserta
    const seen = new Set<string>();
    const participants: string[] = [];
    for (const raw of input.participants ?? []) {
      const clean = String(raw).trim().slice(0, 20);
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      participants.push(clean);
    }

    if (participants.length < 3) {
      throw new Error('Masukkan minimal 3 nama peserta unik untuk membuat Turnamen.');
    }
    if (participants.length > 100) {
      throw new Error('Maksimal 100 peserta dalam satu turnamen.');
    }

    const preferredTableSize = normalizeTableSize(input.preferredTableSize, 4);
    const finalTableSize = normalizeTableSize(input.finalTableSize, 4);
    const baseTimer = cloneTimerPreset('standard');
    const timerConfig: TimerConfig = input.timerConfig
      ? sanitizeTimerConfig(baseTimer, input.timerConfig)
      : baseTimer;

    const seededParticipants =
      input.shuffleParticipants !== false ? shuffle(participants, rng) : [...participants];

    const plan = planTournamentStructure(
      seededParticipants.length,
      preferredTableSize,
      finalTableSize
    );

    const code = this.generateTournamentCode();
    const now = Date.now();

    const rounds: TournamentRound[] = plan.map((spec) => {
      const tables: TournamentTable[] = spec.tableSizes.map((size, tIdx) => ({
        id: `r${spec.roundIndex}_t${tIdx + 1}`,
        roundIndex: spec.roundIndex,
        tableNumber: tIdx + 1,
        label: spec.isFinal ? 'Meja Grand Final' : `Meja ${tIdx + 1}`,
        assignedPlayers: [],
        roomCode: null,
        status: 'pending',
        livePhase: null,
        liveWeek: 0,
        liveMaxWeeks: MAX_WEEKS,
        livePlayerCount: 0,
        liveConnectedCount: 0,
        qualifiersCount: spec.qualifiersPerTable,
        results: [],
        isManualResult: false,
      }));

      // Isi peserta pada Babak 1 (roundIndex 0)
      if (spec.roundIndex === 0) {
        let cursor = 0;
        for (let tIdx = 0; tIdx < tables.length; tIdx++) {
          const count = spec.tableSizes[tIdx];
          tables[tIdx].assignedPlayers = seededParticipants.slice(cursor, cursor + count);
          cursor += count;
        }
      }

      return {
        roundIndex: spec.roundIndex,
        name: spec.name,
        isFinal: spec.isFinal,
        targetAdvancers: spec.targetAdvancers,
        wildcardsCount: spec.wildcardsCount,
        tables,
        completed: false,
      };
    });

    const tournament: TournamentView = {
      code,
      name,
      status: 'setup',
      createdAt: now,
      updatedAt: now,
      preferredTableSize,
      finalTableSize,
      timerConfig,
      participants: seededParticipants,
      currentRoundIndex: 0,
      rounds,
      champion: null,
      podium: [],
    };

    this.tournaments.set(code, tournament);
    return this.buildTournamentView(tournament, true);
  }

  public spawnRoomsForRound(rawCode: string, roundIndex: number): TournamentView {
    const t = this.getTournamentOrThrow(rawCode);
    const round = t.rounds[roundIndex];
    if (!round) {
      throw new Error('Babak turnamen tidak ditemukan.');
    }

    let spawnedCount = 0;
    for (const table of round.tables) {
      if (table.assignedPlayers.length < 3) {
        throw new Error(
          `${table.label} belum memiliki cukup peserta (butuh minimal 3 peserta dari babak sebelumnya).`
        );
      }
      if (table.roomCode) {
        const snap = this.roomManager.getTournamentRoomSnapshot(table.roomCode);
        if (snap.exists) continue;
      }

      const created = this.roomManager.createManagedRoom({
        hostName: `${t.name.slice(0, 12)} · ${table.label}`.slice(0, 20),
        timerConfig: t.timerConfig,
      });

      table.roomCode = created.roomCode;
      table.status = 'lobby';
      table.livePhase = 'lobby';
      table.liveWeek = 0;
      table.livePlayerCount = 0;
      table.liveConnectedCount = 0;

      this.roomToTableRef.set(created.roomCode, {
        tournamentCode: t.code,
        roundIndex,
        tableId: table.id,
      });
      spawnedCount++;
    }

    if (spawnedCount > 0 && t.status === 'setup') {
      t.status = 'running';
    }
    t.updatedAt = Date.now();
    this.refreshAllTablesInTournament(t);
    this.broadcastTournamentUpdate(t.code);
    return this.buildTournamentView(t, true);
  }

  public fillTableWithBots(rawCode: string, tableId: string): TournamentView {
    const t = this.getTournamentOrThrow(rawCode);
    const { table } = this.findTableOrThrow(t, tableId);

    if (!table.roomCode) {
      throw new Error('Room untuk meja ini belum dibuat. Klik "Buat Semua Room" terlebih dahulu.');
    }
    this.roomManager.fillRoomWithBots(table.roomCode, table.assignedPlayers);
    this.syncTableFromRoom(t, table);
    t.updatedAt = Date.now();
    this.broadcastTournamentUpdate(t.code);
    return this.buildTournamentView(t, true);
  }

  public startTableRoom(rawCode: string, tableId: string): TournamentView {
    const t = this.getTournamentOrThrow(rawCode);
    const { table } = this.findTableOrThrow(t, tableId);
    if (!table.roomCode) {
      throw new Error('Room untuk meja ini belum dibuat.');
    }
    this.roomManager.startRoomBySystem(table.roomCode);
    this.syncTableFromRoom(t, table);
    if (t.status === 'setup') t.status = 'running';
    t.updatedAt = Date.now();
    this.broadcastTournamentUpdate(t.code);
    return this.buildTournamentView(t, true);
  }

  public startAllReadyTablesInRound(
    rawCode: string,
    roundIndex: number
  ): { tournament: TournamentView; startedCount: number; skippedTables: string[] } {
    const t = this.getTournamentOrThrow(rawCode);
    const round = t.rounds[roundIndex];
    if (!round) {
      throw new Error('Babak turnamen tidak ditemukan.');
    }

    let startedCount = 0;
    const skippedTables: string[] = [];

    for (const table of round.tables) {
      if (!table.roomCode) {
        skippedTables.push(`${table.label} (belum ada room)`);
        continue;
      }
      const snap = this.roomManager.getTournamentRoomSnapshot(table.roomCode);
      if (!snap.exists || snap.phase !== 'lobby') {
        continue;
      }
      if ((snap.playerCount ?? 0) < 3) {
        skippedTables.push(`${table.label} (${snap.playerCount ?? 0}/3+ pemain)`);
        continue;
      }
      this.roomManager.startRoomBySystem(table.roomCode);
      this.syncTableFromRoom(t, table);
      startedCount++;
    }

    if (startedCount > 0 && t.status === 'setup') {
      t.status = 'running';
    }
    t.updatedAt = Date.now();
    this.broadcastTournamentUpdate(t.code);
    return {
      tournament: this.buildTournamentView(t, true),
      startedCount,
      skippedTables,
    };
  }

  public recordManualTableResult(
    rawCode: string,
    tableId: string,
    entries: Array<{ playerName: string; score: number }>
  ): TournamentView {
    const t = this.getTournamentOrThrow(rawCode);
    const { round, table } = this.findTableOrThrow(t, tableId);
    if (round.completed && !round.isFinal) {
      throw new Error('Babak ini sudah dikunci karena babak berikutnya sudah dibentuk.');
    }
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new Error('Masukkan minimal 1 skor pemain untuk meja ini.');
    }

    const cleaned = entries
      .map((e) => ({
        playerName: String(e.playerName ?? '').trim().slice(0, 20),
        score: Number(e.score),
      }))
      .filter((e) => e.playerName.length > 0 && Number.isFinite(e.score));

    if (cleaned.length < 3) {
      throw new Error('Minimal 3 skor pemain diperlukan untuk mencatat hasil meja.');
    }

    cleaned.sort((a, b) => b.score - a.score);
    table.results = cleaned.map((item, idx) => ({
      rank: idx + 1,
      playerName: item.playerName,
      score: Math.round(item.score),
      qualified: false,
    }));
    table.status = 'finished';
    table.isManualResult = true;

    if (t.status === 'setup') t.status = 'running';
    this.recomputeRoundQualificationsPreview(t, round);
    if (round.isFinal) {
      this.finalizeTournamentFromFinalRound(t, round);
    }

    t.updatedAt = Date.now();
    this.broadcastTournamentUpdate(t.code);
    return this.buildTournamentView(t, true);
  }

  public advanceRound(rawCode: string, roundIndex: number): TournamentView {
    const t = this.getTournamentOrThrow(rawCode);
    const round = t.rounds[roundIndex];
    if (!round) {
      throw new Error('Babak turnamen tidak ditemukan.');
    }
    this.refreshAllTablesInTournament(t);

    const unfinished = round.tables.filter(
      (tb) => tb.status !== 'finished' || tb.results.length === 0
    );
    if (unfinished.length > 0) {
      throw new Error(
        `Masih ada meja yang belum selesai: ${unfinished.map((u) => u.label).join(', ')}.`
      );
    }

    if (round.isFinal) {
      this.finalizeTournamentFromFinalRound(t, round);
      t.updatedAt = Date.now();
      this.broadcastTournamentUpdate(t.code);
      return this.buildTournamentView(t, true);
    }

    const nextRound = t.rounds[roundIndex + 1];
    if (!nextRound) {
      throw new Error('Babak berikutnya tidak ditemukan.');
    }
    if (round.completed) {
      return this.buildTournamentView(t, true);
    }

    const qualifiedEntries = this.computeAndMarkQualifiers(round);
    const qualifiedNames = qualifiedEntries.map((q) => q.entry.playerName);

    // Distribusi snake seeding agar juara meja berbeda tersebar merata di babak berikutnya
    const nextTableCount = nextRound.tables.length;
    for (const nt of nextRound.tables) {
      nt.assignedPlayers = [];
    }

    // Urutkan: juara meja (rank 1) terlebih dulu berdasarkan skor desc, lalu non-rank-1 berdasarkan skor desc
    const seeded = [...qualifiedEntries].sort((a, b) => {
      if (a.entry.rank !== b.entry.rank) return a.entry.rank - b.entry.rank;
      return b.entry.score - a.entry.score;
    });

    for (let i = 0; i < seeded.length; i++) {
      const cycle = Math.floor(i / nextTableCount);
      const pos = i % nextTableCount;
      const targetIdx = cycle % 2 === 0 ? pos : nextTableCount - 1 - pos;
      nextRound.tables[targetIdx].assignedPlayers.push(seeded[i].entry.playerName);
    }

    // Pastikan tidak ada peserta yang hilang
    if (
      nextRound.tables.reduce((acc, tb) => acc + tb.assignedPlayers.length, 0) !==
      qualifiedNames.length
    ) {
      throw new Error('Gagal mendistribusikan peserta lolos ke babak berikutnya.');
    }

    round.completed = true;
    t.currentRoundIndex = nextRound.roundIndex;
    t.updatedAt = Date.now();
    this.broadcastTournamentUpdate(t.code);
    return this.buildTournamentView(t, true);
  }

  public deleteTournament(rawCode: string): boolean {
    const code = rawCode.trim().toUpperCase();
    const t = this.tournaments.get(code);
    if (!t) return false;
    for (const round of t.rounds) {
      for (const table of round.tables) {
        if (table.roomCode) {
          this.roomToTableRef.delete(table.roomCode);
        }
      }
    }
    for (const [client, sub] of this.subscribers.entries()) {
      if (sub.tournamentCode === code) {
        client.sendJson({ type: 'tournament_deleted', tournamentCode: code });
        this.subscribers.delete(client);
      }
    }
    return this.tournaments.delete(code);
  }

  private getTournamentOrThrow(rawCode: string): TournamentView {
    const code = rawCode.trim().toUpperCase();
    const t = this.tournaments.get(code);
    if (!t) {
      throw new Error(`Turnamen "${code}" tidak ditemukan.`);
    }
    return t;
  }

  private findTableOrThrow(
    t: TournamentView,
    tableId: string
  ): { round: TournamentRound; table: TournamentTable } {
    for (const round of t.rounds) {
      const table = round.tables.find((tb) => tb.id === tableId);
      if (table) return { round, table };
    }
    throw new Error(`Meja "${tableId}" tidak ditemukan dalam turnamen ${t.code}.`);
  }

  private syncFromRoom(roomCode: string): void {
    const ref = this.roomToTableRef.get(roomCode.toUpperCase());
    if (!ref) return;
    const t = this.tournaments.get(ref.tournamentCode);
    if (!t) return;
    const round = t.rounds[ref.roundIndex];
    const table = round?.tables.find((tb) => tb.id === ref.tableId);
    if (!round || !table) return;

    this.syncTableFromRoom(t, table);
    this.recomputeRoundQualificationsPreview(t, round);
    if (round.isFinal && table.status === 'finished') {
      this.finalizeTournamentFromFinalRound(t, round);
    }
    t.updatedAt = Date.now();
    this.broadcastTournamentUpdate(t.code);
  }

  private refreshAllTablesInTournament(t: TournamentView): void {
    for (const round of t.rounds) {
      for (const table of round.tables) {
        if (table.roomCode) {
          this.syncTableFromRoom(t, table);
        }
      }
      if (!round.completed) {
        this.recomputeRoundQualificationsPreview(t, round);
      }
      if (round.isFinal && round.tables.every((tb) => tb.status === 'finished' && tb.results.length > 0)) {
        this.finalizeTournamentFromFinalRound(t, round);
      }
    }
  }

  private syncTableFromRoom(t: TournamentView, table: TournamentTable): void {
    if (!table.roomCode) return;
    const snap = this.roomManager.getTournamentRoomSnapshot(table.roomCode);
    if (!snap.exists) return;

    table.livePhase = snap.phase ?? null;
    table.liveWeek = snap.week ?? 0;
    table.liveMaxWeeks = snap.maxWeeks ?? MAX_WEEKS;
    table.livePlayerCount = snap.playerCount ?? 0;
    table.liveConnectedCount = snap.connectedCount ?? 0;

    if (table.isManualResult) return;

    if (snap.phase === 'lobby') {
      table.status = 'lobby';
    } else if (snap.phase === 'game_over') {
      table.status = 'finished';
      if (snap.finalStandings && snap.finalStandings.length > 0) {
        table.results = snap.finalStandings.map((s) => ({
          rank: s.rank,
          playerName: s.playerName,
          score: s.finalScore,
          cashCoins: s.cashCoins,
          portfolioValue: s.portfolioValue,
          debts: s.debts,
          qualified: false,
        }));
      }
    } else if (snap.phase) {
      table.status = 'playing';
      if (t.status === 'setup') {
        t.status = 'running';
      }
    }
  }

  private computeAndMarkQualifiers(
    round: TournamentRound
  ): Array<{ tableId: string; entry: TournamentStandingEntry }> {
    // Reset semua flag qualified dulu
    for (const table of round.tables) {
      for (const entry of table.results) {
        entry.qualified = false;
        entry.qualificationReason = undefined;
      }
    }

    const selected: Array<{ tableId: string; entry: TournamentStandingEntry }> = [];
    const remainingPool: Array<{ tableId: string; entry: TournamentStandingEntry }> = [];

    const guaranteedPerTable = Math.max(
      1,
      Math.floor(round.targetAdvancers / Math.max(1, round.tables.length))
    );

    for (const table of round.tables) {
      const sorted = [...table.results].sort((a, b) => a.rank - b.rank || b.score - a.score);
      sorted.forEach((entry, idx) => {
        if (idx < guaranteedPerTable && selected.length < round.targetAdvancers) {
          entry.qualified = true;
          entry.qualificationReason = guaranteedPerTable === 1 ? 'table_winner' : 'top_cut';
          selected.push({ tableId: table.id, entry });
        } else {
          remainingPool.push({ tableId: table.id, entry });
        }
      });
    }

    const wildcardsNeeded = Math.max(0, round.targetAdvancers - selected.length);
    if (wildcardsNeeded > 0) {
      remainingPool.sort((a, b) => {
        if (b.entry.score !== a.entry.score) return b.entry.score - a.entry.score;
        if (a.entry.rank !== b.entry.rank) return a.entry.rank - b.entry.rank;
        const aDebts = a.entry.debts ?? 0;
        const bDebts = b.entry.debts ?? 0;
        if (aDebts !== bDebts) return aDebts - bDebts;
        return (b.entry.cashCoins ?? 0) - (a.entry.cashCoins ?? 0);
      });

      for (let i = 0; i < Math.min(wildcardsNeeded, remainingPool.length); i++) {
        const pick = remainingPool[i];
        pick.entry.qualified = true;
        pick.entry.qualificationReason = 'wildcard';
        selected.push(pick);
      }
    }

    return selected;
  }

  private recomputeRoundQualificationsPreview(
    _t: TournamentView,
    round: TournamentRound
  ): void {
    if (round.isFinal) {
      const finalTable = round.tables[0];
      if (finalTable && finalTable.status === 'finished' && finalTable.results.length > 0) {
        finalTable.results.forEach((r, idx) => {
          r.qualified = idx === 0;
          r.qualificationReason = idx === 0 ? 'champion' : undefined;
        });
      }
      return;
    }

    const allFinished = round.tables.every(
      (tb) => tb.status === 'finished' && tb.results.length > 0
    );
    if (allFinished) {
      this.computeAndMarkQualifiers(round);
    } else {
      // Preview: tandai sementara juara 1..qualifiersCount pada meja yang sudah selesai
      for (const table of round.tables) {
        if (table.status !== 'finished') continue;
        table.results.forEach((r, idx) => {
          r.qualified = idx < table.qualifiersCount;
          r.qualificationReason =
            idx < table.qualifiersCount
              ? table.qualifiersCount === 1
                ? 'table_winner'
                : 'top_cut'
              : undefined;
        });
      }
    }
  }

  private finalizeTournamentFromFinalRound(
    t: TournamentView,
    finalRound: TournamentRound
  ): void {
    const finalTable = finalRound.tables[0];
    if (!finalTable || finalTable.results.length === 0) return;

    const sorted = [...finalTable.results].sort(
      (a, b) => a.rank - b.rank || b.score - a.score
    );
    sorted.forEach((entry, idx) => {
      entry.rank = idx + 1;
      entry.qualified = idx === 0;
      entry.qualificationReason = idx === 0 ? 'champion' : undefined;
    });
    finalTable.results = sorted;
    finalRound.completed = true;
    t.status = 'completed';
    t.champion = { ...sorted[0] };
    t.podium = sorted.slice(0, 3).map((e) => ({ ...e }));
  }

  private buildTournamentView(
    t: TournamentView,
    includeJudgeData: boolean
  ): TournamentView {
    const view = structuredClone(t);
    view.isJudgeView = includeJudgeData;

    for (const round of view.rounds) {
      this.populateRoundDashboard(round, includeJudgeData);
    }

    const activeRound =
      view.rounds[view.currentRoundIndex] ?? view.rounds[view.rounds.length - 1];
    view.liveLeaderboard = activeRound?.liveLeaderboard ?? [];
    view.dashboardStats = activeRound?.dashboardStats;

    return view;
  }

  private populateRoundDashboard(
    round: TournamentRound,
    includeJudgeData: boolean
  ): void {
    const allTablesFinished =
      round.tables.length > 0 &&
      round.tables.every((tb) => tb.status === 'finished' && tb.results.length > 0);

    // 1. Lengkapi data live per meja (harga sektor, timer, pemain aktif, & ranking meja)
    for (const table of round.tables) {
      const snap = table.roomCode
        ? this.roomManager.getTournamentRoomSnapshot(table.roomCode)
        : { exists: false };

      if (snap.exists) {
        table.liveSectors = snap.sectors ? snap.sectors.map((s) => ({ ...s })) : [];
        table.liveReksadanaPrice = snap.reksadanaPrice ?? 5;
        table.liveTimer = snap.timer ? { ...snap.timer } : null;
        table.liveActivePlayerName = snap.activePlayerName ?? null;
        table.lastUpdatedAt = snap.lastActivityAt ?? Date.now();
      } else {
        table.liveSectors = [];
        table.liveReksadanaPrice = undefined;
        table.liveTimer = null;
        table.liveActivePlayerName = null;
      }

      const snapPlayersByName = new Map<string, TournamentRoomPlayerSnapshot>();
      for (const sp of snap.players ?? []) {
        snapPlayersByName.set(sp.name.trim().toLowerCase(), sp);
      }

      const livePlayers: TournamentLivePlayerRow[] = [];

      if (table.status === 'finished' && table.results.length > 0) {
        for (const r of table.results) {
          const sp = snapPlayersByName.get(r.playerName.trim().toLowerCase());
          const debts = r.debts ?? sp?.debts ?? 0;
          const portfolioValue = r.portfolioValue ?? sp?.portfolioValue ?? 0;
          const cashCoins = r.cashCoins ?? sp?.coins ?? null;
          livePlayers.push({
            playerId: sp?.id,
            playerName: r.playerName,
            avatarColor: sp?.avatarColor,
            isBot: sp?.isBot ?? false,
            connected: sp ? sp.connected : true,
            joined: true,
            turnRank: sp?.turnRank ?? r.rank,
            shares: sp ? { ...sp.shares } : emptySharesMap(),
            totalShares: sp?.totalShares ?? 0,
            portfolioValue,
            debts,
            debtPenalty: debts * DEBT_REPAYMENT,
            coins: cashCoins,
            currentBid: null,
            liveNetWorth: r.score,
            rankMetric: r.score,
            rankMetricMode: 'final',
            tableRank: r.rank,
            qualified: r.qualified,
            projectedQualified: r.qualified,
            qualificationReason: r.qualificationReason,
          });
        }
      } else if (table.status === 'playing' && snap.exists && (snap.players?.length ?? 0) > 0) {
        const rawRows: TournamentLivePlayerRow[] = (snap.players ?? []).map((sp) => {
          const rankMetricMode: TournamentMetricMode = includeJudgeData
            ? 'live_net_worth'
            : 'public_portfolio';
          return {
            playerId: sp.id,
            playerName: sp.name,
            avatarColor: sp.avatarColor,
            isBot: sp.isBot,
            connected: sp.connected,
            joined: true,
            turnRank: sp.turnRank,
            shares: { ...sp.shares },
            totalShares: sp.totalShares,
            portfolioValue: sp.portfolioValue,
            debts: sp.debts,
            debtPenalty: sp.debtPenalty,
            coins: includeJudgeData ? sp.coins : null,
            currentBid: includeJudgeData ? sp.currentBid : null,
            liveNetWorth: includeJudgeData ? sp.estimatedNetWorth : null,
            rankMetric: includeJudgeData ? sp.estimatedNetWorth : sp.portfolioValue,
            rankMetricMode,
            tableRank: 0,
            qualified: false,
            projectedQualified: false,
          };
        });

        rawRows.sort((a, b) => {
          if (b.rankMetric !== a.rankMetric) return b.rankMetric - a.rankMetric;
          if (b.portfolioValue !== a.portfolioValue) {
            return b.portfolioValue - a.portfolioValue;
          }
          if (a.debts !== b.debts) return a.debts - b.debts;
          if (b.totalShares !== a.totalShares) return b.totalShares - a.totalShares;
          return (a.turnRank || 99) - (b.turnRank || 99);
        });
        rawRows.forEach((row, idx) => {
          row.tableRank = idx + 1;
          livePlayers.push(row);
        });
      } else if (table.status === 'lobby' && snap.exists) {
        const seenLower = new Set<string>();
        let idx = 0;
        for (const sp of snap.players ?? []) {
          seenLower.add(sp.name.trim().toLowerCase());
          idx++;
          livePlayers.push({
            playerId: sp.id,
            playerName: sp.name,
            avatarColor: sp.avatarColor,
            isBot: sp.isBot,
            connected: sp.connected,
            joined: true,
            turnRank: idx,
            shares: { ...sp.shares },
            totalShares: sp.totalShares,
            portfolioValue: 0,
            debts: 0,
            debtPenalty: 0,
            coins: includeJudgeData ? sp.coins : null,
            currentBid: null,
            liveNetWorth: null,
            rankMetric: 0,
            rankMetricMode: 'pending',
            tableRank: idx,
            qualified: false,
            projectedQualified: false,
          });
        }
        for (const assigned of table.assignedPlayers) {
          if (seenLower.has(assigned.trim().toLowerCase())) continue;
          idx++;
          livePlayers.push({
            playerName: assigned,
            isBot: false,
            connected: false,
            joined: false,
            turnRank: idx,
            shares: emptySharesMap(),
            totalShares: 0,
            portfolioValue: 0,
            debts: 0,
            debtPenalty: 0,
            coins: null,
            currentBid: null,
            liveNetWorth: null,
            rankMetric: 0,
            rankMetricMode: 'pending',
            tableRank: idx,
            qualified: false,
            projectedQualified: false,
          });
        }
      } else {
        table.assignedPlayers.forEach((assigned, idx) => {
          livePlayers.push({
            playerName: assigned,
            isBot: false,
            connected: false,
            joined: false,
            turnRank: idx + 1,
            shares: emptySharesMap(),
            totalShares: 0,
            portfolioValue: 0,
            debts: 0,
            debtPenalty: 0,
            coins: null,
            currentBid: null,
            liveNetWorth: null,
            rankMetric: 0,
            rankMetricMode: 'pending',
            tableRank: idx + 1,
            qualified: false,
            projectedQualified: false,
          });
        });
      }

      table.livePlayers = livePlayers;
    }

    // 2. Hitung proyeksi lolos LIVE (untuk Mode Juri saat meja bermain, atau resmi saat semua selesai)
    if (!round.completed && !allTablesFinished) {
      if (round.isFinal && includeJudgeData) {
        const finalTable = round.tables[0];
        const first = finalTable?.livePlayers?.[0];
        if (first && first.rankMetricMode !== 'pending') {
          first.projectedQualified = true;
          first.qualificationReason = 'champion';
        }
      } else if (!round.isFinal && includeJudgeData) {
        const guaranteedPerTable = Math.max(
          1,
          Math.floor(round.targetAdvancers / Math.max(1, round.tables.length))
        );
        let projectedSelected = 0;
        const remainingWildcardPool: TournamentLivePlayerRow[] = [];

        for (const table of round.tables) {
          const rows = table.livePlayers ?? [];
          for (const row of rows) {
            if (row.rankMetricMode === 'pending') continue;
            row.projectedQualified = false;
            row.qualificationReason = undefined;
          }
          const activeRows = rows.filter((r) => r.rankMetricMode !== 'pending');
          activeRows.forEach((row, idx) => {
            if (idx < guaranteedPerTable && projectedSelected < round.targetAdvancers) {
              row.projectedQualified = true;
              row.qualificationReason =
                guaranteedPerTable === 1 ? 'table_winner' : 'top_cut';
              projectedSelected++;
            } else {
              remainingWildcardPool.push(row);
            }
          });
        }

        const wildcardsNeeded = Math.max(0, round.targetAdvancers - projectedSelected);
        if (wildcardsNeeded > 0 && remainingWildcardPool.length > 0) {
          remainingWildcardPool.sort((a, b) => {
            if (b.rankMetric !== a.rankMetric) return b.rankMetric - a.rankMetric;
            if (a.tableRank !== b.tableRank) return a.tableRank - b.tableRank;
            if (a.debts !== b.debts) return a.debts - b.debts;
            return b.portfolioValue - a.portfolioValue;
          });
          for (
            let i = 0;
            i < Math.min(wildcardsNeeded, remainingWildcardPool.length);
            i++
          ) {
            remainingWildcardPool[i].projectedQualified = true;
            remainingWildcardPool[i].qualificationReason = 'wildcard';
          }
        }
      }
    }

    // 3. Susun Live Leaderboard lintas semua meja dalam babak ini
    const leaderboard: TournamentLeaderboardRow[] = [];
    for (const table of round.tables) {
      for (const p of table.livePlayers ?? []) {
        leaderboard.push({
          overallRank: 0,
          playerName: p.playerName,
          avatarColor: p.avatarColor,
          isBot: p.isBot,
          connected: p.connected,
          joined: p.joined,
          roundIndex: round.roundIndex,
          roundName: round.name,
          tableId: table.id,
          tableLabel: table.label,
          roomCode: table.roomCode,
          tableStatus: table.status,
          livePhase: table.livePhase,
          liveWeek: table.liveWeek,
          liveMaxWeeks: table.liveMaxWeeks,
          tableRank: p.tableRank,
          score: p.liveNetWorth,
          cashCoins: p.coins,
          portfolioValue: p.portfolioValue,
          debts: p.debts,
          totalShares: p.totalShares,
          metricMode: p.rankMetricMode,
          qualified: p.qualified,
          projectedQualified: p.projectedQualified,
          qualificationReason: p.qualificationReason,
        });
      }
    }

    const modeTier = (mode: TournamentMetricMode): number => {
      if (includeJudgeData) {
        // Di Mode Juri, final & live_net_worth punya satuan setara (Koin+Portofolio-13*Utang) sehingga bisa bersaing langsung!
        return mode === 'pending' ? 2 : 0;
      }
      // Di Mode Publik, meja selesai (skor resmi) di atas, diikuti meja bermain (portofolio publik), lalu lobby/pending
      if (mode === 'final') return 0;
      if (mode === 'public_portfolio') return 1;
      return 2;
    };

    leaderboard.sort((a, b) => {
      const ta = modeTier(a.metricMode);
      const tb = modeTier(b.metricMode);
      if (ta !== tb) return ta - tb;

      if (ta === 0) {
        const sa = a.score ?? -Infinity;
        const sb = b.score ?? -Infinity;
        if (sb !== sa) return sb - sa;
        if (a.tableRank !== b.tableRank) return a.tableRank - b.tableRank;
        if (b.portfolioValue !== a.portfolioValue) {
          return b.portfolioValue - a.portfolioValue;
        }
        return a.debts - b.debts;
      }

      if (ta === 1) {
        if (b.portfolioValue !== a.portfolioValue) {
          return b.portfolioValue - a.portfolioValue;
        }
        if (b.totalShares !== a.totalShares) return b.totalShares - a.totalShares;
        if (a.debts !== b.debts) return a.debts - b.debts;
        return a.tableRank - b.tableRank;
      }

      if (a.joined !== b.joined) return a.joined ? -1 : 1;
      if (a.tableLabel !== b.tableLabel) {
        return a.tableLabel.localeCompare(b.tableLabel, 'id');
      }
      return a.tableRank - b.tableRank;
    });

    leaderboard.forEach((row, idx) => {
      row.overallRank = idx + 1;
    });
    round.liveLeaderboard = leaderboard;

    // 4. Ringkasan KPI Dashboard babak ini
    let pendingTables = 0;
    let lobbyTables = 0;
    let playingTables = 0;
    let finishedTables = 0;
    let weekSum = 0;
    let weekCount = 0;

    for (const table of round.tables) {
      if (table.status === 'pending') pendingTables++;
      else if (table.status === 'lobby') lobbyTables++;
      else if (table.status === 'playing') {
        playingTables++;
        weekSum += table.liveWeek;
        weekCount++;
      } else if (table.status === 'finished') {
        finishedTables++;
        weekSum += table.liveMaxWeeks || MAX_WEEKS;
        weekCount++;
      }
    }

    const joinedPlayers = leaderboard.filter((r) => r.joined).length;
    const connectedPlayers = leaderboard.filter((r) => r.connected).length;
    const leaderRow = leaderboard.find((r) => r.metricMode !== 'pending') ?? null;

    const stats: TournamentDashboardStats = {
      roundIndex: round.roundIndex,
      roundName: round.name,
      totalTables: round.tables.length,
      pendingTables,
      lobbyTables,
      playingTables,
      finishedTables,
      totalPlayersInRound: leaderboard.length,
      joinedPlayers,
      connectedPlayers,
      avgWeek: weekCount > 0 ? Number((weekSum / weekCount).toFixed(1)) : 0,
      topLeader: leaderRow
        ? {
            playerName: leaderRow.playerName,
            value:
              leaderRow.metricMode === 'public_portfolio'
                ? leaderRow.portfolioValue
                : leaderRow.score ?? 0,
            tableLabel: leaderRow.tableLabel,
            metricMode: leaderRow.metricMode,
          }
        : null,
    };

    round.dashboardStats = stats;
  }
}

