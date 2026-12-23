import { playTimerTick } from './sfx.js';
import { esc } from './utils.js';

const snapshot = {
  enabled: true,
  active: false,
  phase: 'lobby',
  turnKey: '',
  label: '',
  durationMs: 0,
  remainingAtSync: 0,
  readLockAtSync: 0,
  paused: false,
  syncedAtLocal: Date.now(),
};

let tickerId = null;
let lastTickedKey = '';

export function syncTimerSnapshot(timer) {
  snapshot.syncedAtLocal = Date.now();
  if (!timer) {
    snapshot.active = false;
    snapshot.enabled = false;
    snapshot.durationMs = 0;
    snapshot.remainingAtSync = 0;
    snapshot.readLockAtSync = 0;
    snapshot.paused = false;
    snapshot.label = '';
    snapshot.phase = 'lobby';
    snapshot.turnKey = '';
    return;
  }

  snapshot.enabled = Boolean(timer.enabled);
  snapshot.active = Boolean(timer.active);
  snapshot.phase = timer.phase ?? 'lobby';
  snapshot.turnKey = timer.turnKey ?? '';
  snapshot.label = timer.label ?? '';
  snapshot.durationMs = Number(timer.durationMs ?? 0);
  snapshot.remainingAtSync = Math.max(0, Number(timer.remainingMs ?? 0));
  snapshot.readLockAtSync = Math.max(0, Number(timer.readLockRemainingMs ?? 0));
  snapshot.paused = Boolean(timer.paused);
}

export function getLiveTimerValues() {
  if (!snapshot.enabled || !snapshot.active) {
    return {
      enabled: snapshot.enabled,
      active: false,
      paused: false,
      phase: snapshot.phase,
      label: snapshot.label,
      remainingMs: 0,
      remainingSec: 0,
      readLockRemainingMs: 0,
      readLockSec: 0,
      progressPct: 0,
      urgency: 'normal',
    };
  }

  const elapsed = snapshot.paused ? 0 : Math.max(0, Date.now() - snapshot.syncedAtLocal);
  const remainingMs = Math.max(0, snapshot.remainingAtSync - elapsed);
  const readLockRemainingMs = Math.max(0, snapshot.readLockAtSync - elapsed);
  const remainingSec = Math.ceil(remainingMs / 1000);
  const readLockSec = Math.ceil(readLockRemainingMs / 1000);
  const progressPct =
    snapshot.durationMs > 0
      ? Math.max(0, Math.min(100, (remainingMs / snapshot.durationMs) * 100))
      : 0;

  let urgency = 'normal';
  if (snapshot.paused) {
    urgency = 'paused';
  } else if (remainingSec <= 3) {
    urgency = 'urgent';
  } else if (remainingSec <= 5) {
    urgency = 'warn';
  }

  return {
    enabled: true,
    active: true,
    paused: snapshot.paused,
    phase: snapshot.phase,
    label: snapshot.label,
    remainingMs,
    remainingSec,
    readLockRemainingMs,
    readLockSec,
    progressPct,
    urgency,
  };
}

export function formatTimerSeconds(sec, paused = false) {
  const s = Math.max(0, Math.floor(sec));
  return paused ? `DIJEDA ${s} dtk` : `${s} dtk`;
}

