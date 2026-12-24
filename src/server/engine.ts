import crypto from 'node:crypto';
import {
  ASSET_IDS,
  BOT_DIFFICULTY_META,
  DEBT_PRINCIPAL,
  DEBT_REPAYMENT,
  DEFAULT_BOT_DIFFICULTY,
  INITIAL_COINS,
  MAX_DEBTS_PER_PLAYER,
  MAX_PLAYERS,
  MAX_WEEKS,
  MIN_PLAYERS,
  PLAYER_AVATAR_COLORS,
  SECTOR_CONFIGS,
  SECTOR_IDS,
  TIMER_PRESET_META,
  cloneTimerPreset,
  createEconomyDeck,
  createMarketDeck,
  normalizeBotDifficulty,
} from '../shared/constants.ts';
import type {
  ActionPlayPayload,
  AssetId,
  BiddingResultEntry,
  BotDifficulty,
  EconomyCard,
  EconomyEventItem,
  EconomyExecutionStep,
  EconomyPersonalImpactItem,
  EconomyPersonalSummary,
  EconomyPlayerImpact,
  EconomySlotResult,
  EconomyStepSectorChange,
  FinalStanding,
  GameLogEntry,
  GameState,
  JudgeGameState,
  JudgePlayerAudit,
  MarketCard,
  OrderDrawResultEntry,
  PeekedEconomyItem,
  PlayerState,
  PublicGameState,
  PublicOrderDrawSlot,
  PublicPlayerView,
  PublicSectorView,
  SectorId,
  SellOrderPayload,
  TabletopAnimationEvent,
  TimerConfig,
  TimerPresetId,
} from '../shared/types.ts';

export type RngFn = () => number;

export function shuffle<T>(items: readonly T[], rng: RngFn = Math.random): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function createEmptyShares(): Record<AssetId, number> {
  return {
    keuangan: 0,
    konsumer: 0,
    agrikultur: 0,
    tambang: 0,
    reksadana: 0,
  };
}

function createSectorStacks(count: number): Record<SectorId, number> {
  return {
    keuangan: count,
    konsumer: count,
    agrikultur: count,
    tambang: count,
  };
}

function emitTabletopEvent(
  state: GameState,
  event: Omit<TabletopAnimationEvent, 'seq'>
): void {
  state.eventSeq = (state.eventSeq ?? 0) + 1;
  state.lastTabletopEvent = {
    seq: state.eventSeq,
    ...event,
  };
}

export function getSectorPrice(state: GameState, sector: SectorId): number {
  const cfg = SECTOR_CONFIGS[sector];
  const idx = state.sectorTrackIndices[sector];
  return cfg.track[idx];
}

export function getReksadanaLinkedSectors(state: GameState): [SectorId, SectorId] {
  return [state.sectorOrder[1], state.sectorOrder[2]];
}

export function getReksadanaPrice(state: GameState): number {
  const [left, right] = getReksadanaLinkedSectors(state);
  return Math.floor((getSectorPrice(state, left) + getSectorPrice(state, right)) / 2);
}

export function getAssetPrice(state: GameState, asset: AssetId): number {
  if (asset === 'reksadana') {
    return getReksadanaPrice(state);
  }
  return getSectorPrice(state, asset);
}

export function getAssetDisplayName(asset: AssetId): string {
  if (asset === 'reksadana') return 'Reksadana';
  return SECTOR_CONFIGS[asset].name;
}

export function getActivePlayerId(state: GameState): string | null {
  if (state.phase !== 'action') return null;
  return state.turnOrder[state.activeTurnPointer] ?? null;
}

let globalLogSeq = 0;
let globalBotSeq = 0;

export function pushLog(
  state: GameState,
  text: string,
  tone: GameLogEntry['tone'] = 'neutral'
): void {
  const now = Date.now();
  state.logs.unshift({
    id: `log_${++globalLogSeq}`,
    week: state.week,
    phase: state.phase,
    timestamp: now,
    text,
    tone,
  });
  if (state.logs.length > 1500) {
    state.logs.length = 1500;
  }
}

export function createPlayer(
  name: string,
  index: number,
  isBot = false,
  botDifficulty?: BotDifficulty
): PlayerState {
  const botId = isBot ? ++globalBotSeq : 0;
  return {
    id: isBot ? `bot_${botId}` : `p_${crypto.randomBytes(5).toString('hex')}`,
    name: name.trim().slice(0, 20),
    reconnectToken: isBot
      ? `bot_tok_${botId}`
      : crypto.randomBytes(12).toString('hex'),
    avatarColor: PLAYER_AVATAR_COLORS[index % PLAYER_AVATAR_COLORS.length],
    isBot,
    botDifficulty: isBot ? normalizeBotDifficulty(botDifficulty) : undefined,
    connected: true,
    coins: INITIAL_COINS,
    debts: 0,
    shares: createEmptyShares(),
    currentBid: null,
    hasConfirmedSell: false,
    isSkippedThisActionPhase: false,
    peekedEconomy: null,
  };
}

