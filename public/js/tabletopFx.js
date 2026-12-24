import {
  ACTION_CARD_ART_URLS,
  ASSET_ICON_URLS,
  CARD_BACK_URL,
  COIN_ICON_URL,
  ECONOMY_CARD_ART_URLS,
} from './fx.js';
import { playCardDeal, playCardFlip, playCoinClink } from './sfx.js';
import { ASSET_COLORS, ASSET_NAMES, esc } from './utils.js';

export const COIN_DENOMINATIONS = [50, 20, 10, 5, 2, 1];

export const COIN_VECTOR_URLS = {
  1: '/assets/coins/coin_1.svg',
  2: '/assets/coins/coin_2.svg',
  5: '/assets/coins/coin_5.svg',
  10: '/assets/coins/coin_10.svg',
  20: '/assets/coins/coin_20.svg',
  50: '/assets/coins/coin_50.svg',
};

export const ECONOMY_CARD_BACK_URL = '/assets/cards/card_back_economy.svg';
export const ACTION_CARD_BACK_URL = '/assets/cards/card_back_action.svg';

const fxState = {
  lastEventSeq: 0,
  lastRoomCode: '',
  lastEconomyDealRoom: '',
  lastMarketDealKey: '',
  pendingOrderReveal: null, // { roomCode, slots, expiresAt }
  assetsPreloaded: false,
};

/**
 * Preload seluruh aset kartu (.webp), belakang kartu (.svg), ikon sektor, dan koin vektor
 * agar tidak terjadi delay decoding / fetch saat animasi terbang dijalankan.
 */
export function preloadTabletopAssets() {
  if (fxState.assetsPreloaded || typeof Image === 'undefined') return;
  fxState.assetsPreloaded = true;
  const urls = [
    ECONOMY_CARD_BACK_URL,
    ACTION_CARD_BACK_URL,
    CARD_BACK_URL,
    COIN_ICON_URL,
    ...Object.values(COIN_VECTOR_URLS),
    ...Object.values(ACTION_CARD_ART_URLS),
    ...Object.values(ECONOMY_CARD_ART_URLS),
    ...Object.values(ASSET_ICON_URLS),
  ];
  for (const url of urls) {
    if (!url) continue;
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
  }
}

/**
 * Pecah nominal koin menjadi denominasi vektor resmi (50, 20, 10, 5, 2, 1).
 */
export function decomposeCoins(amount, maxIcons = 8) {
  let rem = Math.max(0, Math.floor(Number(amount) || 0));
  const coins = [];
  for (const denom of COIN_DENOMINATIONS) {
    while (rem >= denom && coins.length < maxIcons) {
      coins.push(denom);
      rem -= denom;
    }
  }
  return coins;
}

/**
 * Render tumpukan vektor koin SVG sesuai nominal.
 */
export function renderCoinStackHtml(amount, options = {}) {
  const { size = 24, maxIcons = 6, overlap = true } = options;
  const coins = decomposeCoins(amount, maxIcons);
  if (coins.length === 0) {
    return `<span class="coin-stack-zero">0</span>`;
  }
  return `
    <span class="coin-vector-stack ${overlap ? 'is-overlapped' : ''}" aria-label="${amount} koin">
      ${coins
        .map(
          (denom, idx) => `
          <img
            src="${COIN_VECTOR_URLS[denom]}"
            alt="${denom}"
            width="${size}"
            height="${size}"
            class="coin-vector-chip"
            style="z-index:${coins.length - idx};"
            loading="eager"
          />
        `
        )
        .join('')}
    </span>
  `;
}

function getFxLayer() {
  let layer = document.getElementById('tabletop-fx-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'tabletop-fx-layer';
    layer.className = 'tabletop-fx-layer';
    layer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(layer);
  }
  return layer;
}

