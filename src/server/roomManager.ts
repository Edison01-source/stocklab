import crypto from 'node:crypto';
import type {
  ActionPlayPayload,
  GameState,
  RoomListItem,
  SellOrderPayload,
  SpectatorMode,
} from '../shared/types.ts';
import {
  addPlayerToLobby,
  confirmEconomyContinue,
  createInitialGameState,
  forceEconomyContinueByJudge,
  getActivePlayerId,
  getJudgeGameState,
  getPublicGameStateForPlayer,
  pickOrderCard,
  playActionTurn,
  removePlayerFromLobby,
  restartToLobby,
  startGame,
  submitBid,
  submitSellOrder,
  takeDebt,
} from './engine.ts';
import {
  runBotActionTurn,
  runBotBid,
  runBotPickOrderCard,
  runBotSell,
} from './bot.ts';
import type { WsClient } from './ws.ts';

interface ClientSession {
  client: WsClient;
  roomCode: string | null;
  playerId: string | null;
  isHostOnly: boolean;
  spectatorMode: SpectatorMode | null;
}

interface SpectatorEntry {
  client: WsClient;
  mode: SpectatorMode;
}

interface HostOnlyAccount {
  id: string;
  name: string;
  reconnectToken: string;
  client: WsClient | null;
}

interface RoomRecord {
  state: GameState;
  clients: Map<string, WsClient>; // playerId -> WsClient
  hostOnlyAccount: HostOnlyAccount | null;
  spectators: Map<string, SpectatorEntry>; // client.id -> SpectatorEntry
  botTimer: NodeJS.Timeout | null;
  lastActivityAt: number;
}

const BOT_NAMES = ['Bot Ardi', 'Bot Citra', 'Bot Dimas', 'Bot Nadia', 'Bot Reza'];

export class RoomManager {
  private rooms = new Map<string, RoomRecord>();
  private sessions = new Map<string, ClientSession>(); // client.id -> session
  private cleanupTimer: NodeJS.Timeout;
  public readonly judgeKey: string;

