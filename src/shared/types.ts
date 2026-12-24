export type SectorId = 'keuangan' | 'konsumer' | 'agrikultur' | 'tambang';
export type AssetId = SectorId | 'reksadana';

export type ActionType =
  | 'info_bursa'
  | 'rumor'
  | 'quickbuy'
  | 'trading_fee'
  | 'akuisisi';

export type EconomyColor = 'merah' | 'hijau' | 'biru' | 'ungu';

export type EconomyCardType =
  | 'anjlok'
  | 'terjun'
  | 'crash'
  | 'naik'
  | 'melaju'
  | 'boom'
  | 'dividen'
  | 'sideways'
  | 'merger'
  | 'buyback'
  | 'penerbitan_saham'
  | 'extra_fee'
  | 'tax_amnesty'
  | 'stimulus_ekonomi'
  | 'restrukturisasi_ekonomi'
  | 'pajak_jalan'
  | 'resesi'
  | 'world_oil_regulation';

export type GamePhase =
  | 'lobby'
  | 'order_draw'
  | 'bidding'
  | 'action'
  | 'sell'
  | 'economy'
  | 'game_over';

export interface OrderDrawSlot {
  slotIndex: number;
  value: number;
  pickedByPlayerId: string | null;
}

export interface PublicOrderDrawSlot {
  slotIndex: number;
  value: number | null;
  pickedByPlayerId: string | null;
  pickedByName: string | null;
  pickedByColor: string | null;
}

export interface OrderDrawResultEntry {
  slotIndex: number;
  rank: number;
  playerId: string;
  playerName: string;
}

export interface SectorConfig {
  id: SectorId;
  name: string;
  shortName: string;
  track: readonly number[];
  startIndex: number;
  color: string;
  bgTint: string;
}

export interface MarketCard {
  id: string;
  sector: AssetId;
  action: ActionType;
}

export interface EconomyCard {
  id: string;
  color: EconomyColor;
  type: EconomyCardType;
  title: string;
  shortEffect: string;
  description: string;
}

export interface PeekedEconomyItem {
  slotIndex: number;
  sector: SectorId;
  card: EconomyCard;
}

export type BotDifficulty = 'easy' | 'medium' | 'hard';

export interface PlayerState {
  id: string;
  name: string;
  reconnectToken: string;
  avatarColor: string;
  isBot: boolean;
  botDifficulty?: BotDifficulty;
  connected: boolean;
  coins: number;
  debts: number;
  shares: Record<AssetId, number>;
  currentBid: number | null;
  hasConfirmedSell: boolean;
  isSkippedThisActionPhase: boolean;
  peekedEconomy: PeekedEconomyItem[] | null;
}

export interface BiddingResultEntry {
  playerId: string;
  playerName: string;
  bid: number;
  previousRank: number;
  newRank: number;
}

export interface EconomySlotResult {
  slotIndex: number;
  sector: SectorId;
  originalCard: EconomyCard;
  finalCard: EconomyCard;
  swappedFromSector?: SectorId;
  copiedFromSector?: SectorId;
  priceBefore: number;
  priceAfter: number;
  triggeredCrash: boolean;
  triggeredSplit: boolean;
  /** Urutan eksekusi kartu pada langkah ekonomi (1..4) agar pemain paham kenapa Kartu Ungu berjalan lebih dulu. */
  executionOrder?: number;
}

export interface EconomyEventItem {
  id: string;
  category: 'priority' | 'price' | 'crash' | 'split' | 'cash' | 'shares' | 'info';
  sector?: SectorId;
  title: string;
  detail: string;
}

export interface EconomyPlayerImpact {
  playerId: string;
  playerName: string;
  coinDelta: number;
  shareDelta: number;
  asset?: AssetId;
  sharesBefore?: number;
  sharesAfter?: number;
  debtDelta: number;
  summaryText: string;
  tone: 'good' | 'bad' | 'warn' | 'info';
}

export interface EconomyStepSectorChange {
  sector: SectorId;
  priceBefore: number;
  priceAfter: number;
  deltaSteps: number;
  triggeredCrash?: boolean;
  triggeredSplit?: boolean;
}

export interface EconomyCardSwapInfo {
  fromSlotIndex: number;
  toSlotIndex: number;
  fromSector: SectorId;
  toSector: SectorId;
}

