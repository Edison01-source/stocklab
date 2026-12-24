import {
  renderCardDecisionModal,
  renderPhaseStage,
} from './actions.js';
import {
  renderLogPanel,
  renderPlayersPanel,
  renderPriceBoard,
  renderTopBar,
} from './board.js';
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
import { renderLobbyView, renderRulesModal } from './lobby.js';
import { renderFullLogModal } from './logExport.js';
import {
  initAudioUnlock,
  playCardFlip,
  playClick,
  toggleSoundMuted,
} from './sfx.js';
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
import { showToast } from './utils.js';

const SESSION_KEY = 'stocklab_session_v1';

let ws = null;
let reconnectTimer = null;
let isWsOpen = false;
let metadata = null;
let networkInfo = null;
let currentState = null;

// Draft state per-fase agar input lokal tidak ter-reset saat pemain lain bergerak
const uiDraft = {
  projectorShield: false,
  compactBoardOverride: null, // null = otomatis ringkas saat Bidding/Aksi agar semua kartu muat 1 layar
  bidAmount: 1,
  sellOrders: {},
  hideCoins: false,
  lastPhaseWeekKey: '',
  activeRulesTab: 'flow',
  selectedBotDifficulty: 'medium',
  logModalState: { weekFilter: 'all', search: '', newestFirst: false },
  openCardId: null,
  cardModalState: {},
};

const els = {
  viewEntry: document.getElementById('view-entry'),
  viewLobby: document.getElementById('view-lobby'),
  viewGame: document.getElementById('view-game'),
  wsStatusEntry: document.getElementById('ws-status-entry'),
  inputPlayerName: document.getElementById('input-player-name'),
  inputRoomCode: document.getElementById('input-room-code'),
  btnCreateRoom: document.getElementById('btn-create-room'),
  btnJoinRoom: document.getElementById('btn-join-room'),
  btnRulesEntry: document.getElementById('btn-rules-entry'),
  gameTopbar: document.getElementById('game-topbar'),
  ttBandarSlot: document.getElementById('tt-bandar-slot'),
  ttSeatsLeft: document.getElementById('tt-seats-left'),
  ttSeatsRight: document.getElementById('tt-seats-right'),
  ttSeatBottom: document.getElementById('tt-seat-bottom'),
  priceBoard: document.getElementById('price-board'),
  hostJudgePanel: document.getElementById('host-judge-panel'),
  phaseStage: document.getElementById('phase-stage'),
  playersPanel: document.getElementById('players-panel'),
  logPanel: document.getElementById('log-panel'),
  actionModalBackdrop: document.getElementById('action-modal-backdrop'),
  actionModalContent: document.getElementById('action-modal-content'),
  rulesModalBackdrop: document.getElementById('rules-modal-backdrop'),
  rulesModalContent: document.getElementById('rules-modal-content'),
};

function saveSession(session) {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function loadSession() {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function clearSession() {
  sessionStorage.removeItem(SESSION_KEY);
}

function sendWs(type, payload = {}) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    showToast('Koneksi server belum siap. Coba sebentar lagi.', 'error');
    return;
  }
  ws.send(JSON.stringify({ type, payload }));
}

function updateConnectionBadge(status, label) {
  if (!els.wsStatusEntry) return;
  els.wsStatusEntry.className = `connection-badge ${status}`;
  const span = els.wsStatusEntry.querySelector('.status-label');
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
    updateConnectionBadge('connected', 'Terhubung ke server lokal');
    const saved = loadSession();
    if (saved && saved.roomCode && saved.playerId && saved.reconnectToken) {
      sendWs('reconnect', saved);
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
      case 'session_joined':
        saveSession({
          roomCode: msg.roomCode,
          playerId: msg.playerId,
          reconnectToken: msg.reconnectToken,
          isHostOnly: Boolean(msg.isHostOnly),
        });
        if (msg.reconnected) {
          showToast(
            `Berhasil tersambung kembali ke room ${msg.roomCode}${msg.isHostOnly ? ' (Host & Juri)' : ''}`,
            'success'
          );
        }
        break;

      case 'reconnect_failed':
        clearSession();
        currentState = null;
        renderAll();
        break;

      case 'kicked':
        clearSession();
        currentState = null;
        showToast(msg.message ?? 'Kamu dikeluarkan dari room.', 'error');
        renderAll();
        break;

      case 'error':
        showToast(msg.message ?? 'Terjadi kesalahan.', 'error');
        break;

      case 'state_update':
        handleStateUpdate(msg.state);
        break;
    }
  });

  ws.addEventListener('close', () => {
    isWsOpen = false;
    updateConnectionBadge('disconnected', 'Terputus · mencoba hubungkan ulang...');
    reconnectTimer = setTimeout(connectWebSocket, 1800);
  });

  ws.addEventListener('error', () => {
    // Akan ditangani oleh close event
  });
}

