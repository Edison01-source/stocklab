import { ACTION_CARD_ART_URLS, getSectorIconImg } from './fx.js';
import {
  ACTION_CARD_BACK_URL,
  COIN_VECTOR_URLS,
  ECONOMY_CARD_BACK_URL,
  renderCoinStackHtml,
} from './tabletopFx.js';
import { ASSET_COLORS, ASSET_NAMES, ASSET_SHORT, esc } from './utils.js';

const ASSET_KEYS = ['keuangan', 'konsumer', 'agrikultur', 'tambang', 'reksadana'];

/**
 * Susun 5 kursi pemain di sekeliling meja:
 * - Kursi 1 (kiri-atas), Kursi 2 (kiri-bawah), Kursi 3 (bawah-tengah = KAMU jika ikut main),
 *   Kursi 4 (kanan-bawah), Kursi 5 (kanan-atas).
 * Dengan urutan ini pemain lokal selalu duduk di Kursi Bawah Tengah menghadap langsung ke Bandar!
 */
function arrangeFivePlayerSeats(state) {
  const ordered = [...(state.players ?? [])].sort((a, b) => {
    const ra = a.turnRank > 0 ? a.turnRank : 99;
    const rb = b.turnRank > 0 ? b.turnRank : 99;
    return ra - rb;
  });

  const seats = [null, null, null, null, null]; // index 0..4 => seat 1..5
  const meId = state.me?.id ?? null;

  if (meId) {
    const meIdx = ordered.findIndex((p) => p.id === meId);
    if (meIdx !== -1) {
      // Rotasikan supaya `me` duduk di slot index 2 (Kursi 3 - Bawah Tengah)
      const mePlayer = ordered[meIdx];
      const others = [
        ...ordered.slice(meIdx + 1),
        ...ordered.slice(0, meIdx),
      ];
      seats[2] = mePlayer;
      // Distribusikan lawan secara seimbang ke kiri & kanan meja
      const otherSlots =
        others.length === 2
          ? [0, 4] // 3 pemain: kiri-atas, kamu (bawah), kanan-atas
          : others.length === 3
          ? [0, 1, 4] // 4 pemain: kiri-atas, kiri-bawah, kamu (bawah), kanan-atas
          : [0, 1, 3, 4]; // 5 pemain: semua 5 kursi terisi!
      others.forEach((p, idx) => {
        const slot = otherSlots[idx];
        if (slot !== undefined) seats[slot] = p;
      });
      return seats;
    }
  }

  // Penonton / Juri / Host-Only: tempatkan clockwise di 5 kursi
  const defaultSlots =
    ordered.length === 3
      ? [0, 2, 4]
      : ordered.length === 4
      ? [0, 1, 3, 4]
      : [0, 1, 2, 3, 4];
  ordered.forEach((p, idx) => {
    const slot = defaultSlots[idx];
    if (slot !== undefined) seats[slot] = p;
  });
  return seats;
}

