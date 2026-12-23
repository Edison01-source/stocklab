import { renderLogPanel, renderPlayersPanel, renderPriceBoard } from './board.js';
import { renderRulesModal } from './lobby.js';
import {
  ASSET_COLORS,
  ASSET_NAMES,
  ASSET_SHORT,
  ECO_COLOR_LABELS,
  PHASE_LABELS,
  esc,
  getAssetPrice,
  showToast,
} from './utils.js';

let ws = null;
let reconnectTimer = null;
let roomPollTimer = null;
let isWsOpen = false;
let metadata = null;
let currentState = null;

const specState = {
  watchingRoom: null,
  judgeKey: '',
  isJudgeVerified: false,
  activeMode: 'public', // 'public' | 'judge'
  projectorShield: false, // Ketika ON, sembunyikan data rahasia juri agar aman untuk proyektor
  rooms: [],
  activeRulesTab: 'flow',
};

const els = {
  pickerView: document.getElementById('spec-picker'),
  liveView: document.getElementById('spec-live'),
  wsStatus: document.getElementById('ws-status-spec'),
  roomsDirectory: document.getElementById('rooms-directory'),
  roleStatusBox: document.getElementById('role-status-box'),
  inputSpecRoom: document.getElementById('input-spec-room'),
  inputJudgeKey: document.getElementById('input-judge-key'),
  btnRefreshRooms: document.getElementById('btn-refresh-rooms'),
  btnWatchManual: document.getElementById('btn-watch-manual'),
  btnVerifyJudge: document.getElementById('btn-verify-judge'),
  btnClearJudge: document.getElementById('btn-clear-judge'),
  btnRulesPicker: document.getElementById('btn-spec-rules-picker'),
  topbar: document.getElementById('spec-topbar'),
  priceBoard: document.getElementById('spec-price-board'),
  judgePanel: document.getElementById('spec-judge-panel'),
  stage: document.getElementById('spec-stage'),
  players: document.getElementById('spec-players'),
  logs: document.getElementById('spec-logs'),
  rulesBackdrop: document.getElementById('rules-modal-backdrop'),
  rulesContent: document.getElementById('rules-modal-content'),
};

function sendWs(type, payload = {}) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    showToast('Koneksi server belum siap.', 'error');
    return;
  }
  ws.send(JSON.stringify({ type, payload }));
}

function updateConnectionBadge(status, label) {
  if (!els.wsStatus) return;
  els.wsStatus.className = `connection-badge ${status}`;
  const span = els.wsStatus.querySelector('.status-label');
  if (span) span.textContent = label;
}

function connectWebSocket() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${proto}//${window.location.host}/ws`;
  updateConnectionBadge('', 'Menghubungkan server...');

  ws = new WebSocket(wsUrl);

  ws.addEventListener('open', () => {
    isWsOpen = true;
    updateConnectionBadge('connected', 'Terhubung ke server');
    sendWs('list_rooms');
    if (specState.watchingRoom) {
      sendWs('watch_room', {
        roomCode: specState.watchingRoom,
        judgeKey: specState.isJudgeVerified ? specState.judgeKey : '',
      });
    }
  });

  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    switch (msg.type) {
      case 'rooms_list':
        specState.rooms = msg.rooms ?? [];
        renderRoomsDirectory();
        break;

      case 'spectator_joined':
        specState.watchingRoom = msg.roomCode;
        specState.activeMode = msg.mode;
        showToast(
          msg.mode === 'judge'
            ? `Masuk sebagai Juri Lomba di room ${msg.roomCode}`
            : `Menonton room ${msg.roomCode} (Mode Penonton Publik)`,
          'success'
        );
        break;

      case 'spectator_left':
        specState.watchingRoom = null;
        currentState = null;
        renderAll();
        fetchRooms();
        break;

      case 'room_closed':
        specState.watchingRoom = null;
        currentState = null;
        showToast(msg.message ?? 'Room telah ditutup.', 'error');
        renderAll();
        fetchRooms();
        break;

      case 'error':
        showToast(msg.message ?? 'Terjadi kesalahan.', 'error');
        break;

      case 'state_update':
        currentState = msg.state;
        renderAll();
        break;
    }
  });

  ws.addEventListener('close', () => {
    isWsOpen = false;
    updateConnectionBadge('disconnected', 'Terputus · mencoba hubungkan ulang...');
    reconnectTimer = setTimeout(connectWebSocket, 1800);
  });
}

