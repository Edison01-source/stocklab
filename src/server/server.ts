import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTION_METADATA,
  ECONOMY_RECIPES,
  SECTOR_CONFIGS,
  TIMER_PRESET_META,
} from '../shared/constants.ts';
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

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown
): void {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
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

export function createStocklabServer(
  port = Number(process.env.PORT ?? 3000),
  judgeKey = process.env.JUDGE_KEY,
  options?: RoomManagerOptions
) {
  const roomManager = new RoomManager(judgeKey, options);
  const tournamentManager = new TournamentManager(roomManager);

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

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const method = (req.method ?? 'GET').toUpperCase();

    // Health endpoint (siap untuk Cloud Run / Render / Railway / monitor LAN)
    if (pathname === '/health') {
      sendJson(res, 200, { ok: true, game: 'stocklab' });
      return;
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Metadata kartu & aturan untuk UI client (single source of truth)
    if (pathname === '/api/metadata') {
      sendJson(res, 200, {
        sectors: SECTOR_CONFIGS,
        actions: ACTION_METADATA,
        economyRecipes: ECONOMY_RECIPES,
        timerPresets: TIMER_PRESET_META,
      });
      return;
    }

    // Informasi jaringan lokal agar pemain, pengawas, dan broadcast di Wi-Fi sama mudah terhubung
    if (pathname === '/api/network-info') {
      const addr = server.address();
      const activePort =
        addr && typeof addr === 'object' ? addr.port : port;
      const lanIps = getLanIpAddresses();
      sendJson(res, 200, {
        port: activePort,
        localUrl: `http://localhost:${activePort}`,
        lanUrls: lanIps.map((ip) => `http://${ip}:${activePort}`),
        supervisorSeatsTotal: roomManager.supervisorManager.getTotalSeats(),
      });
      return;
    }

    // Telemetri kesehatan jaringan lokal (aman publik, tanpa data rahasia koin)
    if (pathname === '/api/telemetry' && method === 'GET') {
      sendJson(res, 200, {
        telemetry: roomManager.supervisorManager.getTelemetry(),
      });
      return;
    }

    // Verifikasi Kode Akses Juri Utama atau 20 Pengawas Resmi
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
      const addr = server.address();
      const activePort = addr && typeof addr === 'object' ? addr.port : port;
      const lanIps = getLanIpAddresses();
      const originParam = parsedUrl.searchParams.get('origin')?.trim();
      const baseOrigin =
        originParam ||
        (lanIps.length > 0
          ? `http://${lanIps[0]}:${activePort}`
          : `http://localhost:${activePort}`);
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

    // Daftar seluruh room aktif untuk panel Penonton / Juri Lomba
    if (pathname === '/api/rooms') {
      sendJson(res, 200, { rooms: roomManager.listRooms() });
      return;
    }

    // Cek status satu room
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
          // Otomatis tugaskan P01..P20 ke Meja 1..N pada babak yang baru dibuka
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

    // Rute khusus Penonton / Juri / Turnamen / 20 Pengawas / Studio Broadcast Zoom & YouTube
    let relPath: string;
    if (pathname === '/') {
      relPath = 'index.html';
    } else if (pathname === '/spectator' || pathname === '/juri' || pathname === '/judge') {
      relPath = 'spectator.html';
    } else if (pathname === '/turnamen' || pathname === '/tournament') {
      relPath = 'tournament.html';
    } else if (pathname === '/pengawas' || pathname === '/supervisors') {
      relPath = 'supervisors.html';
    } else if (pathname === '/broadcast' || pathname === '/live') {
      relPath = 'broadcast.html';
    } else {
      relPath = pathname.replace(/^\/+/, '');
    }

    const resolved = path.resolve(PUBLIC_DIR, relPath);
    if (!resolved.startsWith(PUBLIC_DIR)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    try {
      const data = await fs.readFile(resolved);
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=60',
      });
      res.end(data);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    }
  });

  const wss = new SimpleWebSocketServer(server, '/ws');
  wss.onConnection((client) => {
    roomManager.attachClient(client);
  });

  const close = async () => {
    roomManager.dispose();
    wss.closeAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return {
    server,
    wss,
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
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '0.0.0.0';
  const { server, judgeKey } = createStocklabServer(port);

  server.listen(port, host, () => {
    const lanIps = getLanIpAddresses();
    const primaryLan = lanIps[0] ? `http://${lanIps[0]}:${port}` : `http://localhost:${port}`;
    console.log('');
    console.log('==============================================================');
    console.log('  STOCKLAB — SERVER PERLOMBAAN LOKAL (50-100 PEMAIN)');
    console.log('==============================================================');
    console.log(`  Pemain (Laptop)     : http://localhost:${port}`);
    if (lanIps.length > 0) {
      for (const ip of lanIps) {
        console.log(`  Pemain (Wi-Fi/LAN)  : http://${ip}:${port}`);
      }
    } else {
      console.log('  Pemain (Wi-Fi/LAN)  : (tidak terdeteksi IPv4 non-loopback)');
    }
    console.log('--------------------------------------------------------------');
    console.log(`  PENONTON / LAYAR    : ${primaryLan}/spectator`);
    console.log(`  BROADCAST ZOOM/YT   : ${primaryLan}/broadcast`);
    console.log(`  MODE TURNAMEN       : ${primaryLan}/turnamen?key=${judgeKey}`);
    console.log(`  20 PENGAWAS RESMI   : ${primaryLan}/pengawas?key=${judgeKey}`);
    console.log(`  JURI LOMBA (MASTER) : ${primaryLan}/juri?key=${judgeKey}`);
    console.log(`  Master Key Panitia  : ${judgeKey}  (rahasia · khusus sisi server)`);
    console.log('--------------------------------------------------------------');
    console.log('  Tips: Set JUDGE_KEY=LOMBA2026 sebelum npm start agar Master');
    console.log('  Key & seluruh 20 kode Pengawas (P01-P20) tetap konsisten.');
    console.log('==============================================================');
    console.log('');
  });
}
