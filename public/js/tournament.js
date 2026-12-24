import { renderRulesModal } from './lobby.js';
import {
  renderFullTableDashboardHtml,
  updateLiveTimerElements,
} from './tournamentDashboard.js';
import { PHASE_LABELS, copyToClipboard, esc, showToast } from './utils.js';

const SAMPLE_NAMES = [
  'Andi', 'Budi', 'Citra', 'Dimas', 'Eka', 'Farah',
  'Galih', 'Hana', 'Ilham', 'Jihan', 'Kevin', 'Laras',
  'Mahesa', 'Nadia', 'Oki', 'Putri', 'Qori', 'Raka',
  'Salsa', 'Tegar', 'Ulfa', 'Vino', 'Wulan', 'Yusuf',
];

let metadata = null;
let networkInfo = null;
let pollHandle = null;
let timerTickHandle = null;
let ws = null;
let wsReconnectTimer = null;
let highlightClearTimer = null;

const state = {
  judgeKey: '',
  isJudgeVerified: false,
  tournaments: [],
  activeCode: null,
  activeTournament: null,
  activeRulesTab: 'flow',
  manualModalTableId: null,
  viewMode: 'dashboard', // 'dashboard' | 'bracket'
  selectedRoundIndex: null,
  tableStatusFilter: 'all', // 'all' | 'playing' | 'lobby' | 'finished'
  searchQuery: '',
  projectorMode: false,
  wsStatus: 'sync', // 'live' | 'sync'
  lastLiveUpdateAt: 0,
  highlightedTableId: null,
  leaderboardPrevMap: new Map(), // key -> { rank, value }
  leaderboardDeltasMap: new Map(), // key -> { rankDelta, valDelta, expiresAt }
};

const els = {
  viewHome: document.getElementById('view-tournament-home'),
  viewBracket: document.getElementById('view-tournament-bracket'),
  tournamentsList: document.getElementById('tournaments-list'),
  inputTourneyCode: document.getElementById('input-tourney-code'),
  btnOpenTourneyCode: document.getElementById('btn-open-tourney-code'),
  btnRefreshTournaments: document.getElementById('btn-refresh-tournaments'),
  btnRules: document.getElementById('btn-tourney-rules'),
  roleBox: document.getElementById('tourney-role-box'),
  inputJudgeKey: document.getElementById('input-tourney-judge-key'),
  btnVerifyJudge: document.getElementById('btn-verify-tourney-judge'),
  btnClearJudge: document.getElementById('btn-clear-tourney-judge'),
  makerForm: document.getElementById('bracket-maker-form'),
  inputName: document.getElementById('input-tourney-name'),
  inputPlayers: document.getElementById('input-tourney-players'),
  selectTableSize: document.getElementById('select-table-size'),
  selectFinalSize: document.getElementById('select-final-size'),
  selectTimer: document.getElementById('select-tourney-timer'),
  chkShuffle: document.getElementById('chk-shuffle-players'),
  previewBox: document.getElementById('bracket-preview-box'),
  btnCreate: document.getElementById('btn-create-tournament'),
  topbar: document.getElementById('tourney-topbar'),
  bracketMain: document.getElementById('tourney-bracket-main'),
  manualBackdrop: document.getElementById('manual-result-backdrop'),
  manualContent: document.getElementById('manual-result-content'),
  rulesBackdrop: document.getElementById('rules-modal-backdrop'),
  rulesContent: document.getElementById('rules-modal-content'),
};

function parseParticipantsText(rawText) {
  const seen = new Set();
  const out = [];
  for (const line of String(rawText ?? '').split(/\r?\n|,/)) {
    const clean = line.trim().slice(0, 20);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function previewPlanClient(total, preferredSize, finalSize) {
  if (total < 3) return null;
  const rounds = [];
  let cur = total;
  let guard = 0;
  while (guard < 8) {
    guard++;
    const minT = Math.ceil(cur / 5);
    const maxT = Math.floor(cur / 3);
    const tCount = Math.max(minT, Math.min(maxT, Math.max(1, Math.round(cur / preferredSize))));
    const base = Math.floor(cur / tCount);
    const rem = cur % tCount;
    const sizes = Array.from({ length: tCount }, (_, i) => (i < rem ? base + 1 : base));
    if (tCount === 1) {
      rounds.push({ sizes, isFinal: true, next: 0 });
      break;
    }
    let next;
    if (tCount <= 5) {
      const minF = Math.max(3, tCount);
      const maxF = Math.min(5, cur - 1);
      next = Math.max(minF, Math.min(maxF, finalSize));
    } else if (tCount * 2 <= 20 && tCount * 2 < cur) {
      next = tCount * 2;
    } else {
      next = Math.min(cur - 1, Math.max(tCount, 6));
    }
    rounds.push({ sizes, isFinal: false, next });
    cur = next;
  }
  const n = rounds.length;
  return rounds.map((r, idx) => {
    const name =
      idx === n - 1
        ? 'Grand Final'
        : n === 2
        ? 'Penyisihan'
        : idx === n - 2
        ? 'Semifinal'
        : idx === 0
        ? 'Penyisihan'
        : 'Perempat Final';
    return { ...r, name };
  });
}

function updateMakerPreview() {
  const players = parseParticipantsText(els.inputPlayers.value);
  const prefSize = Number(els.selectTableSize.value) || 4;
  const finalSize = Number(els.selectFinalSize.value) || 4;

  if (players.length < 3) {
    els.previewBox.innerHTML = `<strong>${players.length} peserta</strong> — masukkan minimal 3 nama unik untuk membentuk meja (3–5 pemain/meja).`;
    return;
  }
  if (players.length > 100) {
    els.previewBox.innerHTML = `<span style="color:var(--red);">Maksimal 100 peserta per turnamen (saat ini ${players.length}).</span>`;
    return;
  }

  const plan = previewPlanClient(players.length, prefSize, finalSize);
  const summaryParts = plan.map((r) => {
    const countsText = r.sizes.join('+');
    return `<strong>${esc(r.name)}</strong> (${r.sizes.length} meja: ${countsText})`;
  });
  els.previewBox.innerHTML = `
    <div style="font-size:0.82rem;">
      <strong>${players.length} peserta unik</strong> → ${summaryParts.join(' → ')}
    </div>
  `;
}

async function apiRequest(url, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers ?? {}),
  };
  if (state.isJudgeVerified && state.judgeKey) {
    headers['x-judge-key'] = state.judgeKey;
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error ?? `Permintaan gagal (HTTP ${res.status})`);
  }
  return data;
}

function formatClockTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function recordLeaderboardDeltas(prevT, nextT) {
  if (!nextT) return;
  const now = Date.now();

  if (!prevT || prevT.code !== nextT.code) {
    state.leaderboardPrevMap.clear();
    state.leaderboardDeltasMap.clear();
  }

  for (const round of nextT.rounds ?? []) {
    for (const row of round.liveLeaderboard ?? []) {
      const key = `${round.roundIndex}:${row.tableId}:${row.playerName.toLowerCase()}`;
      const val =
        row.metricMode === 'public_portfolio'
          ? row.portfolioValue
          : row.metricMode === 'pending'
          ? null
          : row.score;

      const prev = state.leaderboardPrevMap.get(key);
      if (prev && val !== null && prev.val !== null) {
        const rankDelta = prev.rank - row.overallRank; // positif = naik peringkat
        const valDelta = val - prev.val;
        if (rankDelta !== 0 || valDelta !== 0) {
          state.leaderboardDeltasMap.set(key, {
            rankDelta,
            valDelta,
            expiresAt: now + 3200,
          });
        }
      }
      if (val !== null) {
        state.leaderboardPrevMap.set(key, { rank: row.overallRank, val });
      }
    }
  }
}

function applyIncomingTournament(nextTournament, fromWs = false) {
  if (!nextTournament) return;
  const prevTournament = state.activeTournament;
  const switchingTournament = !prevTournament || prevTournament.code !== nextTournament.code;
  const roundAdvanced =
    prevTournament &&
    prevTournament.code === nextTournament.code &&
    prevTournament.currentRoundIndex !== nextTournament.currentRoundIndex;

  recordLeaderboardDeltas(prevTournament, nextTournament);

  state.activeCode = nextTournament.code;
  state.activeTournament = nextTournament;
  state.lastLiveUpdateAt = Date.now();
  if (fromWs) {
    state.wsStatus = 'live';
  }

  if (
    switchingTournament ||
    roundAdvanced ||
    state.selectedRoundIndex === null ||
    state.selectedRoundIndex >= nextTournament.rounds.length
  ) {
    state.selectedRoundIndex = nextTournament.currentRoundIndex;
  }

  renderAll();
}

function sendWs(type, payload = {}) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type, payload }));
  }
}

function syncTournamentWatch() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  if (state.activeCode) {
    sendWs('watch_tournament', {
      tournamentCode: state.activeCode,
      judgeKey: state.isJudgeVerified ? state.judgeKey : '',
    });
  } else {
    sendWs('unwatch_tournament');
  }
}

function connectTournamentWs() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${window.location.host}/ws`;

  try {
    ws = new WebSocket(url);
  } catch {
    state.wsStatus = 'sync';
    return;
  }

  ws.addEventListener('open', () => {
    state.wsStatus = 'live';
    if (wsReconnectTimer) {
      clearTimeout(wsReconnectTimer);
      wsReconnectTimer = null;
    }
    syncTournamentWatch();
    if (state.activeTournament) {
      renderAll();
    }
  });

  ws.addEventListener('message', (ev) => {
    let msg;
    try {
      msg = JSON.parse(String(ev.data));
    } catch {
      return;
    }

    if (msg.type === 'tournament_watched') {
      state.wsStatus = 'live';
    } else if (msg.type === 'tournament_update' && msg.tournament) {
      if (!state.activeCode || msg.tournament.code === state.activeCode) {
        applyIncomingTournament(msg.tournament, true);
      }
    } else if (msg.type === 'tournament_deleted') {
      if (state.activeCode === msg.tournamentCode) {
        showToast('Turnamen telah dihapus oleh Panitia.', 'info');
        state.activeCode = null;
        state.activeTournament = null;
        renderAll();
        fetchTournamentsList();
      }
    } else if (msg.type === 'error' && msg.message) {
      showToast(String(msg.message), 'error');
    }
  });

  ws.addEventListener('close', () => {
    state.wsStatus = 'sync';
    ws = null;
    if (state.activeTournament) {
      renderAll();
    }
    if (!wsReconnectTimer) {
      wsReconnectTimer = window.setTimeout(() => {
        wsReconnectTimer = null;
        connectTournamentWs();
      }, 1800);
    }
  });

  ws.addEventListener('error', () => {
    state.wsStatus = 'sync';
  });
}

async function verifyJudgeKey(rawKey, silent = false) {
  const key = rawKey.trim().toUpperCase();
  if (!key) {
    state.judgeKey = '';
    state.isJudgeVerified = false;
    renderRoleStatus();
    syncTournamentWatch();
    if (state.activeCode) {
      await fetchActiveTournament(state.activeCode, true);
    } else {
      renderAll();
    }
    return false;
  }
  try {
    const res = await fetch(`/api/judge/verify?key=${encodeURIComponent(key)}`);
    const data = await res.json();
    if (data.valid) {
      state.judgeKey = key;
      state.isJudgeVerified = true;
      els.inputJudgeKey.value = key;
      renderRoleStatus();
      syncTournamentWatch();
      if (state.activeCode) {
        await fetchActiveTournament(state.activeCode, true);
      } else {
        renderAll();
      }
      if (!silent) {
        showToast('Akses Panitia / Juri Turnamen aktif!', 'success');
      }
      return true;
    }
    state.judgeKey = '';
    state.isJudgeVerified = false;
    renderRoleStatus();
    syncTournamentWatch();
    renderAll();
    if (!silent) {
      showToast('Kode Akses Juri salah. Cek terminal server.', 'error');
    }
    return false;
  } catch {
    if (!silent) showToast('Gagal menghubungi server.', 'error');
    return false;
  }
}

function renderRoleStatus() {
  if (state.isJudgeVerified) {
    els.roleBox.style.background = 'var(--gold-soft)';
    els.roleBox.style.borderColor = '#d9b86c';
    els.roleBox.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
        <strong>Mode Panitia / Juri Turnamen ✓</strong>
        <span class="tag tag-gold">Kendali Penuh</span>
      </div>
      <p class="muted-text" style="font-size:0.8rem; margin-top:4px;">
        Kamu bisa membuat bracket multi-meja, spawn semua room Stocklab serentak, memantau Full Table Dashboard + Live Leaderboard (termasuk Est. Net Worth live), dan meloloskan pemenang.
      </p>
    `;
    els.btnClearJudge.classList.remove('hidden');
    els.makerForm.classList.remove('hidden');
    updateMakerPreview();
  } else {
    els.roleBox.style.background = 'var(--emerald-soft)';
    els.roleBox.style.borderColor = '#a9d5c4';
    els.roleBox.innerHTML = `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
        <strong>Mode Papan Dashboard &amp; Bracket Publik</strong>
        <span class="tag tag-emerald">Aman Proyektor</span>
      </div>
      <p class="muted-text" style="font-size:0.8rem; margin-top:4px;">
        Peserta &amp; layar proyektor bisa memantau Full Table Dashboard &amp; Live Leaderboard secara real-time tanpa membocorkan koin rahasia. Masukkan Kode Akses Juri untuk membuat &amp; mengelola turnamen.
      </p>
    `;
    els.btnClearJudge.classList.add('hidden');
    els.makerForm.classList.add('hidden');
  }
}