  constructor(judgeKey?: string) {
    this.judgeKey =
      judgeKey?.trim().toUpperCase() ||
      crypto.randomBytes(3).toString('hex').toUpperCase();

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
          if (room.botTimer) clearTimeout(room.botTimer);
          this.rooms.delete(code);
        }
      }
    }, 10 * 60 * 1000);
    this.cleanupTimer.unref();
  }

  public verifyJudgeKey(candidate: string): boolean {
    const clean = candidate.trim().toUpperCase();
    const expectedBuf = Buffer.from(this.judgeKey, 'utf8');
    const actualBuf = Buffer.from(clean, 'utf8');
    if (expectedBuf.length !== actualBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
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

  public attachClient(client: WsClient): void {
    const session: ClientSession = {
      client,
      roomCode: null,
      playerId: null,
      isHostOnly: false,
      spectatorMode: null,
    };
    this.sessions.set(client.id, session);

    client.onMessage((raw) => {
      this.handleRawMessage(session, raw);
    });

    client.onClose(() => {
      this.handleDisconnect(session);
      this.sessions.delete(client.id);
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
            addPlayerToLobby(room.state, botName, true);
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
        case 'start_game':
          this.withHostRoom(session, (room) => {
            startGame(room.state);
            this.broadcastRoomState(room);
            this.scheduleBots(room);
          });
          break;
        case 'pick_order_card':
          this.withPlayerRoom(session, (room, playerId) => {
            const slotIndex = Number(payload.slotIndex);
            pickOrderCard(room.state, playerId, slotIndex);
            this.broadcastRoomState(room);
            this.scheduleBots(room);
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
            this.broadcastRoomState(room);
            this.scheduleBots(room);
          });
          break;
        case 'play_action':
          this.withPlayerRoom(session, (room, playerId) => {
            playActionTurn(
              room.state,
              playerId,
              payload as unknown as ActionPlayPayload
            );
            this.broadcastRoomState(room);
            this.scheduleBots(room);
          });
          break;
        case 'submit_sell':
          this.withPlayerRoom(session, (room, playerId) => {
            const orders = (payload.orders ?? {}) as SellOrderPayload;
            submitSellOrder(room.state, playerId, orders);
            this.broadcastRoomState(room);
            this.scheduleBots(room);
          });
          break;
        case 'confirm_economy': {
          const forceByHost = Boolean(payload.forceByHost);
          if (forceByHost) {
            this.withHostRoom(session, (room, actorId) => {
              confirmEconomyContinue(room.state, actorId, true);
              this.broadcastRoomState(room);
              this.scheduleBots(room);
            });
          } else {
            this.withPlayerRoom(session, (room, playerId) => {
              confirmEconomyContinue(room.state, playerId, false);
              this.broadcastRoomState(room);
              this.scheduleBots(room);
            });
          }
          break;
        }
        case 'restart_lobby':
          this.withHostRoom(session, (room) => {
            if (room.botTimer) {
              clearTimeout(room.botTimer);
              room.botTimer = null;
            }
            restartToLobby(room.state);
            this.broadcastRoomState(room);
          });
          break;
        case 'leave_room':
          this.handleLeaveRoom(session);
          break;
        default:
          this.sendError(session.client, `Aksi tidak dikenal: ${String(type)}`);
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
    const trimmedKey = rawJudgeKey.trim();
    if (trimmedKey.length > 0) {
      if (!this.verifyJudgeKey(trimmedKey)) {
        throw new Error(
          'Kode Akses Juri tidak valid. Periksa Kode Akses Juri pada terminal server.'
        );
      }
      mode = 'judge';
    }

    this.detachFromCurrentRoom(session, true);

    room.spectators.set(session.client.id, { client: session.client, mode });
    room.lastActivityAt = Date.now();
    session.roomCode = code;
    session.playerId = null;
    session.isHostOnly = false;
    session.spectatorMode = mode;

    session.client.sendJson({
      type: 'spectator_joined',
      roomCode: code,
      mode,
    });
    this.broadcastRoomState(room);
  }

  private handleJudgeAdvanceEconomy(session: ClientSession): void {
    const isAuthorizedJudge =
      session.spectatorMode === 'judge' || session.isHostOnly;
    if (!isAuthorizedJudge || !session.roomCode) {
      throw new Error('Hanya Juri terverifikasi yang dapat menjalankan kontrol ini.');
    }
    const room = this.rooms.get(session.roomCode);
    if (!room) {
      throw new Error('Room tidak ditemukan.');
    }
    forceEconomyContinueByJudge(room.state);
    room.lastActivityAt = Date.now();
    this.broadcastRoomState(room);
    this.scheduleBots(room);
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
        if (room.state.players.length === 0) {
          this.closeRoomRecord(session.roomCode, room);
        } else if (room.state.phase === 'lobby') {
          // Alihkan hak Host ke pemain manusia pertama agar lobby tetap bisa dimulai
          const nextHost =
            room.state.players.find((p) => !p.isBot) ?? room.state.players[0];
          room.state.hostId = nextHost.id;
          room.state.hostName = nextHost.name;
          room.state.hostIsPlaying = true;
          room.hostOnlyAccount = null;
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
        }
        room.clients.delete(session.playerId);
        const hasNonPlayingHost = Boolean(room.hostOnlyAccount?.client);
        if (room.state.players.length === 0 && !hasNonPlayingHost) {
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
    if (room.botTimer) clearTimeout(room.botTimer);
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

  private broadcastRoomState(room: RoomRecord): void {
    const spectatorCount = room.spectators.size;

    // 1. Kirim state terfilter ketat ke masing-masing pemain
    for (const [playerId, client] of room.clients.entries()) {
      const filteredState = getPublicGameStateForPlayer(room.state, playerId);
      filteredState.spectatorCount = spectatorCount;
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

    // 3. Kirim state sesuai hak akses ke penonton publik vs juri lomba
    if (room.spectators.size > 0) {
      let cachedPublicState: ReturnType<typeof getPublicGameStateForPlayer> | null = null;

      for (const spec of room.spectators.values()) {
        if (spec.mode === 'judge') {
          spec.client.sendJson({
            type: 'state_update',
            state: ensureJudgeState(),
          });
        } else {
          if (!cachedPublicState) {
            cachedPublicState = getPublicGameStateForPlayer(room.state, null);
            cachedPublicState.spectatorCount = spectatorCount;
          }
          spec.client.sendJson({
            type: 'state_update',
            state: cachedPublicState,
          });
        }
      }
    }
  }

  private scheduleBots(room: RoomRecord): void {
    if (room.botTimer) {
      clearTimeout(room.botTimer);
      room.botTimer = null;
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

    const delayMs = state.phase === 'action' ? 700 : 450;
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      this.executeOneBotStep(room);
    }, delayMs);
  }

  private executeOneBotStep(room: RoomRecord): void {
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
          this.broadcastRoomState(room);
          this.scheduleBots(room);
        }
      } else if (state.phase === 'bidding') {
        const bot = state.players.find((p) => p.isBot && p.currentBid === null);
        if (bot) {
          runBotBid(state, bot);
          this.broadcastRoomState(room);
          this.scheduleBots(room);
        }
      } else if (state.phase === 'action') {
        const activeId = getActivePlayerId(state);
        const bot = state.players.find((p) => p.id === activeId && p.isBot);
        if (bot) {
          runBotActionTurn(state, bot);
          this.broadcastRoomState(room);
          this.scheduleBots(room);
        }
      } else if (state.phase === 'sell') {
        const bot = state.players.find((p) => p.isBot && !p.hasConfirmedSell);
        if (bot) {
          runBotSell(state, bot);
          this.broadcastRoomState(room);
          this.scheduleBots(room);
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
    }
  }
}
