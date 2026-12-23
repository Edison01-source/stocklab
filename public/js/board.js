import {
  COIN_ICON_URL,
  SOUND_OFF_URL,
  SOUND_ON_URL,
  getRecentSectorVisualState,
  getSectorIconImg,
} from './fx.js';
import { isSoundMuted } from './sfx.js';
import { renderTimerPillHtml } from './timerUi.js';
import {
  ASSET_COLORS,
  ASSET_SHORT,
  PHASE_LABELS,
  esc,
} from './utils.js';

export function renderTopBar(container, state, uiState, handlers) {
  const me = state.me;
  const canTakeDebt =
    me &&
    me.debts < me.maxDebts &&
    (state.phase === 'bidding' || state.phase === 'action' || state.phase === 'sell');

  const coinDisplay = uiState.hideCoins ? '•••' : `${me?.coins ?? 0} Koin`;
  const timerHtml = renderTimerPillHtml(state.timer, Boolean(me?.isHost));
  const muted = isSoundMuted();

  container.innerHTML = `
    <div class="topbar-left">
      <span class="week-pill">M${state.week}/${state.maxWeeks}</span>
      <div>
        <div class="phase-label">${esc(PHASE_LABELS[state.phase] ?? state.phase)}</div>
        <div style="font-size:0.78rem; color:var(--ink-muted);">
          Room <strong>${esc(state.roomCode)}</strong> · Deck Bursa: ${state.marketDeckCount} · Deck Ekonomi: ${state.economyDeckCount}${(state.spectatorCount ?? 0) > 0 ? ` · Penonton: ${state.spectatorCount}` : ''}
        </div>
      </div>
    </div>

    ${timerHtml}

    ${
      me
        ? `
        <div class="wallet-strip">
          <div class="wallet-pill" title="Hanya terlihat di perangkatmu">
            <img src="${COIN_ICON_URL}" alt="" width="20" height="20" class="coin-inline-icon" />
            <span>Koinmu: ${esc(coinDisplay)}</span>
            <button id="btn-toggle-hide-coins" class="btn btn-ghost btn-sm" style="min-height:24px; padding:2px 7px; font-size:0.72rem;" type="button">
              ${uiState.hideCoins ? 'Tampilkan' : 'Sembunyikan'}
            </button>
          </div>
          <div class="debt-pill" title="Tiap utang +10 koin, tagihan akhir 13 koin">
            Utang ${me.debts}/${me.maxDebts}
          </div>
          <button
            id="btn-take-debt"
            class="btn btn-gold btn-sm"
            type="button"
            ${canTakeDebt ? '' : 'disabled'}
            title="Ambil 1 kartu Utang (+10 koin sekarang, bayar 13 koin di akhir permainan)"
          >
            + Utang (+10)
          </button>
        </div>
      `
        : ''
    }

    <div class="topbar-actions">
      <button
        id="btn-toggle-sfx"
        class="btn btn-ghost btn-sm sfx-btn"
        type="button"
        title="${muted ? 'Aktifkan efek suara' : 'Bisukan efek suara'}"
      >
        <img src="${muted ? SOUND_OFF_URL : SOUND_ON_URL}" alt="" width="16" height="16" />
        <span>${muted ? 'Bisu' : 'Suara'}</span>
      </button>
      <button id="btn-rules-game" class="btn btn-ghost btn-sm" type="button">Panduan</button>
    </div>
  `;

  container.querySelector('#btn-toggle-hide-coins')?.addEventListener('click', handlers.onToggleHideCoins);
  container.querySelector('#btn-take-debt')?.addEventListener('click', handlers.onTakeDebt);
  container.querySelector('#btn-rules-game')?.addEventListener('click', handlers.onOpenRules);
  container.querySelector('#btn-toggle-sfx')?.addEventListener('click', handlers.onToggleSfx);
  container
    .querySelector('#btn-toggle-pause-timer')
    ?.addEventListener('click', handlers.onTogglePauseTimer);
}