async function fetchRooms() {
  try {
    const res = await fetch('/api/rooms');
    if (res.ok) {
      const data = await res.json();
      specState.rooms = data.rooms ?? [];
      renderRoomsDirectory();
    }
  } catch {
    // Abaikan sementara jika reconnect
  }
}

async function verifyJudgeKey(rawKey, silent = false) {
  const key = rawKey.trim().toUpperCase();
  if (!key) {
    specState.judgeKey = '';
    specState.isJudgeVerified = false;
    renderRoleStatus();
    return false;
  }

  try {
    const res = await fetch(`/api/judge/verify?key=${encodeURIComponent(key)}`);
    const data = await res.json();
    if (data.valid) {
      specState.judgeKey = key;
      specState.isJudgeVerified = true;
      els.inputJudgeKey.value = key;
      renderRoleStatus();
      if (!silent) {
        showToast('Kode Akses Juri terverifikasi! Mode Juri Lomba aktif.', 'success');
      }
      return true;
    } else {
      specState.judgeKey = '';
      specState.isJudgeVerified = false;
      renderRoleStatus();
      if (!silent) {
        showToast('Kode Akses Juri salah. Cek terminal server.', 'error');
      }
      return false;
    }
  } catch {
    if (!silent) showToast('Gagal menghubungi server untuk verifikasi.', 'error');
    return false;
  }
}

function startWatchingRoom(roomCode) {
  const code = roomCode.trim().toUpperCase();
  if (!code) {
    showToast('Masukkan kode room terlebih dahulu.', 'error');
    return;
  }
  if (!isWsOpen) {
    showToast('Server belum terhubung.', 'error');
    return;
  }
  sendWs('watch_room', {
    roomCode: code,
    judgeKey: specState.isJudgeVerified ? specState.judgeKey : '',
  });
}

function renderRoleStatus() {
  if (specState.isJudgeVerified) {
    els.roleStatusBox.style.background = 'var(--gold-soft)';
    els.roleStatusBox.style.borderColor = '#d9b86c';
    els.roleStatusBox.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
        <strong>Mode Juri Lomba (Terverifikasi ✓)</strong>
        <span class="tag tag-gold">Akses Server</span>
      </div>
      <p class="muted-text" style="font-size:0.82rem; margin-top:4px;">
        Kamu dapat melihat seluruh koin tunai, bid rahasia, estimasi kekayaan bersih, intipan Info Bursa, spoiler kartu ekonomi, dan export hasil CSV/JSON.
      </p>
    `;
    els.btnClearJudge.classList.remove('hidden');
  } else {
    els.roleStatusBox.style.background = 'var(--emerald-soft)';
    els.roleStatusBox.style.borderColor = '#a9d5c4';
    els.roleStatusBox.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
        <strong>Mode Penonton Publik</strong>
        <span class="tag tag-emerald">Aman Proyektor</span>
      </div>
      <p class="muted-text" style="font-size:0.82rem; margin-top:4px;">
        Menampilkan papan harga, kartu bursa, portofolio publik, dan hasil ekonomi secara real-time. Koin &amp; bid pemain tetap rahasia.
      </p>
    `;
    els.btnClearJudge.classList.add('hidden');
  }
}

