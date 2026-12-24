import {
  playCardFlip,
  playCoinGain,
  playCoinSpend,
  playPriceDown,
  playPriceUp,
  playStockCrash,
  playStockSplit,
  playVictoryFanfare,
} from './sfx.js';
import { ASSET_NAMES, esc } from './utils.js';

export const ASSET_ICON_URLS = {
  keuangan: '/assets/icons/keuangan.svg',
  konsumer: '/assets/icons/konsumer.svg',
  agrikultur: '/assets/icons/agrikultur.svg',
  tambang: '/assets/icons/tambang.svg',
  reksadana: '/assets/icons/reksadana.svg',
};

export const ACTION_CARD_ART_URLS = {
  info_bursa: '/assets/cards/info_bursa.webp',
  rumor: '/assets/cards/rumor.webp',
  quickbuy: '/assets/cards/quickbuy.webp',
  trading_fee: '/assets/cards/trading_fee.webp',
  akuisisi: '/assets/cards/akuisisi.webp',
};

export const ECONOMY_CARD_ART_URLS = {
  merah: '/assets/cards/eco_merah.webp',
  hijau: '/assets/cards/eco_hijau.webp',
  biru: '/assets/cards/eco_biru.webp',
  ungu: '/assets/cards/eco_ungu.webp',
};

export const CARD_BACK_URL = '/assets/cards/card_back.webp';
export const COIN_ICON_URL = '/assets/icons/coin.svg';
export const CRASH_ICON_URL = '/assets/icons/crash.svg';
export const SPLIT_ICON_URL = '/assets/icons/split.svg';
export const TROPHY_ICON_URL = '/assets/icons/trophy.svg';
export const SOUND_ON_URL = '/assets/icons/sound_on.svg';
export const SOUND_OFF_URL = '/assets/icons/sound_off.svg';

const fxMemory = {
  recentPriceDeltas: {}, // sector -> { delta, expiresAt }
  recentSectorFx: {}, // sector -> { type: 'crash' | 'split', expiresAt }
  lastFlippedEconomyKey: '',
  lastDealtMarketKey: '',
  pendingEconomyFlipKey: '',
};

export function getSectorIconImg(asset, size = 20, extraClass = '') {
  const url = ASSET_ICON_URLS[asset];
  if (!url) return '';
  return `<img src="${url}" alt="${esc(ASSET_NAMES[asset] ?? asset)}" width="${size}" height="${size}" class="asset-icon ${extraClass}" loading="eager" />`;
}

export function getRecentSectorVisualState(sector) {
  const now = Date.now();
  const deltaEntry = fxMemory.recentPriceDeltas[sector];
  const eventEntry = fxMemory.recentSectorFx[sector];
  return {
    priceDelta: deltaEntry && deltaEntry.expiresAt > now ? deltaEntry.delta : 0,
    eventFx: eventEntry && eventEntry.expiresAt > now ? eventEntry.type : null,
  };
}

export function shouldAnimateEconomyFlip(state) {
  if (!state || state.phase !== 'economy' || !state.lastEconomySummary) return false;
  const key = `${state.roomCode}_w${state.lastEconomySummary.week}`;
  return fxMemory.pendingEconomyFlipKey === key;
}

export function markEconomyFlipRendered(state) {
  if (!state || !state.lastEconomySummary) return;
  const key = `${state.roomCode}_w${state.lastEconomySummary.week}`;
  if (fxMemory.pendingEconomyFlipKey === key) {
    // Biarkan aktif singkat untuk 1 siklus render, lalu bersihkan
    window.setTimeout(() => {
      if (fxMemory.pendingEconomyFlipKey === key) {
        fxMemory.pendingEconomyFlipKey = '';
      }
    }, 950);
  }
}

export function triggerPendingCardFlipElements(root = document) {
  const flipCards = root.querySelectorAll('.eco-flip-card.is-unflipped');
  if (flipCards.length === 0) return;

  flipCards.forEach((cardEl, idx) => {
    const delayMs = 90 + idx * 145;
    window.setTimeout(() => {
      cardEl.classList.remove('is-unflipped');
      cardEl.classList.add('is-flipped');
      playCardFlip(0);
    }, delayMs);
  });
}

