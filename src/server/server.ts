import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTION_METADATA,
  BOT_DIFFICULTY_META,
  ECONOMY_RECIPES,
  SECTOR_CONFIGS,
  TIMER_PRESET_META,
} from '../shared/constants.ts';
import { formatMatchLogsCsv, formatMatchLogsTxt } from './logExport.ts';
import { RoomManager, type RoomManagerOptions } from './roomManager.ts';
import {
  TournamentManager,
  type CreateTournamentInput,
} from './tournamentManager.ts';
import { SimpleWebSocketServer } from './ws.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../../public');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ico': 'image/x-icon',
};

const PUBLIC_PORT_BLOCKED_PREFIXES = [
  '/pengawas',
  '/supervisors',
  '/broadcast',
  '/live',
  '/juri',
  '/judge',
  '/turnamen',
  '/tournament',
  '/api/supervisors',
  '/api/judge',
  '/api/tournaments',
  '/api/telemetry',
];

const PUBLIC_PORT_BLOCKED_FILES = new Set<string>([
  'supervisors.html',
  'broadcast.html',
  'tournament.html',
  'js/supervisors.js',
  'js/broadcast.js',
  'js/tournament.js',
  'js/tournamentDashboard.js',
]);

const ADMIN_PORT_BLOCKED_FILES = new Set<string>([
  'index.html',
  'js/app.js',
]);

export interface StocklabServerOptions extends RoomManagerOptions {
  /** Port khusus Server (20 Pengawas, Juri, Turnamen & Broadcast). Default: env ADMIN_PORT, atau 0 saat port=0, atau port+1000 (4000). */
  adminPort?: number;
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown
): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function sendForbiddenPage(
  res: http.ServerResponse,
  title: string,
  message: string,
  primaryHref: string,
  primaryLabel: string
): void {
  res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title} — Stocklab</title>
  <link rel="stylesheet" href="/styles.css" />
</head>
<body style="display:flex; align-items:center; justify-content:center; min-height:100vh; padding:24px;">
  <main class="surface-card" style="max-width:520px; width:100%; padding:28px; text-align:center;">
    <p class="eyebrow" style="margin-bottom:8px;">403 · AKSES PORT TERPISAH</p>
    <h1 style="font-size:1.35rem; margin-bottom:10px;">${title}</h1>
    <p class="muted-text" style="margin-bottom:20px; line-height:1.55;">${message}</p>
    <div style="display:flex; gap:10px; justify-content:center; flex-wrap:wrap;">
      <a href="${primaryHref}" class="btn btn-primary">${primaryLabel}</a>
    </div>
  </main>