export interface HostAccountInfo {
  id: string;
  name: string;
  reconnectToken: string;
  isPlaying: boolean;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function sanitizeTimerConfig(
  current: TimerConfig,
  patch: Partial<TimerConfig>
): TimerConfig {
  const preset = patch.preset;
  if (
    preset === 'standard' ||
    preset === 'blitz' ||
    preset === 'relaxed' ||
    preset === 'off'
  ) {
    return cloneTimerPreset(preset);
  }

  const enabled =
    patch.enabled !== undefined ? Boolean(patch.enabled) : true;
  if (!enabled) {
    return cloneTimerPreset('off');
  }

  const orderDrawSec = clampInt(patch.orderDrawSec, current.orderDrawSec, 3, 120);
  const biddingSec = clampInt(patch.biddingSec, current.biddingSec, 3, 120);
  const actionSec = clampInt(patch.actionSec, current.actionSec, 3, 120);
  const sellSec = clampInt(patch.sellSec, current.sellSec, 3, 120);
  const economySec = clampInt(patch.economySec, current.economySec, 5, 120);
  const economyReadLockSec = clampInt(
    patch.economyReadLockSec,
    current.economyReadLockSec,
    0,
    Math.min(30, economySec)
  );

  // Deteksi otomatis bila cocok dengan salah satu preset bawaan
  const presetKeys: Array<Exclude<TimerPresetId, 'custom' | 'off'>> = [
    'standard',
    'blitz',
    'relaxed',
  ];
  for (const key of presetKeys) {
    const ref = TIMER_PRESET_META[key].config;
    if (
      ref.orderDrawSec === orderDrawSec &&
      ref.biddingSec === biddingSec &&
      ref.actionSec === actionSec &&
      ref.sellSec === sellSec &&
      ref.economySec === economySec &&
      ref.economyReadLockSec === economyReadLockSec
    ) {
      return { ...ref };
    }
  }

  return {
    enabled: true,
    preset: 'custom',
    orderDrawSec,
    biddingSec,
    actionSec,
    sellSec,
    economySec,
    economyReadLockSec,
  };
}

export function updateTimerConfig(
  state: GameState,
  patch: Partial<TimerConfig>
): TimerConfig {
  if (state.phase !== 'lobby') {
    throw new Error('Pengaturan timer hanya dapat diubah saat berada di Lobby.');
  }
  state.timerConfig = sanitizeTimerConfig(state.timerConfig, patch);
  return { ...state.timerConfig };
}

export function createInitialGameState(
  roomCode: string,
  hostName: string,
  options?: { hostOnly?: boolean; timerConfig?: Partial<TimerConfig> }
): { state: GameState; host: PlayerState | null; hostAccount: HostAccountInfo } {
  const hostOnly = Boolean(options?.hostOnly);
  const cleanHostName = hostName.trim().slice(0, 20) || 'Host';
  const baseTimer = cloneTimerPreset('standard');
  const timerConfig = options?.timerConfig
    ? sanitizeTimerConfig(baseTimer, options.timerConfig)
    : baseTimer;

  if (hostOnly) {
    const hostId = `host_${crypto.randomBytes(5).toString('hex')}`;
    const reconnectToken = crypto.randomBytes(12).toString('hex');
    const state: GameState = {
      roomCode,
      hostId,
      hostName: cleanHostName,
      hostIsPlaying: false,
      phase: 'lobby',
      week: 0,
      maxWeeks: MAX_WEEKS,
      timerConfig,
      sectorOrder: [...SECTOR_IDS],
      sectorTrackIndices: {
        keuangan: SECTOR_CONFIGS.keuangan.startIndex,
        konsumer: SECTOR_CONFIGS.konsumer.startIndex,
        agrikultur: SECTOR_CONFIGS.agrikultur.startIndex,
        tambang: SECTOR_CONFIGS.tambang.startIndex,
      },
      players: [],
      turnOrder: [],
      previousTurnOrder: [],
      activeTurnPointer: 0,
      marketDeck: [],
      marketCards: [],
      discardedMarketCards: [],
      economyDeck: [],
      discardedEconomyCards: [],
      economySectorStackCounts: createSectorStacks(0),
      orderDrawSlots: [],
      initialOrderResults: [],
      lastBiddingResults: [],
      lastEconomySummary: null,
      eventSeq: 0,
      lastTabletopEvent: null,
      logs: [],
      finalStandings: [],
    };
    pushLog(
      state,
      `${cleanHostName} membuat room ${roomCode} sebagai Host & Juri (tidak ikut bermain).`,
      'special'
    );
    return {
      state,
      host: null,
      hostAccount: {
        id: hostId,
        name: cleanHostName,
        reconnectToken,
        isPlaying: false,
      },
    };
  }

  const host = createPlayer(cleanHostName, 0, false);
  const state: GameState = {
    roomCode,
    hostId: host.id,
    hostName: host.name,
    hostIsPlaying: true,
    phase: 'lobby',
    week: 0,
    maxWeeks: MAX_WEEKS,
    timerConfig,
    sectorOrder: [...SECTOR_IDS],
    sectorTrackIndices: {
      keuangan: SECTOR_CONFIGS.keuangan.startIndex,
      konsumer: SECTOR_CONFIGS.konsumer.startIndex,
      agrikultur: SECTOR_CONFIGS.agrikultur.startIndex,
      tambang: SECTOR_CONFIGS.tambang.startIndex,
    },
    players: [host],
    turnOrder: [host.id],
    previousTurnOrder: [host.id],
    activeTurnPointer: 0,
    marketDeck: [],
    marketCards: [],
    discardedMarketCards: [],
    economyDeck: [],
    discardedEconomyCards: [],
    economySectorStackCounts: createSectorStacks(0),
    orderDrawSlots: [],
    initialOrderResults: [],
    lastBiddingResults: [],
    lastEconomySummary: null,
    eventSeq: 0,
    lastTabletopEvent: null,
    logs: [],
    finalStandings: [],
  };

  pushLog(state, `${host.name} membuat room ${roomCode}.`, 'neutral');
  return {
    state,
    host,
    hostAccount: {
      id: host.id,
      name: host.name,
      reconnectToken: host.reconnectToken,
      isPlaying: true,
    },
  };
}

export function addPlayerToLobby(
  state: GameState,
  name: string,
  isBot = false,
  botDifficulty?: BotDifficulty
): PlayerState {
  if (state.phase !== 'lobby') {
    throw new Error('Permainan sudah dimulai. Tidak bisa bergabung lagi.');
  }
  if (state.players.length >= MAX_PLAYERS) {
    throw new Error(`Room sudah penuh (maksimal ${MAX_PLAYERS} pemain).`);
  }
  const cleanName = name.trim().slice(0, 20);
  if (!cleanName) {
    throw new Error('Nama pemain tidak boleh kosong.');
  }
  const duplicate = state.players.some(
    (p) => p.name.toLowerCase() === cleanName.toLowerCase()
  );
  if (duplicate) {
    throw new Error(`Nama "${cleanName}" sudah dipakai di room ini.`);
  }

  const resolvedDiff = isBot ? normalizeBotDifficulty(botDifficulty) : undefined;
  const player = createPlayer(cleanName, state.players.length, isBot, resolvedDiff);
  state.players.push(player);
  state.turnOrder.push(player.id);
  const botTag = resolvedDiff
    ? ` (Bot · ${BOT_DIFFICULTY_META[resolvedDiff].shortLabel})`
    : '';
  pushLog(state, `${player.name}${botTag} bergabung ke room.`, 'neutral');
  return player;
}

export function updateBotDifficulty(
  state: GameState,
  targetPlayerId: string,
  difficulty: BotDifficulty
): PlayerState {
  if (state.phase !== 'lobby') {
    throw new Error('Level kesulitan bot hanya dapat diubah saat berada di lobby.');
  }
  const player = state.players.find((p) => p.id === targetPlayerId);
  if (!player) {
    throw new Error('Bot tidak ditemukan di room ini.');
  }
  if (!player.isBot) {
    throw new Error('Hanya pemain Bot AI yang memiliki level kesulitan.');
  }
  const nextDiff = normalizeBotDifficulty(difficulty);
  if (player.botDifficulty === nextDiff) return player;
  player.botDifficulty = nextDiff;
  pushLog(
    state,
    `Level ${player.name} diubah ke ${BOT_DIFFICULTY_META[nextDiff].label}.`,
    'neutral'
  );
  return player;
}

export function removePlayerFromLobby(
  state: GameState,
  targetPlayerId: string
): void {
  if (state.phase !== 'lobby') {
    throw new Error('Hanya bisa mengeluarkan pemain saat di lobby.');
  }
  const idx = state.players.findIndex((p) => p.id === targetPlayerId);
  if (idx === -1) return;
  const [removed] = state.players.splice(idx, 1);
  state.turnOrder = state.turnOrder.filter((id) => id !== targetPlayerId);
  if (state.hostIsPlaying && state.hostId === targetPlayerId && state.players.length > 0) {
    const nextHuman = state.players.find((p) => !p.isBot) ?? state.players[0];
    state.hostId = nextHuman.id;
    state.hostName = nextHuman.name;
  }
  pushLog(state, `${removed.name} keluar dari room.`, 'neutral');
}

function dealWeeklyMarketCards(state: GameState): void {
  const dealCount = Math.min(state.players.length * 2, state.marketDeck.length);
  state.marketCards = state.marketDeck.splice(0, dealCount);
}

export function startGame(state: GameState, rng: RngFn = Math.random): void {
  if (state.phase !== 'lobby') {
    throw new Error('Permainan sudah berjalan.');
  }
  if (state.players.length < MIN_PLAYERS || state.players.length > MAX_PLAYERS) {
    throw new Error(
      `Stocklab membutuhkan ${MIN_PLAYERS} sampai ${MAX_PLAYERS} pemain.`
    );
  }

  // Shuffle 4 sektor — Reksadana otomatis berada di tengah (antara slot 1 & 2)
  state.sectorOrder = shuffle(SECTOR_IDS, rng);
  state.sectorTrackIndices = {
    keuangan: SECTOR_CONFIGS.keuangan.startIndex,
    konsumer: SECTOR_CONFIGS.konsumer.startIndex,
    agrikultur: SECTOR_CONFIGS.agrikultur.startIndex,
    tambang: SECTOR_CONFIGS.tambang.startIndex,
  };

  state.marketDeck = shuffle(createMarketDeck(), rng);
  state.marketCards = [];
  state.discardedMarketCards = [];
  state.economyDeck = shuffle(createEconomyDeck(), rng);
  state.discardedEconomyCards = [];
  state.economySectorStackCounts = createSectorStacks(0);
  state.initialOrderResults = [];
  state.lastBiddingResults = [];
  state.lastEconomySummary = null;
  state.eventSeq = 0;
  state.lastTabletopEvent = null;
  state.finalStandings = [];
  state.logs = [];

  for (const p of state.players) {
    p.coins = INITIAL_COINS;
    p.debts = 0;
    p.shares = createEmptyShares();
    p.currentBid = null;
    p.hasConfirmedSell = false;
    p.isSkippedThisActionPhase = false;
    p.peekedEconomy = null;
  }

  // Siapkan kartu urutan tertutup 1..N (sesuai jumlah pemain) untuk dipilih sebelum Bidding Minggu 1
  const rankValues = Array.from(
    { length: state.players.length },
    (_, i) => i + 1
  );
  const shuffledRanks = shuffle(rankValues, rng);
  state.orderDrawSlots = shuffledRanks.map((value, slotIndex) => ({
    slotIndex,
    value,
    pickedByPlayerId: null,
  }));

  state.turnOrder = state.players.map((p) => p.id);
  state.previousTurnOrder = [...state.turnOrder];
  state.activeTurnPointer = 0;
  state.week = 1;
  state.phase = 'order_draw';

  const [leftRek, rightRek] = getReksadanaLinkedSectors(state);
  pushLog(
    state,
    `Permainan dimulai! Susunan papan: ${SECTOR_CONFIGS[state.sectorOrder[0]].name} · ${SECTOR_CONFIGS[leftRek].name} · [Reksadana] · ${SECTOR_CONFIGS[rightRek].name} · ${SECTOR_CONFIGS[state.sectorOrder[3]].name}.`,
    'special'
  );
  if (state.timerConfig.enabled) {
    const tc = state.timerConfig;
    const presetLabel =
      tc.preset === 'custom'
        ? 'Custom'
        : TIMER_PRESET_META[tc.preset].label;
    pushLog(
      state,
      `Timer aktif (${presetLabel}): Urutan ${tc.orderDrawSec} dtk · Bidding ${tc.biddingSec} dtk · Aksi ${tc.actionSec} dtk/giliran · Jual ${tc.sellSec} dtk · Ekonomi ${tc.economySec} dtk (kunci baca ${tc.economyReadLockSec} dtk).`,
      'neutral'
    );
  } else {
    pushLog(state, 'Mode Tanpa Timer aktif (waktu bebas).', 'neutral');
  }
  pushLog(
    state,
    `Pilih Kartu Urutan (1–${state.players.length}) dimulai! Setiap pemain memilih 1 kartu tertutup untuk menentukan urutan tie-breaker Bidding Minggu 1.`,
    'neutral'
  );
}

export function pickOrderCard(
  state: GameState,
  playerId: string,
  slotIndex: number
): boolean {
  if (state.phase !== 'order_draw') {
    throw new Error('Saat ini bukan fase pemilihan kartu urutan.');
  }
  const player = getPlayerOrThrow(state, playerId);

  const alreadyPicked = state.orderDrawSlots.some(
    (s) => s.pickedByPlayerId === playerId
  );
  if (alreadyPicked) {
    throw new Error('Kamu sudah memilih kartu urutan.');
  }

  const slot = state.orderDrawSlots.find((s) => s.slotIndex === slotIndex);
  if (!slot) {
    throw new Error('Kartu urutan tidak valid.');
  }
  if (slot.pickedByPlayerId !== null) {
    throw new Error('Kartu ini sudah dipilih pemain lain. Pilih kartu tertutup lainnya!');
  }

  slot.pickedByPlayerId = player.id;

  const allPicked = state.orderDrawSlots.every(
    (s) => s.pickedByPlayerId !== null
  );
  if (!allPicked) {
    return false;
  }

  // Semua pemain sudah memilih — buka seluruh kartu urutan & urutkan 1..N!
  const sortedSlots = [...state.orderDrawSlots].sort(
    (a, b) => a.value - b.value
  );
  state.turnOrder = sortedSlots.map((s) => s.pickedByPlayerId!);
  state.previousTurnOrder = [...state.turnOrder];

  const results: OrderDrawResultEntry[] = sortedSlots.map((s) => {
    const p = getPlayerOrThrow(state, s.pickedByPlayerId!);
    return {
      slotIndex: s.slotIndex,
      rank: s.value,
      playerId: p.id,
      playerName: p.name,
    };
  });
  state.initialOrderResults = results;

  const orderSummary = results
    .map((r) => `#${r.rank} ${r.playerName}`)
    .join(' · ');
  pushLog(
    state,
    `Kartu Urutan Awal dibuka: ${orderSummary} (berlaku sebagai tie-breaker Bidding Minggu 1).`,
    'special'
  );

  // Bagikan masing-masing 6 kartu Ekonomi tertutup ke bawah tiap sektor & kartu bursa sebelum Bidding
  state.economySectorStackCounts = createSectorStacks(MAX_WEEKS);
  state.phase = 'bidding';
  dealWeeklyMarketCards(state);
  emitTabletopEvent(state, {
    kind: 'order_revealed',
    headline: `Urutan Awal dibuka! 6 kartu Ekonomi dibagikan ke tiap sektor & ${state.marketCards.length} kartu Aksi ditarik ke meja.`,
    coinTransfers: [],
  });
  pushLog(
    state,
    `Minggu 1 — 6 kartu Ekonomi dibagikan di bawah tiap sektor & ${state.marketCards.length} kartu bursa dibuka di meja! Fase Bidding dimulai (minimal 1 koin).`,
    'neutral'
  );

  return true;
}

export function restartToLobby(state: GameState): void {
  state.phase = 'lobby';
  state.week = 0;
  state.marketDeck = [];
  state.marketCards = [];
  state.discardedMarketCards = [];
  state.economyDeck = [];
  state.discardedEconomyCards = [];
  state.economySectorStackCounts = createSectorStacks(0);
  state.orderDrawSlots = [];
  state.initialOrderResults = [];
  state.lastBiddingResults = [];
  state.lastEconomySummary = null;
  state.lastTabletopEvent = null;
  state.finalStandings = [];
  for (const p of state.players) {
    p.coins = INITIAL_COINS;
    p.debts = 0;
    p.shares = createEmptyShares();
    p.currentBid = null;
    p.hasConfirmedSell = false;
    p.isSkippedThisActionPhase = false;
    p.peekedEconomy = null;
  }
  pushLog(state, 'Kembali ke Lobby untuk permainan baru.', 'special');
}

export function getPlayerOrThrow(state: GameState, playerId: string): PlayerState {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) {
    throw new Error('Pemain tidak ditemukan.');
  }
  return player;
}

export function takeDebt(state: GameState, playerId: string): void {
  if (
    state.phase !== 'bidding' &&
    state.phase !== 'action' &&
    state.phase !== 'sell'
  ) {
    throw new Error('Utang hanya dapat diambil selama permainan berlangsung.');
  }
  const player = getPlayerOrThrow(state, playerId);
  if (player.debts >= MAX_DEBTS_PER_PLAYER) {
    throw new Error(
      `Jatah utang habis (maksimal ${MAX_DEBTS_PER_PLAYER} kali per permainan).`
    );
  }
  player.debts += 1;
  player.coins += DEBT_PRINCIPAL;
  emitTabletopEvent(state, {
    kind: 'debt_taken',
    actorPlayerId: player.id,
    actorName: player.name,
    headline: `${player.name} mengambil Utang #${player.debts} (+${DEBT_PRINCIPAL} koin dari Bank).`,
    coinTransfers: [
      {
        from: 'bank',
        to: player.id,
        amount: DEBT_PRINCIPAL,
        reason: `Utang #${player.debts}`,
      },
    ],
  });
  pushLog(
    state,
    `${player.name} mengambil Utang #${player.debts} (+${DEBT_PRINCIPAL} koin; tagihan akhir ${DEBT_REPAYMENT} koin).`,
    'warn'
  );
}

export function submitBid(
  state: GameState,
  playerId: string,
  amount: number
): boolean {
  if (state.phase !== 'bidding') {
    throw new Error('Saat ini bukan Fase Bidding.');
  }
  const player = getPlayerOrThrow(state, playerId);
  if (player.currentBid !== null) {
    throw new Error('Kamu sudah mengirim tawaran minggu ini.');
  }
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error('Tawaran harus bilangan bulat positif kelipatan 1.');
  }

  const canBidZeroEmergency =
    player.coins < 1 && player.debts >= MAX_DEBTS_PER_PLAYER;

  if (amount < 1 && !canBidZeroEmergency) {
    throw new Error(
      'Minimal bidding adalah 1 koin (tidak boleh 0). Jika koin habis, ambil Utang dulu.'
    );
  }
  if (amount > player.coins) {
    throw new Error('Koin tidak mencukupi untuk tawaran tersebut.');
  }

  player.currentBid = amount;

  // Cek apakah semua pemain sudah mengirim bid
  const allSubmitted = state.players.every((p) => p.currentBid !== null);
  if (!allSubmitted) {
    return false;
  }

  resolveBiddingPhase(state);
  return true;
}

