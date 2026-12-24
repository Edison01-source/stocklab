import { BOT_DIFFICULTY_META, SECTOR_CONFIGS } from '../shared/constants.ts';
import type {
  AssetId,
  CompletedMatchLogArchive,
  GamePhase,
} from '../shared/types.ts';

function getAssetLabel(asset: AssetId): string {
  if (asset === 'reksadana') return 'Reksadana';
  return SECTOR_CONFIGS[asset]?.name ?? asset;
}

const PHASE_LABELS_ID: Record<GamePhase, string> = {
  lobby: 'Lobby',
  order_draw: 'Pilih Urutan',
  bidding: 'Bidding',
  action: 'Bursa/Aksi',
  sell: 'Fase Jual',
  economy: 'Fase Ekonomi',
  game_over: 'Selesai',
};

function formatClock(timestamp: number): string {
  const d = new Date(timestamp);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function escapeCsvCell(value: unknown): string {
  const s = String(value ?? '').replace(/\r?\n/g, ' ');
  if (/[",]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * Format arsip catatan bursa lengkap sebagai teks polos (.txt) rapi & kronologis.
 */
export function formatMatchLogsTxt(archive: CompletedMatchLogArchive): string {
  const lines: string[] = [];
  const finishedDate = new Date(archive.finishedAt);

  lines.push('====================================================================');
  lines.push('STOCKLAB BY MONEY LAB — CATATAN BURSA LENGKAP');
  lines.push('====================================================================');
  lines.push(`Kode Room     : ${archive.roomCode}`);
  lines.push(`Host          : ${archive.hostName}`);
  lines.push(`Status Akhir  : ${PHASE_LABELS_ID[archive.phase] ?? archive.phase} (Minggu ${archive.week}/${archive.maxWeeks})`);
  lines.push(`Waktu Arsip   : ${finishedDate.toISOString()}`);
  lines.push(`Total Catatan : ${archive.logs.length} entri`);
  lines.push('');

  lines.push('--- HARGA PENUTUPAN SEKTOR ---');
  for (const sectorId of archive.sectorOrder) {
    const name = SECTOR_CONFIGS[sectorId]?.name ?? sectorId;
    const price = archive.finalPrices[sectorId] ?? 5;
    lines.push(`  • ${name.padEnd(12, ' ')}: ${price} koin`);
  }
  const leftName = SECTOR_CONFIGS[archive.reksadanaLinked[0]]?.name ?? archive.reksadanaLinked[0];
  const rightName = SECTOR_CONFIGS[archive.reksadanaLinked[1]]?.name ?? archive.reksadanaLinked[1];
  lines.push(
    `  • ${'Reksadana'.padEnd(12, ' ')}: ${archive.reksadanaPrice} koin (terkait ${leftName} & ${rightName})`
  );
  lines.push('');

  if (archive.finalStandings.length > 0) {
    lines.push('--- KLASEMEN AKHIR ---');
    for (const row of archive.finalStandings) {
      const diffLabel = row.botDifficulty
        ? BOT_DIFFICULTY_META[row.botDifficulty]?.shortLabel ?? row.botDifficulty
        : 'Sedang';
      const tag = row.isBot ? ` [Bot ${diffLabel}]` : '';
      const sharesText =
        row.sharesBreakdown.length > 0
          ? row.sharesBreakdown
              .map((b) => `${getAssetLabel(b.asset)} ${b.count}x${b.unitPrice}`)
              .join(', ')
          : '0 saham';
      const debtText = row.debts > 0 ? `-${row.debtPenalty} (${row.debts} utang)` : '0';
      lines.push(
        `  #${row.rank} ${row.playerName}${tag} — Total Bersih: ${row.finalScore} Koin ` +
          `(Tunai: ${row.cashCoins}, Saham: +${row.portfolioValue} [${sharesText}], Utang: ${debtText})`
      );
    }
    lines.push('');
  }

  lines.push('--- CATATAN BURSA KRONOLOGIS (AWAL -> AKHIR) ---');
  archive.logs.forEach((entry, index) => {
    const num = String(index + 1).padStart(3, '0');
    const time = formatClock(entry.timestamp);
    const weekTag = entry.week > 0 ? `M${entry.week}` : 'PRA';
    const phaseLabel = PHASE_LABELS_ID[entry.phase] ?? entry.phase;
    lines.push(`#${num} [${time}] [${weekTag} · ${phaseLabel}] ${entry.text}`);
  });

  lines.push('');
  lines.push('====================================================================');
  return lines.join('\n');
}

/**
 * Format arsip catatan bursa lengkap sebagai CSV ber-UTF-8 BOM (langsung rapi di Excel).
 */
export function formatMatchLogsCsv(archive: CompletedMatchLogArchive): string {
  const header = ['No', 'Waktu', 'ISO_Timestamp', 'Minggu', 'Fase', 'Tipe', 'Catatan'];
  const rows = archive.logs.map((entry, idx) => [
    idx + 1,
    formatClock(entry.timestamp),
    new Date(entry.timestamp).toISOString(),
    entry.week > 0 ? `M${entry.week}` : 'Pra-Minggu',
    PHASE_LABELS_ID[entry.phase] ?? entry.phase,
    entry.tone,
    entry.text,
  ]);
  const csvBody = [
    header.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ].join('\n');
  return `\uFEFF${csvBody}\n`;
}