async function fetchTournamentsList() {
  try {
    const data = await apiRequest('/api/tournaments');
    state.tournaments = data.tournaments ?? [];
    renderTournamentsList();
  } catch {
    // Abaikan sementara saat reconnect
  }
}

async function fetchActiveTournament(code, silent = true) {
  const clean = code.trim().toUpperCase();
  if (!clean) return;
  try {
    const data = await apiRequest(`/api/tournaments/${encodeURIComponent(clean)}`);
    const wasDifferent = state.activeCode !== clean;
    applyIncomingTournament(data.tournament, false);
    if (wasDifferent) {
      syncTournamentWatch();
    }
  } catch (err) {
    if (!silent) {
      showToast(err instanceof Error ? err.message : 'Turnamen tidak ditemukan.', 'error');
    }
  }
}

function renderTournamentsList() {
  if (!els.tournamentsList) return;
  if (state.tournaments.length === 0) {
    els.tournamentsList.innerHTML = `
      <div class="modal-section" style="text-align:center;">
        <p style="font-weight:600; margin-bottom:4px;">Belum ada turnamen aktif di server.</p>
        <p class="muted-text" style="font-size:0.82rem;">
          Panitia dapat memasukkan <strong>Kode Akses Juri</strong> di panel kanan untuk membuat Bracket Turnamen baru (3–100 peserta).
        </p>
      </div>
    `;
    return;
  }

  const statusMeta = {
    setup: { label: 'Persiapan', cls: 'tag-gold' },
    running: { label: 'Berlangsung', cls: 'tag-emerald' },
    completed: { label: 'Selesai', cls: 'tag-purple' },
  };

  els.tournamentsList.innerHTML = state.tournaments
    .map((t) => {
      const st = statusMeta[t.status] ?? { label: t.status, cls: '' };
      return `
        <div class="roster-item">
          <div style="min-width:0;">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <strong style="font-size:0.98rem;">${esc(t.name)}</strong>
              <span class="tag" style="font-family:var(--font-mono);">${esc(t.code)}</span>
              <span class="tag ${st.cls}">${esc(st.label)}</span>
              <span class="tag tag-blue">${t.participantCount} Peserta</span>
            </div>
            <div class="muted-text" style="font-size:0.8rem; margin-top:4px;">
              ${
                t.championName
                  ? `Juara Turnamen: <strong>${esc(t.championName)}</strong>`
                  : `${esc(t.currentRoundName)} · ${t.finishedTablesInCurrentRound}/${t.totalTablesInCurrentRound} meja selesai`
              }
            </div>
          </div>
          <button
            type="button"
            class="btn btn-primary btn-sm btn-open-tourney"
            data-code="${esc(t.code)}"
          >
            Buka Bracket
          </button>
        </div>
      `;
    })
    .join('');

  els.tournamentsList.querySelectorAll('.btn-open-tourney').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.getAttribute('data-code');
      if (code) fetchActiveTournament(code, false);
    });
  });
}

function getShareBaseOrigin() {
  const pubLan = networkInfo?.publicLanUrls?.[0];
  if (pubLan) return pubLan;
  if (networkInfo?.publicLocalUrl) return networkInfo.publicLocalUrl;
  const lan = networkInfo?.lanUrls?.[0];
  return lan || window.location.origin;
}