export function renderPriceBoard(container, state) {
  const [s0, s1, s2, s3] = state.sectorOrder;
  const columns = [s0, s1, 'reksadana', s2, s3];

  const econSlotsBySector = {};
  if (state.phase === 'economy' && state.lastEconomySummary) {
    for (const slot of state.lastEconomySummary.slots) {
      econSlotsBySector[slot.sector] = slot;
    }
  }

  container.innerHTML = columns
    .map((item) => {
      if (item === 'reksadana') {
        const [leftSec, rightSec] = state.reksadanaLinked;
        const leftObj = state.sectors[leftSec];
        const rightObj = state.sectors[rightSec];
        return `
          <div class="sector-column reksadana-column">
            <div class="sector-header" style="background:#374151;">
              <span class="sector-header-title">
                ${getSectorIconImg('reksadana', 22, 'sector-header-icon')}
                <span>Reksadana</span>
              </span>
              <span class="sector-header-price">${state.reksadanaPrice}</span>
            </div>
            <div class="reksadana-body">
              <div style="font-size:0.74rem; font-weight:700; text-transform:uppercase; letter-spacing:0.08em; color:var(--ink-muted);">
                Posisi Tengah
              </div>
              <div class="reksadana-big-price">${state.reksadanaPrice}</div>
              <div class="reksadana-links">
                <span class="share-chip" style="background:${esc(leftObj.color)}">← ${esc(leftObj.shortName)} (${leftObj.price})</span>
                <span class="share-chip" style="background:${esc(rightObj.color)}">${esc(rightObj.shortName)} (${rightObj.price}) →</span>
              </div>
              <div class="reksadana-formula">
                ⌊(${leftObj.price} + ${rightObj.price}) / 2⌋ = <strong>${state.reksadanaPrice}</strong>
              </div>
            </div>
          </div>
        `;
      }

      const sec = state.sectors[item];
      const reversedTrack = [...sec.track]
        .map((price, idx) => ({ price, idx }))
        .reverse();
      const econSlot = econSlotsBySector[item];
      const fx = getRecentSectorVisualState(item);
      const colFxClass =
        fx.eventFx === 'crash'
          ? 'fx-crash-shake'
          : fx.eventFx === 'split'
          ? 'fx-split-glow'
          : fx.priceDelta > 0
          ? 'is-price-up'
          : fx.priceDelta < 0
          ? 'is-price-down'
          : '';

      return `
        <div class="sector-column ${colFxClass}" data-sector="${esc(item)}">
          <div class="sector-header" style="background:${esc(sec.color)};">
            <span class="sector-header-title">
              ${getSectorIconImg(item, 22, 'sector-header-icon')}
              <span>${esc(sec.name)}</span>
            </span>
            <span class="sector-header-price">
              ${sec.price}
              ${
                fx.priceDelta !== 0
                  ? `<span class="price-delta-chip ${fx.priceDelta > 0 ? 'is-up' : 'is-down'}">${fx.priceDelta > 0 ? `+${fx.priceDelta}` : fx.priceDelta}</span>`
                  : ''
              }
            </span>
          </div>
          <div class="price-ladder">
            <div class="ladder-boundary ladder-split">▲ SPLIT (×2)</div>
            ${reversedTrack
              .map(({ price, idx }) => {
                const isCurrent = idx === sec.trackIndex;
                const isStart = idx === sec.startIndex;
                return `
                  <div class="ladder-step ${isCurrent ? 'is-current' : ''} ${isStart ? 'is-start' : ''}">
                    <span>${price}</span>
                    <span class="step-marker">
                      ${isCurrent ? '● SAAT INI' : isStart ? 'AWAL' : ''}
                    </span>
                  </div>
                `;
              })
              .join('')}
            <div class="ladder-boundary ladder-crash">▼ CRASH (TARIK)</div>
          </div>
          ${
            econSlot
              ? `
              <div class="sector-econ-preview">
                <strong>${esc(econSlot.finalCard.title)}</strong>
                <span style="float:right; font-family:var(--font-mono); font-weight:700;">
                  ${econSlot.priceBefore}→${econSlot.priceAfter}
                </span>
              </div>
            `
              : ''
          }
        </div>
      `;
    })
    .join('');
}

