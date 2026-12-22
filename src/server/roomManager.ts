import crypto from 'node:crypto';
import type {
  ActionPlayPayload,
  GameState,
  SellOrderPayload,
} from '../shared/types.ts';
import {
  addPlayerToLobby,
  confirmEconomyContinue,
  createInitialGameState,
  getActivePlayerId,
  getPublicGameStateForPlayer,
  playActionTurn,
  removePlayerFromLobby,
  restartToLobby,
  startGame,
  submitBid,
  submitSellOrder,
  takeDebt,
} from './engine.ts';
import { runBotActionTurn, runBotBid, runBotSell } from './bot.ts';
import type { WsClient } from './ws.ts';

interface ClientSession {
  client: WsClient;
  roomCode: string | null;
  playerId: string | null;
}

interface RoomRecord {
  state: GameState;
  clients: Map<string, WsClient>; // playerId -> WsClient
  botTimer: NodeJS.Timeout | null;
  lastActivityAt: number;
}

const BOT_NAMES = ['Bot Ardi', 'Bot Citra', 'Bot Dimas', 'Bot Nadia', 'Bot Reza'];

export class RoomManager {
  private rooms = new Map<string, RoomRecord>();
  private sessions = new Map<string, ClientSession>(); // client.id -> session
  private cleanupTimer: NodeJS.Timeout;

