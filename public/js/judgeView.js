import {
  ACTION_CARD_ART_URLS,
  COIN_ICON_URL,
  CRASH_ICON_URL,
  ECONOMY_CARD_ART_URLS,
  SOUND_OFF_URL,
  SOUND_ON_URL,
  SPLIT_ICON_URL,
  TROPHY_ICON_URL,
  getSectorIconImg,
  shouldAnimateEconomyFlip,
} from './fx.js';
import { isSoundMuted } from './sfx.js';
import { getLiveTimerValues, renderTimerPillHtml } from './timerUi.js';
import {
  ASSET_COLORS,
  ASSET_NAMES,
  ASSET_SHORT,
  ECO_COLOR_LABELS,
  PHASE_LABELS,
  esc,
  getAssetPrice,
  showToast,
} from './utils.js';

function downloadTextFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export function exportAuditJson(state) {
  if (!state) return;
  const payload = {
    exportedAt: new Date().toISOString(),
    roomCode: state.roomCode,
    hostName: state.hostName,
    hostIsPlaying: state.hostIsPlaying,
    week: state.week,
    phase: state.phase,
    sectorOrder: state.sectorOrder,
    sectorPrices: Object.fromEntries(
      state.sectorOrder.map((s) => [s, state.sectors[s].price])
    ),
    reksadanaPrice: state.reksadanaPrice,
    playersAudit: state.judgeData?.playersAudit ?? state.players,
    finalStandings: state.finalStandings,
    logs: state.judgeData?.fullLogs ?? state.logs,
  };
  downloadTextFile(
    `stocklab-audit-${state.roomCode}-M${state.week}.json`,
    JSON.stringify(payload, null, 2),
    'application/json'
  );
  showToast('File audit JSON diunduh!', 'success');
}

export function exportAuditCsv(state) {
  if (!state) return;
  const auditRows = state.judgeData?.playersAudit ?? [];
  const header = [
    'Peringkat',
    'Pemain',
    'Tipe',
    'Urutan_Giliran',
    'Koin_Tunai',
    'Nilai_Portofolio',
    'Jumlah_Utang',
    'Tagihan_Utang',
    'Estimasi_Kekayaan_Bersih',
    'Keuangan',
    'Konsumer',
    'Agrikultur',
    'Tambang',
    'Reksadana',
  ];

  const rows = auditRows.map((p, idx) => [
    idx + 1,
    `"${String(p.name).replace(/"/g, '""')}"`,
    p.isBot ? 'Bot' : 'Pemain',
    p.turnRank,
    p.coins,
    p.portfolioValue,
    p.debts,
    p.debtPenalty,
    p.estimatedNetWorth,
    p.shares.keuangan ?? 0,
    p.shares.konsumer ?? 0,
    p.shares.agrikultur ?? 0,
    p.shares.tambang ?? 0,
    p.shares.reksadana ?? 0,
  ]);

  const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
  downloadTextFile(
    `stocklab-klasemen-${state.roomCode}-M${state.week}.csv`,
    csv,
    'text/csv;charset=utf-8'
  );
  showToast('File klasemen CSV diunduh!', 'success');
}

