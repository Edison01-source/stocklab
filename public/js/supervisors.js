import { copyToClipboard, esc, showToast } from './utils.js';

const STORAGE_SUP_KEY = 'stocklab_supervisor_auth_key_v1';

const state = {
  authKey: '',
  role: null, // 'head_judge' | 'supervisor'
  viewerSeatId: null,
  overview: null,
  networkInfo: null,
  tournaments: [],
  filter: 'all', // 'all' | 'online' | 'assigned' | 'offline'
  search: '',
  editingSeatId: null,
  ws: null,
  wsOpen: false,
  reconnectTimer: null,
};

const els = {
  loginView: document.getElementById('sup-login-view'),
  dashView: document.getElementById('sup-dashboard-view'),
  wsLoginBadge: document.getElementById('ws-status-sup-login'),
  inputKey: document.getElementById('input-sup-key'),
  btnLogin: document.getElementById('btn-sup-login'),
  loginTelemetry: document.getElementById('sup-login-telemetry'),
  topbar: document.getElementById('sup-topbar'),
  main: document.getElementById('sup-main'),
};

function getPreferredOrigin() {
  const lanUrls = state.networkInfo?.adminLanUrls ?? state.networkInfo?.lanUrls ?? [];
  if (lanUrls.length > 0 && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
    return lanUrls[0];
  }
  return window.location.origin;
}

function getPublicPlayerOrigin() {
  const pubLan = state.networkInfo?.publicLanUrls ?? [];
  if (pubLan.length > 0) return pubLan[0];
  if (state.networkInfo?.publicLocalUrl) return state.networkInfo.publicLocalUrl;
  return '';
}

function updateWsBadge(status, text) {
  if (!els.wsLoginBadge) return;
  els.wsLoginBadge.className = `connection-badge ${status}`;
  const label = els.wsLoginBadge.querySelector('.status-label');
  if (label) label.textContent = text;
}

function sendWs(type, payload = {}) {
  if (!state.ws || !state.wsOpen) return false;
  state.ws.send(JSON.stringify({ type, payload }));
  return true;
}

function connectWs() {
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
  state.ws = ws;

  ws.addEventListener('open', () => {
    state.wsOpen = true;
    updateWsBadge('connected', 'Server lokal terhubung');
    if (state.authKey && state.role) {
      sendWs('watch_supervisors', { judgeKey: state.authKey });
    }
  });

  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg.type === 'supervisors_update' && msg.overview) {
      state.overview = msg.overview;
      state.role = msg.overview.role;
      state.viewerSeatId = msg.overview.viewerSeatId;
      renderDashboard();
    } else if (msg.type === 'error' && msg.message) {
      showToast(msg.message, 'error');
    }
  });

  ws.addEventListener('close', () => {
    state.wsOpen = false;
    updateWsBadge('disconnected', 'Terputus · mencoba sambung ulang...');
    state.reconnectTimer = setTimeout(connectWs, 2000);
  });
}

async function fetchPublicInfo() {
  try {
    const [netRes, telRes, tourRes] = await Promise.all([
      fetch('/api/network-info'),
      fetch('/api/telemetry'),
      fetch('/api/tournaments'),
    ]);
    if (netRes.ok) {
      state.networkInfo = await netRes.json();
      const playerPortLink = document.getElementById('link-sup-player-port');
      const pubOrigin = getPublicPlayerOrigin();
      if (playerPortLink && pubOrigin) {
        playerPortLink.href = pubOrigin;
        playerPortLink.textContent = `Port Pemain (:${state.networkInfo.publicPort ?? 3000}) ↗`;
        playerPortLink.classList.remove('hidden');
      }
    }
    if (tourRes.ok) {
      const td = await tourRes.json();
      state.tournaments = td.tournaments ?? [];
    }
    if (telRes.ok) {
      const data = await telRes.json();
      renderLoginTelemetry(data.telemetry);
    }
  } catch {
    // Abaikan jika sedang offline
  }
}

