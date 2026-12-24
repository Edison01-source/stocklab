import {
  showImpactBanner,
  spawnConfettiBurst,
  spawnFloatingCoinDelta,
} from './fx.js';
import {
  playCardFlip,
  playCoinGain,
  playCoinSpend,
  playPriceDown,
  playPriceUp,
  playStockCrash,
  playStockSplit,
} from './sfx.js';
import {
  animateEconomyCardSwap,
  animateEconomyStepTabletop,
} from './tabletopFx.js';
import { ASSET_NAMES } from './utils.js';

const STEP_INTERVAL_MS = 1300;
const SWAP_STEP_INTERVAL_MS = 2200;
const SWAP_REVEAL_PAUSE_MS = 650;

const playback = {
  key: '',
  stepIndex: 0,
  revealedSlots: new Set(),
  newlyFlippedSlot: null,
  isPlaying: false,
  isComplete: false,
  timerHandle: null,
  swapTimerHandle: null,
  swapPhase: 'swapped', // 'pre_swap' | 'swapping' | 'swapped'
  swapLandedSlots: new Set(),
  lastFxStepKey: '',
};

function clearTimer() {
  if (playback.timerHandle) {
    window.clearTimeout(playback.timerHandle);
    playback.timerHandle = null;
  }
  if (playback.swapTimerHandle) {
    window.clearTimeout(playback.swapTimerHandle);
    playback.swapTimerHandle = null;
  }
}

function getEconomyKey(state) {
  if (!state || state.phase !== 'economy' || !state.lastEconomySummary) return '';
  return `${state.roomCode}_w${state.lastEconomySummary.week}`;
}

function getSwapStepIndex(steps) {
  return (steps ?? []).findIndex((s) => Boolean(s?.swapInfo));
}

function revealSlotForStep(step, summary) {
  if (!step) return;
  if (step.swapInfo) {
    playback.revealedSlots.add(step.swapInfo.fromSlotIndex);
    playback.revealedSlots.add(step.swapInfo.toSlotIndex);
    return;
  }
  if (typeof step.slotIndex === 'number' && step.slotIndex >= 0 && step.slotIndex < 4) {
    playback.revealedSlots.add(step.slotIndex);
    // Jika kartu ini hasil tukar World Oil Regulation, tampilkan juga kartu pasangan yang bertukar
    const slotObj = summary?.slots?.[step.slotIndex];
    if (slotObj?.swappedFromSector && summary?.slots) {
      const pair = summary.slots.find((s) => s.sector === slotObj.swappedFromSector);
      if (pair) playback.revealedSlots.add(pair.slotIndex);
    }
  }
}

function scheduleSwapSlideIfNeeded(step, key, getState, onStepRender) {
  if (!step?.swapInfo) return;
  playback.swapPhase = 'pre_swap';
  playback.swapLandedSlots = new Set();

  const { fromSlotIndex, toSlotIndex } = step.swapInfo;
  playback.swapTimerHandle = window.setTimeout(() => {
    const latest = getState();
    if (!latest || getEconomyKey(latest) !== key) return;
    if (playback.swapPhase !== 'pre_swap') return;

    playback.swapPhase = 'swapping';
    animateEconomyCardSwap(fromSlotIndex, toSlotIndex, () => {
      const curr = getState();
      if (!curr || getEconomyKey(curr) !== key) return;
      playback.swapPhase = 'swapped';
      playback.swapLandedSlots = new Set([fromSlotIndex, toSlotIndex]);
      onStepRender();
    });
  }, SWAP_REVEAL_PAUSE_MS);
}

