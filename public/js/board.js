import {
  COIN_ICON_URL,
  SOUND_OFF_URL,
  SOUND_ON_URL,
  getRecentSectorVisualState,
  getSectorIconImg,
} from './fx.js';
import { downloadFullMarketLog } from './logExport.js';
import { isSoundMuted } from './sfx.js';
import { ECONOMY_CARD_BACK_URL, renderCoinStackHtml } from './tabletopFx.js';
import { renderTimerPillHtml } from './timerUi.js';
import {
  ASSET_COLORS,
  ASSET_SHORT,
  PHASE_LABELS,
  esc,
} from './utils.js';

function renderSectorEconomyStackHtml(sectorId, stackCount, compact = false) {
  const count = Math.max(0, Math.min(6, Number(stackCount) || 0));
  const layers = Math.min(count, 6);
  const cardsHtml =
    layers > 0
      ? Array.from({ length: layers }, (_, idx) => {
          const offset = idx * (compact ? 2.2 : 2.8);
          return `
            <img
              src="${ECONOMY_CARD_BACK_URL}"
              alt=""
              class="sector-eco-mini-card"
              style="transform: translate(${offset}px, ${-offset * 0.55}px); z-index:${idx + 1};"
              loading="eager"
            />
          `;
        }).join('')
      : `<div class="sector-eco-mini-empty">0</div>`;

  return `
    <div
      class="sector-eco-stack ${compact ? 'is-compact' : ''} ${count === 0 ? 'is-empty' : ''}"
      data-sector-eco-stack="${esc(sectorId)}"
      title="${count > 0 ? `${count} kartu Ekonomi (belakang abu-abu) tersisa di bawah sektor ini` : 'Kartu Ekonomi belum dibagikan / sudah habis'}"
    >
      <div class="sector-eco-stack-cards" aria-hidden="true">
        ${cardsHtml}
      </div>
      <div class="sector-eco-stack-meta">
        <span class="sector-eco-stack-title">Ekonomi</span>
        <strong class="sector-eco-stack-count">${count > 0 ? `${count}/6` : '0/6'}</strong>
      </div>
    </div>
  `;
}

export function renderTopBar(container, state, uiState, handlers) {
  const me = state.me;
  const canTakeDebt =
    me &&
    me.debts < me.maxDebts &&
    (state.phase === 'bidding' || state.phase === 'action' || state.phase === 'sell');

  const coinDisplay = uiState.hideCoins ? '•••' : `${me?.coins ?? 0} Koin`;
  const walletVisual = uiState.hideCoins
    ? `<img src="${COIN_ICON_URL}" alt="" width="20" height="20" class="coin-inline-icon" />`
    : renderCoinStackHtml(me?.coins ?? 0, { size: 22, maxIcons: 5 });
  const timerHtml = renderTimerPillHtml(state.timer, Boolean(me?.isHost));
  const muted = isSoundMuted();

  container.innerHTML = `
    <div class="topbar-left">
      <span class="week-pill">M${state.week}/${state.maxWeeks}</span>
      <div>
        <div class="phase-label">${esc(PHASE_LABELS[state.phase] ?? state.phase)}</div>
        <div class="topbar-sub">
          Room <strong>${esc(state.roomCode)}</strong> · Bursa: ${state.marketDeckCount} · Ekonomi: ${state.economyDeckCount}${(state.spectatorCount ?? 0) > 0 ? ` · Penonton: ${state.spectatorCount}` : ''}
        </div>
      </div>
    </div>

    ${timerHtml}

    ${
      me
        ? `
        <div class="wallet-strip">
          <div class="wallet-pill" title="Hanya terlihat di perangkatmu">
            ${walletVisual}
            <span>${esc(coinDisplay)}</span>
            <button id="btn-toggle-hide-coins" class="btn btn-ghost btn-sm" style="min-height:22px; padding:1px 6px; font-size:0.7rem;" type="button">
              ${uiState.hideCoins ? 'Lihat' : 'Tutup'}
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
      ${
        handlers.onToggleCompactBoard
          ? `
          <button
            id="btn-toggle-compact-board"
            class="btn btn-ghost btn-sm"
            type="button"
            title="${uiState.compactBoard ? 'Tampilkan tangga harga penuh' : 'Ringkas papan harga agar semua kartu muat 1 layar'}"
          >
            ${uiState.compactBoard ? 'Tangga Harga ▾' : 'Mode 1 Layar ▴'}
          </button>
        `
          : ''
      }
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
    .querySelector('#btn-toggle-compact-board')
    ?.addEventListener('click', handlers.onToggleCompactBoard);
  container
    .querySelector('#btn-toggle-pause-timer')
    ?.addEventListener('click', handlers.onTogglePauseTimer);
}