export interface EconomyExecutionStep {
  stepNumber: number;
  slotIndex: number | null;
  sector: SectorId | 'reksadana' | null;
  cardTitle: string;
  cardColor: EconomyCardColor | 'reksadana';
  phaseTag: string;
  headline: string;
  detail: string;
  category: EconomyEventItem['category'];
  triggeredCrash: boolean;
  triggeredSplit: boolean;
  sectorPricesAfter: Record<SectorId, number>;
  sectorTrackIndicesAfter: Record<SectorId, number>;
  reksadanaBefore: number;
  reksadanaAfter: number;
  affectedSectors: EconomyStepSectorChange[];
  playerImpacts: EconomyPlayerImpact[];
  /** Diisi saat World Oil Regulation dibuka di sektor lain lalu bertukar posisi ke Tambang. */
  swapInfo?: EconomyCardSwapInfo;
}

export interface EconomyPersonalImpactItem {
  stepNumber: number;
  cardTitle: string;
  sector?: SectorId | 'reksadana' | null;
  coinDelta: number;
  shareDelta: number;
  asset?: AssetId;
  sharesBefore?: number;
  sharesAfter?: number;
  debtDelta: number;
  summaryText: string;
  tone: 'good' | 'bad' | 'warn' | 'info';
}

export interface EconomyPersonalSummary {
  playerId: string;
  playerName: string;
  totalCoinDelta: number;
  totalDebtDelta: number;
  shareChanges: Array<{
    asset: AssetId;
    before: number;
    after: number;
    delta: number;
    reasons: string[];
  }>;
  items: EconomyPersonalImpactItem[];
}

export interface EconomySummary {
  week: number;
  slots: EconomySlotResult[];
  events: EconomyEventItem[];
  reksadanaBefore: number;
  reksadanaAfter: number;
  readyPlayerIds: string[];
  initialSectorPrices?: Record<SectorId, number>;
  initialSectorTrackIndices?: Record<SectorId, number>;
  steps?: EconomyExecutionStep[];
  personalImpacts?: Record<string, EconomyPersonalSummary>;
}

export interface GameLogEntry {
  id: string;
  week: number;
  phase: GamePhase;
  timestamp: number;
  text: string;
  tone: 'neutral' | 'good' | 'bad' | 'warn' | 'special';
}

export interface FinalStanding {
  rank: number;
  playerId: string;
  playerName: string;
  avatarColor: string;
  isBot: boolean;
  botDifficulty?: BotDifficulty;
  cashCoins: number;
  portfolioValue: number;
  sharesBreakdown: Array<{
    asset: AssetId;
    count: number;
    unitPrice: number;
    subtotal: number;
  }>;
  debts: number;
  debtPenalty: number;
  finalScore: number;
}

export type TimerPresetId = 'standard' | 'blitz' | 'relaxed' | 'custom' | 'off';

export interface TimerConfig {
  enabled: boolean;
  preset: TimerPresetId;
  orderDrawSec: number;
  biddingSec: number;
  actionSec: number;
  sellSec: number;
  economySec: number;
  economyReadLockSec: number;
}

export interface PublicPhaseTimer {
  enabled: boolean;
  active: boolean;
  phase: GamePhase;
  turnKey: string;
  label: string;
  durationMs: number;
  startedAt: number | null;
  endsAt: number | null;
  actionUnlockedAt: number | null;
  remainingMs: number;
  readLockRemainingMs: number;
  paused: boolean;
  serverNow: number;
}

export interface TabletopCoinTransfer {
  from: 'bank' | string;
  to: 'bank' | string;
  amount: number;
  reason: string;
}

export interface TabletopAnimationEvent {
  seq: number;
  kind:
    | 'order_revealed'
    | 'bidding_resolved'
    | 'card_kept'
    | 'action_used'
    | 'debt_taken'
    | 'shares_sold'
    | 'economy_resolved';
  actorPlayerId?: string;
  actorName?: string;
  targetPlayerId?: string;
  targetName?: string;
  card?: MarketCard;
  secondaryCards?: MarketCard[];
  targetSectors?: SectorId[];
  headline: string;
  coinTransfers: TabletopCoinTransfer[];
}