function resolveBiddingPhase(state: GameState): void {
  const prevOrder = [...state.turnOrder];
  state.previousTurnOrder = prevOrder;

  const entries = state.players.map((p) => ({
    player: p,
    bid: p.currentBid ?? 0,
    prevIdx: prevOrder.indexOf(p.id),
  }));

  // Bayar semua uang bidding ke bank
  for (const e of entries) {
    e.player.coins -= e.bid;
    e.player.currentBid = null;
  }

  // Urutkan bid tertinggi dulu; jika seri, urutan sebelumnya lebih kecil jalan duluan
  entries.sort((a, b) => {
    if (b.bid !== a.bid) return b.bid - a.bid;
    return a.prevIdx - b.prevIdx;
  });

  state.turnOrder = entries.map((e) => e.player.id);
  state.lastBiddingResults = entries.map((e, idx) => ({
    playerId: e.player.id,
    playerName: e.player.name,
    bid: e.bid,
    previousRank: e.prevIdx + 1,
    newRank: idx + 1,
  }));

  emitTabletopEvent(state, {
    kind: 'bidding_resolved',
    actorPlayerId: entries[0]?.player.id,
    actorName: entries[0]?.player.name,
    headline: `Bidding Minggu ${state.week} selesai — ${entries[0]?.player.name ?? 'Pemain'} memimpin antrian!`,
    coinTransfers: entries
      .filter((e) => e.bid > 0)
      .map((e) => ({
        from: e.player.id,
        to: 'bank',
        amount: e.bid,
        reason: `Bidding M${state.week}`,
      })),
  });

  const summaryText = state.lastBiddingResults
    .map((r) => `#${r.newRank} ${r.playerName} (${r.bid} koin)`)
    .join(' · ');
  pushLog(state, `Hasil Bidding Minggu ${state.week}: ${summaryText}`, 'special');

  // Kartu bursa sudah dibagikan sebelum Bidding; fallback jika belum ada
  if (state.marketCards.length === 0) {
    dealWeeklyMarketCards(state);
  }
  for (const p of state.players) {
    p.isSkippedThisActionPhase = false;
    p.hasConfirmedSell = false;
  }
  state.activeTurnPointer = 0;
  state.phase = 'action';

  pushLog(
    state,
    `Fase Bursa dimulai (${state.marketCards.length} kartu di meja). Giliran pertama: ${getPlayerOrThrow(state, state.turnOrder[0]).name}.`,
    'neutral'
  );
}

export function getValidAkuisisiTargets(
  state: GameState,
  actorId: string
): Array<{ targetPlayerId: string; targetName: string; sector: SectorId; compensation: number }> {
  const actor = getPlayerOrThrow(state, actorId);
  const results: Array<{
    targetPlayerId: string;
    targetName: string;
    sector: SectorId;
    compensation: number;
  }> = [];

  for (const target of state.players) {
    if (target.id === actorId) continue;
    for (const sector of SECTOR_IDS) {
      const targetCount = target.shares[sector];
      const actorCount = actor.shares[sector];
      if (targetCount >= 1 && actorCount >= targetCount) {
        results.push({
          targetPlayerId: target.id,
          targetName: target.name,
          sector,
          compensation: Math.floor(getSectorPrice(state, sector) / 2),
        });
      }
    }
  }
  return results;
}

export function playActionTurn(
  state: GameState,
  playerId: string,
  payload: ActionPlayPayload
): void {
  if (state.phase !== 'action') {
    throw new Error('Saat ini bukan Fase Bursa / Aksi.');
  }
  const activeId = getActivePlayerId(state);
  if (activeId !== playerId) {
    throw new Error('Bukan giliranmu saat ini.');
  }

  const player = getPlayerOrThrow(state, playerId);
  const cardIndex = state.marketCards.findIndex((c) => c.id === payload.cardId);
  if (cardIndex === -1) {
    throw new Error('Kartu tidak tersedia di bursa.');
  }
  const card = state.marketCards[cardIndex];

  if (payload.mode === 'keep') {
    let fee = 0;
    if (card.action === 'trading_fee') {
      fee = player.shares[card.sector] + 1;
      if (player.coins < fee) {
        if (player.debts < MAX_DEBTS_PER_PLAYER) {
          throw new Error(
            `Koin tidak cukup untuk membayar Trading Fee (${fee} koin). Ambil Utang dulu atau gunakan sebagai Kartu Aksi.`
          );
        }
        // Proteksi anti-softlock bila jatah utang sudah 5/5
        fee = player.coins;
      }
    }

    state.marketCards.splice(cardIndex, 1);
    player.shares[card.sector] += 1;
    if (fee > 0) {
      player.coins -= fee;
      pushLog(
        state,
        `${player.name} menyimpan 1 saham ${getAssetDisplayName(card.sector)} (Trading Fee: bayar ${fee} koin).`,
        'warn'
      );
    } else {
      pushLog(
        state,
        `${player.name} mengambil & menyimpan 1 saham ${getAssetDisplayName(card.sector)}.`,
        'neutral'
      );
    }
    emitTabletopEvent(state, {
      kind: 'card_kept',
      actorPlayerId: player.id,
      actorName: player.name,
      card: { ...card },
      headline:
        fee > 0
          ? `${player.name} menyimpan ${getAssetDisplayName(card.sector)} (bayar Trading Fee ${fee} koin).`
          : `${player.name} mengambil saham ${getAssetDisplayName(card.sector)}.`,
      coinTransfers:
        fee > 0
          ? [{ from: player.id, to: 'bank', amount: fee, reason: 'Trading Fee' }]
          : [],
    });
  } else if (payload.mode === 'use_action') {
    executeActionCard(state, player, card, cardIndex, payload);
  } else {
    throw new Error('Mode aksi tidak dikenal.');
  }

  advanceActionTurn(state);
}

function executeActionCard(
  state: GameState,
  player: PlayerState,
  card: MarketCard,
  cardIndex: number,
  payload: ActionPlayPayload
): void {
  switch (card.action) {
    case 'info_bursa': {
      const chosenSectors = payload.infoBursaSectors;
      if (!chosenSectors || chosenSectors.length !== 2) {
        throw new Error('Pilih 2 sektor saham yang ingin diintip kartu ekonominya.');
      }
      const [s1, s2] = chosenSectors;
      if (!SECTOR_IDS.includes(s1) || !SECTOR_IDS.includes(s2)) {
        throw new Error('Sektor pilihan Info Bursa tidak valid (bukan Reksadana).');
      }
      if (s1 === s2) {
        throw new Error('Pilih 2 sektor yang berbeda untuk Info Bursa.');
      }

      state.marketCards.splice(cardIndex, 1);
      state.discardedMarketCards.push(card);
      player.coins += 2;

      const newlyPeeked = [s1, s2].map((sec) => {
        const slotIndex = state.sectorOrder.indexOf(sec);
        const ecoCard = state.economyDeck[slotIndex];
        if (!ecoCard) {
          throw new Error('Kartu ekonomi untuk sektor tersebut tidak tersedia.');
        }
        return {
          slotIndex,
          sector: sec,
          card: ecoCard,
        };
      });

      // Gabungkan bila pemain memakai Info Bursa lebih dari sekali dalam minggu yang sama
      const mergedMap = new Map<number, (typeof newlyPeeked)[number]>();
      for (const existing of player.peekedEconomy ?? []) {
        mergedMap.set(existing.slotIndex, existing);
      }
      for (const item of newlyPeeked) {
        mergedMap.set(item.slotIndex, item);
      }
      player.peekedEconomy = [...mergedMap.values()].sort(
        (a, b) => a.slotIndex - b.slotIndex
      );

      emitTabletopEvent(state, {
        kind: 'action_used',
        actorPlayerId: player.id,
        actorName: player.name,
        card: { ...card },
        headline: `${player.name} memakai Info Bursa (+2 koin & mengintip 2 sektor)!`,
        coinTransfers: [
          { from: 'bank', to: player.id, amount: 2, reason: 'Info Bursa' },
        ],
      });
      pushLog(
        state,
        `${player.name} menggunakan Info Bursa (+2 koin & mengintip kartu ekonomi ${SECTOR_CONFIGS[s1].name} & ${SECTOR_CONFIGS[s2].name} secara rahasia).`,
        'good'
      );
      break;
    }

    case 'rumor': {
      const rawMoves =
        payload.rumorMoves && payload.rumorMoves.length > 0
          ? payload.rumorMoves
          : payload.targetSector && payload.direction
          ? [{ sector: payload.targetSector, delta: payload.direction }]
          : null;

      if (!rawMoves || (rawMoves.length !== 1 && rawMoves.length !== 2)) {
        throw new Error(
          'Rumor harus memilih 1 sektor (±2 poin) atau 2 sektor berbeda (±1 poin masing-masing).'
        );
      }

      if (rawMoves.length === 1) {
        const m = rawMoves[0];
        if (!SECTOR_IDS.includes(m.sector)) {
          throw new Error('Pilih sektor saham (bukan Reksadana) untuk kartu Rumor.');
        }
        if (m.delta !== -2 && m.delta !== 2) {
          throw new Error('Perubahan Rumor untuk 1 sektor harus +2 atau -2 poin.');
        }
      } else {
        const [m1, m2] = rawMoves;
        if (!SECTOR_IDS.includes(m1.sector) || !SECTOR_IDS.includes(m2.sector)) {
          throw new Error('Pilih 2 sektor saham (bukan Reksadana) untuk kartu Rumor.');
        }
        if (m1.sector === m2.sector) {
          throw new Error(
            'Untuk mode 2 sektor, pilih 2 sektor berbeda (atau gunakan mode 1 sektor ±2 poin).'
          );
        }
        if ((m1.delta !== -1 && m1.delta !== 1) || (m2.delta !== -1 && m2.delta !== 1)) {
          throw new Error('Pada mode 2 sektor, masing-masing sektor hanya dapat berubah ±1 poin.');
        }
      }

      // Validasi seluruh langkah tidak memicu Stock Crash / Stock Split sebelum mutasi
      const planned = rawMoves.map((m) => {
        const cfg = SECTOR_CONFIGS[m.sector];
        const currentIdx = state.sectorTrackIndices[m.sector];
        const nextIdx = currentIdx + m.delta;
        if (nextIdx < 0 || nextIdx >= cfg.track.length) {
          throw new Error(
            `Rumor tidak dapat memicu ${nextIdx < 0 ? 'Stock Crash' : 'Stock Split'} pada ${cfg.name}.`
          );
        }
        return {
          sector: m.sector,
          cfg,
          delta: m.delta,
          oldPrice: cfg.track[currentIdx],
          newPrice: cfg.track[nextIdx],
          nextIdx,
        };
      });

      state.marketCards.splice(cardIndex, 1);
      state.discardedMarketCards.push(card);
      for (const step of planned) {
        state.sectorTrackIndices[step.sector] = step.nextIdx;
      }

      const desc = planned
        .map(
          (s) =>
            `${s.cfg.name} ${s.delta > 0 ? 'naik' : 'turun'} ${Math.abs(s.delta)} poin (${s.oldPrice} → ${s.newPrice})`
        )
        .join(', ');
      const netDelta = planned.reduce((acc, s) => acc + s.delta, 0);

      emitTabletopEvent(state, {
        kind: 'action_used',
        actorPlayerId: player.id,
        actorName: player.name,
        card: { ...card },
        targetSectors: planned.map((s) => s.sector),
        headline: `${player.name} memakai Rumor: ${desc}`,
        coinTransfers: [],
      });
      pushLog(
        state,
        `${player.name} menggunakan Rumor: ${desc}.`,
        netDelta > 0 ? 'good' : netDelta < 0 ? 'bad' : 'special'
      );
      break;
    }

    case 'quickbuy': {
      const pickIds = payload.quickbuyCardIds;
      if (!pickIds || pickIds.length !== 2) {
        throw new Error('Quickbuy membutuhkan pilihan tepat 2 kartu lain di bursa.');
      }
      const [id1, id2] = pickIds;
      if (id1 === id2 || id1 === card.id || id2 === card.id) {
        throw new Error('Pilih 2 kartu lain yang berbeda dari kartu Quickbuy.');
      }
      const c1 = state.marketCards.find((c) => c.id === id1);
      const c2 = state.marketCards.find((c) => c.id === id2);
      if (!c1 || !c2) {
        throw new Error('Salah satu kartu pilihan Quickbuy tidak ditemukan di bursa.');
      }

      // Kartu yang diambil melalui Quickbuy langsung disimpan sebagai saham
      // tanpa mengaktifkan efek kartu aksi (termasuk bebas biaya Trading Fee).
      state.marketCards = state.marketCards.filter(
        (c) => c.id !== card.id && c.id !== id1 && c.id !== id2
      );
      state.discardedMarketCards.push(card);

      player.shares[c1.sector] += 1;
      player.shares[c2.sector] += 1;
      player.isSkippedThisActionPhase = true;

      emitTabletopEvent(state, {
        kind: 'action_used',
        actorPlayerId: player.id,
        actorName: player.name,
        card: { ...card },
        secondaryCards: [{ ...c1 }, { ...c2 }],
        headline: `${player.name} memakai Quickbuy: ambil ${getAssetDisplayName(c1.sector)} & ${getAssetDisplayName(c2.sector)}!`,
        coinTransfers: [],
      });
      pushLog(
        state,
        `${player.name} menggunakan Quickbuy: langsung menyimpan ${getAssetDisplayName(c1.sector)} & ${getAssetDisplayName(c2.sector)} (bebas efek kartu aksi), lalu skip sisa Fase Bursa.`,
        'special'
      );
      break;
    }

    case 'trading_fee': {
      const sellAsset = payload.sellAsset;
      if (sellAsset === 'reksadana') {
        throw new Error(
          'Reksadana tidak dapat dijual menggunakan kartu Trading Fee — Reksadana terjual otomatis di akhir permainan.'
        );
      }
      if (!sellAsset || !SECTOR_IDS.includes(sellAsset as SectorId)) {
        throw new Error('Pilih 1 dari 4 sektor saham untuk dijual dengan kartu Trading Fee.');
      }
      const owned = player.shares[sellAsset];
      if (owned < 1) {
        throw new Error(`Kamu tidak memiliki saham ${getAssetDisplayName(sellAsset)}.`);
      }
      const qty = payload.sellQuantity ?? owned;
      if (!Number.isInteger(qty) || qty < 1 || qty > owned) {
        throw new Error(`Jumlah jual harus antara 1 sampai ${owned} lembar.`);
      }

      const unitPrice = getAssetPrice(state, sellAsset);
      const proceeds = qty * unitPrice;

      state.marketCards.splice(cardIndex, 1);
      state.discardedMarketCards.push(card);
      player.shares[sellAsset] -= qty;
      player.coins += proceeds;

      emitTabletopEvent(state, {
        kind: 'action_used',
        actorPlayerId: player.id,
        actorName: player.name,
        card: { ...card },
        targetSectors: [sellAsset as SectorId],
        headline: `${player.name} memakai Trading Fee: jual ${qty} ${getAssetDisplayName(sellAsset)} (+${proceeds} koin)!`,
        coinTransfers: [
          { from: 'bank', to: player.id, amount: proceeds, reason: 'Jual Trading Fee' },
        ],
      });
      pushLog(
        state,
        `${player.name} menggunakan Trading Fee: menjual ${qty} ${getAssetDisplayName(sellAsset)} di harga ${unitPrice} (+${proceeds} koin) sebelum Fase Jual.`,
        'good'
      );
      break;
    }

    case 'akuisisi': {
      const targetSector = payload.targetSector;
      const targetPlayerId = payload.targetPlayerId;
      if (!targetSector || !SECTOR_IDS.includes(targetSector)) {
        throw new Error('Akuisisi tidak berlaku untuk Reksadana. Pilih 1 dari 4 sektor saham.');
      }
      if (!targetPlayerId || targetPlayerId === player.id) {
        throw new Error('Pilih pemain lawan yang valid untuk Akuisisi.');
      }
      const target = getPlayerOrThrow(state, targetPlayerId);
      if (target.shares[targetSector] < 1) {
        throw new Error(
          `${target.name} tidak memiliki saham ${SECTOR_CONFIGS[targetSector].name}.`
        );
      }
      if (player.shares[targetSector] < target.shares[targetSector]) {
        throw new Error(
          `Syarat Akuisisi tidak terpenuhi: kamu (${player.shares[targetSector]}) harus memiliki saham ${SECTOR_CONFIGS[targetSector].name} minimal sama banyak dengan ${target.name} (${target.shares[targetSector]}).`
        );
      }

      const price = getSectorPrice(state, targetSector);
      const compensation = Math.floor(price / 2);

      state.marketCards.splice(cardIndex, 1);
      state.discardedMarketCards.push(card);
      target.shares[targetSector] -= 1;
      player.shares[targetSector] += 1;
      target.coins += compensation;

      emitTabletopEvent(state, {
        kind: 'action_used',
        actorPlayerId: player.id,
        actorName: player.name,
        targetPlayerId: target.id,
        targetName: target.name,
        card: { ...card },
        targetSectors: [targetSector],
        headline: `${player.name} mengakuisisi 1 ${SECTOR_CONFIGS[targetSector].name} dari ${target.name} (kompensasi Bank +${compensation} koin)!`,
        coinTransfers:
          compensation > 0
            ? [{ from: 'bank', to: target.id, amount: compensation, reason: 'Kompensasi Akuisisi' }]
            : [],
      });
      pushLog(
        state,
        `${player.name} mengakuisisi 1 saham ${SECTOR_CONFIGS[targetSector].name} milik ${target.name}! Bank membayar kompensasi ${compensation} koin ke ${target.name}.`,
        'special'
      );
      break;
    }
  }
}

