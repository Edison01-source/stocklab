import {
  bindEconomyPlaybackControls,
  renderEconomySequentialBodyHtml,
} from './actions.js';
import { renderPriceBoard } from './board.js';
import {
  getEconomyBoardOverride,
  syncEconomyPlayback,
} from './economyPlayback.js';
import {
  ACTION_CARD_ART_URLS,
  TROPHY_ICON_URL,
  getSectorIconImg,
  processGameStateFx,
} from './fx.js';
import {
  formatShortPhase,
  updateLiveTimerElements,
} from './tournamentDashboard.js';
import {
  ASSET_COLORS,
  ASSET_NAMES,
  ASSET_SHORT,
  PHASE_LABELS,
  copyToClipboard,
  esc,
  getAssetPrice,
  showToast,
} from './utils.js';

const ASSET_KEYS = ['keuangan', 'konsumer', 'agrikultur', 'tambang', 'reksadana'];
const TABLES_PER_PAGE = 6;
const AUTO_ROTATE_MS = 8000;

const bc = {
  scene: 'overview', // 'overview' | 'spotlight' | 'overlay'
  bg: 'studio', // 'studio' | 'light' | 'chroma' | 'transparent'
  showHud: true,
  autoRotate: true,
  pageIndex: 0,
  tournaments: [],
  rooms: [],
  selectedTournamentCode: '',
  selectedRoomCode: '',
  tournament: null,
  roomState: null,
  metadata: null,
  telemetry: null,
  ws: null,
  wsOpen: false,
  reconnectTimer: null,
  rotateTimer: null,
  clockTimer: null,
};

const els = {
  directorBar: document.getElementById('bc-director-bar'),
  stage: document.getElementById('bc-stage'),
  ticker: document.getElementById('bc-ticker'),
};

function applyThemeClasses() {
  document.body.className = `bc-body bc-theme-${bc.bg} bc-scene-${bc.scene} ${bc.showHud ? '' : 'bc-hud-hidden'}`;
}

function sendWs(type, payload = {}) {
  if (!bc.ws || !bc.wsOpen) return false;
  bc.ws.send(JSON.stringify({ type, payload }));
  return true;
}

function syncSubscriptions() {
  if (!bc.wsOpen) return;
  sendWs('register_broadcast');
  if (bc.selectedTournamentCode) {
    // STRICTLY PUBLIC: never pass judgeKey so secret cash coins are NEVER sent to Broadcast!
    sendWs('watch_tournament', { tournamentCode: bc.selectedTournamentCode });
  }
  if (bc.selectedRoomCode) {
    sendWs('watch_room', { roomCode: bc.selectedRoomCode, judgeKey: '' });
  }
}

