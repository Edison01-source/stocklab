import { getEconomyPlaybackSnapshot } from './economyPlayback.js';
import {
  ACTION_CARD_ART_URLS,
  COIN_ICON_URL,
  CRASH_ICON_URL,
  ECONOMY_CARD_ART_URLS,
  SPLIT_ICON_URL,
  TROPHY_ICON_URL,
  getSectorIconImg,
} from './fx.js';
import { COIN_VECTOR_URLS, ECONOMY_CARD_BACK_URL } from './tabletopFx.js';
import { getLiveTimerValues, renderModalTimerBadgeHtml } from './timerUi.js';
import {
  ASSET_COLORS,
  ASSET_NAMES,
  ASSET_SHORT,
  ECO_COLOR_LABELS,
  esc,
  getAssetPrice,
} from './utils.js';

const SECTOR_IDS = ['keuangan', 'konsumer', 'agrikultur', 'tambang'];
const ASSET_IDS = ['keuangan', 'konsumer', 'agrikultur', 'tambang', 'reksadana'];

function renderPeekBanner(state) {
  const peeked = state.me?.peekedEconomy;
  if (!peeked || peeked.length === 0) return '';

  return `
    <div class="peek-banner">
      <div class="peek-banner-head">
        <strong>Intipan Rahasia Info Bursa (Hanya Kamu yang Lihat)</strong>
        <span class="tag tag-gold">Minggu ${state.week}</span>
      </div>
      <div class="peek-grid">
        ${peeked
          .map(
            (item) => `
            <div class="eco-card eco-${esc(item.card.color)}">
              <div class="eco-card-head">
                <span>Slot #${item.slotIndex + 1} · ${esc(ASSET_NAMES[item.sector])}</span>
                <span>${esc(ECO_COLOR_LABELS[item.card.color])}</span>
              </div>
              <div class="eco-card-body">
                <div class="eco-card-title">${esc(item.card.title)}</div>
                <div class="eco-card-effect">${esc(item.card.shortEffect)}</div>
                ${
                  item.card.type === 'world_oil_regulation' && item.sector !== 'tambang'
                    ? `<span class="tag tag-purple" style="margin:4px 0;">Posisi saat ini di ${esc(ASSET_NAMES[item.sector])} · Baru pindah ke Tambang saat dibuka!</span>`
                    : ''
                }
                <div class="eco-card-desc">${esc(item.card.description)}</div>
              </div>
            </div>
          `
          )
          .join('')}
      </div>
    </div>
  `;
}

export function renderPhaseStage(container, state, metadata, uiDraft, handlers) {
  const peekHtml =
    state.phase === 'action' || state.phase === 'sell' ? renderPeekBanner(state) : '';

  if (state.phase === 'order_draw') {
    container.innerHTML = renderOrderDrawHtml(state);
    bindOrderDrawEvents(container, handlers);
    return;
  }

  if (state.phase === 'bidding') {
    container.innerHTML = renderBiddingHtml(state, metadata, uiDraft);
    bindBiddingEvents(container, state, uiDraft, handlers);
    return;
  }

  if (state.phase === 'action') {
    container.innerHTML = peekHtml + renderActionStageHtml(state, metadata);
    bindActionStageEvents(container, state, handlers);
    return;
  }

  if (state.phase === 'sell') {
    container.innerHTML = peekHtml + renderSellStageHtml(state, uiDraft);
    bindSellStageEvents(container, state, uiDraft, handlers);
    return;
  }

  if (state.phase === 'economy') {
    container.innerHTML = renderEconomyStageHtml(state);
    bindEconomyStageEvents(container, handlers);
    return;
  }

  if (state.phase === 'game_over') {
    container.innerHTML = renderGameOverHtml(state);
    container.querySelector('#btn-restart-lobby')?.addEventListener('click', handlers.onRestartLobby);
    container.querySelector('#btn-gameover-leave')?.addEventListener('click', handlers.onLeaveRoom);
  }
}

/* ==================== FASE 0: PILIH KARTU URUTAN (1–N) · 3D INTERAKTIF ==================== */
function renderOrderDrawHtml(state) {
  const me = state.me;
  const total = state.players.length;
  const pickedCount = state.orderDrawSlots.filter((s) => s.pickedByPlayerId !== null).length;
  const cardLetters = ['A', 'B', 'C', 'D', 'E'];

  return `
    <div class="surface-card stage-card">
      <div class="stage-header">
        <div>
          <h2>Pilih Kartu Urutan Awal (1–${total})</h2>
          <p class="muted-text">
            Klik 1 kartu tertutup di bawah untuk membaliknya secara interaktif. Setelah semua memilih, kartu urutan dibuka serentak lalu 6 kartu Ekonomi (abu-abu) dibagikan ke bawah tiap sektor &amp; kartu Aksi (biru muda) ditarik ke meja!
          </p>
        </div>
        <span class="tag tag-gold">${pickedCount}/${total} Terpilih</span>
      </div>

      ${
        me.hasPickedOrderCard
          ? `
          <div class="turn-banner is-my-turn">
            <div>
              <strong>Kartu urutanmu sudah dipilih!</strong>
              <div style="font-size:0.84rem; opacity:0.9;">Semua kartu akan dibalik serentak begitu pemain lain selesai memilih...</div>
            </div>
          </div>
        `
          : `
          <div class="turn-banner">
            <strong>Silakan klik salah satu kartu tertutup di bawah!</strong>
            <span class="tag tag-emerald">Animasi Flip 3D · 1–${total}</span>
          </div>
        `
      }

      <div class="order-cards-grid">
        ${state.orderDrawSlots
          .map((slot) => {
            const isPicked = slot.pickedByPlayerId !== null;
            const isMine = slot.pickedByPlayerId === me.id;
            const canPick = !isPicked && !me.hasPickedOrderCard;
            const letter = cardLetters[slot.slotIndex] ?? String(slot.slotIndex + 1);
            const initial = (slot.pickedByName ?? '')
              .replace(/^Bot\s+/i, '')
              .slice(0, 1)
              .toUpperCase();

            return `
              <button
                type="button"
                class="order-flip-card btn-pick-order-card ${isPicked ? 'is-flipped is-picked' : 'is-unflipped'} ${isMine ? 'is-mine' : ''}"
                data-slot-index="${slot.slotIndex}"
                ${canPick ? '' : 'disabled'}
              >
                <div class="order-flip-inner">
                  <div class="order-flip-back">
                    <span class="order-card-label">Kartu ${letter}</span>
                    <span class="order-flip-badge">?</span>
                    <span class="order-flip-hint">${canPick ? 'Klik untuk Balik' : 'Tertutup'}</span>
                  </div>
                  <div class="order-flip-front ${isMine ? 'is-mine-front' : ''}">
                    <span class="order-card-label">Kartu ${letter}</span>
                    <span class="order-flip-check">${isMine ? '★' : '✓'}</span>
                    <div class="order-card-status">
                      ${
                        isMine
                          ? '<span class="tag tag-gold">Pilihanmu</span>'
                          : isPicked
                          ? `<span class="order-picker-pill"><span class="avatar-circle" style="width:20px; height:20px; font-size:0.68rem; background:${esc(slot.pickedByColor)}">${esc(initial)}</span> ${esc(slot.pickedByName)}</span>`
                          : ''
                      }
                    </div>
                  </div>
                </div>
              </button>
            `;
          })
          .join('')}
      </div>
    </div>
  `;
}

function bindOrderDrawEvents(container, handlers) {
  container.querySelectorAll('.btn-pick-order-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      const slotIndex = Number(btn.getAttribute('data-slot-index'));
      // Langsung putar kartu 3D secara interaktif di UI saat diklik!
      btn.classList.remove('is-unflipped');
      btn.classList.add('is-flipped', 'is-mine');
      btn.disabled = true;
      window.setTimeout(() => {
        handlers.onPickOrderCard(slotIndex);
      }, 240);
    });
  });
}

function getMarketGridCols(cardCount) {
  if (cardCount >= 9) return 5;
  if (cardCount >= 7) return 4;
  return 3;
}

function renderMarketCardTile(state, card, actionsMeta, options = {}) {
  const { interactive = false, footerText = 'Terbuka di Bursa' } = options;
  const actionInfo = actionsMeta[card.action] ?? {
    title: card.action,
    shortDesc: '',
  };
  const price = getAssetPrice(state, card.sector);
  const artUrl = ACTION_CARD_ART_URLS[card.action];

  return `
    <button
      type="button"
      class="market-card is-tabletop ${interactive ? 'btn-pick-market-card' : ''}"
      data-card-id="${esc(card.id)}"
      data-market-card-id="${esc(card.id)}"
      ${interactive ? '' : 'disabled'}
    >
      <div class="market-card-band" style="background:${ASSET_COLORS[card.sector]}">
        <span style="display:inline-flex; align-items:center; gap:4px; min-width:0;">
          ${getSectorIconImg(card.sector, 15, 'sector-header-icon')}
          <span class="market-card-sector-name">${esc(ASSET_NAMES[card.sector])}</span>
        </span>
        <span class="market-card-price">Rp ${price}</span>
      </div>
      ${
        artUrl
          ? `
          <div class="market-card-art">
            <img src="${artUrl}" alt="${esc(actionInfo.title)}" loading="eager" />
          </div>
        `
          : ''
      }
      <div class="market-card-body">
        <div class="market-card-action">${esc(actionInfo.title)}</div>
        <div class="market-card-desc">${esc(actionInfo.shortDesc)}</div>
      </div>
      <div class="market-card-footer">
        ${esc(footerText)}
      </div>
    </button>
  `;
}