function advanceActionTurn(state: GameState): void {
  if (state.marketCards.length === 0) {
    enterSellPhase(state);
    return;
  }

  const total = state.turnOrder.length;
  for (let offset = 1; offset <= total; offset++) {
    const nextIdx = (state.activeTurnPointer + offset) % total;
    const candidate = getPlayerOrThrow(state, state.turnOrder[nextIdx]);
    if (!candidate.isSkippedThisActionPhase) {
      state.activeTurnPointer = nextIdx;
      return;
    }
  }

  // Semua pemain sudah skip (mis. semua pakai Quickbuy)
  if (state.marketCards.length > 0) {
    state.discardedMarketCards.push(...state.marketCards);
    state.marketCards = [];
  }
  enterSellPhase(state);
}

function enterSellPhase(state: GameState): void {
  state.phase = 'sell';
  for (const p of state.players) {
    p.hasConfirmedSell = false;
  }
  pushLog(
    state,
    `Fase Bursa Minggu ${state.week} selesai. Memasuki Fase Jual (sebelum kartu Ekonomi dibuka).`,
    'neutral'
  );
}

export function submitSellOrder(
  state: GameState,
  playerId: string,
  orders: SellOrderPayload
): boolean {
  if (state.phase !== 'sell') {
    throw new Error('Saat ini bukan Fase Jual.');
  }
  const player = getPlayerOrThrow(state, playerId);
  if (player.hasConfirmedSell) {
    throw new Error('Kamu sudah menyelesaikan Fase Jual minggu ini.');
  }

  if ((orders.reksadana ?? 0) > 0) {
    throw new Error(
      'Reksadana tidak dapat dijual saat Fase Jual — Reksadana akan terjual otomatis di akhir permainan.'
    );
  }

  // Validasi semua order dulu sebelum mutasi (hanya 4 sektor saham; Reksadana cair otomatis di akhir game)
  const normalized: Array<{ asset: SectorId; qty: number; price: number }> = [];
  for (const asset of SECTOR_IDS) {
    const rawQty = orders[asset] ?? 0;
    if (!Number.isInteger(rawQty) || rawQty < 0) {
      throw new Error(`Jumlah jual ${getAssetDisplayName(asset)} tidak valid.`);
    }
    if (rawQty > player.shares[asset]) {
      throw new Error(
        `Jumlah jual ${getAssetDisplayName(asset)} (${rawQty}) melebihi kepemilikan (${player.shares[asset]}).`
      );
    }
    if (rawQty > 0) {
      normalized.push({
        asset,
        qty: rawQty,
        price: getAssetPrice(state, asset),
      });
    }
  }

  let totalProceeds = 0;
  const parts: string[] = [];
  for (const item of normalized) {
    player.shares[item.asset] -= item.qty;
    const sub = item.qty * item.price;
    player.coins += sub;
    totalProceeds += sub;
    parts.push(`${item.qty} ${getAssetDisplayName(item.asset)}`);
  }

  player.hasConfirmedSell = true;

  if (parts.length > 0) {
    emitTabletopEvent(state, {
      kind: 'shares_sold',
      actorPlayerId: player.id,
      actorName: player.name,
      targetSectors: normalized.map((n) => n.asset),
      headline: `${player.name} menjual ${parts.join(', ')} (+${totalProceeds} koin dari Bank).`,
      coinTransfers: [
        {
          from: 'bank',
          to: player.id,
          amount: totalProceeds,
          reason: 'Fase Jual',
        },
      ],
    });
    pushLog(
      state,
      `${player.name} menjual ${parts.join(', ')} (+${totalProceeds} koin).`,
      'good'
    );
  } else {
    pushLog(state, `${player.name} menahan seluruh saham di Fase Jual.`, 'neutral');
  }

  const allConfirmed = state.players.every((p) => p.hasConfirmedSell);
  if (!allConfirmed) {
    return false;
  }

  resolveEconomyPhase(state);
  return true;
}

function chargeMandatoryFee(
  _state: GameState,
  player: PlayerState,
  amount: number,
  reason: string,
  events: EconomyEventItem[]
): { paid: number; autoDebts: number; netCoinDelta: number } {
  if (amount <= 0) return { paid: 0, autoDebts: 0, netCoinDelta: 0 };
  let autoDebts = 0;
  while (player.coins < amount && player.debts < MAX_DEBTS_PER_PLAYER) {
    player.debts += 1;
    player.coins += DEBT_PRINCIPAL;
    autoDebts += 1;
  }
  if (autoDebts > 0) {
    events.push({
      id: `ev_${events.length + 1}`,
      category: 'cash',
      title: `Utang Otomatis (${player.name})`,
      detail: `${player.name} otomatis mengambil ${autoDebts} Utang (+${autoDebts * DEBT_PRINCIPAL} koin) untuk membayar ${reason}.`,
    });
  }
  const paid = Math.min(player.coins, amount);
  player.coins -= paid;
  return {
    paid,
    autoDebts,
    netCoinDelta: autoDebts * DEBT_PRINCIPAL - paid,
  };
}

interface PriceDeltaResult {
  change: EconomyStepSectorChange;
  playerImpacts: EconomyPlayerImpact[];
  detail: string;
}

function applyPriceDelta(
  state: GameState,
  sector: SectorId,
  delta: number,
  sourceTitle: string,
  events: EconomyEventItem[],
  slotFlags: Record<SectorId, { crash: boolean; split: boolean }>
): PriceDeltaResult {
  const cfg = SECTOR_CONFIGS[sector];
  const oldIdx = state.sectorTrackIndices[sector];
  const oldPrice = cfg.track[oldIdx];
  if (delta === 0) {
    return {
      change: {
        sector,
        priceBefore: oldPrice,
        priceAfter: oldPrice,
        deltaSteps: 0,
      },
      playerImpacts: [],
      detail: `${cfg.name} tetap di ${oldPrice}.`,
    };
  }

  const nextIdx = oldIdx + delta;
  const playerImpacts: EconomyPlayerImpact[] = [];

  if (nextIdx < 0) {
    // STOCK CRASH
    let wipedTotal = 0;
    for (const p of state.players) {
      const before = p.shares[sector];
      if (before > 0) {
        wipedTotal += before;
        p.shares[sector] = 0;
        playerImpacts.push({
          playerId: p.id,
          playerName: p.name,
          coinDelta: 0,
          shareDelta: -before,
          asset: sector,
          sharesBefore: before,
          sharesAfter: 0,
          debtDelta: 0,
          summaryText: `STOCK CRASH: ${before} lbr ${cfg.name} ditarik bandar (0 lbr)`,
          tone: 'bad',
        });
      }
    }
    state.sectorTrackIndices[sector] = cfg.startIndex;
    const newPrice = cfg.track[cfg.startIndex];
    slotFlags[sector].crash = true;
    const msg = `${cfg.name} jatuh melewati batas bawah (${oldPrice} ${delta} langkah) → STOCK CRASH! ${wipedTotal} lembar saham ditarik bandar, harga kembali ke 5.`;
    events.push({
      id: `ev_${events.length + 1}`,
      category: 'crash',
      sector,
      title: `STOCK CRASH — ${cfg.name}`,
      detail: msg,
    });
    pushLog(state, msg, 'bad');
    return {
      change: {
        sector,
        priceBefore: oldPrice,
        priceAfter: newPrice,
        deltaSteps: delta,
        triggeredCrash: true,
      },
      playerImpacts,
      detail: msg,
    };
  }

  if (nextIdx >= cfg.track.length) {
    // STOCK SPLIT
    let addedTotal = 0;
    for (const p of state.players) {
      const before = p.shares[sector];
      if (before > 0) {
        addedTotal += before;
        const after = before * 2;
        p.shares[sector] = after;
        playerImpacts.push({
          playerId: p.id,
          playerName: p.name,
          coinDelta: 0,
          shareDelta: before,
          asset: sector,
          sharesBefore: before,
          sharesAfter: after,
          debtDelta: 0,
          summaryText: `STOCK SPLIT ×2: ${cfg.name} ${before} → ${after} lbr (+${before})`,
          tone: 'good',
        });
      }
    }
    state.sectorTrackIndices[sector] = cfg.startIndex;
    const newPrice = cfg.track[cfg.startIndex];
    slotFlags[sector].split = true;
    const msg = `${cfg.name} melewati batas atas (${oldPrice} +${delta} langkah) → STOCK SPLIT! Seluruh saham dikali 2 (+${addedTotal} lembar), harga kembali ke 5.`;
    events.push({
      id: `ev_${events.length + 1}`,
      category: 'split',
      sector,
      title: `STOCK SPLIT — ${cfg.name}`,
      detail: msg,
    });
    pushLog(state, msg, 'special');
    return {
      change: {
        sector,
        priceBefore: oldPrice,
        priceAfter: newPrice,
        deltaSteps: delta,
        triggeredSplit: true,
      },
      playerImpacts,
      detail: msg,
    };
  }

  state.sectorTrackIndices[sector] = nextIdx;
  const newPrice = cfg.track[nextIdx];
  const msg = `${cfg.name} ${delta > 0 ? 'naik' : 'turun'} ${Math.abs(delta)} langkah: ${oldPrice} → ${newPrice}.`;
  events.push({
    id: `ev_${events.length + 1}`,
    category: 'price',
    sector,
    title: `${cfg.name} (${sourceTitle})`,
    detail: msg,
  });
  return {
    change: {
      sector,
      priceBefore: oldPrice,
      priceAfter: newPrice,
      deltaSteps: delta,
    },
    playerImpacts,
    detail: msg,
  };
}