function renderRoomsDirectory() {
  if (!els.roomsDirectory) return;
  if (specState.rooms.length === 0) {
    els.roomsDirectory.innerHTML = `
      <div class="modal-section" style="text-align:center;">
        <p style="font-weight:600; margin-bottom:4px;">Belum ada room pertandingan aktif.</p>
        <p class="muted-text" style="font-size:0.84rem;">
          Minta Host membuat room di halaman utama (<code>/</code>), lalu room akan langsung muncul di sini otomatis.
        </p>
      </div>
    `;
    return;
  }

  els.roomsDirectory.innerHTML = specState.rooms
    .map(
      (r) => `
      <div class="roster-item">
        <div style="min-width:0;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong style="font-family:var(--font-mono); font-size:1.05rem;">${esc(r.roomCode)}</strong>
            <span class="tag tag-emerald">${esc(PHASE_LABELS[r.phase] ?? r.phase)}</span>
            ${r.week > 0 ? `<span class="tag">M${r.week}/${r.maxWeeks}</span>` : ''}
            <span class="tag tag-blue">${r.playerCount} Pemain</span>
            ${r.spectatorCount > 0 ? `<span class="tag tag-purple">${r.spectatorCount} Penonton</span>` : ''}
          </div>
          <div class="muted-text" style="font-size:0.8rem; margin-top:4px;">
            Pemain: ${r.playerNames.map((n) => esc(n)).join(', ') || '-'}
          </div>
        </div>
        <button
          type="button"
          class="btn btn-primary btn-sm btn-pick-room"
          data-room="${esc(r.roomCode)}"
        >
          ${specState.isJudgeVerified ? 'Pantau (Juri)' : 'Tonton'}
        </button>
      </div>
    `
    )
    .join('');

  els.roomsDirectory.querySelectorAll('.btn-pick-room').forEach((btn) => {
    btn.addEventListener('click', () => {
      startWatchingRoom(btn.getAttribute('data-room') ?? '');
    });
  });
}

function openRulesModal() {
  els.rulesBackdrop.classList.remove('hidden');
  renderRulesModal(
    els.rulesContent,
    metadata,
    specState.activeRulesTab,
    (nextTab) => {
      specState.activeRulesTab = nextTab;
      openRulesModal();
    },
    () => els.rulesBackdrop.classList.add('hidden')
  );
}

function exportAuditJson() {
  if (!currentState) return;
  const payload = {
    exportedAt: new Date().toISOString(),
    roomCode: currentState.roomCode,
    week: currentState.week,
    phase: currentState.phase,
    sectorOrder: currentState.sectorOrder,
    sectorPrices: Object.fromEntries(
      currentState.sectorOrder.map((s) => [s, currentState.sectors[s].price])
    ),
    reksadanaPrice: currentState.reksadanaPrice,
    playersAudit: currentState.judgeData?.playersAudit ?? currentState.players,
    finalStandings: currentState.finalStandings,
    logs: currentState.judgeData?.fullLogs ?? currentState.logs,
  };
  downloadTextFile(
    `stocklab-audit-${currentState.roomCode}-M${currentState.week}.json`,
    JSON.stringify(payload, null, 2),
    'application/json'
  );
  showToast('File audit JSON diunduh!', 'success');
}

function exportAuditCsv() {
  if (!currentState) return;
  const auditRows = currentState.judgeData?.playersAudit ?? [];
  const header = [
    'Peringkat',
    'Pemain',
    'Tipe',
    'Urutan_Giliran',
    'Koin_Tunai',
    'Nilai_Portofolio',
    'Jumlah_Utang',
    'Tagihan_Utang',
    'Estimasi_Kekayaan_Bersih',
    'Keuangan',
    'Konsumer',
    'Agrikultur',
    'Tambang',
    'Reksadana',
  ];

  const rows = auditRows.map((p, idx) => [
    idx + 1,
    `"${String(p.name).replace(/"/g, '""')}"`,
    p.isBot ? 'Bot' : 'Pemain',
    p.turnRank,
    p.coins,
    p.portfolioValue,
    p.debts,
    p.debtPenalty,
    p.estimatedNetWorth,
    p.shares.keuangan ?? 0,
    p.shares.konsumer ?? 0,
    p.shares.agrikultur ?? 0,
    p.shares.tambang ?? 0,
    p.shares.reksadana ?? 0,
  ]);

  const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
  downloadTextFile(
    `stocklab-klasemen-${currentState.roomCode}-M${currentState.week}.csv`,
    csv,
    'text/csv;charset=utf-8'
  );
  showToast('File klasemen CSV diunduh!', 'success');
}

