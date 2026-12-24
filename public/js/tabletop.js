import { ACTION_CARD_ART_URLS } from './fx.js';
import {
  ACTION_CARD_BACK_URL,
  COIN_VECTOR_URLS,
  ECONOMY_CARD_BACK_URL,
  renderCoinStackHtml,
} from './tabletopFx.js';
import { getLiveTimerValues } from './timerUi.js';
import {
  ASSET_COLORS,
  ASSET_SHORT,
  esc,
  getAssetPrice,
  getBotDifficultyLabel,
} from './utils.js';

const ASSET_KEYS = ['keuangan', 'konsumer', 'agrikultur', 'tambang', 'reksadana'];
const SECTOR_IDS = ['keuangan', 'konsumer', 'agrikultur', 'tambang'];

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

/**
 * Panel konfirmasi aksi (Bidding/Beli, Konfirmasi Jual, Lanjut Minggu Selanjutnya)
 * yang ditempatkan tepat di samping kursi/nickname pemain lokal!
 */
function renderMySeatConfirmDockHtml(state, uiDraft) {
  const me = state.me;
  if (!me || state.isHostViewer) return '';

  const myPlayer = state.players.find((p) => p.id === me.id);

  // FASE 0: PILIH KARTU URUTAN
  if (state.phase === 'order_draw') {
    return `
      <div class="tt-seat-confirm-dock is-phase-order">
        <span class="tt-dock-status ${me.hasPickedOrderCard ? 'is-done' : 'is-action'}">
          ${me.hasPickedOrderCard ? '✓ Kartu urutanmu terpilih · Menunggu pemain lain' : '↑ Klik 1 kartu urutan tertutup di meja'}
        </span>
      </div>
    `;
  }

  // FASE 1: BIDDING (KONFIRMASI BELI ANTRIAN)
  if (state.phase === 'bidding') {
    if (me.hasSubmittedBid) {
      return `
        <div class="tt-seat-confirm-dock is-phase-bidding">
          <span class="tt-dock-status is-done">
            ✓ Tawaran terkunci (${me.myBid} koin) · Menunggu lawan...
          </span>
        </div>
      `;
    }

    const minBid = me.canBidZeroEmergency ? 0 : 1;
    const maxBid = me.coins;
    const needsDebt = maxBid < 1 && !me.canBidZeroEmergency;

    if (needsDebt) {
      return `
        <div class="tt-seat-confirm-dock is-phase-bidding is-warn">
          <span class="tt-dock-note is-danger">Koinmu 0 — butuh Utang (+10) untuk bidding</span>
          <button id="btn-bid-take-debt" class="btn btn-gold btn-sm" type="button">
            + Ambil Utang (+10)
          </button>
        </div>
      `;
    }

    const currentVal = Math.max(minBid, Math.min(maxBid, uiDraft?.bidAmount ?? minBid));
    const presets = [1, 2, 5, 10].filter((v) => v >= minBid && v <= maxBid);
    if (presets.length < 3) {
      for (const extra of [3, 4]) {
        if (extra >= minBid && extra <= maxBid && !presets.includes(extra)) {
          presets.push(extra);
        }
      }
      presets.sort((a, b) => a - b);
    }

    return `
      <div class="tt-seat-confirm-dock is-phase-bidding">
        <div class="tt-dock-bid-controls">
          <div class="stepper is-compact-stepper">
            <button id="btn-bid-minus" type="button" ${currentVal <= minBid ? 'disabled' : ''}>−</button>
            <input id="input-bid-amount" type="number" min="${minBid}" max="${maxBid}" step="1" value="${currentVal}" aria-label="Jumlah koin tawaran" />
            <button id="btn-bid-plus" type="button" ${currentVal >= maxBid ? 'disabled' : ''}>+</button>
          </div>
          <div class="quick-chips tt-dock-chips">
            ${presets
              .map((v) => {
                const coinSvg = COIN_VECTOR_URLS[v];
                return `
                  <button
                    type="button"
                    class="btn btn-sm ${currentVal === v ? 'btn-primary' : 'btn-secondary'} btn-bid-preset"
                    data-val="${v}"
                  >
                    ${coinSvg ? `<img src="${coinSvg}" alt="" width="15" height="15" class="coin-chip-mini" />` : ''}
                    <span>${v}</span>
                  </button>
                `;
              })
              .join('')}
          </div>
          <button id="btn-submit-bid" class="btn btn-primary btn-sm tt-dock-primary-btn" type="button">
            Kunci Tawaran (${currentVal} Koin)
          </button>
        </div>
        <span class="tt-dock-balance">Sisa saldo: <strong>${me.coins - currentVal}</strong></span>
      </div>
    `;
  }

  // FASE 2: BURSA / AKSI (GILIRAN BELI / AMBIL KARTU)
  if (state.phase === 'action') {
    const isMyTurn = state.activePlayerId === me.id;
    const activePlayer = state.players.find((p) => p.id === state.activePlayerId);
    return `
      <div class="tt-seat-confirm-dock is-phase-action">
        ${
          isMyTurn
            ? `<span class="tt-dock-status is-turn">★ Giliranmu! Klik 1 kartu di meja untuk Simpan / Aksi</span>`
            : me.isSkippedThisActionPhase
            ? `<span class="tt-dock-status is-skip">Skip (Quickbuy) · Giliran ${esc(activePlayer?.name ?? '-')}</span>`
            : `<span class="tt-dock-status is-wait">Menunggu giliran ${esc(activePlayer?.name ?? '-')}...</span>`
        }
      </div>
    `;
  }

  // FASE 3: FASE JUAL (KONFIRMASI JUAL)
  if (state.phase === 'sell') {
    if (me.hasConfirmedSell) {
      return `
        <div class="tt-seat-confirm-dock is-phase-sell">
          <span class="tt-dock-status is-done">
            ✓ Keputusan Jual dikonfirmasi · Menunggu lawan...
          </span>
        </div>
      `;
    }

    const sellableSectors = SECTOR_IDS.filter((s) => (myPlayer?.shares?.[s] ?? 0) > 0);
    let totalRevenue = 0;
    let totalQty = 0;
    for (const s of sellableSectors) {
      const q = Math.min(myPlayer?.shares?.[s] ?? 0, uiDraft?.sellOrders?.[s] ?? 0);
      totalQty += q;
      totalRevenue += q * getAssetPrice(state, s);
    }

    const btnText =
      sellableSectors.length === 0
        ? 'Lanjut ke Fase Ekonomi'
        : totalRevenue > 0
        ? `Konfirmasi Jual (+${totalRevenue} Koin)`
        : 'Tahan Semua Saham';

    return `
      <div class="tt-seat-confirm-dock is-phase-sell">
        ${
          sellableSectors.length > 0
            ? `<span class="tt-dock-balance">Jual <strong>${totalQty} lbr</strong> · <strong style="color:#6b4508;">+${totalRevenue} Koin</strong></span>`
            : `<span class="tt-dock-balance">Tidak ada saham sektor untuk dijual</span>`
        }
        <button id="btn-confirm-sell" class="btn btn-primary btn-sm tt-dock-primary-btn" type="button">
          ${esc(btnText)}
        </button>
      </div>
    `;
  }

  // FASE 4: EKONOMI (KONFIRMASI LANJUT MINGGU SELANJUTNYA)
  if (state.phase === 'economy' && state.lastEconomySummary) {
    const summary = state.lastEconomySummary;
    const amReady = summary.readyPlayerIds.includes(me.id);
    const isFinalWeek = state.week >= state.maxWeeks;
    const liveTimer = getLiveTimerValues();
    const econLocked = liveTimer.active && liveTimer.readLockSec > 0;
    const readyLabel = amReady
      ? 'Sudah Siap ✓ (Menunggu lawan)'
      : isFinalWeek
      ? 'Lihat Klasemen Akhir'
      : `Lanjut Minggu ${state.week + 1}`;
    const forceLabel = isFinalWeek
      ? 'Host: Hitung Skor'
      : `Host: Mulai M${state.week + 1}`;

    return `
      <div class="tt-seat-confirm-dock is-phase-economy">
        <button
          id="btn-economy-ready"
          class="btn btn-primary btn-sm tt-dock-primary-btn"
          type="button"
          data-econ-lock-btn="1"
          data-ready-label="${esc(readyLabel)}"
          data-force-disabled="${amReady ? 'true' : 'false'}"
          ${amReady || econLocked ? 'disabled' : ''}
        >
          ${econLocked ? `Baca Efek Kartu (${liveTimer.readLockSec} dtk)` : esc(readyLabel)}
        </button>
        ${
          me.isHost
            ? `
            <button
              id="btn-economy-force"
              class="btn btn-secondary btn-sm"
              type="button"
              data-econ-lock-btn="1"
              data-ready-label="${esc(forceLabel)}"
              data-force-disabled="false"
              ${econLocked ? 'disabled' : ''}
            >
              ${econLocked ? `Kunci (${liveTimer.readLockSec} dtk)` : esc(forceLabel)}
            </button>
          `
            : ''
        }
      </div>
    `;
  }

  // GAME OVER
  if (state.phase === 'game_over') {
    return `
      <div class="tt-seat-confirm-dock is-phase-gameover">
        ${
          me.isHost
            ? `<button id="btn-seat-restart-lobby" class="btn btn-primary btn-sm" type="button">Main Lagi (Lobby)</button>`
            : ''
        }
        <button id="btn-seat-leave-room" class="btn btn-secondary btn-sm" type="button">Keluar Room</button>
      </div>
    `;
  }

  return '';
}