function handleStateUpdate(nextState) {
  const prevState = currentState;
  syncTimerSnapshot(nextState.timer);
  processGameStateFx(prevState, nextState);

  const key = `${nextState.week}_${nextState.phase}`;
  if (key !== uiDraft.lastPhaseWeekKey) {
    uiDraft.lastPhaseWeekKey = key;
    uiDraft.bidAmount = nextState.me?.canBidZeroEmergency ? 0 : 1;
    uiDraft.sellOrders = {};
    closeActionModal();
  }

  // Jika giliran berpindah atau kartu di modal sudah tidak ada di bursa, tutup modal
  if (
    uiDraft.openCardId &&
    (nextState.phase !== 'action' ||
      nextState.activePlayerId !== nextState.me?.id ||
      !nextState.marketCards.some((c) => c.id === uiDraft.openCardId))
  ) {
    closeActionModal();
  }

  currentState = nextState;
  syncEconomyPlayback(() => currentState, renderAll);
  renderAll();
  window.requestAnimationFrame(() => {
    runPostRenderTabletopAnimations(prevState, nextState);
  });
  if (!(nextState.lastEconomySummary?.steps?.length > 0)) {
    triggerPendingCardFlipElements(els.phaseStage);
  }
  markEconomyFlipRendered(nextState);
}

function openRulesModal() {
  els.rulesModalBackdrop.classList.remove('hidden');
  renderRulesModal(
    els.rulesModalContent,
    metadata,
    uiDraft.activeRulesTab,
    (nextTab) => {
      uiDraft.activeRulesTab = nextTab;
      openRulesModal();
    },
    closeRulesModal
  );
}

function closeRulesModal() {
  els.rulesModalBackdrop.classList.add('hidden');
}

function openFullLogModal() {
  if (!currentState) return;
  els.rulesModalBackdrop.classList.remove('hidden');
  renderFullLogModal(els.rulesModalContent, currentState, uiDraft.logModalState, {
    onClose: closeRulesModal,
  });
}

function openActionModal(card) {
  playCardFlip();
  uiDraft.openCardId = card.id;
  uiDraft.cardModalState = {
    quickbuyCardIds: [],
    infoBursaSectors: [],
    rumorMode: 'single',
  };
  els.actionModalBackdrop.classList.remove('hidden');
  renderOpenActionModal();
}

function renderOpenActionModal() {
  if (!uiDraft.openCardId || !currentState) return;
  const card = currentState.marketCards.find((c) => c.id === uiDraft.openCardId);
  if (!card) {
    closeActionModal();
    return;
  }
  renderCardDecisionModal(
    els.actionModalContent,
    currentState,
    metadata,
    card,
    uiDraft.cardModalState,
    {
      onClose: closeActionModal,
      onUpdateModal: renderOpenActionModal,
      onSubmit: (payload) => {
        playClick();
        sendWs('play_action', payload);
        closeActionModal();
      },
    }
  );
  refreshTimerDom();
}

function closeActionModal() {
  uiDraft.openCardId = null;
  uiDraft.cardModalState = {};
  els.actionModalBackdrop.classList.add('hidden');
}

function togglePauseTimer() {
  if (!currentState?.timer?.active) return;
  sendWs(currentState.timer.paused ? 'resume_timer' : 'pause_timer');
}

function handleToggleSfx() {
  const nowMuted = toggleSoundMuted();
  showToast(nowMuted ? 'Efek suara dibisukan.' : 'Efek suara diaktifkan!', 'info');
  renderAll();
}

function leaveCurrentRoom() {
  sendWs('leave_room');
  clearSession();
  currentState = null;
  renderAll();
}