/* ==================== FASE 1: BIDDING ==================== */
function renderBiddingHtml(state, metadata, uiDraft) {
  const me = state.me;
  const minBid = me.canBidZeroEmergency ? 0 : 1;
  const maxBid = me.coins;
  const needsDebt = maxBid < 1 && !me.canBidZeroEmergency;
  const currentVal = Math.max(minBid, Math.min(maxBid, uiDraft.bidAmount));
  const actionsMeta = metadata?.actions ?? {};
  const gridCols = getMarketGridCols(state.marketCards.length);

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
    <div class="surface-card stage-card tabletop-one-screen-card">
      <div class="tabletop-top-row">
        <div class="tabletop-title-group">
          <h2>Fase 1 · Bidding &amp; Meja Bursa · M${state.week}</h2>
          <span class="tag tag-gold">Min Bid ${minBid}</span>
          <span class="tag tag-emerald">${state.marketCards.length} Kartu Terbuka</span>
          <span class="muted-text tabletop-hint-inline">Kartu ditarik dari Deck Aksi (biru muda) sebelum Bidding</span>
        </div>

        <div class="bid-status-inline">
          ${state.players
            .map(
              (p) => `
              <span class="bid-status-pill ${p.hasSubmittedBid ? 'ready' : ''}">
                ${esc(p.name)} ${p.hasSubmittedBid ? '✓' : '…'}
              </span>
            `
            )
            .join('')}
        </div>
      </div>

      ${
        state.week === 1 && state.initialOrderResults && state.initialOrderResults.length > 0
          ? `
          <div class="bid-results-strip is-compact-strip" style="background: var(--gold-soft); border-color: #e0c482;">
            <strong>Urutan Awal (Tie-breaker M1):</strong>
            ${state.initialOrderResults
              .map((r) => `<span class="tag tag-gold">#${r.rank} ${esc(r.playerName)}</span>`)
              .join('')}
          </div>
        `
          : ''
      }

      ${
        me.hasSubmittedBid
          ? `
          <div class="turn-banner is-my-turn is-compact-banner">
            <strong>Tawaran rahasiamu (${me.myBid} koin) sudah terkunci!</strong>
            <span style="font-size:0.8rem; opacity:0.9;">Menunggu pemain lain mengunci tawaran...</span>
          </div>
        `
          : needsDebt
          ? `
          <div class="bid-compact-bar is-debt-warn">
            <span style="color:var(--red); font-weight:700; font-size:0.84rem;">
              Koinmu 0! Ambil 1 Utang (+10 koin, tagihan akhir 13) untuk bidding.
            </span>
            <button id="btn-bid-take-debt" class="btn btn-gold btn-sm" type="button">
              + Ambil Utang (+10 Koin)
            </button>
          </div>
        `
          : `
          <div class="bid-compact-bar">
            <div class="stepper is-compact-stepper">
              <button id="btn-bid-minus" type="button" ${currentVal <= minBid ? 'disabled' : ''}>−</button>
              <input id="input-bid-amount" type="number" min="${minBid}" max="${maxBid}" step="1" value="${currentVal}" />
              <button id="btn-bid-plus" type="button" ${currentVal >= maxBid ? 'disabled' : ''}>+</button>
            </div>

            <div class="quick-chips">
              ${presets
                .map((v) => {
                  const coinSvg = COIN_VECTOR_URLS[v];
                  return `
                  <button
                    type="button"
                    class="btn btn-sm ${currentVal === v ? 'btn-primary' : 'btn-secondary'} btn-bid-preset"
                    data-val="${v}"
                  >
                    ${coinSvg ? `<img src="${coinSvg}" alt="" width="16" height="16" class="coin-chip-mini" />` : ''}
                    <span>${v}</span>
                  </button>
                `;
                })
                .join('')}
            </div>

            <button id="btn-submit-bid" class="btn btn-primary btn-sm" type="button">
              Kunci Tawaran (${currentVal} Koin)
            </button>

            <span class="muted-text" style="font-size:0.76rem; margin-left:auto;">
              Saldo: <strong>${me.coins}</strong> → <strong>${me.coins - currentVal}</strong>
            </span>
          </div>
        `
      }

      <div class="market-cards-grid cols-${gridCols}" data-cols="${gridCols}">
        ${state.marketCards
          .map((card) =>
            renderMarketCardTile(state, card, actionsMeta, {
              interactive: false,
              footerText: 'Dipilih setelah Bidding',
            })
          )
          .join('')}
      </div>
    </div>
  `;
}

function bindBiddingEvents(container, state, uiDraft, handlers) {
  const me = state.me;
  const minBid = me.canBidZeroEmergency ? 0 : 1;
  const maxBid = me.coins;

  const updateVal = (next) => {
    const clamped = Math.max(minBid, Math.min(maxBid, Math.floor(Number(next) || minBid)));
    uiDraft.bidAmount = clamped;
    handlers.onRerender();
  };

  container.querySelector('#btn-bid-take-debt')?.addEventListener('click', handlers.onTakeDebt);
  container.querySelector('#btn-bid-minus')?.addEventListener('click', () => updateVal(uiDraft.bidAmount - 1));
  container.querySelector('#btn-bid-plus')?.addEventListener('click', () => updateVal(uiDraft.bidAmount + 1));

  container.querySelector('#input-bid-amount')?.addEventListener('change', (e) => {
    updateVal(e.target.value);
  });

  container.querySelectorAll('.btn-bid-preset').forEach((btn) => {
    btn.addEventListener('click', () => updateVal(btn.getAttribute('data-val')));
  });

  container.querySelector('#btn-submit-bid')?.addEventListener('click', () => {
    const val = Math.max(minBid, Math.min(maxBid, Math.floor(uiDraft.bidAmount)));
    handlers.onSubmitBid(val);
  });
}

/* ==================== FASE 2: BURSA / AKSI ==================== */
function renderActionStageHtml(state, metadata) {
  const me = state.me;
  const isMyTurn = state.activePlayerId === me.id;
  const activePlayer = state.players.find((p) => p.id === state.activePlayerId);
  const actionsMeta = metadata?.actions ?? {};
  const gridCols = getMarketGridCols(state.marketCards.length);

  return `
    <div class="surface-card stage-card tabletop-one-screen-card">
      <div class="tabletop-top-row">
        <div style="min-width:0;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <h2 style="font-size:1.12rem;">Meja Bursa · Minggu ${state.week}</h2>
            <span class="tag tag-emerald">Tersisa ${state.marketCards.length} Kartu</span>
            <span class="tag ${isMyTurn ? 'tag-gold' : ''}">
              ${
                isMyTurn
                  ? '★ Giliran Kamu!'
                  : me.isSkippedThisActionPhase
                  ? `Skip (Quickbuy) · Giliran ${esc(activePlayer?.name ?? '-')}`
                  : `Giliran: ${esc(activePlayer?.name ?? '-')}`
              }
            </span>
          </div>
          <p class="muted-text" style="font-size:0.78rem; margin-top:2px;">
            ${
              isMyTurn
                ? 'Klik 1 kartu di meja untuk <strong>Disimpan sebagai Saham</strong> atau <strong>Dipakai Kartu Aksinya</strong> (gratis, sudah dibayar saat bidding).'
                : `Menunggu ${esc(activePlayer?.name ?? '-')} memilih kartu dari meja bursa...`
            }
          </p>
        </div>

        ${
          state.lastBiddingResults.length > 0
            ? `
            <div class="bid-status-inline">
              ${state.lastBiddingResults
                .map(
                  (r) =>
                    `<span class="bid-status-pill ${r.playerId === state.activePlayerId ? 'is-turn' : ''}">#${r.newRank} ${esc(r.playerName)} (${r.bid})</span>`
                )
                .join('')}
            </div>
          `
            : ''
        }
      </div>

      <div class="market-cards-grid cols-${gridCols}" data-cols="${gridCols}">
        ${state.marketCards
          .map((card) =>
            renderMarketCardTile(state, card, actionsMeta, {
              interactive: isMyTurn,
              footerText: isMyTurn
                ? 'Pilih: Simpan / Aksi →'
                : 'Terbuka di Bursa',
            })
          )
          .join('')}
      </div>
    </div>
  `;
}

function bindActionStageEvents(container, state, handlers) {
  container.querySelectorAll('.btn-pick-market-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cardId = btn.getAttribute('data-card-id');
      const card = state.marketCards.find((c) => c.id === cardId);
      if (card) handlers.onOpenCardModal(card);
    });
  });
}