function renderLoginTelemetry(tel) {
  if (!els.loginTelemetry || !tel) return;
  const adminLan = state.networkInfo?.adminLanUrls?.[0] ?? state.networkInfo?.lanUrls?.[0] ?? window.location.origin;
  const playerLan = getPublicPlayerOrigin();
  els.loginTelemetry.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
      <strong style="font-size:0.86rem;">Status Jaringan 2-Port Saat Ini</strong>
      <span class="tag tag-emerald">Terpisah Aman</span>
    </div>
    <div style="display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px; font-size:0.79rem;">
      <div>Pengawas Online: <strong>${tel.supervisorsOnline}/${tel.supervisorsTotal}</strong></div>
      <div>Meja Aktif: <strong>${tel.activeRooms}</strong> (${tel.playingRooms} main)</div>
      <div>Pemain Terhubung: <strong>${tel.connectedPlayers}</strong></div>
      <div>Feed Broadcast: <strong>${tel.broadcastFeeds}</strong></div>
    </div>
    <div style="margin-top:8px; font-size:0.74rem; color:var(--ink-muted); font-family:var(--font-mono); line-height:1.5;">
      <div>Port Server (Pengawas/BC): <strong>${esc(adminLan)}</strong></div>
      ${playerLan ? `<div>Port Pemain &amp; Penonton : <strong>${esc(playerLan)}</strong></div>` : ''}
    </div>
  `;
}

async function authenticateWithKey(rawKey, silent = false) {
  const key = rawKey.trim().toUpperCase();
  if (!key) {
    if (!silent) showToast('Masukkan Master Key atau Kode Pengawas terlebih dahulu.', 'error');
    return false;
  }

  try {
    const res = await fetch('/api/supervisors', {
      headers: { 'x-judge-key': key },
    });
    const data = await res.json();
    if (!res.ok || !data.overview) {
      if (!silent) showToast(data.error ?? 'Kode akses tidak valid.', 'error');
      return false;
    }

    state.authKey = key;
    state.overview = data.overview;
    state.role = data.overview.role;
    state.viewerSeatId = data.overview.viewerSeatId;
    sessionStorage.setItem(STORAGE_SUP_KEY, key);

    els.loginView.classList.add('hidden');
    els.dashView.classList.remove('hidden');
    renderDashboard();

    if (state.wsOpen) {
      sendWs('watch_supervisors', { judgeKey: key });
    }
    if (!silent) {
      showToast(
        state.role === 'head_judge'
          ? 'Masuk sebagai Ketua Juri / Panitia Pusat (20 Kursi Pengawas).'
          : `Masuk sebagai ${state.viewerSeatId} resmi.`,
        'success'
      );
    }
    return true;
  } catch {
    if (!silent) showToast('Gagal menghubungi server lokal.', 'error');
    return false;
  }
}

function logoutSupervisor() {
  sendWs('unwatch_supervisors');
  state.authKey = '';
  state.role = null;
  state.viewerSeatId = null;
  state.overview = null;
  sessionStorage.removeItem(STORAGE_SUP_KEY);
  els.dashView.classList.add('hidden');
  els.loginView.classList.remove('hidden');
  if (els.inputKey) els.inputKey.value = '';
  fetchPublicInfo();
}

function formatTimeShort(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function buildSeatLinks(seat) {
  const origin = getPreferredOrigin();
  const consoleUrl = seat.accessCode
    ? `${origin}/pengawas?seat=${encodeURIComponent(seat.seatId)}&code=${encodeURIComponent(seat.accessCode)}`
    : '';
  const auditUrl = seat.accessCode
    ? seat.assignedRoomCode
      ? `${origin}/juri?key=${encodeURIComponent(seat.accessCode)}&room=${encodeURIComponent(seat.assignedRoomCode)}`
      : `${origin}/juri?key=${encodeURIComponent(seat.accessCode)}`
    : '';
  return { consoleUrl, auditUrl };
}

function renderDashboard() {
  const ov = state.overview;
  if (!ov) return;
  const tel = ov.telemetry;
  const isHead = ov.role === 'head_judge';
  const origin = getPreferredOrigin();
  const playerOrigin = getPublicPlayerOrigin();
  const activeTournamentCode = state.tournaments[0]?.code ?? '';
  const broadcastUrl = activeTournamentCode
    ? `${origin}/broadcast?tournament=${encodeURIComponent(activeTournamentCode)}`
    : `${origin}/broadcast`;

  els.topbar.innerHTML = `
    <div class="topbar-left">
      <span class="week-pill">${isHead ? 'PANITIA PUSAT' : esc(ov.viewerSeatId ?? 'PENGAWAS')}</span>
      <div>
        <div class="phase-label">${isHead ? 'Pusat Komando 20 Sisi Pengawas Resmi' : `Konsol Tugas Pengawas Resmi · ${esc(ov.viewerSeatId ?? '')}`}</div>
        <div class="topbar-sub">
          Port Server: <strong>${esc(origin)}</strong>${playerOrigin ? ` · Port Pemain: <strong>${esc(playerOrigin)}</strong>` : ''} · Online: ${ov.onlineCount}/${ov.totalSeats} · WS: ${tel.totalWsClients} · RAM: ${tel.memoryRssMb} MB
        </div>
      </div>
    </div>

    <div class="topbar-actions">
      <a href="${esc(broadcastUrl)}" target="_blank" rel="noopener" class="btn btn-gold btn-sm">
        Broadcast Zoom / YT ↗
      </a>
      <a href="/turnamen${isHead ? `?key=${encodeURIComponent(state.authKey)}` : ''}" class="btn btn-secondary btn-sm">
        Mode Turnamen
      </a>
      <a href="/juri${state.authKey ? `?key=${encodeURIComponent(state.authKey)}` : ''}" class="btn btn-ghost btn-sm">Panel Juri</a>
      <button id="btn-sup-logout" class="btn btn-ghost btn-sm" type="button">Keluar</button>
    </div>
  `;

  els.topbar.querySelector('#btn-sup-logout')?.addEventListener('click', logoutSupervisor);

  const kpiHtml = `
    <section class="td-kpi-grid" aria-label="Telemetri Jaringan Lomba">
      <article class="surface-card td-kpi-card">
        <div class="td-kpi-label">Pengawas Resmi Online</div>
        <div class="td-kpi-value">${ov.onlineCount} <span class="td-kpi-unit">/ ${ov.totalSeats} kursi</span></div>
        <div class="td-progress-track">
          <div class="td-progress-fill" style="width:${Math.round((ov.onlineCount / Math.max(1, ov.totalSeats)) * 100)}%"></div>
        </div>
      </article>
      <article class="surface-card td-kpi-card">
        <div class="td-kpi-label">Pemain &amp; Meja Aktif</div>
        <div class="td-kpi-value">${tel.connectedPlayers} <span class="td-kpi-unit">online · ${tel.totalRosterPlayers} roster</span></div>
        <div class="td-kpi-sub">${tel.activeRooms} room aktif (${tel.playingRooms} sedang bermain)</div>
      </article>
      <article class="surface-card td-kpi-card">
        <div class="td-kpi-label">Beban Server Lokal</div>
        <div class="td-kpi-value">${tel.totalWsClients} <span class="td-kpi-unit">koneksi WS</span></div>
        <div class="td-kpi-sub">Broadcast Zoom/YT: <strong>${tel.broadcastFeeds}</strong> · RAM ${tel.memoryRssMb} MB</div>
      </article>
      <article class="surface-card td-kpi-card ${tel.unresolvedIncidents > 0 ? 'sup-kpi-alert' : ''}">
        <div class="td-kpi-label">Laporan Insiden Meja</div>
        <div class="td-kpi-value">${tel.unresolvedIncidents} <span class="td-kpi-unit">belum selesai</span></div>
        <div class="td-kpi-sub">Total laporan tercatat: ${ov.incidents.length}</div>
      </article>
    </section>
  `;

  if (isHead) {
    renderHeadJudgeMain(ov, kpiHtml, broadcastUrl);
  } else {
    renderIndividualSupervisorMain(ov, kpiHtml);
  }
}

function renderHeadJudgeMain(ov, kpiHtml, broadcastUrl) {
  const query = state.search.trim().toLowerCase();
  const filteredSeats = ov.seats.filter((seat) => {
    if (state.filter === 'online' && !seat.online) return false;
    if (state.filter === 'offline' && seat.online) return false;
    if (state.filter === 'assigned' && !seat.assignedRoomCode) return false;
    if (query) {
      const hay = `${seat.seatId} ${seat.label} ${seat.assignedRoomCode ?? ''} ${seat.assignedTableLabel ?? ''}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const tournamentOptions = state.tournaments
    .map(
      (t) => `<option value="${esc(t.code)}">${esc(t.name)} (${esc(t.code)} · ${t.participantCount} org)</option>`
    )
    .join('');

  els.main.innerHTML = `
    ${kpiHtml}

    <div class="surface-card sup-toolbar-card">
      <div class="sup-toolbar-row">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          ${
            state.tournaments.length > 0
              ? `
              <select id="select-sup-tournament" style="width:auto; min-height:34px; padding:4px 10px; font-size:0.82rem;">
                ${tournamentOptions}
              </select>
              <button id="btn-sup-auto-assign" class="btn btn-primary btn-sm" type="button">
                Auto-Bagi P01–P20 ke Meja Turnamen
              </button>
            `
              : `<a href="/turnamen?key=${encodeURIComponent(state.authKey)}" class="btn btn-primary btn-sm">Buat Turnamen 50–100 Pemain →</a>`
          }
          <button id="btn-sup-export-csv" class="btn btn-secondary btn-sm" type="button">
            Unduh 20 Kode Pengawas (CSV)
          </button>
          <button id="btn-sup-copy-broadcast" class="btn btn-gold btn-sm" type="button">
            Salin Link Studio Broadcast
          </button>
        </div>

        <div class="td-toolbar" style="gap:6px;">
          <div class="td-filter-pills">
            ${[
              ['all', `Semua (${ov.seats.length})`],
              ['online', `Online (${ov.onlineCount})`],
              ['assigned', `Ada Room (${ov.seats.filter((s) => s.assignedRoomCode).length})`],
              ['offline', `Offline (${ov.seats.length - ov.onlineCount})`],
            ]
              .map(
                ([id, label]) => `
                <button type="button" class="btn btn-sm ${state.filter === id ? 'btn-primary' : 'btn-ghost'} btn-sup-filter" data-filter="${id}">
                  ${label}
                </button>
              `
              )
              .join('')}
          </div>
          <input
            id="input-sup-search"
            type="text"
            class="td-search-input"
            style="max-width:190px; min-height:32px;"
            placeholder="Cari P01 / nama / room..."
            value="${esc(state.search)}"
          />
        </div>
      </div>
    </div>

    <div class="sup-layout-split">
      <section aria-label="Daftar 20 Sisi Pengawas Resmi">
        <div class="sup-seats-grid">
          ${filteredSeats.map((seat) => renderHeadSeatCard(seat)).join('')}
        </div>
      </section>

      <aside class="sup-incidents-col">
        ${renderIncidentsPanel(ov, true)}
      </aside>
    </div>
  `;

  els.main.querySelector('#btn-sup-auto-assign')?.addEventListener('click', async () => {
    const sel = els.main.querySelector('#select-sup-tournament');
    const tournamentCode = sel ? sel.value : '';
    try {
      const res = await fetch('/api/supervisors/auto-assign', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-judge-key': state.authKey,
        },
        body: JSON.stringify({ tournamentCode }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error ?? 'Gagal membagi pengawas.', 'error');
        return;
      }
      state.overview = data.overview;
      showToast(
        `${data.assignedCount} kursi pengawas otomatis dihubungkan ke ${data.roundName}!`,
        'success'
      );
      renderDashboard();
    } catch {
      showToast('Gagal membagi tugas pengawas.', 'error');
    }
  });

  els.main.querySelector('#btn-sup-export-csv')?.addEventListener('click', () => {
    const url = `/api/supervisors/export.csv?key=${encodeURIComponent(state.authKey)}&origin=${encodeURIComponent(getPreferredOrigin())}`;
    window.open(url, '_blank');
  });

  els.main.querySelector('#btn-sup-copy-broadcast')?.addEventListener('click', async () => {
    await copyToClipboard(broadcastUrl);
    showToast('Link Studio Broadcast Zoom/YouTube disalin!', 'success');
  });

  els.main.querySelectorAll('.btn-sup-filter').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter = btn.getAttribute('data-filter') ?? 'all';
      renderDashboard();
    });
  });

  els.main.querySelector('#input-sup-search')?.addEventListener('input', (e) => {
    state.search = e.target.value;
    renderDashboard();
    const input = els.main.querySelector('#input-sup-search');
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  });

  els.main.querySelectorAll('.btn-copy-seat-link').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const url = btn.getAttribute('data-url') ?? '';
      const seatId = btn.getAttribute('data-seat') ?? '';
      await copyToClipboard(url);
      showToast(`Link 1-klik ${seatId} disalin!`, 'success');
    });
  });

  els.main.querySelectorAll('.btn-rotate-seat').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const seatId = btn.getAttribute('data-seat') ?? '';
      await patchSeat(seatId, { rotateCode: true }, `Kode akses ${seatId} direset.`);
    });
  });

  els.main.querySelectorAll('.btn-edit-seat').forEach((btn) => {
    btn.addEventListener('click', () => {
      const seatId = btn.getAttribute('data-seat') ?? '';
      state.editingSeatId = state.editingSeatId === seatId ? null : seatId;
      renderDashboard();
    });
  });

  els.main.querySelectorAll('.form-edit-seat').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const seatId = form.getAttribute('data-seat') ?? '';
      const label = form.querySelector('.in-seat-label')?.value ?? '';
      const roomCode = form.querySelector('.in-seat-room')?.value ?? '';
      state.editingSeatId = null;
      await patchSeat(
        seatId,
        { label, assignedRoomCode: roomCode.trim() || null },
        `Pengaturan ${seatId} disimpan.`
      );
    });
  });

  bindIncidentEvents(ov);
}

