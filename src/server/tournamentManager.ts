import crypto from 'node:crypto';
import { MAX_WEEKS, cloneTimerPreset } from '../shared/constants.ts';
import type {
  TimerConfig,
  TournamentListItem,
  TournamentRound,
  TournamentStandingEntry,
  TournamentTable,
  TournamentView,
} from '../shared/types.ts';
import { sanitizeTimerConfig, shuffle, type RngFn } from './engine.ts';
import type { RoomManager } from './roomManager.ts';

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

export class TournamentManager {
  private tournaments = new Map<string, TournamentView>();
  private roomToTableRef = new Map<
    string,
    { tournamentCode: string; roundIndex: number; tableId: string }
  >();
  private readonly roomManager: RoomManager;

  constructor(roomManager: RoomManager) {
    this.roomManager = roomManager;
    this.roomManager.onRoomChange((roomCode) => {
      this.syncFromRoom(roomCode);
    });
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

  public getTournament(rawCode: string): TournamentView | null {
    const code = rawCode.trim().toUpperCase();
    const t = this.tournaments.get(code);
    if (!t) return null;
    this.refreshAllTablesInTournament(t);
    return structuredClone(t);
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
    return structuredClone(tournament);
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
    return structuredClone(t);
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
    return structuredClone(t);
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
    return structuredClone(t);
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
    return {
      tournament: structuredClone(t),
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
    return structuredClone(t);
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
      return structuredClone(t);
    }

    const nextRound = t.rounds[roundIndex + 1];
    if (!nextRound) {
      throw new Error('Babak berikutnya tidak ditemukan.');
    }
    if (round.completed) {
      return structuredClone(t);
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
    return structuredClone(t);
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
}
