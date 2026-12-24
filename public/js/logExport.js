import {
  ASSET_NAMES,
  copyToClipboard,
  esc,
  getAssetPrice,
  getBotDifficultyLabel,
  showToast,
} from './utils.js';

const SHORT_PHASE_LABELS = {
  lobby: 'Lobby',
  order_draw: 'Pilih Urutan',
  bidding: 'Bidding',
  action: 'Bursa/Aksi',
  sell: 'Fase Jual',
  economy: 'Fase Ekonomi',
  game_over: 'Selesai',
};

function formatClock(timestamp) {
  const d = new Date(timestamp || Date.now());
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function escapeCsvCell(value) {
  const s = String(value ?? '').replace(/\r?\n/g, ' ');
  if (/[",]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function getRawMatchLogs(state) {
  if (!state) return [];
  if (Array.isArray(state.judgeData?.fullLogs) && state.judgeData.fullLogs.length > 0) {
    return state.judgeData.fullLogs;
  }
  return Array.isArray(state.logs) ? state.logs : [];
}

export function getChronologicalLogs(state) {
  return [...getRawMatchLogs(state)].reverse();
}

export function getArchiveEndpointUrl(roomCode, format = 'txt', download = false) {
  const code = encodeURIComponent(String(roomCode ?? '').trim().toUpperCase());
  const fmt = encodeURIComponent(format);
  const dl = download ? '&download=1' : '';
  return `${window.location.origin}/api/rooms/${code}/logs?format=${fmt}${dl}`;
}

export function buildFullLogJsonObject(state) {
  const chronological = getChronologicalLogs(state);
  const sectorOrder = Array.isArray(state.sectorOrder) ? [...state.sectorOrder] : [];
  const finalPrices = {};
  for (const s of sectorOrder) {
    finalPrices[s] = getAssetPrice(state, s);
  }
  return {
    exportedAt: new Date().toISOString(),
    roomCode: state.roomCode,
    hostName: state.hostName,
    week: state.week,
    maxWeeks: state.maxWeeks,
    phase: state.phase,
    sectorOrder,
    finalPrices,
    reksadanaPrice: state.reksadanaPrice,
    reksadanaLinked: state.reksadanaLinked ?? [sectorOrder[1], sectorOrder[2]],
    finalStandings: state.finalStandings ?? [],
    totalLogCount: chronological.length,
    logs: chronological,
  };
}

export function buildFullLogText(state) {
  const data = buildFullLogJsonObject(state);
  const lines = [];
  lines.push('====================================================================');
  lines.push('STOCKLAB BY MONEY LAB — CATATAN BURSA LENGKAP');
  lines.push('====================================================================');
  lines.push(`Kode Room     : ${data.roomCode}`);
  lines.push(`Host          : ${data.hostName}`);
  lines.push(
    `Status Akhir  : ${SHORT_PHASE_LABELS[data.phase] ?? data.phase} (Minggu ${data.week}/${data.maxWeeks})`
  );
  lines.push(`Waktu Unduh   : ${data.exportedAt}`);
  lines.push(`Total Catatan : ${data.logs.length} entri`);
  lines.push('');

  lines.push('--- HARGA PENUTUPAN SEKTOR ---');
  for (const sectorId of data.sectorOrder) {
    const name = ASSET_NAMES[sectorId] ?? sectorId;
    const price = data.finalPrices[sectorId] ?? 5;
    lines.push(`  • ${name.padEnd(12, ' ')}: ${price} koin`);
  }
  const linked = data.reksadanaLinked ?? [];
  const leftName = ASSET_NAMES[linked[0]] ?? linked[0] ?? '-';
  const rightName = ASSET_NAMES[linked[1]] ?? linked[1] ?? '-';
  lines.push(
    `  • ${'Reksadana'.padEnd(12, ' ')}: ${data.reksadanaPrice ?? 5} koin (terkait ${leftName} & ${rightName})`
  );
  lines.push('');

  if (data.finalStandings.length > 0) {
    lines.push('--- KLASEMEN AKHIR ---');
    for (const row of data.finalStandings) {
      const tag = row.isBot ? ` [Bot ${getBotDifficultyLabel(row.botDifficulty)}]` : '';
      const sharesText =
        row.sharesBreakdown && row.sharesBreakdown.length > 0
          ? row.sharesBreakdown
              .map((b) => `${ASSET_NAMES[b.asset] ?? b.asset} ${b.count}x${b.unitPrice}`)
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
  data.logs.forEach((entry, index) => {
    const num = String(index + 1).padStart(3, '0');
    const time = formatClock(entry.timestamp);
    const weekTag = entry.week > 0 ? `M${entry.week}` : 'PRA';
    const phaseLabel = SHORT_PHASE_LABELS[entry.phase] ?? entry.phase;
    lines.push(`#${num} [${time}] [${weekTag} · ${phaseLabel}] ${entry.text}`);
  });

  lines.push('');
  lines.push('====================================================================');
  return lines.join('\n');
}

export function buildFullLogCsv(state) {
  const chronological = getChronologicalLogs(state);
  const header = ['No', 'Waktu', 'ISO_Timestamp', 'Minggu', 'Fase', 'Tipe', 'Catatan'];
  const rows = chronological.map((entry, idx) => [
    idx + 1,
    formatClock(entry.timestamp),
    new Date(entry.timestamp || Date.now()).toISOString(),
    entry.week > 0 ? `M${entry.week}` : 'Pra-Minggu',
    SHORT_PHASE_LABELS[entry.phase] ?? entry.phase,
    entry.tone ?? 'neutral',
    entry.text ?? '',
  ]);
  const csvBody = [
    header.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ].join('\n');
  return `\uFEFF${csvBody}\n`;
}

function triggerBrowserDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export function downloadFullMarketLog(state, format = 'txt') {
  if (!state) return;
  const safeCode = String(state.roomCode ?? 'STOCKLAB').replace(/[^A-Za-z0-9_-]/g, '');
  const fmt = String(format).toLowerCase();

  if (fmt === 'csv') {
    triggerBrowserDownload(
      `stocklab-catatan-bursa-${safeCode}.csv`,
      buildFullLogCsv(state),
      'text/csv;charset=utf-8'
    );
    showToast('Catatan Bursa lengkap (.CSV) berhasil diunduh!', 'success');
    return;
  }

  if (fmt === 'json') {
    const jsonObj = buildFullLogJsonObject(state);
    triggerBrowserDownload(
      `stocklab-catatan-bursa-${safeCode}.json`,
      JSON.stringify(jsonObj, null, 2),
      'application/json;charset=utf-8'
    );
    showToast('Catatan Bursa lengkap (.JSON) berhasil diunduh!', 'success');
    return;
  }

  triggerBrowserDownload(
    `stocklab-catatan-bursa-${safeCode}.txt`,
    buildFullLogText(state),
    'text/plain;charset=utf-8'
  );
  showToast('Catatan Bursa lengkap (.TXT) berhasil diunduh!', 'success');
}

export function renderGameOverLogBarHtml(state) {
  const logs = getRawMatchLogs(state);
  const totalCount = Math.max(logs.length, state.totalLogCount ?? 0);
  return `
    <div class="gameover-log-bar">
      <div class="gameover-log-bar-info">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <strong>Arsip Catatan Bursa Lengkap</strong>
          <span class="tag tag-emerald">${totalCount} Entri · M1–M${state.maxWeeks ?? 6}</span>
        </div>
        <p class="muted-text" style="font-size:0.8rem; margin-top:2px;">
          Seluruh riwayat transaksi, bidding, kartu aksi, dan fase ekonomi dapat dibaca ulang atau diunduh sekarang (tetap tersimpan di arsip server meski room ditutup).
        </p>
      </div>
      <div class="gameover-log-bar-actions">
        <button id="btn-open-full-logs" class="btn btn-primary btn-sm" type="button">
          Lihat Catatan Lengkap
        </button>
        <button class="btn btn-secondary btn-sm btn-download-full-log" data-format="txt" type="button">
          Unduh .TXT
        </button>
        <button class="btn btn-secondary btn-sm btn-download-full-log" data-format="csv" type="button">
          Unduh .CSV
        </button>
        <button class="btn btn-ghost btn-sm btn-download-full-log" data-format="json" type="button">
          Unduh .JSON
        </button>
        <button id="btn-copy-log-archive-link" class="btn btn-ghost btn-sm" type="button">
          Salin Link Arsip
        </button>
      </div>
    </div>
  `;
}

export function bindGameOverLogBarEvents(container, state, handlers = {}) {
  container.querySelector('#btn-open-full-logs')?.addEventListener('click', () => {
    handlers.onOpenFullLogs?.();
  });

  container.querySelectorAll('.btn-download-full-log').forEach((btn) => {
    btn.addEventListener('click', () => {
      const format = btn.getAttribute('data-format') ?? 'txt';
      downloadFullMarketLog(state, format);
    });
  });

  container.querySelector('#btn-copy-log-archive-link')?.addEventListener('click', () => {
    const url = getArchiveEndpointUrl(state.roomCode, 'txt', false);
    copyToClipboard(url, 'Link Arsip Catatan Bursa');
  });
}

function renderFilteredLogRowsHtml(chronologicalLogs, modalState) {
  const weekFilter = modalState.weekFilter ?? 'all';
  const search = String(modalState.search ?? '').trim().toLowerCase();
  const newestFirst = Boolean(modalState.newestFirst);

  const indexed = chronologicalLogs.map((entry, idx) => ({
    num: idx + 1,
    entry,
  }));

  const filtered = indexed.filter(({ entry }) => {
    if (weekFilter !== 'all') {
      if (weekFilter === '0') {
        if ((entry.week ?? 0) !== 0 && entry.phase !== 'game_over') return false;
      } else if (String(entry.week) !== String(weekFilter)) {
        return false;
      }
    }
    if (search) {
      const hay = `${entry.text ?? ''} ${SHORT_PHASE_LABELS[entry.phase] ?? entry.phase} m${entry.week ?? 0}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  const ordered = newestFirst ? [...filtered].reverse() : filtered;

  if (ordered.length === 0) {
    return {
      count: 0,
      html: `<div class="full-log-empty muted-text">Tidak ada catatan yang cocok dengan filter saat ini.</div>`,
    };
  }

  return {
    count: ordered.length,
    html: ordered
      .map(({ num, entry }) => {
        const weekTag = entry.week > 0 ? `M${entry.week}` : 'PRA';
        const phaseLabel = SHORT_PHASE_LABELS[entry.phase] ?? entry.phase;
        return `
          <div class="full-log-row tone-${esc(entry.tone ?? 'neutral')}">
            <div class="full-log-meta">
              <span class="full-log-seq">#${String(num).padStart(3, '0')}</span>
              <span class="full-log-time">${esc(formatClock(entry.timestamp))}</span>
              <span class="log-week">${esc(weekTag)}</span>
              <span class="full-log-phase">${esc(phaseLabel)}</span>
            </div>
            <div class="full-log-text">${esc(entry.text)}</div>
          </div>
        `;
      })
      .join(''),
  };
}

export function renderFullLogModal(container, state, modalState, callbacks = {}) {
  const chronological = getChronologicalLogs(state);
  const maxWeeks = state.maxWeeks ?? 6;
  const weekFilter = modalState.weekFilter ?? 'all';
  const newestFirst = Boolean(modalState.newestFirst);
  const searchVal = modalState.search ?? '';

  // Hitung jumlah catatan per filter minggu
  const weekCounts = { all: chronological.length, '0': 0 };
  for (let w = 1; w <= maxWeeks; w++) weekCounts[String(w)] = 0;
  for (const entry of chronological) {
    const w = entry.week ?? 0;
    if (w > 0 && weekCounts[String(w)] !== undefined) {
      weekCounts[String(w)]++;
    }
    if (w === 0 || entry.phase === 'game_over') {
      weekCounts['0']++;
    }
  }

  const filterChips = [
    { id: 'all', label: `Semua (${weekCounts.all})` },
    { id: '0', label: `Pra/Akhir (${weekCounts['0']})` },
    ...Array.from({ length: maxWeeks }, (_, i) => {
      const w = String(i + 1);
      return { id: w, label: `M${w} (${weekCounts[w] ?? 0})` };
    }),
  ];

  const initialRows = renderFilteredLogRowsHtml(chronological, modalState);
  const archiveTxtUrl = getArchiveEndpointUrl(state.roomCode, 'txt', false);

  container.innerHTML = `
    <div class="modal-header">
      <div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <h3>Catatan Bursa Lengkap</h3>
          <span class="tag tag-emerald">Room ${esc(state.roomCode)}</span>
          <span class="tag">${chronological.length} Entri</span>
        </div>
        <p class="muted-text" style="font-size:0.82rem; margin-top:2px;">
          Riwayat lengkap permainan dari awal hingga akhir · dapat difilter, disalin, atau diunduh.
        </p>
      </div>
      <button id="btn-close-full-logs" class="btn btn-ghost btn-sm" type="button">Tutup ✕</button>
    </div>

    <div class="full-log-export-row">
      <button class="btn btn-primary btn-sm btn-modal-dl-log" data-format="txt" type="button">
        Unduh .TXT
      </button>
      <button class="btn btn-secondary btn-sm btn-modal-dl-log" data-format="csv" type="button">
        Unduh .CSV (Excel)
      </button>
      <button class="btn btn-secondary btn-sm btn-modal-dl-log" data-format="json" type="button">
        Unduh .JSON
      </button>
      <button id="btn-modal-copy-all-logs" class="btn btn-ghost btn-sm" type="button">
        Salin Semua Teks
      </button>
      <a
        href="${esc(archiveTxtUrl)}"
        target="_blank"
        rel="noopener"
        class="btn btn-ghost btn-sm"
      >
        Buka Arsip Server ↗
      </a>
    </div>

    <div class="full-log-toolbar">
      <div class="full-log-week-chips">
        ${filterChips
          .map(
            (chip) => `
            <button
              type="button"
              class="btn btn-sm ${weekFilter === chip.id ? 'btn-primary' : 'btn-ghost'} btn-log-week-chip"
              data-week="${esc(chip.id)}"
            >
              ${esc(chip.label)}
            </button>
          `
          )
          .join('')}
      </div>

      <div class="full-log-search-row">
        <input
          id="input-full-log-search"
          type="search"
          value="${esc(searchVal)}"
          placeholder="Cari nama pemain, saham, kartu aksi, atau kejadian..."
          autocomplete="off"
        />
        <button id="btn-toggle-log-order" class="btn btn-secondary btn-sm" type="button">
          ${newestFirst ? 'Urutan: Terbaru ↑' : 'Urutan: Awal → Akhir'}
        </button>
      </div>
    </div>

    <div class="full-log-count-strip muted-text">
      Menampilkan <strong id="full-log-visible-count">${initialRows.count}</strong> dari ${chronological.length} catatan
    </div>

    <div id="full-log-entries-list" class="full-log-scroll">
      ${initialRows.html}
    </div>
  `;

  container.querySelector('#btn-close-full-logs')?.addEventListener('click', () => {
    callbacks.onClose?.();
  });

  container.querySelectorAll('.btn-modal-dl-log').forEach((btn) => {
    btn.addEventListener('click', () => {
      downloadFullMarketLog(state, btn.getAttribute('data-format') ?? 'txt');
    });
  });

  container.querySelector('#btn-modal-copy-all-logs')?.addEventListener('click', () => {
    copyToClipboard(buildFullLogText(state), 'Seluruh Catatan Bursa');
  });

  container.querySelectorAll('.btn-log-week-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      modalState.weekFilter = btn.getAttribute('data-week') ?? 'all';
      renderFullLogModal(container, state, modalState, callbacks);
    });
  });

  container.querySelector('#btn-toggle-log-order')?.addEventListener('click', () => {
    modalState.newestFirst = !modalState.newestFirst;
    renderFullLogModal(container, state, modalState, callbacks);
  });

  const searchInput = container.querySelector('#input-full-log-search');
  const listEl = container.querySelector('#full-log-entries-list');
  const countEl = container.querySelector('#full-log-visible-count');
  searchInput?.addEventListener('input', () => {
    modalState.search = searchInput.value;
    const next = renderFilteredLogRowsHtml(chronological, modalState);
    if (listEl) listEl.innerHTML = next.html;
    if (countEl) countEl.textContent = String(next.count);
  });
}
