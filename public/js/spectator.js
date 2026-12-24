import { renderLogPanel, renderPlayersPanel, renderPriceBoard } from './board.js';
import {
  buildSidebarStateForBroadcast,
  renderBroadcastStage,
  renderBroadcastTopBar,
  renderJudgeAuditPanel,
} from './judgeView.js';
import {
  getEconomyBoardOverride,
  jumpToEconomyStep,
  skipEconomyPlaybackToEnd,
  stepEconomyPlayback,
  syncEconomyPlayback,
  toggleEconomyPlaybackPause,
} from './economyPlayback.js';
import {
  markEconomyFlipRendered,
  processGameStateFx,
  triggerPendingCardFlipElements,
} from './fx.js';
import { renderRulesModal } from './lobby.js';
import { renderFullLogModal } from './logExport.js';
import { initAudioUnlock, toggleSoundMuted } from './sfx.js';
import { renderSixSeatTabletopFrame } from './tabletop.js';
import {
  preloadTabletopAssets,
  runPostRenderTabletopAnimations,
} from './tabletopFx.js';
import {
  refreshTimerDom,
  startTimerTicker,
  syncTimerSnapshot,
} from './timerUi.js';
import { PHASE_LABELS, esc, showToast } from './utils.js';

let ws = null;
let reconnectTimer = null;
let roomPollTimer = null;
let isWsOpen = false;
let metadata = null;
let currentState = null;

const specState = {
  serverRole: 'public', // 'public' | 'admin'
  publicOrigin: '',
  watchingRoom: null,
  judgeKey: '',
  isJudgeVerified: false,
  activeMode: 'public', // 'public' | 'judge'
  projectorShield: false,
  rooms: [],
  activeRulesTab: 'flow',
  logModalState: { weekFilter: 'all', search: '', newestFirst: false },
};

const els = {
  pickerView: document.getElementById('spec-picker'),
  liveView: document.getElementById('spec-live'),
  brandTitle: document.getElementById('spec-brand-title'),
  brandSubtitle: document.getElementById('spec-brand-subtitle'),
  judgeAuthBlock: document.getElementById('judge-auth-block'),
  backPlayerLink: document.getElementById('link-spec-back-player'),
  securityFootnote: document.getElementById('spec-security-footnote'),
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
  ttBandarSlot: document.getElementById('spec-tt-bandar-slot'),
  ttSeatsLeft: document.getElementById('spec-tt-seats-left'),
  ttSeatsRight: document.getElementById('spec-tt-seats-right'),
  ttSeatBottom: document.getElementById('spec-tt-seat-bottom'),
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
            ? msg.supervisorSeat
              ? `Masuk sebagai ${msg.supervisorSeat.label} (${msg.supervisorSeat.seatId}) di room ${msg.roomCode}`
              : `Masuk sebagai Juri Lomba di room ${msg.roomCode}`
            : `Menonton room ${msg.roomCode} (Mode Penonton Publik)`,
          'success'
        );
        break;

      case 'spectator_left':
        specState.watchingRoom = null;
        currentState = null;
        syncTimerSnapshot(null);
        renderAll();
        fetchRooms();
        break;

      case 'room_closed':
        specState.watchingRoom = null;
        currentState = null;
        syncTimerSnapshot(null);
        showToast(msg.message ?? 'Room telah ditutup.', 'error');
        renderAll();
        fetchRooms();
        break;

      case 'error':
        showToast(msg.message ?? 'Terjadi kesalahan.', 'error');
        break;

      case 'state_update': {
        const prevState = currentState;
        syncTimerSnapshot(msg.state?.timer ?? null);
        processGameStateFx(prevState, msg.state);
        currentState = msg.state;
        syncEconomyPlayback(() => currentState, renderAll);
        renderAll();
        window.requestAnimationFrame(() => {
          runPostRenderTabletopAnimations(prevState, msg.state);
        });
        if (!(msg.state?.lastEconomySummary?.steps?.length > 0)) {
          triggerPendingCardFlipElements(els.stage);
        }
        markEconomyFlipRendered(msg.state);
        break;
      }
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
  if (specState.serverRole !== 'admin') {
    specState.judgeKey = '';
    specState.isJudgeVerified = false;
    renderRoleStatus();
    return false;
  }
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
    judgeKey:
      specState.serverRole === 'admin' && specState.isJudgeVerified
        ? specState.judgeKey
        : '',
  });
}