export function renderBroadcastTopBar(container, state, options, handlers) {
  const { projectorShield = false, isRoomHost = false } = options;
  const isJudge = Boolean(state.isJudgeView);
  const roleLabel = isRoomHost
    ? projectorShield
      ? `Host & Juri (${state.hostName}) · Mode Proyektor`
      : `Host & Juri (${state.hostName}) · Transparan`
    : isJudge
    ? projectorShield
      ? 'Juri (Mode Proyektor)'
      : 'Juri Lomba · Transparan'
    : 'Penonton Publik';

  const timerHtml = renderTimerPillHtml(state.timer, isJudge);
  const liveTimer = getLiveTimerValues();
  const econLocked =
    state.phase === 'economy' && liveTimer.active && liveTimer.readLockSec > 0;
  const advanceBtnLabel = isRoomHost ? 'Host/Juri: Lanjut Fase' : 'Juri: Lanjut Fase';
  const muted = isSoundMuted();

  container.innerHTML = `
    <div class="topbar-left">
      <span class="week-pill">${state.week > 0 ? `M${state.week}/${state.maxWeeks}` : 'LOBBY'}</span>
      <div>
        <div class="phase-label">${esc(PHASE_LABELS[state.phase] ?? state.phase)}</div>
        <div style="font-size:0.78rem; color:var(--ink-muted);">
          Room <strong>${esc(state.roomCode)}</strong>
          · ${esc(roleLabel)}
          ${(state.spectatorCount ?? 0) > 0 ? ` · Penonton: ${state.spectatorCount}` : ''}
        </div>
      </div>
    </div>

    ${timerHtml}

    <div class="topbar-actions">
      ${
        isJudge
          ? `
          <button id="btn-toggle-shield" class="btn btn-sm ${projectorShield ? 'btn-gold' : 'btn-secondary'}" type="button">
            ${projectorShield ? 'Tampilkan Data Rahasia Juri' : 'Mode Proyektor (Sembunyikan Rahasia)'}
          </button>
          <button id="btn-export-csv" class="btn btn-ghost btn-sm" type="button">Export CSV</button>
          <button id="btn-export-json" class="btn btn-ghost btn-sm" type="button">Export JSON</button>
          ${
            state.phase === 'economy'
              ? `
              <button
                id="btn-judge-advance"
                class="btn btn-primary btn-sm"
                type="button"
                data-econ-lock-btn="1"
                data-ready-label="${esc(advanceBtnLabel)}"
                data-force-disabled="false"
                ${econLocked ? 'disabled' : ''}
              >
                ${econLocked ? `Baca Efek Kartu (${liveTimer.readLockSec} dtk)` : esc(advanceBtnLabel)}
              </button>
            `
              : ''
          }
          ${
            isRoomHost && state.phase === 'game_over'
              ? `
              <button id="btn-topbar-restart" class="btn btn-primary btn-sm" type="button">Kembali ke Lobby</button>
              <button id="btn-topbar-leave" class="btn btn-secondary btn-sm" type="button">Keluar Room</button>
            `
              : ''
          }
        `
          : `<span class="tag tag-emerald">Penonton Publik · Koin Rahasia</span>`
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
      <button id="btn-spec-rules-live" class="btn btn-ghost btn-sm" type="button">Panduan</button>
      ${
        handlers.onSwitchRoom
          ? `<button id="btn-spec-switch" class="btn btn-secondary btn-sm" type="button">Ganti Room</button>`
          : ''
      }
    </div>
  `;

  container.querySelector('#btn-toggle-shield')?.addEventListener('click', handlers.onToggleShield);
  container.querySelector('#btn-export-csv')?.addEventListener('click', () => exportAuditCsv(state));
  container.querySelector('#btn-export-json')?.addEventListener('click', () => exportAuditJson(state));
  container.querySelector('#btn-judge-advance')?.addEventListener('click', handlers.onAdvanceEconomy);
  container.querySelector('#btn-topbar-restart')?.addEventListener('click', handlers.onRestartLobby);
  container.querySelector('#btn-topbar-leave')?.addEventListener('click', handlers.onLeaveRoom);
  container.querySelector('#btn-spec-rules-live')?.addEventListener('click', handlers.onOpenRules);
  container.querySelector('#btn-spec-switch')?.addEventListener('click', handlers.onSwitchRoom);
  container.querySelector('#btn-toggle-sfx')?.addEventListener('click', handlers.onToggleSfx);
  container
    .querySelector('#btn-toggle-pause-timer')
    ?.addEventListener('click', handlers.onTogglePauseTimer);
}