function bindMySeatConfirmDockEvents(container, state, uiDraft, handlers) {
  if (!container || !state?.me || !handlers) return;

  if (state.phase === 'bidding') {
    const me = state.me;
    const minBid = me.canBidZeroEmergency ? 0 : 1;
    const maxBid = me.coins;
    const minusBtn = container.querySelector('#btn-bid-minus');
    const plusBtn = container.querySelector('#btn-bid-plus');
    const inputEl = container.querySelector('#input-bid-amount');
    const submitBtn = container.querySelector('#btn-submit-bid');
    const balanceStrong = container.querySelector('.tt-dock-balance strong');
    const presetBtns = Array.from(container.querySelectorAll('.btn-bid-preset'));

    const updateVal = (next) => {
      const clamped = Math.max(minBid, Math.min(maxBid, Math.floor(Number(next) || minBid)));
      if (uiDraft) uiDraft.bidAmount = clamped;
      if (inputEl) inputEl.value = String(clamped);
      if (minusBtn) minusBtn.disabled = clamped <= minBid;
      if (plusBtn) plusBtn.disabled = clamped >= maxBid;
      if (submitBtn) submitBtn.textContent = `Kunci Tawaran (${clamped} Koin)`;
      if (balanceStrong) balanceStrong.textContent = String(me.coins - clamped);
      for (const btn of presetBtns) {
        const val = Number(btn.getAttribute('data-val'));
        btn.classList.toggle('btn-primary', val === clamped);
        btn.classList.toggle('btn-secondary', val !== clamped);
      }
    };

    container.querySelector('#btn-bid-take-debt')?.addEventListener('click', () => {
      handlers.onTakeDebt?.();
    });
    minusBtn?.addEventListener('click', () => {
      updateVal((uiDraft?.bidAmount ?? minBid) - 1);
    });
    plusBtn?.addEventListener('click', () => {
      updateVal((uiDraft?.bidAmount ?? minBid) + 1);
    });
    inputEl?.addEventListener('change', (e) => {
      updateVal(e.target.value);
    });
    presetBtns.forEach((btn) => {
      btn.addEventListener('click', () => updateVal(btn.getAttribute('data-val')));
    });
    submitBtn?.addEventListener('click', () => {
      const val = Math.max(minBid, Math.min(maxBid, Math.floor(uiDraft?.bidAmount ?? minBid)));
      handlers.onSubmitBid?.(val);
    });
    return;
  }

  if (state.phase === 'sell') {
    container.querySelector('#btn-confirm-sell')?.addEventListener('click', () => {
      const cleanOrders = {};
      for (const s of SECTOR_IDS) {
        if ((uiDraft?.sellOrders?.[s] ?? 0) > 0) {
          cleanOrders[s] = uiDraft.sellOrders[s];
        }
      }
      handlers.onSubmitSell?.(cleanOrders);
    });
    return;
  }

  if (state.phase === 'economy') {
    container.querySelector('#btn-economy-ready')?.addEventListener('click', () => {
      handlers.onConfirmEconomy?.(false);
    });
    container.querySelector('#btn-economy-force')?.addEventListener('click', () => {
      handlers.onConfirmEconomy?.(true);
    });
    return;
  }

  if (state.phase === 'game_over') {
    container.querySelector('#btn-seat-restart-lobby')?.addEventListener('click', () => {
      handlers.onRestartLobby?.();
    });
    container.querySelector('#btn-seat-leave-room')?.addEventListener('click', () => {
      handlers.onLeaveRoom?.();
    });
  }
}