/* ==================== MODAL KEPUTUSAN KARTU BURSA ==================== */
export function renderCardDecisionModal(container, state, metadata, card, modalState, handlers) {
  const me = state.me;
  const myPlayer = state.players.find((p) => p.id === me.id);
  const actionsMeta = metadata?.actions ?? {};
  const actionInfo = actionsMeta[card.action] ?? { title: card.action, fullDesc: '' };

  const currentOwned = myPlayer.shares[card.sector] ?? 0;
  const isTradingFeeCard = card.action === 'trading_fee';
  const keepFee = isTradingFeeCard ? currentOwned + 1 : 0;
  const canAffordKeep = me.coins >= keepFee || me.debts >= me.maxDebts;

  // Build specific action controls
  let actionControlHtml = '';
  let canExecuteAction = true;
  let actionDisabledReason = '';

  if (card.action === 'info_bursa') {
    const picked = modalState.infoBursaSectors ?? [];
    const alreadyPeekedSet = new Set((me.peekedEconomy ?? []).map((p) => p.sector));

    if (picked.length !== 2) {
      canExecuteAction = false;
      actionDisabledReason = `Pilih tepat 2 sektor saham yang ingin diintip (${picked.length}/2 dipilih).`;
    }

    actionControlHtml = `
      <p class="muted-text" style="font-size:0.84rem; margin-bottom: 8px;">
        Dapatkan <strong>+2 koin</strong> dari bank dan pilih <strong>2 sektor saham</strong> untuk melihat kartu ekonomi Minggu ${state.week} secara rahasia:
      </p>
      <div class="option-grid">
        ${state.sectorOrder
          .map((sec, idx) => {
            const isSel = picked.includes(sec);
            const seenBefore = alreadyPeekedSet.has(sec);
            return `
              <button
                type="button"
                class="pickable-card btn-toggle-ib ${isSel ? 'selected' : ''}"
                data-sector="${sec}"
              >
                <div style="display:flex; justify-content:space-between; align-items:center;">
                  <strong style="color:${ASSET_COLORS[sec]}">${esc(ASSET_NAMES[sec])}</strong>
                  <span style="font-family:var(--font-mono); font-size:0.78rem;">Rp ${state.sectors[sec].price}</span>
                </div>
                <div style="font-size:0.76rem; color:var(--ink-secondary); margin-top:2px;">
                  Slot #${idx + 1} ${seenBefore ? '· Sudah diintip ✓' : '· Kartu Ekonomi Rahasia'}
                </div>
              </button>
            `;
          })
          .join('')}
      </div>
    `;
  } else if (card.action === 'rumor') {
    const mode = modalState.rumorMode ?? 'single'; // 'single' (±2/±1 pada 1 sektor) | 'split' (±1 pada 2 sektor)

    if (mode === 'single') {
      const selSector = modalState.targetSector ?? state.sectorOrder[0];
      const secView = state.sectors[selSector];
      const idx = secView.trackIndex;
      const maxIdx = secView.track.length - 1;
      const allowedDeltas = [2, 1, -1, -2].filter(
        (d) => idx + d >= 0 && idx + d <= maxIdx
      );
      const chosenDelta = allowedDeltas.includes(modalState.singleDelta)
        ? modalState.singleDelta
        : allowedDeltas[0] ?? 1;
      modalState.targetSector = selSector;
      modalState.singleDelta = chosenDelta;

      if (allowedDeltas.length === 0) {
        canExecuteAction = false;
        actionDisabledReason = 'Tidak ada langkah valid untuk sektor ini tanpa memicu Crash/Split.';
      }

      const deltaBtn = (d, label, variant) => {
        const nextIdx = idx + d;
        const ok = nextIdx >= 0 && nextIdx <= maxIdx;
        const isSel = chosenDelta === d && ok;
        const targetText = ok
          ? `→ ${secView.track[nextIdx]}`
          : d > 0
          ? 'Batas Split'
          : 'Batas Crash';
        return `
          <button
            type="button"
            class="btn btn-sm ${isSel ? variant : 'btn-secondary'} btn-rumor-single-delta"
            data-delta="${d}"
            ${ok ? '' : 'disabled'}
          >
            ${label} (${targetText})
          </button>
        `;
      };

      actionControlHtml = `
        <div style="display:flex; gap:6px; margin-bottom:12px;">
          <button type="button" class="btn btn-sm btn-primary btn-rumor-mode" data-mode="single" style="flex:1;">
            1 Sektor (±2 / ±1 Poin)
          </button>
          <button type="button" class="btn btn-sm btn-secondary btn-rumor-mode" data-mode="split" style="flex:1;">
            2 Sektor (±1 Poin)
          </button>
        </div>

        <div class="form-group" style="margin-bottom:10px;">
          <label for="rumor-sector-select">Target Sektor (selain Reksadana)</label>
          <select id="rumor-sector-select">
            ${state.sectorOrder
              .map(
                (s) => `
                <option value="${s}" ${selSector === s ? 'selected' : ''}>
                  ${esc(ASSET_NAMES[s])} (Harga saat ini: ${state.sectors[s].price})
                </option>
              `
              )
              .join('')}
          </select>
        </div>

        <div class="option-grid" style="margin-top:6px;">
          ${deltaBtn(2, '▲ Naik +2', 'btn-primary')}
          ${deltaBtn(1, '▲ Naik +1', 'btn-primary')}
          ${deltaBtn(-1, '▼ Turun -1', 'btn-danger')}
          ${deltaBtn(-2, '▼ Turun -2', 'btn-danger')}
        </div>
      `;
    } else {
      // Mode 2 sektor berbeda (±1 masing-masing)
      const secA = modalState.splitSectorA ?? state.sectorOrder[0];
      let secB = modalState.splitSectorB ?? state.sectorOrder.find((s) => s !== secA);
      if (secB === secA) {
        secB = state.sectorOrder.find((s) => s !== secA);
      }
      modalState.splitSectorA = secA;
      modalState.splitSectorB = secB;

      const viewA = state.sectors[secA];
      const viewB = state.sectors[secB];
      const canAUp = viewA.trackIndex + 1 < viewA.track.length;
      const canADown = viewA.trackIndex - 1 >= 0;
      const canBUp = viewB.trackIndex + 1 < viewB.track.length;
      const canBDown = viewB.trackIndex - 1 >= 0;

      let dirA = modalState.splitDirA ?? (canAUp ? 1 : -1);
      if ((dirA === 1 && !canAUp) || (dirA === -1 && !canADown)) {
        dirA = canAUp ? 1 : -1;
      }
      let dirB = modalState.splitDirB ?? (canBUp ? 1 : -1);
      if ((dirB === 1 && !canBUp) || (dirB === -1 && !canBDown)) {
        dirB = canBUp ? 1 : -1;
      }
      modalState.splitDirA = dirA;
      modalState.splitDirB = dirB;

      const validA = (dirA === 1 && canAUp) || (dirA === -1 && canADown);
      const validB = (dirB === 1 && canBUp) || (dirB === -1 && canBDown);
      if (!validA || !validB) {
        canExecuteAction = false;
        actionDisabledReason = 'Salah satu sektor tidak punya langkah valid tanpa memicu Crash/Split.';
      }

      actionControlHtml = `
        <div style="display:flex; gap:6px; margin-bottom:12px;">
          <button type="button" class="btn btn-sm btn-secondary btn-rumor-mode" data-mode="single" style="flex:1;">
            1 Sektor (±2 / ±1 Poin)
          </button>
          <button type="button" class="btn btn-sm btn-primary btn-rumor-mode" data-mode="split" style="flex:1;">
            2 Sektor (±1 Poin)
          </button>
        </div>

        <div class="form-group" style="margin-bottom:10px;">
          <label for="rumor-split-sec-a">Sektor Pertama (±1 Poin)</label>
          <select id="rumor-split-sec-a">
            ${state.sectorOrder
              .map(
                (s) => `
                <option value="${s}" ${secA === s ? 'selected' : ''}>
                  ${esc(ASSET_NAMES[s])} (Harga: ${state.sectors[s].price})
                </option>
              `
              )
              .join('')}
          </select>
          <div style="display:flex; gap:8px; margin-top:6px;">
            <button type="button" class="btn btn-sm ${dirA === 1 ? 'btn-primary' : 'btn-secondary'} btn-rumor-split-dir" data-slot="A" data-dir="1" ${canAUp ? '' : 'disabled'} style="flex:1;">
              ▲ Naik +1 (${canAUp ? `→ ${viewA.track[viewA.trackIndex + 1]}` : 'Batas Split'})
            </button>
            <button type="button" class="btn btn-sm ${dirA === -1 ? 'btn-danger' : 'btn-secondary'} btn-rumor-split-dir" data-slot="A" data-dir="-1" ${canADown ? '' : 'disabled'} style="flex:1;">
              ▼ Turun -1 (${canADown ? `→ ${viewA.track[viewA.trackIndex - 1]}` : 'Batas Crash'})
            </button>
          </div>
        </div>

        <div class="form-group" style="margin-bottom:6px;">
          <label for="rumor-split-sec-b">Sektor Kedua (harus berbeda, ±1 Poin)</label>
          <select id="rumor-split-sec-b">
            ${state.sectorOrder
              .filter((s) => s !== secA)
              .map(
                (s) => `
                <option value="${s}" ${secB === s ? 'selected' : ''}>
                  ${esc(ASSET_NAMES[s])} (Harga: ${state.sectors[s].price})
                </option>
              `
              )
              .join('')}
          </select>
          <div style="display:flex; gap:8px; margin-top:6px;">
            <button type="button" class="btn btn-sm ${dirB === 1 ? 'btn-primary' : 'btn-secondary'} btn-rumor-split-dir" data-slot="B" data-dir="1" ${canBUp ? '' : 'disabled'} style="flex:1;">
              ▲ Naik +1 (${canBUp ? `→ ${viewB.track[viewB.trackIndex + 1]}` : 'Batas Split'})
            </button>
            <button type="button" class="btn btn-sm ${dirB === -1 ? 'btn-danger' : 'btn-secondary'} btn-rumor-split-dir" data-slot="B" data-dir="-1" ${canBDown ? '' : 'disabled'} style="flex:1;">
              ▼ Turun -1 (${canBDown ? `→ ${viewB.track[viewB.trackIndex - 1]}` : 'Batas Crash'})
            </button>
          </div>
        </div>
      `;
    }
  } else if (card.action === 'quickbuy') {
    const otherCards = state.marketCards.filter((c) => c.id !== card.id);
    const picked = modalState.quickbuyCardIds ?? [];

    if (otherCards.length < 2) {
      canExecuteAction = false;
      actionDisabledReason = 'Butuh minimal 2 kartu lain di meja bursa untuk memakai Quickbuy.';
    } else if (picked.length !== 2) {
      canExecuteAction = false;
      actionDisabledReason = `Pilih tepat 2 kartu lain di bawah (${picked.length}/2 dipilih).`;
    }

    actionControlHtml = `
      <p class="muted-text" style="font-size:0.84rem;">
        Pilih <strong>2 kartu lain</strong> di meja untuk langsung disimpan sebagai saham <strong>tanpa mengaktifkan efek kartu aksi</strong> (termasuk bebas biaya Trading Fee). Giliranmu selanjutnya di Fase Bursa ini akan di-skip.
      </p>
      <div class="option-grid">
        ${otherCards
          .map((c) => {
            const isSel = picked.includes(c.id);
            return `
              <button
                type="button"
                class="pickable-card btn-toggle-qb ${isSel ? 'selected' : ''}"
                data-cid="${esc(c.id)}"
              >
                <div style="font-weight:700; color:${ASSET_COLORS[c.sector]}">
                  ${esc(ASSET_NAMES[c.sector])}
                </div>
                <div style="font-size:0.78rem; color:var(--ink-secondary);">
                  ${esc(actionsMeta[c.action]?.title ?? c.action)}
                  ${c.action === 'trading_fee' ? ' · Bebas fee via Quickbuy' : ''}
                </div>
              </button>
            `;
          })
          .join('')}
      </div>
    `;
  } else if (card.action === 'trading_fee') {
    const ownedAssets = SECTOR_IDS.filter((s) => (myPlayer.shares[s] ?? 0) > 0);
    if (ownedAssets.length === 0) {
      canExecuteAction = false;
      actionDisabledReason =
        (myPlayer.shares.reksadana ?? 0) > 0
          ? 'Reksadana tidak dapat dijual sebelum akhir permainan. Kamu belum memiliki saham 4 sektor.'
          : 'Kamu belum memiliki saham 4 sektor untuk dijual.';
      actionControlHtml = `<p class="muted-text">${esc(actionDisabledReason)}</p>`;
    } else {
      const selAsset = ownedAssets.includes(modalState.sellAsset)
        ? modalState.sellAsset
        : ownedAssets[0];
      const maxQty = myPlayer.shares[selAsset];
      const qty = Math.max(1, Math.min(maxQty, modalState.sellQuantity ?? maxQty));
      const unitPrice = getAssetPrice(state, selAsset);

      actionControlHtml = `
        <div class="form-group" style="margin-bottom:10px;">
          <label for="tf-asset-select">Pilih 1 Sektor Saham untuk Dijual Sebelum Fase Jual (Kecuali Reksadana)</label>
          <select id="tf-asset-select">
            ${ownedAssets
              .map(
                (a) => `
                <option value="${a}" ${selAsset === a ? 'selected' : ''}>
                  ${esc(ASSET_NAMES[a])} — Punya ${myPlayer.shares[a]} lbr (Harga ${getAssetPrice(state, a)})
                </option>
              `
              )
              .join('')}
          </select>
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px;">
          <div class="stepper">
            <button id="btn-tf-minus" type="button" ${qty <= 1 ? 'disabled' : ''}>−</button>
            <input id="input-tf-qty" type="number" min="1" max="${maxQty}" value="${qty}" readonly />
            <button id="btn-tf-plus" type="button" ${qty >= maxQty ? 'disabled' : ''}>+</button>
          </div>
          <div style="font-family:var(--font-mono); font-weight:700; color:var(--emerald-dark);">
            Hasil: +${qty * unitPrice} Koin
          </div>
        </div>
      `;
    }
  } else if (card.action === 'akuisisi') {
    const validTargets = [];
    for (const p of state.players) {
      if (p.id === me.id) continue;
      for (const s of SECTOR_IDS) {
        if (p.shares[s] >= 1 && myPlayer.shares[s] >= p.shares[s]) {
          validTargets.push({
            key: `${p.id}::${s}`,
            targetPlayerId: p.id,
            targetName: p.name,
            sector: s,
            targetCount: p.shares[s],
            myCount: myPlayer.shares[s],
            comp: Math.floor(state.sectors[s].price / 2),
          });
        }
      }
    }

    if (validTargets.length === 0) {
      canExecuteAction = false;
      actionDisabledReason =
        'Belum ada target valid. Kamu harus memiliki jumlah saham ≥ milik lawan pada sektor yang sama (kecuali Reksadana).';
      actionControlHtml = `<p class="muted-text">${esc(actionDisabledReason)}</p>`;
    } else {
      const selKey =
        modalState.akuisisiKey && validTargets.some((t) => t.key === modalState.akuisisiKey)
          ? modalState.akuisisiKey
          : validTargets[0].key;
      actionControlHtml = `
        <p class="muted-text" style="font-size:0.83rem; margin-bottom:8px;">
          Pilih 1 target Akuisisi. Bank akan membayar kompensasi ⌊harga/2⌋ kepada korban:
        </p>
        <div style="display:flex; flex-direction:column; gap:6px;">
          ${validTargets
            .map(
              (t) => `
              <button
                type="button"
                class="pickable-card btn-pick-akuisisi ${selKey === t.key ? 'selected' : ''}"
                data-key="${esc(t.key)}"
              >
                <strong>${esc(t.targetName)}</strong> · 1 saham
                <strong style="color:${ASSET_COLORS[t.sector]}">${esc(ASSET_NAMES[t.sector])}</strong>
                <div style="font-size:0.78rem; color:var(--ink-secondary);">
                  Sahammu ${t.myCount} ≥ ${t.targetCount} milik lawan · Kompensasi bank ke korban: ${t.comp} koin
                </div>
              </button>
            `
            )
            .join('')}
        </div>
      `;
    }
  }

  const modalArtUrl = ACTION_CARD_ART_URLS[card.action];

  container.innerHTML = `
    <div class="modal-header">
      <div>
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:6px;">
          <span class="share-chip" style="background:${ASSET_COLORS[card.sector]}; display:inline-flex; align-items:center; gap:5px;">
            ${getSectorIconImg(card.sector, 16, 'sector-header-icon')}
            <span>${esc(ASSET_NAMES[card.sector])} · Harga ${getAssetPrice(state, card.sector)}</span>
          </span>
          ${renderModalTimerBadgeHtml()}
        </div>
        <h2>Kartu ${esc(actionInfo.title)}</h2>
      </div>
      <button id="btn-close-action-modal" class="btn btn-ghost btn-sm" type="button">Batal</button>
    </div>

    ${
      modalArtUrl
        ? `
        <div class="modal-card-art">
          <img src="${modalArtUrl}" alt="Ilustrasi ${esc(actionInfo.title)}" />
        </div>
      `
        : ''
    }

    <div class="modal-section">
      <h3 style="font-size:1rem; margin-bottom:4px;">Opsi 1 · Simpan sebagai Saham ${esc(ASSET_NAMES[card.sector])}</h3>
      <p class="muted-text" style="font-size:0.84rem; margin-bottom:10px;">
        Menambah +1 lembar saham ${esc(ASSET_NAMES[card.sector])} ke portofoliomu (saat ini: ${currentOwned} → ${currentOwned + 1} lbr).
      </p>
      ${
        isTradingFeeCard
          ? `
          <p style="font-size:0.84rem; color:var(--red); font-weight:600; margin-bottom:10px;">
            Kartu Trading Fee: bila disimpan, kamu wajib langsung membayar <strong>${keepFee} koin</strong> (1 koin × ${currentOwned + 1} saham ${esc(ASSET_NAMES[card.sector])}).
          </p>
        `
          : ''
      }
      <button
        id="btn-confirm-keep"
        class="btn btn-secondary btn-full"
        type="button"
        ${canAffordKeep ? '' : 'disabled'}
      >
        Simpan 1 Saham ${esc(ASSET_NAMES[card.sector])}${keepFee > 0 ? ` (Bayar ${keepFee} Koin)` : ''}
      </button>
      ${
        !canAffordKeep
          ? `<p style="font-size:0.78rem; color:var(--red); margin-top:6px;">Koin tidak cukup. Ambil Utang di bar atas atau pakai sebagai kartu aksi.</p>`
          : ''
      }
    </div>

    <div class="modal-section">
      <h3 style="font-size:1rem; margin-bottom:4px;">Opsi 2 · Gunakan Aksi "${esc(actionInfo.title)}"</h3>
      <p class="muted-text" style="font-size:0.82rem; margin-bottom:12px;">${esc(actionInfo.fullDesc)}</p>
      ${actionControlHtml}
      ${
        actionDisabledReason
          ? `<p style="font-size:0.8rem; color:var(--red); margin-top:8px;">${esc(actionDisabledReason)}</p>`
          : ''
      }
      <button
        id="btn-confirm-action"
        class="btn btn-primary btn-full"
        style="margin-top:12px;"
        type="button"
        ${canExecuteAction ? '' : 'disabled'}
      >
        Jalankan Aksi ${esc(actionInfo.title)}
      </button>
    </div>
  `;

  container.querySelector('#btn-close-action-modal')?.addEventListener('click', handlers.onClose);

  container.querySelector('#btn-confirm-keep')?.addEventListener('click', () => {
    handlers.onSubmit({ cardId: card.id, mode: 'keep' });
  });

  // Bind card-specific controls — Info Bursa (pilih 2 sektor)
  container.querySelectorAll('.btn-toggle-ib').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sec = btn.getAttribute('data-sector');
      const cur = [...(modalState.infoBursaSectors ?? [])];
      const idx = cur.indexOf(sec);
      if (idx >= 0) {
        cur.splice(idx, 1);
      } else if (cur.length < 2) {
        cur.push(sec);
      } else {
        cur.shift();
        cur.push(sec);
      }
      modalState.infoBursaSectors = cur;
      handlers.onUpdateModal();
    });
  });

  // Bind card-specific controls — Rumor (mode 1 sektor ±2/±1 atau 2 sektor ±1)
  container.querySelectorAll('.btn-rumor-mode').forEach((btn) => {
    btn.addEventListener('click', () => {
      modalState.rumorMode = btn.getAttribute('data-mode');
      handlers.onUpdateModal();
    });
  });

  container.querySelector('#rumor-sector-select')?.addEventListener('change', (e) => {
    modalState.targetSector = e.target.value;
    modalState.singleDelta = undefined;
    handlers.onUpdateModal();
  });

  container.querySelectorAll('.btn-rumor-single-delta').forEach((btn) => {
    btn.addEventListener('click', () => {
      modalState.singleDelta = Number(btn.getAttribute('data-delta'));
      handlers.onUpdateModal();
    });
  });

  container.querySelector('#rumor-split-sec-a')?.addEventListener('change', (e) => {
    modalState.splitSectorA = e.target.value;
    if (modalState.splitSectorB === modalState.splitSectorA) {
      modalState.splitSectorB = state.sectorOrder.find((s) => s !== modalState.splitSectorA);
    }
    modalState.splitDirA = undefined;
    handlers.onUpdateModal();
  });

  container.querySelector('#rumor-split-sec-b')?.addEventListener('change', (e) => {
    modalState.splitSectorB = e.target.value;
    modalState.splitDirB = undefined;
    handlers.onUpdateModal();
  });

  container.querySelectorAll('.btn-rumor-split-dir').forEach((btn) => {
    btn.addEventListener('click', () => {
      const slot = btn.getAttribute('data-slot');
      const dir = Number(btn.getAttribute('data-dir'));
      if (slot === 'A') modalState.splitDirA = dir;
      if (slot === 'B') modalState.splitDirB = dir;
      handlers.onUpdateModal();
    });
  });

  container.querySelectorAll('.btn-toggle-qb').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cid = btn.getAttribute('data-cid');
      const cur = [...(modalState.quickbuyCardIds ?? [])];
      const idx = cur.indexOf(cid);
      if (idx >= 0) {
        cur.splice(idx, 1);
      } else if (cur.length < 2) {
        cur.push(cid);
      } else {
        cur.shift();
        cur.push(cid);
      }
      modalState.quickbuyCardIds = cur;
      handlers.onUpdateModal();
    });
  });

  container.querySelector('#tf-asset-select')?.addEventListener('change', (e) => {
    modalState.sellAsset = e.target.value;
    modalState.sellQuantity = myPlayer.shares[e.target.value];
    handlers.onUpdateModal();
  });

  container.querySelector('#btn-tf-minus')?.addEventListener('click', () => {
    const asset = modalState.sellAsset ?? ASSET_IDS.find((a) => myPlayer.shares[a] > 0);
    const cur = modalState.sellQuantity ?? myPlayer.shares[asset];
    modalState.sellAsset = asset;
    modalState.sellQuantity = Math.max(1, cur - 1);
    handlers.onUpdateModal();
  });

  container.querySelector('#btn-tf-plus')?.addEventListener('click', () => {
    const asset = modalState.sellAsset ?? ASSET_IDS.find((a) => myPlayer.shares[a] > 0);
    const cur = modalState.sellQuantity ?? myPlayer.shares[asset];
    modalState.sellAsset = asset;
    modalState.sellQuantity = Math.min(myPlayer.shares[asset], cur + 1);
    handlers.onUpdateModal();
  });

  container.querySelectorAll('.btn-pick-akuisisi').forEach((btn) => {
    btn.addEventListener('click', () => {
      modalState.akuisisiKey = btn.getAttribute('data-key');
      handlers.onUpdateModal();
    });
  });

  container.querySelector('#btn-confirm-action')?.addEventListener('click', () => {
    const payload = { cardId: card.id, mode: 'use_action' };
    if (card.action === 'info_bursa') {
      payload.infoBursaSectors = modalState.infoBursaSectors;
    } else if (card.action === 'rumor') {
      const mode = modalState.rumorMode ?? 'single';
      if (mode === 'single') {
        const sector = modalState.targetSector ?? state.sectorOrder[0];
        payload.rumorMoves = [
          { sector, delta: modalState.singleDelta ?? 1 },
        ];
      } else {
        const secA = modalState.splitSectorA ?? state.sectorOrder[0];
        const secB =
          modalState.splitSectorB ?? state.sectorOrder.find((s) => s !== secA);
        payload.rumorMoves = [
          { sector: secA, delta: modalState.splitDirA ?? 1 },
          { sector: secB, delta: modalState.splitDirB ?? 1 },
        ];
      }
    } else if (card.action === 'quickbuy') {
      payload.quickbuyCardIds = modalState.quickbuyCardIds;
    } else if (card.action === 'trading_fee') {
      const ownedAssets = ASSET_IDS.filter((a) => (myPlayer.shares[a] ?? 0) > 0);
      const asset = ownedAssets.includes(modalState.sellAsset)
        ? modalState.sellAsset
        : ownedAssets[0];
      payload.sellAsset = asset;
      payload.sellQuantity = modalState.sellQuantity ?? myPlayer.shares[asset];
    } else if (card.action === 'akuisisi') {
      let chosenKey = modalState.akuisisiKey;
      if (!chosenKey) {
        const firstBtn = container.querySelector('.btn-pick-akuisisi');
        chosenKey = firstBtn?.getAttribute('data-key');
      }
      if (chosenKey) {
        const [targetPlayerId, targetSector] = chosenKey.split('::');
        payload.targetPlayerId = targetPlayerId;
        payload.targetSector = targetSector;
      }
    }
    handlers.onSubmit(payload);
  });
}