export function renderPriceBoard(container, state, options = {}) {
  const { compact = false, economyOverride = null } = options;
  container.classList.toggle('is-compact', Boolean(compact));

  const [s0, s1, s2, s3] = state.sectorOrder;
  const columns = [s0, s1, 'reksadana', s2, s3];
  const ecoStacks = state.economySectorStackCounts ?? {
    keuangan: 0,
    konsumer: 0,
    agrikultur: 0,
    tambang: 0,
  };

  const econSlotsBySector = {};
  if (state.phase === 'economy' && state.lastEconomySummary) {
    for (const slot of state.lastEconomySummary.slots) {
      econSlotsBySector[slot.sector] = slot;
    }
  }

  const affectedMap = new Map();
  if (economyOverride?.affectedSectors) {
    for (const a of economyOverride.affectedSectors) {
      affectedMap.set(a.sector, a);
    }
  }

  const getEffectivePrice = (secId) =>
    economyOverride?.sectorPrices?.[secId] ?? state.sectors[secId]?.price ?? 5;
  const getEffectiveTrackIdx = (secId) =>
    economyOverride?.sectorTrackIndices?.[secId] ?? state.sectors[secId]?.trackIndex ?? 0;
  const effectiveReksadana = economyOverride?.reksadanaPrice ?? state.reksadanaPrice;

  container.innerHTML = columns
    .map((item) => {
      if (item === 'reksadana') {
        const [leftSec, rightSec] = state.reksadanaLinked;
        const leftObj = state.sectors[leftSec];
        const rightObj = state.sectors[rightSec];
        const leftPrice = getEffectivePrice(leftSec);
        const rightPrice = getEffectivePrice(rightSec);
        const isRksSpotlight = economyOverride?.activeSector === 'reksadana';

        if (compact) {
          return `
            <div class="sector-column reksadana-column is-compact-card ${isRksSpotlight ? 'is-econ-spotlight' : ''}">
              <div class="sector-header" style="background:#374151;">
                <span class="sector-header-title">
                  ${getSectorIconImg('reksadana', 18, 'sector-header-icon')}
                  <span>Reksadana</span>
                </span>
                <span class="sector-header-price">
                  ${effectiveReksadana}
                  ${
                    isRksSpotlight
                      ? `<span class="price-delta-chip is-up">UPD</span>`
                      : ''
                  }
                </span>
              </div>
              <div class="compact-reksadana-strip">
                <span>← ${esc(leftObj.shortName)} ${leftPrice} · ${esc(rightObj.shortName)} ${rightPrice} →</span>
                <strong>⌊(${leftPrice}+${rightPrice})/2⌋</strong>
              </div>
              <div class="sector-eco-stack is-compact is-reksadana-link">
                <span class="sector-eco-stack-title">Terikat Kiri &amp; Kanan</span>
                <strong class="sector-eco-stack-count">Auto</strong>
              </div>
            </div>
          `;
        }

        return `
          <div class="sector-column reksadana-column ${isRksSpotlight ? 'is-econ-spotlight' : ''}">
            <div class="sector-header" style="background:#374151;">
              <span class="sector-header-title">
                ${getSectorIconImg('reksadana', 20, 'sector-header-icon')}
                <span>Reksadana</span>
              </span>
              <span class="sector-header-price">
                ${effectiveReksadana}
                ${
                  isRksSpotlight
                    ? `<span class="price-delta-chip is-up">UPD</span>`
                    : ''
                }
              </span>
            </div>
            <div class="reksadana-body">
              <div style="font-size:0.7rem; font-weight:700; text-transform:uppercase; letter-spacing:0.08em; color:var(--ink-muted);">
                Posisi Tengah
              </div>
              <div class="reksadana-big-price">${effectiveReksadana}</div>
              <div class="reksadana-links">
                <span class="share-chip" style="background:${esc(leftObj.color)}">← ${esc(leftObj.shortName)} (${leftPrice})</span>
                <span class="share-chip" style="background:${esc(rightObj.color)}">${esc(rightObj.shortName)} (${rightPrice}) →</span>
              </div>
              <div class="reksadana-formula">
                ⌊(${leftPrice} + ${rightPrice}) / 2⌋ = <strong>${effectiveReksadana}</strong>
              </div>
            </div>
            <div class="sector-eco-stack is-reksadana-link">
              <span class="sector-eco-stack-title">Cair Akhir Game</span>
              <strong class="sector-eco-stack-count">Tengah</strong>
            </div>
          </div>
        `;
      }

      const sec = state.sectors[item];
      const effPrice = getEffectivePrice(item);
      const effTrackIdx = getEffectiveTrackIdx(item);
      const econSlot = econSlotsBySector[item];
      const stepAffected = affectedMap.get(item);
      const isSwapSector =
        Boolean(economyOverride?.swapInfo) &&
        (economyOverride.swapInfo.fromSector === item ||
          economyOverride.swapInfo.toSector === item);
      const isStepSpotlight =
        economyOverride &&
        (economyOverride.activeSector === item || Boolean(stepAffected) || isSwapSector);

      const fx = getRecentSectorVisualState(item);
      const stepDelta = stepAffected ? stepAffected.priceAfter - stepAffected.priceBefore : 0;
      const shownDelta = economyOverride ? stepDelta : fx.priceDelta;

      let colFxClass = '';
      if (economyOverride) {
        if (stepAffected?.triggeredCrash) {
          colFxClass = 'fx-crash-shake is-econ-spotlight';
        } else if (stepAffected?.triggeredSplit) {
          colFxClass = 'fx-split-glow is-econ-spotlight';
        } else if (isStepSpotlight) {
          colFxClass =
            stepDelta > 0
              ? 'is-price-up is-econ-spotlight'
              : stepDelta < 0
              ? 'is-price-down is-econ-spotlight'
              : 'is-econ-spotlight';
        }
      } else {
        colFxClass =
          fx.eventFx === 'crash'
            ? 'fx-crash-shake'
            : fx.eventFx === 'split'
            ? 'fx-split-glow'
            : fx.priceDelta > 0
            ? 'is-price-up'
            : fx.priceDelta < 0
            ? 'is-price-down'
            : '';
      }

      const stepBadgeHtml = isSwapSector
        ? `<span class="price-delta-chip is-neutral">⇄ TUKAR</span>`
        : stepAffected?.triggeredCrash
        ? `<span class="price-delta-chip is-down">CRASH!</span>`
        : stepAffected?.triggeredSplit
        ? `<span class="price-delta-chip is-up">SPLIT ×2</span>`
        : shownDelta !== 0
        ? `<span class="price-delta-chip ${shownDelta > 0 ? 'is-up' : 'is-down'}">${shownDelta > 0 ? `+${shownDelta}` : shownDelta}</span>`
        : isStepSpotlight
        ? `<span class="price-delta-chip is-neutral">AKTIF</span>`
        : '';

      const stackCount = ecoStacks[item] ?? 0;

      if (compact) {
        const nearCrash = effTrackIdx === 0;
        const nearSplit = effTrackIdx === sec.track.length - 1;
        const compactEconPreview = stepAffected
          ? `
            <div class="sector-econ-preview is-compact is-active-step">
              <strong class="sector-econ-compact-title">${esc(economyOverride.cardTitle)}</strong>
              <span class="sector-econ-compact-delta">${stepAffected.priceBefore}→${stepAffected.priceAfter}</span>
            </div>
          `
          : econSlot && (!economyOverride || economyOverride.isComplete)
          ? `
            <div class="sector-econ-preview is-compact">
              <strong class="sector-econ-compact-title">${esc(econSlot.finalCard.title)}</strong>
              <span class="sector-econ-compact-delta">${econSlot.priceBefore}→${econSlot.priceAfter}</span>
            </div>
          `
          : '';
        return `
          <div class="sector-column is-compact-card ${colFxClass}" data-sector="${esc(item)}">
            <div class="sector-header" style="background:${esc(sec.color)};">
              <span class="sector-header-title">
                ${getSectorIconImg(item, 18, 'sector-header-icon')}
                <span>${esc(sec.name)}</span>
              </span>
              <span class="sector-header-price">
                ${effPrice}
                ${stepBadgeHtml}
              </span>
            </div>
            <div class="compact-track-bar" title="Batas bawah Crash ← Tangga harga ${esc(sec.name)} → Batas atas Split ×2">
              <span class="compact-edge is-crash ${nearCrash ? 'is-warn' : ''}" title="Jatuh di bawah ${sec.track[0]} = Crash">▼</span>
              ${sec.track
                .map((price, idx) => {
                  const isCurr = idx === effTrackIdx;
                  const isStart = idx === sec.startIndex;
                  return `<span class="compact-dot ${isCurr ? 'is-current' : ''} ${isStart ? 'is-start' : ''}">${price}</span>`;
                })
                .join('')}
              <span class="compact-edge is-split ${nearSplit ? 'is-warn' : ''}" title="Naik di atas ${sec.track[sec.track.length - 1]} = Split ×2">▲</span>
            </div>
            ${compactEconPreview}
            ${renderSectorEconomyStackHtml(item, stackCount, true)}
          </div>
        `;
      }

      const reversedTrack = [...sec.track]
        .map((price, idx) => ({ price, idx }))
        .reverse();

      return `
        <div class="sector-column ${colFxClass}" data-sector="${esc(item)}">
          <div class="sector-header" style="background:${esc(sec.color)};">
            <span class="sector-header-title">
              ${getSectorIconImg(item, 20, 'sector-header-icon')}
              <span>${esc(sec.name)}</span>
            </span>
            <span class="sector-header-price">
              ${effPrice}
              ${stepBadgeHtml}
            </span>
          </div>
          <div class="price-ladder">
            <div class="ladder-boundary ladder-split">▲ SPLIT (×2)</div>
            ${reversedTrack
              .map(({ price, idx }) => {
                const isCurrent = idx === effTrackIdx;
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
            stepAffected
              ? `
              <div class="sector-econ-preview is-active-step">
                <strong>${esc(economyOverride.cardTitle)}</strong>
                <span style="float:right; font-family:var(--font-mono); font-weight:700;">
                  ${stepAffected.priceBefore}→${stepAffected.priceAfter}
                </span>
              </div>
            `
              : econSlot && (!economyOverride || economyOverride.isComplete)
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
          ${renderSectorEconomyStackHtml(item, stackCount, false)}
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
              ? `<span class="player-meta-pill is-coin">${p.coins} Koin</span>`
              : '<span class="player-meta-pill is-secret" title="Koin disembunyikan oleh server">Koin Rahasia</span>';

          const avatarInitial = p.name.replace(/^Bot\s+/i, '').slice(0, 1).toUpperCase() || '?';
          const botLabel = p.isBot && !/^Bot\s+/i.test(p.name) ? ' · Bot' : '';

          return `
            <div class="player-tile ${isActive ? 'is-active' : ''} ${isMe ? 'is-me' : ''}">
              <div class="player-tile-left">
                <span class="rank-badge">#${p.turnRank}</span>
                <span class="avatar-circle player-avatar-sm" style="background:${esc(p.avatarColor)}">
                  ${esc(avatarInitial)}
                </span>
                <div class="player-identity">
                  <div class="player-name-line" title="${esc(p.name)}${isMe ? ' (Kamu)' : ''}${botLabel}">
                    ${esc(p.name)}${isMe ? ' (Kamu)' : ''}${botLabel}
                  </div>
                  <div class="player-meta-line">
                    ${coinText}
                    ${p.debts > 0 ? `<span class="player-meta-pill is-debt">Utang ${p.debts}</span>` : ''}
                    ${statusBadge}
                  </div>
                </div>
              </div>

              <div class="shares-chips player-tile-shares">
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
                    : '<span class="player-no-shares">0 saham</span>'
                }
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

export function renderLogPanel(container, state, handlers = {}) {
  const logs = state.logs ?? [];
  const totalCount = Math.max(logs.length, state.totalLogCount ?? 0);
  const canOpenFull = state.phase === 'game_over' || Boolean(state.isJudgeView);

  container.innerHTML = `
    <div class="panel-title-row log-panel-head">
      <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
        <h3>Catatan Bursa</h3>
        <span class="tag">${totalCount} entri</span>
      </div>
      <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
        ${
          canOpenFull
            ? `
            <button id="btn-panel-open-full-logs" class="btn btn-primary btn-xs" type="button">
              Lihat Lengkap
            </button>
            <button id="btn-panel-download-txt" class="btn btn-secondary btn-xs" type="button">
              Unduh .TXT
            </button>
          `
            : `<span class="muted-text" style="font-size:0.78rem;">Terbaru di atas</span>`
        }
      </div>
    </div>
    <div class="log-list">
      ${logs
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

  if (canOpenFull) {
    container
      .querySelector('#btn-panel-open-full-logs')
      ?.addEventListener('click', () => handlers.onOpenFullLogs?.());
    container
      .querySelector('#btn-panel-download-txt')
      ?.addEventListener('click', () => downloadFullMarketLog(state, 'txt'));
  }
}
