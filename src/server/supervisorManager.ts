import crypto from 'node:crypto';
import type {
  IncidentSeverity,
  JudgeAuthIdentity,
  NetworkTelemetrySummary,
  SupervisorIncident,
  SupervisorOverviewPayload,
  SupervisorSeatView,
  TournamentView,
} from '../shared/types.ts';
import type { WsClient } from './ws.ts';

export const OFFICIAL_SUPERVISOR_COUNT = 20;

interface InternalSupervisorSeat {
  seatId: string;
  seatNumber: number;
  label: string;
  accessCode: string;
  assignedTableIndex: number;
  assignedRoomCode: string | null;
  assignedTableLabel: string | null;
  tournamentCode: string | null;
  connectedClients: Map<string, { client: WsClient; watchingRoomCode: string | null }>;
  lastSeenAt: number | null;
  actionsCount: number;
}

interface SupervisorWatcher {
  client: WsClient;
  role: 'head_judge' | 'supervisor';
  seatId: string | null;
}

export interface SupervisorTelemetrySource {
  getTelemetrySnapshot: (supervisorsOnline: number, supervisorsTotal: number, unresolvedIncidents: number) => NetworkTelemetrySummary;
}

function generateDeterministicSeatCode(
  masterKey: string,
  seatId: string,
  salt = 'v1'
): string {
  const hash = crypto
    .createHmac('sha256', `stocklab-supervisor-${masterKey}`)
    .update(`${seatId}:${salt}`)
    .digest('hex')
    .slice(0, 6)
    .toUpperCase();
  return `${seatId}-${hash}`;
}

export class SupervisorManager {
  private readonly masterKey: string;
  private readonly seats = new Map<string, InternalSupervisorSeat>();
  private readonly codeToSeatId = new Map<string, string>();
  private readonly incidents: SupervisorIncident[] = [];
  private readonly watchers = new Map<string, SupervisorWatcher>();
  private telemetrySource: SupervisorTelemetrySource | null = null;

  constructor(masterKey: string, seatCount = OFFICIAL_SUPERVISOR_COUNT) {
    this.masterKey = masterKey.trim().toUpperCase();
    const total = Math.max(1, Math.min(50, Math.floor(seatCount)));
    for (let i = 1; i <= total; i++) {
      const seatId = `P${String(i).padStart(2, '0')}`;
      const accessCode = generateDeterministicSeatCode(this.masterKey, seatId);
      const seat: InternalSupervisorSeat = {
        seatId,
        seatNumber: i,
        label: `Pengawas ${String(i).padStart(2, '0')}`,
        accessCode,
        assignedTableIndex: i,
        assignedRoomCode: null,
        assignedTableLabel: `Meja ${i}`,
        tournamentCode: null,
        connectedClients: new Map(),
        lastSeenAt: null,
        actionsCount: 0,
      };
      this.seats.set(seatId, seat);
      this.codeToSeatId.set(accessCode, seatId);
    }
  }

  public attachTelemetrySource(source: SupervisorTelemetrySource): void {
    this.telemetrySource = source;
  }

  public getTotalSeats(): number {
    return this.seats.size;
  }

  public getOnlineCount(): number {
    let online = 0;
    for (const seat of this.seats.values()) {
      if (seat.connectedClients.size > 0) online++;
    }
    return online;
  }

  public getUnresolvedIncidentCount(): number {
    let count = 0;
    for (const inc of this.incidents) {
      if (!inc.resolved) count++;
    }
    return count;
  }

  public verifyKey(rawKey: string): JudgeAuthIdentity {
    const normalized = rawKey.trim().toUpperCase();
    if (!normalized) {
      return {
        valid: false,
        role: null,
        seatId: null,
        label: null,
        assignedTableIndex: null,
        assignedRoomCode: null,
      };
    }

    if (normalized === this.masterKey) {
      return {
        valid: true,
        role: 'head_judge',
        seatId: null,
        label: 'Ketua Juri / Panitia Pusat',
        assignedTableIndex: null,
        assignedRoomCode: null,
      };
    }

    const seatId = this.codeToSeatId.get(normalized);
    if (seatId) {
      const seat = this.seats.get(seatId);
      if (seat) {
        return {
          valid: true,
          role: 'supervisor',
          seatId: seat.seatId,
          label: seat.label,
          assignedTableIndex: seat.assignedTableIndex,
          assignedRoomCode: seat.assignedRoomCode,
        };
      }
    }

    return {
      valid: false,
      role: null,
      seatId: null,
      label: null,
      assignedTableIndex: null,
      assignedRoomCode: null,
    };
  }