export interface GameState {
  roomCode: string;
  hostId: string;
  hostName: string;
  hostIsPlaying: boolean;
  phase: GamePhase;
  week: number;
  maxWeeks: number;
  timerConfig: TimerConfig;
  sectorOrder: SectorId[];
  sectorTrackIndices: Record<SectorId, number>;
  players: PlayerState[];
  turnOrder: string[];
  previousTurnOrder: string[];
  activeTurnPointer: number;
  marketDeck: MarketCard[];
  marketCards: MarketCard[];
  discardedMarketCards: MarketCard[];
  economyDeck: EconomyCard[];
  discardedEconomyCards: EconomyCard[];
  economySectorStackCounts: Record<SectorId, number>;
  orderDrawSlots: OrderDrawSlot[];
  initialOrderResults: OrderDrawResultEntry[];
  lastBiddingResults: BiddingResultEntry[];
  lastEconomySummary: EconomySummary | null;
  eventSeq: number;
  lastTabletopEvent: TabletopAnimationEvent | null;
  logs: GameLogEntry[];
  finalStandings: FinalStanding[];
}

export interface RumorMove {
  sector: SectorId;
  delta: -2 | -1 | 1 | 2;
}

export interface ActionPlayPayload {
  cardId: string;
  mode: 'keep' | 'use_action';
  // For Info Bursa (pilih 2 sektor untuk diintip kartu ekonominya)
  infoBursaSectors?: [SectorId, SectorId];
  // For Rumor (1 sektor ±2 poin atau 2 sektor berbeda ±1 poin)
  rumorMoves?: RumorMove[];
  targetSector?: SectorId;
  direction?: -2 | -1 | 1 | 2;
  // For Quickbuy
  quickbuyCardIds?: [string, string];
  // For Trading Fee (use_action)
  sellAsset?: AssetId;
  sellQuantity?: number;
  // For Akuisisi
  targetPlayerId?: string;
}

export type SellOrderPayload = Partial<Record<AssetId, number>>;

export interface PublicPlayerView {
  id: string;
  name: string;
  avatarColor: string;
  isBot: boolean;
  botDifficulty?: BotDifficulty;
  connected: boolean;
  isHost: boolean;
  shares: Record<AssetId, number>;
  debts: number;
  coins: number | null;
  hasPickedOrderCard: boolean;
  hasSubmittedBid: boolean;
  hasConfirmedSell: boolean;
  isSkippedThisActionPhase: boolean;
  turnRank: number;
}

export interface PublicSectorView {
  id: SectorId;
  name: string;
  shortName: string;
  slotIndex: number;
  track: readonly number[];
  trackIndex: number;
  startIndex: number;
  price: number;
  color: string;
  bgTint: string;
}

export interface PublicGameState {
  roomCode: string;
  hostId: string;
  hostName: string;
  hostIsPlaying: boolean;
  isHostViewer?: boolean;
  phase: GamePhase;
  week: number;
  maxWeeks: number;
  timerConfig: TimerConfig;
  timer: PublicPhaseTimer | null;
  sectorOrder: SectorId[];
  sectors: Record<SectorId, PublicSectorView>;
  reksadanaPrice: number;
  reksadanaLinked: [SectorId, SectorId];
  turnOrder: string[];
  activePlayerId: string | null;
  marketCards: MarketCard[];
  marketDeckCount: number;
  economyDeckCount: number;
  discardedMarketCount: number;
  discardedEconomyCount: number;
  lastDiscardedMarketCard: MarketCard | null;
  economySectorStackCounts: Record<SectorId, number>;
  orderDrawSlots: PublicOrderDrawSlot[];
  initialOrderResults: OrderDrawResultEntry[];
  lastBiddingResults: BiddingResultEntry[];
  lastEconomySummary: EconomySummary | null;
  lastTabletopEvent: TabletopAnimationEvent | null;
  players: PublicPlayerView[];
  me: {
    id: string;
    name: string;
    isHost: boolean;
    coins: number;
    debts: number;
    maxDebts: number;
    myBid: number | null;
    canBidZeroEmergency: boolean;
    hasPickedOrderCard: boolean;
    hasSubmittedBid: boolean;
    hasConfirmedSell: boolean;
    isSkippedThisActionPhase: boolean;
    peekedEconomy: PeekedEconomyItem[] | null;
  } | null;
  logs: GameLogEntry[];
  totalLogCount: number;
  finalStandings: FinalStanding[];
  spectatorCount?: number;
}