function resolveEconomyPhase(state: GameState): void {
  const drawn = state.economyDeck.splice(0, 4);
  for (const s of state.sectorOrder) {
    state.economySectorStackCounts[s] = Math.max(
      0,
      (state.economySectorStackCounts[s] ?? 0) - 1
    );
  }
  if (drawn.length < 4) {
    throw new Error('Deck kartu ekonomi habis secara tidak terduga.');
  }
  state.discardedEconomyCards.push(...drawn);

  // Hapus intipan Info Bursa karena kartu ekonomi sekarang sudah dibuka
  for (const p of state.players) {
    p.peekedEconomy = null;
  }

  const snapshotPrices = (): Record<SectorId, number> => ({
    keuangan: getSectorPrice(state, 'keuangan'),
    konsumer: getSectorPrice(state, 'konsumer'),
    agrikultur: getSectorPrice(state, 'agrikultur'),
    tambang: getSectorPrice(state, 'tambang'),
  });
  const snapshotTrackIndices = (): Record<SectorId, number> => ({
    keuangan: state.sectorTrackIndices.keuangan,
    konsumer: state.sectorTrackIndices.konsumer,
    agrikultur: state.sectorTrackIndices.agrikultur,
    tambang: state.sectorTrackIndices.tambang,
  });

  const priceBeforeBySector = snapshotPrices();
  const initialSectorTrackIndices = snapshotTrackIndices();
  const reksadanaBefore = getReksadanaPrice(state);

  // Snapshot kondisi awal tiap pemain untuk ringkasan dampak personal
  const playerBeforeMap = new Map<
    string,
    { coins: number; debts: number; shares: Record<AssetId, number> }
  >();
  for (const p of state.players) {
    playerBeforeMap.set(p.id, {
      coins: p.coins,
      debts: p.debts,
      shares: { ...p.shares },
    });
  }

  const originalCards: EconomyCard[] = [...drawn];
  const activeCards: EconomyCard[] = [...drawn];
  const swappedFrom: Array<SectorId | undefined> = [undefined, undefined, undefined, undefined];
  const copiedFrom: Array<SectorId | undefined> = [undefined, undefined, undefined, undefined];
  const slotExecutionOrder: Array<number | undefined> = [undefined, undefined, undefined, undefined];
  let nextSlotOrder = 1;

  const slotFlags: Record<SectorId, { crash: boolean; split: boolean }> = {
    keuangan: { crash: false, split: false },
    konsumer: { crash: false, split: false },
    agrikultur: { crash: false, split: false },
    tambang: { crash: false, split: false },
  };
  const events: EconomyEventItem[] = [];
  const steps: EconomyExecutionStep[] = [];
  let lastRecordedReksadana = reksadanaBefore;

  const markSlotExecuted = (slotIdx: number | null) => {
    if (slotIdx !== null && slotIdx >= 0 && slotIdx < 4 && slotExecutionOrder[slotIdx] === undefined) {
      slotExecutionOrder[slotIdx] = nextSlotOrder++;
    }
  };

  const pushStep = (spec: {
    slotIndex: number | null;
    sector: SectorId | 'reksadana' | null;
    cardTitle: string;
    cardColor: EconomyCard['color'] | 'reksadana';
    phaseTag: string;
    headline: string;
    detail: string;
    category: EconomyEventItem['category'];
    triggeredCrash?: boolean;
    triggeredSplit?: boolean;
    affectedSectors?: EconomyStepSectorChange[];
    playerImpacts?: EconomyPlayerImpact[];
    reksadanaBeforeOverride?: number;
    swapInfo?: EconomyExecutionStep['swapInfo'];
    skipExecutionOrder?: boolean;
  }) => {
    if (!spec.skipExecutionOrder) {
      markSlotExecuted(spec.slotIndex);
    }
    const nextRks = getReksadanaPrice(state);
    const prevRks = spec.reksadanaBeforeOverride ?? lastRecordedReksadana;
    lastRecordedReksadana = nextRks;
    steps.push({
      stepNumber: steps.length + 1,
      slotIndex: spec.slotIndex,
      sector: spec.sector,
      cardTitle: spec.cardTitle,
      cardColor: spec.cardColor,
      phaseTag: spec.phaseTag,
      headline: spec.headline,
      detail: spec.detail,
      category: spec.category,
      triggeredCrash: Boolean(spec.triggeredCrash),
      triggeredSplit: Boolean(spec.triggeredSplit),
      sectorPricesAfter: snapshotPrices(),
      sectorTrackIndicesAfter: snapshotTrackIndices(),
      reksadanaBefore: prevRks,
      reksadanaAfter: nextRks,
      affectedSectors: spec.affectedSectors ?? [],
      playerImpacts: spec.playerImpacts ?? [],
      ...(spec.swapInfo ? { swapInfo: spec.swapInfo } : {}),
    });
  };

  // LANGKAH 1: Restrukturisasi Ekonomi membatalkan seluruh efek kartu ekonomi minggu ini
  const restrukIdx = activeCards.findIndex(
    (c) => c.type === 'restrukturisasi_ekonomi'
  );
  if (restrukIdx !== -1) {
    const affectedSectors: EconomyStepSectorChange[] = [];
    for (const s of state.sectorOrder) {
      const beforeP = getSectorPrice(state, s);
      state.sectorTrackIndices[s] = SECTOR_CONFIGS[s].startIndex;
      const afterP = getSectorPrice(state, s);
      if (beforeP !== afterP) {
        affectedSectors.push({
          sector: s,
          priceBefore: beforeP,
          priceAfter: afterP,
          deltaSteps: afterP - beforeP,
        });
      }
    }
    const restrukSector = state.sectorOrder[restrukIdx];
    const msg = `Restrukturisasi Ekonomi (${SECTOR_CONFIGS[restrukSector].name}) membatalkan seluruh efek kartu ekonomi minggu ini! Semua sektor kembali ke harga awal (5).`;
    events.push({
      id: `ev_${events.length + 1}`,
      category: 'priority',
      sector: restrukSector,
      title: 'Restrukturisasi Ekonomi',
      detail: msg,
    });
    pushStep({
      slotIndex: restrukIdx,
      sector: restrukSector,
      cardTitle: 'Restrukturisasi Ekonomi',
      cardColor: 'ungu',
      phaseTag: 'Prioritas · Pembatalan',
      headline: 'Restrukturisasi Ekonomi — Semua Harga Kembali ke 5',
      detail: msg,
      category: 'priority',
      affectedSectors,
    });
    pushLog(state, msg, 'special');
  } else {
    // LANGKAH 2: World Oil Regulation dibuka dulu di sektor asalnya (elemen kejutan!), baru bertukar dengan sektor Tambang
    const oilIdx = activeCards.findIndex(
      (c) => c.type === 'world_oil_regulation'
    );
    const tambangSlot = state.sectorOrder.indexOf('tambang');
    if (oilIdx !== -1 && oilIdx !== tambangSlot) {
      const originSector = state.sectorOrder[oilIdx];
      const temp = activeCards[tambangSlot];
      activeCards[tambangSlot] = activeCards[oilIdx];
      activeCards[oilIdx] = temp;
      swappedFrom[tambangSlot] = originSector;
      swappedFrom[oilIdx] = 'tambang';

      const detail = `Kejutan! World Oil Regulation terbuka di sektor ${SECTOR_CONFIGS[originSector].name}, lalu langsung berpindah bertukar posisi dengan "${temp.title}" di sektor Tambang.`;
      events.push({
        id: `ev_${events.length + 1}`,
        category: 'priority',
        sector: 'tambang',
        title: 'World Oil Regulation (Tukar Posisi)',
        detail,
      });
      pushStep({
        slotIndex: oilIdx,
        sector: originSector,
        cardTitle: 'World Oil Regulation',
        cardColor: 'ungu',
        phaseTag: 'Kejutan · Tukar Posisi',
        headline: `World Oil Regulation terbuka di ${SECTOR_CONFIGS[originSector].name} ⇄ bertukar ke Tambang!`,
        detail,
        category: 'priority',
        skipExecutionOrder: true,
        swapInfo: {
          fromSlotIndex: oilIdx,
          toSlotIndex: tambangSlot,
          fromSector: originSector,
          toSector: 'tambang',
        },
      });
    }

    // LANGKAH 3: Tentukan efek efektif untuk Merger (salin kanan, atau kiri jika paling kanan)
    const effectiveCards: EconomyCard[] = activeCards.map((c, idx) => {
      if (c.type !== 'merger') return c;
      const neighborSlot = idx === 3 ? 2 : idx + 1;
      copiedFrom[idx] = state.sectorOrder[neighborSlot];
      events.push({
        id: `ev_${events.length + 1}`,
        category: 'priority',
        sector: state.sectorOrder[idx],
        title: `Merger (${SECTOR_CONFIGS[state.sectorOrder[idx]].name})`,
        detail: `Merger di ${SECTOR_CONFIGS[state.sectorOrder[idx]].name} menyalin efek "${activeCards[neighborSlot].title}" dari ${SECTOR_CONFIGS[state.sectorOrder[neighborSlot]].name}.`,
      });
      return activeCards[neighborSlot];
    });

    const getDisplayTitle = (slot: number, effCard: EconomyCard): string => {
      if (activeCards[slot].type === 'merger') {
        return `Merger → ${effCard.title}`;
      }
      return effCard.title;
    };

    // LANGKAH 4: Resesi berjalan SEBELUM efek kartu lainnya
    for (let slot = 0; slot < 4; slot++) {
      if (effectiveCards[slot].type === 'resesi') {
        const slotSector = state.sectorOrder[slot];
        const affected: string[] = [];
        const affectedSectors: EconomyStepSectorChange[] = [];
        const impacts: EconomyPlayerImpact[] = [];
        let anyCrash = false;

        for (const s of state.sectorOrder) {
          if (getSectorPrice(state, s) > 5) {
            const res = applyPriceDelta(state, s, -1, 'Resesi', events, slotFlags);
            affected.push(`${SECTOR_CONFIGS[s].name} (${res.change.priceBefore}→${res.change.priceAfter})`);
            affectedSectors.push(res.change);
            impacts.push(...res.playerImpacts);
            if (res.change.triggeredCrash) anyCrash = true;
          }
        }
        const detail =
          affected.length > 0
            ? `Semua sektor di atas harga awal (5) turun 1 poin: ${affected.join(', ')}.`
            : 'Tidak ada sektor dengan harga di atas 5 sehingga Resesi tidak menurunkan harga.';
        if (affected.length === 0) {
          events.push({
            id: `ev_${events.length + 1}`,
            category: 'priority',
            title: 'Resesi',
            detail,
          });
        }
        pushStep({
          slotIndex: slot,
          sector: slotSector,
          cardTitle: getDisplayTitle(slot, effectiveCards[slot]),
          cardColor: activeCards[slot].color,
          phaseTag: 'Prioritas · Pra-Efek',
          headline: `${getDisplayTitle(slot, effectiveCards[slot])} (${SECTOR_CONFIGS[slotSector].name})`,
          detail,
          category: anyCrash ? 'crash' : 'priority',
          triggeredCrash: anyCrash,
          affectedSectors,
          playerImpacts: impacts,
        });
      }
    }

    // LANGKAH 5: Hitung bonus Tax Amnesty untuk semua kartu Hijau minggu ini
    let greenBonus = 0;
    for (let i = 0; i < effectiveCards.length; i++) {
      if (effectiveCards[i].type === 'tax_amnesty') greenBonus++;
    }

    // LANGKAH 6: Jalankan Kartu Ungu Prioritas lainnya
    // Pastikan World Oil Regulation (di slot Tambang) SELALU berjalan pertama setelah tukar,
    // sehingga kartu lama Tambang yang berpindah ke slot kiri tidak pernah berjalan sebelum World Oil Regulation!
    const runWorldOilStep = (slot: number) => {
      const sector = state.sectorOrder[slot];
      const sectorName = SECTOR_CONFIGS[sector].name;
      const displayTitle = getDisplayTitle(slot, effectiveCards[slot]);
      const res = applyPriceDelta(
        state,
        sector,
        1,
        'World Oil Regulation',
        events,
        slotFlags
      );
      pushStep({
        slotIndex: slot,
        sector,
        cardTitle: displayTitle,
        cardColor: activeCards[slot].color,
        phaseTag: 'Prioritas Ungu',
        headline: `${displayTitle} — ${sectorName} (${res.change.priceBefore} → ${res.change.priceAfter})`,
        detail: res.detail,
        category: res.change.triggeredSplit ? 'split' : 'price',
        triggeredSplit: res.change.triggeredSplit,
        affectedSectors: [res.change],
        playerImpacts: res.playerImpacts,
      });
    };

    let ranPrimaryWorldOilSlot = -1;
    if (effectiveCards[tambangSlot]?.type === 'world_oil_regulation') {
      runWorldOilStep(tambangSlot);
      ranPrimaryWorldOilSlot = tambangSlot;
    }

    for (let slot = 0; slot < 4; slot++) {
      if (slot === ranPrimaryWorldOilSlot) continue;
      const card = effectiveCards[slot];
      const sector = state.sectorOrder[slot];
      const sectorName = SECTOR_CONFIGS[sector].name;
      const displayTitle = getDisplayTitle(slot, card);

      switch (card.type) {
        case 'world_oil_regulation': {
          runWorldOilStep(slot);
          break;
        }

        case 'tax_amnesty': {
          const res = applyPriceDelta(state, sector, 1, 'Tax Amnesty', events, slotFlags);
          events.push({
            id: `ev_${events.length + 1}`,
            category: 'priority',
            sector,
            title: 'Bonus Tax Amnesty',
            detail: `Setiap kartu Hijau pada minggu ini mendapat tambahan +1 poin.`,
          });
          pushStep({
            slotIndex: slot,
            sector,
            cardTitle: displayTitle,
            cardColor: activeCards[slot].color,
            phaseTag: 'Prioritas Ungu',
            headline: `${displayTitle} — ${sectorName} +1 & Semua Kartu Hijau +1`,
            detail: `${res.detail} Semua kartu Hijau minggu ini juga mendapat bonus +1 poin.`,
            category: res.change.triggeredSplit ? 'split' : 'priority',
            triggeredSplit: res.change.triggeredSplit,
            affectedSectors: [res.change],
            playerImpacts: res.playerImpacts,
          });
          break;
        }

        case 'penerbitan_saham': {
          const recipients: string[] = [];
          const impacts: EconomyPlayerImpact[] = [];
          for (const p of state.players) {
            if (p.shares[sector] >= 1) {
              const before = p.shares[sector];
              p.shares[sector] += 1;
              recipients.push(p.name);
              impacts.push({
                playerId: p.id,
                playerName: p.name,
                coinDelta: 0,
                shareDelta: 1,
                asset: sector,
                sharesBefore: before,
                sharesAfter: before + 1,
                debtDelta: 0,
                summaryText: `Bonus +1 saham ${sectorName} (${before} → ${before + 1} lbr)`,
                tone: 'good',
              });
            }
          }
          const detail =
            recipients.length > 0
              ? `${recipients.join(', ')} masing-masing mendapat +1 saham ${sectorName}.`
              : `Tidak ada pemain yang memiliki saham ${sectorName}.`;
          events.push({
            id: `ev_${events.length + 1}`,
            category: 'shares',
            sector,
            title: `Penerbitan Saham Baru — ${sectorName}`,
            detail,
          });
          pushStep({
            slotIndex: slot,
            sector,
            cardTitle: displayTitle,
            cardColor: activeCards[slot].color,
            phaseTag: 'Prioritas Ungu',
            headline: `${displayTitle} — ${sectorName} (+1 Saham Pemilik)`,
            detail,
            category: 'shares',
            playerImpacts: impacts,
          });
          break;
        }

        case 'buyback': {
          const res = applyPriceDelta(state, sector, 1, 'Buyback', events, slotFlags);
          const sellPrice = getSectorPrice(state, sector);
          const soldList: string[] = [];
          const impacts: EconomyPlayerImpact[] = [...res.playerImpacts];
          for (const p of state.players) {
            const count = p.shares[sector];
            if (count > 0) {
              const proceeds = count * sellPrice;
              p.coins += proceeds;
              p.shares[sector] = 0;
              soldList.push(`${p.name} (${count} lbr → +${proceeds} koin)`);
              impacts.push({
                playerId: p.id,
                playerName: p.name,
                coinDelta: proceeds,
                shareDelta: -count,
                asset: sector,
                sharesBefore: count,
                sharesAfter: 0,
                debtDelta: 0,
                summaryText: `Buyback Paksa: ${count} lbr ${sectorName} terjual @${sellPrice} → +${proceeds} Koin`,
                tone: 'good',
              });
            }
          }
          const detail =
            soldList.length > 0
              ? `${res.detail} Seluruh saham ${sectorName} dijual paksa di harga ${sellPrice}: ${soldList.join(', ')}.`
              : `${res.detail} Tidak ada saham ${sectorName} beredar untuk dijual paksa.`;
          events.push({
            id: `ev_${events.length + 1}`,
            category: 'cash',
            sector,
            title: `Buyback Paksa — ${sectorName}`,
            detail:
              soldList.length > 0
                ? `Seluruh saham ${sectorName} dijual paksa di harga ${sellPrice}: ${soldList.join(', ')}.`
                : `Tidak ada saham ${sectorName} beredar untuk dijual paksa.`,
          });
          pushStep({
            slotIndex: slot,
            sector,
            cardTitle: displayTitle,
            cardColor: activeCards[slot].color,
            phaseTag: 'Prioritas Ungu',
            headline: `${displayTitle} — ${sectorName} Naik ke ${sellPrice} & Jual Paksa`,
            detail,
            category: res.change.triggeredSplit ? 'split' : 'cash',
            triggeredSplit: res.change.triggeredSplit,
            affectedSectors: [res.change],
            playerImpacts: impacts,
          });
          break;
        }

        case 'extra_fee': {
          const payers: string[] = [];
          const impacts: EconomyPlayerImpact[] = [];
          for (const p of state.players) {
            const count = p.shares[sector];
            if (count > 0) {
              const charged = chargeMandatoryFee(
                state,
                p,
                count,
                `Extra Fee ${sectorName}`,
                events
              );
              payers.push(`${p.name} (-${charged.paid} koin)`);
              impacts.push({
                playerId: p.id,
                playerName: p.name,
                coinDelta: charged.netCoinDelta,
                shareDelta: 0,
                asset: sector,
                debtDelta: charged.autoDebts,
                summaryText:
                  charged.autoDebts > 0
                    ? `Extra Fee ${sectorName} (${count} lbr): −${charged.paid} Koin + Utang otomatis (+${charged.autoDebts * DEBT_PRINCIPAL})`
                    : `Extra Fee ${sectorName} (${count} lbr): −${charged.paid} Koin`,
                tone: 'bad',
              });
            }
          }
          const detail =
            payers.length > 0
              ? `Pemilik saham ${sectorName} membayar 1 koin/saham: ${payers.join(', ')}.`
              : `Tidak ada pemilik saham ${sectorName} yang dikenai Extra Fee.`;
          events.push({
            id: `ev_${events.length + 1}`,
            category: 'cash',
            sector,
            title: `Extra Fee — ${sectorName}`,
            detail,
          });
          pushStep({
            slotIndex: slot,
            sector,
            cardTitle: displayTitle,
            cardColor: activeCards[slot].color,
            phaseTag: 'Prioritas Ungu',
            headline: `${displayTitle} — ${sectorName} (1 Koin/Saham)`,
            detail,
            category: 'cash',
            playerImpacts: impacts,
          });
          break;
        }

        case 'pajak_jalan': {
          const payers: string[] = [];
          const impacts: EconomyPlayerImpact[] = [];
          for (let rankIdx = 0; rankIdx < state.turnOrder.length; rankIdx++) {
            const p = getPlayerOrThrow(state, state.turnOrder[rankIdx]);
            const fee = rankIdx + 1;
            const charged = chargeMandatoryFee(state, p, fee, 'Pajak Jalan', events);
            payers.push(`#${fee} ${p.name} (-${charged.paid} koin)`);
            impacts.push({
              playerId: p.id,
              playerName: p.name,
              coinDelta: charged.netCoinDelta,
              shareDelta: 0,
              debtDelta: charged.autoDebts,
              summaryText:
                charged.autoDebts > 0
                  ? `Pajak Jalan (Urutan #${fee}): −${charged.paid} Koin + Utang otomatis (+${charged.autoDebts * DEBT_PRINCIPAL})`
                  : `Pajak Jalan (Urutan #${fee}): −${charged.paid} Koin`,
              tone: 'bad',
            });
          }
          const detail = `Setiap pemain membayar sesuai urutan jalannya: ${payers.join(', ')}.`;
          events.push({
            id: `ev_${events.length + 1}`,
            category: 'cash',
            title: 'Pajak Jalan',
            detail,
          });
          pushStep({
            slotIndex: slot,
            sector,
            cardTitle: displayTitle,
            cardColor: activeCards[slot].color,
            phaseTag: 'Prioritas Ungu',
            headline: `${displayTitle} — Bayar Sesuai Urutan Giliran`,
            detail,
            category: 'cash',
            playerImpacts: impacts,
          });
          break;
        }

        default:
          break;
      }
    }

    // LANGKAH 7: Jalankan Kartu Reguler (Merah, Hijau, Biru) kiri ke kanan
    for (let slot = 0; slot < 4; slot++) {
      const card = effectiveCards[slot];
      const sector = state.sectorOrder[slot];
      const sectorName = SECTOR_CONFIGS[sector].name;
      const displayTitle = getDisplayTitle(slot, card);

      const recordPriceCardStep = (delta: number, label: string) => {
        const res = applyPriceDelta(state, sector, delta, label, events, slotFlags);
        const headline = res.change.triggeredCrash
          ? `STOCK CRASH — ${sectorName}! (Saham Ditarik, Harga → 5)`
          : res.change.triggeredSplit
          ? `STOCK SPLIT ×2 — ${sectorName}! (Saham ×2, Harga → 5)`
          : `${displayTitle} — ${sectorName} (${res.change.priceBefore} → ${res.change.priceAfter})`;
        pushStep({
          slotIndex: slot,
          sector,
          cardTitle: displayTitle,
          cardColor: activeCards[slot].color,
          phaseTag: activeCards[slot].type === 'merger' ? 'Prioritas (Merger)' : 'Kartu Reguler',
          headline,
          detail: res.detail,
          category: res.change.triggeredCrash
            ? 'crash'
            : res.change.triggeredSplit
            ? 'split'
            : 'price',
          triggeredCrash: res.change.triggeredCrash,
          triggeredSplit: res.change.triggeredSplit,
          affectedSectors: [res.change],
          playerImpacts: res.playerImpacts,
        });
      };

      switch (card.type) {
        case 'anjlok':
          recordPriceCardStep(-1, 'Anjlok');
          break;
        case 'terjun':
          recordPriceCardStep(-2, 'Terjun');
          break;
        case 'crash':
          recordPriceCardStep(-3, 'Crash');
          break;
        case 'naik':
          recordPriceCardStep(1 + greenBonus, greenBonus > 0 ? 'Naik + Tax Amnesty' : 'Naik');
          break;
        case 'melaju':
          recordPriceCardStep(2 + greenBonus, greenBonus > 0 ? 'Melaju + Tax Amnesty' : 'Melaju');
          break;
        case 'boom':
          recordPriceCardStep(3 + greenBonus, greenBonus > 0 ? 'Boom + Tax Amnesty' : 'Boom');
          break;
        case 'dividen': {
          const payouts: string[] = [];
          const impacts: EconomyPlayerImpact[] = [];
          for (const p of state.players) {
            const count = p.shares[sector];
            if (count > 0) {
              p.coins += count;
              payouts.push(`${p.name} (+${count} koin)`);
              impacts.push({
                playerId: p.id,
                playerName: p.name,
                coinDelta: count,
                shareDelta: 0,
                asset: sector,
                debtDelta: 0,
                summaryText: `Dividen ${sectorName} (${count} lbr): +${count} Koin`,
                tone: 'good',
              });
            }
          }
          const detail =
            payouts.length > 0
              ? `Pembagian 1 koin/saham ${sectorName}: ${payouts.join(', ')}.`
              : `Tidak ada pemegang saham ${sectorName} untuk menerima dividen.`;
          events.push({
            id: `ev_${events.length + 1}`,
            category: 'cash',
            sector,
            title: `Dividen — ${sectorName}`,
            detail,
          });
          pushStep({
            slotIndex: slot,
            sector,
            cardTitle: displayTitle,
            cardColor: activeCards[slot].color,
            phaseTag: activeCards[slot].type === 'merger' ? 'Prioritas (Merger)' : 'Kartu Reguler',
            headline: `${displayTitle} — ${sectorName} (+1 Koin/Saham)`,
            detail,
            category: 'cash',
            playerImpacts: impacts,
          });
          break;
        }
        case 'sideways': {
          const curP = getSectorPrice(state, sector);
          const detail = `Harga ${sectorName} tetap di ${curP}.`;
          events.push({
            id: `ev_${events.length + 1}`,
            category: 'info',
            sector,
            title: `Sideways — ${sectorName}`,
            detail,
          });
          pushStep({
            slotIndex: slot,
            sector,
            cardTitle: displayTitle,
            cardColor: activeCards[slot].color,
            phaseTag: activeCards[slot].type === 'merger' ? 'Prioritas (Merger)' : 'Kartu Reguler',
            headline: `${displayTitle} — ${sectorName} Tetap (${curP})`,
            detail,
            category: 'info',
          });
          break;
        }
        default:
          break;
      }
    }

    // LANGKAH 8: Stimulus Ekonomi dijalankan SETELAH efek kartu ekonomi lainnya
    for (let slot = 0; slot < 4; slot++) {
      if (effectiveCards[slot].type === 'stimulus_ekonomi') {
        const slotSector = state.sectorOrder[slot];
        const affected: string[] = [];
        const affectedSectors: EconomyStepSectorChange[] = [];
        const impacts: EconomyPlayerImpact[] = [];
        let anySplit = false;

        for (const s of state.sectorOrder) {
          if (getSectorPrice(state, s) < 5) {
            const res = applyPriceDelta(state, s, 1, 'Stimulus Ekonomi', events, slotFlags);
            affected.push(`${SECTOR_CONFIGS[s].name} (${res.change.priceBefore}→${res.change.priceAfter})`);
            affectedSectors.push(res.change);
            impacts.push(...res.playerImpacts);
            if (res.change.triggeredSplit) anySplit = true;
          }
        }
        const detail =
          affected.length > 0
            ? `Semua sektor di bawah harga awal (5) naik 1 poin: ${affected.join(', ')}.`
            : 'Tidak ada sektor dengan harga di bawah 5 sehingga Stimulus tidak menaikkan harga.';
        if (affected.length === 0) {
          events.push({
            id: `ev_${events.length + 1}`,
            category: 'priority',
            title: 'Stimulus Ekonomi',
            detail,
          });
        }
        pushStep({
          slotIndex: slot,
          sector: slotSector,
          cardTitle: getDisplayTitle(slot, effectiveCards[slot]),
          cardColor: activeCards[slot].color,
          phaseTag: 'Prioritas · Pasca-Efek',
          headline: `${getDisplayTitle(slot, effectiveCards[slot])} (${SECTOR_CONFIGS[slotSector].name})`,
          detail,
          category: anySplit ? 'split' : 'priority',
          triggeredSplit: anySplit,
          affectedSectors,
          playerImpacts: impacts,
        });
      }
    }
  }

  const reksadanaAfter = getReksadanaPrice(state);
  const [rksLeft, rksRight] = getReksadanaLinkedSectors(state);
  if (reksadanaAfter !== reksadanaBefore) {
    const leftP = getSectorPrice(state, rksLeft);
    const rightP = getSectorPrice(state, rksRight);
    pushStep({
      slotIndex: null,
      sector: 'reksadana',
      cardTitle: 'Reksadana',
      cardColor: 'reksadana',
      phaseTag: 'Penyesuaian Akhir',
      headline: `Reksadana Diperbarui: ${reksadanaBefore} → ${reksadanaAfter}`,
      detail: `Harga Reksadana dihitung ulang dari rata-rata ${SECTOR_CONFIGS[rksLeft].name} (${leftP}) & ${SECTOR_CONFIGS[rksRight].name} (${rightP}): ⌊(${leftP} + ${rightP}) / 2⌋ = ${reksadanaAfter}.`,
      category: 'price',
      reksadanaBeforeOverride: reksadanaBefore,
    });
  }

  // Susun ringkasan dampak personal per pemain (exact coin, debt & share diff)
  const personalImpacts: Record<string, EconomyPersonalSummary> = {};
  for (const p of state.players) {
    const before = playerBeforeMap.get(p.id)!;
    const items: EconomyPersonalImpactItem[] = [];
    const reasonsByAsset = new Map<AssetId, string[]>();

    for (const step of steps) {
      for (const imp of step.playerImpacts) {
        if (imp.playerId !== p.id) continue;
        items.push({
          stepNumber: step.stepNumber,
          cardTitle: step.cardTitle,
          sector: step.sector,
          coinDelta: imp.coinDelta,
          shareDelta: imp.shareDelta,
          asset: imp.asset,
          sharesBefore: imp.sharesBefore,
          sharesAfter: imp.sharesAfter,
          debtDelta: imp.debtDelta,
          summaryText: imp.summaryText,
          tone: imp.tone,
        });
        if (imp.asset && imp.shareDelta !== 0) {
          const list = reasonsByAsset.get(imp.asset) ?? [];
          list.push(step.cardTitle);
          reasonsByAsset.set(imp.asset, list);
        }
      }
    }

    const shareChanges: EconomyPersonalSummary['shareChanges'] = [];
    for (const asset of ASSET_IDS) {
      const sBefore = before.shares[asset] ?? 0;
      const sAfter = p.shares[asset] ?? 0;
      if (sBefore !== sAfter) {
        shareChanges.push({
          asset,
          before: sBefore,
          after: sAfter,
          delta: sAfter - sBefore,
          reasons: reasonsByAsset.get(asset) ?? ['Kartu Ekonomi'],
        });
      }
    }

    personalImpacts[p.id] = {
      playerId: p.id,
      playerName: p.name,
      totalCoinDelta: p.coins - before.coins,
      totalDebtDelta: p.debts - before.debts,
      shareChanges,
      items,
    };
  }

  const slots: EconomySlotResult[] = state.sectorOrder.map((sector, idx) => ({
    slotIndex: idx,
    sector,
    originalCard: originalCards[idx],
    finalCard: activeCards[idx],
    swappedFromSector: swappedFrom[idx],
    copiedFromSector: copiedFrom[idx],
    priceBefore: priceBeforeBySector[sector],
    priceAfter: getSectorPrice(state, sector),
    triggeredCrash: slotFlags[sector].crash,
    triggeredSplit: slotFlags[sector].split,
    executionOrder: slotExecutionOrder[idx],
  }));

  // Bot otomatis siap lanjut
  const botIds = state.players.filter((p) => p.isBot).map((p) => p.id);

  state.lastEconomySummary = {
    week: state.week,
    slots,
    events,
    reksadanaBefore,
    reksadanaAfter,
    readyPlayerIds: botIds,
    initialSectorPrices: priceBeforeBySector,
    initialSectorTrackIndices,
    steps,
    personalImpacts,
  };
  state.phase = 'economy';

  pushLog(
    state,
    `Fase Ekonomi Minggu ${state.week} selesai. Reksadana: ${reksadanaBefore} → ${reksadanaAfter}.`,
    'special'
  );
}

