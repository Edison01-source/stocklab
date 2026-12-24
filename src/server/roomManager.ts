import crypto from 'node:crypto';
import {
  ASSET_IDS,
  DEBT_REPAYMENT,
  SECTOR_CONFIGS,
  normalizeBotDifficulty,
} from '../shared/constants.ts';
import type {
  ActionPlayPayload,
  AssetId,
  BotDifficulty,
  CompletedMatchLogArchive,
  GamePhase,
  GameState,
  JudgeAuthIdentity,
  NetworkTelemetrySummary,
  PublicPhaseTimer,
  RoomListItem,
  SectorId,
  SellOrderPayload,
  SpectatorMode,
  TimerConfig,
  TournamentLiveSectorPrice,
} from '../shared/types.ts';
import {
  addPlayerToLobby,
  confirmEconomyContinue,
  createInitialGameState,
  forceEconomyContinueByJudge,
  getActivePlayerId,
  getAssetPrice,
  getJudgeGameState,
  getPublicGameStateForPlayer,
  handleActionTurnTimeout,
  handleBiddingTimeout,
  handleEconomyTimeout,
  handleOrderDrawTimeout,
  handleSellTimeout,
  pickOrderCard,
  playActionTurn,
  pushLog,
  removePlayerFromLobby,
  restartToLobby,
  startGame,
  submitBid,
  submitSellOrder,
  takeDebt,
  updateBotDifficulty,
  updateTimerConfig,
} from './engine.ts';
import {
  runBotActionTurn,
  runBotBid,
  runBotPickOrderCard,
  runBotSell,
} from './bot.ts';
import { SupervisorManager } from './supervisorManager.ts';
import { encodeTextFrame, type WsClient } from './ws.ts';

export type ClientChannel = 'public' | 'admin';

const PLAYER_ONLY_WS_TYPES = new Set<string>([
  'create_room',
  'join_room',
  'reconnect',
  'add_bot',
  'update_bot_difficulty',
  'remove_player',
  'update_timer_config',
  'start_game',
  'pick_order_card',
  'take_debt',
  'submit_bid',
  'play_action',
  'submit_sell',
  'confirm_economy',
  'restart_lobby',
  'leave_room',
]);

const ADMIN_ONLY_WS_TYPES = new Set<string>([
  'watch_supervisors',
  'unwatch_supervisors',
  'register_broadcast',
  'watch_tournament',
  'unwatch_tournament',
]);

interface ClientSession {
  client: WsClient;
  channel: ClientChannel;
  roomCode: string | null;
  playerId: string | null;
  isHostOnly: boolean;
  spectatorMode: SpectatorMode | null;
  supervisorSeatId: string | null;
  supervisorLabel: string | null;
  isBroadcastFeed: boolean;
}

interface SpectatorEntry {
  client: WsClient;
  mode: SpectatorMode;
  supervisorSeatId: string | null;
}

interface HostOnlyAccount {
  id: string;
  name: string;
  reconnectToken: string;
  client: WsClient | null;
}

interface RoomTimerRuntime {
  turnKey: string;
  phase: GamePhase;
  label: string;
  durationMs: number;
  startedAt: number;
  endsAt: number | null;
  actionUnlockedAt: number | null;
  paused: boolean;
  pausedRemainingMs: number;
  pausedReadLockRemainingMs: number;
  handle: NodeJS.Timeout | null;
}

interface RoomRecord {
  state: GameState;
  clients: Map<string, WsClient>; // playerId -> WsClient
  hostOnlyAccount: HostOnlyAccount | null;
  spectators: Map<string, SpectatorEntry>; // client.id -> SpectatorEntry
  botTimer: NodeJS.Timeout | null;
  phaseTimer: RoomTimerRuntime | null;
  lastActivityAt: number;
}

export interface RoomManagerOptions {
  timerScale?: number;
  supervisorSeats?: number;
}

export interface TournamentRoomPlayerSnapshot {
  id: string;
  name: string;
  avatarColor: string;
  isBot: boolean;
  connected: boolean;
  turnRank: number;
  coins: number;
  currentBid: number | null;
  debts: number;
  debtPenalty: number;
  shares: Record<AssetId, number>;
  totalShares: number;
  portfolioValue: number;
  estimatedNetWorth: number;
}

export interface TournamentRoomSnapshot {
  exists: boolean;
  phase?: GamePhase;
  week?: number;
  maxWeeks?: number;
  playerCount?: number;
  connectedCount?: number;
  playerNames?: string[];
  finalStandings?: GameState['finalStandings'];
  timer?: PublicPhaseTimer;
  sectors?: TournamentLiveSectorPrice[];
  reksadanaPrice?: number;
  activePlayerName?: string | null;
  players?: TournamentRoomPlayerSnapshot[];
  lastActivityAt?: number;
}

const BOT_NAMES = ['Bot Ardi', 'Bot Citra', 'Bot Dimas', 'Bot Nadia', 'Bot Reza'];

export class RoomManager {
  private static readonly MAX_ARCHIVED_MATCHES = 100;
  private rooms = new Map<string, RoomRecord>();
  private completedArchives = new Map<string, CompletedMatchLogArchive>();
  private sessions = new Map<string, ClientSession>(); // client.id -> session
  private roomChangeListeners: Array<(roomCode: string) => void> = [];
  private customMessageHandlers = new Map<
    string,
    (client: WsClient, payload: Record<string, unknown>) => void
  >();
  private clientDisconnectListeners: Array<(client: WsClient) => void> = [];
  private cleanupTimer: NodeJS.Timeout;
  private readonly timerScale: number;
  public readonly judgeKey: string;
  public readonly supervisorManager: SupervisorManager;