  constructor() {
    // Bersihkan room kosong yang idle lebih dari 2 jam
    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [code, room] of this.rooms.entries()) {
        if (room.clients.size === 0 && now - room.lastActivityAt > 2 * 60 * 60 * 1000) {
          if (room.botTimer) clearTimeout(room.botTimer);
          this.rooms.delete(code);
        }
      }
    }, 10 * 60 * 1000);
    this.cleanupTimer.unref();
  }

  public getRoomSummary(roomCode: string): {
    exists: boolean;
    phase?: string;
    playerCount?: number;
  } {
    const room = this.rooms.get(roomCode.toUpperCase());
    if (!room) return { exists: false };
    return {
      exists: true,
      phase: room.state.phase,
      playerCount: room.state.players.length,
    };
  }

  public attachClient(client: WsClient): void {
    const session: ClientSession = {
      client,
      roomCode: null,
      playerId: null,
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
          this.handleCreateRoom(session, String(payload.playerName ?? ''));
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
        case 'add_bot':
          this.withRoom(session, (room, playerId) => {
            this.assertHost(room, playerId);
            const used = new Set(room.state.players.map((p) => p.name));
            const botName =
              BOT_NAMES.find((n) => !used.has(n)) ??
              `Bot ${room.state.players.length + 1}`;
            addPlayerToLobby(room.state, botName, true);
            this.broadcastRoomState(room);
          });
          break;
        case 'remove_player':
          this.withRoom(session, (room, playerId) => {
            this.assertHost(room, playerId);
            const targetId = String(payload.targetPlayerId ?? '');
            if (targetId === playerId) {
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
          this.withRoom(session, (room, playerId) => {
            this.assertHost(room, playerId);
            startGame(room.state);
            this.broadcastRoomState(room);
            this.scheduleBots(room);
          });
          break;
        case 'take_debt':
          this.withRoom(session, (room, playerId) => {
            takeDebt(room.state, playerId);
            this.broadcastRoomState(room);
          });
          break;
        case 'submit_bid':
          this.withRoom(session, (room, playerId) => {
            const amount = Number(payload.amount);
            submitBid(room.state, playerId, amount);
            this.broadcastRoomState(room);
            this.scheduleBots(room);
          });
          break;
        case 'play_action':
          this.withRoom(session, (room, playerId) => {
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
          this.withRoom(session, (room, playerId) => {
            const orders = (payload.orders ?? {}) as SellOrderPayload;
            submitSellOrder(room.state, playerId, orders);
            this.broadcastRoomState(room);
            this.scheduleBots(room);
          });
          break;
        case 'confirm_economy':
          this.withRoom(session, (room, playerId) => {
            const forceByHost = Boolean(payload.forceByHost);
            confirmEconomyContinue(room.state, playerId, forceByHost);
            this.broadcastRoomState(room);
            this.scheduleBots(room);
          });
          break;
        case 'restart_lobby':
          this.withRoom(session, (room, playerId) => {
            this.assertHost(room, playerId);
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

  private handleCreateRoom(session: ClientSession, playerName: string): void {
    const clean = playerName.trim();
    if (!clean) {
      throw new Error('Masukkan nama pemain terlebih dahulu.');
    }

    this.detachFromCurrentRoom(session);

    const code = this.generateRoomCode();
    const { state, host } = createInitialGameState(code, clean);
    const room: RoomRecord = {
      state,
      clients: new Map([[host.id, session.client]]),
      botTimer: null,
      lastActivityAt: Date.now(),
    };
    this.rooms.set(code, room);

    session.roomCode = code;
    session.playerId = host.id;

    session.client.sendJson({
      type: 'session_joined',
      roomCode: code,
      playerId: host.id,
      reconnectToken: host.reconnectToken,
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

    this.detachFromCurrentRoom(session);

    const player = addPlayerToLobby(room.state, playerName, false);
    room.clients.set(player.id, session.client);
    room.lastActivityAt = Date.now();

    session.roomCode = code;
    session.playerId = player.id;

    session.client.sendJson({
      type: 'session_joined',
      roomCode: code,
      playerId: player.id,
      reconnectToken: player.reconnectToken,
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

    this.detachFromCurrentRoom(session);

    player.connected = true;
    room.clients.set(player.id, session.client);
    room.lastActivityAt = Date.now();
    session.roomCode = code;
    session.playerId = player.id;

    session.client.sendJson({
      type: 'session_joined',
      roomCode: code,
      playerId: player.id,
      reconnectToken: player.reconnectToken,
      reconnected: true,
    });
    this.broadcastRoomState(room);
  }

  private handleLeaveRoom(session: ClientSession): void {
    if (!session.roomCode || !session.playerId) return;
    const room = this.rooms.get(session.roomCode);
    if (room) {
      if (room.state.phase === 'lobby') {
        removePlayerFromLobby(room.state, session.playerId);
      } else {
        const p = room.state.players.find((x) => x.id === session.playerId);
        if (p) p.connected = false;
      }
      room.clients.delete(session.playerId);
      if (room.state.players.length === 0) {
        if (room.botTimer) clearTimeout(room.botTimer);
        this.rooms.delete(session.roomCode);
      } else {
        this.broadcastRoomState(room);
      }
    }
    session.roomCode = null;
    session.playerId = null;
  }

  private detachFromCurrentRoom(session: ClientSession): void {
    if (!session.roomCode || !session.playerId) return;
    const oldRoom = this.rooms.get(session.roomCode);
    if (oldRoom) {
      if (oldRoom.clients.get(session.playerId) === session.client) {
        oldRoom.clients.delete(session.playerId);
      }
    }
    session.roomCode = null;
    session.playerId = null;
  }

  private handleDisconnect(session: ClientSession): void {
    if (!session.roomCode || !session.playerId) return;
    const room = this.rooms.get(session.roomCode);
    if (!room) return;
    if (room.clients.get(session.playerId) === session.client) {
      room.clients.delete(session.playerId);
      const player = room.state.players.find((p) => p.id === session.playerId);
      if (player) {
        player.connected = false;
      }
      room.lastActivityAt = Date.now();
      this.broadcastRoomState(room);
    }
  }

  private withRoom(
    session: ClientSession,
    fn: (room: RoomRecord, playerId: string) => void
  ): void {
    if (!session.roomCode || !session.playerId) {
      throw new Error('Kamu belum tergabung dalam room mana pun.');
    }
    const room = this.rooms.get(session.roomCode);
    if (!room) {
      throw new Error('Room tidak ditemukan.');
    }
    room.lastActivityAt = Date.now();
    fn(room, session.playerId);
  }

  private assertHost(room: RoomRecord, playerId: string): void {
    if (room.state.hostId !== playerId) {
      throw new Error('Aksi ini hanya dapat dilakukan oleh Host room.');
    }
  }

  private sendError(client: WsClient, message: string): void {
    client.sendJson({ type: 'error', message });
  }

  private broadcastRoomState(room: RoomRecord): void {
    for (const [playerId, client] of room.clients.entries()) {
      const filteredState = getPublicGameStateForPlayer(room.state, playerId);
      client.sendJson({
        type: 'state_update',
        state: filteredState,
      });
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
      if (state.phase === 'bidding') {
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