function connectWs() {
  if (bc.reconnectTimer) {
    clearTimeout(bc.reconnectTimer);
    bc.reconnectTimer = null;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${window.location.host}/ws`);
  bc.ws = ws;

  ws.addEventListener('open', () => {
    bc.wsOpen = true;
    syncSubscriptions();
    renderAll();
  });

  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'tournament_update' && msg.tournament) {
      bc.tournament = msg.tournament;
      ensureDefaultRoomFromTournament();
      renderAll();
    } else if (msg.type === 'state_update' && msg.state) {
      const prev = bc.roomState;
      processGameStateFx(prev, msg.state);
      bc.roomState = msg.state;
      syncEconomyPlayback(() => bc.roomState, renderAll);
      renderAll();
    } else if (msg.type === 'broadcast_registered' && msg.telemetry) {
      bc.telemetry = msg.telemetry;
      renderAll();
    } else if (msg.type === 'room_closed') {
      bc.roomState = null;
      renderAll();
    }
  });

  ws.addEventListener('close', () => {
    bc.wsOpen = false;
    renderDirectorBar();
    bc.reconnectTimer = setTimeout(connectWs, 2000);
  });
}

function ensureDefaultRoomFromTournament() {
  if (bc.selectedRoomCode) return;
  const round = bc.tournament?.rounds?.[bc.tournament.currentRoundIndex];
  const activeTable =
    round?.tables?.find((t) => t.roomCode && t.status === 'playing') ??
    round?.tables?.find((t) => t.roomCode);
  if (activeTable?.roomCode) {
    bc.selectedRoomCode = activeTable.roomCode;
    if (bc.wsOpen) {
      sendWs('watch_room', { roomCode: bc.selectedRoomCode, judgeKey: '' });
    }
  }
}

async function refreshDirectory() {
  try {
    const [metaRes, tRes, rRes, telRes] = await Promise.all([
      bc.metadata ? Promise.resolve(null) : fetch('/api/metadata'),
      fetch('/api/tournaments'),
      fetch('/api/rooms'),
      fetch('/api/telemetry'),
    ]);
    if (metaRes && metaRes.ok) bc.metadata = await metaRes.json();
    if (tRes.ok) {
      const data = await tRes.json();
      bc.tournaments = data.tournaments ?? [];
      if (!bc.selectedTournamentCode && bc.tournaments.length > 0) {
        bc.selectedTournamentCode = bc.tournaments[0].code;
        await fetchTournamentPublic(bc.selectedTournamentCode);
        if (bc.wsOpen) {
          sendWs('watch_tournament', { tournamentCode: bc.selectedTournamentCode });
        }
      }
    }
    if (rRes.ok) {
      const data = await rRes.json();
      bc.rooms = data.rooms ?? [];
      if (!bc.selectedRoomCode && bc.rooms.length > 0) {
        bc.selectedRoomCode = bc.rooms[0].roomCode;
        if (bc.wsOpen) {
          sendWs('watch_room', { roomCode: bc.selectedRoomCode, judgeKey: '' });
        }
      }
    }
    if (telRes.ok) {
      const data = await telRes.json();
      bc.telemetry = data.telemetry;
    }
    renderAll();
  } catch {
    // Abaikan sementara
  }
}

async function fetchTournamentPublic(code) {
  if (!code) return;
  try {
    const res = await fetch(`/api/tournaments/${encodeURIComponent(code)}`);
    if (res.ok) {
      const data = await res.json();
      bc.tournament = data.tournament;
      ensureDefaultRoomFromTournament();
    }
  } catch {
    // Abaikan
  }
}

function buildObsUrl(includeHud = false) {
  const url = new URL(`${window.location.origin}/broadcast`);
  url.searchParams.set('scene', bc.scene);
  url.searchParams.set('bg', bc.bg);
  if (bc.selectedTournamentCode) {
    url.searchParams.set('tournament', bc.selectedTournamentCode);
  }
  if (bc.selectedRoomCode) {
    url.searchParams.set('room', bc.selectedRoomCode);
  }
  if (!includeHud) {
    url.searchParams.set('hud', '0');
  }
  return url.toString();
}

function renderDirectorBar() {
  if (!els.directorBar) return;
  if (!bc.showHud) {
    els.directorBar.innerHTML = `
      <button id="btn-bc-show-hud" type="button" class="bc-hud-peek-btn" title="Tampilkan Kontrol Sutradara (Tekan H)">
        Kontrol Studio (H)
      </button>
    `;
    els.directorBar.querySelector('#btn-bc-show-hud')?.addEventListener('click', () => {
      bc.showHud = true;
      applyThemeClasses();
      renderDirectorBar();
    });
    return;
  }

  const tourneyOpts = [
    `<option value="">— Tanpa Turnamen —</option>`,
    ...bc.tournaments.map(
      (t) => `<option value="${esc(t.code)}" ${bc.selectedTournamentCode === t.code ? 'selected' : ''}>${esc(t.name)} (${esc(t.code)})</option>`
    ),
  ].join('');

  const roomCodes = new Set();
  const roomChoices = [];
  const activeRound = bc.tournament?.rounds?.[bc.tournament.currentRoundIndex];
  if (activeRound) {
    for (const tbl of activeRound.tables) {
      if (tbl.roomCode && !roomCodes.has(tbl.roomCode)) {
        roomCodes.add(tbl.roomCode);
        roomChoices.push({
          code: tbl.roomCode,
          label: `${tbl.label || `Meja ${tbl.tableNumber}`} · ${tbl.roomCode} (${formatShortPhase(tbl.livePhase)})`,
        });
      }
    }
  }
  for (const r of bc.rooms) {
    if (!roomCodes.has(r.roomCode)) {
      roomCodes.add(r.roomCode);
      roomChoices.push({
        code: r.roomCode,
        label: `Room ${r.roomCode} (${r.playerCount} org · M${r.week})`,
      });
    }
  }

  const roomOpts = [
    `<option value="">— Pilih Meja Sorotan —</option>`,
    ...roomChoices.map(
      (rc) => `<option value="${esc(rc.code)}" ${bc.selectedRoomCode === rc.code ? 'selected' : ''}>${esc(rc.label)}</option>`
    ),
  ].join('');

  els.directorBar.innerHTML = `
    <div class="bc-dir-group">
      <span class="bc-live-pill ${bc.wsOpen ? 'is-live' : ''}">
        <span class="bc-live-dot"></span> ${bc.wsOpen ? 'LIVE · PUBLIK AMAN' : 'RECONNECTING'}
      </span>
      <div class="bc-seg">
        <button type="button" class="bc-seg-btn ${bc.scene === 'overview' ? 'is-active' : ''}" data-scene="overview">[1] Turnamen</button>
        <button type="button" class="bc-seg-btn ${bc.scene === 'spotlight' ? 'is-active' : ''}" data-scene="spotlight">[2] Sorotan Meja</button>
        <button type="button" class="bc-seg-btn ${bc.scene === 'overlay' ? 'is-active' : ''}" data-scene="overlay">[3] Overlay OBS</button>
      </div>
    </div>

    <div class="bc-dir-group">
      <select id="sel-bc-tourney" class="bc-select" title="Turnamen aktif">${tourneyOpts}</select>
      <select id="sel-bc-room" class="bc-select" title="Meja untuk Scene 2 Sorotan">${roomOpts}</select>
      <select id="sel-bc-bg" class="bc-select" title="Tema latar Zoom / OBS">
        <option value="studio" ${bc.bg === 'studio' ? 'selected' : ''}>Tema: Studio Gelap</option>
        <option value="light" ${bc.bg === 'light' ? 'selected' : ''}>Tema: Terang Meja</option>
        <option value="chroma" ${bc.bg === 'chroma' ? 'selected' : ''}>OBS Chroma Hijau</option>
        <option value="transparent" ${bc.bg === 'transparent' ? 'selected' : ''}>OBS Transparan</option>
      </select>
    </div>

    <div class="bc-dir-group">
      <button id="btn-bc-rotate" type="button" class="btn btn-sm ${bc.autoRotate ? 'btn-primary' : 'btn-ghost'}">
        ${bc.autoRotate ? 'Auto-Putar: ON' : 'Auto-Putar: OFF'}
      </button>
      <button id="btn-bc-copy-obs" type="button" class="btn btn-gold btn-sm">
        Salin Link OBS (Tanpa HUD)
      </button>
      <button id="btn-bc-hide-hud" type="button" class="btn btn-secondary btn-sm" title="Sembunyikan toolbar sebelum Share Screen Zoom / OBS (tekan H untuk munculkan lagi)">
        Sembunyikan HUD (H)
      </button>
    </div>
  `;

  els.directorBar.querySelectorAll('[data-scene]').forEach((btn) => {
    btn.addEventListener('click', () => {
      bc.scene = btn.getAttribute('data-scene') ?? 'overview';
      applyThemeClasses();
      renderAll();
    });
  });

  els.directorBar.querySelector('#sel-bc-tourney')?.addEventListener('change', async (e) => {
    bc.selectedTournamentCode = e.target.value;
    bc.tournament = null;
    bc.pageIndex = 0;
    if (bc.selectedTournamentCode) {
      await fetchTournamentPublic(bc.selectedTournamentCode);
      sendWs('watch_tournament', { tournamentCode: bc.selectedTournamentCode });
    }
    renderAll();
  });

  els.directorBar.querySelector('#sel-bc-room')?.addEventListener('change', (e) => {
    bc.selectedRoomCode = e.target.value;
    bc.roomState = null;
    if (bc.selectedRoomCode) {
      sendWs('watch_room', { roomCode: bc.selectedRoomCode, judgeKey: '' });
    }
    renderAll();
  });

  els.directorBar.querySelector('#sel-bc-bg')?.addEventListener('change', (e) => {
    bc.bg = e.target.value;
    applyThemeClasses();
  });

  els.directorBar.querySelector('#btn-bc-rotate')?.addEventListener('click', () => {
    bc.autoRotate = !bc.autoRotate;
    renderDirectorBar();
  });

  els.directorBar.querySelector('#btn-bc-copy-obs')?.addEventListener('click', async () => {
    await copyToClipboard(buildObsUrl(false));
    showToast('Link OBS / Browser Source (tanpa HUD) disalin!', 'success');
  });

  els.directorBar.querySelector('#btn-bc-hide-hud')?.addEventListener('click', () => {
    bc.showHud = false;
    applyThemeClasses();
    renderDirectorBar();
  });
}

function renderBroadcastHeader(title, subtitle, badgesHtml = '') {
  const clockStr = new Date().toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  return `
    <header class="bc-header">
      <div class="bc-brand">
        <div class="bc-emblem">SL</div>
        <div>
          <div class="bc-eyebrow">SIARAN LANGSUNG PERLOMBAAN · KOIN PESERTA TERLINDUNGI</div>
          <h1 class="bc-title">${esc(title)}</h1>
          <div class="bc-subtitle">${esc(subtitle)}</div>
        </div>
      </div>
      <div class="bc-header-right">
        ${badgesHtml}
        <div class="bc-clock" id="bc-live-clock">${clockStr}</div>
      </div>
    </header>
  `;
}

function renderOverviewScene() {
  const t = bc.tournament;
  if (!t) {
    // Fallback jika belum ada turnamen: tampilkan daftar semua room aktif
    const activeRooms = bc.rooms;
    els.stage.innerHTML = `
      ${renderBroadcastHeader(
        'STOCKLAB LIVE ARENA',
        activeRooms.length > 0
          ? `${activeRooms.length} Meja Aktif di Jaringan Lokal`
          : 'Menunggu Panitia Membuka Turnamen atau Meja Pertandingan',
        `<span class="bc-stat-pill">Pemain Online: ${bc.telemetry?.connectedPlayers ?? 0}</span>`
      )}
      <div class="bc-empty-studio">
        ${
          activeRooms.length > 0
            ? `
            <div class="bc-tables-grid">
              ${activeRooms
                .map(
                  (r) => `
                  <button type="button" class="bc-table-card bc-pick-room-btn" data-room="${esc(r.roomCode)}">
                    <div class="bc-table-head">
                      <strong>Room ${esc(r.roomCode)}</strong>
                      <span class="bc-badge-phase">M${r.week}/${r.maxWeeks} · ${esc(formatShortPhase(r.phase))}</span>
                    </div>
                    <div class="bc-table-players-plain">
                      ${r.playerNames.map((n) => `<span class="bc-name-chip">${esc(n)}</span>`).join('')}
                    </div>
                    <div class="bc-table-foot">Klik untuk sorot meja ini di Scene 2 →</div>
                  </button>
                `
                )
                .join('')}
            </div>
          `
            : `
            <div class="bc-standby-card">
              <h2>Siap Disiarkan ke Zoom &amp; YouTube Live</h2>
              <p>Buat turnamen 50–100 pemain di <strong>/turnamen</strong> atau buka room di halaman utama, maka layar broadcast ini akan otomatis menampilkan semua meja dan klasemen secara real-time tanpa membocorkan koin rahasia peserta.</p>
            </div>
          `
        }
      </div>
    `;

    els.stage.querySelectorAll('.bc-pick-room-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        bc.selectedRoomCode = btn.getAttribute('data-room') ?? '';
        bc.scene = 'spotlight';
        applyThemeClasses();
        sendWs('watch_room', { roomCode: bc.selectedRoomCode, judgeKey: '' });
        renderAll();
      });
    });
    return;
  }

  const round = t.rounds[t.currentRoundIndex] ?? t.rounds[0];
  const tables = round?.tables ?? [];
  const totalPages = Math.max(1, Math.ceil(tables.length / TABLES_PER_PAGE));
  if (bc.pageIndex >= totalPages) bc.pageIndex = 0;
  const start = bc.pageIndex * TABLES_PER_PAGE;
  const visibleTables = tables.slice(start, start + TABLES_PER_PAGE);
  const leaderboard = (round?.liveLeaderboard ?? t.liveLeaderboard ?? []).slice(0, 10);
  const stats = round?.dashboardStats ?? t.dashboardStats;

  const badges = `
    <span class="bc-stat-pill">${esc(round?.name ?? 'Turnamen')}</span>
    <span class="bc-stat-pill">${t.participants.length} Peserta</span>
    <span class="bc-stat-pill">${stats?.playingTables ?? 0}/${tables.length} Meja Main</span>
    <span class="bc-stat-pill is-gold">Selesai: ${stats?.finishedTables ?? 0}/${tables.length}</span>
  `;

  els.stage.innerHTML = `
    ${renderBroadcastHeader(
      t.name,
      `Kode Turnamen: ${t.code} · Mode Publik Anti-Cheat (Koin Tunai Dirahasiakan Selama Bermain)`,
      badges
    )}

    <div class="bc-overview-grid">
      <section class="bc-panel">
        <div class="bc-panel-head">
          <h2>Pantauan Meja Live (${tables.length} Meja)</h2>
          <div class="bc-page-controls">
            <span class="bc-page-label">Halaman ${bc.pageIndex + 1}/${totalPages}</span>
            ${
              totalPages > 1
                ? Array.from({ length: totalPages }, (_, idx) => `
                    <button type="button" class="bc-page-dot ${idx === bc.pageIndex ? 'is-active' : ''}" data-page="${idx}" aria-label="Halaman ${idx + 1}"></button>
                  `).join('')
                : ''
            }
          </div>
        </div>

        <div class="bc-tables-grid">
          ${visibleTables.map((tbl) => renderBroadcastTableCard(tbl)).join('')}
        </div>
      </section>

      <aside class="bc-panel bc-lb-panel">
        <div class="bc-panel-head">
          <h2 style="display:flex; align-items:center; gap:7px;">
            <img src="${TROPHY_ICON_URL}" alt="" width="18" height="18" />
            <span>Top 10 Klasemen Live</span>
          </h2>
          <span class="bc-badge-phase">Portofolio Publik</span>
        </div>

        <div class="bc-lb-list">
          ${
            leaderboard.length > 0
              ? leaderboard
                  .map((row) => {
                    const rankCls =
                      row.overallRank <= 3 ? `is-top-${row.overallRank}` : '';
                    const metricText =
                      row.metricMode === 'final' && typeof row.score === 'number'
                        ? `${row.score} Koin`
                        : row.metricMode === 'public_portfolio'
                        ? `Saham ${row.portfolioValue}`
                        : 'Menunggu';
                    const qualTag = row.qualified
                      ? `<span class="bc-qual-pill is-in">${row.qualificationReason === 'wildcard' ? 'WILDCARD' : 'LOLOS'}</span>`
                      : row.projectedQualified
                      ? `<span class="bc-qual-pill is-proj">PROYEKSI</span>`
                      : '';
                    return `
                      <div class="bc-lb-row ${rankCls}">
                        <span class="bc-lb-rank">#${row.overallRank}</span>
                        <div class="bc-lb-info">
                          <div class="bc-lb-name">${esc(row.playerName)}</div>
                          <div class="bc-lb-sub">${esc(row.tableLabel || 'Meja')} · ${row.totalShares} lbr ${qualTag}</div>
                        </div>
                        <div class="bc-lb-score">${esc(metricText)}</div>
                      </div>
                    `;
                  })
                  .join('')
              : '<div class="bc-empty-note">Menunggu meja mulai bermain...</div>'
          }
        </div>
      </aside>
    </div>
  `;

  els.stage.querySelectorAll('[data-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      bc.pageIndex = Number(btn.getAttribute('data-page') ?? 0);
      renderOverviewScene();
    });
  });

  els.stage.querySelectorAll('.bc-table-card[data-room]').forEach((card) => {
    card.addEventListener('click', () => {
      const code = card.getAttribute('data-room');
      if (!code) return;
      bc.selectedRoomCode = code;
      bc.scene = 'spotlight';
      applyThemeClasses();
      sendWs('watch_room', { roomCode: code, judgeKey: '' });
      renderAll();
    });
  });
}

function renderBroadcastTableCard(tbl) {
  const sectors = tbl.liveSectors ?? [];
  const players = tbl.livePlayers ?? [];
  const assignedPlayers = tbl.assignedPlayers ?? [];
  const statusLabel =
    tbl.status === 'finished'
      ? 'SELESAI'
      : tbl.status === 'playing'
      ? `M${tbl.liveWeek}/${tbl.liveMaxWeeks} · ${formatShortPhase(tbl.livePhase)}`
      : tbl.status === 'lobby'
      ? `LOBBY (${tbl.livePlayerCount}/${assignedPlayers.length})`
      : 'SIAP';

  return `
    <article class="bc-table-card is-status-${esc(tbl.status)}" ${tbl.roomCode ? `data-room="${esc(tbl.roomCode)}"` : ''} title="Klik untuk sorot meja ini">
      <div class="bc-table-head">
        <div>
          <strong>${esc(tbl.label || `Meja ${tbl.tableNumber}`)}</strong>
          ${tbl.roomCode ? `<span class="bc-room-tag">${esc(tbl.roomCode)}</span>` : ''}
        </div>
        <span class="bc-badge-phase is-${esc(tbl.status)}">${esc(statusLabel)}</span>
      </div>

      ${
        sectors.length > 0
          ? `
          <div class="bc-mini-prices">
            ${sectors
              .map(
                (s) => `
                <span class="bc-mini-price" style="border-color:${ASSET_COLORS[s.sector]};">
                  <span>${ASSET_SHORT[s.sector]}</span>
                  <strong>${s.price}</strong>
                </span>
              `
              )
              .join('')}
            <span class="bc-mini-price is-rks">
              <span>RKS</span>
              <strong>${tbl.liveReksadanaPrice ?? 5}</strong>
            </span>
          </div>
        `
          : ''
      }

      <div class="bc-table-roster">
        ${
          players.length > 0
            ? players
                .map((p) => {
                  const chips = ASSET_KEYS.filter((a) => (p.shares?.[a] ?? 0) > 0)
                    .map(
                      (a) =>
                        `<span class="share-chip" style="background:${ASSET_COLORS[a]}; font-size:0.62rem; padding:1px 4px;">${ASSET_SHORT[a]} ${p.shares[a]}</span>`
                    )
                    .join('');
                  const rightVal =
                    tbl.status === 'finished' && typeof p.liveNetWorth === 'number'
                      ? `<strong class="bc-final-pts">${p.liveNetWorth} Koin</strong>`
                      : chips || `<span class="bc-muted-zero">0 lbr</span>`;
                  return `
                    <div class="bc-roster-line">
                      <span class="bc-roster-name">${esc(p.playerName)}</span>
                      <span class="bc-roster-right">${rightVal}</span>
                    </div>
                  `;
                })
                .join('')
            : assignedPlayers
                .map(
                  (name) => `
                  <div class="bc-roster-line">
                    <span class="bc-roster-name">${esc(name)}</span>
                    <span class="bc-muted-zero">Menunggu</span>
                  </div>
                `
                )
                .join('')
        }
      </div>
    </article>
  `;
}

function renderSpotlightScene() {
  const st = bc.roomState;
  if (!st) {
    els.stage.innerHTML = `
      ${renderBroadcastHeader(
        'SOROTAN MEJA UTAMA',
        bc.selectedRoomCode
          ? `Menghubungkan ke Room ${bc.selectedRoomCode}...`
          : 'Pilih meja dari menu dropdown Sutradara di atas untuk menyorot pertandingan langsung.',
        `<span class="bc-stat-pill">Mode Publik Aman</span>`
      )}
      <div class="bc-standby-card">
        <h2>Belum Ada Meja yang Disorot</h2>
        <p>Pilih kode meja pada toolbar di atas (atau klik salah satu kartu meja pada <strong>Scene [1] Turnamen</strong>) untuk menampilkan papan harga, kartu bursa, dan eksekusi kartu ekonomi secara layar penuh.</p>
      </div>
    `;
    return;
  }

  const economyOverride = st.phase === 'economy' ? getEconomyBoardOverride(st) : null;
  const actionsMeta = bc.metadata?.actions ?? {};
  const orderedPlayers = [...st.players].sort((a, b) => a.turnRank - b.turnRank);

  els.stage.innerHTML = `
    ${renderBroadcastHeader(
      `MEJA SOROTAN · ROOM ${st.roomCode}`,
      `Minggu ${st.week}/${st.maxWeeks} · ${PHASE_LABELS[st.phase] ?? st.phase} · Koin Peserta Dirahasiakan`,
      `<span class="bc-stat-pill">Deck Bursa: ${st.marketDeckCount}</span><span class="bc-stat-pill">Deck Ekonomi: ${st.economyDeckCount}</span>`
    )}

    <div class="bc-spotlight-body">
      <section id="bc-spot-board" class="price-board is-compact" style="margin-bottom:10px;"></section>

      <div class="bc-spot-grid">
        <section id="bc-spot-center" class="bc-panel bc-spot-center"></section>

        <aside class="bc-panel bc-spot-side">
          <div class="bc-panel-head">
            <h2>Portofolio Pemain (Publik)</h2>
            <span class="bc-badge-phase">Urutan Giliran</span>
          </div>
          <div class="bc-spot-players">
            ${orderedPlayers
              .map((p) => {
                const isActive = st.phase === 'action' && st.activePlayerId === p.id;
                const chips = ASSET_KEYS.filter((a) => (p.shares?.[a] ?? 0) > 0)
                  .map(
                    (a) =>
                      `<span class="share-chip" style="background:${ASSET_COLORS[a]};">${ASSET_SHORT[a]} ${p.shares[a]}</span>`
                  )
                  .join('');
                return `
                  <div class="bc-spot-player ${isActive ? 'is-active' : ''}">
                    <div style="display:flex; align-items:center; gap:7px; min-width:0;">
                      <span class="bc-lb-rank">#${p.turnRank}</span>
                      <span class="bc-lb-name">${esc(p.name)}</span>
                      ${p.debts > 0 ? `<span class="tag tag-red" style="font-size:0.64rem;">Utang ${p.debts}</span>` : ''}
                    </div>
                    <div style="display:flex; gap:4px; flex-wrap:wrap; justify-content:flex-end;">
                      ${chips || '<span class="bc-muted-zero">0 saham</span>'}
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>

          <div class="bc-panel-head" style="margin-top:12px;">
            <h2>Sorotan Aksi Terbaru</h2>
          </div>
          <div class="bc-spot-logs">
            ${st.logs
              .slice(0, 7)
              .map(
                (entry) => `
                <div class="bc-spot-log tone-${esc(entry.tone)}">
                  ${entry.week > 0 ? `<span class="bc-log-wk">M${entry.week}</span>` : ''}
                  ${esc(entry.text)}
                </div>
              `
              )
              .join('')}
          </div>
        </aside>
      </div>
    </div>
  `;

  const boardEl = els.stage.querySelector('#bc-spot-board');
  if (boardEl) {
    renderPriceBoard(boardEl, st, { compact: true, economyOverride });
  }

  const centerEl = els.stage.querySelector('#bc-spot-center');
  if (!centerEl) return;

  if (st.phase === 'economy' && st.lastEconomySummary) {
    centerEl.innerHTML = `
      <div class="bc-panel-head">
        <h2>Fase 4 · Eksekusi Kartu Ekonomi Minggu ${st.lastEconomySummary.week}</h2>
        <span class="bc-badge-phase">1-per-1 Sesuai Prioritas</span>
      </div>
      <div class="bc-eco-light-surface">
        ${renderEconomySequentialBodyHtml(st, { viewerPlayerId: null })}
      </div>
    `;
    bindEconomyPlaybackControls(centerEl, () => bc.roomState, renderAll);
  } else if (st.phase === 'game_over' && st.finalStandings.length > 0) {
    centerEl.innerHTML = `
      <div class="bc-panel-head">
        <h2>Hasil Akhir Meja ${esc(st.roomCode)}</h2>
        <span class="bc-badge-phase is-finished">SELESAI</span>
      </div>
      <div class="bc-lb-list">
        ${st.finalStandings
          .map(
            (row) => `
            <div class="bc-lb-row ${row.rank <= 3 ? `is-top-${row.rank}` : ''}">
              <span class="bc-lb-rank">#${row.rank}</span>
              <div class="bc-lb-info">
                <div class="bc-lb-name">${esc(row.playerName)}</div>
                <div class="bc-lb-sub">Tunai ${row.cashCoins} · Saham +${row.portfolioValue}${row.debts > 0 ? ` · Utang -${row.debtPenalty}` : ''}</div>
              </div>
              <div class="bc-lb-score">${row.finalScore} Koin</div>
            </div>
          `
          )
          .join('')}
      </div>
    `;
  } else if (st.marketCards.length > 0) {
    const cols = st.marketCards.length >= 9 ? 5 : st.marketCards.length >= 7 ? 4 : 3;
    centerEl.innerHTML = `
      <div class="bc-panel-head">
        <h2>Meja Bursa Terbuka (${st.marketCards.length} Kartu)</h2>
        <span class="bc-badge-phase">${esc(PHASE_LABELS[st.phase] ?? st.phase)}</span>
      </div>
      <div class="market-cards-grid cols-${cols}">
        ${st.marketCards
          .map((card) => {
            const meta = actionsMeta[card.action] ?? { title: card.action, shortDesc: '' };
            const artUrl = ACTION_CARD_ART_URLS[card.action];
            return `
              <div class="market-card is-tabletop" style="cursor:default;">
                <div class="market-card-band" style="background:${ASSET_COLORS[card.sector]}">
                  <span style="display:inline-flex; align-items:center; gap:4px; min-width:0;">
                    ${getSectorIconImg(card.sector, 14, 'sector-header-icon')}
                    <span class="market-card-sector-name">${esc(ASSET_NAMES[card.sector])}</span>
                  </span>
                  <span class="market-card-price">Rp ${getAssetPrice(st, card.sector)}</span>
                </div>
                ${
                  artUrl
                    ? `<div class="market-card-art"><img src="${artUrl}" alt="${esc(meta.title)}" /></div>`
                    : ''
                }
                <div class="market-card-body">
                  <div class="market-card-action">${esc(meta.title)}</div>
                  <div class="market-card-desc">${esc(meta.shortDesc)}</div>
                </div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  } else {
    centerEl.innerHTML = `
      <div class="bc-standby-card">
        <h2>${esc(PHASE_LABELS[st.phase] ?? st.phase)}</h2>
        <p>Pemain sedang mengambil keputusan rahasia secara serentak...</p>
      </div>
    `;
  }
}

function renderOverlayScene() {
  const t = bc.tournament;
  const round = t?.rounds?.[t.currentRoundIndex];
  const top5 = (round?.liveLeaderboard ?? t?.liveLeaderboard ?? []).slice(0, 5);

  els.stage.innerHTML = `
    <div class="bc-overlay-canvas">
      <div class="bc-overlay-topleft">
        <div class="bc-bug-pill">
          <span class="bc-live-dot"></span>
          <strong>${esc(t?.name ?? 'STOCKLAB LIVE')}</strong>
          <span>${esc(round?.name ?? (bc.roomState ? `Room ${bc.roomState.roomCode} · M${bc.roomState.week}` : 'Siaran Langsung'))}</span>
        </div>
      </div>

      <div class="bc-overlay-topright">
        <div class="bc-bug-card">
          <div class="bc-bug-card-head">
            <img src="${TROPHY_ICON_URL}" alt="" width="15" height="15" />
            <span>TOP 5 KLASEMEN LIVE</span>
          </div>
          ${
            top5.length > 0
              ? top5
                  .map(
                    (row) => `
                    <div class="bc-bug-row">
                      <span class="bc-bug-rank">#${row.overallRank}</span>
                      <span class="bc-bug-name">${esc(row.playerName)}</span>
                      <span class="bc-bug-val">${row.metricMode === 'final' && typeof row.score === 'number' ? `${row.score}` : `S:${row.portfolioValue}`}</span>
                    </div>
                  `
                  )
                  .join('')
              : '<div class="bc-bug-row"><span class="bc-bug-name">Menunggu klasemen...</span></div>'
          }
        </div>
      </div>
    </div>
  `;
}

function renderTicker() {
  if (!els.ticker) return;
  const items = [];
  if (bc.tournament) {
    const r = bc.tournament.rounds[bc.tournament.currentRoundIndex];
    const stats = r?.dashboardStats ?? bc.tournament.dashboardStats;
    items.push(
      `🏆 ${bc.tournament.name} · ${r?.name ?? ''} · ${bc.tournament.participants.length} Peserta · ${stats?.playingTables ?? 0} Meja Bermain · ${stats?.finishedTables ?? 0}/${r?.tables?.length ?? 0} Selesai`
    );
    const top3 = (r?.liveLeaderboard ?? bc.tournament.liveLeaderboard ?? []).slice(0, 3);
    if (top3.length > 0) {
      items.push(
        `📊 Pemimpin Sementara: ${top3.map((x) => `#${x.overallRank} ${x.playerName} (${x.metricMode === 'final' && typeof x.score === 'number' ? `${x.score} Koin` : `Saham ${x.portfolioValue}`})`).join(' · ')}`
      );
    }
  }
  if (bc.roomState) {
    const st = bc.roomState;
    const priceStr = st.sectorOrder
      .map((s) => `${ASSET_SHORT[s]}:${st.sectors[s].price}`)
      .join(' | ');
    items.push(`📈 Meja Sorotan ${st.roomCode} (M${st.week}/${st.maxWeeks}): ${priceStr} | RKS:${st.reksadanaPrice}`);
    if (st.logs[0]) {
      items.push(`⚡ ${st.logs[0].text}`);
    }
  }
  if (items.length === 0) {
    items.push(
      'STOCKLAB BROADCAST STUDIO · Siaran Publik Aman Anti-Cheat (Koin Tunai Dirahasiakan) · Tekan tombol 1 / 2 / 3 untuk ganti Scene · Tekan H untuk sembunyikan/tampilkan kontrol'
    );
  }

  const content = items.map((txt) => `<span class="bc-ticker-item">${esc(txt)}</span>`).join('<span class="bc-ticker-sep">•</span>');
  els.ticker.innerHTML = `
    <div class="bc-ticker-tag">LIVE FEED</div>
    <div class="bc-ticker-track">
      <div class="bc-ticker-inner">${content}</div>
    </div>
  `;
}

function renderAll() {
  renderDirectorBar();
  if (bc.scene === 'overview') {
    renderOverviewScene();
  } else if (bc.scene === 'spotlight') {
    renderSpotlightScene();
  } else {
    renderOverlayScene();
  }
  renderTicker();
}

function init() {
  const params = new URLSearchParams(window.location.search);
  const sceneParam = params.get('scene');
  if (sceneParam === 'overview' || sceneParam === 'spotlight' || sceneParam === 'overlay') {
    bc.scene = sceneParam;
  }
  const bgParam = params.get('bg') || (params.get('chroma') === '1' ? 'chroma' : '');
  if (bgParam === 'studio' || bgParam === 'light' || bgParam === 'chroma' || bgParam === 'transparent') {
    bc.bg = bgParam;
  }
  if (params.get('hud') === '0') {
    bc.showHud = false;
  }
  if (params.get('tournament')) {
    bc.selectedTournamentCode = params.get('tournament').trim().toUpperCase();
  }
  if (params.get('room')) {
    bc.selectedRoomCode = params.get('room').trim().toUpperCase();
    if (!sceneParam && !bc.selectedTournamentCode) {
      bc.scene = 'spotlight';
    }
  }

  applyThemeClasses();
  connectWs();
  refreshDirectory();
  if (bc.selectedTournamentCode) {
    fetchTournamentPublic(bc.selectedTournamentCode).then(renderAll);
  }

  // Hotkeys sutradara OBS/Zoom: 1 / 2 / 3 ganti scene, H toggle HUD
  window.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (e.key === '1') {
      bc.scene = 'overview';
      applyThemeClasses();
      renderAll();
    } else if (e.key === '2') {
      bc.scene = 'spotlight';
      applyThemeClasses();
      renderAll();
    } else if (e.key === '3') {
      bc.scene = 'overlay';
      applyThemeClasses();
      renderAll();
    } else if (e.key.toLowerCase() === 'h') {
      bc.showHud = !bc.showHud;
      applyThemeClasses();
      renderDirectorBar();
    }
  });

  // Auto-rotate halaman meja tiap 8 detik saat >6 meja (misal 10-20 meja untuk 50-100 pemain)
  bc.rotateTimer = setInterval(() => {
    if (!bc.autoRotate || bc.scene !== 'overview' || !bc.tournament) return;
    const round = bc.tournament.rounds[bc.tournament.currentRoundIndex];
    const totalPages = Math.max(1, Math.ceil((round?.tables?.length ?? 0) / TABLES_PER_PAGE));
    if (totalPages > 1) {
      bc.pageIndex = (bc.pageIndex + 1) % totalPages;
      renderOverviewScene();
    }
  }, AUTO_ROTATE_MS);

  // Update jam & live countdown tiap 1 detik
  bc.clockTimer = setInterval(() => {
    const clockEl = document.getElementById('bc-live-clock');
    if (clockEl) {
      clockEl.textContent = new Date().toLocaleTimeString('id-ID', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    }
    updateLiveTimerElements(els.stage);
  }, 1000);

  // Refresh daftar turnamen & room periodik setiap 12 detik
  setInterval(refreshDirectory, 12000);
}

init();