export function renderJudgeAuditPanel(container, state, projectorShield) {
  if (!state.isJudgeView || projectorShield || !state.judgeData) {
    container.classList.add('hidden');
    container.innerHTML = '';
    return;
  }

  container.classList.remove('hidden');
  const { playersAudit, upcomingEconomyCards } = state.judgeData;

  container.innerHTML = `
    <div class="surface-card stage-card judge-audit-card">
      <div class="stage-header" style="margin-bottom:12px;">
        <div>
          <p class="eyebrow" style="margin-bottom:4px;">Panel Audit Juri Lomba · Sisi Server</p>
          <h2 style="font-size:1.18rem;">Klasemen Kekayaan Bersih Sementara &amp; Data Rahasia</h2>
        </div>
        <span class="tag tag-gold">Hanya Terlihat oleh Juri / Host</span>
      </div>

      <div style="overflow-x:auto;">
        <table class="standings-table" style="margin:0 0 12px;">
          <thead>
            <tr>
              <th>#</th>
              <th>Pemain</th>
              <th>Urutan</th>
              <th>Koin Tunai</th>
              ${state.phase === 'bidding' ? '<th>Bid Rahasia</th>' : ''}
              <th>Nilai Saham</th>
              <th>Utang</th>
              <th>Est. Bersih</th>
              <th>Intipan Info Bursa</th>
            </tr>
          </thead>
          <tbody>
            ${playersAudit
              .map(
                (p, idx) => `
                <tr class="${state.phase !== 'lobby' && idx < 3 ? `podium-row-${idx + 1}` : ''}">
                  <td style="font-family:var(--font-mono); font-weight:700;">#${idx + 1}</td>
                  <td>
                    <strong>${esc(p.name)}</strong>
                    ${p.isBot ? '<span class="tag tag-blue">Bot</span>' : ''}
                    ${!p.connected && !p.isBot ? '<span class="tag tag-red">Offline</span>' : ''}
                  </td>
                  <td style="font-family:var(--font-mono);">#${p.turnRank}</td>
                  <td style="font-family:var(--font-mono); font-weight:700; color:#6b4508;">${p.coins} koin</td>
                  ${
                    state.phase === 'bidding'
                      ? `<td style="font-family:var(--font-mono); font-weight:700; color:var(--emerald-dark);">${p.currentBid !== null ? `${p.currentBid} koin` : '—'}</td>`
                      : ''
                  }
                  <td style="font-family:var(--font-mono);">+${p.portfolioValue}</td>
                  <td style="font-family:var(--font-mono); color:${p.debts > 0 ? 'var(--red)' : 'var(--ink-muted)'};">
                    ${p.debts > 0 ? `${p.debts} (-${p.debtPenalty})` : '0'}
                  </td>
                  <td style="font-family:var(--font-mono); font-weight:700; font-size:0.98rem;">
                    ${p.estimatedNetWorth} koin
                  </td>
                  <td style="font-size:0.78rem;">
                    ${
                      p.peekedEconomy && p.peekedEconomy.length > 0
                        ? p.peekedEconomy
                            .map((item) => `${ASSET_SHORT[item.sector]}: ${esc(item.card.title)}`)
                            .join(' · ')
                        : '<span class="muted-text">—</span>'
                    }
                  </td>
                </tr>
              `
              )
              .join('')}
          </tbody>
        </table>
      </div>

      ${
        upcomingEconomyCards.length > 0
          ? `
          <details class="judge-spoiler-box">
            <summary>Spoiler Juri: Lihat 4 Kartu Ekonomi Minggu ${state.week} (yang akan terbuka di Fase Ekonomi)</summary>
            <div class="economy-cards-grid" style="margin-top:10px; margin-bottom:0;">
              ${upcomingEconomyCards
                .map(
                  (item) => `
                  <div class="eco-card eco-${esc(item.card.color)}">
                    <div class="eco-card-head">
                      <span>${esc(ASSET_NAMES[item.sector])}</span>
                      <span>${esc(ECO_COLOR_LABELS[item.card.color])}</span>
                    </div>
                    <div class="eco-card-body">
                      <div class="eco-card-title">${esc(item.card.title)}</div>
                      <div class="eco-card-effect">${esc(item.card.shortEffect)}</div>
                      <div class="eco-card-desc">${esc(item.card.description)}</div>
                    </div>
                  </div>
                `
                )
                .join('')}
            </div>
          </details>
        `
          : ''
      }
    </div>
  `;
}

