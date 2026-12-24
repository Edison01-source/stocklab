const MUTE_STORAGE_KEY = 'stocklab_sfx_muted_v1';

let audioCtx = null;
let muted = false;
let unlocked = false;

try {
  muted = localStorage.getItem(MUTE_STORAGE_KEY) === '1';
} catch {
  muted = false;
}

function getAudioContext() {
  if (muted) return null;
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    try {
      audioCtx = new Ctx();
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function initAudioUnlock() {
  if (unlocked || typeof window === 'undefined') return;
  const unlock = () => {
    unlocked = true;
    if (!muted) {
      getAudioContext();
    }
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
}

export function isSoundMuted() {
  return muted;
}

export function toggleSoundMuted() {
  muted = !muted;
  try {
    localStorage.setItem(MUTE_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // ignore storage errors
  }
  if (!muted) {
    getAudioContext();
    playClick();
  }
  return muted;
}

function scheduleTone(ctx, { freq, endFreq, startOffset = 0, duration = 0.14, type = 'sine', gain = 0.08 }) {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (endFreq !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
  }
  g.gain.setValueAtTime(0.0001, now);
  g.gain.linearRampToValueAtTime(gain, now + Math.min(0.015, duration * 0.25));
  g.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  osc.connect(g);
  g.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

function scheduleNoiseBurst(ctx, { startOffset = 0, duration = 0.06, filterFreq = 1600, gain = 0.045 }) {
  const now = ctx.currentTime + startOffset;
  const sampleCount = Math.max(1, Math.floor(ctx.sampleRate * duration));
  const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < sampleCount; i++) {
    data[i] = (Math.random() * 2 - 1) * (1 - i / sampleCount);
  }
  const src = ctx.createBufferSource();
  src.buffer = buffer;

  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(filterFreq, now);
  filter.Q.setValueAtTime(1.2, now);

  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, now);
  g.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  src.connect(filter);
  filter.connect(g);
  g.connect(ctx.destination);
  src.start(now);
  src.stop(now + duration + 0.01);
}

export function playClick() {
  const ctx = getAudioContext();
  if (!ctx) return;
  scheduleTone(ctx, { freq: 520, endFreq: 340, duration: 0.045, type: 'triangle', gain: 0.04 });
}

export function playCardFlip(delaySec = 0) {
  const ctx = getAudioContext();
  if (!ctx) return;
  scheduleNoiseBurst(ctx, { startOffset: delaySec, duration: 0.075, filterFreq: 1900, gain: 0.055 });
  scheduleTone(ctx, {
    startOffset: delaySec + 0.015,
    freq: 300,
    endFreq: 680,
    duration: 0.07,
    type: 'triangle',
    gain: 0.035,
  });
}

export function playCoinGain() {
  const ctx = getAudioContext();
  if (!ctx) return;
  scheduleTone(ctx, { freq: 1174.66, duration: 0.09, type: 'sine', gain: 0.07 }); // D6
  scheduleTone(ctx, { startOffset: 0.07, freq: 1567.98, duration: 0.16, type: 'sine', gain: 0.08 }); // G6
  scheduleTone(ctx, { startOffset: 0.13, freq: 2093.0, duration: 0.18, type: 'triangle', gain: 0.045 }); // C7
}

export function playCoinSpend() {
  const ctx = getAudioContext();
  if (!ctx) return;
  scheduleTone(ctx, { freq: 659.25, endFreq: 493.88, duration: 0.09, type: 'triangle', gain: 0.065 });
  scheduleTone(ctx, { startOffset: 0.06, freq: 440, endFreq: 330, duration: 0.11, type: 'sine', gain: 0.05 });
}

export function playPriceUp() {
  const ctx = getAudioContext();
  if (!ctx) return;
  scheduleTone(ctx, { freq: 523.25, duration: 0.08, type: 'triangle', gain: 0.055 });
  scheduleTone(ctx, { startOffset: 0.065, freq: 659.25, duration: 0.12, type: 'triangle', gain: 0.06 });
}

export function playPriceDown() {
  const ctx = getAudioContext();
  if (!ctx) return;
  scheduleTone(ctx, { freq: 440, duration: 0.09, type: 'triangle', gain: 0.05 });
  scheduleTone(ctx, { startOffset: 0.07, freq: 349.23, duration: 0.13, type: 'triangle', gain: 0.055 });
}

export function playTimerTick(urgent = false) {
  const ctx = getAudioContext();
  if (!ctx) return;
  scheduleTone(ctx, {
    freq: urgent ? 980 : 720,
    endFreq: urgent ? 840 : 620,
    duration: 0.045,
    type: 'square',
    gain: urgent ? 0.032 : 0.018,
  });
}

export function playStockCrash() {
  const ctx = getAudioContext();
  if (!ctx) return;
  scheduleNoiseBurst(ctx, { startOffset: 0, duration: 0.24, filterFreq: 480, gain: 0.09 });
  scheduleTone(ctx, { freq: 240, endFreq: 58, duration: 0.42, type: 'sawtooth', gain: 0.085 });
  scheduleTone(ctx, { startOffset: 0.08, freq: 185, endFreq: 48, duration: 0.38, type: 'triangle', gain: 0.08 });
}

export function playStockSplit() {
  const ctx = getAudioContext();
  if (!ctx) return;
  const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];
  notes.forEach((freq, idx) => {
    scheduleTone(ctx, {
      startOffset: idx * 0.075,
      freq,
      duration: 0.22,
      type: idx % 2 === 0 ? 'triangle' : 'sine',
      gain: 0.065,
    });
  });
}

export function playVictoryFanfare() {
  const ctx = getAudioContext();
  if (!ctx) return;
  const chord = [
    { freq: 523.25, t: 0, d: 0.18 },
    { freq: 659.25, t: 0.12, d: 0.18 },
    { freq: 783.99, t: 0.24, d: 0.2 },
    { freq: 1046.5, t: 0.36, d: 0.55 },
    { freq: 783.99, t: 0.36, d: 0.55 },
    { freq: 659.25, t: 0.36, d: 0.55 },
  ];
  for (const n of chord) {
    scheduleTone(ctx, {
      startOffset: n.t,
      freq: n.freq,
      duration: n.d,
      type: 'triangle',
      gain: 0.065,
    });
  }
}

export function playCardDeal(delaySec = 0) {
  const ctx = getAudioContext();
  if (!ctx) return;
  scheduleTone(ctx, {
    startOffset: delaySec,
    freq: 310,
    endFreq: 690,
    duration: 0.065,
    type: 'triangle',
    gain: 0.05,
  });
  scheduleTone(ctx, {
    startOffset: delaySec + 0.025,
    freq: 1180,
    endFreq: 760,
    duration: 0.045,
    type: 'sine',
    gain: 0.028,
  });
}

export function playCoinClink(delaySec = 0) {
  const ctx = getAudioContext();
  if (!ctx) return;
  scheduleTone(ctx, {
    startOffset: delaySec,
    freq: 2240,
    endFreq: 2560,
    duration: 0.08,
    type: 'sine',
    gain: 0.045,
  });
  scheduleTone(ctx, {
    startOffset: delaySec + 0.045,
    freq: 3120,
    endFreq: 2940,
    duration: 0.095,
    type: 'triangle',
    gain: 0.032,
  });
}