  constructor(judgeKey?: string, options?: RoomManagerOptions) {
    this.judgeKey =
      judgeKey?.trim().toUpperCase() ||
      crypto.randomBytes(3).toString('hex').toUpperCase();
    this.timerScale =
      options?.timerScale && options.timerScale > 0 ? options.timerScale : 1;
    this.supervisorManager = new SupervisorManager(
      this.judgeKey,
      options?.supervisorSeats
    );
    this.supervisorManager.attachTelemetrySource({
      getTelemetrySnapshot: (online, total, unresolved) =>
        this.buildTelemetrySnapshot(online, total, unresolved),
    });

    // Bersihkan room kosong yang idle lebih dari 2 jam
    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [code, room] of this.rooms.entries()) {
        const hostConnected = Boolean(room.hostOnlyAccount?.client);
        if (
          room.clients.size === 0 &&
          !hostConnected &&
          room.spectators.size === 0 &&
          now - room.lastActivityAt > 2 * 60 * 60 * 1000
        ) {
          this.archiveMatchIfFinished(room);
          if (room.botTimer) clearTimeout(room.botTimer);
          this.clearRoomPhaseTimer(room);
          this.rooms.delete(code);
        }
      }
    }, 10 * 60 * 1000);
    this.cleanupTimer.unref();
  }

  public onRoomChange(listener: (roomCode: string) => void): void {
    this.roomChangeListeners.push(listener);
  }

  public registerCustomMessageHandler(
    type: string,
    handler: (client: WsClient, payload: Record<string, unknown>) => void
  ): void {
    this.customMessageHandlers.set(type, handler);
  }

  public onClientDisconnect(listener: (client: WsClient) => void): void {
    this.clientDisconnectListeners.push(listener);
  }

  private emitRoomChange(roomCode: string): void {
    for (const listener of this.roomChangeListeners) {
      try {
        listener(roomCode);
      } catch (err) {
        console.error('[RoomChange Listener Error]', err);
      }
    }
  }

  public createManagedRoom(options: {
    hostName: string;
    timerConfig?: Partial<TimerConfig>;
  }): { roomCode: string; hostId: string; reconnectToken: string } {
    const code = this.generateRoomCode();
    const { state, hostAccount } = createInitialGameState(
      code,
      options.hostName || 'Panitia Turnamen',
      {
        hostOnly: true,
        timerConfig: options.timerConfig,
      }
    );

    const room: RoomRecord = {
      state,
      clients: new Map(),
      hostOnlyAccount: {
        id: hostAccount.id,
        name: hostAccount.name,
        reconnectToken: hostAccount.reconnectToken,
        client: null,
      },
      spectators: new Map(),
      botTimer: null,
      phaseTimer: null,
      lastActivityAt: Date.now(),
    };
    this.rooms.set(code, room);
    this.emitRoomChange(code);

    return {
      roomCode: code,
      hostId: hostAccount.id,
      reconnectToken: hostAccount.reconnectToken,
    };
  }

  public fillRoomWithBots(
    rawRoomCode: string,
    preferredNames: string[] = [],
    difficulty?: BotDifficulty
  ): { added: number; playerCount: number } {
    const code = rawRoomCode.trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) {
      throw new Error(`Room "${code}" tidak ditemukan.`);
    }
    if (room.state.phase !== 'lobby') {
      throw new Error('Hanya dapat menambah Bot saat room berada di Lobby.');
    }

    const botDiff = normalizeBotDifficulty(difficulty);
    const existingLower = new Set(
      room.state.players.map((p) => p.name.trim().toLowerCase())
    );
    const targetCount =
      preferredNames.length >= 3 && preferredNames.length <= 5
        ? preferredNames.length
        : Math.max(3, Math.min(5, preferredNames.length || 3));

    let added = 0;
    for (const rawName of preferredNames) {
      if (room.state.players.length >= targetCount) break;
      const clean = rawName.trim().slice(0, 20);
      if (!clean || existingLower.has(clean.toLowerCase())) continue;
      addPlayerToLobby(room.state, clean, true, botDiff);
      existingLower.add(clean.toLowerCase());
      added++;
    }

    while (room.state.players.length < targetCount && room.state.players.length < 5) {
      const fallback =
        BOT_NAMES.find((n) => !existingLower.has(n.toLowerCase())) ??
        `Bot ${room.state.players.length + 1}`;
      addPlayerToLobby(room.state, fallback, true, botDiff);
      existingLower.add(fallback.toLowerCase());
      added++;
    }

    room.lastActivityAt = Date.now();
    this.broadcastRoomState(room);
    return { added, playerCount: room.state.players.length };
  }

  public startRoomBySystem(rawRoomCode: string): void {
    const code = rawRoomCode.trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) {
      throw new Error(`Room "${code}" tidak ditemukan.`);
    }
    startGame(room.state);
    room.lastActivityAt = Date.now();
    this.afterGameStateChanged(room);
  }

  public getTournamentRoomSnapshot(rawRoomCode: string): TournamentRoomSnapshot {
    const code = rawRoomCode.trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) return { exists: false };

    const st = room.state;
    const connectedCount = st.players.filter((p) => p.isBot || p.connected).length;
    const activePlayerId = getActivePlayerId(st);
    const activePlayer = activePlayerId
      ? st.players.find((p) => p.id === activePlayerId) ?? null
      : null;

    const sectors: TournamentLiveSectorPrice[] = st.sectorOrder.map((secId) => {
      const cfg = SECTOR_CONFIGS[secId];
      const trackIndex = st.sectorTrackIndices[secId];
      return {
        sector: secId,
        price: cfg.track[trackIndex],
        trackIndex,
        startIndex: cfg.startIndex,
      };
    });

    const players: TournamentRoomPlayerSnapshot[] = st.players.map((p) => {
      let portfolioValue = 0;
      let totalShares = 0;
      for (const asset of ASSET_IDS) {
        const qty = p.shares[asset] ?? 0;
        totalShares += qty;
        portfolioValue += qty * getAssetPrice(st, asset);
      }
      const debtPenalty = p.debts * DEBT_REPAYMENT;
      const estimatedNetWorth = p.coins + portfolioValue - debtPenalty;
      const turnIdx = st.turnOrder.indexOf(p.id);
      return {
        id: p.id,
        name: p.name,
        avatarColor: p.avatarColor,
        isBot: p.isBot,
        connected: p.isBot || p.connected,
        turnRank: turnIdx >= 0 ? turnIdx + 1 : 0,
        coins: p.coins,
        currentBid: p.currentBid,
        debts: p.debts,
        debtPenalty,
        shares: { ...p.shares },
        totalShares,
        portfolioValue,
        estimatedNetWorth,
      };
    });

    return {
      exists: true,
      phase: st.phase,
      week: st.week,
      maxWeeks: st.maxWeeks,
      playerCount: st.players.length,
      connectedCount,
      playerNames: st.players.map((p) => p.name),
      finalStandings: st.finalStandings.map((s) => ({ ...s })),
      timer: this.buildPublicTimer(room),
      sectors,
      reksadanaPrice: getAssetPrice(st, 'reksadana'),
      activePlayerName: activePlayer?.name ?? null,
      players,
      lastActivityAt: room.lastActivityAt,
    };
  }

  public verifyMasterJudgeKey(candidate: string): boolean {
    const clean = candidate.trim().toUpperCase();
    const expectedBuf = Buffer.from(this.judgeKey, 'utf8');
    const actualBuf = Buffer.from(clean, 'utf8');
    if (expectedBuf.length !== actualBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  }

  public verifyJudgeIdentity(candidate: string): JudgeAuthIdentity {
    if (this.verifyMasterJudgeKey(candidate)) {
      return {
        valid: true,
        role: 'head_judge',
        seatId: null,
        label: 'Ketua Juri / Panitia Pusat',
        assignedTableIndex: null,
        assignedRoomCode: null,
      };
    }
    return this.supervisorManager.verifyKey(candidate);
  }

  public verifyJudgeKey(candidate: string): boolean {
    return this.verifyJudgeIdentity(candidate).valid;
  }

  public buildTelemetrySnapshot(
    supervisorsOnline: number,
    supervisorsTotal: number,
    unresolvedIncidents: number
  ): NetworkTelemetrySummary {
    let playingRooms = 0;
    let connectedPlayers = 0;
    let totalRosterPlayers = 0;
    let publicSpectators = 0;
    let judgeSessions = 0;

    for (const room of this.rooms.values()) {
      if (room.state.phase !== 'lobby' && room.state.phase !== 'game_over') {
        playingRooms++;
      }
      totalRosterPlayers += room.state.players.length;
      for (const p of room.state.players) {
        if (!p.isBot && p.connected) connectedPlayers++;
      }
      for (const spec of room.spectators.values()) {
        if (spec.mode === 'judge') judgeSessions++;
        else publicSpectators++;
      }
    }

    let broadcastFeeds = 0;
    for (const sess of this.sessions.values()) {
      if (sess.isBroadcastFeed) broadcastFeeds++;
    }

    return {
      totalWsClients: this.sessions.size,
      activeRooms: this.rooms.size,
      playingRooms,
      connectedPlayers,
      totalRosterPlayers,
      publicSpectators,
      judgeSessions,
      supervisorsOnline,
      supervisorsTotal,
      broadcastFeeds,
      unresolvedIncidents,
      uptimeSec: Math.floor(process.uptime()),
      memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    };
  }

  public getRoomSummary(roomCode: string): {
    exists: boolean;
    phase?: string;
    playerCount?: number;
    spectatorCount?: number;
  } {
    const room = this.rooms.get(roomCode.toUpperCase());
    if (!room) return { exists: false };
    return {
      exists: true,
      phase: room.state.phase,
      playerCount: room.state.players.length,
      spectatorCount: room.spectators.size,
    };
  }

  private buildMatchLogArchive(
    state: GameState,
    finishedAt = Date.now()
  ): CompletedMatchLogArchive {
    const finalPrices = {} as Record<SectorId, number>;
    for (const s of state.sectorOrder) {
      finalPrices[s] = getAssetPrice(state, s);
    }
    const reksadanaLinked: [SectorId, SectorId] = [
      state.sectorOrder[1],
      state.sectorOrder[2],
    ];
    return {
      roomCode: state.roomCode,
      hostName: state.hostName,
      finishedAt,
      week: state.week,
      maxWeeks: state.maxWeeks,
      phase: state.phase,
      sectorOrder: [...state.sectorOrder],
      finalPrices,
      reksadanaPrice: getAssetPrice(state, 'reksadana'),
      reksadanaLinked,
      finalStandings: state.finalStandings.map((row) => ({
        ...row,
        sharesBreakdown: row.sharesBreakdown.map((b) => ({ ...b })),
      })),
      logs: [...state.logs].reverse().map((entry) => ({ ...entry })),
    };
  }

  private archiveMatchIfFinished(room: RoomRecord): void {
    if (room.state.phase !== 'game_over') return;
    const code = room.state.roomCode.toUpperCase();
    const existing = this.completedArchives.get(code);
    const latestLogId = room.state.logs[0]?.id ?? null;
    const archivedLatestId =
      existing && existing.logs.length > 0
        ? existing.logs[existing.logs.length - 1]?.id ?? null
        : null;
    if (
      existing &&
      existing.logs.length === room.state.logs.length &&
      archivedLatestId === latestLogId &&
      existing.finalStandings.length === room.state.finalStandings.length
    ) {
      return;
    }

    const archive = this.buildMatchLogArchive(room.state, Date.now());
    // Hapus lalu set ulang agar urutan LRU Map tetap segar
    this.completedArchives.delete(code);
    this.completedArchives.set(code, archive);

    while (this.completedArchives.size > RoomManager.MAX_ARCHIVED_MATCHES) {
      const oldestKey = this.completedArchives.keys().next().value;
      if (oldestKey !== undefined) {
        this.completedArchives.delete(oldestKey);
      } else {
        break;
      }
    }
  }

  public getMatchLogArchive(
    roomCode: string,
    options?: { allowInProgress?: boolean }
  ):
    | { status: 'ok'; archive: CompletedMatchLogArchive }
    | { status: 'in_progress'; message: string }
    | { status: 'not_found'; message: string } {
    const code = roomCode.trim().toUpperCase();
    if (!code) {
      return { status: 'not_found', message: 'Kode room tidak valid.' };
    }

    const room = this.rooms.get(code);
    if (room) {
      if (room.state.phase === 'game_over') {
        this.archiveMatchIfFinished(room);
        const archived = this.completedArchives.get(code);
        return {
          status: 'ok',
          archive: archived ?? this.buildMatchLogArchive(room.state),
        };
      }
      if (options?.allowInProgress) {
        return {
          status: 'ok',
          archive: this.buildMatchLogArchive(room.state),
        };
      }
      if (room.state.phase === 'lobby') {
        const prevArchive = this.completedArchives.get(code);
        if (prevArchive) {
          return { status: 'ok', archive: prevArchive };
        }
        return {
          status: 'in_progress',
          message:
            'Permainan di room ini belum selesai. Catatan bursa lengkap dapat diakses setelah permainan berakhir.',
        };
      }
      return {
        status: 'in_progress',
        message:
          'Permainan masih berlangsung. Catatan bursa lengkap baru dapat diakses/diunduh setelah permainan selesai.',
      };
    }

    const archived = this.completedArchives.get(code);
    if (archived) {
      return { status: 'ok', archive: archived };
    }

    return {
      status: 'not_found',
      message: `Arsip catatan bursa untuk room ${code} tidak ditemukan.`,
    };
  }

  public listRooms(): RoomListItem[] {
    const list: RoomListItem[] = [];
    for (const room of this.rooms.values()) {
      list.push({
        roomCode: room.state.roomCode,
        phase: room.state.phase,
        week: room.state.week,
        maxWeeks: room.state.maxWeeks,
        playerCount: room.state.players.length,
        spectatorCount: room.spectators.size,
        playerNames: room.state.players.map((p) => p.name),
        lastActivityAt: room.lastActivityAt,
      });
    }
    list.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    return list;
  }

  public attachClient(client: WsClient, channel: ClientChannel = 'public'): void {
    const session: ClientSession = {
      client,
      channel,
      roomCode: null,
      playerId: null,
      isHostOnly: false,
      spectatorMode: null,
      supervisorSeatId: null,
      supervisorLabel: null,
      isBroadcastFeed: false,
    };
    this.sessions.set(client.id, session);

    client.onMessage((raw) => {
      this.handleRawMessage(session, raw);
    });

    client.onClose(() => {
      this.handleDisconnect(session);
      this.supervisorManager.unregisterClient(client.id);
      for (const listener of this.clientDisconnectListeners) {
        try {
          listener(client);
        } catch (err) {
          console.error('[ClientDisconnect Listener Error]', err);
        }
      }
      this.sessions.delete(client.id);
      this.supervisorManager.broadcastOverview();
    });
  }

  private generateRoomCode(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 20; attempt++) {
      let code = '';
      const bytes = crypto.randomBytes(4);
      for (let i = 0; i < 4; i++) {
        code += chars[bytes[i] % chars.length];
      }
      if (!this.rooms.has(code)) return code;
    }
    return crypto.randomBytes(3).toString('hex').toUpperCase();
  }

  private handleRawMessage(session: ClientSession, raw: string): void {
    let msg: { type?: string; payload?: Record<string, unknown> };
    try {
      msg = JSON.parse(raw);
    } catch {
      this.sendError(session.client, 'Format pesan tidak valid.');
      return;
    }

    const type = msg.type;
    const payload = msg.payload ?? {};

    try {
      if (typeof type === 'string') {
        if (session.channel === 'admin' && PLAYER_ONLY_WS_TYPES.has(type)) {
          throw new Error(
            'Port ini khusus Server (Pengawas, Juri, Turnamen & Broadcast). Pemain harus masuk lewat port Pemain & Penonton.'
          );
        }
        if (session.channel === 'public' && ADMIN_ONLY_WS_TYPES.has(type)) {
          throw new Error(
            'Akses Pengawas, Turnamen, dan Broadcast tidak tersedia di port Pemain & Penonton. Gunakan port Server khusus panitia.'
          );
        }
      }

      switch (type) {
        case 'create_room':
          this.handleCreateRoom(
            session,
            String(payload.playerName ?? ''),
            Boolean(payload.hostOnly)
          );
          break;
        case 'join_room':
          this.handleJoinRoom(
            session,
            String(payload.roomCode ?? ''),
            String(payload.playerName ?? '')
          );
          break;
        case 'reconnect':
          this.handleReconnect(
            session,
            String(payload.roomCode ?? ''),
            String(payload.playerId ?? ''),
            String(payload.reconnectToken ?? '')
          );
          break;
        case 'list_rooms':
          session.client.sendJson({
            type: 'rooms_list',
            rooms: this.listRooms(),
          });
          break;
        case 'watch_room':
          this.handleWatchRoom(
            session,
            String(payload.roomCode ?? ''),
            payload.judgeKey !== undefined ? String(payload.judgeKey) : ''
          );
          break;
        case 'stop_watching':
          this.detachFromCurrentRoom(session, true);
          session.client.sendJson({ type: 'spectator_left' });
          break;
        case 'judge_advance_economy':
          this.handleJudgeAdvanceEconomy(session);
          break;
        case 'add_bot':
          this.withHostRoom(session, (room) => {
            const used = new Set(room.state.players.map((p) => p.name));
            const botName =
              BOT_NAMES.find((n) => !used.has(n)) ??
              `Bot ${room.state.players.length + 1}`;
            const difficulty = normalizeBotDifficulty(payload.difficulty);
            addPlayerToLobby(room.state, botName, true, difficulty);
            this.broadcastRoomState(room);
          });
          break;
        case 'update_bot_difficulty':
          this.withHostRoom(session, (room) => {
            const targetId = String(payload.targetPlayerId ?? '');
            const difficulty = normalizeBotDifficulty(payload.difficulty);
            updateBotDifficulty(room.state, targetId, difficulty);
            this.broadcastRoomState(room);
          });
          break;
        case 'remove_player':
          this.withHostRoom(session, (room, actorId) => {
            const targetId = String(payload.targetPlayerId ?? '');
            if (targetId === actorId) {
              throw new Error('Host tidak bisa mengeluarkan dirinya sendiri.');
            }
            removePlayerFromLobby(room.state, targetId);
            const kickedClient = room.clients.get(targetId);
            if (kickedClient) {
              kickedClient.sendJson({
                type: 'kicked',
                message: 'Kamu dikeluarkan oleh Host dari lobby.',
              });
              room.clients.delete(targetId);
            }
            this.broadcastRoomState(room);
          });
          break;
        case 'update_timer_config':
          this.withHostRoom(session, (room) => {
            updateTimerConfig(room.state, payload as Partial<TimerConfig>);
            this.broadcastRoomState(room);
          });
          break;
        case 'pause_timer':
          this.handleSetTimerPaused(session, true);
          break;
        case 'resume_timer':
          this.handleSetTimerPaused(session, false);
          break;
        case 'start_game':
          this.withHostRoom(session, (room) => {
            startGame(room.state);
            this.afterGameStateChanged(room);
          });
          break;
        case 'pick_order_card':
          this.withPlayerRoom(session, (room, playerId) => {
            const slotIndex = Number(payload.slotIndex);
            pickOrderCard(room.state, playerId, slotIndex);
            this.afterGameStateChanged(room);
          });
          break;
        case 'take_debt':
          this.withPlayerRoom(session, (room, playerId) => {
            takeDebt(room.state, playerId);
            this.broadcastRoomState(room);
          });
          break;
        case 'submit_bid':
          this.withPlayerRoom(session, (room, playerId) => {
            const amount = Number(payload.amount);
            submitBid(room.state, playerId, amount);
            this.afterGameStateChanged(room);
          });
          break;
        case 'play_action':
          this.withPlayerRoom(session, (room, playerId) => {
            playActionTurn(
              room.state,
              playerId,
              payload as unknown as ActionPlayPayload
            );
            this.afterGameStateChanged(room);
          });
          break;
        case 'submit_sell':
          this.withPlayerRoom(session, (room, playerId) => {
            const orders = (payload.orders ?? {}) as SellOrderPayload;
            submitSellOrder(room.state, playerId, orders);
            this.afterGameStateChanged(room);
          });
          break;
        case 'confirm_economy': {
          const forceByHost = Boolean(payload.forceByHost);
          if (forceByHost) {
            this.withHostRoom(session, (room, actorId) => {
              this.assertEconomyReadLockPassed(room);
              confirmEconomyContinue(room.state, actorId, true);
              this.afterGameStateChanged(room);
            });
          } else {
            this.withPlayerRoom(session, (room, playerId) => {
              this.assertEconomyReadLockPassed(room);
              confirmEconomyContinue(room.state, playerId, false);
              this.afterGameStateChanged(room);
            });
          }
          break;
        }
        case 'restart_lobby':
          this.withHostRoom(session, (room) => {
            this.archiveMatchIfFinished(room);
            if (room.botTimer) {
              clearTimeout(room.botTimer);
              room.botTimer = null;
            }
            this.clearRoomPhaseTimer(room);
            restartToLobby(room.state);
            this.broadcastRoomState(room);
          });
          break;
        case 'leave_room':
          this.handleLeaveRoom(session);
          break;
        case 'watch_supervisors': {
          const id = this.verifyJudgeIdentity(String(payload.judgeKey ?? ''));
          if (!id.valid || !id.role) {
            throw new Error('Kode Akses Juri atau Pengawas tidak valid.');
          }
          if (id.role === 'supervisor' && id.seatId) {
            session.supervisorSeatId = id.seatId;
            session.supervisorLabel = id.label;
          }
          this.supervisorManager.addWatcher(session.client, id.role, id.seatId);
          break;
        }
        case 'unwatch_supervisors':
          this.supervisorManager.removeWatcher(session.client.id);
          break;
        case 'register_broadcast':
          session.isBroadcastFeed = true;
          session.client.sendJson({
            type: 'broadcast_registered',
            telemetry: this.supervisorManager.getTelemetry(),
          });
          this.supervisorManager.broadcastOverview();
          break;
        default: {
          const customHandler =
            typeof type === 'string' ? this.customMessageHandlers.get(type) : undefined;
          if (customHandler) {
            customHandler(session.client, payload);
          } else {
            this.sendError(session.client, `Aksi tidak dikenal: ${String(type)}`);
          }
        }
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Terjadi kesalahan pada server.';
      this.sendError(session.client, message);
    }
  }

  private handleWatchRoom(
    session: ClientSession,
    rawRoomCode: string,
    rawJudgeKey: string
  ): void {
    const code = rawRoomCode.trim().toUpperCase();
    if (!code) {
      throw new Error('Masukkan kode room yang ingin ditonton.');
    }
    const room = this.rooms.get(code);
    if (!room) {
      throw new Error(`Room "${code}" tidak ditemukan.`);
    }

    let mode: SpectatorMode = 'public';
    let supervisorSeatId: string | null = null;
    let supervisorLabel: string | null = null;
    const trimmedKey = rawJudgeKey.trim();
    if (trimmedKey.length > 0) {
      if (session.channel === 'public') {
        throw new Error(
          'Akses Juri / Pengawas dinonaktifkan di port Pemain & Penonton. Gunakan port Server khusus panitia.'
        );
      }
      const identity = this.verifyJudgeIdentity(trimmedKey);
      if (!identity.valid) {
        throw new Error(
          'Kode Akses Juri tidak valid. Periksa Master Key Panitia atau kode Pengawas Resmi (P01–P20).'
        );
      }
      mode = 'judge';
      supervisorSeatId = identity.seatId;
      supervisorLabel = identity.label;
    }

    this.detachFromCurrentRoom(session, true);

    room.spectators.set(session.client.id, {
      client: session.client,
      mode,
      supervisorSeatId,
    });
    room.lastActivityAt = Date.now();
    session.roomCode = code;
    session.playerId = null;
    session.isHostOnly = false;
    session.spectatorMode = mode;
    session.supervisorSeatId = supervisorSeatId;
    session.supervisorLabel = supervisorLabel;

    if (supervisorSeatId) {
      this.supervisorManager.registerSeatConnection(supervisorSeatId, session.client, code);
    }

    session.client.sendJson({
      type: 'spectator_joined',
      roomCode: code,
      mode,
      supervisorSeat: supervisorSeatId
        ? { seatId: supervisorSeatId, label: supervisorLabel }
        : null,
    });
    this.broadcastRoomState(room);
    this.supervisorManager.broadcastOverview();
  }

  private handleJudgeAdvanceEconomy(session: ClientSession): void {
    const isAuthorizedJudge =
      session.spectatorMode === 'judge' || session.isHostOnly;
    if (!isAuthorizedJudge || !session.roomCode) {
      throw new Error('Hanya Juri terverifikasi (atau Pengawas Resmi) yang dapat menjalankan kontrol ini.');
    }
    const room = this.rooms.get(session.roomCode);
    if (!room) {
      throw new Error('Room tidak ditemukan.');
    }
    this.assertEconomyReadLockPassed(room);
    forceEconomyContinueByJudge(room.state);
    if (session.supervisorSeatId) {
      pushLog(
        room.state,
        `Fase Ekonomi dilanjutkan oleh ${session.supervisorLabel ?? session.supervisorSeatId}.`,
        'special'
      );
      this.supervisorManager.recordSupervisorAction(session.supervisorSeatId);
    }
    room.lastActivityAt = Date.now();
    this.afterGameStateChanged(room);
  }

  private handleSetTimerPaused(session: ClientSession, pause: boolean): void {
    if (!session.roomCode) {
      throw new Error('Kamu belum tergabung di room mana pun.');
    }
    const room = this.rooms.get(session.roomCode);
    if (!room) {
      throw new Error('Room tidak ditemukan.');
    }
    const isJudgeSpec = session.spectatorMode === 'judge';
    const isRoomHost =
      !session.spectatorMode &&
      session.playerId !== null &&
      session.playerId === room.state.hostId;
    if (!isJudgeSpec && !isRoomHost) {
      throw new Error('Hanya Host atau Juri / Pengawas terverifikasi yang dapat menjeda/melanjutkan timer.');
    }
    if (!room.state.timerConfig.enabled || !room.phaseTimer) {
      throw new Error('Tidak ada timer aktif pada fase saat ini.');
    }

    const actorLabel = isJudgeSpec
      ? session.supervisorLabel
        ? `${session.supervisorLabel} (${session.supervisorSeatId ?? 'Juri'})`
        : 'Juri'
      : `Host (${room.state.hostName})`;
    const now = Date.now();

    if (pause) {
      if (room.phaseTimer.paused) return;
      const rem = room.phaseTimer.endsAt
        ? Math.max(250, room.phaseTimer.endsAt - now)
        : 0;
      const lockRem = room.phaseTimer.actionUnlockedAt
        ? Math.max(0, room.phaseTimer.actionUnlockedAt - now)
        : 0;
      if (room.phaseTimer.handle) {
        clearTimeout(room.phaseTimer.handle);
        room.phaseTimer.handle = null;
      }
      if (room.botTimer) {
        clearTimeout(room.botTimer);
        room.botTimer = null;
      }
      room.phaseTimer.paused = true;
      room.phaseTimer.pausedRemainingMs = rem;
      room.phaseTimer.pausedReadLockRemainingMs = lockRem;
      room.phaseTimer.endsAt = null;
      room.phaseTimer.actionUnlockedAt = null;
      room.lastActivityAt = now;
      pushLog(room.state, `⏸ Timer dijeda oleh ${actorLabel}.`, 'special');
      this.supervisorManager.recordSupervisorAction(session.supervisorSeatId);
      this.broadcastRoomState(room);
    } else {
      if (!room.phaseTimer.paused) return;
      const rem = Math.max(150, room.phaseTimer.pausedRemainingMs);
      const lockRem = Math.max(0, room.phaseTimer.pausedReadLockRemainingMs);
      room.phaseTimer.paused = false;
      room.phaseTimer.endsAt = now + rem;
      room.phaseTimer.actionUnlockedAt = lockRem > 0 ? now + lockRem : null;
      const expectedKey = room.phaseTimer.turnKey;
      room.phaseTimer.handle = setTimeout(() => {
        this.onPhaseTimerExpired(room, expectedKey);
      }, rem);
      room.lastActivityAt = now;
      pushLog(room.state, `▶ Timer dilanjutkan oleh ${actorLabel}.`, 'special');
      this.supervisorManager.recordSupervisorAction(session.supervisorSeatId);
      this.broadcastRoomState(room);
      this.scheduleBots(room);
    }
  }

  private handleCreateRoom(
    session: ClientSession,
    playerName: string,
    hostOnly = false
  ): void {
    const clean = playerName.trim();
    if (!clean) {
      throw new Error('Masukkan nama terlebih dahulu.');
    }

    this.detachFromCurrentRoom(session, true);

    const code = this.generateRoomCode();
    const { state, host, hostAccount } = createInitialGameState(code, clean, {
      hostOnly,
    });

    const room: RoomRecord = {
      state,
      clients: host ? new Map([[host.id, session.client]]) : new Map(),
      hostOnlyAccount: hostOnly
        ? {
            id: hostAccount.id,
            name: hostAccount.name,
            reconnectToken: hostAccount.reconnectToken,
            client: session.client,
          }
        : null,
      spectators: new Map(),
      botTimer: null,
      phaseTimer: null,
      lastActivityAt: Date.now(),
    };
    this.rooms.set(code, room);

    session.roomCode = code;
    session.playerId = hostAccount.id;
    session.isHostOnly = hostOnly;
    session.spectatorMode = null;

    session.client.sendJson({
      type: 'session_joined',
      roomCode: code,
      playerId: hostAccount.id,
      reconnectToken: hostAccount.reconnectToken,
      isHostOnly: hostOnly,
    });
    this.broadcastRoomState(room);
  }

  private handleJoinRoom(
    session: ClientSession,
    rawRoomCode: string,
    playerName: string
  ): void {
    const code = rawRoomCode.trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) {
      throw new Error(`Room "${code}" tidak ditemukan.`);
    }

    this.detachFromCurrentRoom(session, true);

    const player = addPlayerToLobby(room.state, playerName, false);
    room.clients.set(player.id, session.client);
    room.lastActivityAt = Date.now();

    session.roomCode = code;
    session.playerId = player.id;
    session.isHostOnly = false;
    session.spectatorMode = null;

    session.client.sendJson({
      type: 'session_joined',
      roomCode: code,
      playerId: player.id,
      reconnectToken: player.reconnectToken,
      isHostOnly: false,
    });
    this.broadcastRoomState(room);
  }

  private handleReconnect(
    session: ClientSession,
    rawRoomCode: string,
    playerId: string,
    reconnectToken: string
  ): void {
    const code = rawRoomCode.trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) {
      session.client.sendJson({
        type: 'reconnect_failed',
        message: 'Room sudah tidak aktif.',
      });
      return;
    }

    // 1. Cek apakah sesi yang reconnect adalah Host/Juri (tidak ikut bermain)
    if (
      room.hostOnlyAccount &&
      room.hostOnlyAccount.id === playerId &&
      room.hostOnlyAccount.reconnectToken === reconnectToken
    ) {
      this.detachFromCurrentRoom(session, true);
      room.hostOnlyAccount.client = session.client;
      room.lastActivityAt = Date.now();
      session.roomCode = code;
      session.playerId = room.hostOnlyAccount.id;
      session.isHostOnly = true;
      session.spectatorMode = null;

      session.client.sendJson({
        type: 'session_joined',
        roomCode: code,
        playerId: room.hostOnlyAccount.id,
        reconnectToken: room.hostOnlyAccount.reconnectToken,
        isHostOnly: true,
        reconnected: true,
      });
      this.broadcastRoomState(room);
      return;
    }

    // 2. Cek pemain reguler
    const player = room.state.players.find(
      (p) => p.id === playerId && p.reconnectToken === reconnectToken && !p.isBot
    );
    if (!player) {
      session.client.sendJson({
        type: 'reconnect_failed',
        message: 'Sesi pemain tidak cocok.',
      });
      return;
    }

    this.detachFromCurrentRoom(session, true);

    player.connected = true;
    room.clients.set(player.id, session.client);
    room.lastActivityAt = Date.now();
    session.roomCode = code;
    session.playerId = player.id;
    session.isHostOnly = false;
    session.spectatorMode = null;

    session.client.sendJson({
      type: 'session_joined',
      roomCode: code,
      playerId: player.id,
      reconnectToken: player.reconnectToken,
      isHostOnly: false,
      reconnected: true,
    });
    this.broadcastRoomState(room);
  }

  private handleLeaveRoom(session: ClientSession): void {
    if (!session.roomCode) return;
    if (session.spectatorMode) {
      this.detachFromCurrentRoom(session, true);
      return;
    }

    const room = this.rooms.get(session.roomCode);
    if (room) {
      if (session.isHostOnly && room.hostOnlyAccount) {
        room.hostOnlyAccount.client = null;
        if (
          room.state.players.length === 0 ||
          (room.state.phase === 'game_over' && room.clients.size === 0)
        ) {
          this.closeRoomRecord(session.roomCode, room);
        } else if (room.state.phase === 'lobby' || room.state.phase === 'game_over') {
          // Alihkan hak Host ke pemain manusia yang masih terhubung agar sesi baru tetap bisa dimulai
          const nextHost =
            room.state.players.find((p) => !p.isBot && p.connected) ??
            room.state.players.find((p) => !p.isBot) ??
            room.state.players[0];
          if (nextHost) {
            room.state.hostId = nextHost.id;
            room.state.hostName = nextHost.name;
            room.state.hostIsPlaying = true;
            room.hostOnlyAccount = null;
          }
          this.broadcastRoomState(room);
        } else {
          this.broadcastRoomState(room);
        }
      } else if (session.playerId) {
        if (room.state.phase === 'lobby') {
          removePlayerFromLobby(room.state, session.playerId);
        } else {
          const p = room.state.players.find((x) => x.id === session.playerId);
          if (p) p.connected = false;
          if (
            room.state.phase === 'game_over' &&
            room.state.hostIsPlaying &&
            room.state.hostId === session.playerId
          ) {
            const nextHuman = room.state.players.find(
              (x) => !x.isBot && x.connected && x.id !== session.playerId
            );
            if (nextHuman) {
              room.state.hostId = nextHuman.id;
              room.state.hostName = nextHuman.name;
            }
          }
        }
        room.clients.delete(session.playerId);
        const hasNonPlayingHost = Boolean(room.hostOnlyAccount?.client);
        const shouldCloseAfterGameOver =
          room.state.phase === 'game_over' &&
          room.clients.size === 0 &&
          !hasNonPlayingHost;
        if (
          (room.state.players.length === 0 && !hasNonPlayingHost) ||
          shouldCloseAfterGameOver
        ) {
          this.closeRoomRecord(session.roomCode, room);
        } else {
          this.broadcastRoomState(room);
        }
      }
    }

    session.roomCode = null;
    session.playerId = null;
    session.isHostOnly = false;
    session.spectatorMode = null;
  }

  private closeRoomRecord(code: string, room: RoomRecord): void {
    this.archiveMatchIfFinished(room);
    if (room.botTimer) clearTimeout(room.botTimer);
    this.clearRoomPhaseTimer(room);
    for (const spec of room.spectators.values()) {
      spec.client.sendJson({
        type: 'room_closed',
        message: 'Room ditutup karena semua pemain & host telah keluar.',
      });
    }
    this.rooms.delete(code);
  }

  private detachFromCurrentRoom(
    session: ClientSession,
    broadcastIfSpectatorChanged = false
  ): void {
    if (!session.roomCode) return;
    const oldRoom = this.rooms.get(session.roomCode);
    if (oldRoom) {
      if (
        session.isHostOnly &&
        oldRoom.hostOnlyAccount &&
        oldRoom.hostOnlyAccount.client === session.client
      ) {
        oldRoom.hostOnlyAccount.client = null;
      }
      if (
        !session.isHostOnly &&
        session.playerId &&
        oldRoom.clients.get(session.playerId) === session.client
      ) {
        oldRoom.clients.delete(session.playerId);
      }
      const removedSpec = oldRoom.spectators.delete(session.client.id);
      if (removedSpec && broadcastIfSpectatorChanged) {
        this.broadcastRoomState(oldRoom);
      }
    }
    if (session.supervisorSeatId) {
      this.supervisorManager.updateSeatWatchingRoom(
        session.supervisorSeatId,
        session.client.id,
        null
      );
    }
    session.roomCode = null;
    session.playerId = null;
    session.isHostOnly = false;
    session.spectatorMode = null;
  }

  private handleDisconnect(session: ClientSession): void {
    if (!session.roomCode) return;
    const room = this.rooms.get(session.roomCode);
    if (!room) return;

    if (session.spectatorMode) {
      const removed = room.spectators.delete(session.client.id);
      if (removed) {
        this.broadcastRoomState(room);
      }
      return;
    }

    if (
      session.isHostOnly &&
      room.hostOnlyAccount &&
      room.hostOnlyAccount.client === session.client
    ) {
      room.hostOnlyAccount.client = null;
      room.lastActivityAt = Date.now();
      return;
    }

    if (session.playerId && room.clients.get(session.playerId) === session.client) {
      room.clients.delete(session.playerId);
      const player = room.state.players.find((p) => p.id === session.playerId);
      if (player) {
        player.connected = false;
      }
      room.lastActivityAt = Date.now();
      this.broadcastRoomState(room);
    }
  }

  private withPlayerRoom(
    session: ClientSession,
    fn: (room: RoomRecord, playerId: string) => void
  ): void {
    if (
      !session.roomCode ||
      !session.playerId ||
      session.spectatorMode ||
      session.isHostOnly
    ) {
      throw new Error('Aksi ini hanya tersedia untuk pemain di dalam room.');
    }
    const room = this.rooms.get(session.roomCode);
    if (!room) {
      throw new Error('Room tidak ditemukan.');
    }
    room.lastActivityAt = Date.now();
    fn(room, session.playerId);
  }

  private withHostRoom(
    session: ClientSession,
    fn: (room: RoomRecord, actorId: string) => void
  ): void {
    if (!session.roomCode || !session.playerId || session.spectatorMode) {
      throw new Error('Kamu belum tergabung sebagai Host di room mana pun.');
    }
    const room = this.rooms.get(session.roomCode);
    if (!room) {
      throw new Error('Room tidak ditemukan.');
    }
    if (room.state.hostId !== session.playerId) {
      throw new Error('Aksi ini hanya dapat dilakukan oleh Host room.');
    }
    room.lastActivityAt = Date.now();
    fn(room, session.playerId);
  }

  private sendError(client: WsClient, message: string): void {
    client.sendJson({ type: 'error', message });
  }

  private scaleDurationMs(seconds: number): number {
    if (seconds <= 0) return 0;
    return Math.max(40, Math.round(seconds * 1000 * this.timerScale));
  }

  private clearRoomPhaseTimer(room: RoomRecord): void {
    if (room.phaseTimer?.handle) {
      clearTimeout(room.phaseTimer.handle);
    }
    room.phaseTimer = null;
  }

  private computePhaseTimerSpec(state: GameState): {
    turnKey: string;
    phase: GamePhase;
    label: string;
    durationSec: number;
    readLockSec: number;
  } | null {
    const tc = state.timerConfig;
    if (!tc.enabled) return null;

    switch (state.phase) {
      case 'order_draw':
        return {
          turnKey: `w${state.week}_order_draw`,
          phase: 'order_draw',
          label: 'Pilih Kartu Urutan',
          durationSec: tc.orderDrawSec,
          readLockSec: 0,
        };
      case 'bidding':
        return {
          turnKey: `w${state.week}_bidding`,
          phase: 'bidding',
          label: 'Batas Bidding',
          durationSec: tc.biddingSec,
          readLockSec: 0,
        };
      case 'action': {
        const activeId = getActivePlayerId(state);
        const activePlayer = state.players.find((p) => p.id === activeId);
        return {
          turnKey: `w${state.week}_action_p${state.activeTurnPointer}_c${state.marketCards.length}_${activeId ?? 'none'}`,
          phase: 'action',
          label: activePlayer ? `Giliran ${activePlayer.name}` : 'Giliran Aksi',
          durationSec: tc.actionSec,
          readLockSec: 0,
        };
      }
      case 'sell':
        return {
          turnKey: `w${state.week}_sell`,
          phase: 'sell',
          label: 'Batas Fase Jual',
          durationSec: tc.sellSec,
          readLockSec: 0,
        };
      case 'economy':
        return {
          turnKey: `w${state.week}_economy`,
          phase: 'economy',
          label: 'Fase Ekonomi',
          durationSec: tc.economySec,
          readLockSec: Math.min(tc.economyReadLockSec, tc.economySec),
        };
      default:
        return null;
    }
  }

  private syncPhaseTimer(room: RoomRecord): void {
    const spec = this.computePhaseTimerSpec(room.state);
    if (!spec) {
      this.clearRoomPhaseTimer(room);
      return;
    }

    // Jika timer untuk fase & giliran ini sudah berjalan (atau sedang dijeda), jangan reset
    if (room.phaseTimer && room.phaseTimer.turnKey === spec.turnKey) {
      return;
    }

    this.clearRoomPhaseTimer(room);

    const now = Date.now();
    const durationMs = this.scaleDurationMs(spec.durationSec);
    const readLockMs = this.scaleDurationMs(spec.readLockSec);
    const endsAt = now + durationMs;
    const actionUnlockedAt = readLockMs > 0 ? now + readLockMs : null;

    const runtime: RoomTimerRuntime = {
      turnKey: spec.turnKey,
      phase: spec.phase,
      label: spec.label,
      durationMs,
      startedAt: now,
      endsAt,
      actionUnlockedAt,
      paused: false,
      pausedRemainingMs: durationMs,
      pausedReadLockRemainingMs: readLockMs,
      handle: null,
    };

    runtime.handle = setTimeout(() => {
      this.onPhaseTimerExpired(room, spec.turnKey);
    }, durationMs);

    room.phaseTimer = runtime;
  }

  private assertEconomyReadLockPassed(room: RoomRecord): void {
    if (room.state.phase !== 'economy' || !room.state.timerConfig.enabled) {
      return;
    }
    const rt = room.phaseTimer;
    if (!rt) return;

    const lockRemMs = rt.paused
      ? rt.pausedReadLockRemainingMs
      : rt.actionUnlockedAt
      ? Math.max(0, rt.actionUnlockedAt - Date.now())
      : 0;

    if (lockRemMs > 0) {
      const displaySec = Math.max(
        1,
        Math.ceil(lockRemMs / (1000 * this.timerScale))
      );
      throw new Error(
        `Tunggu ${displaySec} detik lagi untuk membaca efek 4 kartu ekonomi.`
      );
    }
  }

  private onPhaseTimerExpired(room: RoomRecord, expectedTurnKey: string): void {
    if (this.rooms.get(room.state.roomCode) !== room) return;
    if (!room.phaseTimer || room.phaseTimer.turnKey !== expectedTurnKey) return;
    if (room.phaseTimer.paused) return;

    room.phaseTimer.handle = null;

    try {
      let changed = false;
      switch (room.state.phase) {
        case 'order_draw':
          changed = handleOrderDrawTimeout(room.state);
          break;
        case 'bidding':
          changed = handleBiddingTimeout(room.state);
          break;
        case 'action':
          changed = handleActionTurnTimeout(room.state);
          break;
        case 'sell':
          changed = handleSellTimeout(room.state);
          break;
        case 'economy':
          changed = handleEconomyTimeout(room.state);
          break;
      }

      if (changed) {
        room.lastActivityAt = Date.now();
        this.afterGameStateChanged(room);
      }
    } catch (err) {
      console.error('[Phase Timer Error]', err);
    }
  }

  private buildPublicTimer(room: RoomRecord): PublicPhaseTimer {
    const now = Date.now();
    const enabled = room.state.timerConfig.enabled;
    const rt = room.phaseTimer;

    if (!enabled || !rt) {
      return {
        enabled,
        active: false,
        phase: room.state.phase,
        turnKey: '',
        label: enabled ? '' : 'Tanpa Timer',
        durationMs: 0,
        startedAt: null,
        endsAt: null,
        actionUnlockedAt: null,
        remainingMs: 0,
        readLockRemainingMs: 0,
        paused: false,
        serverNow: now,
      };
    }

    const remainingMs = rt.paused
      ? rt.pausedRemainingMs
      : rt.endsAt
      ? Math.max(0, rt.endsAt - now)
      : 0;
    const readLockRemainingMs = rt.paused
      ? rt.pausedReadLockRemainingMs
      : rt.actionUnlockedAt
      ? Math.max(0, rt.actionUnlockedAt - now)
      : 0;

    return {
      enabled: true,
      active: true,
      phase: rt.phase,
      turnKey: rt.turnKey,
      label: rt.label,
      durationMs: rt.durationMs,
      startedAt: rt.startedAt,
      endsAt: rt.endsAt,
      actionUnlockedAt: rt.actionUnlockedAt,
      remainingMs,
      readLockRemainingMs,
      paused: rt.paused,
      serverNow: now,
    };
  }

  private afterGameStateChanged(room: RoomRecord): void {
    this.archiveMatchIfFinished(room);
    this.syncPhaseTimer(room);
    this.broadcastRoomState(room);
    this.scheduleBots(room);
  }

  private broadcastRoomState(room: RoomRecord): void {
    const spectatorCount = room.spectators.size;
    const timerSnapshot = this.buildPublicTimer(room);

    // 1. Kirim state terfilter ketat ke masing-masing pemain
    for (const [playerId, client] of room.clients.entries()) {
      const filteredState = getPublicGameStateForPlayer(room.state, playerId);
      filteredState.spectatorCount = spectatorCount;
      filteredState.timer = { ...timerSnapshot };
      client.sendJson({
        type: 'state_update',
        state: filteredState,
      });
    }

    // 2. Hitung state Juri sekali bila ada Host/Juri (non-playing) atau Juri spectator
    let cachedJudgeState: ReturnType<typeof getJudgeGameState> | null = null;
    const ensureJudgeState = () => {
      if (!cachedJudgeState) {
        cachedJudgeState = getJudgeGameState(room.state);
        cachedJudgeState.spectatorCount = spectatorCount;
        cachedJudgeState.timer = { ...timerSnapshot };
      }
      return cachedJudgeState;
    };

    if (room.hostOnlyAccount?.client) {
      const hostJudgeState = {
        ...ensureJudgeState(),
        isHostViewer: true,
      };
      room.hostOnlyAccount.client.sendJson({
        type: 'state_update',
        state: hostJudgeState,
      });
    }

    // 3. Kirim state sesuai hak akses ke penonton publik vs pengawas (encode JSON + frame WS sekali saja!)
    if (room.spectators.size > 0) {
      let cachedJudgeFrame: Buffer | null = null;
      let cachedPublicFrame: Buffer | null = null;

      for (const spec of room.spectators.values()) {
        if (spec.mode === 'judge') {
          if (!cachedJudgeFrame) {
            cachedJudgeFrame = encodeTextFrame(
              JSON.stringify({
                type: 'state_update',
                state: ensureJudgeState(),
              })
            );
          }
          spec.client.sendRawFrame(cachedJudgeFrame);
        } else {
          if (!cachedPublicFrame) {
            const publicState = getPublicGameStateForPlayer(room.state, null);
            publicState.spectatorCount = spectatorCount;
            publicState.timer = { ...timerSnapshot };
            cachedPublicFrame = encodeTextFrame(
              JSON.stringify({
                type: 'state_update',
                state: publicState,
              })
            );
          }
          spec.client.sendRawFrame(cachedPublicFrame);
        }
      }
    }

    this.emitRoomChange(room.state.roomCode);
  }

  private scheduleBots(room: RoomRecord): void {
    if (room.botTimer) {
      clearTimeout(room.botTimer);
      room.botTimer = null;
    }

    // Jika timer sedang dijeda oleh Host/Juri, tunda langkah bot hingga dilanjutkan
    if (room.phaseTimer?.paused) {
      return;
    }

    const { state } = room;
    if (state.phase === 'lobby' || state.phase === 'game_over' || state.phase === 'economy') {
      return;
    }

    const hasPendingBot =
      (state.phase === 'order_draw' &&
        state.players.some(
          (p) =>
            p.isBot &&
            !state.orderDrawSlots.some((s) => s.pickedByPlayerId === p.id)
        )) ||
      (state.phase === 'bidding' &&
        state.players.some((p) => p.isBot && p.currentBid === null)) ||
      (state.phase === 'action' &&
        (() => {
          const activeId = getActivePlayerId(state);
          return Boolean(
            state.players.find((p) => p.id === activeId && p.isBot)
          );
        })()) ||
      (state.phase === 'sell' &&
        state.players.some((p) => p.isBot && !p.hasConfirmedSell));

    if (!hasPendingBot) return;

    const baseDelayMs = state.phase === 'action' ? 700 : 450;
    const delayMs = Math.max(
      40,
      Math.round(baseDelayMs * Math.min(1, this.timerScale))
    );
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      this.executeOneBotStep(room);
    }, delayMs);
  }

  private executeOneBotStep(room: RoomRecord): void {
    if (room.phaseTimer?.paused) return;
    const { state } = room;
    try {
      if (state.phase === 'order_draw') {
        const bot = state.players.find(
          (p) =>
            p.isBot &&
            !state.orderDrawSlots.some((s) => s.pickedByPlayerId === p.id)
        );
        if (bot) {
          runBotPickOrderCard(state, bot);
          this.afterGameStateChanged(room);
        }
      } else if (state.phase === 'bidding') {
        const bot = state.players.find((p) => p.isBot && p.currentBid === null);
        if (bot) {
          runBotBid(state, bot);
          this.afterGameStateChanged(room);
        }
      } else if (state.phase === 'action') {
        const activeId = getActivePlayerId(state);
        const bot = state.players.find((p) => p.id === activeId && p.isBot);
        if (bot) {
          runBotActionTurn(state, bot);
          this.afterGameStateChanged(room);
        }
      } else if (state.phase === 'sell') {
        const bot = state.players.find((p) => p.isBot && !p.hasConfirmedSell);
        if (bot) {
          runBotSell(state, bot);
          this.afterGameStateChanged(room);
        }
      }
    } catch (err) {
      console.error('[Bot Error]', err);
    }
  }

  public dispose(): void {
    clearInterval(this.cleanupTimer);
    for (const room of this.rooms.values()) {
      if (room.botTimer) clearTimeout(room.botTimer);
      this.clearRoomPhaseTimer(room);
    }
  }
}