function renderHeadSeatCard(seat) {
  const { consoleUrl, auditUrl } = buildSeatLinks(seat);
  const mismatch =
    seat.online &&
    seat.assignedRoomCode &&
    seat.watchingRoomCode &&
    seat.watchingRoomCode !== seat.assignedRoomCode;
  const isEditing = state.editingSeatId === seat.seatId;

  return `
    <article class="surface-card sup-seat-card ${seat.online ? 'is-online' : ''} ${mismatch ? 'is-mismatch' : ''}" data-seat-id="${esc(seat.seatId)}">
      <div class="sup-seat-head">
        <div style="display:flex; align-items:center; gap:7px; min-width:0;">
          <span class="sup-seat-badge">${esc(seat.seatId)}</span>
          <div style="min-width:0;">
            <div class="sup-seat-name">${esc(seat.label)}</div>
            <div class="sup-seat-table">${esc(seat.assignedTableLabel ?? `Meja ${seat.assignedTableIndex}`)}</div>
          </div>
        </div>
        <span class="tag ${seat.online ? 'tag-emerald' : ''}">
          ${seat.online ? '● Online' : 'Offline'}
        </span>
      </div>

      <div class="sup-seat-meta">
        <div class="sup-meta-row">
          <span class="muted-text">Room Tugas:</span>
          <strong>${seat.assignedRoomCode ? esc(seat.assignedRoomCode) : '—'}</strong>
        </div>
        <div class="sup-meta-row">
          <span class="muted-text">Memantau:</span>
          <strong>${seat.watchingRoomCode ? esc(seat.watchingRoomCode) : seat.online ? 'Konsol Utama' : '—'}</strong>
        </div>
        <div class="sup-meta-row">
          <span class="muted-text">Kode Akses:</span>
          <code class="sup-code-pill">${esc(seat.accessCode ?? '••••')}</code>
        </div>
      </div>

      ${
        mismatch
          ? `<div class="sup-mismatch-warn">⚠ Pengawas sedang membuka room ${esc(seat.watchingRoomCode)}, bukan ${esc(seat.assignedRoomCode)}!</div>`
          : ''
      }

      ${
        isEditing
          ? `
          <form class="form-edit-seat" data-seat="${esc(seat.seatId)}" style="display:flex; flex-direction:column; gap:6px; padding-top:6px; border-top:1px dashed var(--border-subtle);">
            <input class="in-seat-label" type="text" maxlength="36" value="${esc(seat.label)}" placeholder="Nama Pengawas" style="min-height:32px; font-size:0.8rem;" />
            <input class="in-seat-room mono-input uppercase-input" type="text" maxlength="8" value="${esc(seat.assignedRoomCode ?? '')}" placeholder="Kode Room (opsional)" style="min-height:32px; font-size:0.8rem;" />
            <div style="display:flex; gap:5px;">
              <button type="submit" class="btn btn-primary btn-sm" style="flex:1;">Simpan</button>
              <button type="button" class="btn btn-ghost btn-sm btn-edit-seat" data-seat="${esc(seat.seatId)}">Batal</button>
            </div>
          </form>
        `
          : `
          <div class="sup-seat-actions">
            <button type="button" class="btn btn-primary btn-sm btn-copy-seat-link" data-seat="${esc(seat.seatId)}" data-url="${esc(consoleUrl)}">
              Salin Link
            </button>
            <a href="${esc(auditUrl)}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">
              Audit ↗
            </a>
            <button type="button" class="btn btn-ghost btn-sm btn-edit-seat" data-seat="${esc(seat.seatId)}">
              Edit
            </button>
            <button type="button" class="btn btn-ghost btn-sm btn-rotate-seat" data-seat="${esc(seat.seatId)}" title="Buat ulang kode akses pengawas ini">
              Reset
            </button>
          </div>
        `
      }
    </article>
  `;
}