function advanceAfterEconomy(state: GameState): void {
  if (state.week >= state.maxWeeks) {
    finalizeGame(state);
  } else {
    state.week += 1;
    state.phase = 'bidding';
    for (const p of state.players) {
      p.currentBid = null;
      p.hasConfirmedSell = false;
      p.isSkippedThisActionPhase = false;
      p.peekedEconomy = null;
    }
    // Bagikan kartu bursa terbuka minggu baru SEBELUM Bidding dimulai
    dealWeeklyMarketCards(state);
    pushLog(
      state,
      `Minggu ${state.week} dari ${state.maxWeeks} — ${state.marketCards.length} kartu bursa dibuka di meja! Fase Bidding dimulai.`,
      'neutral'
    );
  }
}

export function confirmEconomyContinue(
  state: GameState,
  actorId: string,
  forceByHost = false
): boolean {
  if (state.phase !== 'economy' || !state.lastEconomySummary) {
    throw new Error('Saat ini bukan ringkasan Fase Ekonomi.');
  }

  if (forceByHost) {
    if (actorId !== state.hostId) {
      throw new Error('Hanya Host yang dapat memaksa lanjut.');
    }
    advanceAfterEconomy(state);
    return true;
  }

  const player = getPlayerOrThrow(state, actorId);
  if (!state.lastEconomySummary.readyPlayerIds.includes(player.id)) {
    state.lastEconomySummary.readyPlayerIds.push(player.id);
  }

  const allHumansReady = state.players
    .filter((p) => !p.isBot && p.connected)
    .every((p) => state.lastEconomySummary!.readyPlayerIds.includes(p.id));

  if (!allHumansReady) {
    return false;
  }

  advanceAfterEconomy(state);
  return true;
}