  public registerSeatConnection(
    seatId: string,
    client: WsClient,
    watchingRoomCode: string | null = null
  ): void {
    const seat = this.seats.get(seatId);
    if (!seat) return;
    seat.connectedClients.set(client.id, { client, watchingRoomCode });
    seat.lastSeenAt = Date.now();
    this.broadcastOverview();
  }

  public updateSeatWatchingRoom(
    seatId: string,
    clientId: string,
    roomCode: string | null
  ): void {
    const seat = this.seats.get(seatId);
    if (!seat) return;
    const entry = seat.connectedClients.get(clientId);
    if (entry) {
      entry.watchingRoomCode = roomCode;
      seat.lastSeenAt = Date.now();
      this.broadcastOverview();
    }
  }

  public unregisterClient(clientId: string): void {
    let changed = false;
    for (const seat of this.seats.values()) {
      if (seat.connectedClients.delete(clientId)) {
        seat.lastSeenAt = Date.now();
        changed = true;
      }
    }
    this.watchers.delete(clientId);
    if (changed) {
      this.broadcastOverview();
    }
  }

  public recordSupervisorAction(seatId: string | null): void {
    if (!seatId) return;
    const seat = this.seats.get(seatId);
    if (!seat) return;
    seat.actionsCount += 1;
    seat.lastSeenAt = Date.now();
    this.broadcastOverview();
  }

  public addWatcher(
    client: WsClient,
    role: 'head_judge' | 'supervisor',
    seatId: string | null
  ): void {
    this.watchers.set(client.id, { client, role, seatId });
    if (role === 'supervisor' && seatId) {
      this.registerSeatConnection(seatId, client, null);
    }
    this.sendOverviewToWatcher({ client, role, seatId });
  }

  public removeWatcher(clientId: string): void {
    this.watchers.delete(clientId);
  }

  public updateSeat(
    rawSeatId: string,
    patch: {
      label?: string;
      assignedTableIndex?: number;
      assignedRoomCode?: string | null;
      assignedTableLabel?: string | null;
      tournamentCode?: string | null;
      rotateCode?: boolean;
    }
  ): SupervisorSeatView {
    const seatId = rawSeatId.trim().toUpperCase();
    const seat = this.seats.get(seatId);
    if (!seat) {
      throw new Error(`Kursi pengawas "${seatId}" tidak ditemukan (gunakan P01–P20).`);
    }

    if (typeof patch.label === 'string') {
      const cleaned = patch.label.trim().slice(0, 36);
      if (cleaned.length > 0) {
        seat.label = cleaned;
      }
    }

    if (typeof patch.assignedTableIndex === 'number' && Number.isInteger(patch.assignedTableIndex)) {
      const clamped = Math.max(1, Math.min(50, patch.assignedTableIndex));
      seat.assignedTableIndex = clamped;
      if (patch.assignedTableLabel === undefined) {
        seat.assignedTableLabel = `Meja ${clamped}`;
      }
    }

    if (patch.assignedTableLabel !== undefined) {
      seat.assignedTableLabel = patch.assignedTableLabel
        ? String(patch.assignedTableLabel).trim().slice(0, 40)
        : null;
    }

    if (patch.assignedRoomCode !== undefined) {
      const rc = patch.assignedRoomCode
        ? String(patch.assignedRoomCode).trim().toUpperCase().slice(0, 8)
        : null;
      seat.assignedRoomCode = rc || null;
    }

    if (patch.tournamentCode !== undefined) {
      seat.tournamentCode = patch.tournamentCode
        ? String(patch.tournamentCode).trim().toUpperCase()
        : null;
    }

    if (patch.rotateCode) {
      this.codeToSeatId.delete(seat.accessCode);
      const salt = crypto.randomBytes(4).toString('hex');
      const nextCode = generateDeterministicSeatCode(this.masterKey, seat.seatId, salt);
      seat.accessCode = nextCode;
      this.codeToSeatId.set(nextCode, seat.seatId);
    }

    this.broadcastOverview();
    return this.serializeSeat(seat, true);
  }