/* ==================== FASE 3: FASE JUAL ==================== */
function renderSellStageHtml(state, uiDraft) {
  const me = state.me;
  const myPlayer = state.players.find((p) => p.id === me.id);
  const sellableSectors = SECTOR_IDS.filter((s) => (myPlayer.shares[s] ?? 0) > 0);
  const reksadanaOwned = myPlayer.shares.reksadana ?? 0;
  const reksadanaPrice = getAssetPrice(state, 'reksadana');

  let totalRevenue = 0;
  for (const s of sellableSectors) {
    const q = Math.min(myPlayer.shares[s], uiDraft.sellOrders[s] ?? 0);
    totalRevenue += q * getAssetPrice(state, s);
  }

  const reksadanaLockedRow =
    reksadanaOwned > 0
      ? `
        <div class="sell-row" style="background:var(--surface-muted); opacity:0.92;">
          <div>
            <span class="share-chip" style="background:${ASSET_COLORS.reksadana}">
              ${esc(ASSET_NAMES.reksadana)}
            </span>
            <span style="margin-left:8px; font-weight:600;">
              Punya ${reksadanaOwned} lbr · Harga saat ini ${reksadanaPrice} koin/lbr
            </span>
          </div>
          <span class="tag tag-gold" title="Reksadana otomatis dicairkan pada harga penutupan akhir permainan">
            Tidak dapat dijual · Cair otomatis di akhir game
          </span>
        </div>
      `
      : '';

  return `
    <div class="surface-card stage-card">
      <div class="stage-header">
        <div>
          <h2>Fase Jual · Minggu ${state.week} (Sebelum Kartu Ekonomi)</h2>
          <p class="muted-text">
            Jual saham sektor yang ingin kamu cairkan pada harga saat ini sebelum 4 kartu Ekonomi dibuka. Reksadana tidak dapat dijual di Fase Jual dan cair otomatis di akhir permainan.
          </p>
        </div>
        <span class="tag tag-gold">Simultan</span>
      </div>

      ${
        me.hasConfirmedSell
          ? `
          <div class="turn-banner is-my-turn">
            <strong>Keputusan Fase Jualmu sudah dikonfirmasi!</strong>
            <span>Menunggu pemain lain selesai...</span>
          </div>
        `
          : sellableSectors.length === 0
          ? `
          ${reksadanaLockedRow ? `<div class="sell-list" style="margin-bottom:12px;">${reksadanaLockedRow}</div>` : ''}
          <div class="modal-section">
            <p class="muted-text" style="margin-bottom:12px;">
              ${
                reksadanaOwned > 0
                  ? 'Kamu hanya memiliki Reksadana (tidak dapat dijual di Fase Jual; cair otomatis di akhir permainan).'
                  : 'Kamu belum memiliki saham sektor untuk dijual minggu ini.'
              }
            </p>
            <button id="btn-confirm-sell" class="btn btn-primary" type="button">
              Lanjut ke Fase Ekonomi
            </button>
          </div>
        `
          : `
          <div class="sell-list">
            ${sellableSectors
              .map((asset) => {
                const maxQty = myPlayer.shares[asset];
                const qty = Math.min(maxQty, uiDraft.sellOrders[asset] ?? 0);
                const price = getAssetPrice(state, asset);
                return `
                  <div class="sell-row">
                    <div>
                      <span class="share-chip" style="background:${ASSET_COLORS[asset]}">
                        ${esc(ASSET_NAMES[asset])}
                      </span>
                      <span style="margin-left:8px; font-weight:600;">
                        Punya ${maxQty} lbr · Harga ${price} koin/lbr
                      </span>
                    </div>
                    <div style="display:flex; align-items:center; gap:8px;">
                      <div class="stepper">
                        <button type="button" class="btn-sell-step" data-asset="${asset}" data-delta="-1" ${qty <= 0 ? 'disabled' : ''}>−</button>
                        <input type="number" value="${qty}" readonly />
                        <button type="button" class="btn-sell-step" data-asset="${asset}" data-delta="1" ${qty >= maxQty ? 'disabled' : ''}>+</button>
                      </div>
                      <button type="button" class="btn btn-ghost btn-sm btn-sell-all" data-asset="${asset}" data-max="${maxQty}">
                        Semua
                      </button>
                    </div>
                  </div>
                `;
              })
              .join('')}
            ${reksadanaLockedRow}
          </div>

          <div class="sell-summary-bar">
            <div>
              <div style="font-size:0.82rem; color:var(--ink-secondary);">Estimasi Hasil Jual</div>
              <div style="font-family:var(--font-mono); font-size:1.2rem; font-weight:700; color:#6b4508;">
                +${totalRevenue} Koin
              </div>
            </div>
            <button id="btn-confirm-sell" class="btn btn-primary" type="button">
              ${totalRevenue > 0 ? `Konfirmasi Jual (+${totalRevenue} Koin)` : 'Tahan Semua Saham (Tidak Jual)'}
            </button>
          </div>
        `
      }
    </div>
  `;
}