</body>
</html>`);
}

function matchesBlockedPrefix(pathname: string, prefixes: string[]): boolean {
  const lower = pathname.toLowerCase();
  return prefixes.some(
    (prefix) => lower === prefix || lower.startsWith(`${prefix}/`)
  );
}

async function readJsonBody(
  req: http.IncomingMessage
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 512 * 1024) {
      throw new Error('Ukuran payload terlalu besar.');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text) as Record<string, unknown>;
}

export function getLanIpAddresses(): string[] {
  const interfaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal) {
        ips.push(info.address);
      }
    }
  }
  return ips;
}

async function serveStaticFile(
  res: http.ServerResponse,
  relPath: string
): Promise<void> {
  const resolved = path.resolve(PUBLIC_DIR, relPath);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  try {
    const data = await fs.readFile(resolved);
    const ext = path.extname(resolved).toLowerCase();
    const isMediaAsset =
      ext === '.webp' || ext === '.svg' || ext === '.png' || ext === '.jpg' || ext === '.jpeg';
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control':
        ext === '.html'
          ? 'no-cache'
          : isMediaAsset
          ? 'public, max-age=86400'
          : 'public, max-age=60',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }
}

export function createStocklabServer(
  port = Number(process.env.PORT ?? 3000),
  judgeKey = process.env.JUDGE_KEY,
  options?: StocklabServerOptions
) {
  const configuredPublicPort = port;
  const configuredAdminPort =
    options?.adminPort !== undefined
      ? options.adminPort
      : process.env.ADMIN_PORT !== undefined
      ? Number(process.env.ADMIN_PORT)
      : configuredPublicPort === 0
      ? 0
      : configuredPublicPort + 1000;

  if (
    configuredPublicPort !== 0 &&
    configuredAdminPort !== 0 &&
    configuredPublicPort === configuredAdminPort
  ) {
    throw new Error(
      `PORT (${configuredPublicPort}) dan ADMIN_PORT (${configuredAdminPort}) wajib menggunakan port yang berbeda agar akses Pemain & Penonton terpisah dari Server Pengawas & Broadcast.`
    );
  }

  const roomManager = new RoomManager(judgeKey, options);
  const tournamentManager = new TournamentManager(roomManager);

  const getActivePort = (srv: http.Server, fallback: number): number => {
    const addr = srv.address();
    return addr && typeof addr === 'object' ? addr.port : fallback;
  };

  const extractAuthKey = (
    req: http.IncomingMessage,
    body: Record<string, unknown> = {},
    parsedUrl?: URL
  ): string => {
    const headerKey = req.headers['x-judge-key'];
    const rawKey =
      typeof headerKey === 'string'
        ? headerKey
        : typeof body.judgeKey === 'string'
        ? body.judgeKey
        : parsedUrl?.searchParams.get('key') ?? '';
    return rawKey.trim();
  };

  const requireJudgeAuth = (
    req: http.IncomingMessage,
    body: Record<string, unknown> = {},
    parsedUrl?: URL
  ): boolean => {
    const rawKey = extractAuthKey(req, body, parsedUrl);
    return rawKey.length > 0 && roomManager.verifyJudgeKey(rawKey);
  };

  const requireMasterJudgeAuth = (
    req: http.IncomingMessage,
    body: Record<string, unknown> = {},
    parsedUrl?: URL
  ): boolean => {
    const rawKey = extractAuthKey(req, body, parsedUrl);
    return rawKey.length > 0 && roomManager.verifyMasterJudgeKey(rawKey);
  };

  const handleRoomLogsRequest = (
    res: http.ServerResponse,
    parsedUrl: URL,
    roomCode: string,
    allowInProgress: boolean
  ): void => {
    const result = roomManager.getMatchLogArchive(roomCode, { allowInProgress });
    if (result.status === 'not_found') {
      sendJson(res, 404, { error: result.message });
      return;
    }
    if (result.status === 'in_progress') {
      sendJson(res, 403, { error: result.message });
      return;
    }

    const { archive } = result;
    const format = (parsedUrl.searchParams.get('format') ?? 'json').trim().toLowerCase();
    const forceDownload =
      parsedUrl.searchParams.get('download') === '1' ||
      parsedUrl.searchParams.get('download') === 'true';
    const safeCode = archive.roomCode.replace(/[^A-Za-z0-9_-]/g, '');

    if (format === 'txt') {
      const headers: Record<string, string> = {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      };
      if (forceDownload) {
        headers['Content-Disposition'] = `attachment; filename="stocklab-catatan-bursa-${safeCode}.txt"`;
      }
      res.writeHead(200, headers);
      res.end(formatMatchLogsTxt(archive));
      return;
    }

    if (format === 'csv') {
      const headers: Record<string, string> = {
        'Content-Type': 'text/csv; charset=utf-8',
        'Cache-Control': 'no-store',
      };
      if (forceDownload) {
        headers['Content-Disposition'] = `attachment; filename="stocklab-catatan-bursa-${safeCode}.csv"`;
      }
      res.writeHead(200, headers);
      res.end(formatMatchLogsCsv(archive));
      return;
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    };
    if (forceDownload) {
      headers['Content-Disposition'] = `attachment; filename="stocklab-catatan-bursa-${safeCode}.json"`;
    }
    res.writeHead(200, headers);
    res.end(JSON.stringify(archive, null, 2));
  };

  // ============================================================================
  // 1. PORT PUBLIK — KHUSUS PEMAIN & PENONTON PUBLIK (DEFAULT PORT 3000)
  //    Memblokir total seluruh rute & API Pengawas, Juri, Turnamen & Broadcast.
  // ============================================================================
  const publicServer = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = parsedUrl.pathname;

    if (pathname === '/health') {
      const activePublicPort = getActivePort(publicServer, configuredPublicPort);
      sendJson(res, 200, {
        ok: true,
        game: 'stocklab',
        role: 'public',
        port: activePublicPort,
      });
      return;
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Blokir total semua rute/API Pengawas, Juri, Turnamen & Broadcast di port Pemain!
    const normalizedFile = pathname.replace(/^\/+/, '');
    if (
      matchesBlockedPrefix(pathname, PUBLIC_PORT_BLOCKED_PREFIXES) ||
      PUBLIC_PORT_BLOCKED_FILES.has(normalizedFile)
    ) {
      if (pathname.startsWith('/api/') || normalizedFile.endsWith('.js')) {
        sendJson(res, 403, {
          error:
            'Akses Pengawas, Juri, Turnamen, dan Broadcast tidak tersedia di port Pemain & Penonton. Gunakan port Server khusus panitia.',
        });
      } else {
        sendForbiddenPage(
          res,
          'Halaman Ini Khusus Port Server Panitia',
          'Port ini khusus untuk <strong>Pemain</strong> dan <strong>Penonton Publik</strong>. Panel 20 Pengawas, Juri, Turnamen, dan Studio Broadcast dipisahkan ke port Server tersendiri.',
          '/',
          'Kembali ke Halaman Pemain'
        );
      }
      return;
    }

    if (pathname === '/api/metadata') {
      sendJson(res, 200, {
        sectors: SECTOR_CONFIGS,
        actions: ACTION_METADATA,
        economyRecipes: ECONOMY_RECIPES,
        timerPresets: TIMER_PRESET_META,
        botDifficulties: BOT_DIFFICULTY_META,
      });
      return;
    }

    // Sengaja HANYA mengirim info port publik (tidak membocorkan nomor ADMIN_PORT ke peserta!)
    if (pathname === '/api/network-info') {
      const activePublicPort = getActivePort(publicServer, configuredPublicPort);
      const lanIps = getLanIpAddresses();
      sendJson(res, 200, {
        role: 'public',
        port: activePublicPort,
        localUrl: `http://localhost:${activePublicPort}`,
        lanUrls: lanIps.map((ip) => `http://${ip}:${activePublicPort}`),
      });
      return;
    }

    if (pathname === '/api/rooms') {
      sendJson(res, 200, { rooms: roomManager.listRooms() });
      return;
    }

    const roomLogsMatch = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)\/logs$/);
    if (roomLogsMatch) {
      handleRoomLogsRequest(res, parsedUrl, roomLogsMatch[1], false);
      return;
    }

    const roomMatch = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)$/);
    if (roomMatch) {
      sendJson(res, 200, roomManager.getRoomSummary(roomMatch[1]));
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Endpoint tidak ditemukan.' });
      return;
    }

    let relPath: string;
    if (pathname === '/') {
      relPath = 'index.html';
    } else if (pathname === '/spectator') {
      relPath = 'spectator.html';
    } else {
      relPath = normalizedFile;
    }

    await serveStaticFile(res, relPath);
  });

  // ============================================================================
  // 2. PORT SERVER — KHUSUS 20 PENGAWAS, JURI, TURNAMEN & BROADCAST (DEFAULT 4000)
  //    Terpisah penuh dari port Pemain & Penonton agar mudah diblokir di firewall LAN.
  // ============================================================================
  const adminServer = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const method = (req.method ?? 'GET').toUpperCase();

    if (pathname === '/health') {
      const activeAdminPort = getActivePort(adminServer, configuredAdminPort);
      const activePublicPort = getActivePort(publicServer, configuredPublicPort);
      sendJson(res, 200, {
        ok: true,
        game: 'stocklab',
        role: 'admin',
        port: activeAdminPort,
        publicPort: activePublicPort,
      });
      return;
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    const normalizedFile = pathname.replace(/^\/+/, '');
    if (ADMIN_PORT_BLOCKED_FILES.has(normalizedFile)) {
      if (normalizedFile.endsWith('.js')) {
        sendJson(res, 403, {
          error: 'Port ini khusus Server (Pengawas, Juri, Turnamen & Broadcast). Pemain harus masuk lewat port Pemain.',
        });
      } else {
        sendForbiddenPage(
          res,
          'Halaman Pemain Tidak Tersedia di Port Server',
          'Port ini khusus untuk <strong>20 Pengawas Resmi, Panitia Turnamen, Juri, dan Studio Broadcast Zoom/YouTube</strong>. Peserta lomba wajib masuk melalui port Pemain.',
          '/pengawas',
          'Buka Pusat Komando 20 Pengawas'
        );
      }
      return;
    }

    if (pathname === '/api/metadata') {
      sendJson(res, 200, {
        sectors: SECTOR_CONFIGS,
        actions: ACTION_METADATA,
        economyRecipes: ECONOMY_RECIPES,
        timerPresets: TIMER_PRESET_META,
        botDifficulties: BOT_DIFFICULTY_META,
      });
      return;
    }

    if (pathname === '/api/network-info') {
      const activeAdminPort = getActivePort(adminServer, configuredAdminPort);
      const activePublicPort = getActivePort(publicServer, configuredPublicPort);
      const lanIps = getLanIpAddresses();
      const adminLanUrls = lanIps.map((ip) => `http://${ip}:${activeAdminPort}`);
      const publicLanUrls = lanIps.map((ip) => `http://${ip}:${activePublicPort}`);
      sendJson(res, 200, {
        role: 'admin',
        port: activeAdminPort,
        localUrl: `http://localhost:${activeAdminPort}`,
        lanUrls: adminLanUrls,
        adminPort: activeAdminPort,
        adminLocalUrl: `http://localhost:${activeAdminPort}`,
        adminLanUrls,
        publicPort: activePublicPort,
        publicLocalUrl: `http://localhost:${activePublicPort}`,
        publicLanUrls,
        supervisorSeatsTotal: roomManager.supervisorManager.getTotalSeats(),
      });
      return;
    }

    if (pathname === '/api/telemetry' && method === 'GET') {
      sendJson(res, 200, {
        telemetry: roomManager.supervisorManager.getTelemetry(),
      });
      return;
    }

    if (pathname === '/api/judge/verify') {
      const key = parsedUrl.searchParams.get('key') ?? '';
      const identity = roomManager.verifyJudgeIdentity(key);
      sendJson(res, 200, {
        valid: identity.valid,
        role: identity.role,
        seat: identity.seatId
          ? {
              seatId: identity.seatId,
              label: identity.label,
              assignedTableIndex: identity.assignedTableIndex,
              assignedRoomCode: identity.assignedRoomCode,
            }
          : null,
      });
      return;
    }

    // ================= API 20 PENGAWAS RESMI & KONTROL LOMBA =================
    if (pathname === '/api/supervisors' && method === 'GET') {
      const rawKey = extractAuthKey(req, {}, parsedUrl);
      const identity = roomManager.verifyJudgeIdentity(rawKey);
      if (!identity.valid || !identity.role) {
        sendJson(res, 401, {
          error: 'Kode Akses Ketua Juri atau Pengawas Resmi diperlukan.',
        });
        return;
      }
      sendJson(res, 200, {
        overview: roomManager.supervisorManager.getOverview(
          identity.role,
          identity.seatId
        ),
      });
      return;
    }

    if (pathname === '/api/supervisors/export.csv' && method === 'GET') {
      if (!requireMasterJudgeAuth(req, {}, parsedUrl)) {
        sendJson(res, 401, {
          error: 'Hanya Ketua Juri (Master Key) yang dapat mengekspor seluruh 20 kode pengawas.',
        });
        return;
      }
      const activeAdminPort = getActivePort(adminServer, configuredAdminPort);
      const lanIps = getLanIpAddresses();
      const originParam = parsedUrl.searchParams.get('origin')?.trim();
      const baseOrigin =
        originParam ||
        (lanIps.length > 0
          ? `http://${lanIps[0]}:${activeAdminPort}`
          : `http://localhost:${activeAdminPort}`);
      const csv = roomManager.supervisorManager.exportCsv(baseOrigin);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="stocklab-20-pengawas-resmi.csv"',
      });
      res.end(csv);
      return;
    }

    if (pathname === '/api/supervisors/auto-assign' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (!requireMasterJudgeAuth(req, body, parsedUrl)) {
          sendJson(res, 401, {
            error: 'Hanya Ketua Juri (Master Key) yang dapat membagi otomatis 20 pengawas.',
          });
          return;
        }
        const tCode = String(body.tournamentCode ?? '').trim().toUpperCase();
        const tournament = tCode
          ? tournamentManager.getTournament(tCode, { includeJudgeData: true })
          : (() => {
              const all = tournamentManager.listTournaments();
              return all.length > 0
                ? tournamentManager.getTournament(all[0].code, { includeJudgeData: true })
                : null;
            })();
        if (!tournament) {
          sendJson(res, 404, {
            error: 'Belum ada turnamen aktif untuk dibagi ke 20 pengawas.',
          });
          return;
        }
        const roundIdx =
          typeof body.roundIndex === 'number' ? body.roundIndex : undefined;
        const result = roomManager.supervisorManager.autoAssignFromTournament(
          tournament,
          roundIdx
        );
        sendJson(res, 200, {
          ...result,
          tournamentCode: tournament.code,
          overview: roomManager.supervisorManager.getOverview('head_judge', null),
        });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : 'Gagal membagi tugas pengawas.',
        });
      }
      return;
    }

    if (pathname === '/api/supervisors/incidents' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const rawKey = extractAuthKey(req, body, parsedUrl);
        const identity = roomManager.verifyJudgeIdentity(rawKey);
        if (!identity.valid || !identity.role) {
          sendJson(res, 401, {
            error: 'Kode Akses Pengawas / Ketua Juri tidak valid.',
          });
          return;
        }
        const incident = roomManager.supervisorManager.createIncident({
          seatId: identity.seatId,
          reporterLabel: identity.label ?? 'Panitia',
          roomCode:
            typeof body.roomCode === 'string'
              ? body.roomCode
              : identity.assignedRoomCode,
          tableIndex:
            typeof body.tableIndex === 'number'
              ? body.tableIndex
              : identity.assignedTableIndex,
          severity:
            body.severity === 'urgent' ||
            body.severity === 'warning' ||
            body.severity === 'info'
              ? body.severity
              : 'warning',
          message: String(body.message ?? ''),
        });
        sendJson(res, 201, { incident });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : 'Gagal membuat laporan insiden.',
        });
      }
      return;
    }

    const incResolveMatch = pathname.match(
      /^\/api\/supervisors\/incidents\/([A-Za-z0-9_-]+)\/resolve$/
    );
    if (incResolveMatch && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const rawKey = extractAuthKey(req, body, parsedUrl);
        const identity = roomManager.verifyJudgeIdentity(rawKey);
        if (!identity.valid || !identity.role) {
          sendJson(res, 401, { error: 'Kode Akses Pengawas / Ketua Juri tidak valid.' });
          return;
        }
        const incident = roomManager.supervisorManager.resolveIncident(
          incResolveMatch[1],
          identity.label ?? 'Ketua Juri'
        );
        sendJson(res, 200, { incident });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : 'Gagal menandai insiden selesai.',
        });
      }
      return;
    }

    const supSeatMatch = pathname.match(/^\/api\/supervisors\/([A-Za-z0-9]+)$/);
    if (supSeatMatch && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (!requireMasterJudgeAuth(req, body, parsedUrl)) {
          sendJson(res, 401, {
            error: 'Hanya Ketua Juri (Master Key) yang dapat mengubah kursi pengawas.',
          });
          return;
        }
        const seat = roomManager.supervisorManager.updateSeat(supSeatMatch[1], {
          label: typeof body.label === 'string' ? body.label : undefined,
          assignedTableIndex:
            typeof body.assignedTableIndex === 'number'
              ? body.assignedTableIndex
              : undefined,
          assignedTableLabel:
            body.assignedTableLabel !== undefined
              ? (body.assignedTableLabel as string | null)
              : undefined,
          assignedRoomCode:
            body.assignedRoomCode !== undefined
              ? (body.assignedRoomCode as string | null)
              : undefined,
          rotateCode: Boolean(body.rotateCode),
        });
        sendJson(res, 200, { seat });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : 'Gagal memperbarui kursi pengawas.',
        });
      }
      return;
    }

    if (pathname === '/api/rooms') {
      sendJson(res, 200, { rooms: roomManager.listRooms() });
      return;
    }

    const adminRoomLogsMatch = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)\/logs$/);
    if (adminRoomLogsMatch && method === 'GET') {
      const allowInProgress = requireJudgeAuth(req, {}, parsedUrl);
      handleRoomLogsRequest(res, parsedUrl, adminRoomLogsMatch[1], allowInProgress);
      return;
    }

    const roomMatch = pathname.match(/^\/api\/rooms\/([A-Za-z0-9]+)$/);
    if (roomMatch) {
      sendJson(res, 200, roomManager.getRoomSummary(roomMatch[1]));
      return;
    }

    // ================= API MODE TURNAMEN (BRACKET MAKER) =================
    if (pathname === '/api/tournaments' && method === 'GET') {
      sendJson(res, 200, { tournaments: tournamentManager.listTournaments() });
      return;
    }

    if (pathname === '/api/tournaments' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (!requireJudgeAuth(req, body, parsedUrl)) {
          sendJson(res, 401, {
            error: 'Kode Akses Juri / Panitia diperlukan untuk membuat turnamen.',
          });
          return;
        }
        const created = tournamentManager.createTournament(
          body as unknown as CreateTournamentInput
        );
        sendJson(res, 201, { tournament: created });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : 'Gagal membuat turnamen.',
        });
      }
      return;
    }

    const tDetailMatch = pathname.match(/^\/api\/tournaments\/([A-Za-z0-9]+)$/);
    if (tDetailMatch && method === 'GET') {
      const includeJudgeData = requireJudgeAuth(req, {}, parsedUrl);
      const tournament = tournamentManager.getTournament(tDetailMatch[1], {
        includeJudgeData,
      });
      if (!tournament) {
        sendJson(res, 404, { error: 'Turnamen tidak ditemukan.' });
        return;
      }
      sendJson(res, 200, { tournament });
      return;
    }

    if (tDetailMatch && method === 'DELETE') {
      try {
        const body = await readJsonBody(req);
        if (!requireJudgeAuth(req, body, parsedUrl)) {
          sendJson(res, 401, { error: 'Kode Akses Juri / Panitia tidak valid.' });
          return;
        }
        const deleted = tournamentManager.deleteTournament(tDetailMatch[1]);
        sendJson(res, 200, { deleted });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : 'Gagal menghapus turnamen.',
        });
      }
      return;
    }

    const tRoundActionMatch = pathname.match(
      /^\/api\/tournaments\/([A-Za-z0-9]+)\/rounds\/(\d+)\/(spawn-rooms|start-all|advance)$/
    );
    if (tRoundActionMatch && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (!requireJudgeAuth(req, body, parsedUrl)) {
          sendJson(res, 401, { error: 'Kode Akses Juri / Panitia diperlukan.' });
          return;
        }
        const [, tCode, rawRoundIdx, action] = tRoundActionMatch;
        const roundIdx = Number(rawRoundIdx);
        if (action === 'spawn-rooms') {
          const tournament = tournamentManager.spawnRoomsForRound(tCode, roundIdx);
          roomManager.supervisorManager.autoAssignFromTournament(tournament, roundIdx);
          sendJson(res, 200, { tournament });
        } else if (action === 'start-all') {
          const result = tournamentManager.startAllReadyTablesInRound(tCode, roundIdx);
          sendJson(res, 200, result);
        } else {
          const tournament = tournamentManager.advanceRound(tCode, roundIdx);
          sendJson(res, 200, { tournament });
        }
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : 'Aksi babak gagal.',
        });
      }
      return;
    }

    const tTableActionMatch = pathname.match(
      /^\/api\/tournaments\/([A-Za-z0-9]+)\/tables\/([A-Za-z0-9_]+)\/(fill-bots|start|result)$/
    );
    if (tTableActionMatch && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        if (!requireJudgeAuth(req, body, parsedUrl)) {
          sendJson(res, 401, { error: 'Kode Akses Juri / Panitia diperlukan.' });
          return;
        }
        const [, tCode, tableId, action] = tTableActionMatch;
        if (action === 'fill-bots') {
          const tournament = tournamentManager.fillTableWithBots(tCode, tableId);
          sendJson(res, 200, { tournament });
        } else if (action === 'start') {
          const tournament = tournamentManager.startTableRoom(tCode, tableId);
          sendJson(res, 200, { tournament });
        } else {
          const entries = (body.entries ?? []) as Array<{
            playerName: string;
            score: number;
          }>;
          const tournament = tournamentManager.recordManualTableResult(
            tCode,
            tableId,
            entries
          );
          sendJson(res, 200, { tournament });
        }
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : 'Aksi meja gagal.',
        });
      }
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Endpoint tidak ditemukan.' });
      return;
    }

    // Root port Server langsung mengarahkan ke Pusat Komando 20 Pengawas Resmi
    if (pathname === '/') {
      res.writeHead(302, { Location: `/pengawas${parsedUrl.search}` });
      res.end();
      return;
    }

    let relPath: string;
    if (pathname === '/pengawas' || pathname === '/supervisors') {
      relPath = 'supervisors.html';
    } else if (pathname === '/broadcast' || pathname === '/live') {
      relPath = 'broadcast.html';
    } else if (pathname === '/turnamen' || pathname === '/tournament') {
      relPath = 'tournament.html';
    } else if (
      pathname === '/pengawas/meja' ||
      pathname === '/juri' ||
      pathname === '/judge' ||
      pathname === '/spectator'
    ) {
      relPath = 'spectator.html';
    } else {
      relPath = normalizedFile;
    }

    await serveStaticFile(res, relPath);
  });

  const publicWss = new SimpleWebSocketServer(publicServer, '/ws');
  publicWss.onConnection((client) => {
    roomManager.attachClient(client, 'public');
  });

  const adminWss = new SimpleWebSocketServer(adminServer, '/ws');
  adminWss.onConnection((client) => {
    roomManager.attachClient(client, 'admin');
  });

  const closeServerSafe = (srv: http.Server): Promise<void> =>
    new Promise((resolve) => {
      if (!srv.listening) {
        resolve();
        return;
      }
      srv.close(() => resolve());
    });

  const close = async () => {
    roomManager.dispose();
    publicWss.closeAll();
    adminWss.closeAll();
    await Promise.all([closeServerSafe(publicServer), closeServerSafe(adminServer)]);
  };

  return {
    server: publicServer,
    publicServer,
    adminServer,
    wss: publicWss,
    publicWss,
    adminWss,
    publicPort: configuredPublicPort,
    adminPort: configuredAdminPort,
    roomManager,
    tournamentManager,
    supervisorManager: roomManager.supervisorManager,
    judgeKey: roomManager.judgeKey,
    close,
  };
}