function renderAll() {
  if (!currentState) {
    syncTimerSnapshot(null);
    els.viewEntry.classList.remove('hidden');
    els.viewLobby.classList.add('hidden');
    els.viewGame.classList.add('hidden');
    return;
  }

  if (currentState.phase === 'lobby') {
    els.viewEntry.classList.add('hidden');
    els.viewLobby.classList.remove('hidden');
    els.viewGame.classList.add('hidden');

    renderLobbyView(
      els.viewLobby,
      currentState,
      networkInfo,
      {
        onOpenRules: openRulesModal,
        onLeaveRoom: leaveCurrentRoom,
        onSelectBotDifficulty: (difficulty) => {
          uiDraft.selectedBotDifficulty = difficulty;
          renderAll();
        },
        onAddBot: (difficulty) =>
          sendWs('add_bot', { difficulty: difficulty ?? uiDraft.selectedBotDifficulty }),
        onUpdateBotDifficulty: (targetPlayerId, difficulty) =>
          sendWs('update_bot_difficulty', { targetPlayerId, difficulty }),
        onRemovePlayer: (targetPlayerId) =>
          sendWs('remove_player', { targetPlayerId }),
        onUpdateTimerConfig: (cfg) => sendWs('update_timer_config', cfg),
        onStartGame: () => sendWs('start_game'),
      },
      { selectedBotDifficulty: uiDraft.selectedBotDifficulty }
    );
    return;
  }

  els.viewEntry.classList.add('hidden');
  els.viewLobby.classList.add('hidden');
  els.viewGame.classList.remove('hidden');

  const isCompactBoard =
    uiDraft.compactBoardOverride !== null
      ? uiDraft.compactBoardOverride
      : true;
  const economyOverride =
    currentState.phase === 'economy' ? getEconomyBoardOverride(currentState) : null;

  els.viewGame.classList.toggle('is-tabletop-compact', isCompactBoard);

  const economyPlaybackHandlers = {
    onEcoTogglePlay: () => toggleEconomyPlaybackPause(() => currentState, renderAll),
    onEcoStep: (delta) => stepEconomyPlayback(delta, () => currentState, renderAll),
    onEcoJump: (idx) => jumpToEconomyStep(idx, () => currentState, renderAll),
    onEcoSkip: () => skipEconomyPlaybackToEnd(() => currentState, renderAll),
  };

  // Mode Host & Juri (pembuat room memilih tidak ikut bermain)
  if (currentState.isHostViewer) {
    renderBroadcastTopBar(
      els.gameTopbar,
      currentState,
      { projectorShield: uiDraft.projectorShield, isRoomHost: true },
      {
        onToggleShield: () => {
          uiDraft.projectorShield = !uiDraft.projectorShield;
          renderAll();
        },
        onTogglePauseTimer: togglePauseTimer,
        onToggleSfx: handleToggleSfx,
        onAdvanceEconomy: () => sendWs('confirm_economy', { forceByHost: true }),
        onRestartLobby: () => sendWs('restart_lobby'),
        onLeaveRoom: leaveCurrentRoom,
        onOpenRules: openRulesModal,
      }
    );

    renderPriceBoard(els.priceBoard, currentState, {
      compact: isCompactBoard,
      economyOverride,
    });
    renderJudgeAuditPanel(els.hostJudgePanel, currentState, uiDraft.projectorShield);
    renderBroadcastStage(
      els.phaseStage,
      currentState,
      metadata,
      { projectorShield: uiDraft.projectorShield, isRoomHost: true },
      {
        ...economyPlaybackHandlers,
        onAdvanceEconomy: () => sendWs('confirm_economy', { forceByHost: true }),
        onRestartLobby: () => sendWs('restart_lobby'),
        onLeaveRoom: leaveCurrentRoom,
        onOpenFullLogs: openFullLogModal,
      }
    );

    const sidebarState = buildSidebarStateForBroadcast(
      currentState,
      uiDraft.projectorShield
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
        isJudgeView: !uiDraft.projectorShield,
      }
    );
    renderPlayersPanel(els.playersPanel, sidebarState);
    renderLogPanel(els.logPanel, sidebarState, { onOpenFullLogs: openFullLogModal });
    refreshTimerDom();
    return;
  }

  // Mode Pemain biasa (termasuk Host yang ikut bermain)
  if (els.hostJudgePanel) {
    els.hostJudgePanel.classList.add('hidden');
    els.hostJudgePanel.innerHTML = '';
  }

  renderTopBar(
    els.gameTopbar,
    currentState,
    { ...uiDraft, compactBoard: isCompactBoard },
    {
      onToggleHideCoins: () => {
        uiDraft.hideCoins = !uiDraft.hideCoins;
        renderAll();
      },
      onToggleCompactBoard: () => {
        uiDraft.compactBoardOverride = !isCompactBoard;
        renderAll();
      },
      onTogglePauseTimer: togglePauseTimer,
      onToggleSfx: handleToggleSfx,
      onTakeDebt: () => {
        const me = currentState.me;
        if (!me) return;
        const ok = window.confirm(
          `Ambil kartu Utang #${me.debts + 1} dari ${me.maxDebts}?\n\n• Kamu langsung menerima +10 koin sekarang.\n• Di akhir permainan akan ditagih 13 koin (pokok 10 + bunga 30%).`
        );
        if (ok) sendWs('take_debt');
      },
      onOpenRules: openRulesModal,
    }
  );

  const stageAndSeatHandlers = {
    ...economyPlaybackHandlers,
    onRerender: renderAll,
    onPickOrderCard: (slotIndex) => {
      playCardFlip();
      sendWs('pick_order_card', { slotIndex });
    },
    onTakeDebt: () => sendWs('take_debt'),
    onSubmitBid: (amount) => {
      playClick();
      sendWs('submit_bid', { amount });
    },
    onOpenCardModal: openActionModal,
    onSubmitSell: (orders) => {
      playClick();
      sendWs('submit_sell', { orders });
    },
    onConfirmEconomy: (forceByHost) => {
      playClick();
      sendWs('confirm_economy', { forceByHost });
    },
    onRestartLobby: () => sendWs('restart_lobby'),
    onLeaveRoom: leaveCurrentRoom,
    onOpenFullLogs: openFullLogModal,
  };

  renderSixSeatTabletopFrame(
    {
      bandarContainer: els.ttBandarSlot,
      leftSeatsContainer: els.ttSeatsLeft,
      rightSeatsContainer: els.ttSeatsRight,
      bottomSeatContainer: els.ttSeatBottom,
    },
    currentState,
    {
      hideMyCoins: uiDraft.hideCoins,
      isJudgeView: false,
      uiDraft,
      seatHandlers: stageAndSeatHandlers,
    }
  );

  renderPriceBoard(els.priceBoard, currentState, {
    compact: isCompactBoard,
    economyOverride,
  });

  renderPhaseStage(els.phaseStage, currentState, metadata, uiDraft, stageAndSeatHandlers);

  renderPlayersPanel(els.playersPanel, currentState);
  renderLogPanel(els.logPanel, currentState, { onOpenFullLogs: openFullLogModal });

  if (uiDraft.openCardId) {
    renderOpenActionModal();
  }
  refreshTimerDom();
}