function exportTournamentJson(t) {
  const blob = new Blob([JSON.stringify(t, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `stocklab-turnamen-${t.code}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2500);
  showToast('Bracket JSON diunduh!', 'success');
}

function exportTournamentCsv(t) {
  const header = ['Babak', 'Meja', 'Kode_Room', 'Peringkat', 'Pemain', 'Skor', 'Status_Lolos'];
  const rows = [];
  for (const round of t.rounds) {
    for (const table of round.tables) {
      if (table.results.length > 0) {
        for (const r of table.results) {
          rows.push([
            `"${round.name}"`,
            `"${table.label}"`,
            table.roomCode ?? '-',
            r.rank,
            `"${String(r.playerName).replace(/"/g, '""')}"`,
            r.score,
            r.qualificationReason ?? (r.qualified ? 'lolos' : 'gugur'),
          ]);
        }
      } else {
        for (const name of table.assignedPlayers) {
          rows.push([
            `"${round.name}"`,
            `"${table.label}"`,
            table.roomCode ?? '-',
            '-',
            `"${String(name).replace(/"/g, '""')}"`,
            '-',
            table.status,
          ]);
        }
      }
    }
  }
  const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `stocklab-turnamen-${t.code}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2500);
  showToast('Rekap CSV Turnamen diunduh!', 'success');
}

function openManualResultModal(table) {
  state.manualModalTableId = table.id;
  els.manualBackdrop.classList.remove('hidden');

  const existingMap = new Map(table.results.map((r) => [r.playerName, r.score]));
  const names =
    table.assignedPlayers.length > 0
      ? table.assignedPlayers
      : table.results.map((r) => r.playerName);

  els.manualContent.innerHTML = `
    <div class="modal-header">
      <div>
        <h2>Input Skor Manual · ${esc(table.label)}</h2>
        <p class="muted-text">Catat atau koreksi total koin bersih akhir setiap peserta di meja ini.</p>
      </div>
      <button id="btn-close-manual-modal" class="btn btn-ghost btn-sm" type="button">Batal</button>
    </div>

    <div class="sell-list" style="margin-bottom:14px;">
      ${names
        .map(
          (name, idx) => `
          <div class="sell-row">
            <input
              type="text"
              class="manual-name-input"
              data-idx="${idx}"
              value="${esc(name)}"
              style="max-width:200px; min-height:36px; padding:4px 8px;"
            />
            <div style="display:flex; align-items:center; gap:6px;">
              <label style="font-size:0.8rem; color:var(--ink-secondary); margin:0;">Skor:</label>
              <input
                type="number"
                class="manual-score-input"
                data-idx="${idx}"
                value="${existingMap.has(name) ? existingMap.get(name) : 25 - idx * 4}"
                style="width:92px; min-height:36px; text-align:center; font-family:var(--font-mono); font-weight:700;"
              />
            </div>
          </div>
        `
        )
        .join('')}
    </div>

    <button id="btn-save-manual-result" class="btn btn-primary btn-full" type="button">
      Simpan Hasil ${esc(table.label)}
    </button>
  `;

  els.manualContent
    .querySelector('#btn-close-manual-modal')
    ?.addEventListener('click', closeManualResultModal);

  els.manualContent
    .querySelector('#btn-save-manual-result')
    ?.addEventListener('click', async () => {
      const nameInputs = [...els.manualContent.querySelectorAll('.manual-name-input')];
      const scoreInputs = [...els.manualContent.querySelectorAll('.manual-score-input')];
      const entries = nameInputs.map((inp, idx) => ({
        playerName: inp.value.trim(),
        score: Number(scoreInputs[idx]?.value ?? 0),
      }));
      try {
        const res = await apiRequest(
          `/api/tournaments/${encodeURIComponent(state.activeCode)}/tables/${encodeURIComponent(table.id)}/result`,
          {
            method: 'POST',
            body: JSON.stringify({ entries }),
          }
        );
        closeManualResultModal();
        showToast(`Hasil ${table.label} disimpan!`, 'success');
        applyIncomingTournament(res.tournament, false);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Gagal menyimpan hasil.', 'error');
      }
    });
}

function closeManualResultModal() {
  state.manualModalTableId = null;
  els.manualBackdrop.classList.add('hidden');
}

function focusTableFromLeaderboard(tableId) {
  if (!tableId) return;
  state.highlightedTableId = tableId;
  if (highlightClearTimer) {
    clearTimeout(highlightClearTimer);
  }
  highlightClearTimer = window.setTimeout(() => {
    state.highlightedTableId = null;
    els.bracketMain
      .querySelectorAll('.td-table-card.is-highlighted')
      .forEach((el) => el.classList.remove('is-highlighted'));
  }, 2400);

  // Jika filter menyembunyikan meja tersebut, tampilkan semua agar langsung terlihat
  const existingCard = document.getElementById(`td-table-${tableId}`);
  if (!existingCard && state.tableStatusFilter !== 'all') {
    state.tableStatusFilter = 'all';
    renderAll();
  } else {
    els.bracketMain
      .querySelectorAll('.td-table-card.is-highlighted')
      .forEach((el) => el.classList.remove('is-highlighted'));
    existingCard?.classList.add('is-highlighted');
  }

  const card = document.getElementById(`td-table-${tableId}`);
  card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function renderTournamentBracketView() {
  const t = state.activeTournament;
  if (!t) return;

  // Simpan posisi fokus/kursor input pencarian agar update WS real-time tidak mengganggu mengetik
  const activeEl = document.activeElement;
  const preserveSearchFocus = activeEl && activeEl.id === 'input-td-search';
  const searchSelStart = preserveSearchFocus ? activeEl.selectionStart : null;
  const searchSelEnd = preserveSearchFocus ? activeEl.selectionEnd : null;

  els.viewBracket.classList.toggle('is-projector-mode', state.projectorMode);

  const activeRound = t.rounds[t.currentRoundIndex] ?? t.rounds[t.rounds.length - 1];
  const selectedRoundIdx =
    state.selectedRoundIndex !== null && t.rounds[state.selectedRoundIndex]
      ? state.selectedRoundIndex
      : t.currentRoundIndex;

  const finishedInActive = activeRound
    ? activeRound.tables.filter((tb) => tb.status === 'finished').length
    : 0;
  const totalInActive = activeRound ? activeRound.tables.length : 0;
  const allFinishedInActive = totalInActive > 0 && finishedInActive === totalInActive;
  const hasPendingRoomsInActive = activeRound
    ? activeRound.tables.some((tb) => !tb.roomCode && tb.assignedPlayers.length >= 3)
    : false;
  const readyLobbyCount = activeRound
    ? activeRound.tables.filter(
        (tb) => tb.roomCode && tb.status === 'lobby' && tb.livePlayerCount >= 3
      ).length
    : 0;
  const nextRound = activeRound ? t.rounds[activeRound.roundIndex + 1] : null;

  const statusTag =
    t.status === 'completed'
      ? '<span class="tag tag-purple">Turnamen Selesai</span>'
      : t.status === 'running'
      ? '<span class="tag tag-emerald">Sedang Berlangsung</span>'
      : '<span class="tag tag-gold">Persiapan</span>';

  const liveBadgeHtml = `
    <span class="td-live-badge ${state.wsStatus === 'live' ? 'is-live' : 'is-sync'}" title="Pembaruan live otomatis via WebSocket">
      <span class="td-live-dot"></span>
      ${state.wsStatus === 'live' ? 'LIVE' : 'SYNC'}
    </span>
  `;

  els.topbar.innerHTML = `
    <div class="topbar-left">
      <span class="week-pill">${esc(t.code)}</span>
      <div>
        <div class="phase-label">${esc(t.name)}</div>
        <div style="font-size:0.78rem; color:var(--ink-muted);">
          ${t.participants.length} Peserta · ${t.rounds.length} Babak · Ideal ${t.preferredTableSize}/Meja
          ${state.isJudgeVerified ? ' · Mode Panitia ✓' : ' · Mode Publik'}
        </div>
      </div>
    </div>

    <div class="topbar-actions">
      ${liveBadgeHtml}
      ${statusTag}
      <button
        id="btn-toggle-projector"
        class="btn ${state.projectorMode ? 'btn-gold' : 'btn-ghost'} btn-sm"
        type="button"
        title="Tampilan layar lebar bersih untuk proyektor / TV lomba"
      >
        ${state.projectorMode ? 'Keluar Proyektor' : 'Mode Proyektor'}
      </button>
      <button id="btn-export-t-csv" class="btn btn-ghost btn-sm" type="button">Export CSV</button>
      <button id="btn-export-t-json" class="btn btn-ghost btn-sm" type="button">Export JSON</button>
      <button id="btn-bracket-rules" class="btn btn-ghost btn-sm" type="button">Panduan</button>
      <button id="btn-back-t-home" class="btn btn-secondary btn-sm" type="button">Daftar Turnamen</button>
    </div>
  `;

  els.topbar.querySelector('#btn-toggle-projector')?.addEventListener('click', () => {
    state.projectorMode = !state.projectorMode;
    renderAll();
  });
  els.topbar.querySelector('#btn-export-t-csv')?.addEventListener('click', () => exportTournamentCsv(t));
  els.topbar.querySelector('#btn-export-t-json')?.addEventListener('click', () => exportTournamentJson(t));
  els.topbar.querySelector('#btn-bracket-rules')?.addEventListener('click', openRulesModal);
  els.topbar.querySelector('#btn-back-t-home')?.addEventListener('click', () => {
    state.activeCode = null;
    state.activeTournament = null;
    state.selectedRoundIndex = null;
    state.projectorMode = false;
    syncTournamentWatch();
    renderAll();
    fetchTournamentsList();
  });

  const podiumMeta = {
    1: { title: 'Juara 1', metal: 'Emas' },
    2: { title: 'Juara 2', metal: 'Perak' },
    3: { title: 'Juara 3', metal: 'Perunggu' },
  };

  const championBannerHtml =
    t.status === 'completed' && t.podium.length > 0
      ? `
        <section class="surface-card stage-card" style="margin-bottom:16px;">
          <div class="stage-header" style="margin-bottom:12px;">
            <div style="display:flex; align-items:center; gap:12px;">
              <img src="/assets/icons/trophy.svg" alt="" width="44" height="44" style="flex-shrink:0;" />
              <div>
                <p class="eyebrow">Turnamen Selesai · Podium Resmi</p>
                <h2>Juara ${esc(t.name)}: ${esc(t.champion?.playerName ?? '-')} (${t.champion?.score ?? 0} Koin)</h2>
              </div>
            </div>
            <span class="tag tag-podium-1">Juara Turnamen</span>
          </div>
          <div class="podium-grid" style="margin-bottom:0;">
            ${t.podium
              .map((row) => {
                const meta = podiumMeta[row.rank] ?? { title: `#${row.rank}`, metal: '' };
                return `
                  <div class="podium-card podium-rank-${row.rank}">
                    <div class="podium-card-head">
                      <span class="podium-medal podium-medal-${row.rank}">#${row.rank}</span>
                      <span class="tag tag-podium-${row.rank}">${esc(meta.title)} · ${esc(meta.metal)}</span>
                    </div>
                    <div style="font-weight:700; font-size:1.05rem;">${esc(row.playerName)}</div>
                    <div style="display:flex; align-items:center; gap:6px; font-family:var(--font-mono); font-size:1.15rem; font-weight:700;">
                      <img src="/assets/icons/coin.svg" alt="" width="18" height="18" />
                      <span>${row.score} Koin</span>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>
      `
      : '';

  const organizerBarHtml =
    state.isJudgeVerified && !state.projectorMode && t.status !== 'completed' && activeRound
      ? `
        <section class="surface-card stage-card judge-audit-card" style="margin-bottom:16px;">
          <div class="stage-header" style="margin-bottom:10px;">
            <div>
              <p class="eyebrow" style="margin-bottom:2px;">Kendali Multi-Meja Panitia</p>
              <h3 style="font-size:1.08rem;">
                Babak Aktif: ${esc(activeRound.name)} (${finishedInActive}/${totalInActive} Meja Selesai)
              </h3>
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button
                id="btn-spawn-all-rooms"
                class="btn btn-primary btn-sm"
                type="button"
                ${hasPendingRoomsInActive ? '' : 'disabled'}
              >
                Buat Semua Room ${esc(activeRound.name)}
              </button>
              <button
                id="btn-start-all-ready"
                class="btn btn-gold btn-sm"
                type="button"
                ${readyLobbyCount > 0 ? '' : 'disabled'}
              >
                Mulai Semua Meja Siap (${readyLobbyCount})
              </button>
              ${
                nextRound
                  ? `
                  <button
                    id="btn-advance-round"
                    class="btn btn-primary btn-sm"
                    type="button"
                    ${allFinishedInActive && !activeRound.completed ? '' : 'disabled'}
                  >
                    Loloskan ke ${esc(nextRound.name)} →
                  </button>
                `
                  : ''
              }
            </div>
          </div>
          <p class="muted-text" style="font-size:0.8rem;">
            Tips: Klik <strong>Buat Semua Room</strong> untuk membuat seluruh meja serentak, bagikan kode room ke masing-masing kelompok, lalu pantau seluruh meja &amp; <strong>Live Leaderboard</strong> di bawah secara real-time.
            ${
              activeRound.wildcardsCount > 0
                ? ` Babak ini meloloskan <strong>Top ${activeRound.tables[0]?.qualifiersCount ?? 1}/meja + ${activeRound.wildcardsCount} Wildcard</strong> skor tertinggi (total ${activeRound.targetAdvancers} peserta).`
                : activeRound.targetAdvancers > 0
                ? ` Babak ini meloloskan <strong>Top ${activeRound.tables[0]?.qualifiersCount ?? 1} dari tiap meja</strong> (total ${activeRound.targetAdvancers} peserta).`
                : ''
            }
          </p>
        </section>
      `
      : '';

  const viewNavHtml = `
    <div class="td-nav-strip">
      <div class="td-view-tabs" role="tablist" aria-label="Mode tampilan turnamen">
        <button
          id="tab-view-dashboard"
          type="button"
          role="tab"
          aria-selected="${state.viewMode === 'dashboard' ? 'true' : 'false'}"
          class="td-view-tab ${state.viewMode === 'dashboard' ? 'is-active' : ''}"
        >
          Dashboard Meja &amp; Leaderboard Live
        </button>
        <button
          id="tab-view-bracket"
          type="button"
          role="tab"
          aria-selected="${state.viewMode === 'bracket' ? 'true' : 'false'}"
          class="td-view-tab ${state.viewMode === 'bracket' ? 'is-active' : ''}"
        >
          Pohon Bracket Babak
        </button>
      </div>

      ${
        state.viewMode === 'dashboard'
          ? `
            <div class="td-round-pills" aria-label="Pilih babak dashboard">
              ${t.rounds
                .map((r) => {
                  const isSel = r.roundIndex === selectedRoundIdx;
                  const isCurr = r.roundIndex === t.currentRoundIndex && t.status !== 'completed';
                  return `
                    <button
                      type="button"
                      class="btn btn-sm ${isSel ? 'btn-primary' : 'btn-ghost'} btn-td-round-tab"
                      data-round-index="${r.roundIndex}"
                    >
                      ${isCurr ? '<span class="td-round-live-dot"></span>' : ''}
                      ${esc(r.name)}${r.completed ? ' ✓' : ''}
                    </button>
                  `;
                })
                .join('')}
            </div>
          `
          : ''
      }
    </div>
  `;

  const shareOrigin = getShareBaseOrigin();

  const mainContentHtml =
    state.viewMode === 'dashboard'
      ? renderFullTableDashboardHtml(t, {
          selectedRoundIndex: selectedRoundIdx,
          tableStatusFilter: state.tableStatusFilter,
          searchQuery: state.searchQuery,
          shareOrigin,
          isJudgeVerified: state.isJudgeVerified,
          judgeKey: state.judgeKey,
          projectorMode: state.projectorMode,
          wsStatus: state.wsStatus,
          lastUpdateLabel: formatClockTime(state.lastLiveUpdateAt || t.updatedAt),
          deltasMap: state.leaderboardDeltasMap,
          highlightedTableId: state.highlightedTableId,
        })
      : `
        <div class="bracket-board">
          ${t.rounds
            .map((round) => {
              const isCurrent = round.roundIndex === t.currentRoundIndex && t.status !== 'completed';
              const roundBadge = round.completed
                ? '<span class="tag tag-purple">Selesai</span>'
                : isCurrent
                ? '<span class="tag tag-emerald">Aktif</span>'
                : '<span class="tag">Berikutnya</span>';

              const ruleSubtitle = round.isFinal
                ? 'Menentukan Juara 1, 2, dan 3 Turnamen'
                : round.wildcardsCount > 0
                ? `Lolos: Top ${round.tables[0]?.qualifiersCount ?? 1}/meja + ${round.wildcardsCount} Wildcard (${round.targetAdvancers} org)`
                : `Lolos: Top ${round.tables[0]?.qualifiersCount ?? 1} per meja (${round.targetAdvancers} org)`;

              return `
                <div class="bracket-round-col ${isCurrent ? 'is-current-round' : ''}">
                  <div class="bracket-round-head">
                    <div>
                      <h3 style="font-size:1rem;">${esc(round.name)}</h3>
                      <div style="font-size:0.75rem; color:var(--ink-muted);">${esc(ruleSubtitle)}</div>
                    </div>
                    ${roundBadge}
                  </div>

                  <div class="bracket-tables-stack">
                    ${round.tables
                      .map((table) => renderTableCardHtml(t, round, table, shareOrigin))
                      .join('')}
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;

  els.bracketMain.innerHTML =
    championBannerHtml + organizerBarHtml + viewNavHtml + mainContentHtml;

  // Bind View Mode & Round Switcher
  els.bracketMain.querySelector('#tab-view-dashboard')?.addEventListener('click', () => {
    state.viewMode = 'dashboard';
    renderAll();
  });
  els.bracketMain.querySelector('#tab-view-bracket')?.addEventListener('click', () => {
    state.viewMode = 'bracket';
    renderAll();
  });
  els.bracketMain.querySelectorAll('.btn-td-round-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedRoundIndex = Number(btn.getAttribute('data-round-index') ?? 0);
      renderAll();
    });
  });

  // Bind Dashboard filters & search
  els.bracketMain.querySelectorAll('.btn-td-status-filter').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tableStatusFilter = btn.getAttribute('data-status') || 'all';
      renderAll();
    });
  });

  const searchInput = els.bracketMain.querySelector('#input-td-search');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderAll();
    });
    if (preserveSearchFocus) {
      searchInput.focus();
      if (typeof searchSelStart === 'number' && typeof searchSelEnd === 'number') {
        try {
          searchInput.setSelectionRange(searchSelStart, searchSelEnd);
        } catch {
          // Abaikan jika browser tidak mendukung setSelectionRange pada input[type=search]
        }
      }
    }
  }

  // Bind Leaderboard row -> scroll & sorot meja
  els.bracketMain.querySelectorAll('[data-focus-table]').forEach((btn) => {
    btn.addEventListener('click', () => {
      focusTableFromLeaderboard(btn.getAttribute('data-focus-table'));
    });
  });

  // Bind Panitia mass actions
  els.bracketMain.querySelector('#btn-spawn-all-rooms')?.addEventListener('click', async () => {
    try {
      const res = await apiRequest(
        `/api/tournaments/${encodeURIComponent(t.code)}/rounds/${activeRound.roundIndex}/spawn-rooms`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      showToast(`Seluruh room untuk ${activeRound.name} berhasil dibuat!`, 'success');
      applyIncomingTournament(res.tournament, false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal membuat room.', 'error');
    }
  });

  els.bracketMain.querySelector('#btn-start-all-ready')?.addEventListener('click', async () => {
    try {
      const res = await apiRequest(
        `/api/tournaments/${encodeURIComponent(t.code)}/rounds/${activeRound.roundIndex}/start-all`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      showToast(`${res.startedCount} meja berhasil dimulai serentak!`, 'success');
      applyIncomingTournament(res.tournament, false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memulai meja.', 'error');
    }
  });

  els.bracketMain.querySelector('#btn-advance-round')?.addEventListener('click', async () => {
    try {
      const res = await apiRequest(
        `/api/tournaments/${encodeURIComponent(t.code)}/rounds/${activeRound.roundIndex}/advance`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      showToast(`Peserta lolos berhasil dipindahkan ke ${nextRound?.name ?? 'babak berikutnya'}!`, 'success');
      applyIncomingTournament(res.tournament, false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal melanjutkan babak.', 'error');
    }
  });

  // Bind per-table actions
  els.bracketMain.querySelectorAll('.btn-copy-table-link').forEach((btn) => {
    btn.addEventListener('click', () => {
      copyToClipboard(btn.getAttribute('data-url') ?? '', 'Link Meja');
    });
  });

  els.bracketMain.querySelectorAll('.btn-fill-table-bots').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const tableId = btn.getAttribute('data-table-id');
      if (!tableId) return;
      try {
        const res = await apiRequest(
          `/api/tournaments/${encodeURIComponent(t.code)}/tables/${encodeURIComponent(tableId)}/fill-bots`,
          { method: 'POST', body: JSON.stringify({}) }
        );
        showToast('Kursi meja diisi Bot AI untuk simulasi/testing!', 'success');
        applyIncomingTournament(res.tournament, false);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Gagal mengisi Bot.', 'error');
      }
    });
  });

  els.bracketMain.querySelectorAll('.btn-start-table').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const tableId = btn.getAttribute('data-table-id');
      if (!tableId) return;
      try {
        const res = await apiRequest(
          `/api/tournaments/${encodeURIComponent(t.code)}/tables/${encodeURIComponent(tableId)}/start`,
          { method: 'POST', body: JSON.stringify({}) }
        );
        showToast('Pertandingan meja dimulai!', 'success');
        applyIncomingTournament(res.tournament, false);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Gagal memulai meja.', 'error');
      }
    });
  });

  els.bracketMain.querySelectorAll('.btn-manual-result').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tableId = btn.getAttribute('data-table-id');
      for (const r of t.rounds) {
        const found = r.tables.find((tb) => tb.id === tableId);
        if (found) {
          openManualResultModal(found);
          break;
        }
      }
    });
  });

  updateLiveTimerElements(els.bracketMain);
}

