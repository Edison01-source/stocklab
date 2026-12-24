import { COIN_ICON_URL, TROPHY_ICON_URL, getSectorIconImg } from './fx.js';
import { ASSET_COLORS, ASSET_NAMES, ASSET_SHORT, PHASE_LABELS, esc } from './utils.js';

const ASSET_KEYS = ['keuangan', 'konsumer', 'agrikultur', 'tambang', 'reksadana'];

export function formatShortPhase(phase) {
  if (!phase) return 'Menunggu';
  const raw = PHASE_LABELS[phase] ?? phase;
  return raw.replace(/^Fase \d+ · /, '');
}

export function formatCountdownSec(totalSec) {
  const sec = Math.max(0, Math.ceil(totalSec));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s} dtk`;
}

export function computeTimerRemainingSec(timer, nowMs = Date.now()) {
  if (!timer || !timer.enabled) return null;
  if (timer.paused) {
    return Math.max(0, Math.ceil((timer.remainingMs ?? 0) / 1000));
  }
  if (typeof timer.endsAt === 'number') {
    return Math.max(0, Math.ceil((timer.endsAt - nowMs) / 1000));
  }
  return null;
}

export function updateLiveTimerElements(root = document) {
  const now = Date.now();
  root.querySelectorAll('.td-live-timer[data-timer-enabled="true"]').forEach((el) => {
    const paused = el.getAttribute('data-timer-paused') === 'true';
    const endsAt = Number(el.getAttribute('data-ends-at') ?? 0);
    const pausedRem = Number(el.getAttribute('data-paused-ms') ?? 0);
    const sec = paused
      ? Math.max(0, Math.ceil(pausedRem / 1000))
      : endsAt > 0
      ? Math.max(0, Math.ceil((endsAt - now) / 1000))
      : null;

    if (sec === null) return;
    const labelEl = el.querySelector('.td-timer-sec');
    if (labelEl) {
      labelEl.textContent = paused ? `Jeda ${formatCountdownSec(sec)}` : formatCountdownSec(sec);
    }
    el.classList.toggle('is-urgent', !paused && sec > 0 && sec <= 3);
    el.classList.toggle('is-paused', paused);
  });
}

function renderTableTimerPill(table) {
  if (table.status !== 'playing') return '';
  const timer = table.liveTimer;
  if (!timer || !timer.enabled) {
    return `<span class="td-live-timer is-off" title="Tanpa batas waktu">Bebas</span>`;
  }
  const remSec = computeTimerRemainingSec(timer);
  if (remSec === null) return '';
  const urgentCls = !timer.paused && remSec > 0 && remSec <= 3 ? 'is-urgent' : '';
  const pausedCls = timer.paused ? 'is-paused' : '';
  const text = timer.paused
    ? `Jeda ${formatCountdownSec(remSec)}`
    : formatCountdownSec(remSec);
  return `
    <span
      class="td-live-timer ${urgentCls} ${pausedCls}"
      data-timer-enabled="true"
      data-timer-paused="${timer.paused ? 'true' : 'false'}"
      data-ends-at="${timer.endsAt ?? 0}"
      data-paused-ms="${timer.remainingMs ?? 0}"
      title="${esc(timer.label || 'Timer fase')}"
    >
      <span class="td-timer-dot"></span>
      <span class="td-timer-sec">${esc(text)}</span>
    </span>
  `;
}

function renderQualificationPill(row, round, isFinishedTable) {
  if (round.isFinal) {
    if (isFinishedTable && row.tableRank <= 3) {
      return `<span class="tag tag-podium-${row.tableRank}">Juara ${row.tableRank}</span>`;
    }
    if (row.projectedQualified && row.qualificationReason === 'champion') {
      return `<span class="tag tag-gold">Memimpin</span>`;
    }
    return '';
  }

  if (row.qualified) {
    return row.qualificationReason === 'wildcard'
      ? `<span class="tag tag-gold">WILDCARD</span>`
      : `<span class="tag tag-emerald">LOLOS</span>`;
  }

  if (row.projectedQualified) {
    return row.qualificationReason === 'wildcard'
      ? `<span class="tag tag-gold td-tag-projected">Proyeksi WC</span>`
      : `<span class="tag tag-emerald td-tag-projected">Proyeksi Lolos</span>`;
  }

  return '';
}

function renderMiniSharesHtml(shares, debts) {
  const chips = [];
  for (const asset of ASSET_KEYS) {
    const qty = shares?.[asset] ?? 0;
    if (qty > 0) {
      chips.push(
        `<span class="td-share-chip" style="background:${ASSET_COLORS[asset]};" title="${esc(ASSET_NAMES[asset])}: ${qty} lembar">${ASSET_SHORT[asset]} ${qty}</span>`
      );
    }
  }
  if (debts > 0) {
    chips.push(
      `<span class="td-share-chip td-debt-chip" title="${debts} kartu utang (tagihan akhir -${debts * 13})">U${debts}</span>`
    );
  }
  if (chips.length === 0) {
    return `<span class="muted-text" style="font-size:0.72rem;">Belum ada saham</span>`;
  }
  return `<div class="td-share-chips">${chips.join('')}</div>`;
}

function renderMiniPriceStrip(table) {
  const sectors = table.liveSectors ?? [];
  if (sectors.length === 0) return '';

  const sectorPills = sectors
    .map((s) => {
      const diff = s.price - 5;
      const trendCls = diff > 0 ? 'is-up' : diff < 0 ? 'is-down' : '';
      return `
        <div class="td-price-chip ${trendCls}" title="${esc(ASSET_NAMES[s.sector])}: Harga ${s.price}">
          ${getSectorIconImg(s.sector, 16, 'td-sector-mini-icon')}
          <span class="td-price-code">${ASSET_SHORT[s.sector]}</span>
          <strong class="td-price-val">${s.price}</strong>
        </div>
      `;
    })
    .join('');

  const rksVal = table.liveReksadanaPrice ?? 5;
  const rksDiff = rksVal - 5;
  const rksTrendCls = rksDiff > 0 ? 'is-up' : rksDiff < 0 ? 'is-down' : '';
  const rksPill = `
    <div class="td-price-chip td-price-rks ${rksTrendCls}" title="Reksadana: Harga ${rksVal}">
      ${getSectorIconImg('reksadana', 16, 'td-sector-mini-icon')}
      <span class="td-price-code">RKS</span>
      <strong class="td-price-val">${rksVal}</strong>
    </div>
  `;

  return `<div class="td-price-strip">${sectorPills}${rksPill}</div>`;
}

function renderFullTableCard(t, round, table, opts) {
  const { shareOrigin, isJudgeVerified, judgeKey, projectorMode, highlightedTableId } = opts;

  let statusBadge = '<span class="tag">Menunggu</span>';
  if (table.status === 'lobby') {
    statusBadge = `<span class="tag tag-gold">Lobby · ${table.livePlayerCount}/${table.assignedPlayers.length || 4}</span>`;
  } else if (table.status === 'playing') {
    statusBadge = `<span class="tag tag-emerald">M${table.liveWeek}/${table.liveMaxWeeks} · ${esc(formatShortPhase(table.livePhase))}</span>`;
  } else if (table.status === 'finished') {
    statusBadge = `<span class="tag tag-purple">Selesai${table.isManualResult ? ' (Manual)' : ''}</span>`;
  }

  const timerPillHtml = renderTableTimerPill(table);
  const joinUrl = table.roomCode ? `${shareOrigin}/?room=${table.roomCode}` : '';
  const watchUrl = table.roomCode ? `/spectator?room=${table.roomCode}` : '';
  const judgeUrl =
    table.roomCode && isJudgeVerified
      ? `/pengawas/meja?key=${encodeURIComponent(judgeKey)}&room=${table.roomCode}`
      : '';

  const activeTurnBanner =
    table.status === 'playing' && table.liveActivePlayerName
      ? `
        <div class="td-active-turn">
          <span class="td-pulse-dot"></span>
          <span>Giliran aktif: <strong>${esc(table.liveActivePlayerName)}</strong></span>
        </div>
      `
      : '';

  const priceStripHtml =
    table.status === 'playing' || table.status === 'finished'
      ? renderMiniPriceStrip(table)
      : '';

  const players = table.livePlayers ?? [];
  const playersHtml =
    players.length > 0
      ? `
        <div class="td-table-players">
          ${players
            .map((p) => {
              const isFinishedTable = table.status === 'finished';
              const isActiveTurn =
                table.status === 'playing' &&
                table.liveActivePlayerName &&
                p.playerName === table.liveActivePlayerName;
              const rowCls = [
                'td-player-row',
                isFinishedTable && round.isFinal && p.tableRank <= 3
                  ? `is-final-rank-${p.tableRank}`
                  : p.qualified
                  ? 'is-qualified'
                  : p.projectedQualified
                  ? 'is-projected'
                  : '',
                isActiveTurn ? 'is-active-turn' : '',
                !p.joined && table.status !== 'finished' ? 'is-waiting' : '',
              ]
                .filter(Boolean)
                .join(' ');

              const qualPill = renderQualificationPill(p, round, isFinishedTable);

              let metricHtml = '';
              if (p.rankMetricMode === 'final') {
                metricHtml = `
                  <div class="td-metric-col">
                    <div class="td-metric-main">${p.liveNetWorth ?? 0} <span class="td-metric-unit">Koin</span></div>
                    <div class="td-metric-sub">Skor Akhir</div>
                  </div>
                `;
              } else if (p.rankMetricMode === 'live_net_worth') {
                const bidHint =
                  table.livePhase === 'bidding' && p.currentBid !== null
                    ? ` · Bid ${p.currentBid}`
                    : '';
                metricHtml = `
                  <div class="td-metric-col">
                    <div class="td-metric-main">${p.liveNetWorth ?? 0} <span class="td-metric-unit">Est.</span></div>
                    <div class="td-metric-sub">Koin ${p.coins ?? 0} · Saham ${p.portfolioValue}${bidHint}</div>
                  </div>
                `;
              } else if (p.rankMetricMode === 'public_portfolio') {
                metricHtml = `
                  <div class="td-metric-col">
                    <div class="td-metric-main">Saham ${p.portfolioValue}</div>
                    <div class="td-metric-sub">Koin Rahasia</div>
                  </div>
                `;
              } else {
                metricHtml = `
                  <div class="td-metric-col">
                    <span class="tag ${p.joined ? 'tag-emerald' : ''}" style="font-size:0.68rem;">
                      ${p.joined ? 'Siap ✓' : 'Belum Masuk'}
                    </span>
                  </div>
                `;
              }

              const statusDotCls = p.connected
                ? 'is-online'
                : p.joined
                ? 'is-offline'
                : 'is-pending';

              return `
                <div class="${rowCls}">
                  <div class="td-player-left">
                    <span class="td-rank-num">#${p.tableRank}</span>
                    <span class="td-conn-dot ${statusDotCls}" title="${p.connected ? 'Online / Siap' : p.joined ? 'Terputus' : 'Belum gabung'}"></span>
                    <div class="td-player-meta">
                      <div class="td-player-name-row">
                        <span class="td-player-name">${esc(p.playerName)}</span>
                        ${p.isBot ? '<span class="td-bot-pill">BOT</span>' : ''}
                        ${qualPill}
                      </div>
                      ${
                        table.status === 'playing' || table.status === 'finished'
                          ? renderMiniSharesHtml(p.shares, p.debts)
                          : ''
                      }
                    </div>
                  </div>
                  ${metricHtml}
                </div>
              `;
            })
            .join('')}
        </div>
      `
      : `
        <div class="td-empty-slot">
          Menunggu peserta lolos dari babak sebelumnya...
        </div>
      `;

  const roomQuickLinks = table.roomCode
    ? `
      <div class="td-table-footer">
        <div class="td-room-code-wrap">
          <span class="td-room-label">ROOM</span>
          <strong class="td-room-code">${esc(table.roomCode)}</strong>
        </div>
        <div class="td-table-btns">
          ${
            table.status === 'lobby' && !projectorMode
              ? `<a href="/?room=${esc(table.roomCode)}" target="_blank" rel="noopener" class="btn btn-primary btn-sm td-mini-btn">Gabung</a>`
              : ''
          }
          <a href="${esc(watchUrl)}" target="_blank" rel="noopener" class="btn btn-ghost btn-sm td-mini-btn">Tonton</a>
          ${
            judgeUrl && !projectorMode
              ? `<a href="${esc(judgeUrl)}" target="_blank" rel="noopener" class="btn btn-gold btn-sm td-mini-btn">Audit</a>`
              : ''
          }
          ${
            !projectorMode
              ? `<button type="button" class="btn btn-ghost btn-sm td-mini-btn btn-copy-table-link" data-url="${esc(joinUrl)}">Salin</button>`
              : ''
          }
        </div>
      </div>
    `
    : '';

  const organizerControls =
    isJudgeVerified && !projectorMode && table.assignedPlayers.length >= 3 && !round.completed
      ? `
        <div class="bracket-table-actions">
          ${
            table.roomCode &&
            table.status === 'lobby' &&
            table.livePlayerCount < table.assignedPlayers.length
              ? `<button type="button" class="btn btn-ghost btn-sm td-mini-btn btn-fill-table-bots" data-table-id="${esc(table.id)}">+ Isi Bot</button>`
              : ''
          }
          ${
            table.roomCode && table.status === 'lobby' && table.livePlayerCount >= 3
              ? `<button type="button" class="btn btn-primary btn-sm td-mini-btn btn-start-table" data-table-id="${esc(table.id)}">Mulai Meja</button>`
              : ''
          }
          <button type="button" class="btn btn-secondary btn-sm td-mini-btn btn-manual-result" data-table-id="${esc(table.id)}">
            ${table.results.length > 0 ? 'Edit Skor' : 'Skor Manual'}
          </button>
        </div>
      `
      : '';

  const highlightCls = highlightedTableId === table.id ? 'is-highlighted' : '';

  return `
    <article
      id="td-table-${esc(table.id)}"
      class="surface-card td-table-card is-status-${esc(table.status)} ${highlightCls}"
      data-table-id="${esc(table.id)}"
    >
      <div class="td-table-head">
        <div class="td-table-title-wrap">
          <strong class="td-table-title">${esc(table.label)}</strong>
          ${statusBadge}
        </div>
        ${timerPillHtml}
      </div>
      ${activeTurnBanner}
      ${priceStripHtml}
      ${playersHtml}
      ${roomQuickLinks}
      ${organizerControls}
    </article>
  `;
}

function renderLiveLeaderboardPanel(t, round, opts) {
  const { isJudgeView, deltasMap, wsStatus, lastUpdateLabel, searchQuery } = opts;
  const rows = round.liveLeaderboard ?? [];
  const q = searchQuery.trim().toLowerCase();
  const filteredRows = q
    ? rows.filter(
        (r) =>
          r.playerName.toLowerCase().includes(q) ||
          r.tableLabel.toLowerCase().includes(q) ||
          (r.roomCode ?? '').toLowerCase().includes(q)
      )
    : rows;

  const ruleText = round.isFinal
    ? 'Grand Final · Menentukan Juara 1, 2, dan 3 Turnamen'
    : round.wildcardsCount > 0
    ? `Zona Lolos: Top ${round.tables[0]?.qualifiersCount ?? 1}/meja + ${round.wildcardsCount} Wildcard (Total ${round.targetAdvancers})`
    : `Zona Lolos: Top ${round.tables[0]?.qualifiersCount ?? 1} per meja (Total ${round.targetAdvancers})`;

  const privacyBanner = isJudgeView
    ? `
      <div class="td-lb-mode-banner is-judge">
        <strong>Audit Live Panitia/Juri:</strong> Urutan dihitung real-time dari
        <em>Est. Kekayaan Bersih (Koin + Portofolio − 13×Utang)</em> dan Skor Akhir.
      </div>
    `
    : `
      <div class="td-lb-mode-banner is-public">
        <strong>Mode Publik (Aman Proyektor):</strong> Meja selesai menampilkan <em>Skor Akhir Resmi</em>;
        meja bermain menampilkan <em>Nilai Portofolio Saham</em> agar koin tunai tetap rahasia.
      </div>
    `;

  const showCutoffDivider =
    !q &&
    !round.isFinal &&
    round.targetAdvancers > 0 &&
    (isJudgeView || round.tables.every((tb) => tb.status === 'finished'));

  const listHtml =
    filteredRows.length > 0
      ? filteredRows
          .map((row, idx) => {
            const deltaKey = `${round.roundIndex}:${row.tableId}:${row.playerName.toLowerCase()}`;
            const deltaInfo = deltasMap.get(deltaKey);
            const now = Date.now();
            const hasFreshDelta = deltaInfo && deltaInfo.expiresAt > now;
            const rankDelta = hasFreshDelta ? deltaInfo.rankDelta : 0;
            const valDelta = hasFreshDelta ? deltaInfo.valDelta : 0;

            const isTop3 = row.overallRank <= 3 && row.metricMode !== 'pending';
            const rowCls = [
              'td-lb-row',
              isTop3 ? `is-top-${row.overallRank}` : '',
              row.qualified
                ? 'is-qualified'
                : row.projectedQualified
                ? 'is-projected'
                : '',
              hasFreshDelta && (rankDelta > 0 || valDelta > 0) ? 'fx-lb-up' : '',
              hasFreshDelta && (rankDelta < 0 || valDelta < 0) ? 'fx-lb-down' : '',
            ]
              .filter(Boolean)
              .join(' ');

            const rankMoveHtml =
              rankDelta > 0
                ? `<span class="td-delta-up" title="Naik ${rankDelta} peringkat">▲${rankDelta}</span>`
                : rankDelta < 0
                ? `<span class="td-delta-down" title="Turun ${Math.abs(rankDelta)} peringkat">▼${Math.abs(rankDelta)}</span>`
                : '';

            const valMoveHtml =
              valDelta > 0
                ? `<span class="td-delta-up">+${valDelta}</span>`
                : valDelta < 0
                ? `<span class="td-delta-down">${valDelta}</span>`
                : '';

            const qualPill = renderQualificationPill(
              row,
              round,
              row.tableStatus === 'finished'
            );

            let scoreMainHtml = '';
            let scoreSubHtml = '';
            if (row.metricMode === 'final') {
              scoreMainHtml = `
                <img src="${COIN_ICON_URL}" alt="" width="15" height="15" class="coin-inline-icon" />
                <span>${row.score ?? 0}</span>
                ${valMoveHtml}
              `;
              scoreSubHtml = `Skor Resmi${row.debts > 0 ? ` · U${row.debts}` : ''}`;
            } else if (row.metricMode === 'live_net_worth') {
              scoreMainHtml = `
                <img src="${COIN_ICON_URL}" alt="" width="15" height="15" class="coin-inline-icon" />
                <span>${row.score ?? 0}</span>
                ${valMoveHtml}
              `;
              scoreSubHtml = `Koin ${row.cashCoins ?? 0} · Saham ${row.portfolioValue}${row.debts > 0 ? ` · U${row.debts}` : ''}`;
            } else if (row.metricMode === 'public_portfolio') {
              scoreMainHtml = `
                <span>${row.portfolioValue}</span>
                ${valMoveHtml}
              `;
              scoreSubHtml = `Saham (${row.totalShares} lbr) · Koin Rahasia`;
            } else {
              scoreMainHtml = `<span class="muted-text">—</span>`;
              scoreSubHtml = row.joined ? 'Di Lobby · Siap' : 'Belum Gabung';
            }

            const progressText =
              row.tableStatus === 'finished'
                ? 'Selesai'
                : row.tableStatus === 'playing'
                ? `M${row.liveWeek}/${row.liveMaxWeeks}`
                : row.tableStatus === 'lobby'
                ? 'Lobby'
                : 'Menunggu';

            // Garis batas cut-off tepat setelah batas peserta ke-targetAdvancers
            const cutoffLine =
              showCutoffDivider && idx === round.targetAdvancers
                ? `
                  <div class="td-cutoff-divider">
                    <span>Batas Zona Lolos (${round.targetAdvancers} Peserta)</span>
                  </div>
                `
                : '';

            return `
              ${cutoffLine}
              <button
                type="button"
                class="${rowCls}"
                data-focus-table="${esc(row.tableId)}"
                title="Klik untuk sorot ${esc(row.tableLabel)}"
              >
                <div class="td-lb-rank-col">
                  <span class="td-lb-rank-badge ${isTop3 ? `medal-${row.overallRank}` : ''}">#${row.overallRank}</span>
                  ${rankMoveHtml}
                </div>
                <div class="td-lb-info-col">
                  <div class="td-lb-name-line">
                    <strong class="td-lb-name">${esc(row.playerName)}</strong>
                    ${row.isBot ? '<span class="td-bot-pill">BOT</span>' : ''}
                    ${qualPill}
                  </div>
                  <div class="td-lb-meta-line">
                    <span class="td-lb-table-tag">${esc(row.tableLabel)} · #${row.tableRank}</span>
                    <span>·</span>
                    <span>${esc(progressText)}</span>
                    ${row.roomCode ? `<span>· <code class="td-inline-code">${esc(row.roomCode)}</code></span>` : ''}
                  </div>
                </div>
                <div class="td-lb-score-col">
                  <div class="td-lb-score-main">${scoreMainHtml}</div>
                  <div class="td-lb-score-sub">${esc(scoreSubHtml)}</div>
                </div>
              </button>
            `;
          })
          .join('')
      : `
        <div class="td-empty-slot">
          ${q ? 'Tidak ada peserta cocok dengan pencarian.' : 'Belum ada data klasemen untuk babak ini.'}
        </div>
      `;

  return `
    <aside class="surface-card td-leaderboard-panel" aria-label="Live Leaderboard Turnamen">
      <div class="td-lb-header">
        <div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <img src="${TROPHY_ICON_URL}" alt="" width="22" height="22" />
            <h3 style="font-size:1.05rem;">Live Leaderboard</h3>
            <span class="td-live-badge ${wsStatus === 'live' ? 'is-live' : 'is-sync'}">
              <span class="td-live-dot"></span>
              ${wsStatus === 'live' ? 'LIVE' : 'SYNC'}
            </span>
          </div>
          <div class="muted-text" style="font-size:0.76rem; margin-top:3px;">
            ${esc(round.name)} · ${esc(ruleText)}
          </div>
        </div>
        <div class="td-lb-timestamp" title="Waktu pembaruan terakhir">
          ${esc(lastUpdateLabel)}
        </div>
      </div>

      ${privacyBanner}

      <div id="td-lb-list" class="td-lb-list">
        ${listHtml}
      </div>
    </aside>
  `;
}

export function renderFullTableDashboardHtml(t, opts) {
  const {
    selectedRoundIndex,
    tableStatusFilter,
    searchQuery,
    shareOrigin,
    isJudgeVerified,
    judgeKey,
    projectorMode,
    wsStatus,
    lastUpdateLabel,
    deltasMap,
    highlightedTableId,
  } = opts;

  const round =
    t.rounds[selectedRoundIndex] ??
    t.rounds[t.currentRoundIndex] ??
    t.rounds[0];
  if (!round) return '';

  const stats = round.dashboardStats ?? {
    totalTables: round.tables.length,
    pendingTables: 0,
    lobbyTables: 0,
    playingTables: 0,
    finishedTables: 0,
    totalPlayersInRound: 0,
    joinedPlayers: 0,
    connectedPlayers: 0,
    avgWeek: 0,
    topLeader: null,
  };

  const progressPct = Math.min(100, Math.round((stats.avgWeek / 6) * 100));
  const topLeaderValueLabel = stats.topLeader
    ? stats.topLeader.metricMode === 'public_portfolio'
      ? `Saham ${stats.topLeader.value}`
      : stats.topLeader.metricMode === 'live_net_worth'
      ? `Est. ${stats.topLeader.value} Koin`
      : `${stats.topLeader.value} Koin`
    : 'Belum dimulai';

  const kpiHtml = `
    <section class="td-kpi-grid" aria-label="Ringkasan Dashboard Turnamen">
      <div class="surface-card td-kpi-card">
        <div class="td-kpi-label">Status Meja (${esc(round.name)})</div>
        <div class="td-kpi-value">${stats.playingTables} <span class="td-kpi-unit">Main</span> · ${stats.finishedTables}/${stats.totalTables} <span class="td-kpi-unit">Selesai</span></div>
        <div class="td-kpi-sub">Lobby: ${stats.lobbyTables} · Menunggu: ${stats.pendingTables}</div>
      </div>

      <div class="surface-card td-kpi-card">
        <div class="td-kpi-label">Progres Rata-rata Babak</div>
        <div class="td-kpi-value">Minggu ${stats.avgWeek}<span class="td-kpi-unit">/6</span></div>
        <div class="td-progress-track">
          <div class="td-progress-fill" style="width:${progressPct}%;"></div>
        </div>
      </div>

      <div class="surface-card td-kpi-card">
        <div class="td-kpi-label">Peserta Babak Ini</div>
        <div class="td-kpi-value">${stats.connectedPlayers}/${stats.totalPlayersInRound} <span class="td-kpi-unit">Aktif</span></div>
        <div class="td-kpi-sub">Sudah gabung room: ${stats.joinedPlayers} peserta</div>
      </div>

      <div class="surface-card td-kpi-card td-kpi-leader">
        <div class="td-kpi-label">Pemimpin Live Saat Ini</div>
        <div class="td-kpi-value" style="display:flex; align-items:center; gap:6px;">
          <img src="${TROPHY_ICON_URL}" alt="" width="20" height="20" />
          <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
            ${esc(stats.topLeader?.playerName ?? '—')}
          </span>
        </div>
        <div class="td-kpi-sub">
          ${
            stats.topLeader
              ? `${esc(topLeaderValueLabel)} · ${esc(stats.topLeader.tableLabel)}`
              : 'Mulai meja untuk memantau pemimpin live'
          }
        </div>
      </div>
    </section>
  `;

  const q = searchQuery.trim().toLowerCase();
  const filteredTables = round.tables.filter((tb) => {
    if (tableStatusFilter !== 'all' && tb.status !== tableStatusFilter) {
      return false;
    }
    if (!q) return true;
    if (tb.label.toLowerCase().includes(q)) return true;
    if ((tb.roomCode ?? '').toLowerCase().includes(q)) return true;
    if (tb.assignedPlayers.some((p) => p.toLowerCase().includes(q))) return true;
    if ((tb.livePlayers ?? []).some((p) => p.playerName.toLowerCase().includes(q))) {
      return true;
    }
    return false;
  });

  const filterButtons = [
    { id: 'all', label: `Semua (${round.tables.length})` },
    { id: 'playing', label: `Bermain (${stats.playingTables})` },
    { id: 'lobby', label: `Lobby (${stats.lobbyTables})` },
    { id: 'finished', label: `Selesai (${stats.finishedTables})` },
  ];

  const tablesColumnHtml = `
    <section class="td-tables-column" aria-label="Full Table Dashboard">
      <div class="td-toolbar">
        <div class="td-filter-pills">
          ${filterButtons
            .map(
              (f) => `
              <button
                type="button"
                class="btn btn-sm ${tableStatusFilter === f.id ? 'btn-primary' : 'btn-ghost'} btn-td-status-filter"
                data-status="${f.id}"
              >
                ${esc(f.label)}
              </button>
            `
            )
            .join('')}
        </div>
        <div class="td-search-wrap">
          <input
            id="input-td-search"
            type="search"
            class="td-search-input"
            placeholder="Cari nama pemain, meja, atau kode room..."
            value="${esc(searchQuery)}"
          />
        </div>
      </div>

      ${
        filteredTables.length > 0
          ? `
            <div class="td-tables-grid">
              ${filteredTables
                .map((table) =>
                  renderFullTableCard(t, round, table, {
                    shareOrigin,
                    isJudgeVerified,
                    judgeKey,
                    projectorMode,
                    highlightedTableId,
                  })
                )
                .join('')}
            </div>
          `
          : `
            <div class="surface-card stage-card" style="text-align:center; padding:32px;">
              <p style="font-weight:600; margin-bottom:4px;">Tidak ada meja yang sesuai filter saat ini.</p>
              <p class="muted-text" style="font-size:0.84rem;">Ubah filter status meja atau bersihkan kata kunci pencarian.</p>
            </div>
          `
      }
    </section>
  `;

  const leaderboardHtml = renderLiveLeaderboardPanel(t, round, {
    isJudgeView: Boolean(t.isJudgeView),
    deltasMap,
    wsStatus,
    lastUpdateLabel,
    searchQuery,
  });

  return `
    ${kpiHtml}
    <div class="td-dashboard-split">
      ${tablesColumnHtml}
      ${leaderboardHtml}
    </div>
  `;
}