function prefersReducedMotion() {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

function resolveAnchorElement(targetId) {
  if (!targetId) return null;
  if (targetId === 'bank') {
    return (
      document.querySelector('[data-tabletop-anchor="bank-treasury"]') ||
      document.querySelector('[data-seat-role="bank"]') ||
      document.querySelector('.game-topbar')
    );
  }
  return (
    document.querySelector(`[data-seat-player-id="${CSS.escape(targetId)}"]`) ||
    document.querySelector(`[data-player-row="${CSS.escape(targetId)}"]`) ||
    document.querySelector('.wallet-pill')
  );
}

function getElementCenter(el, fallbackX = window.innerWidth / 2, fallbackY = window.innerHeight / 2) {
  if (!el) return { x: fallbackX, y: fallbackY };
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return { x: fallbackX, y: fallbackY };
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function pulseElement(el, cls = 'fx-seat-pulse') {
  if (!el) return;
  el.classList.remove(cls);
  window.requestAnimationFrame(() => {
    if (!el.isConnected) return;
    el.classList.add(cls);
    window.setTimeout(() => el.classList.remove(cls), 520);
  });
}

function spawnTransferBadge(x, y, text, tone = 'gold') {
  const layer = getFxLayer();
  const badge = document.createElement('div');
  badge.className = `tt-transfer-badge is-${tone}`;
  badge.style.left = `${Math.round(x)}px`;
  badge.style.top = `${Math.round(y)}px`;
  badge.textContent = text;
  layer.appendChild(badge);
  window.setTimeout(() => badge.remove(), 1150);
}

/**
 * Animasi perpindahan koin vektor (bank->pemain, pemain->bank, maupun pemain->pemain).
 * Dioptimasi: batch DOM via DocumentFragment, maks 4 koin terbang/transfer, durasi snappy.
 */
export function animateCoinTransfer({
  from,
  to,
  amount,
  label = '',
  delayMs = 0,
}) {
  const value = Math.floor(Number(amount) || 0);
  if (value <= 0) return;

  const fromEl = resolveAnchorElement(from);
  const toEl = resolveAnchorElement(to);
  if (!fromEl && !toEl) return;

  const start = getElementCenter(fromEl, window.innerWidth / 2, 130);
  const end = getElementCenter(toEl, window.innerWidth / 2, window.innerHeight - 110);
  const coins = decomposeCoins(value, 4);
  const layer = getFxLayer();
  const tone = to === 'bank' ? 'spend' : from === 'bank' ? 'gain' : 'p2p';

  if (prefersReducedMotion()) {
    pulseElement(toEl, 'fx-coin-impact');
    spawnTransferBadge(
      end.x,
      end.y - 18,
      `${to === 'bank' ? `-${value}` : `+${value}`} Koin${label ? ` · ${label}` : ''}`,
      tone
    );
    return;
  }

  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dist = Math.hypot(dx, dy);
  const arcLift = Math.min(92, Math.max(34, dist * 0.2));
  const duration = Math.min(480, Math.max(300, 290 + dist * 0.22));

  const frag = document.createDocumentFragment();
  const entries = [];

  coins.forEach((denom, idx) => {
    const coinDelay = delayMs + idx * 38;
    const jitterX = (idx - (coins.length - 1) / 2) * 8;
    const jitterY = ((idx % 2) * 2 - 1) * 4;

    const el = document.createElement('div');
    el.className = 'tt-flying-coin';
    el.innerHTML = `<img src="${COIN_VECTOR_URLS[denom]}" alt="${denom}" width="30" height="30" decoding="async" />`;
    el.style.left = `${Math.round(start.x - 15 + jitterX)}px`;
    el.style.top = `${Math.round(start.y - 15 + jitterY)}px`;
    el.style.opacity = '0';
    frag.appendChild(el);
    entries.push({ el, idx, coinDelay, jitterX, jitterY });
  });

  layer.appendChild(frag);

  for (const { el, idx, coinDelay, jitterX, jitterY } of entries) {
    const midX = dx * 0.5 + (idx % 2 === 0 ? 12 : -12);
    const midY = dy * 0.5 - arcLift;

    const anim = el.animate(
      [
        {
          transform: 'translate3d(0px, 0px, 0) scale(0.6) rotate(-25deg)',
          opacity: 0,
        },
        {
          transform: 'translate3d(0px, -8px, 0) scale(1.1) rotate(35deg)',
          opacity: 1,
          offset: 0.16,
        },
        {
          transform: `translate3d(${Math.round(midX)}px, ${Math.round(midY)}px, 0) scale(1.14) rotate(200deg)`,
          opacity: 1,
          offset: 0.55,
        },
        {
          transform: `translate3d(${Math.round(dx - jitterX * 0.4)}px, ${Math.round(dy - jitterY * 0.4)}px, 0) scale(0.88) rotate(350deg)`,
          opacity: 0.96,
          offset: 0.9,
        },
        {
          transform: `translate3d(${Math.round(dx)}px, ${Math.round(dy)}px, 0) scale(0.55) rotate(390deg)`,
          opacity: 0,
        },
      ],
      {
        duration,
        delay: coinDelay,
        easing: 'cubic-bezier(0.22, 0.78, 0.32, 1)',
        fill: 'forwards',
      }
    );

    if (idx === 0) {
      window.setTimeout(() => {
        playCoinClink(0);
        pulseElement(fromEl, 'fx-seat-pulse');
      }, coinDelay + 20);
    }

    anim.onfinish = () => {
      el.remove();
      if (idx === entries.length - 1) {
        pulseElement(toEl, 'fx-coin-impact');
        playCoinClink(0);
        spawnTransferBadge(
          end.x,
          end.y - 22,
          `${to === 'bank' ? `→ Bank ${value}` : `+${value} Koin`}${label ? ` · ${label}` : ''}`,
          tone
        );
      }
    };
  }
}

/**
 * Bangun node kartu terbang tanpa langsung memicu reflow; mendukung precomputed start/end.
 */
function createFlyingCardEntry({
  start,
  end,
  backUrl = ACTION_CARD_BACK_URL,
  frontUrl = null,
  frontTitle = '',
  frontAccent = '#0F5C46',
  flipMidFlight = false,
  width = 62,
  height = 86,
  delayMs = 0,
  durationMs = 310,
  onLand = null,
}) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;

  const wrap = document.createElement('div');
  wrap.className = 'tt-flying-card';
  wrap.style.width = `${width}px`;
  wrap.style.height = `${height}px`;
  wrap.style.left = `${Math.round(start.x - width / 2)}px`;
  wrap.style.top = `${Math.round(start.y - height / 2)}px`;
  wrap.style.opacity = '0';

  const frontFaceHtml = frontUrl
    ? `
      <div class="tt-flying-face is-front" style="border-color:${esc(frontAccent)};">
        <div class="tt-flying-front-band" style="background:${esc(frontAccent)};">${esc(frontTitle)}</div>
        <img src="${frontUrl}" alt="" decoding="async" />
      </div>
    `
    : `<div class="tt-flying-face is-front"><img src="${backUrl}" alt="" decoding="async" /></div>`;

  wrap.innerHTML = `
    <div class="tt-flying-card-inner">
      <div class="tt-flying-face is-back">
        <img src="${backUrl}" alt="" decoding="async" />
      </div>
      ${frontFaceHtml}
    </div>
  `;

  return {
    wrap,
    dx,
    dy,
    flipMidFlight,
    delayMs,
    durationMs,
    onLand,
  };
}

function startFlyingCardAnimation(entry) {
  const { wrap, dx, dy, flipMidFlight, delayMs, durationMs, onLand } = entry;
  const inner = flipMidFlight ? wrap.querySelector('.tt-flying-card-inner') : null;
  const arcY = Math.min(-18, -Math.abs(dx) * 0.06 - 14);

  const moveAnim = wrap.animate(
    [
      {
        transform: 'translate3d(0px, 0px, 0) scale(0.78) rotate(-6deg)',
        opacity: 0,
      },
      {
        transform: 'translate3d(0px, -6px, 0) scale(1.03) rotate(-2deg)',
        opacity: 1,
        offset: 0.14,
      },
      {
        transform: `translate3d(${Math.round(dx * 0.55)}px, ${Math.round(dy * 0.55 + arcY)}px, 0) scale(1.06) rotate(2deg)`,
        opacity: 1,
        offset: 0.58,
      },
      {
        transform: `translate3d(${Math.round(dx)}px, ${Math.round(dy)}px, 0) scale(1) rotate(0deg)`,
        opacity: 0.98,
        offset: 0.92,
      },
      {
        transform: `translate3d(${Math.round(dx)}px, ${Math.round(dy)}px, 0) scale(0.96) rotate(0deg)`,
        opacity: 0,
      },
    ],
    {
      duration: durationMs,
      delay: delayMs,
      easing: 'cubic-bezier(0.22, 0.8, 0.3, 1)',
      fill: 'forwards',
    }
  );

  if (flipMidFlight && inner) {
    inner.animate(
      [
        { transform: 'rotateY(0deg)' },
        { transform: 'rotateY(0deg)', offset: 0.28 },
        { transform: 'rotateY(180deg)', offset: 0.84 },
        { transform: 'rotateY(180deg)' },
      ],
      {
        duration: durationMs,
        delay: delayMs,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'forwards',
      }
    );
  }

  moveAnim.onfinish = () => {
    wrap.remove();
    if (onLand) onLand();
  };
}

/**
 * Animasi terbang 1 kartu (dengan 3D flip opsional) dari sumber ke target di meja.
 */
export function animateCardFlight({
  fromEl,
  toEl,
  backUrl = ACTION_CARD_BACK_URL,
  frontUrl = null,
  frontTitle = '',
  frontAccent = '#0F5C46',
  flipMidFlight = false,
  width = 62,
  height = 86,
  delayMs = 0,
  durationMs = 310,
  onLand = null,
}) {
  if (!fromEl || !toEl) {
    if (onLand) onLand();
    return;
  }
  if (prefersReducedMotion()) {
    if (onLand) onLand();
    return;
  }

  const start = getElementCenter(fromEl);
  const end = getElementCenter(toEl);
  const layer = getFxLayer();
  const entry = createFlyingCardEntry({
    start,
    end,
    backUrl,
    frontUrl,
    frontTitle,
    frontAccent,
    flipMidFlight,
    width,
    height,
    delayMs,
    durationMs,
    onLand,
  });
  layer.appendChild(entry.wrap);
  startFlyingCardAnimation(entry);
}

/**
 * Bagikan kartu Ekonomi (belakang abu-abu) ke bawah masing-masing 4 sektor
 * terbang dari Deck Ekonomi di samping Bandar.
 * Dioptimasi: batch-read seluruh koordinat di awal + 2 gelombang cepat (8 kartu GPU-ringan).
 */
export function animateEconomyDeckDeal(sectorOrder = [], delayOffsetMs = 0) {
  const ecoDeckEl = document.querySelector('[data-deck="economy"]');
  if (!ecoDeckEl || !Array.isArray(sectorOrder) || sectorOrder.length === 0) return;
  if (prefersReducedMotion()) return;

  // Batch-read semua koordinat sebelum menyentuh DOM (0 layout thrashing)
  const start = getElementCenter(ecoDeckEl);
  const targets = sectorOrder
    .map((sec) => {
      const el =
        document.querySelector(`[data-sector-eco-stack="${CSS.escape(sec)}"]`) ||
        document.querySelector(`[data-sector="${CSS.escape(sec)}"]`);
      return el ? { el, end: getElementCenter(el) } : null;
    })
    .filter(Boolean);

  if (targets.length === 0) return;

  const layer = getFxLayer();
  const frag = document.createDocumentFragment();
  const entries = [];
  let seq = 0;

  for (let wave = 0; wave < 2; wave++) {
    for (const target of targets) {
      const d = delayOffsetMs + seq * 28;
      if (seq % 4 === 0) {
        window.setTimeout(() => playCardDeal(0), d);
      }
      const entry = createFlyingCardEntry({
        start,
        end: target.end,
        backUrl: ECONOMY_CARD_BACK_URL,
        flipMidFlight: false,
        width: 44,
        height: 60,
        delayMs: d,
        durationMs: 270,
        onLand:
          wave === 1
            ? () => pulseElement(target.el, 'fx-stack-land')
            : null,
      });
      frag.appendChild(entry.wrap);
      entries.push(entry);
      seq += 1;
    }
  }

  layer.appendChild(frag);
  for (const entry of entries) {
    startFlyingCardAnimation(entry);
  }
}

/**
 * Tarik seluruh kartu bursa terbuka (2 x pemain) dari Deck Kartu Aksi (belakang biru muda)
 * di samping Bandar ke slot masing-masing di atas meja dengan 3D flip!
 * Dioptimasi: batch-read koordinat + DocumentFragment + stagger 32ms + durasi 300ms.
 */
export function animateActionDeckDeal(marketCards = [], delayOffsetMs = 0) {
  const actionDeckEl = document.querySelector('[data-deck="action"]');
  if (!actionDeckEl || !Array.isArray(marketCards) || marketCards.length === 0) return;
  if (prefersReducedMotion()) return;

  // 1. Batch-read semua posisi terlebih dulu (0 layout thrashing)
  const start = getElementCenter(actionDeckEl);
  const items = [];
  for (let idx = 0; idx < marketCards.length; idx++) {
    const card = marketCards[idx];
    const slotEl = document.querySelector(`[data-market-card-id="${CSS.escape(card.id)}"]`);
    if (!slotEl) continue;
    items.push({ card, slotEl, end: getElementCenter(slotEl), idx });
  }
  if (items.length === 0) return;

  // 2. Batch-write DOM & fragment sekali jalan
  const layer = getFxLayer();
  const frag = document.createDocumentFragment();
  const entries = [];

  for (const { card, slotEl, end, idx } of items) {
    const d = delayOffsetMs + idx * 32;
    slotEl.classList.add('is-card-dealing-hidden');
    if (idx % 2 === 0) {
      window.setTimeout(() => playCardDeal(0), d);
    }
    const entry = createFlyingCardEntry({
      start,
      end,
      backUrl: ACTION_CARD_BACK_URL,
      frontUrl: ACTION_CARD_ART_URLS[card.action] ?? null,
      frontTitle: ASSET_NAMES[card.sector] ?? card.sector,
      frontAccent: ASSET_COLORS[card.sector] ?? '#0F5C46',
      flipMidFlight: true,
      width: 74,
      height: 102,
      delayMs: d,
      durationMs: 300,
      onLand: () => {
        slotEl.classList.remove('is-card-dealing-hidden');
        slotEl.classList.add('is-card-just-landed');
        window.setTimeout(() => slotEl.classList.remove('is-card-just-landed'), 320);
      },
    });
    frag.appendChild(entry.wrap);
    entries.push(entry);
  }

  layer.appendChild(frag);
  for (const entry of entries) {
    startFlyingCardAnimation(entry);
  }
}

/**
 * Animasi dramatis & responsif penggunaan Kartu Aksi:
 * - Kartu muncul singkat di tengah meja (non-blocking), lalu cepat meluncur ke Pile Discard.
 * - Quickbuy menerbangkan 2 kartu saham ke kursi pemain.
 * - Akuisisi menerbangkan 1 kartu saham dari kursi korban ke kursi pengakuisisi.
 */
export function animateActionCardPlayed(event) {
  if (!event) return;
  const layer = getFxLayer();
  const discardEl = document.querySelector('[data-deck="discard"]');
  const actorEl = resolveAnchorElement(event.actorPlayerId);
  const stageEl = document.querySelector('#phase-stage') || document.querySelector('.felt-center');

  if (event.kind === 'card_kept' && event.card) {
    animateCardFlight({
      fromEl: stageEl || document.querySelector('[data-deck="action"]'),
      toEl: actorEl,
      backUrl: ACTION_CARD_BACK_URL,
      frontUrl: ACTION_CARD_ART_URLS[event.card.action] ?? null,
      frontTitle: ASSET_NAMES[event.card.sector] ?? event.card.sector,
      frontAccent: ASSET_COLORS[event.card.sector] ?? '#0F5C46',
      flipMidFlight: false,
      width: 62,
      height: 84,
      delayMs: 10,
      durationMs: 300,
      onLand: () => pulseElement(actorEl, 'fx-seat-pulse'),
    });
    playCardDeal(0);
    return;
  }

  if (event.kind === 'action_used' && event.card) {
    const card = event.card;
    const artUrl = ACTION_CARD_ART_URLS[card.action] ?? '';
    const accent = ASSET_COLORS[card.sector] ?? '#0F5C46';

    // Hapus showcase lama jika pemain/bot bergerak cepat agar tidak menumpuk
    layer.querySelectorAll('.tt-action-showcase').forEach((n) => n.remove());

    const showcase = document.createElement('div');
    showcase.className = `tt-action-showcase is-action-${esc(card.action)}`;
    showcase.innerHTML = `
      <div class="tt-action-showcase-card" style="border-color:${esc(accent)};">
        <div class="tt-action-showcase-band" style="background:${esc(accent)};">
          <span>${esc(card.action.replace('_', ' ').toUpperCase())}</span>
          <span>${esc(ASSET_NAMES[card.sector] ?? card.sector)}</span>
        </div>
        ${artUrl ? `<img src="${artUrl}" alt="" class="tt-action-showcase-art" decoding="async" />` : ''}
        <div class="tt-action-showcase-caption">
          <strong>${esc(event.actorName ?? 'Pemain')}</strong>
          <span>${esc(event.headline)}</span>
        </div>
      </div>
    `;
    layer.appendChild(showcase);
    playCardFlip(0);

    window.setTimeout(() => {
      if (!showcase.isConnected) return;
      showcase.classList.add('is-dismissing');
      if (discardEl) {
        animateCardFlight({
          fromEl: showcase,
          toEl: discardEl,
          backUrl: ACTION_CARD_BACK_URL,
          frontUrl: artUrl || null,
          frontTitle: ASSET_NAMES[card.sector] ?? card.sector,
          frontAccent: accent,
          flipMidFlight: false,
          width: 56,
          height: 76,
          delayMs: 0,
          durationMs: 280,
          onLand: () => pulseElement(discardEl, 'fx-stack-land'),
        });
      }
      window.setTimeout(() => showcase.remove(), 220);
    }, 620);

    // 2. Quickbuy: 2 grabbed cards fly to actor's seat
    if (card.action === 'quickbuy' && Array.isArray(event.secondaryCards)) {
      event.secondaryCards.forEach((secCard, idx) => {
        animateCardFlight({
          fromEl: stageEl,
          toEl: actorEl,
          backUrl: ACTION_CARD_BACK_URL,
          frontUrl: ACTION_CARD_ART_URLS[secCard.action] ?? null,
          frontTitle: ASSET_NAMES[secCard.sector] ?? secCard.sector,
          frontAccent: ASSET_COLORS[secCard.sector] ?? '#0F5C46',
          flipMidFlight: false,
          width: 60,
          height: 82,
          delayMs: 110 + idx * 80,
          durationMs: 320,
          onLand: () => pulseElement(actorEl, 'fx-seat-pulse'),
        });
      });
    }

    // 3. Akuisisi: 1 share flies Victim -> Actor
    if (card.action === 'akuisisi' && event.targetPlayerId && actorEl) {
      const victimEl = resolveAnchorElement(event.targetPlayerId);
      const sec = event.targetSectors?.[0] ?? card.sector;
      animateCardFlight({
        fromEl: victimEl,
        toEl: actorEl,
        backUrl: ACTION_CARD_BACK_URL,
        frontUrl: ACTION_CARD_ART_URLS.akuisisi,
        frontTitle: ASSET_NAMES[sec] ?? sec,
        frontAccent: ASSET_COLORS[sec] ?? '#0F5C46',
        flipMidFlight: false,
        width: 56,
        height: 78,
        delayMs: 120,
        durationMs: 360,
        onLand: () => pulseElement(actorEl, 'fx-seat-pulse'),
      });
    }

    // 4. Rumor: pulse target sector columns on price board
    if (card.action === 'rumor' && Array.isArray(event.targetSectors)) {
      for (const sec of event.targetSectors) {
        const col = document.querySelector(`[data-sector="${CSS.escape(sec)}"]`);
        pulseElement(col, 'fx-rumor-ripple');
      }
    }
  }
}

/**
 * Animasi tukar posisi fisik (cross-slide) antara 2 kartu Ekonomi di meja
 * (dipakai saat World Oil Regulation terbuka di sektor lain lalu berpindah ke Tambang).
 */
export function animateEconomyCardSwap(fromSlotIndex, toSlotIndex, onSwapComplete) {
  const fromEl = document.querySelector(
    `.eco-flip-card[data-slot-index="${fromSlotIndex}"]`
  );
  const toEl = document.querySelector(
    `.eco-flip-card[data-slot-index="${toSlotIndex}"]`
  );

  if (!fromEl || !toEl || prefersReducedMotion()) {
    if (onSwapComplete) onSwapComplete();
    return;
  }

  const rFrom = fromEl.getBoundingClientRect();
  const rTo = toEl.getBoundingClientRect();
  const dx = rTo.left - rFrom.left;
  const dy = rTo.top - rFrom.top;

  if (Math.abs(dx) < 2 && Math.abs(dy) < 2) {
    if (onSwapComplete) onSwapComplete();
    return;
  }

  fromEl.style.zIndex = '40';
  toEl.style.zIndex = '35';
  fromEl.classList.add('is-swap-gliding');
  toEl.classList.add('is-swap-gliding');

  playCardDeal(0);
  playCardFlip(0.1);

  const duration = 440;
  const easing = 'cubic-bezier(0.22, 0.85, 0.28, 1)';

  const animFrom = fromEl.animate(
    [
      { transform: 'translate3d(0px, 0px, 0) scale(1) rotate(0deg)' },
      {
        transform: `translate3d(${Math.round(dx * 0.5)}px, ${Math.round(dy * 0.5 - 26)}px, 0) scale(1.06) rotate(${dx > 0 ? 4 : -4}deg)`,
        offset: 0.5,
      },
      { transform: `translate3d(${Math.round(dx)}px, ${Math.round(dy)}px, 0) scale(1) rotate(0deg)` },
    ],
    { duration, easing, fill: 'forwards' }
  );

  const animTo = toEl.animate(
    [
      { transform: 'translate3d(0px, 0px, 0) scale(1) rotate(0deg)' },
      {
        transform: `translate3d(${Math.round(-dx * 0.5)}px, ${Math.round(-dy * 0.5 + 20)}px, 0) scale(0.96) rotate(${dx > 0 ? -3 : 3}deg)`,
        offset: 0.5,
      },
      { transform: `translate3d(${Math.round(-dx)}px, ${Math.round(-dy)}px, 0) scale(1) rotate(0deg)` },
    ],
    { duration, easing, fill: 'forwards' }
  );

  let finished = false;
  const finishSwap = () => {
    if (finished) return;
    finished = true;
    try {
      animFrom.cancel();
      animTo.cancel();
    } catch {
      // ignore
    }
    fromEl.style.zIndex = '';
    toEl.style.zIndex = '';
    fromEl.classList.remove('is-swap-gliding');
    toEl.classList.remove('is-swap-gliding');
    if (onSwapComplete) onSwapComplete();
  };

  animFrom.onfinish = finishSwap;
  window.setTimeout(finishSwap, duration + 60);
}

/**
 * Animasi langkah Fase Ekonomi 1-per-1 (dioptimasi lebih snappy & ringan).
 */
export function animateEconomyStepTabletop(step) {
  if (!step) return;
  const discardEl = document.querySelector('[data-deck="discard"]');
  const econStage = document.querySelector('#phase-stage') || document.querySelector('#spec-stage');

  // Langkah tukar World Oil Regulation: tarik kedua kartu dari sektor asalnya ke panggung
  if (step.swapInfo && econStage) {
    const sectorsToDraw = [step.swapInfo.fromSector, step.swapInfo.toSector];
    sectorsToDraw.forEach((sec, idx) => {
      const stackEl = document.querySelector(`[data-sector-eco-stack="${CSS.escape(sec)}"]`);
      if (stackEl) {
        animateCardFlight({
          fromEl: stackEl,
          toEl: econStage,
          backUrl: ECONOMY_CARD_BACK_URL,
          flipMidFlight: true,
          width: 52,
          height: 72,
          delayMs: idx * 55,
          durationMs: 260,
        });
      }
    });
    return;
  }

  if (step.sector && step.sector !== 'reksadana') {
    const stackEl = document.querySelector(`[data-sector-eco-stack="${CSS.escape(step.sector)}"]`);
    if (stackEl && econStage) {
      animateCardFlight({
        fromEl: stackEl,
        toEl: econStage,
        backUrl: ECONOMY_CARD_BACK_URL,
        flipMidFlight: true,
        width: 54,
        height: 74,
        delayMs: 0,
        durationMs: 260,
      });
    }
    if (discardEl && econStage) {
      window.setTimeout(() => {
        animateCardFlight({
          fromEl: econStage,
          toEl: discardEl,
          backUrl: ECONOMY_CARD_BACK_URL,
          flipMidFlight: false,
          width: 42,
          height: 58,
          delayMs: 0,
          durationMs: 240,
          onLand: () => pulseElement(discardEl, 'fx-stack-land'),
        });
      }, 360);
    }
  }

  let delay = 70;
  for (const imp of step.playerImpacts ?? []) {
    if (imp.coinDelta > 0) {
      animateCoinTransfer({
        from: 'bank',
        to: imp.playerId,
        amount: imp.coinDelta,
        label: step.cardTitle,
        delayMs: delay,
      });
      delay += 75;
    } else if (imp.coinDelta < 0) {
      animateCoinTransfer({
        from: imp.playerId,
        to: 'bank',
        amount: Math.abs(imp.coinDelta),
        label: step.cardTitle,
        delayMs: delay,
      });
      delay += 75;
    }
  }
}

/**
 * Tampilkan kilas 3D flip reveal kartu urutan awal tepat saat order_draw -> bidding.
 * Non-blocking (pointer-events: none) dan cepat (~1,1 detik) agar tidak menunda klik Bidding!
 */
function showOrderRevealFlipBanner(state) {
  const results = state.initialOrderResults ?? [];
  if (results.length === 0) return;

  const existing = document.getElementById('tt-order-reveal-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'tt-order-reveal-overlay';
  overlay.className = 'tt-order-reveal-overlay';
  overlay.innerHTML = `
    <div class="tt-order-reveal-card">
      <div class="tt-order-reveal-head">
        <span class="tag tag-gold">URUTAN AWAL TERBUKA!</span>
        <strong>Kartu Urutan Awal (Tie-Breaker Bidding Minggu 1)</strong>
      </div>
      <div class="tt-order-reveal-grid">
        ${results
          .map(
            (r, idx) => `
            <div class="order-flip-card is-unflipped tt-reveal-slot" data-reveal-idx="${idx}">
              <div class="order-flip-inner">
                <div class="order-flip-back">
                  <span class="order-flip-badge">?</span>
                </div>
                <div class="order-flip-front">
                  <span class="order-flip-rank">#${r.rank}</span>
                  <span class="order-flip-name">${esc(r.playerName)}</span>
                </div>
              </div>
            </div>
          `
          )
          .join('')}
      </div>
      <div class="tt-order-reveal-sub">Membagikan kartu Ekonomi (abu-abu) &amp; kartu Aksi (biru muda) ke meja...</div>
    </div>
  `;
  document.body.appendChild(overlay);

  const slots = overlay.querySelectorAll('.tt-reveal-slot');
  slots.forEach((slotEl, idx) => {
    window.setTimeout(() => {
      slotEl.classList.remove('is-unflipped');
      slotEl.classList.add('is-flipped');
      playCardFlip(0);
    }, 50 + idx * 75);
  });

  window.setTimeout(() => {
    overlay.classList.add('is-leaving');
    window.setTimeout(() => overlay.remove(), 220);
  }, 850 + results.length * 70);
}

/**
 * Tarik kartu urutan awal dari Bandar ke meja saat masuk fase order_draw.
 * Dioptimasi: batch-read koordinat + DocumentFragment.
 */
export function animateOrderCardsDeal(delayOffsetMs = 30) {
  const fromEl =
    document.querySelector('[data-deck="action"]') ||
    document.querySelector('[data-seat-role="bank"]');
  const slots = Array.from(document.querySelectorAll('.order-flip-card[data-slot-index]'));
  if (!fromEl || slots.length === 0 || prefersReducedMotion()) return;

  const start = getElementCenter(fromEl);
  const targets = slots.map((slotEl, idx) => ({
    slotEl,
    end: getElementCenter(slotEl),
    idx,
  }));

  const layer = getFxLayer();
  const frag = document.createDocumentFragment();
  const entries = [];

  for (const { slotEl, end, idx } of targets) {
    const d = delayOffsetMs + idx * 36;
    slotEl.classList.add('is-card-dealing-hidden');
    if (idx % 2 === 0) {
      window.setTimeout(() => playCardDeal(0), d);
    }
    const entry = createFlyingCardEntry({
      start,
      end,
      backUrl: ACTION_CARD_BACK_URL,
      flipMidFlight: false,
      width: 68,
      height: 92,
      delayMs: d,
      durationMs: 280,
      onLand: () => {
        slotEl.classList.remove('is-card-dealing-hidden');
        slotEl.classList.add('is-card-just-landed');
        window.setTimeout(() => slotEl.classList.remove('is-card-just-landed'), 300);
      },
    });
    frag.appendChild(entry.wrap);
    entries.push(entry);
  }

  layer.appendChild(frag);
  for (const entry of entries) {
    startFlyingCardAnimation(entry);
  }
}

/**
 * Panggil setelah DOM meja selesai dirender untuk memicu seluruh animasi draw kartu,
 * reveal kartu urutan, penggunaan kartu aksi, dan perpindahan koin vektor.
 */
export function runPostRenderTabletopAnimations(prevState, nextState) {
  if (!nextState) return;

  if (fxState.lastRoomCode !== nextState.roomCode) {
    fxState.lastRoomCode = nextState.roomCode;
    fxState.lastEventSeq = nextState.lastTabletopEvent?.seq ?? 0;
    fxState.lastEconomyDealRoom = '';
    fxState.lastMarketDealKey = '';
  }

  // 0. Transisi lobby -> order_draw: animasikan draw kartu urutan awal ke tengah meja
  if (nextState.phase === 'order_draw' && prevState?.phase !== 'order_draw') {
    const orderDealKey = `${nextState.roomCode}_order_draw`;
    if (fxState.lastMarketDealKey !== orderDealKey) {
      fxState.lastMarketDealKey = orderDealKey;
      animateOrderCardsDeal(30);
    }
  }

  // 1. Transisi order_draw -> bidding:
  //    (a) 3D flip reveal kartu urutan awal (non-blocking ~1,1 dtk)
  //    (b) Draw cepat kartu Ekonomi abu-abu ke bawah 4 sektor
  //    (c) Draw kartu Aksi biru muda ke tengah meja (~0,42 dtk kemudian)
  const justFinishedOrderDraw =
    prevState?.phase === 'order_draw' && nextState.phase === 'bidding';

  if (justFinishedOrderDraw && fxState.lastEconomyDealRoom !== nextState.roomCode) {
    fxState.lastEconomyDealRoom = nextState.roomCode;
    fxState.lastMarketDealKey = `${nextState.roomCode}_w${nextState.week}_bidding`;
    showOrderRevealFlipBanner(nextState);
    animateEconomyDeckDeal(nextState.sectorOrder, 180);
    animateActionDeckDeal(nextState.marketCards, 420);
  } else if (
    nextState.phase === 'bidding' &&
    nextState.marketCards?.length > 0
  ) {
    const dealKey = `${nextState.roomCode}_w${nextState.week}_bidding`;
    if (fxState.lastMarketDealKey !== dealKey) {
      fxState.lastMarketDealKey = dealKey;
      // Minggu 2..6: tarik kartu bursa baru dari Deck Kartu Aksi (biru muda) segera!
      if (prevState && prevState.phase !== 'bidding') {
        animateActionDeckDeal(nextState.marketCards, 30);
      }
    }
  }

  // 2. Proses TabletopAnimationEvent terbaru (kartu aksi + perpindahan uang!)
  const ev = nextState.lastTabletopEvent;
  if (ev && ev.seq > fxState.lastEventSeq) {
    fxState.lastEventSeq = ev.seq;

    if (ev.kind === 'card_kept' || ev.kind === 'action_used') {
      animateActionCardPlayed(ev);
    }

    if (Array.isArray(ev.coinTransfers) && ev.coinTransfers.length > 0) {
      ev.coinTransfers.forEach((tr, idx) => {
        animateCoinTransfer({
          from: tr.from,
          to: tr.to,
          amount: tr.amount,
          label: tr.reason,
          delayMs: 40 + idx * 70,
        });
      });
    }
  }
}

// Ekspos helper global untuk inspeksi / demo perpindahan koin (bank<->pemain, pemain<->pemain) & swap kartu
if (typeof window !== 'undefined') {
  window.__stocklabTabletopFx = {
    preloadTabletopAssets,
    animateCoinTransfer,
    animateCardFlight,
    animateEconomyDeckDeal,
    animateActionDeckDeal,
    animateEconomyCardSwap,
    decomposeCoins,
  };
}