function renderIndividualSupervisorMain(ov, kpiHtml) {
  const mySeat = ov.seats.find((s) => s.seatId === ov.viewerSeatId) ?? ov.seats[0];
  const { auditUrl } = buildSeatLinks(mySeat);

  els.main.innerHTML = `
    ${kpiHtml}

    <div class="sup-layout-split">
      <section class="surface-card stage-card" style="display:flex; flex-direction:column; gap:14px;">
        <div class="stage-header" style="margin-bottom:0;">
          <div>
            <p class="eyebrow" style="margin-bottom:4px;">Kartu Tugas Pengawas Resmi · ${esc(mySeat.seatId)}</p>
            <h2>${esc(mySeat.label)} — ${esc(mySeat.assignedTableLabel ?? `Meja ${mySeat.assignedTableIndex}`)}</h2>
          </div>
          <span class="tag tag-emerald">● Terverifikasi Resmi</span>
        </div>

        <div class="modal-section" style="margin-bottom:0; display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap;">
          <div>
            <div style="font-size:0.78rem; color:var(--ink-muted);">ROOM TUGAS SAAT INI</div>
            <div style="font-family:var(--font-mono); font-size:1.55rem; font-weight:700; color:var(--emerald-dark);">
              ${mySeat.assignedRoomCode ? esc(mySeat.assignedRoomCode) : 'Menunggu Panitia Membuka Room'}
            </div>
            <div class="muted-text" style="font-size:0.8rem;">
              Kode Aksesmu: <code>${esc(mySeat.accessCode ?? '—')}</code> · Jangan dibagikan ke peserta!
            </div>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <a href="${esc(auditUrl)}" class="btn btn-primary">
              Buka Panel Audit Meja Tugas →
            </a>
            <a href="/turnamen?key=${encodeURIComponent(state.authKey)}" class="btn btn-secondary">
              Lihat Full Dashboard Turnamen
            </a>
          </div>
        </div>

        <div>
          <h3 style="font-size:0.95rem; margin-bottom:8px;">Daftar 20 Meja &amp; Status Pengawas</h3>
          <div class="sup-mini-grid">
            ${ov.seats
              .map(
                (s) => `
                <div class="sup-mini-item ${s.seatId === mySeat.seatId ? 'is-mine' : ''}">
                  <span class="sup-seat-badge">${esc(s.seatId)}</span>
                  <div style="min-width:0; flex:1;">
                    <div style="font-weight:700; font-size:0.78rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(s.label)}</div>
                    <div style="font-size:0.7rem; color:var(--ink-muted);">Room: ${esc(s.assignedRoomCode ?? '—')}</div>
                  </div>
                  <span class="tag ${s.online ? 'tag-emerald' : ''}" style="font-size:0.65rem;">${s.online ? 'Online' : 'Offline'}</span>
                </div>
              `
              )
              .join('')}
          </div>
        </div>
      </section>

      <aside class="sup-incidents-col">
        ${renderIncidentsPanel(ov, false, mySeat)}
      </aside>
    </div>
  `;

  bindIncidentEvents(ov, mySeat);
}