function downloadTextFile(filename, content, mimeType) {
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

function renderSpecTopBar(state) {
  const isJudge = Boolean(state.isJudgeView);
  const shieldOn = specState.projectorShield;

  els.topbar.innerHTML = `
    <div class="topbar-left">
      <span class="week-pill">${state.week > 0 ? `M${state.week}/${state.maxWeeks}` : 'LOBBY'}</span>
      <div>
        <div class="phase-label">
          ${esc(PHASE_LABELS[state.phase] ?? state.phase)}
        </div>
        <div style="font-size:0.78rem; color:var(--ink-muted);">
          Room <strong>${esc(state.roomCode)}</strong>
          · ${isJudge ? (shieldOn ? 'Juri (Mode Proyektor)' : 'Juri Lomba · Transparan') : 'Penonton Publik'}
          · Penonton: ${state.spectatorCount ?? 1}
        </div>
      </div>
    </div>

    <div class="topbar-actions">
      ${
        isJudge
          ? `
          <button id="btn-toggle-shield" class="btn btn-sm ${shieldOn ? 'btn-gold' : 'btn-secondary'}" type="button">
            ${shieldOn ? 'Tampilkan Data Rahasia Juri' : 'Mode Proyektor (Sembunyikan Rahasia)'}
          </button>
          <button id="btn-export-csv" class="btn btn-ghost btn-sm" type="button">Export CSV</button>
          <button id="btn-export-json" class="btn btn-ghost btn-sm" type="button">Export JSON</button>
          ${
            state.phase === 'economy'
              ? `<button id="btn-judge-advance" class="btn btn-primary btn-sm" type="button">Juri: Lanjut Fase</button>`
              : ''
          }
        `
          : `<span class="tag tag-emerald">Penonton Publik · Koin Rahasia</span>`
      }
      <button id="btn-spec-rules-live" class="btn btn-ghost btn-sm" type="button">Panduan</button>
      <button id="btn-spec-switch" class="btn btn-secondary btn-sm" type="button">Ganti Room</button>
    </div>
  `;

  els.topbar.querySelector('#btn-toggle-shield')?.addEventListener('click', () => {
    specState.projectorShield = !specState.projectorShield;
    renderAll();
  });
  els.topbar.querySelector('#btn-export-csv')?.addEventListener('click', exportAuditCsv);
  els.topbar.querySelector('#btn-export-json')?.addEventListener('click', exportAuditJson);
  els.topbar.querySelector('#btn-judge-advance')?.addEventListener('click', () => {
    sendWs('judge_advance_economy');
  });
  els.topbar.querySelector('#btn-spec-rules-live')?.addEventListener('click', openRulesModal);
  els.topbar.querySelector('#btn-spec-switch')?.addEventListener('click', () => {
    sendWs('stop_watching');
  });
}

function renderJudgeAuditPanel(state) {
  if (!state.isJudgeView || specState.projectorShield || !state.judgeData) {
    els.judgePanel.classList.add('hidden');
    els.judgePanel.innerHTML = '';
    return;
  }

  els.judgePanel.classList.remove('hidden');
  const { playersAudit, upcomingEconomyCards } = state.judgeData;

  els.judgePanel.innerHTML = `
    <div class="surface-card stage-card judge-audit-card">
      <div class="stage-header" style="margin-bottom:12px;">
        <div>
          <p class="eyebrow" style="margin-bottom:4px;">Panel Audit Juri Lomba · Sisi Server</p>
          <h2 style="font-size:1.18rem;">Klasemen Kekayaan Bersih Sementara &amp; Data Rahasia</h2>
        </div>
        <span class="tag tag-gold">Hanya Terlihat oleh Juri</span>
      </div>

      <div style="overflow-x:auto;">
        <table class="standings-table" style="margin:0 0 12px;">
          <thead>
            <tr>
              <th>#</th>
              <th>Pemain</th>
              <th>Urutan</th>
              <th>Koin Tunai</th>
              ${state.phase === 'bidding' ? '<th>Bid Rahasia</th>' : ''}
              <th>Nilai Saham</th>
              <th>Utang</th>
              <th>Est. Bersih</th>
              <th>Intipan Info Bursa</th>
            </tr>
          </thead>
          <tbody>
            ${playersAudit
              .map(
                (p, idx) => `
                <tr class="${idx === 0 && state.phase !== 'lobby' ? 'winner-row' : ''}">
                  <td style="font-family:var(--font-mono); font-weight:700;">#${idx + 1}</td>
                  <td>
                    <strong>${esc(p.name)}</strong>
                    ${p.isBot ? '<span class="tag tag-blue">Bot</span>' : ''}
                    ${!p.connected && !p.isBot ? '<span class="tag tag-red">Offline</span>' : ''}
                  </td>
                  <td style="font-family:var(--font-mono);">#${p.turnRank}</td>
                  <td style="font-family:var(--font-mono); font-weight:700; color:#6b4508;">${p.coins} koin</td>
                  ${
                    state.phase === 'bidding'
                      ? `<td style="font-family:var(--font-mono); font-weight:700; color:var(--emerald-dark);">${p.currentBid !== null ? `${p.currentBid} koin` : '—'}</td>`
                      : ''
                  }
                  <td style="font-family:var(--font-mono);">+${p.portfolioValue}</td>
                  <td style="font-family:var(--font-mono); color:${p.debts > 0 ? 'var(--red)' : 'var(--ink-muted)'};">
                    ${p.debts > 0 ? `${p.debts} (-${p.debtPenalty})` : '0'}
                  </td>
                  <td style="font-family:var(--font-mono); font-weight:700; font-size:0.98rem;">
                    ${p.estimatedNetWorth} koin
                  </td>
                  <td style="font-size:0.78rem;">
                    ${
                      p.peekedEconomy && p.peekedEconomy.length > 0
                        ? p.peekedEconomy
                            .map((item) => `${ASSET_SHORT[item.sector]}: ${esc(item.card.title)}`)
                            .join(' · ')
                        : '<span class="muted-text">—</span>'
                    }
                  </td>
                </tr>
              `
              )
              .join('')}
          </tbody>
        </table>
      </div>

      ${
        upcomingEconomyCards.length > 0
          ? `
          <details class="judge-spoiler-box">
            <summary>Spoiler Juri: Lihat 4 Kartu Ekonomi Minggu ${state.week} (yang akan terbuka di Fase Ekonomi)</summary>
            <div class="economy-cards-grid" style="margin-top:10px; margin-bottom:0;">
              ${upcomingEconomyCards
                .map(
                  (item) => `
                  <div class="eco-card eco-${esc(item.card.color)}">
                    <div class="eco-card-head">
                      <span>${esc(ASSET_NAMES[item.sector])}</span>
                      <span>${esc(ECO_COLOR_LABELS[item.card.color])}</span>
                    </div>
                    <div class="eco-card-body">
                      <div class="eco-card-title">${esc(item.card.title)}</div>
                      <div class="eco-card-effect">${esc(item.card.shortEffect)}</div>
                      <div class="eco-card-desc">${esc(item.card.description)}</div>
                    </div>
                  </div>
                `
                )
                .join('')}
            </div>
          </details>
        `
          : ''
      }
    </div>
  `;
}

function renderReadOnlyMarketCards(state) {
  const actionsMeta = metadata?.actions ?? {};
  return `
    <div class="market-cards-grid">
      ${state.marketCards
        .map((card) => {
          const actionInfo = actionsMeta[card.action] ?? { title: card.action, shortDesc: '' };
          const price = getAssetPrice(state, card.sector);
          return `
            <div class="market-card" style="cursor:default;">
              <div class="market-card-band" style="background:${ASSET_COLORS[card.sector]}">
                <span>${esc(ASSET_NAMES[card.sector])}</span>
                <span style="font-family:var(--font-mono);">Rp ${price}</span>
              </div>
              <div class="market-card-body">
                <div class="market-card-action">${esc(actionInfo.title)}</div>
                <div class="market-card-desc">${esc(actionInfo.shortDesc)}</div>
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function renderSpecStage(state) {
  const isJudgeUnmasked = Boolean(state.isJudgeView && !specState.projectorShield && state.judgeData);

  if (state.phase === 'lobby') {
    els.stage.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div>
            <h2>Lobby Room ${esc(state.roomCode)}</h2>
            <p class="muted-text">Menunggu Host memulai pertandingan (${state.players.length}/5 pemain siap).</p>
          </div>
          <span class="tag tag-gold">Menunggu Mulai</span>
        </div>
        <div class="roster-list">
          ${state.players
            .map(
              (p) => `
              <div class="roster-item">
                <div class="roster-player-info">
                  <span class="avatar-circle" style="background:${esc(p.avatarColor)}">
                    ${esc((p.name.replace(/^Bot\s+/i, '').slice(0, 1) || '?').toUpperCase())}
                  </span>
                  <strong>${esc(p.name)}</strong>
                  ${p.isHost ? '<span class="tag tag-gold">Host</span>' : ''}
                  ${p.isBot ? '<span class="tag tag-blue">Bot</span>' : ''}
                </div>
                <span class="tag ${p.connected ? 'tag-emerald' : 'tag-red'}">
                  ${p.connected ? 'Online' : 'Offline'}
                </span>
              </div>
            `
            )
            .join('')}
        </div>
      </div>
    `;
    return;
  }

  if (state.phase === 'order_draw') {
    const cardLetters = ['A', 'B', 'C', 'D', 'E'];
    const judgeValueMap = new Map(
      (state.judgeData?.orderDrawValues ?? []).map((s) => [s.slotIndex, s.value])
    );
    const total = state.players.length;
    const pickedCount = state.orderDrawSlots.filter((s) => s.pickedByPlayerId !== null).length;

    els.stage.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div>
            <h2>Pilih Kartu Urutan Awal (1–${total})</h2>
            <p class="muted-text">Para peserta sedang memilih 1 kartu tertutup untuk menentukan urutan tie-breaker Bidding Minggu 1.</p>
          </div>
          <span class="tag tag-gold">${pickedCount}/${total} Terpilih</span>
        </div>

        <div class="order-cards-grid">
          ${state.orderDrawSlots
            .map((slot) => {
              const isPicked = slot.pickedByPlayerId !== null;
              const letter = cardLetters[slot.slotIndex] ?? String(slot.slotIndex + 1);
              const judgeVal = judgeValueMap.get(slot.slotIndex);
              const showSecretVal = isJudgeUnmasked && judgeVal !== undefined;
              return `
                <div class="order-card ${isPicked ? 'is-picked' : ''}" style="cursor:default;">
                  <div class="order-card-label">Kartu ${letter}</div>
                  <div class="order-card-emblem">
                    ${showSecretVal ? `#${judgeVal}` : isPicked ? '✓' : '?'}
                  </div>
                  <div class="order-card-status">
                    ${
                      isPicked
                        ? `<span class="tag tag-gold">${esc(slot.pickedByName)}</span>`
                        : '<span>Belum Dipilih</span>'
                    }
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
    return;
  }

  if (state.phase === 'bidding') {
    const auditMap = new Map(
      (state.judgeData?.playersAudit ?? []).map((a) => [a.id, a])
    );

    els.stage.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div>
            <h2>Fase Bidding Rahasia · Minggu ${state.week}</h2>
            <p class="muted-text">Para pemain sedang menentukan tawaran antrian berdasarkan kartu bursa terbuka di bawah.</p>
          </div>
          <span class="tag tag-gold">Menunggu Semua Bid</span>
        </div>

        <div class="bid-status-grid" style="margin-bottom:16px;">
          ${state.players
            .map((p) => {
              const audit = auditMap.get(p.id);
              const bidText =
                isJudgeUnmasked && audit && audit.currentBid !== null
                  ? `Bid: ${audit.currentBid} koin`
                  : p.hasSubmittedBid
                  ? 'Sudah Bid ✓'
                  : 'Menunggu...';
              return `
                <div class="bid-status-tile ${p.hasSubmittedBid ? 'ready' : ''}">
                  <span>${esc(p.name)}</span>
                  <strong>${esc(bidText)}</strong>
                </div>
              `;
            })
            .join('')}
        </div>

        <h3 style="font-size:1rem; margin-bottom:10px;">Kartu Bursa Terbuka (${state.marketCards.length} Kartu):</h3>
        ${renderReadOnlyMarketCards(state)}
      </div>
    `;
    return;
  }

  if (state.phase === 'action') {
    const activePlayer = state.players.find((p) => p.id === state.activePlayerId);
    els.stage.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div>
            <h2>Fase Bursa &amp; Kartu Aksi · Minggu ${state.week}</h2>
            <p class="muted-text">Pemain bergiliran mengambil kartu terbuka sesuai hasil bidding.</p>
          </div>
          <span class="tag tag-emerald">Sisa ${state.marketCards.length} Kartu</span>
        </div>

        ${
          state.lastBiddingResults.length > 0
            ? `
            <div class="bid-results-strip" style="margin-bottom:12px;">
              <strong>Hasil Bidding:</strong>
              ${state.lastBiddingResults
                .map((r) => `<span class="tag">#${r.newRank} ${esc(r.playerName)} (${r.bid} koin)</span>`)
                .join('')}
            </div>
          `
            : ''
        }

        <div class="turn-banner is-my-turn">
          <strong>Giliran Aktif Sekarang: ${esc(activePlayer?.name ?? '-')}</strong>
          <span class="tag tag-gold">Sedang Memilih</span>
        </div>

        ${renderReadOnlyMarketCards(state)}
      </div>
    `;
    return;
  }

  if (state.phase === 'sell') {
    els.stage.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div>
            <h2>Fase Jual · Minggu ${state.week} (Pra-Ekonomi)</h2>
            <p class="muted-text">Pemain memutuskan saham mana yang ingin dijual sebelum 4 kartu Ekonomi dibuka.</p>
          </div>
          <span class="tag tag-gold">Simultan</span>
        </div>

        <div class="bid-status-grid">
          ${state.players
            .map(
              (p) => `
              <div class="bid-status-tile ${p.hasConfirmedSell ? 'ready' : ''}">
                <span>${esc(p.name)}</span>
                <strong>${p.hasConfirmedSell ? 'Selesai Jual ✓' : 'Memutuskan...'}</strong>
              </div>
            `
            )
            .join('')}
        </div>
      </div>
    `;
    return;
  }

  if (state.phase === 'economy' && state.lastEconomySummary) {
    const summary = state.lastEconomySummary;
    els.stage.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div>
            <h2>Hasil Fase Ekonomi · Minggu ${summary.week}</h2>
            <p class="muted-text">Reksadana: ${summary.reksadanaBefore} → ${summary.reksadanaAfter}</p>
          </div>
          <span class="tag tag-purple">Kartu Ekonomi Terbuka</span>
        </div>

        <div class="economy-cards-grid">
          ${summary.slots
            .map((slot) => {
              const card = slot.finalCard;
              return `
                <div class="eco-card eco-${esc(card.color)}">
                  <div class="eco-card-head">
                    <span>${esc(ASSET_NAMES[slot.sector])}</span>
                    <span>${esc(ECO_COLOR_LABELS[card.color])}</span>
                  </div>
                  <div class="eco-card-body">
                    <div class="eco-card-title">${esc(card.title)}</div>
                    <div class="eco-card-effect">${esc(card.shortEffect)}</div>
                    <div class="eco-card-desc">${esc(card.description)}</div>
                    <div class="eco-price-delta">
                      Harga: ${slot.priceBefore} → ${slot.priceAfter}
                      ${slot.triggeredCrash ? '<span class="tag tag-red">CRASH!</span>' : ''}
                      ${slot.triggeredSplit ? '<span class="tag tag-emerald">SPLIT ×2!</span>' : ''}
                    </div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>

        <h3 style="font-size:0.96rem; margin-bottom:8px;">Urutan Efek yang Dijalankan:</h3>
        <div class="eco-events-list">
          ${summary.events
            .map(
              (ev) => `
              <div class="eco-event-item cat-${esc(ev.category)}">
                <strong>${esc(ev.title)}:</strong> ${esc(ev.detail)}
              </div>
            `
            )
            .join('')}
        </div>
      </div>
    `;
    return;
  }

  if (state.phase === 'game_over') {
    const winner = state.finalStandings[0];
    els.stage.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div>
            <p class="eyebrow">Pertandingan Selesai · Hasil Resmi</p>
            <h2>Juara: ${esc(winner?.playerName ?? '-')} (${winner?.finalScore ?? 0} Koin Bersih)</h2>
          </div>
          ${
            state.isJudgeView
              ? `<button id="btn-final-export-csv" class="btn btn-primary btn-sm" type="button">Download Hasil Resmi (CSV)</button>`
              : ''
          }
        </div>

        <div style="overflow-x:auto;">
          <table class="standings-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Pemain</th>
                <th>Koin Tunai</th>
                <th>Likuidasi Saham</th>
                <th>Tagihan Utang</th>
                <th>Total Bersih</th>
              </tr>
            </thead>
            <tbody>
              ${state.finalStandings
                .map(
                  (row) => `
                  <tr class="${row.rank === 1 ? 'winner-row' : ''}">
                    <td style="font-family:var(--font-mono); font-weight:700;">#${row.rank}</td>
                    <td>
                      <strong>${esc(row.playerName)}</strong>
                      <div style="font-size:0.75rem; color:var(--ink-muted); margin-top:2px;">
                        ${
                          row.sharesBreakdown.length > 0
                            ? row.sharesBreakdown
                                .map((b) => `${ASSET_NAMES[b.asset]} ${b.count}×${b.unitPrice}`)
                                .join(', ')
                            : 'Tidak ada saham tersisa'
                        }
                      </div>
                    </td>
                    <td style="font-family:var(--font-mono);">${row.cashCoins}</td>
                    <td style="font-family:var(--font-mono);">+${row.portfolioValue}</td>
                    <td style="font-family:var(--font-mono); color:var(--red);">
                      ${row.debts > 0 ? `-${row.debtPenalty} (${row.debts}×13)` : '0'}
                    </td>
                    <td style="font-family:var(--font-mono); font-size:1.05rem; font-weight:700;">
                      ${row.finalScore} Koin
                    </td>
                  </tr>
                `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    els.stage.querySelector('#btn-final-export-csv')?.addEventListener('click', exportAuditCsv);
  }
}

function renderAll() {
  if (!currentState) {
    els.pickerView.classList.remove('hidden');
    els.liveView.classList.add('hidden');
    renderRoleStatus();
    renderRoomsDirectory();
    return;
  }

  els.pickerView.classList.add('hidden');
  els.liveView.classList.remove('hidden');

  renderSpecTopBar(currentState);
  renderPriceBoard(els.priceBoard, currentState);
  renderJudgeAuditPanel(currentState);
  renderSpecStage(currentState);

  // Untuk sidebar pemain: bila Juri tanpa projector shield, tampilkan koin asli; selain itu tetap rahasia
  const sidebarState =
    currentState.isJudgeView && !specState.projectorShield && currentState.judgeData
      ? {
          ...currentState,
          players: currentState.players.map((p) => {
            const audit = currentState.judgeData.playersAudit.find((a) => a.id === p.id);
            return audit ? { ...p, coins: audit.coins } : p;
          }),
          logs: currentState.judgeData.fullLogs ?? currentState.logs,
        }
      : currentState;

  renderPlayersPanel(els.players, sidebarState);
  renderLogPanel(els.logs, sidebarState);
}

async function bootstrap() {
  try {
    const metaRes = await fetch('/api/metadata');
    if (metaRes.ok) metadata = await metaRes.json();
  } catch {
    // fallback
  }

  const params = new URLSearchParams(window.location.search);
  const keyFromUrl = params.get('key');
  const roomFromUrl = params.get('room');

  if (keyFromUrl) {
    await verifyJudgeKey(keyFromUrl, true);
  } else {
    renderRoleStatus();
  }

  if (roomFromUrl) {
    els.inputSpecRoom.value = roomFromUrl.trim().toUpperCase();
    specState.watchingRoom = roomFromUrl.trim().toUpperCase();
  }

  await fetchRooms();

  els.btnRefreshRooms?.addEventListener('click', fetchRooms);
  els.btnWatchManual?.addEventListener('click', () => {
    startWatchingRoom(els.inputSpecRoom.value);
  });
  els.inputSpecRoom?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') els.btnWatchManual?.click();
  });

  els.btnVerifyJudge?.addEventListener('click', async () => {
    const ok = await verifyJudgeKey(els.inputJudgeKey.value, false);
    if (ok) renderRoomsDirectory();
  });
  els.inputJudgeKey?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') els.btnVerifyJudge?.click();
  });

  els.btnClearJudge?.addEventListener('click', () => {
    specState.judgeKey = '';
    specState.isJudgeVerified = false;
    els.inputJudgeKey.value = '';
    renderRoleStatus();
    renderRoomsDirectory();
    showToast('Kembali ke Mode Penonton Publik.', 'info');
  });

  els.btnRulesPicker?.addEventListener('click', openRulesModal);
  els.rulesBackdrop?.addEventListener('click', (e) => {
    if (e.target === els.rulesBackdrop) els.rulesBackdrop.classList.add('hidden');
  });

  // Auto-refresh daftar room saat berada di halaman pemilihan room
  roomPollTimer = setInterval(() => {
    if (!currentState) {
      fetchRooms();
    }
  }, 3000);

  connectWebSocket();
}

bootstrap();