function renderPlayerSeatHtml(player, seatNumber, state, options = {}) {
  const { hideMyCoins = false, isJudgeView = false } = options;

  if (!player) {
    return `
      <div class="tt-chair is-empty" data-seat-index="${seatNumber}">
        <div class="tt-chair-back" aria-hidden="true"></div>
        <div class="tt-seat-card is-empty-seat">
          <span class="tt-seat-num">Kursi ${seatNumber}</span>
          <span class="tt-empty-label">Kursi Kosong</span>
        </div>
      </div>
    `;
  }

  const isMe = state.me?.id === player.id;
  const isActive = state.phase === 'action' && state.activePlayerId === player.id;
  const initial = (player.name || '?')
    .replace(/^Bot\s+/i, '')
    .slice(0, 1)
    .toUpperCase();

  let statusChip = '';
  if (isActive) {
    statusChip = '<span class="tt-status-pill is-turn">GILIRAN</span>';
  } else if (state.phase === 'order_draw') {
    statusChip = player.hasPickedOrderCard
      ? '<span class="tt-status-pill is-ready">Sudah Pilih</span>'
      : '<span class="tt-status-pill is-wait">Memilih...</span>';
  } else if (state.phase === 'bidding') {
    statusChip = player.hasSubmittedBid
      ? '<span class="tt-status-pill is-ready">Bid Siap</span>'
      : '<span class="tt-status-pill is-wait">Bidding...</span>';
  } else if (state.phase === 'sell') {
    statusChip = player.hasConfirmedSell
      ? '<span class="tt-status-pill is-ready">Siap</span>'
      : '<span class="tt-status-pill is-wait">Fase Jual</span>';
  } else if (player.isSkippedThisActionPhase) {
    statusChip = '<span class="tt-status-pill is-skip">Skip (QB)</span>';
  }

  const canShowExactCoins =
    typeof player.coins === 'number' &&
    !(isMe && hideMyCoins) &&
    (isMe || state.phase === 'game_over' || isJudgeView);

  const coinsHtml = canShowExactCoins
    ? `
      <div class="tt-seat-coins is-visible" title="${player.coins} Koin">
        ${renderCoinStackHtml(player.coins, { size: isMe ? 24 : 20, maxIcons: isMe ? 6 : 4 })}
        <strong class="tt-coin-num">${player.coins}</strong>
      </div>
    `
    : `
      <div class="tt-seat-coins is-secret" title="Koin pemain lain dirahasiakan">
        <img src="${COIN_VECTOR_URLS[10]}" alt="" width="18" height="18" class="tt-secret-coin-blur" />
        <span>Rahasia</span>
      </div>
    `;

  const sharesHtml = ASSET_KEYS.filter((a) => (player.shares?.[a] ?? 0) > 0)
    .map(
      (a) =>
        `<span class="share-chip tt-share-mini" style="background:${ASSET_COLORS[a]};">${ASSET_SHORT[a]} ${player.shares[a]}</span>`
    )
    .join('');

  return `
    <div
      class="tt-chair is-occupied ${isMe ? 'is-me-chair' : ''} ${isActive ? 'is-active-chair' : ''} ${player.isSkippedThisActionPhase ? 'is-skipped-chair' : ''}"
      data-seat-index="${seatNumber}"
      data-seat-player-id="${esc(player.id)}"
    >
      <div class="tt-chair-back" aria-hidden="true"></div>
      <div class="tt-seat-card">
        <div class="tt-seat-meta-row">
          <span class="tt-rank-chip">${player.turnRank > 0 ? `#${player.turnRank}` : `K${seatNumber}`}</span>
          ${statusChip || `<span class="tt-seat-num-inline">Kursi ${seatNumber}</span>`}
        </div>
        <div class="tt-seat-id">
          <span class="avatar-circle tt-seat-avatar" style="background:${esc(player.avatarColor)}">${esc(initial)}</span>
          <div class="tt-seat-name-wrap">
            <div class="tt-seat-name" title="${esc(player.name)}">
              ${esc(player.name)}
              ${isMe ? '<span class="tt-you-tag">KAMU</span>' : ''}
            </div>
            <div class="tt-seat-sub">
              ${player.isHost ? 'Host · ' : ''}${player.isBot ? 'Bot · ' : ''}${player.debts > 0 ? `<span class="tt-debt-warn">Utang ${player.debts}/5</span>` : 'Utang 0'}
            </div>
          </div>
        </div>

        <div class="tt-seat-bottom">
          ${coinsHtml}
          <div class="tt-seat-shares">
            ${sharesHtml || '<span class="tt-no-shares">0 saham</span>'}
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderBandarSeatHtml(state) {
  const sectorStacks = state.economySectorStackCounts ?? {
    keuangan: 0,
    konsumer: 0,
    agrikultur: 0,
    tambang: 0,
  };
  const dealtUnderSectors = Object.values(sectorStacks).reduce(
    (sum, n) => sum + (Number(n) || 0),
    0
  );
  const reserveEconomyDeck = Math.max(
    0,
    (state.economyDeckCount ?? 0) - dealtUnderSectors
  );
  const actionDeckCount = state.marketDeckCount ?? 0;
  const discardTotal =
    (state.discardedMarketCount ?? 0) + (state.discardedEconomyCount ?? 0);
  const topDiscarded = state.lastDiscardedMarketCard ?? null;
  const topDiscardArt = topDiscarded
    ? ACTION_CARD_ART_URLS[topDiscarded.action] ?? ''
    : '';
  const topDiscardAccent = topDiscarded
    ? ASSET_COLORS[topDiscarded.sector] ?? '#475569'
    : '#475569';

  return `
    <div class="tt-bandar-zone" data-seat-role="bank">
      <div class="tt-bandar-chair-back" aria-hidden="true"></div>

      <div class="tt-bandar-station">
        <!-- Bank Treasury Vector Coins (1, 2, 5, 10, 20, 50) -->
        <div class="tt-bank-treasury" data-tabletop-anchor="bank-treasury" title="Kas Bank / Bandar (Vektor Koin 1, 2, 5, 10, 20, 50)">
          <div class="tt-station-label">KAS BANK</div>
          <div class="tt-bank-coins-tray">
            ${[50, 20, 10, 5, 2, 1]
              .map(
                (denom) => `
                <div class="tt-bank-denom-pile" title="Koin ${denom}">
                  <img src="${COIN_VECTOR_URLS[denom]}" alt="Koin ${denom}" width="24" height="24" loading="eager" />
                </div>
              `
              )
              .join('')}
          </div>
        </div>

        <!-- Dealer Nameplate -->
        <div class="tt-bandar-badge">
          <div class="tt-bandar-crest">SL</div>
          <div>
            <div class="tt-bandar-title">BANDAR · BANK</div>
            <div class="tt-bandar-sub">Kursi 0 · Pusat Bursa &amp; Kas</div>
          </div>
        </div>

        <!-- 3 Physical Card Piles beside Bandar: Gray Economy Deck, Light-Blue Action Deck, Discard Pile -->
        <div class="tt-dealer-piles">
          <!-- Deck Kartu Ekonomi (Belakang Abu-Abu) -->
          <div class="tt-deck-pile is-economy-deck" data-deck="economy" title="Deck Kartu Ekonomi (Belakang Abu-Abu) — 6 kartu dibagikan ke bawah tiap sektor">
            <div class="tt-card-stack-visual ${reserveEconomyDeck > 0 ? 'has-depth' : 'is-depleted'}">
              <img src="${ECONOMY_CARD_BACK_URL}" alt="Deck Ekonomi" class="tt-pile-img" />
              <span class="tt-pile-count">${reserveEconomyDeck}</span>
            </div>
            <span class="tt-pile-label">Deck Ekonomi</span>
          </div>

          <!-- Deck Kartu Aksi / Bursa (Belakang Biru Muda) -->
          <div class="tt-deck-pile is-action-deck" data-deck="action" title="Deck Kartu Aksi / Bursa (Belakang Biru Muda) — ditarik sebelum Fase Bidding">
            <div class="tt-card-stack-visual ${actionDeckCount > 0 ? 'has-depth' : 'is-depleted'}">
              <img src="${ACTION_CARD_BACK_URL}" alt="Deck Kartu Aksi" class="tt-pile-img" />
              <span class="tt-pile-count">${actionDeckCount}</span>
            </div>
            <span class="tt-pile-label">Deck Aksi</span>
          </div>

          <!-- Pile Discard di Samping Bandar -->
          <div class="tt-deck-pile is-discard-pile" data-deck="discard" title="Pile Discard (Tumpukan Kartu Buangan Aksi & Ekonomi)">
            <div class="tt-discard-visual ${discardTotal > 0 ? 'has-cards' : 'is-empty'}">
              ${
                topDiscarded && topDiscardArt
                  ? `
                  <div class="tt-discard-top-card" style="border-color:${esc(topDiscardAccent)};">
                    <div class="tt-discard-band" style="background:${esc(topDiscardAccent)};">${esc(ASSET_SHORT[topDiscarded.sector] ?? '')}</div>
                    <img src="${topDiscardArt}" alt="${esc(topDiscarded.action)}" class="tt-discard-art" />
                  </div>
                `
                  : discardTotal > 0
                  ? `<img src="${ECONOMY_CARD_BACK_URL}" alt="Buangan" class="tt-pile-img is-discard-fanned" />`
                  : `<span class="tt-discard-placeholder">Kosong</span>`
              }
              <span class="tt-pile-count is-discard-count">${discardTotal}</span>
            </div>
            <span class="tt-pile-label">Discard</span>
          </div>
        </div>
      </div>
    </div>
  `;
}

/**
 * Render bingkai Meja Kotak/Bulat dengan 6 Kursi (1 Bandar di atas + 5 Kursi Pemain di sekeliling meja).
 * Hanya merender/memperbarui slot kursi & stasiun Bandar, sambil menjaga `#price-board` dan `#phase-stage`
 * di tengah permukaan meja felt tetap utuh tanpa flicker!
 */
export function renderSixSeatTabletopFrame(hosts, state, options = {}) {
  const {
    bandarContainer,
    leftSeatsContainer,
    rightSeatsContainer,
    bottomSeatContainer,
  } = hosts;
  if (!bandarContainer || !leftSeatsContainer || !rightSeatsContainer || !bottomSeatContainer) {
    return;
  }

  bandarContainer.innerHTML = renderBandarSeatHtml(state);

  const seats = arrangeFivePlayerSeats(state);
  // Kiri meja: Kursi 1 (atas) & Kursi 2 (bawah)
  leftSeatsContainer.innerHTML =
    renderPlayerSeatHtml(seats[0], 1, state, options) +
    renderPlayerSeatHtml(seats[1], 2, state, options);

  // Kanan meja: Kursi 5 (atas) & Kursi 4 (bawah)
  rightSeatsContainer.innerHTML =
    renderPlayerSeatHtml(seats[4], 5, state, options) +
    renderPlayerSeatHtml(seats[3], 4, state, options);

  // Bawah tengah: Kursi 3 (Kursi Pemain Lokal / Kamu!)
  bottomSeatContainer.innerHTML = renderPlayerSeatHtml(seats[2], 3, state, options);
}