function renderIncidentsPanel(ov, isHead, mySeat = null) {
  const quickPresets = [
    'HP peserta terputus / butuh jeda timer sementara',
    'Verifikasi aturan kartu aksi / sengketa di meja',
    'Sinyal Wi-Fi meja melambat, butuh pindah AP terdekat',
  ];

  return `
    <section class="surface-card players-panel">
      <div class="panel-title-row">
        <h3>Laporan Insiden Meja</h3>
        <span class="tag ${ov.telemetry.unresolvedIncidents > 0 ? 'tag-red' : 'tag-emerald'}">
          ${ov.telemetry.unresolvedIncidents} Aktif
        </span>
      </div>

      <form id="form-sup-incident" style="display:flex; flex-direction:column; gap:7px; margin-bottom:12px;">
        <div style="display:flex; gap:6px;">
          <select id="in-inc-severity" style="width:120px; min-height:34px; padding:4px 8px; font-size:0.79rem;">
            <option value="warning">Peringatan</option>
            <option value="urgent">Darurat!</option>
            <option value="info">Info</option>
          </select>
          <input
            id="in-inc-room"
            type="text"
            maxlength="8"
            class="mono-input uppercase-input"
            style="flex:1; min-height:34px; font-size:0.79rem;"
            placeholder="Room (opsional)"
            value="${esc(mySeat?.assignedRoomCode ?? '')}"
          />
        </div>
        <input
          id="in-inc-msg"
          type="text"
          maxlength="240"
          style="min-height:36px; font-size:0.82rem;"
          placeholder="${isHead ? 'Catat pengumuman / kendala meja...' : 'Laporkan kendala ke Panitia Pusat...'}"
        />
        <div style="display:flex; gap:4px; flex-wrap:wrap;">
          ${quickPresets
            .map(
              (text) => `
              <button type="button" class="btn btn-ghost btn-sm btn-inc-preset" data-msg="${esc(text)}" style="min-height:24px; padding:2px 7px; font-size:0.68rem;">
                + ${esc(text.slice(0, 28))}…
              </button>
            `
            )
            .join('')}
        </div>
        <button type="submit" class="btn btn-danger btn-sm btn-full">
          🚩 Kirim Laporan Insiden
        </button>
      </form>

      <div class="log-list" style="max-height:360px;">
        ${
          ov.incidents.length > 0
            ? ov.incidents
                .map(
                  (inc) => `
                  <div class="log-entry ${inc.resolved ? '' : inc.severity === 'urgent' ? 'tone-bad' : inc.severity === 'warning' ? 'tone-warn' : 'tone-good'}" style="${inc.resolved ? 'opacity:0.6;' : ''}">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:3px;">
                      <span style="font-weight:700; font-size:0.75rem;">
                        ${esc(inc.seatId)} · ${esc(inc.reporterLabel)}${inc.roomCode ? ` · Room ${esc(inc.roomCode)}` : ''}
                      </span>
                      <span style="font-size:0.68rem; color:var(--ink-muted); font-family:var(--font-mono);">
                        ${formatTimeShort(inc.createdAt)}
                      </span>
                    </div>
                    <div style="font-size:0.8rem;">${esc(inc.message)}</div>
                    <div style="margin-top:5px; display:flex; justify-content:space-between; align-items:center;">
                      <span class="tag ${inc.resolved ? 'tag-emerald' : inc.severity === 'urgent' ? 'tag-red' : 'tag-gold'}" style="font-size:0.65rem;">
                        ${inc.resolved ? `Selesai (${esc(inc.resolvedBy ?? '-')})` : inc.severity === 'urgent' ? 'DARURAT' : 'AKTIF'}
                      </span>
                      ${
                        !inc.resolved
                          ? `<button type="button" class="btn btn-ghost btn-sm btn-resolve-inc" data-inc="${esc(inc.id)}" style="min-height:24px; padding:1px 8px; font-size:0.7rem;">Tandai Selesai ✓</button>`
                          : ''
                      }
                    </div>
                  </div>
                `
                )
                .join('')
            : '<p class="muted-text" style="font-size:0.8rem;">Belum ada laporan insiden. Semua meja aman terkendali.</p>'
        }
      </div>
    </section>
  `;
}