// Jalankan server hanya jika file ini dieksekusi langsung
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const publicPort = Number(process.env.PORT ?? 3000);
  const adminPort =
    process.env.ADMIN_PORT !== undefined
      ? Number(process.env.ADMIN_PORT)
      : publicPort + 1000;
  const host = process.env.HOST ?? '0.0.0.0';
  const adminHost = process.env.ADMIN_HOST ?? host;
  const { publicServer, adminServer, judgeKey } = createStocklabServer(
    publicPort,
    process.env.JUDGE_KEY,
    { adminPort }
  );

  Promise.all([
    new Promise<void>((resolve) => publicServer.listen(publicPort, host, resolve)),
    new Promise<void>((resolve) => adminServer.listen(adminPort, adminHost, resolve)),
  ]).then(() => {
    const lanIps = getLanIpAddresses();
    const primaryIp = lanIps[0] ?? 'localhost';
    const publicBase = `http://${primaryIp}:${publicPort}`;
    const adminBase = `http://${primaryIp}:${adminPort}`;

    console.log('');
    console.log('==================================================================');
    console.log('  STOCKLAB — ARSITEKTUR 2 PORT TERPISAH (50-100 PEMAIN)');
    console.log('==================================================================');
    console.log(`  [1] PORT PEMAIN & PENONTON PUBLIK (PORT ${publicPort})`);
    console.log(`      Pemain (Laptop)     : http://localhost:${publicPort}`);
    if (lanIps.length > 0) {
      for (const ip of lanIps) {
        console.log(`      Pemain (Wi-Fi/LAN)  : http://${ip}:${publicPort}`);
      }
    } else {
      console.log('      Pemain (Wi-Fi/LAN)  : (tidak terdeteksi IPv4 non-loopback)');
    }
    console.log(`      Penonton Publik     : ${publicBase}/spectator`);
    console.log('      (Rute Pengawas, Turnamen & Broadcast DIBLOKIR 403)');
    console.log('------------------------------------------------------------------');
    console.log(`  [2] PORT SERVER — 20 PENGAWAS, TURNAMEN & BROADCAST (ADMIN_PORT ${adminPort})`);
    console.log(`      20 PENGAWAS RESMI   : ${adminBase}/pengawas?key=${judgeKey}`);
    console.log(`      BROADCAST ZOOM/YT   : ${adminBase}/broadcast`);
    console.log(`      MODE TURNAMEN       : ${adminBase}/turnamen?key=${judgeKey}`);
    console.log(`      Master Key Panitia  : ${judgeKey}  (rahasia · khusus port ${adminPort})`);
    console.log('------------------------------------------------------------------');
    console.log('  Tips Firewall LAN:');
    console.log(`  - SSID LOMBA-PESERTA  -> Izinkan TCP ${publicPort} saja, BLOKIR TCP ${adminPort}!`);
    console.log(`  - SSID LOMBA-PENGAWAS -> Izinkan TCP ${adminPort} (dan ${publicPort}).`);
    console.log(`  Custom: PORT=${publicPort} ADMIN_PORT=${adminPort} JUDGE_KEY=LOMBA2026 npm start`);
    console.log('==================================================================');
    console.log('');
  });
}