export function renderPlayersPanel(container, state) {
  const meId = state.me?.id;
  const orderedPlayers = [...state.players].sort((a, b) => a.turnRank - b.turnRank);

  container.innerHTML = `
    <div class="panel-title-row">
      <h3>Pemain &amp; Portofolio</h3>
      <span class="tag">Urutan Giliran</span>
    </div>
    <div class="player-cards-list">
      ${orderedPlayers
        .map((p) => {
          const isMe = p.id === meId;
          const isActive = state.phase === 'action' && state.activePlayerId === p.id;

          let statusBadge = '';
          if (state.phase === 'order_draw') {
            statusBadge = p.hasPickedOrderCard
              ? '<span class="tag tag-emerald">Sudah Pilih ✓</span>'
              : '<span class="tag tag-gold">Memilih Kartu...</span>';
          } else if (state.phase === 'bidding') {
            statusBadge = p.hasSubmittedBid
              ? '<span class="tag tag-emerald">Sudah Bid</span>'
              : '<span class="tag tag-gold">Memilih Bid...</span>';
          } else if (state.phase === 'action') {
            if (p.isSkippedThisActionPhase) {
              statusBadge = '<span class="tag tag-purple">Skip (Quickbuy)</span>';
            } else if (isActive) {
              statusBadge = '<span class="tag tag-emerald">Giliran Jalan</span>';
            }
          } else if (state.phase === 'sell') {
            statusBadge = p.hasConfirmedSell
              ? '<span class="tag tag-emerald">Selesai Jual</span>'
              : '<span class="tag tag-gold">Memilih Jual...</span>';
          } else if (state.phase === 'economy') {
            const isReady = state.lastEconomySummary?.readyPlayerIds.includes(p.id);
            statusBadge = isReady
              ? '<span class="tag tag-emerald">Siap</span>'
              : '<span class="tag">Membaca...</span>';
          }

          const shareEntries = Object.entries(p.shares).filter(([, count]) => count > 0);
          const coinText =
            p.coins !== null
              ? `<span class="tag tag-gold">${p.coins} Koin</span>`
              : '<span class="tag" title="Disembunyikan oleh server">Koin Rahasia</span>';

          const avatarInitial = p.name.replace(/^Bot\s+/i, '').slice(0, 1).toUpperCase() || '?';
          const botLabel = p.isBot && !/^Bot\s+/i.test(p.name) ? '· Bot' : '';

          return `
            <div class="player-tile ${isActive ? 'is-active' : ''} ${isMe ? 'is-me' : ''}">
              <div class="player-tile-top">
                <div class="player-name-wrap">
                  <span class="rank-badge">#${p.turnRank}</span>
                  <span class="avatar-circle" style="width:26px; height:26px; font-size:0.78rem; background:${esc(p.avatarColor)}">
                    ${esc(avatarInitial)}
                  </span>
                  <div style="min-width:0;">
                    <div style="font-weight:700; font-size:0.9rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                      ${esc(p.name)} ${isMe ? '(Kamu)' : ''} ${botLabel}
                    </div>
                  </div>
                </div>
                <div style="display:flex; gap:4px; align-items:center; flex-wrap:wrap; justify-content:flex-end;">
                  ${statusBadge}
                </div>
              </div>

              <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; flex-wrap:wrap;">
                <div class="shares-chips">
                  ${
                    shareEntries.length > 0
                      ? shareEntries
                          .map(
                            ([asset, count]) => `
                            <span class="share-chip" style="background:${ASSET_COLORS[asset]}">
                              ${ASSET_SHORT[asset]} ${count}
                            </span>
                          `
                          )
                          .join('')
                      : '<span class="muted-text" style="font-size:0.78rem;">Belum ada saham</span>'
                  }
                </div>
                <div style="display:flex; gap:5px; align-items:center;">
                  ${p.debts > 0 ? `<span class="tag tag-red">Utang ${p.debts}</span>` : ''}
                  ${coinText}
                </div>
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

export function renderLogPanel(container, state) {
  container.innerHTML = `
    <div class="panel-title-row">
      <h3>Catatan Bursa</h3>
      <span class="muted-text" style="font-size:0.78rem;">Terbaru di atas</span>
    </div>
    <div class="log-list">
      ${state.logs
        .map(
          (entry) => `
          <div class="log-entry tone-${esc(entry.tone)}">
            ${entry.week > 0 ? `<span class="log-week">M${entry.week}</span>` : ''}
            ${esc(entry.text)}
          </div>
        `
        )
        .join('')}
    </div>
  `;
}