function finalizeGame(state: GameState): void {
  const standings: FinalStanding[] = state.players.map((p) => {
    const breakdown: FinalStanding['sharesBreakdown'] = [];
    let portfolioValue = 0;

    for (const asset of ASSET_IDS) {
      const count = p.shares[asset];
      const unitPrice = getAssetPrice(state, asset);
      const subtotal = count * unitPrice;
      portfolioValue += subtotal;
      if (count > 0) {
        breakdown.push({ asset, count, unitPrice, subtotal });
      }
    }

    const debtPenalty = p.debts * DEBT_REPAYMENT;
    const finalScore = p.coins + portfolioValue - debtPenalty;

    return {
      rank: 0,
      playerId: p.id,
      playerName: p.name,
      avatarColor: p.avatarColor,
      isBot: p.isBot,
      botDifficulty: p.isBot ? p.botDifficulty ?? DEFAULT_BOT_DIFFICULTY : undefined,
      cashCoins: p.coins,
      portfolioValue,
      sharesBreakdown: breakdown,
      debts: p.debts,
      debtPenalty,
      finalScore,
    };
  });

  standings.sort((a, b) => {
    if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
    if (a.debts !== b.debts) return a.debts - b.debts;
    if (b.cashCoins !== a.cashCoins) return b.cashCoins - a.cashCoins;
    return state.turnOrder.indexOf(a.playerId) - state.turnOrder.indexOf(b.playerId);
  });

  standings.forEach((s, idx) => {
    s.rank = idx + 1;
  });

  state.finalStandings = standings;
  state.phase = 'game_over';

  const winner = standings[0];
  pushLog(
    state,
    `Permainan Selesai! Pemenang: ${winner.playerName} dengan total kekayaan bersih ${winner.finalScore} koin!`,
    'special'
  );
}

/**
 * Filter ketat server-authoritative:
 * Tidak pernah mengirim koin lawan, bid lawan sebelum dibuka, atau hasil intip Info Bursa lawan.
 */