function renderRoleStatus() {
  if (specState.serverRole === 'admin' && specState.isJudgeVerified) {
    els.roleStatusBox.style.background = 'var(--gold-soft)';
    els.roleStatusBox.style.borderColor = '#d9b86c';
    els.roleStatusBox.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
        <strong>Mode Juri / Pengawas (Terverifikasi ✓)</strong>
        <span class="tag tag-gold">Port Server</span>
      </div>
      <p class="muted-text" style="font-size:0.82rem; margin-top:4px;">
        Kamu dapat melihat seluruh koin tunai, bid rahasia, estimasi kekayaan bersih, intipan Info Bursa, spoiler kartu ekonomi, dan export hasil CSV/JSON.
      </p>
    `;
    els.btnClearJudge?.classList.remove('hidden');
  } else if (specState.serverRole === 'public') {
    els.roleStatusBox.style.background = 'var(--emerald-soft)';
    els.roleStatusBox.style.borderColor = '#a9d5c4';
    els.roleStatusBox.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
        <strong>Mode Penonton Publik</strong>
        <span class="tag tag-emerald">Port Publik Aman</span>
      </div>
      <p class="muted-text" style="font-size:0.82rem; margin-top:4px;">
        Menampilkan papan harga, kartu bursa, portofolio publik, dan hasil ekonomi secara real-time. Koin &amp; bid pemain tidak dikirim ke port ini; panel Juri &amp; 20 Pengawas dipisahkan di port Server panitia.
      </p>
    `;
    els.btnClearJudge?.classList.add('hidden');
  } else {
    els.roleStatusBox.style.background = 'var(--emerald-soft)';
    els.roleStatusBox.style.borderColor = '#a9d5c4';
    els.roleStatusBox.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
        <strong>Mode Penonton Server</strong>
        <span class="tag tag-emerald">Aman Proyektor</span>
      </div>
      <p class="muted-text" style="font-size:0.82rem; margin-top:4px;">
        Menampilkan papan harga, kartu bursa, portofolio publik, dan hasil ekonomi secara real-time. Masukkan Kode Juri / Pengawas di bawah untuk membuka audit koin rahasia.
      </p>
    `;
    els.btnClearJudge?.classList.add('hidden');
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
            Pemain: ${r.playerNames.map((n) => esc(n)).join(', ') || 'Belum ada peserta'}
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

function openFullLogModal() {
  if (!currentState) return;
  els.rulesBackdrop.classList.remove('hidden');
  renderFullLogModal(els.rulesContent, currentState, specState.logModalState, {
    onClose: () => els.rulesBackdrop.classList.add('hidden'),
  });
}

function renderAll() {
  if (!currentState) {
    syncTimerSnapshot(null);
    els.pickerView.classList.remove('hidden');
    els.liveView.classList.add('hidden');
    renderRoleStatus();
    renderRoomsDirectory();
    return;
  }

  els.pickerView.classList.add('hidden');
  els.liveView.classList.remove('hidden');

  renderBroadcastTopBar(
    els.topbar,
    currentState,
    { projectorShield: specState.projectorShield, isRoomHost: false },
    {
      onToggleShield: () => {
        specState.projectorShield = !specState.projectorShield;
        renderAll();
      },
      onTogglePauseTimer: () => {
        if (!currentState?.timer?.active) return;
        sendWs(currentState.timer.paused ? 'resume_timer' : 'pause_timer');
      },
      onToggleSfx: () => {
        const nowMuted = toggleSoundMuted();
        showToast(nowMuted ? 'Efek suara dibisukan.' : 'Efek suara diaktifkan!', 'info');
        renderAll();
      },
      onAdvanceEconomy: () => sendWs('judge_advance_economy'),
      onOpenRules: openRulesModal,
      onSwitchRoom: () => sendWs('stop_watching'),
    }
  );

  const isCompactBoard = true;
  const economyOverride =
    currentState.phase === 'economy' ? getEconomyBoardOverride(currentState) : null;
  els.liveView.classList.toggle('is-tabletop-compact', isCompactBoard);

  renderPriceBoard(els.priceBoard, currentState, {
    compact: isCompactBoard,
    economyOverride,
  });
  renderJudgeAuditPanel(els.judgePanel, currentState, specState.projectorShield);
  renderBroadcastStage(
    els.stage,
    currentState,
    metadata,
    { projectorShield: specState.projectorShield, isRoomHost: false },
    {
      onEcoTogglePlay: () => toggleEconomyPlaybackPause(() => currentState, renderAll),
      onEcoStep: (delta) => stepEconomyPlayback(delta, () => currentState, renderAll),
      onEcoJump: (idx) => jumpToEconomyStep(idx, () => currentState, renderAll),
      onEcoSkip: () => skipEconomyPlaybackToEnd(() => currentState, renderAll),
      onAdvanceEconomy: () => sendWs('judge_advance_economy'),
      onLeaveRoom: () => sendWs('stop_watching'),
      onOpenFullLogs: openFullLogModal,
    }
  );

  const sidebarState = buildSidebarStateForBroadcast(
    currentState,
    specState.projectorShield
  );

  renderSixSeatTabletopFrame(
    {
      bandarContainer: els.ttBandarSlot,
      leftSeatsContainer: els.ttSeatsLeft,
      rightSeatsContainer: els.ttSeatsRight,
      bottomSeatContainer: els.ttSeatBottom,
    },
    sidebarState,
    {
      hideMyCoins: false,
      isJudgeView: Boolean(currentState.isJudgeView && !specState.projectorShield),
    }
  );

  renderPlayersPanel(els.players, sidebarState);
  renderLogPanel(els.logs, sidebarState, { onOpenFullLogs: openFullLogModal });
  refreshTimerDom();
}

async function bootstrap() {
  initAudioUnlock();
  preloadTabletopAssets();
  startTimerTicker();
  try {
    const [metaRes, netRes] = await Promise.all([
      fetch('/api/metadata'),
      fetch('/api/network-info'),
    ]);
    if (metaRes.ok) metadata = await metaRes.json();
    if (netRes.ok) {
      const net = await netRes.json();
      specState.serverRole = net.role === 'admin' ? 'admin' : 'public';
      specState.publicOrigin =
        net.publicLanUrls?.[0] ?? net.publicLocalUrl ?? '';
      if (specState.serverRole === 'admin') {
        document.title = 'Stocklab — Audit Meja Pengawas Resmi';
        if (els.brandTitle) els.brandTitle.textContent = 'STOCKLAB · AUDIT MEJA PENGAWAS';
        if (els.brandSubtitle) {
          els.brandSubtitle.textContent =
            'Layar Audit Meja Tugas · 20 Pengawas Resmi (Port Server Terpisah)';
        }
        document
          .querySelectorAll('[data-admin-only="true"]')
          .forEach((node) => node.classList.remove('hidden'));
        els.judgeAuthBlock?.classList.remove('hidden');
        if (els.backPlayerLink) {
          if (specState.publicOrigin) {
            els.backPlayerLink.href = specState.publicOrigin;
            els.backPlayerLink.target = '_blank';
            els.backPlayerLink.rel = 'noopener';
            els.backPlayerLink.textContent = `Port Pemain (:${net.publicPort ?? 3000}) ↗`;
          } else {
            els.backPlayerLink.classList.add('hidden');
          }
        }
        if (els.securityFootnote) {
          els.securityFootnote.textContent =
            'Port Server terpisah: seluruh login 20 Pengawas, Turnamen, dan Broadcast hanya aktif di port ini.';
        }
      }
    }
  } catch {
    // fallback tetap mode publik aman
  }

  const params = new URLSearchParams(window.location.search);
  const keyFromUrl = params.get('key');
  const roomFromUrl = params.get('room');

  if (keyFromUrl && specState.serverRole === 'admin') {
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

  roomPollTimer = setInterval(() => {
    if (!currentState) {
      fetchRooms();
    }
  }, 3000);

  connectWebSocket();
}

bootstrap();