function bindIncidentEvents(ov, mySeat = null) {
  els.main.querySelectorAll('.btn-inc-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = els.main.querySelector('#in-inc-msg');
      if (input) {
        input.value = btn.getAttribute('data-msg') ?? '';
        input.focus();
      }
    });
  });

  els.main.querySelector('#form-sup-incident')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const msgEl = els.main.querySelector('#in-inc-msg');
    const sevEl = els.main.querySelector('#in-inc-severity');
    const roomEl = els.main.querySelector('#in-inc-room');
    const message = msgEl?.value?.trim() ?? '';
    if (!message) {
      showToast('Isi pesan laporan terlebih dahulu.', 'error');
      return;
    }
    try {
      const res = await fetch('/api/supervisors/incidents', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-judge-key': state.authKey,
        },
        body: JSON.stringify({
          message,
          severity: sevEl?.value ?? 'warning',
          roomCode: roomEl?.value?.trim() || mySeat?.assignedRoomCode || null,
          tableIndex: mySeat?.assignedTableIndex ?? null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        showToast(data.error ?? 'Gagal mengirim laporan.', 'error');
        return;
      }
      if (msgEl) msgEl.value = '';
      showToast('Laporan insiden terkirim ke Panitia Pusat!', 'success');
      await authenticateWithKey(state.authKey, true);
    } catch {
      showToast('Gagal mengirim laporan insiden.', 'error');
    }
  });

  els.main.querySelectorAll('.btn-resolve-inc').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const incId = btn.getAttribute('data-inc') ?? '';
      try {
        const res = await fetch(`/api/supervisors/incidents/${encodeURIComponent(incId)}/resolve`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-judge-key': state.authKey,
          },
          body: '{}',
        });
        if (res.ok) {
          showToast('Insiden ditandai selesai.', 'success');
          await authenticateWithKey(state.authKey, true);
        }
      } catch {
        showToast('Gagal menyelesaikan insiden.', 'error');
      }
    });
  });
}