export function getPublicGameStateForPlayer(
  state: GameState,
  viewerId: string | null
): PublicGameState {
  const sectors = {} as Record<SectorId, PublicSectorView>;
  for (const sector of SECTOR_IDS) {
    const cfg = SECTOR_CONFIGS[sector];
    const trackIndex = state.sectorTrackIndices[sector];
    sectors[sector] = {
      id: sector,
      name: cfg.name,
      shortName: cfg.shortName,
      slotIndex: state.sectorOrder.indexOf(sector),
      track: cfg.track,
      trackIndex,
      startIndex: cfg.startIndex,
      price: cfg.track[trackIndex],
      color: cfg.color,
      bgTint: cfg.bgTint,
    };
  }

  const pickedSet = new Set<string>();
  for (let i = 0; i < state.orderDrawSlots.length; i++) {
    const pid = state.orderDrawSlots[i].pickedByPlayerId;
    if (pid !== null) pickedSet.add(pid);
  }

  const turnRankById = new Map<string, number>();
  for (let i = 0; i < state.turnOrder.length; i++) {
    turnRankById.set(state.turnOrder[i], i + 1);
  }

  const playerById = new Map<string, PlayerState>();
  const players: PublicPlayerView[] = new Array(state.players.length);
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    playerById.set(p.id, p);
    const revealCoins = p.id === viewerId || state.phase === 'game_over';
    players[i] = {
      id: p.id,
      name: p.name,
      avatarColor: p.avatarColor,
      isBot: p.isBot,
      botDifficulty: p.isBot ? p.botDifficulty ?? DEFAULT_BOT_DIFFICULTY : undefined,
      connected: p.connected,
      isHost: state.hostIsPlaying && p.id === state.hostId,
      shares: { ...p.shares },
      debts: p.debts,
      coins: revealCoins ? p.coins : null,
      hasPickedOrderCard: pickedSet.has(p.id),
      hasSubmittedBid: p.currentBid !== null,
      hasConfirmedSell: p.hasConfirmedSell,
      isSkippedThisActionPhase: p.isSkippedThisActionPhase,
      turnRank: turnRankById.get(p.id) ?? 0,
    };
  }

  const orderDrawSlots: PublicOrderDrawSlot[] = state.orderDrawSlots.map((s) => {
    const picker = s.pickedByPlayerId
      ? playerById.get(s.pickedByPlayerId) ?? null
      : null;
    return {
      slotIndex: s.slotIndex,
      // Rahasia selama fase order_draw agar tidak bisa diintip lewat DevTools
      value: state.phase === 'order_draw' ? null : s.value,
      pickedByPlayerId: s.pickedByPlayerId,
      pickedByName: picker?.name ?? null,
      pickedByColor: picker?.avatarColor ?? null,
    };
  });

  const viewer = viewerId ? playerById.get(viewerId) ?? null : null;

  return {
    roomCode: state.roomCode,
    hostId: state.hostId,
    hostName: state.hostName,
    hostIsPlaying: state.hostIsPlaying,
    phase: state.phase,
    week: state.week,
    maxWeeks: state.maxWeeks,
    timerConfig: { ...state.timerConfig },
    timer: null,
    sectorOrder: [...state.sectorOrder],
    sectors,
    reksadanaPrice: getReksadanaPrice(state),
    reksadanaLinked: getReksadanaLinkedSectors(state),
    turnOrder: [...state.turnOrder],
    activePlayerId: getActivePlayerId(state),
    marketCards: state.marketCards.map((c) => ({ ...c })),
    marketDeckCount: state.marketDeck.length,
    economyDeckCount: state.economyDeck.length,
    discardedMarketCount: state.discardedMarketCards.length,
    discardedEconomyCount: state.discardedEconomyCards.length,
    lastDiscardedMarketCard:
      state.discardedMarketCards.length > 0
        ? { ...state.discardedMarketCards[state.discardedMarketCards.length - 1] }
        : null,
    economySectorStackCounts: { ...state.economySectorStackCounts },
    orderDrawSlots,
    initialOrderResults: state.initialOrderResults.map((r) => ({ ...r })),
    lastBiddingResults: state.lastBiddingResults.map((r) => ({ ...r })),
    lastEconomySummary: state.lastEconomySummary
      ? {
          ...state.lastEconomySummary,
          readyPlayerIds: [...state.lastEconomySummary.readyPlayerIds],
        }
      : null,
    lastTabletopEvent: state.lastTabletopEvent
      ? {
          ...state.lastTabletopEvent,
          coinTransfers: state.lastTabletopEvent.coinTransfers.map((t) => ({ ...t })),
        }
      : null,
    players,
    me: viewer
      ? {
          id: viewer.id,
          name: viewer.name,
          isHost: state.hostIsPlaying && viewer.id === state.hostId,
          coins: viewer.coins,
          debts: viewer.debts,
          maxDebts: MAX_DEBTS_PER_PLAYER,
          myBid: viewer.currentBid,
          canBidZeroEmergency:
            viewer.coins < 1 && viewer.debts >= MAX_DEBTS_PER_PLAYER,
          hasPickedOrderCard: pickedSet.has(viewer.id),
          hasSubmittedBid: viewer.currentBid !== null,
          hasConfirmedSell: viewer.hasConfirmedSell,
          isSkippedThisActionPhase: viewer.isSkippedThisActionPhase,
          peekedEconomy: viewer.peekedEconomy
            ? viewer.peekedEconomy.map((item) => ({ ...item }))
            : null,
        }
      : null,
    logs: state.phase === 'game_over' ? [...state.logs] : state.logs.slice(0, 45),
    totalLogCount: state.logs.length,
    finalStandings: state.finalStandings,
    spectatorCount: 0,
  };
}

/**
 * Timeout Fase Pilih Kartu Urutan:
 * Pemain yang belum memilih otomatis mendapat 1 kartu tertutup acak yang tersisa.
 */
export function handleOrderDrawTimeout(
  state: GameState,
  rng: RngFn = Math.random
): boolean {
  if (state.phase !== 'order_draw') return false;
  const pickedIds = new Set(
    state.orderDrawSlots
      .map((s) => s.pickedByPlayerId)
      .filter((id): id is string => id !== null)
  );
  const pendingPlayers = state.players.filter((p) => !pickedIds.has(p.id));
  if (pendingPlayers.length === 0) return false;

  const openSlotIndices = shuffle(
    state.orderDrawSlots
      .filter((s) => s.pickedByPlayerId === null)
      .map((s) => s.slotIndex),
    rng
  );

  for (let i = 0; i < pendingPlayers.length; i++) {
    const p = pendingPlayers[i];
    const slotIndex = openSlotIndices[i];
    if (slotIndex === undefined) break;
    pushLog(
      state,
      `⏱ Waktu Pilih Urutan habis! ${p.name} otomatis memilih kartu urutan acak.`,
      'warn'
    );
    pickOrderCard(state, p.id, slotIndex);
  }
  return true;
}

/**
 * Timeout Fase Bidding:
 * Pemain yang belum bid otomatis bid minimal (1 koin). Bila koin 0 dan jatah utang masih ada,
 * sistem otomatis mengambil 1 Utang lalu bid 1 koin; bila utang sudah 5/5, bid 0 (darurat).
 */
export function handleBiddingTimeout(state: GameState): boolean {
  if (state.phase !== 'bidding') return false;
  const pendingPlayers = state.players.filter((p) => p.currentBid === null);
  if (pendingPlayers.length === 0) return false;

  for (const p of pendingPlayers) {
    if (state.phase !== 'bidding') break;
    let bidAmount = 1;
    if (p.coins < 1) {
      if (p.debts < MAX_DEBTS_PER_PLAYER) {
        takeDebt(state, p.id);
        pushLog(
          state,
          `⏱ Waktu Bidding habis! ${p.name} koin kosong sehingga otomatis mengambil Utang & bid 1 koin.`,
          'warn'
        );
      } else {
        bidAmount = 0;
        pushLog(
          state,
          `⏱ Waktu Bidding habis! ${p.name} otomatis bid 0 koin (kondisi darurat utang penuh).`,
          'warn'
        );
      }
    } else {
      pushLog(
        state,
        `⏱ Waktu Bidding habis! ${p.name} otomatis bid minimal 1 koin.`,
        'warn'
      );
    }
    submitBid(state, p.id, bidAmount);
  }
  return true;
}

/**
 * Timeout Giliran Fase Bursa / Aksi:
 * Pemain aktif otomatis mengambil & menyimpan 1 kartu saham teraman/pertama di meja
 * (prioritas kartu non-Trading Fee agar 0 biaya; bila semua Trading Fee, pilih fee terendah).
 */
export function handleActionTurnTimeout(state: GameState): boolean {
  if (state.phase !== 'action') return false;
  const activeId = getActivePlayerId(state);
  if (!activeId || state.marketCards.length === 0) return false;

  const player = getPlayerOrThrow(state, activeId);
  let chosen = state.marketCards.find((c) => c.action !== 'trading_fee') ?? null;

  if (!chosen) {
    let bestCard = state.marketCards[0];
    let bestFee = player.shares[bestCard.sector] + 1;
    for (const card of state.marketCards) {
      const fee = player.shares[card.sector] + 1;
      if (fee < bestFee) {
        bestFee = fee;
        bestCard = card;
      }
    }
    chosen = bestCard;
    while (player.coins < bestFee && player.debts < MAX_DEBTS_PER_PLAYER) {
      takeDebt(state, player.id);
    }
  }

  pushLog(
    state,
    `⏱ Waktu giliran habis! ${player.name} otomatis mengambil & menyimpan 1 saham ${getAssetDisplayName(chosen.sector)}.`,
    'warn'
  );
  playActionTurn(state, activeId, { cardId: chosen.id, mode: 'keep' });
  return true;
}

/**
 * Timeout Fase Jual:
 * Pemain yang belum konfirmasi otomatis menahan seluruh sahamnya (tidak menjual).
 */
export function handleSellTimeout(state: GameState): boolean {
  if (state.phase !== 'sell') return false;
  const pendingPlayers = state.players.filter((p) => !p.hasConfirmedSell);
  if (pendingPlayers.length === 0) return false;

  for (const p of pendingPlayers) {
    if (state.phase !== 'sell') break;
    pushLog(
      state,
      `⏱ Waktu Fase Jual habis! ${p.name} otomatis menahan semua saham.`,
      'warn'
    );
    submitSellOrder(state, p.id, {});
  }
  return true;
}

/**
 * Timeout Fase Ekonomi:
 * Setelah waktu membaca habis, otomatis melanjutkan ke minggu berikutnya (atau Klasemen Akhir).
 */
export function handleEconomyTimeout(state: GameState): boolean {
  if (state.phase !== 'economy' || !state.lastEconomySummary) return false;
  const nextLabel =
    state.week >= state.maxWeeks
      ? 'Klasemen Akhir'
      : `Minggu ${state.week + 1}`;
  pushLog(
    state,
    `⏱ Waktu Fase Ekonomi selesai — otomatis lanjut ke ${nextLabel}.`,
    'special'
  );
  advanceAfterEconomy(state);
  return true;
}

/**
 * Memungkinkan Juri Lomba (terautentikasi sisi server) melanjutkan dari Fase Ekonomi
 * bila ada perangkat pemain yang tertahan.
 */
export function forceEconomyContinueByJudge(state: GameState): void {
  if (state.phase !== 'economy' || !state.lastEconomySummary) {
    throw new Error('Hanya dapat melanjutkan saat berada di Fase Ekonomi.');
  }
  pushLog(state, 'Juri Lomba melanjutkan permainan ke fase berikutnya.', 'special');
  advanceAfterEconomy(state);
}

/**
 * State khusus Juri Lomba (sisi server): hanya dikirim ke klien yang terverifikasi Kode Akses Juri.
 * Memuat seluruh koin asli, bid aktif, intipan Info Bursa, estimasi kekayaan bersih,
 * serta 4 kartu ekonomi minggu ini yang akan terbuka.
 */
export function getJudgeGameState(state: GameState): JudgeGameState {
  const base = getPublicGameStateForPlayer(state, null);

  const playersAudit: JudgePlayerAudit[] = state.players.map((p) => {
    let portfolioValue = 0;
    for (const asset of ASSET_IDS) {
      portfolioValue += p.shares[asset] * getAssetPrice(state, asset);
    }
    const debtPenalty = p.debts * DEBT_REPAYMENT;
    const estimatedNetWorth = p.coins + portfolioValue - debtPenalty;

    return {
      id: p.id,
      name: p.name,
      avatarColor: p.avatarColor,
      isBot: p.isBot,
      botDifficulty: p.isBot ? p.botDifficulty ?? DEFAULT_BOT_DIFFICULTY : undefined,
      connected: p.connected,
      turnRank: state.turnOrder.indexOf(p.id) + 1,
      coins: p.coins,
      currentBid: p.currentBid,
      debts: p.debts,
      debtPenalty,
      portfolioValue,
      estimatedNetWorth,
      shares: { ...p.shares },
      peekedEconomy: p.peekedEconomy
        ? p.peekedEconomy.map((item) => ({ ...item }))
        : null,
    };
  });

  playersAudit.sort((a, b) => b.estimatedNetWorth - a.estimatedNetWorth);

  const upcomingEconomyCards: PeekedEconomyItem[] =
    state.phase === 'bidding' || state.phase === 'action' || state.phase === 'sell'
      ? state.sectorOrder
          .map((sector, idx) => {
            const ecoCard = state.economyDeck[idx];
            if (!ecoCard) return null;
            return { slotIndex: idx, sector, card: ecoCard };
          })
          .filter((x): x is PeekedEconomyItem => x !== null)
      : [];

  return {
    ...base,
    isJudgeView: true,
    judgeData: {
      playersAudit,
      upcomingEconomyCards,
      orderDrawValues: state.orderDrawSlots.map((s) => ({ ...s })),
      fullLogs: [...state.logs],
    },
  };
}