export interface CompletedMatchLogArchive {
  roomCode: string;
  hostName: string;
  finishedAt: number;
  week: number;
  maxWeeks: number;
  phase: GamePhase;
  sectorOrder: SectorId[];
  finalPrices: Record<SectorId, number>;
  reksadanaPrice: number;
  reksadanaLinked: [SectorId, SectorId];
  finalStandings: FinalStanding[];
  /** Urutan kronologis dari awal permainan sampai akhir permainan */
  logs: GameLogEntry[];
}

export type SpectatorMode = 'public' | 'judge';

export interface JudgePlayerAudit {
  id: string;
  name: string;
  avatarColor: string;
  isBot: boolean;
  botDifficulty?: BotDifficulty;
  connected: boolean;
  turnRank: number;
  coins: number;
  currentBid: number | null;
  debts: number;
  debtPenalty: number;
  portfolioValue: number;
  estimatedNetWorth: number;
  shares: Record<AssetId, number>;
  peekedEconomy: PeekedEconomyItem[] | null;
}

export interface JudgeGameState extends PublicGameState {
  isJudgeView: true;
  judgeData: {
    playersAudit: JudgePlayerAudit[];
    upcomingEconomyCards: PeekedEconomyItem[];
    orderDrawValues: OrderDrawSlot[];
    fullLogs: GameLogEntry[];
  };
}

export interface RoomListItem {
  roomCode: string;
  phase: GamePhase;
  week: number;
  maxWeeks: number;
  playerCount: number;
  spectatorCount: number;
  playerNames: string[];
  lastActivityAt: number;
}

export type TournamentStatus = 'setup' | 'running' | 'completed';
export type TournamentTableStatus = 'pending' | 'lobby' | 'playing' | 'finished';

export interface TournamentStandingEntry {
  rank: number;
  playerName: string;
  score: number;
  cashCoins?: number;
  portfolioValue?: number;
  debts?: number;
  qualified: boolean;
  qualificationReason?: 'table_winner' | 'top_cut' | 'wildcard' | 'champion';
}

export interface TournamentLiveSectorPrice {
  sector: SectorId;
  price: number;
  trackIndex: number;
  startIndex: number;
}

export type TournamentMetricMode =
  | 'final'
  | 'live_net_worth'
  | 'public_portfolio'
  | 'pending';

export interface TournamentLivePlayerRow {
  playerId?: string;
  playerName: string;
  avatarColor?: string;
  isBot: boolean;
  connected: boolean;
  joined: boolean;
  turnRank: number;
  shares: Record<AssetId, number>;
  totalShares: number;
  portfolioValue: number;
  debts: number;
  debtPenalty: number;
  /** Terisi hanya pada Mode Juri terverifikasi atau saat meja sudah selesai (finished). Null di Mode Publik saat meja bermain. */
  coins: number | null;
  /** Bid rahasia aktif — hanya terisi di Mode Juri terverifikasi saat bermain. */
  currentBid: number | null;
  /** Skor resmi jika finished, estimasi net worth (Koin+Portofolio-13*Utang) jika Mode Juri, atau null di Mode Publik saat playing. */
  liveNetWorth: number | null;
  /** Nilai pembanding utama untuk urutan meja (finalScore / liveNetWorth / portfolioValue). */
  rankMetric: number;
  rankMetricMode: TournamentMetricMode;
  tableRank: number;
  qualified: boolean;
  projectedQualified: boolean;
  qualificationReason?: 'table_winner' | 'top_cut' | 'wildcard' | 'champion';
}

export interface TournamentLeaderboardRow {
  overallRank: number;
  playerName: string;
  avatarColor?: string;
  isBot: boolean;
  connected: boolean;
  joined: boolean;
  roundIndex: number;
  roundName: string;
  tableId: string;
  tableLabel: string;
  roomCode: string | null;
  tableStatus: TournamentTableStatus;
  livePhase: GamePhase | null;
  liveWeek: number;
  liveMaxWeeks: number;
  tableRank: number;
  /** Skor akhir resmi (finished) atau estimasi net worth live (Mode Juri); null di Mode Publik saat meja masih bermain. */
  score: number | null;
  cashCoins: number | null;
  portfolioValue: number;
  debts: number;
  totalShares: number;
  metricMode: TournamentMetricMode;
  qualified: boolean;
  projectedQualified: boolean;
  qualificationReason?: 'table_winner' | 'top_cut' | 'wildcard' | 'champion';
}

