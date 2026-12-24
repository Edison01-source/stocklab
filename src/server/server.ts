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

  const requireJudgeAuth = (
    req: http.IncomingMessage,
    body: Record<string, unknown> = {}
  ): boolean => {
    const headerKey = req.headers['x-judge-key'];
    const rawKey =
      typeof headerKey === 'string'
        ? headerKey
        : typeof body.judgeKey === 'string'
        ? body.judgeKey
        : '';
    return rawKey.trim().length > 0 && roomManager.verifyJudgeKey(rawKey);
  };

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const method = (req.method ?? 'GET').toUpperCase();

    // Health endpoint (siap untuk Cloud Run / Render / Railway)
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

    // Informasi jaringan lokal agar pemain di Wi-Fi sama mudah join
    if (pathname === '/api/network-info') {
      const addr = server.address();
      const activePort =
        addr && typeof addr === 'object' ? addr.port : port;
      const lanIps = getLanIpAddresses();
      sendJson(res, 200, {
        port: activePort,
        localUrl: `http://localhost:${activePort}`,
        lanUrls: lanIps.map((ip) => `http://${ip}:${activePort}`),
      });
      return;
    }

    // Verifikasi Kode Akses Juri (hanya diketahui dari terminal sisi server)
    if (pathname === '/api/judge/verify') {
      const key = parsedUrl.searchParams.get('key') ?? '';
      sendJson(res, 200, { valid: roomManager.verifyJudgeKey(key) });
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
        if (!requireJudgeAuth(req, body)) {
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
      const includeJudgeData = requireJudgeAuth(req);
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
        if (!requireJudgeAuth(req, body)) {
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
        if (!requireJudgeAuth(req, body)) {
          sendJson(res, 401, { error: 'Kode Akses Juri / Panitia diperlukan.' });
          return;
        }
        const [, tCode, rawRoundIdx, action] = tRoundActionMatch;
        const roundIdx = Number(rawRoundIdx);
        if (action === 'spawn-rooms') {
          const tournament = tournamentManager.spawnRoomsForRound(tCode, roundIdx);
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
        if (!requireJudgeAuth(req, body)) {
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

    // Rute khusus Penonton / Juri / Turnamen
    let relPath: string;
    if (pathname === '/') {
      relPath = 'index.html';
    } else if (pathname === '/spectator' || pathname === '/juri' || pathname === '/judge') {
      relPath = 'spectator.html';
    } else if (pathname === '/turnamen' || pathname === '/tournament') {
      relPath = 'tournament.html';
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
    console.log('');
    console.log('==============================================================');
    console.log('  STOCKLAB BY MONEY LAB — LOCAL MULTIPLAYER & JURI SERVER');
    console.log('==============================================================');
    console.log(`  Pemain (Laptop)   : http://localhost:${port}`);
    if (lanIps.length > 0) {
      for (const ip of lanIps) {
        console.log(`  Pemain (Wi-Fi)    : http://${ip}:${port}`);
      }
    } else {
      console.log('  Pemain (Wi-Fi)    : (tidak terdeteksi IPv4 non-loopback)');
    }
    console.log('--------------------------------------------------------------');
    console.log(`  PENONTON / LAYAR  : http://localhost:${port}/spectator`);
    if (lanIps.length > 0) {
      console.log(`  PENONTON (Wi-Fi)  : http://${lanIps[0]}:${port}/spectator`);
    }
    console.log(`  JURI LOMBA (1x)   : http://localhost:${port}/juri?key=${judgeKey}`);
    console.log(`  MODE TURNAMEN     : http://localhost:${port}/turnamen?key=${judgeKey}`);
    console.log(`  Kode Akses Juri   : ${judgeKey}  (rahasia · khusus sisi server)`);
    console.log('--------------------------------------------------------------');
    console.log('  Tips: Set JUDGE_KEY=RAHASIA sebelum npm start jika ingin');
    console.log('  menggunakan kode juri tetap selama acara lomba.');
    console.log('==============================================================');
    console.log('');
  });
}