function triggerStepAudioAndVisualFx(state, step, newlyRevealedCard) {
  if (!state || !step) return;
  const fxKey = `${playback.key}_s${step.stepNumber}`;
  if (playback.lastFxStepKey === fxKey) return;
  playback.lastFxStepKey = fxKey;

  if (newlyRevealedCard) {
    playCardFlip(0);
  }
  animateEconomyStepTabletop(step);

  // Efek Crash / Split / Pergerakan Harga tepat pada kartu ini
  if (step.triggeredCrash) {
    const crashedNames = (step.affectedSectors ?? [])
      .filter((a) => a.triggeredCrash)
      .map((a) => ASSET_NAMES[a.sector] ?? a.sector)
      .join(' & ');
    window.setTimeout(() => {
      playStockCrash();
      showImpactBanner(
        'crash',
        'STOCK CRASH!',
        `Kartu "${step.cardTitle}" menjatuhkan ${crashedNames || 'saham'} melewati batas bawah — saham ditarik bank & harga kembali ke 5.`
      );
    }, 180);
  } else if (step.triggeredSplit) {
    const splitNames = (step.affectedSectors ?? [])
      .filter((a) => a.triggeredSplit)
      .map((a) => ASSET_NAMES[a.sector] ?? a.sector)
      .join(' & ');
    window.setTimeout(() => {
      playStockSplit();
      spawnConfettiBurst('split');
      showImpactBanner(
        'split',
        'STOCK SPLIT ×2!',
        `Kartu "${step.cardTitle}" melambungkan ${splitNames || 'saham'} melewati batas atas — saham pemilik dikali 2 & harga kembali ke 5!`
      );
    }, 180);
  } else if ((step.affectedSectors ?? []).length > 0) {
    const netDir = step.affectedSectors.reduce(
      (acc, a) => acc + (a.priceAfter - a.priceBefore),
      0
    );
    if (netDir > 0) {
      window.setTimeout(() => playPriceUp(), 160);
    } else if (netDir < 0) {
      window.setTimeout(() => playPriceDown(), 160);
    }
  }

  // Efek koin melayang khusus pemain yang sedang melihat layar (jika kartu ini mengubah koinnya)
  const myId = state.me?.id;
  if (myId && Array.isArray(step.playerImpacts)) {
    const myCoinDelta = step.playerImpacts
      .filter((imp) => imp.playerId === myId)
      .reduce((sum, imp) => sum + (imp.coinDelta || 0), 0);
    if (myCoinDelta !== 0) {
      window.setTimeout(() => {
        spawnFloatingCoinDelta(myCoinDelta);
        if (myCoinDelta > 0) {
          playCoinGain();
        } else {
          playCoinSpend();
        }
      }, 220);
    }
  }
}

function scheduleNextStep(getState, onStepRender) {
  if (playback.timerHandle) {
    window.clearTimeout(playback.timerHandle);
    playback.timerHandle = null;
  }
  if (!playback.isPlaying) return;
  const state = getState();
  const summary = state?.lastEconomySummary;
  const steps = summary?.steps ?? [];
  if (!state || state.phase !== 'economy' || steps.length === 0) {
    playback.isPlaying = false;
    return;
  }

  if (playback.stepIndex >= steps.length - 1) {
    playback.isPlaying = false;
    playback.isComplete = true;
    playback.swapPhase = 'swapped';
    for (let i = 0; i < 4; i++) playback.revealedSlots.add(i);
    onStepRender();
    return;
  }

  const currentStep = steps[playback.stepIndex];
  const waitMs = currentStep?.swapInfo ? SWAP_STEP_INTERVAL_MS : STEP_INTERVAL_MS;

  playback.timerHandle = window.setTimeout(() => {
    const latest = getState();
    const latestSummary = latest?.lastEconomySummary;
    const latestSteps = latestSummary?.steps ?? [];
    if (!latest || latest.phase !== 'economy' || getEconomyKey(latest) !== playback.key) {
      clearTimer();
      return;
    }

    const nextIdx = Math.min(latestSteps.length - 1, playback.stepIndex + 1);
    playback.stepIndex = nextIdx;
    playback.swapLandedSlots = new Set();
    const step = latestSteps[nextIdx];
    const wasRevealed =
      typeof step?.slotIndex === 'number' && playback.revealedSlots.has(step.slotIndex);
    playback.newlyFlippedSlot =
      typeof step?.slotIndex === 'number' && !wasRevealed ? step.slotIndex : null;
    revealSlotForStep(step, latestSummary);

    const swapIdx = getSwapStepIndex(latestSteps);
    if (step?.swapInfo) {
      scheduleSwapSlideIfNeeded(step, playback.key, getState, onStepRender);
    } else if (swapIdx === -1 || nextIdx > swapIdx) {
      playback.swapPhase = 'swapped';
    } else {
      playback.swapPhase = 'pre_swap';
    }

    if (nextIdx >= latestSteps.length - 1) {
      playback.isComplete = true;
      playback.isPlaying = false;
      if (!step?.swapInfo) {
        playback.swapPhase = 'swapped';
      }
      for (let i = 0; i < 4; i++) playback.revealedSlots.add(i);
    }

    triggerStepAudioAndVisualFx(
      latest,
      step,
      typeof step?.slotIndex === 'number' && !wasRevealed
    );
    onStepRender();

    if (playback.isPlaying && !playback.isComplete) {
      scheduleNextStep(getState, onStepRender);
    }
  }, waitMs);
}