export function spawnFloatingCoinDelta(delta, anchorEl = null) {
  if (!delta || !Number.isFinite(delta)) return;
  const target = anchorEl || document.querySelector('.wallet-pill') || document.querySelector('.game-topbar');
  const rect = target
    ? target.getBoundingClientRect()
    : { left: window.innerWidth / 2, top: 76, width: 0, height: 0 };

  const el = document.createElement('div');
  const isGain = delta > 0;
  el.className = `coin-float-delta ${isGain ? 'is-gain' : 'is-loss'}`;
  el.style.left = `${Math.round(rect.left + rect.width / 2)}px`;
  el.style.top = `${Math.max(24, Math.round(rect.top + 4))}px`;
  el.innerHTML = `
    <img src="${COIN_ICON_URL}" alt="" width="18" height="18" />
    <span>${isGain ? `+${delta}` : `${delta}`} Koin</span>
  `;
  document.body.appendChild(el);
  window.setTimeout(() => el.remove(), 1450);
}

export function showImpactBanner(type, title, subtitle) {
  const existing = document.getElementById('fx-impact-banner');
  if (existing) existing.remove();

  const iconUrl =
    type === 'crash'
      ? CRASH_ICON_URL
      : type === 'split'
      ? SPLIT_ICON_URL
      : TROPHY_ICON_URL;

  const banner = document.createElement('div');
  banner.id = 'fx-impact-banner';
  banner.className = `fx-impact-banner fx-type-${type}`;
  banner.innerHTML = `
    <img src="${iconUrl}" alt="" width="40" height="40" class="fx-impact-icon" />
    <div>
      <div class="fx-impact-title">${esc(title)}</div>
      <div class="fx-impact-sub">${esc(subtitle)}</div>
    </div>
  `;
  document.body.appendChild(banner);
  window.setTimeout(() => {
    banner.classList.add('is-leaving');
    window.setTimeout(() => banner.remove(), 350);
  }, 2400);
}

export function spawnConfettiBurst(mode = 'split') {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const colors =
    mode === 'victory'
      ? ['#D99B18', '#0F5C46', '#F5D882', '#64748B', '#C66F34', '#1E5AA8']
      : ['#0F5C46', '#D99B18', '#F6DF9D', '#2A7B4B'];
  const count = mode === 'victory' ? 42 : 24;

  const layer = document.createElement('div');
  layer.className = 'fx-confetti-layer';
  for (let i = 0; i < count; i++) {
    const piece = document.createElement('span');
    piece.className = 'fx-confetti-piece';
    piece.style.left = `${8 + Math.random() * 84}%`;
    piece.style.background = colors[i % colors.length];
    piece.style.animationDelay = `${(Math.random() * 0.45).toFixed(2)}s`;
    piece.style.animationDuration = `${(1.5 + Math.random() * 1.1).toFixed(2)}s`;
    piece.style.setProperty('--drift', `${Math.round((Math.random() - 0.5) * 160)}px`);
    piece.style.setProperty('--spin', `${Math.round(320 + Math.random() * 540)}deg`);
    layer.appendChild(piece);
  }
  document.body.appendChild(layer);
  window.setTimeout(() => layer.remove(), 3000);
}

/**
 * Bandingkan state sebelumnya vs state baru untuk memicu animasi koin melayang,
 * pulse harga naik/turun, 3D flip Kartu Ekonomi, efek Crash/Split, dan SFX.
 */