function renderTableCardHtml(t, round, table, shareOrigin) {
  let statusBadge = '<span class="tag">Menunggu</span>';
  if (table.status === 'lobby') {
    statusBadge = `<span class="tag tag-gold">Lobby · ${table.livePlayerCount}/${table.assignedPlayers.length || 4}</span>`;
  } else if (table.status === 'playing') {
    const phaseShort = PHASE_LABELS[table.livePhase] ?? table.livePhase ?? 'Main';
    statusBadge = `<span class="tag tag-emerald">M${table.liveWeek}/${table.liveMaxWeeks} · ${esc(phaseShort.replace(/^Fase \d+ · /, ''))}</span>`;
  } else if (table.status === 'finished') {
    statusBadge = `<span class="tag tag-purple">Selesai${table.isManualResult ? ' (Manual)' : ''}</span>`;
  }

  const joinUrl = table.roomCode ? `${shareOrigin}/?room=${table.roomCode}` : '';
  const watchUrl = table.roomCode ? `/spectator?room=${table.roomCode}` : '';
  const judgeUrl =
    table.roomCode && state.isJudgeVerified
      ? `/pengawas/meja?key=${encodeURIComponent(state.judgeKey)}&room=${table.roomCode}`
      : '';

  let rosterHtml = '';
  if (table.results.length > 0) {
    rosterHtml = `
      <div class="bracket-roster">
        ${table.results
          .map((r) => {
            const isFinalTop3 = round.isFinal && r.rank <= 3;
            const rowCls = isFinalTop3
              ? `is-final-rank-${r.rank}`
              : r.qualified
              ? 'is-qualified'
              : '';
            const badgeHtml = round.isFinal
              ? r.rank <= 3
                ? `<span class="tag tag-podium-${r.rank}">Juara ${r.rank}</span>`
                : ''
              : r.qualified
              ? `<span class="tag ${r.qualificationReason === 'wildcard' ? 'tag-gold' : 'tag-emerald'}">${r.qualificationReason === 'wildcard' ? 'WILDCARD' : 'LOLOS'}</span>`
              : '';
            return `
              <div class="bracket-slot ${rowCls}">
                <div style="display:flex; align-items:center; gap:6px; min-width:0;">
                  <span style="font-family:var(--font-mono); font-weight:700; font-size:0.78rem;">#${r.rank}</span>
                  <span style="font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(r.playerName)}</span>
                  ${badgeHtml}
                </div>
                <span style="font-family:var(--font-mono); font-weight:700; font-size:0.84rem;">${r.score}</span>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  } else if (table.assignedPlayers.length > 0) {
    rosterHtml = `
      <div class="bracket-roster">
        ${table.assignedPlayers
          .map(
            (name, idx) => `
            <div class="bracket-slot">
              <div style="display:flex; align-items:center; gap:6px;">
                <span style="font-family:var(--font-mono); color:var(--ink-muted); font-size:0.76rem;">${idx + 1}.</span>
                <span style="font-weight:600;">${esc(name)}</span>
              </div>
              <span class="muted-text" style="font-size:0.74rem;">Terdaftar</span>
            </div>
          `
          )
          .join('')}
      </div>
    `;
  } else {
    rosterHtml = `
      <div class="bracket-roster">
        <div class="bracket-slot is-placeholder">
          <span class="muted-text" style="font-size:0.8rem;">Menunggu pemenang dari babak sebelumnya...</span>
        </div>
      </div>
    `;
  }

  const roomBarHtml = table.roomCode
    ? `
      <div class="bracket-room-bar">
        <div>
          <span style="font-size:0.7rem; color:var(--ink-muted); text-transform:uppercase; letter-spacing:0.06em;">Room</span>
          <strong style="font-family:var(--font-mono); font-size:0.98rem; margin-left:4px;">${esc(table.roomCode)}</strong>
        </div>
        <div style="display:flex; gap:5px; flex-wrap:wrap;">
          ${
            table.status === 'lobby'
              ? `<a href="/?room=${esc(table.roomCode)}" target="_blank" rel="noopener" class="btn btn-primary btn-sm" style="min-height:28px; padding:2px 8px; font-size:0.74rem;">Gabung</a>`
              : ''
          }
          <a href="${esc(watchUrl)}" target="_blank" rel="noopener" class="btn btn-ghost btn-sm" style="min-height:28px; padding:2px 8px; font-size:0.74rem;">Tonton</a>
          ${
            judgeUrl
              ? `<a href="${esc(judgeUrl)}" target="_blank" rel="noopener" class="btn btn-gold btn-sm" style="min-height:28px; padding:2px 8px; font-size:0.74rem;">Audit</a>`
              : ''
          }
          <button type="button" class="btn btn-ghost btn-sm btn-copy-table-link" data-url="${esc(joinUrl)}" style="min-height:28px; padding:2px 8px; font-size:0.74rem;">Salin</button>
        </div>
      </div>
    `
    : '';

  const organizerActionsHtml =
    state.isJudgeVerified && table.assignedPlayers.length >= 3 && !round.completed
      ? `
        <div class="bracket-table-actions">
          ${
            table.roomCode && table.status === 'lobby' && table.livePlayerCount < table.assignedPlayers.length
              ? `<button type="button" class="btn btn-ghost btn-sm btn-fill-table-bots" data-table-id="${esc(table.id)}" style="min-height:28px; padding:2px 8px; font-size:0.74rem;">+ Isi Bot</button>`
              : ''
          }
          ${
            table.roomCode && table.status === 'lobby' && table.livePlayerCount >= 3
              ? `<button type="button" class="btn btn-primary btn-sm btn-start-table" data-table-id="${esc(table.id)}" style="min-height:28px; padding:2px 8px; font-size:0.74rem;">Mulai Meja</button>`
              : ''
          }
          <button type="button" class="btn btn-secondary btn-sm btn-manual-result" data-table-id="${esc(table.id)}" style="min-height:28px; padding:2px 8px; font-size:0.74rem;">
            ${table.results.length > 0 ? 'Edit Skor' : 'Skor Manual'}
          </button>
        </div>
      `
      : '';

  return `
    <article class="surface-card bracket-table-card ${table.status === 'finished' ? 'is-finished' : ''}">
      <div class="bracket-table-head">
        <strong>${esc(table.label)}</strong>
        ${statusBadge}
      </div>
      ${roomBarHtml}
      ${rosterHtml}
      ${organizerActionsHtml}
    </article>
  `;
}