async function bootstrap() {
  initAudioUnlock();
  preloadTabletopAssets();
  startTimerTicker();

  // Baca ?room=XXXX dari URL agar teman yang klik link langsung terisi kode room-nya
  const urlParams = new URLSearchParams(window.location.search);
  const roomFromUrl = urlParams.get('room');
  if (roomFromUrl && els.inputRoomCode) {
    els.inputRoomCode.value = roomFromUrl.trim().toUpperCase();
  }

  // Ambil metadata kartu & info jaringan LAN
  try {
    const [metaRes, netRes] = await Promise.all([
      fetch('/api/metadata'),
      fetch('/api/network-info'),
    ]);
    if (metaRes.ok) metadata = await metaRes.json();
    if (netRes.ok) networkInfo = await netRes.json();
  } catch {
    // Fallback tetap jalan meski fetch awal gagal
  }

  // Bind tombol Entry Screen
  els.btnCreateRoom?.addEventListener('click', () => {
    const playerName = els.inputPlayerName.value.trim();
    if (!playerName) {
      showToast('Masukkan nama terlebih dahulu.', 'error');
      els.inputPlayerName.focus();
      return;
    }
    if (!isWsOpen) {
      showToast('Server belum terhubung.', 'error');
      return;
    }
    sendWs('create_room', { playerName });
  });

  els.btnJoinRoom?.addEventListener('click', () => {
    const playerName = els.inputPlayerName.value.trim();
    const roomCode = els.inputRoomCode.value.trim().toUpperCase();
    if (!playerName) {
      showToast('Masukkan nama pemain terlebih dahulu.', 'error');
      els.inputPlayerName.focus();
      return;
    }
    if (!roomCode) {
      showToast('Masukkan kode room untuk bergabung.', 'error');
      els.inputRoomCode.focus();
      return;
    }
    sendWs('join_room', { roomCode, playerName });
  });

  els.inputRoomCode?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') els.btnJoinRoom?.click();
  });

  els.btnRulesEntry?.addEventListener('click', openRulesModal);

  // Klik di luar modal menutup modal
  els.actionModalBackdrop?.addEventListener('click', (e) => {
    if (e.target === els.actionModalBackdrop) closeActionModal();
  });
  els.rulesModalBackdrop?.addEventListener('click', (e) => {
    if (e.target === els.rulesModalBackdrop) closeRulesModal();
  });

  connectWebSocket();
}

bootstrap();