function renderReadOnlyMarketCards(state, metadata) {
  const actionsMeta = metadata?.actions ?? {};
  return `
    <div class="market-cards-grid">
      ${state.marketCards
        .map((card) => {
          const actionInfo = actionsMeta[card.action] ?? { title: card.action, shortDesc: '' };
          const price = getAssetPrice(state, card.sector);
          const artUrl = ACTION_CARD_ART_URLS[card.action];
          return `
            <div class="market-card" style="cursor:default;">
              <div class="market-card-band" style="background:${ASSET_COLORS[card.sector]}">
                <span style="display:inline-flex; align-items:center; gap:5px;">
                  ${getSectorIconImg(card.sector, 18, 'sector-header-icon')}
                  <span>${esc(ASSET_NAMES[card.sector])}</span>
                </span>
                <span style="font-family:var(--font-mono);">Rp ${price}</span>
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
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

export function renderBroadcastStage(container, state, metadata, options, handlers = {}) {
  const { projectorShield = false, isRoomHost = false } = options;
  const isJudgeUnmasked = Boolean(state.isJudgeView && !projectorShield && state.judgeData);

  if (state.phase === 'lobby') {
    container.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div>
            <h2>Lobby Room ${esc(state.roomCode)}</h2>
            <p class="muted-text">
              Host: <strong>${esc(state.hostName)}</strong> ${state.hostIsPlaying ? '(Ikut Bermain)' : '(Host & Juri · Tidak Ikut Bermain)'} · ${state.players.length}/5 pemain siap.
            </p>
          </div>
          <span class="tag tag-gold">Menunggu Mulai</span>
        </div>
        <div class="roster-list">
          ${
            state.players.length === 0
              ? '<p class="muted-text">Belum ada peserta yang bergabung...</p>'
              : state.players
                  .map(
                    (p) => `
                    <div class="roster-item">
                      <div class="roster-player-info">
                        <span class="avatar-circle" style="background:${esc(p.avatarColor)}">
                          ${esc((p.name.replace(/^Bot\s+/i, '').slice(0, 1) || '?').toUpperCase())}
                        </span>
                        <strong>${esc(p.name)}</strong>
                        ${p.isHost ? '<span class="tag tag-gold">Host</span>' : ''}
                        ${p.isBot ? '<span class="tag tag-blue">Bot</span>' : ''}
                      </div>
                      <span class="tag ${p.connected ? 'tag-emerald' : 'tag-red'}">
                        ${p.connected ? 'Online' : 'Offline'}
                      </span>
                    </div>
                  `
                  )
                  .join('')
          }
        </div>
      </div>
    `;
    return;
  }

  if (state.phase === 'order_draw') {
    const cardLetters = ['A', 'B', 'C', 'D', 'E'];
    const judgeValueMap = new Map(
      (state.judgeData?.orderDrawValues ?? []).map((s) => [s.slotIndex, s.value])
    );
    const total = state.players.length;
    const pickedCount = state.orderDrawSlots.filter((s) => s.pickedByPlayerId !== null).length;

    container.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div>
            <h2>Pilih Kartu Urutan Awal (1–${total})</h2>
            <p class="muted-text">Para peserta sedang memilih 1 kartu tertutup untuk menentukan urutan tie-breaker Bidding Minggu 1.</p>
          </div>
          <span class="tag tag-gold">${pickedCount}/${total} Terpilih</span>
        </div>

        <div class="order-cards-grid">
          ${state.orderDrawSlots
            .map((slot) => {
              const isPicked = slot.pickedByPlayerId !== null;
              const letter = cardLetters[slot.slotIndex] ?? String(slot.slotIndex + 1);
              const judgeVal = judgeValueMap.get(slot.slotIndex);
              const showSecretVal = isJudgeUnmasked && judgeVal !== undefined;
              return `
                <div class="order-card ${isPicked ? 'is-picked' : ''}" style="cursor:default;">
                  <div class="order-card-label">Kartu ${letter}</div>
                  <div class="order-card-emblem">
                    ${showSecretVal ? `#${judgeVal}` : isPicked ? '✓' : '?'}
                  </div>
                  <div class="order-card-status">
                    ${
                      isPicked
                        ? `<span class="tag tag-gold">${esc(slot.pickedByName)}</span>`
                        : '<span>Belum Dipilih</span>'
                    }
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
    return;
  }

  if (state.phase === 'bidding') {
    const auditMap = new Map(
      (state.judgeData?.playersAudit ?? []).map((a) => [a.id, a])
    );

    container.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div>
            <h2>Fase Bidding Rahasia · Minggu ${state.week}</h2>
            <p class="muted-text">Para pemain sedang menentukan tawaran antrian berdasarkan kartu bursa terbuka di bawah.</p>
          </div>
          <span class="tag tag-gold">Menunggu Semua Bid</span>
        </div>

        ${
          state.week === 1 && state.initialOrderResults && state.initialOrderResults.length > 0
            ? `
            <div class="bid-results-strip" style="background: var(--gold-soft); border-color: #e0c482; margin-bottom:12px;">
              <strong>Kartu Urutan Awal (Tie-breaker Minggu 1):</strong>
              ${state.initialOrderResults
                .map((r) => `<span class="tag tag-gold">#${r.rank} ${esc(r.playerName)}</span>`)
                .join('')}
            </div>
          `
            : ''
        }

        <div class="bid-status-grid" style="margin-bottom:16px;">
          ${state.players
            .map((p) => {
              const audit = auditMap.get(p.id);
              const bidText =
                isJudgeUnmasked && audit && audit.currentBid !== null
                  ? `Bid: ${audit.currentBid} koin`
                  : p.hasSubmittedBid
                  ? 'Sudah Bid ✓'
                  : 'Menunggu...';
              return `
                <div class="bid-status-tile ${p.hasSubmittedBid ? 'ready' : ''}">
                  <span>${esc(p.name)}</span>
                  <strong>${esc(bidText)}</strong>
                </div>
              `;
            })
            .join('')}
        </div>

        <h3 style="font-size:1rem; margin-bottom:10px;">Kartu Bursa Terbuka (${state.marketCards.length} Kartu):</h3>
        ${renderReadOnlyMarketCards(state, metadata)}
      </div>
    `;
    return;
  }

  if (state.phase === 'action') {
    const activePlayer = state.players.find((p) => p.id === state.activePlayerId);
    container.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div>
            <h2>Fase Bursa &amp; Kartu Aksi · Minggu ${state.week}</h2>
            <p class="muted-text">Pemain bergiliran mengambil kartu terbuka sesuai hasil bidding.</p>
          </div>
          <span class="tag tag-emerald">Sisa ${state.marketCards.length} Kartu</span>
        </div>

        ${
          state.lastBiddingResults.length > 0
            ? `
            <div class="bid-results-strip" style="margin-bottom:12px;">
              <strong>Hasil Bidding:</strong>
              ${state.lastBiddingResults
                .map((r) => `<span class="tag">#${r.newRank} ${esc(r.playerName)} (${r.bid} koin)</span>`)
                .join('')}
            </div>
          `
            : ''
        }

        <div class="turn-banner is-my-turn">
          <strong>Giliran Aktif Sekarang: ${esc(activePlayer?.name ?? '-')}</strong>
          <span class="tag tag-gold">Sedang Memilih</span>
        </div>

        ${renderReadOnlyMarketCards(state, metadata)}
      </div>
    `;
    return;
  }

  if (state.phase === 'sell') {
    container.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div>
            <h2>Fase Jual · Minggu ${state.week} (Pra-Ekonomi)</h2>
            <p class="muted-text">Pemain memutuskan saham mana yang ingin dijual sebelum 4 kartu Ekonomi dibuka.</p>
          </div>
          <span class="tag tag-gold">Simultan</span>
        </div>

        <div class="bid-status-grid">
          ${state.players
            .map(
              (p) => `
              <div class="bid-status-tile ${p.hasConfirmedSell ? 'ready' : ''}">
                <span>${esc(p.name)}</span>
                <strong>${p.hasConfirmedSell ? 'Selesai Jual ✓' : 'Memutuskan...'}</strong>
              </div>
            `
            )
            .join('')}
        </div>
      </div>
    `;
    return;
  }

  if (state.phase === 'economy' && state.lastEconomySummary) {
    const summary = state.lastEconomySummary;
    const isFinalWeek = state.week >= state.maxWeeks;
    const liveTimer = getLiveTimerValues();
    const econLocked = liveTimer.active && liveTimer.readLockSec > 0;
    const stageBtnLabel = isFinalWeek
      ? `${isRoomHost ? 'Host/Juri' : 'Juri'}: Hitung Skor Akhir Sekarang`
      : `${isRoomHost ? 'Host/Juri' : 'Juri'}: Lanjut ke Minggu ${state.week + 1}`;

    container.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div>
            <h2>Hasil Fase Ekonomi · Minggu ${summary.week}</h2>
            <p class="muted-text">Reksadana: ${summary.reksadanaBefore} → ${summary.reksadanaAfter}</p>
          </div>
          <span class="tag tag-purple">Kartu Ekonomi Terbuka</span>
        </div>

        <div class="econ-lock-banner ${econLocked ? '' : 'hidden'}" data-econ-read-lock-banner="1">
          ⏳ Waktu membaca efek kartu ekonomi: tombol Lanjut terbuka dalam <strong><span data-econ-lock-sec="1">${liveTimer.readLockSec}</span> detik</strong> (otomatis lanjut saat countdown selesai).
        </div>

        <div class="economy-cards-grid">
          ${summary.slots
            .map((slot) => {
              const card = slot.finalCard;
              const artUrl = ECONOMY_CARD_ART_URLS[card.color];
              const animateFlip = shouldAnimateEconomyFlip(state);
              const eventCardCls = slot.triggeredCrash
                ? 'fx-crash-card'
                : slot.triggeredSplit
                ? 'fx-split-card'
                : '';
              return `
                <div class="eco-flip-card ${animateFlip ? 'is-unflipped' : 'is-flipped'}">
                  <div class="eco-flip-inner">
                    <div class="eco-flip-back">
                      <span class="eco-flip-back-label">${esc(ASSET_NAMES[slot.sector])}</span>
                    </div>
                    <div class="eco-flip-front eco-card eco-${esc(card.color)} ${eventCardCls}">
                      <div class="eco-card-head">
                        <span style="display:inline-flex; align-items:center; gap:5px;">
                          ${getSectorIconImg(slot.sector, 17, 'sector-header-icon')}
                          <span>${esc(ASSET_NAMES[slot.sector])}</span>
                        </span>
                        <span>${esc(ECO_COLOR_LABELS[card.color])}</span>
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
                        <div class="eco-card-desc">${esc(card.description)}</div>
                        <div class="eco-price-delta">
                          Harga: ${slot.priceBefore} → ${slot.priceAfter}
                          ${
                            slot.triggeredCrash
                              ? `<span class="tag tag-red" style="gap:4px;"><img src="${CRASH_ICON_URL}" alt="" width="14" height="14" /> CRASH!</span>`
                              : ''
                          }
                          ${
                            slot.triggeredSplit
                              ? `<span class="tag tag-emerald" style="gap:4px;"><img src="${SPLIT_ICON_URL}" alt="" width="14" height="14" /> SPLIT ×2!</span>`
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

        ${
          state.isJudgeView && handlers.onAdvanceEconomy
            ? `
            <button
              id="btn-stage-judge-advance"
              class="btn btn-primary"
              type="button"
              data-econ-lock-btn="1"
              data-ready-label="${esc(stageBtnLabel)}"
              data-force-disabled="false"
              ${econLocked ? 'disabled' : ''}
            >
              ${econLocked ? `Baca Efek Kartu (${liveTimer.readLockSec} dtk)` : esc(stageBtnLabel)}
            </button>
          `
            : ''
        }
      </div>
    `;
    container
      .querySelector('#btn-stage-judge-advance')
      ?.addEventListener('click', handlers.onAdvanceEconomy);
    return;
  }

  if (state.phase === 'game_over') {
    const winner = state.finalStandings[0];
    const top3 = state.finalStandings.slice(0, 3);
    const podiumMeta = {
      1: { title: 'Juara 1', metal: 'Emas' },
      2: { title: 'Juara 2', metal: 'Perak' },
      3: { title: 'Juara 3', metal: 'Perunggu' },
    };

    container.innerHTML = `
      <div class="surface-card stage-card">
        <div class="stage-header">
          <div style="display:flex; align-items:center; gap:12px;">
            <img src="${TROPHY_ICON_URL}" alt="" width="44" height="44" style="flex-shrink:0;" />
            <div>
              <p class="eyebrow">Pertandingan Selesai · Hasil Resmi</p>
              <h2>Juara: ${esc(winner?.playerName ?? '-')} (${winner?.finalScore ?? 0} Koin Bersih)</h2>
            </div>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            ${
              state.isJudgeView
                ? `<button id="btn-final-export-csv" class="btn btn-secondary btn-sm" type="button">Download CSV</button>`
                : ''
            }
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
            isRoomHost && handlers.onRestartLobby
              ? `<button id="btn-host-restart-lobby" class="btn btn-primary" type="button">Kembali ke Lobby (Main Lagi)</button>`
              : ''
          }
          ${
            handlers.onLeaveRoom
              ? `<button id="btn-gameover-leave" class="btn btn-secondary" type="button">${isRoomHost ? 'Keluar dari Room' : 'Keluar / Ganti Room'}</button>`
              : ''
          }
        </div>
      </div>
    `;

    container
      .querySelector('#btn-final-export-csv')
      ?.addEventListener('click', () => exportAuditCsv(state));
    container
      .querySelector('#btn-host-restart-lobby')
      ?.addEventListener('click', handlers.onRestartLobby);
    container
      .querySelector('#btn-gameover-leave')
      ?.addEventListener('click', handlers.onLeaveRoom);
  }
}

export function buildSidebarStateForBroadcast(state, projectorShield) {
  if (state.isJudgeView && !projectorShield && state.judgeData) {
    return {
      ...state,
      players: state.players.map((p) => {
        const audit = state.judgeData.playersAudit.find((a) => a.id === p.id);
        return audit ? { ...p, coins: audit.coins } : p;
      }),
      logs: state.judgeData.fullLogs ?? state.logs,
    };
  }
  return state;
}