function openRulesModal() {
  els.rulesBackdrop.classList.remove('hidden');
  renderRulesModal(
    els.rulesContent,
    metadata,
    state.activeRulesTab,
    (nextTab) => {
      state.activeRulesTab = nextTab;
      openRulesModal();
    },
    () => els.rulesBackdrop.classList.add('hidden')
  );
}

function renderAll() {
  if (!state.activeTournament) {
    els.viewHome.classList.remove('hidden');
    els.viewBracket.classList.add('hidden');
    renderRoleStatus();
    renderTournamentsList();
    return;
  }

  els.viewHome.classList.add('hidden');
  els.viewBracket.classList.remove('hidden');
  renderTournamentBracketView();
}

async function bootstrap() {
  try {
    const [metaRes, netRes] = await Promise.all([
      fetch('/api/metadata'),
      fetch('/api/network-info'),
    ]);
    if (metaRes.ok) metadata = await metaRes.json();
    if (netRes.ok) {
      networkInfo = await netRes.json();
      const playerPortLink = document.getElementById('link-tourney-player-port');
      const pubOrigin = getShareBaseOrigin();
      if (playerPortLink && networkInfo?.publicPort) {
        playerPortLink.href = pubOrigin;
        playerPortLink.textContent = `Port Pemain (:${networkInfo.publicPort}) ↗`;
        playerPortLink.classList.remove('hidden');
      }
    }
  } catch {
    // fallback
  }

  const params = new URLSearchParams(window.location.search);
  const keyFromUrl = params.get('key');
  const codeFromUrl = params.get('code');
  const viewFromUrl = params.get('view');
  const projectorFromUrl = params.get('projector');

  if (viewFromUrl === 'bracket') {
    state.viewMode = 'bracket';
  }
  if (projectorFromUrl === '1' || projectorFromUrl === 'true') {
    state.projectorMode = true;
  }

  connectTournamentWs();

  if (keyFromUrl) {
    await verifyJudgeKey(keyFromUrl, true);
  } else {
    renderRoleStatus();
  }

  await fetchTournamentsList();
  if (codeFromUrl) {
    await fetchActiveTournament(codeFromUrl, true);
  }

  els.btnRefreshTournaments?.addEventListener('click', fetchTournamentsList);
  els.btnOpenTourneyCode?.addEventListener('click', () => {
    fetchActiveTournament(els.inputTourneyCode.value, false);
  });
  els.inputTourneyCode?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') els.btnOpenTourneyCode?.click();
  });

  els.btnVerifyJudge?.addEventListener('click', () => {
    verifyJudgeKey(els.inputJudgeKey.value, false);
  });
  els.inputJudgeKey?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') els.btnVerifyJudge?.click();
  });
  els.btnClearJudge?.addEventListener('click', async () => {
    state.judgeKey = '';
    state.isJudgeVerified = false;
    els.inputJudgeKey.value = '';
    renderRoleStatus();
    syncTournamentWatch();
    if (state.activeCode) {
      await fetchActiveTournament(state.activeCode, true);
    } else {
      renderAll();
    }
    showToast('Kembali ke Mode Papan Dashboard & Bracket Publik.', 'info');
  });

  document.querySelectorAll('.btn-fill-sample').forEach((btn) => {
    btn.addEventListener('click', () => {
      const count = Number(btn.getAttribute('data-count')) || 12;
      const list = Array.from({ length: count }, (_, i) => SAMPLE_NAMES[i] ?? `Peserta ${i + 1}`);
      els.inputPlayers.value = list.join('\n');
      updateMakerPreview();
    });
  });

  els.inputPlayers?.addEventListener('input', updateMakerPreview);
  els.selectTableSize?.addEventListener('change', updateMakerPreview);
  els.selectFinalSize?.addEventListener('change', updateMakerPreview);

  els.btnCreate?.addEventListener('click', async () => {
    const participants = parseParticipantsText(els.inputPlayers.value);
    if (participants.length < 3) {
      showToast('Masukkan minimal 3 nama peserta unik.', 'error');
      return;
    }
    try {
      const res = await apiRequest('/api/tournaments', {
        method: 'POST',
        body: JSON.stringify({
          name: els.inputName.value.trim() || 'Stocklab Championship',
          participants,
          preferredTableSize: Number(els.selectTableSize.value) || 4,
          finalTableSize: Number(els.selectFinalSize.value) || 4,
          timerConfig: { preset: els.selectTimer.value || 'standard' },
          shuffleParticipants: Boolean(els.chkShuffle.checked),
        }),
      });
      state.viewMode = 'dashboard';
      applyIncomingTournament(res.tournament, false);
      syncTournamentWatch();
      showToast(`Turnamen ${res.tournament.code} berhasil dibuat!`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal membuat turnamen.', 'error');
    }
  });

  els.btnRules?.addEventListener('click', openRulesModal);
  els.rulesBackdrop?.addEventListener('click', (e) => {
    if (e.target === els.rulesBackdrop) els.rulesBackdrop.classList.add('hidden');
  });
  els.manualBackdrop?.addEventListener('click', (e) => {
    if (e.target === els.manualBackdrop) closeManualResultModal();
  });

  // Update live countdown timer di semua kartu meja tiap 1 detik tanpa re-render DOM penuh
  timerTickHandle = window.setInterval(() => {
    if (state.activeTournament && state.viewMode === 'dashboard') {
      updateLiveTimerElements(els.bracketMain);
    }
  }, 1000);

  // Fallback sync ringan (ketika di halaman daftar turnamen, atau bila WS sedang reconnect)
  pollHandle = window.setInterval(() => {
    if (!state.activeCode) {
      fetchTournamentsList();
    } else if (!ws || ws.readyState !== WebSocket.OPEN) {
      fetchActiveTournament(state.activeCode, true);
    }
  }, 4000);
}

bootstrap();