export interface TournamentDashboardStats {
  roundIndex: number;
  roundName: string;
  totalTables: number;
  pendingTables: number;
  lobbyTables: number;
  playingTables: number;
  finishedTables: number;
  totalPlayersInRound: number;
  joinedPlayers: number;
  connectedPlayers: number;
  avgWeek: number;
  topLeader: {
    playerName: string;
    value: number;
    tableLabel: string;
    metricMode: TournamentMetricMode;
  } | null;
}

export interface TournamentTable {
  id: string;
  roundIndex: number;
  tableNumber: number;
  label: string;
  assignedPlayers: string[];
  roomCode: string | null;
  status: TournamentTableStatus;
  livePhase: GamePhase | null;
  liveWeek: number;
  liveMaxWeeks: number;
  livePlayerCount: number;
  liveConnectedCount: number;
  qualifiersCount: number;
  results: TournamentStandingEntry[];
  isManualResult: boolean;
  liveSectors?: TournamentLiveSectorPrice[];
  liveReksadanaPrice?: number;
  liveTimer?: PublicPhaseTimer | null;
  liveActivePlayerName?: string | null;
  livePlayers?: TournamentLivePlayerRow[];
  lastUpdatedAt?: number;
}

export interface TournamentRound {
  roundIndex: number;
  name: string;
  isFinal: boolean;
  targetAdvancers: number;
  wildcardsCount: number;
  tables: TournamentTable[];
  completed: boolean;
  liveLeaderboard?: TournamentLeaderboardRow[];
  dashboardStats?: TournamentDashboardStats;
}

export interface TournamentView {
  code: string;
  name: string;
  status: TournamentStatus;
  createdAt: number;
  updatedAt: number;
  preferredTableSize: 3 | 4 | 5;
  finalTableSize: 3 | 4 | 5;
  timerConfig: TimerConfig;
  participants: string[];
  currentRoundIndex: number;
  rounds: TournamentRound[];
  champion: TournamentStandingEntry | null;
  podium: TournamentStandingEntry[];
  isJudgeView?: boolean;
  liveLeaderboard?: TournamentLeaderboardRow[];
  dashboardStats?: TournamentDashboardStats;
}

export interface TournamentListItem {
  code: string;
  name: string;
  status: TournamentStatus;
  participantCount: number;
  currentRoundName: string;
  totalTablesInCurrentRound: number;
  finishedTablesInCurrentRound: number;
  championName: string | null;
  updatedAt: number;
}

export type JudgeAuthRole = 'head_judge' | 'supervisor';

export interface JudgeAuthIdentity {
  valid: boolean;
  role: JudgeAuthRole | null;
  seatId: string | null;
  label: string | null;
  assignedTableIndex: number | null;
  assignedRoomCode: string | null;
}

export interface SupervisorSeatView {
  seatId: string;
  seatNumber: number;
  label: string;
  /** Hanya terisi untuk Head Judge (Master Key) atau pemilik kursi itu sendiri. */
  accessCode: string | null;
  assignedTableIndex: number;
  assignedRoomCode: string | null;
  assignedTableLabel: string | null;
  tournamentCode: string | null;
  online: boolean;
  connectedSockets: number;
  watchingRoomCode: string | null;
  lastSeenAt: number | null;
  actionsCount: number;
}

export type IncidentSeverity = 'info' | 'warning' | 'urgent';

export interface SupervisorIncident {
  id: string;
  seatId: string;
  reporterLabel: string;
  roomCode: string | null;
  tableIndex: number | null;
  severity: IncidentSeverity;
  message: string;
  createdAt: number;
  resolved: boolean;
  resolvedAt: number | null;
  resolvedBy: string | null;
}

export interface NetworkTelemetrySummary {
  totalWsClients: number;
  activeRooms: number;
  playingRooms: number;
  connectedPlayers: number;
  totalRosterPlayers: number;
  publicSpectators: number;
  judgeSessions: number;
  supervisorsOnline: number;
  supervisorsTotal: number;
  broadcastFeeds: number;
  unresolvedIncidents: number;
  uptimeSec: number;
  memoryRssMb: number;
}

export interface SupervisorOverviewPayload {
  role: JudgeAuthRole;
  viewerSeatId: string | null;
  totalSeats: number;
  onlineCount: number;
  seats: SupervisorSeatView[];
  incidents: SupervisorIncident[];
  telemetry: NetworkTelemetrySummary;
  updatedAt: number;
}