export function syncEconomyPlayback(getState, onStepRender) {
  const state = getState();
  const key = getEconomyKey(state);
  if (!key) {
    if (playback.key) {
      clearTimer();
      playback.key = '';
      playback.stepIndex = 0;
      playback.revealedSlots.clear();
      playback.newlyFlippedSlot = null;
      playback.isPlaying = false;
      playback.isComplete = false;
      playback.swapPhase = 'swapped';
      playback.swapLandedSlots.clear();
      playback.lastFxStepKey = '';
    }
    return;
  }

  if (playback.key === key) {
    return;
  }

  // Mulai pemutaran satu per satu untuk minggu ekonomi baru
  clearTimer();
  const summary = state.lastEconomySummary;
  const steps = summary?.steps ?? [];

  playback.key = key;
  playback.stepIndex = 0;
  playback.revealedSlots = new Set();
  playback.newlyFlippedSlot = null;
  playback.swapLandedSlots = new Set();
  playback.lastFxStepKey = '';

  if (steps.length === 0) {
    playback.isPlaying = false;
    playback.isComplete = true;
    playback.swapPhase = 'swapped';
    for (let i = 0; i < 4; i++) playback.revealedSlots.add(i);
    return;
  }

  const firstStep = steps[0];
  const swapIdx = getSwapStepIndex(steps);
  playback.swapPhase = swapIdx === -1 ? 'swapped' : 'pre_swap';
  playback.newlyFlippedSlot =
    typeof firstStep.slotIndex === 'number' ? firstStep.slotIndex : null;
  revealSlotForStep(firstStep, summary);
  playback.isComplete = steps.length <= 1;
  playback.isPlaying = steps.length > 1;
  if (playback.isComplete) {
    for (let i = 0; i < 4; i++) playback.revealedSlots.add(i);
  }

  // Tunda singkat 50ms agar DOM sempat render kartu pertama dan efek suara sinkron
  window.setTimeout(() => {
    const latest = getState();
    if (getEconomyKey(latest) === key) {
      triggerStepAudioAndVisualFx(latest, firstStep, typeof firstStep.slotIndex === 'number');
    }
  }, 50);

  if (firstStep.swapInfo) {
    scheduleSwapSlideIfNeeded(firstStep, key, getState, onStepRender);
  }

  if (playback.isPlaying) {
    scheduleNextStep(getState, onStepRender);
  }
}

export function getEconomyPlaybackSnapshot(state) {
  const key = getEconomyKey(state);
  const summary = state?.lastEconomySummary;
  const steps = summary?.steps ?? [];
  if (!key || !summary || steps.length === 0) {
    return {
      active: false,
      stepIndex: 0,
      totalSteps: 0,
      currentStep: null,
      revealedSlots: new Set([0, 1, 2, 3]),
      executedSlots: new Set([0, 1, 2, 3]),
      newlyFlippedSlot: null,
      isPlaying: false,
      isComplete: true,
      isSwapped: true,
      swapPhase: 'swapped',
      swapLandedSlots: new Set(),
    };
  }

  const safeIdx = Math.max(0, Math.min(steps.length - 1, playback.stepIndex));
  const currentStep = steps[safeIdx];
  const executedSlots = new Set();
  for (let i = 0; i <= safeIdx; i++) {
    const s = steps[i];
    if (typeof s.slotIndex === 'number' && !s.swapInfo) {
      executedSlots.add(s.slotIndex);
    }
  }

  const swapIdx = getSwapStepIndex(steps);
  let isSwapped = true;
  if (swapIdx !== -1) {
    if (safeIdx < swapIdx) {
      isSwapped = false;
    } else if (safeIdx === swapIdx) {
      isSwapped = playback.swapPhase === 'swapped';
    } else {
      isSwapped = true;
    }
  }

  return {
    active: true,
    stepIndex: safeIdx,
    totalSteps: steps.length,
    currentStep,
    revealedSlots: new Set(playback.revealedSlots),
    executedSlots,
    newlyFlippedSlot: playback.newlyFlippedSlot,
    isPlaying: playback.isPlaying,
    isComplete: playback.isComplete,
    isSwapped,
    swapPhase: playback.swapPhase,
    swapLandedSlots: new Set(playback.swapLandedSlots),
  };
}

export function getEconomyBoardOverride(state) {
  const snap = getEconomyPlaybackSnapshot(state);
  if (!snap.active || !snap.currentStep) return null;
  const step = snap.currentStep;
  return {
    stepNumber: step.stepNumber,
    totalSteps: snap.totalSteps,
    sectorPrices: step.sectorPricesAfter,
    sectorTrackIndices: step.sectorTrackIndicesAfter,
    reksadanaPrice: step.reksadanaAfter,
    activeSector: step.sector,
    affectedSectors: step.affectedSectors ?? [],
    triggeredCrash: step.triggeredCrash,
    triggeredSplit: step.triggeredSplit,
    cardTitle: step.cardTitle,
    isComplete: snap.isComplete,
    isSwapped: snap.isSwapped,
    swapInfo: step.swapInfo ?? null,
  };
}