async function patchSeat(seatId, patch, successMsg) {
  try {
    const res = await fetch(`/api/supervisors/${encodeURIComponent(seatId)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-judge-key': state.authKey,
      },
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    if (!res.ok) {
      showToast(data.error ?? 'Gagal mengubah kursi pengawas.', 'error');
      return;
    }
    showToast(successMsg, 'success');
    await authenticateWithKey(state.authKey, true);
  } catch {
    showToast('Gagal memperbarui kursi pengawas.', 'error');
  }
}

async function init() {
  await fetchPublicInfo();
  connectWs();

  els.btnLogin?.addEventListener('click', () => {
    authenticateWithKey(els.inputKey?.value ?? '');
  });
  els.inputKey?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') authenticateWithKey(els.inputKey.value);
  });

  const params = new URLSearchParams(window.location.search);
  const urlKey = params.get('code') || params.get('key') || '';
  const savedKey = sessionStorage.getItem(STORAGE_SUP_KEY) || '';
  const initialKey = urlKey || savedKey;

  if (initialKey) {
    if (els.inputKey) els.inputKey.value = initialKey;
    await authenticateWithKey(initialKey, !urlKey);
  }

  // Refresh telemetri periodik tiap 8 detik
  setInterval(async () => {
    if (!state.authKey) {
      await fetchPublicInfo();
    }
  }, 8000);
}

init();