function bindSellStageEvents(container, state, uiDraft, handlers) {
  const myPlayer = state.players.find((p) => p.id === state.me.id);

  container.querySelectorAll('.btn-sell-step').forEach((btn) => {
    btn.addEventListener('click', () => {
      const asset = btn.getAttribute('data-asset');
      if (!SECTOR_IDS.includes(asset)) return;
      const delta = Number(btn.getAttribute('data-delta'));
      const maxQty = myPlayer.shares[asset] ?? 0;
      const next = Math.max(0, Math.min(maxQty, (uiDraft.sellOrders[asset] ?? 0) + delta));
      uiDraft.sellOrders[asset] = next;
      handlers.onRerender();
    });
  });

  container.querySelectorAll('.btn-sell-all').forEach((btn) => {
    btn.addEventListener('click', () => {
      const asset = btn.getAttribute('data-asset');
      if (!SECTOR_IDS.includes(asset)) return;
      const maxQty = Number(btn.getAttribute('data-max'));
      uiDraft.sellOrders[asset] = (uiDraft.sellOrders[asset] ?? 0) === maxQty ? 0 : maxQty;
      handlers.onRerender();
    });
  });

  container.querySelector('#btn-confirm-sell')?.addEventListener('click', () => {
    const cleanOrders = {};
    for (const s of SECTOR_IDS) {
      if ((uiDraft.sellOrders[s] ?? 0) > 0) {
        cleanOrders[s] = uiDraft.sellOrders[s];
      }
    }
    handlers.onSubmitSell(cleanOrders);
  });
}