export function renderTimerPillHtml(timer, canControlPause = false) {
  if (!timer) return '';
  if (!timer.enabled) {
    return `<span class="tag" title="Permainan ini berjalan tanpa batas waktu per fase">Timer: Bebas</span>`;
  }
  if (!timer.active) {
    return '';
  }

  const live = getLiveTimerValues();
  const urgencyClass =
    live.urgency === 'paused'
      ? 'is-paused'
      : live.urgency === 'urgent'
      ? 'is-urgent'
      : live.urgency === 'warn'
      ? 'is-warn'
      : '';

  return `
    <div class="timer-cluster">
      <div class="timer-pill ${urgencyClass}" data-timer-pill="1" title="Hitung mundur tersinkron server">
        <div class="timer-pill-row">
          <span class="timer-pill-label">${esc(live.label || 'Timer')}</span>
          <span class="timer-pill-value" data-timer-text="1">${esc(formatTimerSeconds(live.remainingSec, live.paused))}</span>
        </div>
        <div class="timer-progress-track">
          <div class="timer-progress-fill" data-timer-bar="1" style="width:${live.progressPct.toFixed(1)}%;"></div>
        </div>
      </div>
      ${
        canControlPause
          ? `
          <button
            id="btn-toggle-pause-timer"
            class="btn btn-sm ${live.paused ? 'btn-primary' : 'btn-secondary'}"
            type="button"
            title="${live.paused ? 'Lanjutkan hitungan timer' : 'Jeda timer sementara (Host/Juri)'}"
          >
            ${live.paused ? '▶ Lanjut' : 'Jeda'}
          </button>
        `
          : ''
      }
    </div>
  `;
}

export function renderModalTimerBadgeHtml() {
  const live = getLiveTimerValues();
  if (!live.enabled || !live.active) return '';
  const urgencyClass =
    live.urgency === 'paused'
      ? 'is-paused'
      : live.urgency === 'urgent'
      ? 'is-urgent'
      : live.urgency === 'warn'
      ? 'is-warn'
      : '';
  return `
    <span class="timer-mini-badge ${urgencyClass}" data-timer-pill="1">
      ⏱ <span data-timer-text="1">${esc(formatTimerSeconds(live.remainingSec, live.paused))}</span>
    </span>
  `;
}

export function refreshTimerDom() {
  const live = getLiveTimerValues();

  if (
    live.active &&
    !live.paused &&
    live.remainingSec >= 1 &&
    live.remainingSec <= 3 &&
    snapshot.turnKey
  ) {
    const tickKey = `${snapshot.turnKey}_${live.remainingSec}`;
    if (tickKey !== lastTickedKey) {
      lastTickedKey = tickKey;
      playTimerTick(true);
    }
  }

  document.querySelectorAll('[data-timer-pill]').forEach((el) => {
    el.classList.toggle('is-paused', live.urgency === 'paused');
    el.classList.toggle('is-urgent', live.urgency === 'urgent');
    el.classList.toggle('is-warn', live.urgency === 'warn');
  });

  document.querySelectorAll('[data-timer-text]').forEach((el) => {
    el.textContent = formatTimerSeconds(live.remainingSec, live.paused);
  });

  document.querySelectorAll('[data-timer-bar]').forEach((el) => {
    el.style.width = `${live.progressPct.toFixed(1)}%`;
  });

  document.querySelectorAll('[data-econ-read-lock-banner]').forEach((el) => {
    if (live.active && live.phase === 'economy' && live.readLockSec > 0) {
      el.classList.remove('hidden');
      const secSpan = el.querySelector('[data-econ-lock-sec]');
      if (secSpan) {
        secSpan.textContent = String(live.readLockSec);
      }
    } else {
      el.classList.add('hidden');
    }
  });

  document.querySelectorAll('[data-econ-lock-btn]').forEach((btn) => {
    const forceDisabled = btn.getAttribute('data-force-disabled') === 'true';
    const readyLabel = btn.getAttribute('data-ready-label') ?? btn.textContent ?? '';
    if (live.active && live.phase === 'economy' && live.readLockSec > 0) {
      btn.disabled = true;
      btn.textContent = live.paused
        ? `Timer Dijeda (Kunci baca ${live.readLockSec} dtk)`
        : `Baca Efek Kartu (${live.readLockSec} dtk)`;
    } else {
      btn.disabled = forceDisabled;
      btn.textContent = readyLabel;
    }
  });
}

export function startTimerTicker() {
  if (tickerId !== null) return;
  tickerId = window.setInterval(refreshTimerDom, 120);
}