export function processGameStateFx(prevState, nextState) {
  if (!nextState) return;
  const now = Date.now();

  const enteringSequentialEconomy =
    nextState.phase === 'economy' &&
    prevState?.phase !== 'economy' &&
    Array.isArray(nextState.lastEconomySummary?.steps) &&
    nextState.lastEconomySummary.steps.length > 0;

  // 1. Deteksi perubahan koin pemain sendiri -> Floating Coin Delta + SFX
  //    (Untuk Fase Ekonomi dengan steps berurutan, floating coin dipicu tepat di kartu penyebabnya oleh economyPlayback.js)
  if (
    !enteringSequentialEconomy &&
    prevState &&
    prevState.roomCode === nextState.roomCode &&
    prevState.me &&
    nextState.me &&
    prevState.phase !== 'lobby' &&
    nextState.phase !== 'lobby'
  ) {
    const diff = nextState.me.coins - prevState.me.coins;
    if (diff !== 0) {
      window.requestAnimationFrame(() => {
        spawnFloatingCoinDelta(diff);
      });
      if (diff > 0) {
        playCoinGain();
      } else {
        playCoinSpend();
      }
    }
  }

  // 2. Deteksi perubahan harga per sektor -> Pulse kolom papan + SFX
  let anyPriceUp = false;
  let anyPriceDown = false;
  if (
    prevState &&
    prevState.roomCode === nextState.roomCode &&
    prevState.sectors &&
    nextState.sectors &&
    prevState.phase !== 'lobby'
  ) {
    for (const sec of nextState.sectorOrder ?? []) {
      const oldP = prevState.sectors[sec]?.price;
      const newP = nextState.sectors[sec]?.price;
      if (typeof oldP === 'number' && typeof newP === 'number' && newP !== oldP) {
        const delta = newP - oldP;
        if (!enteringSequentialEconomy) {
          fxMemory.recentPriceDeltas[sec] = { delta, expiresAt: now + 2200 };
        }
        if (delta > 0) anyPriceUp = true;
        if (delta < 0) anyPriceDown = true;
      }
    }
  }

  // 3. Deteksi pembagian kartu bursa baru (awal minggu)
  const marketKey = `${nextState.roomCode}_w${nextState.week}_${nextState.phase}`;
  if (
    nextState.phase === 'bidding' &&
    nextState.marketCards?.length > 0 &&
    fxMemory.lastDealtMarketKey !== marketKey
  ) {
    fxMemory.lastDealtMarketKey = marketKey;
    if (prevState && prevState.phase !== 'bidding') {
      playCardFlip(0);
    }
  }

  // 4. Deteksi masuk Fase Ekonomi (fallback bulk FX hanya jika steps tidak tersedia)
  if (nextState.phase === 'economy' && nextState.lastEconomySummary) {
    const hasSteps =
      Array.isArray(nextState.lastEconomySummary.steps) &&
      nextState.lastEconomySummary.steps.length > 0;
    const econKey = `${nextState.roomCode}_w${nextState.lastEconomySummary.week}`;
    if (!hasSteps && fxMemory.lastFlippedEconomyKey !== econKey) {
      fxMemory.lastFlippedEconomyKey = econKey;
      fxMemory.pendingEconomyFlipKey = econKey;

      const crashed = nextState.lastEconomySummary.slots.filter((s) => s.triggeredCrash);
      const split = nextState.lastEconomySummary.slots.filter((s) => s.triggeredSplit);

      for (const s of crashed) {
        fxMemory.recentSectorFx[s.sector] = { type: 'crash', expiresAt: now + 2800 };
      }
      for (const s of split) {
        fxMemory.recentSectorFx[s.sector] = { type: 'split', expiresAt: now + 2800 };
      }

      if (crashed.length > 0) {
        const names = crashed.map((s) => ASSET_NAMES[s.sector] ?? s.sector).join(' & ');
        window.setTimeout(() => {
          playStockCrash();
          showImpactBanner(
            'crash',
            'STOCK CRASH!',
            `Saham ${names} melewati batas bawah — seluruh saham ditarik bank & harga kembali ke 5.`
          );
        }, 480);
      } else if (split.length > 0) {
        const names = split.map((s) => ASSET_NAMES[s.sector] ?? s.sector).join(' & ');
        window.setTimeout(() => {
          playStockSplit();
          spawnConfettiBurst('split');
          showImpactBanner(
            'split',
            'STOCK SPLIT ×2!',
            `Saham ${names} menembus batas atas — kepemilikan pemain digandakan ×2 & harga kembali ke 5!`
          );
        }, 480);
      } else if (anyPriceUp) {
        window.setTimeout(() => playPriceUp(), 360);
      } else if (anyPriceDown) {
        window.setTimeout(() => playPriceDown(), 360);
      }
    }
  } else {
    // Di luar Fase Ekonomi (mis. Rumor), bunyikan efek perubahan harga segera
    if (anyPriceUp) {
      playPriceUp();
    } else if (anyPriceDown) {
      playPriceDown();
    }
  }

  // 5. Deteksi Game Over -> Victory Fanfare + Confetti Podium!
  if (
    prevState &&
    prevState.phase !== 'game_over' &&
    nextState.phase === 'game_over'
  ) {
    playVictoryFanfare();
    spawnConfettiBurst('victory');
  }
}