/* ==================== FASE 4: EKONOMI (BERURUTAN SATU PER SATU) ==================== */
export function renderEconomySequentialBodyHtml(state, options = {}) {
  const { viewerPlayerId = null } = options;
  const summary = state.lastEconomySummary;
  if (!summary) return '';

  const playback = getEconomyPlaybackSnapshot(state);
  const steps = summary.steps ?? [];
  const activeStep = playback.currentStep;
  const activeSlotIdx = activeStep?.slotIndex ?? null;

  // Bangun banner Spotlight langkah aktif
  let spotlightHtml = '';
  if (activeStep) {
    const myStepImpacts = viewerPlayerId
      ? (activeStep.playerImpacts ?? []).filter((imp) => imp.playerId === viewerPlayerId)
      : [];
    const allStepImpacts = activeStep.playerImpacts ?? [];

    let impactCalloutHtml = '';
    if (viewerPlayerId) {
      const myPlayer = state.players.find((p) => p.id === viewerPlayerId);
      const getMySharesAtStepEnd = (asset) => {
        let count = myPlayer?.shares?.[asset] ?? 0;
        for (let i = playback.stepIndex + 1; i < steps.length; i++) {
          for (const imp of steps[i].playerImpacts ?? []) {
            if (imp.playerId === viewerPlayerId && imp.asset === asset) {
              count -= imp.shareDelta || 0;
            }
          }
        }
        return Math.max(0, count);
      };

      const allMyBadges = [];
      const directlyImpactedAssets = new Set();

      for (const imp of myStepImpacts) {
        if (imp.asset) directlyImpactedAssets.add(imp.asset);
        const badges = [];
        if (imp.coinDelta !== 0) {
          badges.push(
            `<span class="eco-impact-pill is-${imp.coinDelta > 0 ? 'good' : 'bad'}">
              <img src="${COIN_ICON_URL}" alt="" width="14" height="14" />
              Koin ${imp.coinDelta > 0 ? `+${imp.coinDelta}` : imp.coinDelta}
            </span>`
          );
        }
        if (imp.shareDelta !== 0 && imp.asset) {
          badges.push(
            `<span class="eco-impact-pill is-${imp.shareDelta > 0 ? 'good' : 'bad'}">
              Saham ${esc(ASSET_NAMES[imp.asset])}: ${imp.sharesBefore ?? ''} → ${imp.sharesAfter ?? ''} lbr (${imp.shareDelta > 0 ? `+${imp.shareDelta}` : imp.shareDelta})
            </span>`
          );
        }
        if (imp.debtDelta > 0) {
          badges.push(
            `<span class="eco-impact-pill is-warn">+${imp.debtDelta} Utang Otomatis</span>`
          );
        }
        if (badges.length > 0) {
          allMyBadges.push(...badges);
        } else {
          allMyBadges.push(
            `<span class="eco-impact-pill is-${esc(imp.tone)}">${esc(imp.summaryText)}</span>`
          );
        }
      }

      // Indikasi nilai saham milik pemain saat harga sektor/reksadana bergerak
      for (const a of activeStep.affectedSectors ?? []) {
        if (a.triggeredCrash || a.triggeredSplit || directlyImpactedAssets.has(a.sector)) continue;
        if (a.priceAfter === a.priceBefore) continue;
        const qty = getMySharesAtStepEnd(a.sector);
        if (qty > 0) {
          const valDelta = qty * (a.priceAfter - a.priceBefore);
          allMyBadges.push(
            `<span class="eco-impact-pill is-${valDelta > 0 ? 'good' : 'bad'}">
              Nilai ${qty} lbr ${esc(ASSET_NAMES[a.sector])} milikmu ${valDelta > 0 ? 'naik' : 'turun'} (${valDelta > 0 ? `+${valDelta}` : valDelta} · jadi ${qty * a.priceAfter} koin)
            </span>`
          );
        }
      }

      const prevRks =
        typeof activeStep.reksadanaBefore === 'number'
          ? activeStep.reksadanaBefore
          : playback.stepIndex > 0
          ? steps[playback.stepIndex - 1]?.reksadanaAfter
          : summary.reksadanaBefore;

      if (
        typeof prevRks === 'number' &&
        typeof activeStep.reksadanaAfter === 'number' &&
        activeStep.reksadanaAfter !== prevRks
      ) {
        const rksQty = getMySharesAtStepEnd('reksadana');
        if (rksQty > 0) {
          const rksDelta = rksQty * (activeStep.reksadanaAfter - prevRks);
          if (Number.isFinite(rksDelta) && rksDelta !== 0) {
            allMyBadges.push(
              `<span class="eco-impact-pill is-${rksDelta > 0 ? 'good' : 'bad'}">
                Nilai ${rksQty} lbr Reksadana milikmu ${rksDelta > 0 ? 'naik' : 'turun'} (${rksDelta > 0 ? `+${rksDelta}` : rksDelta} · jadi ${rksQty * activeStep.reksadanaAfter} koin)
              </span>`
            );
          }
        }
      }

      if (allMyBadges.length > 0) {
        impactCalloutHtml = `
          <div class="eco-step-impact-strip">
            <span class="eco-step-impact-label">Dampak ke kamu:</span>
            ${allMyBadges.join('')}
          </div>
        `;
      } else {
        impactCalloutHtml = `
          <div class="eco-step-impact-strip is-neutral">
            <span class="eco-step-impact-label">Dampak ke kamu:</span>
            <span class="eco-impact-pill is-info">Saham &amp; koinmu tidak terdampak pada langkah ini</span>
          </div>
        `;
      }
    } else if (allStepImpacts.length > 0) {
      // Mode Penonton / Juri: tampilkan ringkasan dampak ke pemain terdampak
      impactCalloutHtml = `
        <div class="eco-step-impact-strip">
          <span class="eco-step-impact-label">Terdampak:</span>
          ${allStepImpacts
            .map(
              (imp) => `
              <span class="eco-impact-pill is-${esc(imp.tone)}">
                <strong>${esc(imp.playerName)}:</strong> ${esc(imp.summaryText)}
              </span>
            `
            )
            .join('')}
        </div>
      `;
    }

    const sectorBadgesHtml = (activeStep.affectedSectors ?? [])
      .map((a) => {
        const up = a.priceAfter > a.priceBefore;
        const down = a.priceAfter < a.priceBefore;
        const cls = a.triggeredCrash
          ? 'is-bad'
          : a.triggeredSplit
          ? 'is-good'
          : up
          ? 'is-good'
          : down
          ? 'is-bad'
          : 'is-info';
        const suffix = a.triggeredCrash
          ? ' · CRASH!'
          : a.triggeredSplit
          ? ' · SPLIT ×2!'
          : '';
        return `
          <span class="eco-impact-pill ${cls}">
            ${getSectorIconImg(a.sector, 14)}
            <span>${esc(ASSET_SHORT[a.sector])} ${a.priceBefore} → ${a.priceAfter}${suffix}</span>
          </span>
        `;
      })
      .join('');

    const stepToneCls = activeStep.triggeredCrash
      ? 'is-crash'
      : activeStep.triggeredSplit
      ? 'is-split'
      : `is-color-${activeStep.cardColor}`;

    spotlightHtml = `
      <div class="eco-spotlight-banner ${stepToneCls}" data-active-step="${activeStep.stepNumber}">
        <div class="eco-spotlight-top">
          <div class="eco-spotlight-meta">
            <span class="eco-step-counter">Langkah ${activeStep.stepNumber}/${playback.totalSteps}</span>
            <span class="tag ${activeStep.cardColor === 'ungu' ? 'tag-purple' : activeStep.cardColor === 'merah' ? 'tag-red' : activeStep.cardColor === 'hijau' ? 'tag-emerald' : 'tag-blue'}">
              ${esc(activeStep.phaseTag)}
            </span>
            <div class="eco-step-dots" role="tablist" aria-label="Langkah kartu ekonomi">
              ${steps
                .map(
                  (s, idx) => `
                  <button
                    type="button"
                    class="eco-step-dot ${idx === playback.stepIndex ? 'is-current' : idx < playback.stepIndex ? 'is-done' : ''}"
                    data-jump-step="${idx}"
                    title="Langkah ${s.stepNumber}: ${esc(s.cardTitle)}"
                  ></button>
                `
                )
                .join('')}
            </div>
          </div>

          <div class="eco-playback-controls">
            <button type="button" id="btn-eco-prev" class="btn btn-ghost btn-sm eco-ctrl-btn" ${playback.stepIndex <= 0 ? 'disabled' : ''} title="Langkah sebelumnya">⏮</button>
            <button type="button" id="btn-eco-toggle-play" class="btn btn-ghost btn-sm eco-ctrl-btn" title="${playback.isPlaying ? 'Jeda urutan otomatis' : 'Lanjutkan urutan otomatis'}">
              ${playback.isPlaying ? '⏸ Jeda' : playback.isComplete ? '↻ Ulangi' : '▶ Lanjut'}
            </button>
            <button type="button" id="btn-eco-next" class="btn btn-ghost btn-sm eco-ctrl-btn" ${playback.stepIndex >= playback.totalSteps - 1 ? 'disabled' : ''} title="Langkah berikutnya">⏭</button>
            ${
              !playback.isComplete
                ? `<button type="button" id="btn-eco-skip" class="btn btn-secondary btn-sm eco-ctrl-btn">Lihat Semua ⏩</button>`
                : ''
            }
          </div>
        </div>

        <div class="eco-spotlight-main">
          <div class="eco-spotlight-headline">${esc(activeStep.headline)}</div>
          <div class="eco-spotlight-detail">${esc(activeStep.detail)}</div>
          ${sectorBadgesHtml ? `<div class="eco-spotlight-sectors">${sectorBadgesHtml}</div>` : ''}
        </div>

        ${impactCalloutHtml}
      </div>
    `;
  }

  // 4 Kartu Ekonomi yang terbuka satu per satu sesuai giliran eksekusi
  const isSwapped = playback.isSwapped !== false;
  const activeSwap = activeStep?.swapInfo ?? null;
  const cardsGridHtml = `
    <div class="economy-cards-grid">
      ${summary.slots
        .map((slot) => {
          const card = isSwapped ? slot.finalCard : slot.originalCard;
          const artUrl = ECONOMY_CARD_ART_URLS[card.color];
          const isRevealed = playback.revealedSlots.has(slot.slotIndex);
          const isSwapParticipant =
            Boolean(activeSwap) &&
            (activeSwap.fromSlotIndex === slot.slotIndex ||
              activeSwap.toSlotIndex === slot.slotIndex);
          const isSwapLanded = Boolean(playback.swapLandedSlots?.has(slot.slotIndex));
          const isActiveCard =
            (activeSlotIdx === slot.slotIndex || isSwapParticipant) && !playback.isComplete;
          const isSelectedCard = activeSlotIdx === slot.slotIndex || isSwapParticipant;
          const isExecuted = playback.executedSlots.has(slot.slotIndex);
          const slotFirstStepIdx = steps.findIndex(
            (s) => s.slotIndex === slot.slotIndex && !s.swapInfo
          );
          const fallbackStepIdx =
            slotFirstStepIdx >= 0
              ? slotFirstStepIdx
              : steps.findIndex((s) => s.slotIndex === slot.slotIndex);
          const showCrash = isExecuted && slot.triggeredCrash;
          const showSplit = isExecuted && slot.triggeredSplit;

          const eventCardCls = showCrash
            ? 'fx-crash-card'
            : showSplit
            ? 'fx-split-card'
            : '';
          const isJustFlipped = isRevealed && playback.newlyFlippedSlot === slot.slotIndex;
          const stateCardCls = [
            isSelectedCard ? 'is-spotlight-card' : '',
            isActiveCard ? 'is-running-now' : '',
            isSwapParticipant ? 'is-swap-active' : '',
            isSwapLanded ? 'is-swap-landed' : '',
            isJustFlipped ? 'is-just-flipped' : '',
            !isRevealed ? 'is-waiting-reveal' : '',
            isRevealed && !isSelectedCard && !playback.isComplete ? 'is-dimmed-card' : '',
          ]
            .filter(Boolean)
            .join(' ');

          const orderPill = isSwapParticipant && !isSwapped
            ? `<span class="eco-order-badge is-live">⇄ TUKAR</span>`
            : isActiveCard
            ? `<span class="eco-order-badge is-live">▶ #${slot.executionOrder ?? activeStep?.stepNumber ?? ''}</span>`
            : slot.executionOrder && isSwapped
            ? `<span class="eco-order-badge">#${slot.executionOrder}</span>`
            : '';

          return `
            <div
              class="eco-flip-card ${isRevealed ? 'is-flipped' : 'is-unflipped'} ${stateCardCls}"
              data-slot-index="${slot.slotIndex}"
              ${fallbackStepIdx >= 0 ? `data-jump-step="${fallbackStepIdx}"` : ''}
              title="${isRevealed ? 'Klik untuk melihat efek kartu ini di papan harga' : 'Menunggu giliran dibuka...'}"
            >
              <div class="eco-flip-inner">
                <div class="eco-flip-back is-gray-economy-back" style="background-image:url('${ECONOMY_CARD_BACK_URL}');">
                  <div class="eco-flip-back-stack">
                    <span class="eco-flip-back-label">${esc(ASSET_NAMES[slot.sector])}</span>
                    <span class="eco-flip-back-sub">Menunggu giliran...</span>
                  </div>
                </div>
                <div class="eco-flip-front eco-card eco-${esc(card.color)} ${eventCardCls}">
                  <div class="eco-card-head">
                    <span style="display:inline-flex; align-items:center; gap:4px; min-width:0;">
                      ${getSectorIconImg(slot.sector, 14, 'sector-header-icon')}
                      <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(ASSET_NAMES[slot.sector])}</span>
                    </span>
                    <span style="display:inline-flex; align-items:center; gap:3px; flex-shrink:0;">
                      ${orderPill}
                      <span>${esc(ECO_COLOR_LABELS[card.color])}</span>
                    </span>
                  </div>
                  ${
                    artUrl
                      ? `
                      <div class="eco-card-art">
                        <img src="${artUrl}" alt="${esc(card.title)}" loading="eager" />
                      </div>
                    `
                      : ''
                  }
                  <div class="eco-card-body">
                    <div class="eco-card-title">${esc(card.title)}</div>
                    <div class="eco-card-effect">${esc(card.shortEffect)}</div>
                    ${
                      !isSwapped &&
                      card.type === 'world_oil_regulation' &&
                      slot.sector !== 'tambang'
                        ? `<span class="tag tag-purple tt-swap-banner-pill">⚡ Kejutan! Pindah ke Tambang ⇄</span>`
                        : isSwapped && slot.swappedFromSector
                        ? `<span class="tag tag-purple">Tukar dari ${esc(ASSET_NAMES[slot.swappedFromSector])}</span>`
                        : ''
                    }
                    ${
                      isSwapped && slot.copiedFromSector
                        ? `<span class="tag tag-purple">Salin ${esc(ASSET_NAMES[slot.copiedFromSector])}</span>`
                        : ''
                    }
                    <div class="eco-card-desc">${esc(card.description)}</div>
                    <div class="eco-price-delta">
                      ${
                        !isSwapped && isSwapParticipant
                          ? `Menukar posisi dengan ${esc(ASSET_NAMES[slot.sector === 'tambang' ? activeSwap.fromSector : 'tambang'])}...`
                          : `Harga: ${slot.priceBefore} → ${slot.priceAfter}`
                      }
                      ${
                        showCrash
                          ? `<span class="tag tag-red" style="gap:4px;"><img src="${CRASH_ICON_URL}" alt="" width="13" height="13" /> CRASH!</span>`
                          : ''
                      }
                      ${
                        showSplit
                          ? `<span class="tag tag-emerald" style="gap:4px;"><img src="${SPLIT_ICON_URL}" alt="" width="13" height="13" /> SPLIT ×2!</span>`
                          : ''
                      }
                    </div>
                  </div>
                </div>
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;

  // Panel Ringkasan Dampak Personal ("Dampak ke Saham & Koinmu") khusus pemain (terakumulasi sesuai langkah berjalan agar bebas spoiler)
  let personalSummaryHtml = '';
  const myPersonal = viewerPlayerId ? summary.personalImpacts?.[viewerPlayerId] : null;
  if (myPersonal) {
    let coinDiff = myPersonal.totalCoinDelta ?? 0;
    let debtDiff = myPersonal.totalDebtDelta ?? 0;
    let coinItems = (myPersonal.items ?? []).filter((i) => i.coinDelta !== 0 || i.debtDelta !== 0);
    let shareChanges = myPersonal.shareChanges ?? [];

    if (!playback.isComplete && steps.length > 0) {
      const stepsSoFar = steps.slice(0, playback.stepIndex + 1);
      coinDiff = 0;
      debtDiff = 0;
      coinItems = [];
      const shareMap = new Map();
      for (const s of stepsSoFar) {
        for (const imp of s.playerImpacts ?? []) {
          if (imp.playerId !== viewerPlayerId) continue;
          coinDiff += imp.coinDelta || 0;
          debtDiff += imp.debtDelta || 0;
          if ((imp.coinDelta || 0) !== 0 || (imp.debtDelta || 0) !== 0) {
            coinItems.push({
              tone: imp.tone,
              summaryText: imp.summaryText,
            });
          }
          if (imp.asset && (imp.shareDelta || 0) !== 0) {
            const existing = shareMap.get(imp.asset);
            if (!existing) {
              shareMap.set(imp.asset, {
                asset: imp.asset,
                before: imp.sharesBefore ?? 0,
                after: imp.sharesAfter ?? 0,
                delta: imp.shareDelta,
                reasons: [s.cardTitle],
              });
            } else {
              existing.after = imp.sharesAfter ?? existing.after + imp.shareDelta;
              existing.delta = existing.after - existing.before;
              if (!existing.reasons.includes(s.cardTitle)) existing.reasons.push(s.cardTitle);
            }
          }
        }
      }
      shareChanges = Array.from(shareMap.values()).filter((sc) => sc.delta !== 0);
    }

    const coinCls = coinDiff > 0 ? 'is-good' : coinDiff < 0 ? 'is-bad' : 'is-neutral';
    const currentStepRks = activeStep ? activeStep.reksadanaAfter : summary.reksadanaAfter;
    const rksDiff = currentStepRks - summary.reksadanaBefore;

    personalSummaryHtml = `
      <div class="eco-personal-recap ${playback.isComplete ? 'is-revealed' : 'is-preview'}">
        <div class="eco-personal-recap-head">
          <div style="display:flex; align-items:center; gap:7px;">
            <img src="${COIN_ICON_URL}" alt="" width="20" height="20" />
            <strong>Ringkasan Dampak ke Saham &amp; Koinmu · Minggu ${summary.week}</strong>
          </div>
          <span class="tag ${playback.isComplete ? 'tag-emerald' : 'tag-gold'}">
            ${playback.isComplete ? 'Semua Kartu Selesai ✓' : `Terakumulasi s/d Langkah ${playback.stepIndex + 1}/${playback.totalSteps}`}
          </span>
        </div>

        <div class="eco-personal-grid">
          <div class="eco-personal-box ${coinCls}">
            <div class="eco-personal-label">Perubahan Koinmu</div>
            <div class="eco-personal-big">
              ${coinDiff > 0 ? `+${coinDiff}` : coinDiff} Koin
            </div>
            <div class="eco-personal-sub">
              ${
                coinItems.length > 0
                  ? coinItems
                      .map((it) => `<span class="eco-mini-tag is-${esc(it.tone)}">${esc(it.summaryText)}</span>`)
                      .join('')
                  : `<span>${playback.isComplete ? 'Tidak ada pemasukan/potongan koin di minggu ini.' : 'Belum ada perubahan koin hingga langkah ini.'}</span>`
              }
              ${
                debtDiff > 0
                  ? `<span class="eco-mini-tag is-warn">+${debtDiff} Utang otomatis (tagihan akhir ${debtDiff * 13} koin)</span>`
                  : ''
              }
            </div>
          </div>

          <div class="eco-personal-box ${shareChanges.length > 0 ? 'is-highlight' : 'is-neutral'}">
            <div class="eco-personal-label">Perubahan Lembar Sahammu</div>
            <div class="eco-personal-sub" style="margin-top:4px;">
              ${
                shareChanges.length > 0
                  ? shareChanges
                      .map(
                        (sc) => `
                        <span class="eco-mini-tag is-${sc.delta > 0 ? 'good' : 'bad'}">
                          ${getSectorIconImg(sc.asset, 14)}
                          <strong>${esc(ASSET_NAMES[sc.asset])}:</strong> ${sc.before} → ${sc.after} lbr (${sc.delta > 0 ? `+${sc.delta}` : sc.delta} · ${esc(sc.reasons.join(', '))})
                        </span>
                      `
                      )
                      .join('')
                  : `<span>${playback.isComplete ? 'Semua lembar saham di portofoliomu tetap utuh.' : 'Belum ada perubahan jumlah lembar saham hingga langkah ini.'}</span>`
              }
            </div>
          </div>

          <div class="eco-personal-box is-neutral">
            <div class="eco-personal-label">Pergerakan Harga &amp; Reksadana</div>
            <div class="eco-personal-sub" style="margin-top:4px;">
              ${summary.slots
                .map((s) => {
                  const executed = playback.isComplete || playback.executedSlots.has(s.slotIndex);
                  const curPrice = activeStep?.sectorPricesAfter?.[s.sector] ?? s.priceAfter;
                  const shownAfter = playback.isComplete ? s.priceAfter : curPrice;
                  if (!executed && shownAfter === s.priceBefore) {
                    return `<span class="eco-mini-tag is-info">${esc(ASSET_SHORT[s.sector])} ${s.priceBefore} · ⏳</span>`;
                  }
                  const d = shownAfter - s.priceBefore;
                  const showCrashTag = executed && s.triggeredCrash;
                  const showSplitTag = executed && s.triggeredSplit;
                  const cls = showCrashTag
                    ? 'bad'
                    : showSplitTag
                    ? 'good'
                    : d > 0
                    ? 'good'
                    : d < 0
                    ? 'bad'
                    : 'info';
                  return `<span class="eco-mini-tag is-${cls}">${esc(ASSET_SHORT[s.sector])} ${s.priceBefore}→${shownAfter}${showCrashTag ? ' (Crash)' : showSplitTag ? ' (Split)' : ''}</span>`;
                })
                .join('')}
              <span class="eco-mini-tag is-${rksDiff > 0 ? 'good' : rksDiff < 0 ? 'bad' : 'info'}">RKS ${summary.reksadanaBefore}→${currentStepRks}</span>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // Timeline Interaktif Urutan Eksekusi Kartu
  const timelineHtml =
    steps.length > 0
      ? `
        <div class="eco-timeline-wrap">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:6px;">
            <h3 style="font-size:0.9rem;">Urutan Eksekusi Kartu (Klik langkah untuk cek ulang di papan):</h3>
            <span class="muted-text" style="font-size:0.74rem;">Kartu Ungu berjalan lebih dulu sesuai prioritas</span>
          </div>
          <div class="eco-events-list">
            ${steps
              .map((step, idx) => {
                const isCur = idx === playback.stepIndex;
                const isUpcoming = idx > playback.stepIndex;
                const myImps = viewerPlayerId
                  ? (step.playerImpacts ?? []).filter((i) => i.playerId === viewerPlayerId)
                  : [];
                return `
                  <button
                    type="button"
                    class="eco-event-item cat-${esc(step.category)} is-clickable-step ${isCur ? 'is-current-step' : ''} ${isUpcoming ? 'is-upcoming-step' : ''}"
                    data-jump-step="${idx}"
                  >
                    <div class="eco-event-row">
                      <span class="eco-step-num-pill ${isCur ? 'is-current' : ''}">#${step.stepNumber}</span>
                      <div style="flex:1; min-width:0; text-align:left;">
                        <strong>${esc(step.headline)}</strong>
                        <span class="eco-event-detail-inline"> — ${esc(step.detail)}</span>
                      </div>
                      ${
                        myImps.length > 0
                          ? myImps
                              .map(
                                (mi) =>
                                  `<span class="eco-impact-pill is-${esc(mi.tone)}">${esc(mi.summaryText)}</span>`
                              )
                              .join('')
                          : ''
                      }
                    </div>
                  </button>
                `;
              })
              .join('')}
          </div>
        </div>
      `
      : `
        <h3 style="font-size:0.96rem; margin-bottom:8px;">Urutan Efek yang Dijalankan:</h3>
        <div class="eco-events-list">
          ${summary.events
            .map(
              (ev) => `
              <div class="eco-event-item cat-${esc(ev.category)}">
                <strong>${esc(ev.title)}:</strong> ${esc(ev.detail)}
              </div>
            `
            )
            .join('')}
        </div>
      `;

  return spotlightHtml + cardsGridHtml + personalSummaryHtml + timelineHtml;
}