export function toggleEconomyPlaybackPause(getState, onStepRender) {
  const state = getState();
  const steps = state?.lastEconomySummary?.steps ?? [];
  if (steps.length <= 1) return;

  playback.newlyFlippedSlot = null;
  if (playback.isPlaying) {
    playback.isPlaying = false;
    clearTimer();
  } else {
    if (playback.stepIndex >= steps.length - 1) {
      replayEconomyPlayback(getState, onStepRender);
      return;
    }
    playback.isPlaying = true;
    scheduleNextStep(getState, onStepRender);
  }
  onStepRender();
}

export function stepEconomyPlayback(delta, getState, onStepRender) {
  const state = getState();
  const summary = state?.lastEconomySummary;
  const steps = summary?.steps ?? [];
  if (steps.length === 0) return;

  clearTimer();
  playback.isPlaying = false;
  const nextIdx = Math.max(0, Math.min(steps.length - 1, playback.stepIndex + delta));
  jumpToEconomyStep(nextIdx, getState, onStepRender);
}

export function jumpToEconomyStep(targetIdx, getState, onStepRender) {
  const state = getState();
  const summary = state?.lastEconomySummary;
  const steps = summary?.steps ?? [];
  if (steps.length === 0) return;

  clearTimer();
  playback.isPlaying = false;
  playback.swapLandedSlots = new Set();
  const safeIdx = Math.max(0, Math.min(steps.length - 1, targetIdx));
  const prevRevealed = new Set(playback.revealedSlots);
  playback.stepIndex = safeIdx;
  playback.revealedSlots = new Set();
  for (let i = 0; i <= safeIdx; i++) {
    revealSlotForStep(steps[i], summary);
  }
  const targetSlot = steps[safeIdx]?.slotIndex;
  playback.newlyFlippedSlot =
    typeof targetSlot === 'number' && !prevRevealed.has(targetSlot) ? targetSlot : null;
  if (safeIdx >= steps.length - 1) {
    playback.isComplete = true;
    for (let i = 0; i < 4; i++) playback.revealedSlots.add(i);
  } else {
    playback.isComplete = false;
  }

  const swapIdx = getSwapStepIndex(steps);
  if (steps[safeIdx]?.swapInfo) {
    playback.swapPhase = 'pre_swap';
  } else if (swapIdx === -1 || safeIdx > swapIdx) {
    playback.swapPhase = 'swapped';
  } else {
    playback.swapPhase = 'pre_swap';
  }

  playback.lastFxStepKey = '';
  triggerStepAudioAndVisualFx(state, steps[safeIdx], playback.newlyFlippedSlot !== null);
  onStepRender();

  if (steps[safeIdx]?.swapInfo) {
    scheduleSwapSlideIfNeeded(steps[safeIdx], playback.key, getState, onStepRender);
  }
}

export function skipEconomyPlaybackToEnd(getState, onStepRender) {
  const state = getState();
  const steps = state?.lastEconomySummary?.steps ?? [];
  if (steps.length === 0) return;
  clearTimer();
  playback.isPlaying = false;
  playback.isComplete = true;
  playback.swapPhase = 'swapped';
  playback.swapLandedSlots = new Set();
  playback.stepIndex = steps.length - 1;
  playback.newlyFlippedSlot = null;
  for (let i = 0; i < 4; i++) playback.revealedSlots.add(i);
  onStepRender();
}

export function replayEconomyPlayback(getState, onStepRender) {
  const state = getState();
  const summary = state?.lastEconomySummary;
  const steps = summary?.steps ?? [];
  if (steps.length === 0) return;

  clearTimer();
  playback.stepIndex = 0;
  playback.revealedSlots = new Set();
  playback.swapLandedSlots = new Set();
  playback.lastFxStepKey = '';
  const swapIdx = getSwapStepIndex(steps);
  playback.swapPhase = swapIdx === -1 ? 'swapped' : 'pre_swap';
  playback.newlyFlippedSlot =
    typeof steps[0]?.slotIndex === 'number' ? steps[0].slotIndex : null;
  revealSlotForStep(steps[0], summary);
  playback.isComplete = steps.length <= 1;
  playback.isPlaying = steps.length > 1;
  if (playback.isComplete) {
    for (let i = 0; i < 4; i++) playback.revealedSlots.add(i);
  }
  triggerStepAudioAndVisualFx(state, steps[0], true);
  onStepRender();
  if (steps[0]?.swapInfo) {
    scheduleSwapSlideIfNeeded(steps[0], playback.key, getState, onStepRender);
  }
  if (playback.isPlaying) {
    scheduleNextStep(getState, onStepRender);
  }
}