  public autoAssignFromTournament(
    tournament: TournamentView,
    roundIndex?: number
  ): { assignedCount: number; roundName: string; seats: SupervisorSeatView[] } {
    const targetIdx =
      typeof roundIndex === 'number' && roundIndex >= 0 && roundIndex < tournament.rounds.length
        ? roundIndex
        : tournament.currentRoundIndex;
    const round = tournament.rounds[targetIdx];
    if (!round) {
      throw new Error('Babak turnamen tidak ditemukan untuk penugasan pengawas.');
    }

    // Reset room assignment lama agar bersih untuk babak ini
    for (const seat of this.seats.values()) {
      seat.assignedRoomCode = null;
      seat.tournamentCode = tournament.code;
      seat.assignedTableLabel = `Cadangan / Siaga`;
    }

    let assignedCount = 0;
    const sortedSeats = Array.from(this.seats.values()).sort(
      (a, b) => a.seatNumber - b.seatNumber
    );

    round.tables.forEach((table, idx) => {
      const seat = sortedSeats[idx];
      if (!seat) return;
      const tableNum = typeof table.tableNumber === 'number' ? table.tableNumber : idx + 1;
      seat.assignedTableIndex = tableNum;
      seat.assignedTableLabel = `${round.name} · ${table.label || `Meja ${tableNum}`}`;
      seat.assignedRoomCode = table.roomCode ?? null;
      seat.tournamentCode = tournament.code;
      assignedCount++;
    });

    this.broadcastOverview();
    return {
      assignedCount,
      roundName: round.name,
      seats: sortedSeats.map((s) => this.serializeSeat(s, true)),
    };
  }