export function bindEconomyPlaybackControls(container, handlers) {
  container.querySelector('#btn-eco-toggle-play')?.addEventListener('click', () => {
    handlers.onEcoTogglePlay?.();
  });
  container.querySelector('#btn-eco-prev')?.addEventListener('click', () => {
    handlers.onEcoStep?.(-1);
  });
  container.querySelector('#btn-eco-next')?.addEventListener('click', () => {
    handlers.onEcoStep?.(1);
  });
  container.querySelector('#btn-eco-skip')?.addEventListener('click', () => {
    handlers.onEcoSkip?.();
  });
  container.querySelectorAll('[data-jump-step]').forEach((el) => {
    el.addEventListener('click', () => {
      const idx = Number(el.getAttribute('data-jump-step'));
      if (Number.isFinite(idx)) {
        handlers.onEcoJump?.(idx);
      }
    });
  });
}

function renderEconomyStageHtml(state) {
  const summary = state.lastEconomySummary;
  if (!summary) return '';
  const me = state.me;
  const amReady = summary.readyPlayerIds.includes(me.id);
  const humanPlayers = state.players.filter((p) => !p.isBot && p.connected);
  const readyHumans = humanPlayers.filter((p) => summary.readyPlayerIds.includes(p.id)).length;
  const isFinalWeek = state.week >= state.maxWeeks;
  const liveTimer = getLiveTimerValues();
  const econLocked = liveTimer.active && liveTimer.readLockSec > 0;
  const readyLabel = amReady
    ? 'Sudah Siap ✓ (Menunggu pemain lain)'
    : isFinalWeek
    ? 'Siap Lihat Klasemen Akhir'
    : `Siap Lanjut ke Minggu ${state.week + 1}`;
  const forceLabel = isFinalWeek
    ? 'Host: Hitung Skor Sekarang'
    : `Host: Mulai Minggu ${state.week + 1} Sekarang`;

  return `
    <div class="surface-card stage-card eco-stage-card">
      <div class="stage-header" style="margin-bottom:10px;">
        <div>
          <h2>Fase 4 · Kartu Ekonomi Minggu ${summary.week}</h2>
          <p class="muted-text" style="font-size:0.82rem;">
            Kartu dijalankan satu per satu sesuai prioritas agar setiap perubahan harga, saham, dan koinmu terlihat jelas.
          </p>
        </div>
        <span class="tag tag-purple">Siap: ${readyHumans}/${humanPlayers.length}</span>
      </div>

      <div class="econ-lock-banner ${econLocked ? '' : 'hidden'}" data-econ-read-lock-banner="1">
        ⏳ Luangkan waktu menyimak kartu ekonomi satu per satu — tombol Lanjut aktif dalam <strong><span data-econ-lock-sec="1">${liveTimer.readLockSec}</span> detik</strong>.
      </div>

      ${renderEconomySequentialBodyHtml(state, { viewerPlayerId: me.id })}

      <div style="display:flex; gap:10px; flex-wrap:wrap; margin-top:12px;">
        <button
          id="btn-economy-ready"
          class="btn btn-primary"
          type="button"
          data-econ-lock-btn="1"
          data-ready-label="${esc(readyLabel)}"
          data-force-disabled="${amReady ? 'true' : 'false'}"
          ${amReady || econLocked ? 'disabled' : ''}
        >
          ${econLocked ? `Simak Efek Kartu (${liveTimer.readLockSec} dtk)` : esc(readyLabel)}
        </button>
        ${
          me.isHost
            ? `
            <button
              id="btn-economy-force"
              class="btn btn-secondary"
              type="button"
              data-econ-lock-btn="1"
              data-ready-label="${esc(forceLabel)}"
              data-force-disabled="false"
              ${econLocked ? 'disabled' : ''}
            >
              ${econLocked ? `Simak Efek Kartu (${liveTimer.readLockSec} dtk)` : esc(forceLabel)}
            </button>
          `
            : ''
        }
      </div>
    </div>
  `;
}