function renderPlayerSeatHtml(player, seatNumber, state, options = {}) {
  const { hideMyCoins = false, isJudgeView = false, uiDraft = null } = options;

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
      ? '<span class="tt-status-pill is-ready">Sudah Pilih ✓</span>'
      : '<span class="tt-status-pill is-wait">Memilih...</span>';
  } else if (state.phase === 'bidding') {
    statusChip = player.hasSubmittedBid
      ? '<span class="tt-status-pill is-ready">Bid Siap ✓</span>'
      : '<span class="tt-status-pill is-wait">Bidding...</span>';
  } else if (state.phase === 'sell') {
    statusChip = player.hasConfirmedSell
      ? '<span class="tt-status-pill is-ready">Jual Siap ✓</span>'
      : '<span class="tt-status-pill is-wait">Fase Jual...</span>';
  } else if (state.phase === 'economy') {
    const isEcoReady = Boolean(state.lastEconomySummary?.readyPlayerIds?.includes(player.id));
    const nextLabel = state.week >= state.maxWeeks ? 'Siap Akhir ✓' : `Siap M${state.week + 1} ✓`;
    statusChip = isEcoReady
      ? `<span class="tt-status-pill is-ready">${nextLabel}</span>`
      : '<span class="tt-status-pill is-wait">Menyimak...</span>';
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
        ${renderCoinStackHtml(player.coins, { size: isMe ? 22 : 20, maxIcons: isMe ? 5 : 4 })}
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

  const confirmDockHtml = isMe ? renderMySeatConfirmDockHtml(state, uiDraft) : '';

  return `
    <div
      class="tt-chair is-occupied ${isMe ? 'is-me-chair' : ''} ${isActive ? 'is-active-chair' : ''} ${player.isSkippedThisActionPhase ? 'is-skipped-chair' : ''}"
      data-seat-index="${seatNumber}"
      data-seat-player-id="${esc(player.id)}"
    >
      <div class="tt-chair-back" aria-hidden="true"></div>
      <div class="tt-seat-card ${confirmDockHtml ? 'has-confirm-dock' : ''}">
        <div class="tt-seat-profile-cluster">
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
                ${player.isHost ? 'Host · ' : ''}${player.isBot ? `Bot (${esc(getBotDifficultyLabel(player.botDifficulty))}) · ` : ''}${player.debts > 0 ? `<span class="tt-debt-warn">Utang ${player.debts}/5</span>` : 'Utang 0'}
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

        ${confirmDockHtml}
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
 * Menempatkan kontrol konfirmasi (Bidding/Beli, Jual, Lanjut Minggu) tepat di samping kursi pemain lokal!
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

  // Bawah tengah: Kursi 3 (Kursi Pemain Lokal / Kamu + Dock Konfirmasi Aksi di sampingnya!)
  bottomSeatContainer.innerHTML = renderPlayerSeatHtml(seats[2], 3, state, options);
  if (options.seatHandlers && state.me) {
    bindMySeatConfirmDockEvents(
      bottomSeatContainer,
      state,
      options.uiDraft,
      options.seatHandlers
    );
  }
}