  public createIncident(input: {
    seatId: string | null;
    reporterLabel: string;
    roomCode?: string | null;
    tableIndex?: number | null;
    severity?: IncidentSeverity;
    message: string;
  }): SupervisorIncident {
    const msg = String(input.message ?? '').trim().slice(0, 260);
    if (!msg) {
      throw new Error('Isi laporan insiden tidak boleh kosong.');
    }
    const sev: IncidentSeverity =
      input.severity === 'urgent' || input.severity === 'warning' || input.severity === 'info'
        ? input.severity
        : 'warning';

    const incident: SupervisorIncident = {
      id: `INC-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
      seatId: input.seatId ?? 'HEAD',
      reporterLabel: input.reporterLabel.trim().slice(0, 40) || 'Pengawas',
      roomCode: input.roomCode ? String(input.roomCode).trim().toUpperCase() : null,
      tableIndex: typeof input.tableIndex === 'number' ? input.tableIndex : null,
      severity: sev,
      message: msg,
      createdAt: Date.now(),
      resolved: false,
      resolvedAt: null,
      resolvedBy: null,
    };

    this.incidents.unshift(incident);
    if (this.incidents.length > 100) {
      this.incidents.length = 100;
    }
    this.broadcastOverview();
    return incident;
  }

  public resolveIncident(incidentId: string, resolvedBy: string): SupervisorIncident {
    const found = this.incidents.find((i) => i.id === incidentId);
    if (!found) {
      throw new Error(`Laporan insiden "${incidentId}" tidak ditemukan.`);
    }
    found.resolved = true;
    found.resolvedAt = Date.now();
    found.resolvedBy = resolvedBy.trim().slice(0, 40) || 'Panitia';
    this.broadcastOverview();
    return found;
  }

  public getTelemetry(): NetworkTelemetrySummary {
    const online = this.getOnlineCount();
    const total = this.getTotalSeats();
    const unresolved = this.getUnresolvedIncidentCount();
    if (this.telemetrySource) {
      return this.telemetrySource.getTelemetrySnapshot(online, total, unresolved);
    }
    return {
      totalWsClients: 0,
      activeRooms: 0,
      playingRooms: 0,
      connectedPlayers: 0,
      totalRosterPlayers: 0,
      publicSpectators: 0,
      judgeSessions: 0,
      supervisorsOnline: online,
      supervisorsTotal: total,
      broadcastFeeds: 0,
      unresolvedIncidents: unresolved,
      uptimeSec: Math.floor(process.uptime()),
      memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    };
  }

  public getOverview(
    role: 'head_judge' | 'supervisor',
    viewerSeatId: string | null = null
  ): SupervisorOverviewPayload {
    const seats = Array.from(this.seats.values())
      .sort((a, b) => a.seatNumber - b.seatNumber)
      .map((seat) => {
        const exposeCode =
          role === 'head_judge' || (viewerSeatId !== null && seat.seatId === viewerSeatId);
        return this.serializeSeat(seat, exposeCode);
      });

    return {
      role,
      viewerSeatId,
      totalSeats: this.seats.size,
      onlineCount: this.getOnlineCount(),
      seats,
      incidents: this.incidents.slice(0, 40),
      telemetry: this.getTelemetry(),
      updatedAt: Date.now(),
    };
  }

  public exportCsv(baseOrigin: string): string {
    const cleanOrigin = baseOrigin.replace(/\/+$/, '');
    const header = [
      'Kursi',
      'Nama_Pengawas',
      'Meja_Tugas',
      'Room_Code',
      'Kode_Akses',
      'Link_Konsol_Pengawas',
      'Link_Audit_Langsung',
    ];
    const sortedSeats = Array.from(this.seats.values()).sort(
      (a, b) => a.seatNumber - b.seatNumber
    );
    const rows = sortedSeats.map((seat) => {
      const consoleUrl = `${cleanOrigin}/pengawas?seat=${encodeURIComponent(seat.seatId)}&code=${encodeURIComponent(seat.accessCode)}`;
      const auditUrl = seat.assignedRoomCode
        ? `${cleanOrigin}/pengawas/meja?key=${encodeURIComponent(seat.accessCode)}&room=${encodeURIComponent(seat.assignedRoomCode)}`
        : `${cleanOrigin}/pengawas/meja?key=${encodeURIComponent(seat.accessCode)}`;
      const safeLabel = `"${seat.label.replace(/"/g, '""')}"`;
      const safeTable = `"${(seat.assignedTableLabel ?? `Meja ${seat.assignedTableIndex}`).replace(/"/g, '""')}"`;
      return [
        seat.seatId,
        safeLabel,
        safeTable,
        seat.assignedRoomCode ?? '-',
        seat.accessCode,
        consoleUrl,
        auditUrl,
      ].join(',');
    });
    return [header.join(','), ...rows].join('\n');
  }

  public broadcastOverview(): void {
    if (this.watchers.size === 0) return;
    for (const watcher of this.watchers.values()) {
      this.sendOverviewToWatcher(watcher);
    }
  }

  private sendOverviewToWatcher(watcher: SupervisorWatcher): void {
    watcher.client.sendJson({
      type: 'supervisors_update',
      overview: this.getOverview(watcher.role, watcher.seatId),
    });
  }

  private serializeSeat(
    seat: InternalSupervisorSeat,
    exposeAccessCode: boolean
  ): SupervisorSeatView {
    let watchingRoomCode: string | null = null;
    for (const entry of seat.connectedClients.values()) {
      if (entry.watchingRoomCode) {
        watchingRoomCode = entry.watchingRoomCode;
        break;
      }
    }

    return {
      seatId: seat.seatId,
      seatNumber: seat.seatNumber,
      label: seat.label,
      accessCode: exposeAccessCode ? seat.accessCode : null,
      assignedTableIndex: seat.assignedTableIndex,
      assignedRoomCode: seat.assignedRoomCode,
      assignedTableLabel: seat.assignedTableLabel,
      tournamentCode: seat.tournamentCode,
      online: seat.connectedClients.size > 0,
      connectedSockets: seat.connectedClients.size,
      watchingRoomCode,
      lastSeenAt: seat.lastSeenAt,
      actionsCount: seat.actionsCount,
    };
  }
}