function bindEconomyStageEvents(container, handlers) {
  bindEconomyPlaybackControls(container, handlers);
  container.querySelector('#btn-economy-ready')?.addEventListener('click', () => {
    handlers.onConfirmEconomy(false);
  });
  container.querySelector('#btn-economy-force')?.addEventListener('click', () => {
    handlers.onConfirmEconomy(true);
  });
}

/* ==================== GAME OVER ==================== */
function renderGameOverHtml(state) {
  const winner = state.finalStandings[0];
  const top3 = state.finalStandings.slice(0, 3);
  const isHost = Boolean(state.me?.isHost);
  const podiumMeta = {
    1: { title: 'Juara 1', metal: 'Emas' },
    2: { title: 'Juara 2', metal: 'Perak' },
    3: { title: 'Juara 3', metal: 'Perunggu' },
  };

  return `
    <div class="surface-card stage-card">
      <div class="stage-header">
        <div style="display:flex; align-items:center; gap:12px;">
          <img src="${TROPHY_ICON_URL}" alt="" width="44" height="44" style="flex-shrink:0;" />
          <div>
            <p class="eyebrow">6 Minggu Selesai · Seluruh Koin Terbuka</p>
            <h2>Pemenang: ${esc(winner?.playerName ?? '-')} (${winner?.finalScore ?? 0} Koin Bersih)</h2>
            <p class="muted-text">
              Seluruh saham tersisa (termasuk Reksadana) otomatis dicairkan pada harga penutupan Minggu 6, lalu dikurangi 13 koin per kartu Utang.
            </p>
          </div>
        </div>
      </div>

      ${
        top3.length > 0
          ? `
          <div class="podium-grid">
            ${top3
              .map((row) => {
                const meta = podiumMeta[row.rank] ?? { title: `#${row.rank}`, metal: '' };
                return `
                  <div class="podium-card podium-rank-${row.rank}">
                    <div class="podium-card-head">
                      <span class="podium-medal podium-medal-${row.rank}">#${row.rank}</span>
                      <span class="tag tag-podium-${row.rank}">${esc(meta.title)} · ${esc(meta.metal)}</span>
                    </div>
                    <div style="font-weight:700; font-size:1.02rem;">
                      ${esc(row.playerName)}
                      ${row.isBot ? '<span class="tag tag-blue">Bot</span>' : ''}
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; font-family:var(--font-mono); font-size:1.12rem; font-weight:700;">
                      <img src="${COIN_ICON_URL}" alt="" width="18" height="18" />
                      <span>${row.finalScore} Koin</span>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        `
          : ''
      }

      <div style="overflow-x:auto;">
        <table class="standings-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Pemain</th>
              <th>Koin Tunai</th>
              <th>Likuidasi Saham</th>
              <th>Tagihan Utang</th>
              <th>Total Bersih</th>
            </tr>
          </thead>
          <tbody>
            ${state.finalStandings
              .map((row) => {
                const isTop3 = row.rank >= 1 && row.rank <= 3;
                const rowClass = isTop3 ? `podium-row-${row.rank}` : '';
                const meta = podiumMeta[row.rank];
                return `
                <tr class="${rowClass}">
                  <td style="font-family:var(--font-mono); font-weight:700;">
                    ${
                      isTop3
                        ? `<span class="podium-medal podium-medal-${row.rank}">#${row.rank}</span>`
                        : `#${row.rank}`
                    }
                  </td>
                  <td>
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                      <strong>${esc(row.playerName)}</strong>
                      ${meta ? `<span class="tag tag-podium-${row.rank}">${esc(meta.title)}</span>` : ''}
                      ${row.isBot ? '<span class="tag tag-blue">Bot</span>' : ''}
                    </div>
                    <div style="font-size:0.75rem; color:var(--ink-muted); margin-top:2px;">
                      ${
                        row.sharesBreakdown.length > 0
                          ? row.sharesBreakdown
                              .map((b) => `${ASSET_NAMES[b.asset]} ${b.count}×${b.unitPrice}`)
                              .join(', ')
                          : 'Tidak ada saham tersisa'
                      }
                    </div>
                  </td>
                  <td style="font-family:var(--font-mono);">${row.cashCoins}</td>
                  <td style="font-family:var(--font-mono);">+${row.portfolioValue}</td>
                  <td style="font-family:var(--font-mono); color:var(--red);">
                    ${row.debts > 0 ? `-${row.debtPenalty} (${row.debts}×13)` : '0'}
                  </td>
                  <td style="font-family:var(--font-mono); font-size:1.05rem; font-weight:700;">
                    ${row.finalScore} Koin
                  </td>
                </tr>
              `;
              })
              .join('')}
          </tbody>
        </table>
      </div>

      <div class="gameover-actions">
        ${
          isHost
            ? `
            <button id="btn-restart-lobby" class="btn btn-primary" type="button">
              Kembali ke Lobby (Main Lagi di Room Ini)
            </button>
          `
            : ''
        }
        <button id="btn-gameover-leave" class="btn btn-secondary" type="button">
          Keluar dari Room
        </button>
        ${
          !isHost
            ? `<span class="muted-text" style="font-size:0.84rem;">Atau tunggu Host membuka sesi baru di room ini.</span>`
            : ''
        }
      </div>
    </div>
  `;
}
