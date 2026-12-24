import {
  BOT_DIFFICULTY_DESCS,
  BOT_DIFFICULTY_LABELS,
  copyToClipboard,
  esc,
  renderBotTagHtml,
} from './utils.js';

export function renderLobbyView(container, state, networkInfo, handlers, options = {}) {
  const me = state.me;
  const isHost = Boolean(me?.isHost || state.isHostViewer);
  const count = state.players.length;
  const canStart = count >= 3 && count <= 5;
  const selectedBotDiff = options.selectedBotDifficulty ?? 'medium';

  const baseLanUrls = networkInfo?.lanUrls ?? [];
  const currentOrigin = window.location.origin;
  const shareLinks = [];

  for (const url of baseLanUrls) {
    shareLinks.push({
      label: 'Wi-Fi / LAN (untuk HP teman)',
      url: `${url}/?room=${state.roomCode}`,
    });
  }
  const currentLink = `${currentOrigin}/?room=${state.roomCode}`;
  if (!shareLinks.some((item) => item.url === currentLink)) {
    shareLinks.push({
      label: 'Browser lokal (tab lain di perangkat ini)',
      url: currentLink,
    });
  }
  const spectatorOrigin = baseLanUrls[0] ?? currentOrigin;
  shareLinks.push({
    label: 'Link Penonton / Proyektor (koin tetap rahasia)',
    url: `${spectatorOrigin}/spectator?room=${state.roomCode}`,
  });

  const tc = state.timerConfig ?? {
    enabled: true,
    preset: 'standard',
    orderDrawSec: 10,
    biddingSec: 15,
    actionSec: 15,
    sellSec: 12,
    economySec: 20,
    economyReadLockSec: 5,
  };

  const presetLabels = {
    standard: 'Standar',
    blitz: 'Blitz / Cepat',
    relaxed: 'Santai',
    custom: 'Custom',
    off: 'Tanpa Timer',
  };

  const presetChoices = [
    {
      id: 'standard',
      title: 'Standar',
      sub: '15/15/12/20 dtk · Rekomendasi',
    },
    {
      id: 'blitz',
      title: 'Blitz / Cepat',
      sub: '5/7/5/20 dtk · Adu refleks',
    },
    {
      id: 'relaxed',
      title: 'Santai',
      sub: '25/25/20/25 dtk · Pemula',
    },
    {
      id: 'off',
      title: 'Tanpa Timer',
      sub: 'Waktu bebas tanpa countdown',
    },
  ];

  const timerSectionHtml = `
    <div class="lobby-timer-box">
      <div class="panel-title-row" style="margin-bottom:4px;">
        <h4 style="font-size:0.94rem;">Batas Waktu Per Fase (Timer)</h4>
        <span class="tag ${tc.enabled ? 'tag-emerald' : 'tag-gold'}">
          ${esc(presetLabels[tc.preset] ?? tc.preset)}
        </span>
      </div>
      ${
        isHost
          ? `
          <p class="muted-text" style="font-size:0.78rem;">
            Pilih preset cepat atau ubah angka detik di bawah secara custom. Waktu habis pada Fase Aksi otomatis menyimpan 1 kartu saham teraman di meja.
          </p>
          <div class="timer-preset-grid">
            ${presetChoices
              .map(
                (p) => `
                <button
                  type="button"
                  class="timer-preset-btn btn-timer-preset ${tc.preset === p.id ? 'selected' : ''}"
                  data-preset="${p.id}"
                >
                  <div style="font-weight:700; font-size:0.84rem;">${esc(p.title)}</div>
                  <div style="font-size:0.73rem; color:var(--ink-secondary);">${esc(p.sub)}</div>
                </button>
              `
              )
              .join('')}
          </div>
          ${
            tc.enabled
              ? `
              <div class="timer-inputs-grid">
                <div class="timer-field">
                  <label for="timer-order">Kartu Urutan (dtk)</label>
                  <input id="timer-order" class="input-timer-num" data-field="orderDrawSec" type="number" min="3" max="120" value="${tc.orderDrawSec}" />
                </div>
                <div class="timer-field">
                  <label for="timer-bidding">Bidding (dtk)</label>
                  <input id="timer-bidding" class="input-timer-num" data-field="biddingSec" type="number" min="3" max="120" value="${tc.biddingSec}" />
                </div>
                <div class="timer-field">
                  <label for="timer-action">Aksi / Giliran (dtk)</label>
                  <input id="timer-action" class="input-timer-num" data-field="actionSec" type="number" min="3" max="120" value="${tc.actionSec}" />
                </div>
                <div class="timer-field">
                  <label for="timer-sell">Fase Jual (dtk)</label>
                  <input id="timer-sell" class="input-timer-num" data-field="sellSec" type="number" min="3" max="120" value="${tc.sellSec}" />
                </div>
                <div class="timer-field">
                  <label for="timer-economy">Ekonomi (dtk)</label>
                  <input id="timer-economy" class="input-timer-num" data-field="economySec" type="number" min="5" max="120" value="${tc.economySec}" />
                </div>
                <div class="timer-field">
                  <label for="timer-econ-lock">Kunci Baca Eko. (dtk)</label>
                  <input id="timer-econ-lock" class="input-timer-num" data-field="economyReadLockSec" type="number" min="0" max="${Math.min(30, tc.economySec)}" value="${tc.economyReadLockSec}" />
                </div>
              </div>
            `
              : `
              <p class="muted-text" style="font-size:0.8rem; margin-top:8px;">
                Timer dinonaktifkan — pemain bebas mengambil keputusan tanpa batas detik.
              </p>
            `
          }
        `
          : tc.enabled
          ? `
          <div class="timer-summary-chips">
            <span class="tag">Urutan: ${tc.orderDrawSec} dtk</span>
            <span class="tag">Bidding: ${tc.biddingSec} dtk</span>
            <span class="tag">Aksi: ${tc.actionSec} dtk/giliran</span>
            <span class="tag">Jual: ${tc.sellSec} dtk</span>
            <span class="tag tag-purple">Ekonomi: ${tc.economySec} dtk (kunci baca ${tc.economyReadLockSec} dtk)</span>
          </div>
          <p class="muted-text" style="font-size:0.76rem; margin-top:6px;">
            Diatur oleh Host. Jika waktu habis: Bidding otomatis bid minimal, Aksi otomatis simpan 1 saham teraman, Jual otomatis tahan semua saham.
          </p>
        `
          : `
          <p class="muted-text" style="font-size:0.8rem; margin-top:4px;">
            Host memilih mode <strong>Tanpa Timer</strong> (waktu bebas).
          </p>
        `
      }
    </div>
  `;

  container.innerHTML = `
    <header class="entry-header">
      <div class="brand-lockup">
        <div class="brand-emblem">SL</div>
        <div>
          <h1 class="brand-title">LOBBY STOCKLAB</h1>
          <p class="brand-subtitle">Siapkan 3–5 pemain sebelum memulai 6 minggu bursa</p>
        </div>
      </div>
      <div class="topbar-actions">
        ${
          (state.spectatorCount ?? 0) > 0
            ? `<span class="tag tag-purple">Penonton: ${state.spectatorCount}</span>`
            : ''
        }
        <button id="btn-rules-lobby" class="btn btn-ghost" type="button">Panduan Aturan</button>
        <button id="btn-leave-lobby" class="btn btn-secondary" type="button">Keluar Room</button>
      </div>
    </header>

    <div class="lobby-grid">
      <section class="surface-card lobby-card">
        <div class="room-code-box">
          <div>
            <div class="room-code-label">Kode Room</div>
            <div class="room-code-value">${esc(state.roomCode)}</div>
          </div>
          <button id="btn-copy-code" class="btn btn-secondary btn-sm" type="button">
            Salin Kode
          </button>
        </div>

        <div class="lan-links-box">
          <h4>Ajak Teman di Wi-Fi yang Sama</h4>
          <p class="muted-text" style="margin-bottom: 10px; font-size: 0.82rem;">
            Buka alamat ini di browser HP/laptop lain yang satu jaringan Wi-Fi dengan laptop server:
          </p>
          ${shareLinks
            .map(
              (item, idx) => `
              <div class="lan-url-row">
                <div>
                  <div style="font-family: var(--font-body); font-size: 0.72rem; color: var(--ink-muted);">${esc(item.label)}</div>
                  <div>${esc(item.url)}</div>
                </div>
                <button class="btn btn-ghost btn-sm btn-copy-url" data-url="${esc(item.url)}" data-idx="${idx}" type="button">
                  Salin
                </button>
              </div>
            `
            )
            .join('')}
        </div>

        ${timerSectionHtml}

        <div class="muted-text" style="font-size: 0.84rem; margin-top: 12px;">
          <strong>Ringkasan Sesi:</strong> Modal awal <strong>15 koin</strong> (rahasia) ·
          <strong>6 Minggu</strong> · 4 Sektor diacak + Reksadana di tengah ·
          Urutan fase: <strong>Pilih Urutan → Buka Kartu → Bidding → Bursa → Jual → Ekonomi</strong>.
        </div>
      </section>

      <section class="surface-card lobby-card">
        <div class="panel-title-row">
          <h3>Daftar Pemain (${count}/5)</h3>
          <span class="tag ${canStart ? 'tag-emerald' : 'tag-gold'}">
            ${canStart ? 'Siap Dimulai' : `Butuh ${Math.max(0, 3 - count)} pemain lagi`}
          </span>
        </div>

        ${
          !state.hostIsPlaying
            ? `
            <div class="modal-section" style="background: var(--gold-soft); border-color: #d9b86c; margin-bottom:12px;">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
                <strong>Host &amp; Juri: ${esc(state.hostName)}</strong>
                <span class="tag tag-gold">${state.isHostViewer ? 'Kamu · Tidak Ikut Main' : 'Tidak Ikut Main'}</span>
              </div>
              <p class="muted-text" style="font-size:0.8rem; margin-top:4px;">
                Host tidak menempati kursi pemain. Seluruh 3–5 slot di bawah khusus untuk peserta lomba, dan saat game dimulai Host otomatis masuk ke Panel Juri Lomba.
              </p>
            </div>
          `
            : ''
        }

        <div class="roster-list">
          ${
            state.players.length === 0
              ? `<p class="muted-text" style="text-align:center; padding: 12px 0;">Belum ada peserta masuk. Bagikan kode room <strong>${esc(state.roomCode)}</strong> atau tambahkan Bot AI.</p>`
              : state.players
                  .map(
                    (p) => `
                    <div class="roster-item">
                      <div class="roster-player-info">
                        <span class="avatar-circle" style="background:${esc(p.avatarColor)}">
                          ${esc((p.name.replace(/^Bot\s+/i, '').slice(0, 1) || '?').toUpperCase())}
                        </span>
                        <div>
                          <div style="font-weight: 700;">
                            ${esc(p.name)}
                            ${p.id === me?.id ? '<span class="tag tag-emerald">Kamu</span>' : ''}
                          </div>
                          <div style="display:flex; gap:6px; margin-top:2px; flex-wrap:wrap;">
                            ${p.isHost ? '<span class="tag tag-gold">Host</span>' : ''}
                            ${p.isBot ? renderBotTagHtml(p) : ''}
                            ${!p.connected && !p.isBot ? '<span class="tag tag-red">Terputus</span>' : ''}
                          </div>
                        </div>
                      </div>
                      ${
                        isHost && !p.isHost
                          ? `
                          <div class="roster-actions-row">
                            ${
                              p.isBot
                                ? `
                                <select
                                  class="select-bot-diff"
                                  data-player-id="${esc(p.id)}"
                                  aria-label="Level kesulitan ${esc(p.name)}"
                                >
                                  <option value="easy" ${(p.botDifficulty ?? 'medium') === 'easy' ? 'selected' : ''}>Mudah</option>
                                  <option value="medium" ${(p.botDifficulty ?? 'medium') === 'medium' ? 'selected' : ''}>Sedang</option>
                                  <option value="hard" ${(p.botDifficulty ?? 'medium') === 'hard' ? 'selected' : ''}>Sulit</option>
                                </select>
                              `
                                : ''
                            }
                            <button class="btn btn-ghost btn-sm btn-remove-player" data-player-id="${esc(p.id)}" type="button">Hapus</button>
                          </div>
                        `
                          : ''
                      }
                    </div>
                  `
                  )
                  .join('')
          }
        </div>

        ${
          isHost
            ? `
            <div style="display:flex; flex-direction:column; gap:10px;">
              <div class="bot-add-box">
                <div class="bot-add-head">
                  <span style="font-size:0.8rem; font-weight:700;">Level Bot AI</span>
                  <div class="bot-diff-pills" role="group" aria-label="Pilih level kesulitan Bot AI">
                    ${['easy', 'medium', 'hard']
                      .map(
                        (lvl) => `
                        <button
                          type="button"
                          class="btn btn-xs ${selectedBotDiff === lvl ? 'btn-primary' : 'btn-ghost'} btn-select-bot-diff"
                          data-difficulty="${lvl}"
                        >
                          ${esc(BOT_DIFFICULTY_LABELS[lvl])}
                        </button>
                      `
                      )
                      .join('')}
                  </div>
                </div>
                <p class="muted-text" style="font-size:0.75rem; margin:0;">
                  ${esc(BOT_DIFFICULTY_DESCS[selectedBotDiff] ?? BOT_DIFFICULTY_DESCS.medium)}
                </p>
                <button
                  id="btn-add-bot"
                  class="btn btn-secondary btn-full"
                  type="button"
                  ${count >= 5 ? 'disabled' : ''}
                >
                  + Tambah Bot AI (${esc(BOT_DIFFICULTY_LABELS[selectedBotDiff] ?? 'Sedang')})
                </button>
              </div>
              <button
                id="btn-start-game"
                class="btn btn-primary btn-full"
                type="button"
                ${canStart ? '' : 'disabled'}
              >
                Mulai Permainan Stocklab (${count} Pemain)
              </button>
            </div>
          `
            : `
            <p class="muted-text" style="text-align:center; padding: 10px;">
              Menunggu Host memulai permainan...
            </p>
          `
        }
      </section>
    </div>
  `;

  container.querySelector('#btn-rules-lobby')?.addEventListener('click', handlers.onOpenRules);
  container.querySelector('#btn-leave-lobby')?.addEventListener('click', handlers.onLeaveRoom);
  container.querySelector('#btn-copy-code')?.addEventListener('click', () => {
    copyToClipboard(state.roomCode, 'Kode Room');
  });

  container.querySelectorAll('.btn-copy-url').forEach((btn) => {
    btn.addEventListener('click', () => {
      copyToClipboard(btn.getAttribute('data-url') ?? '', 'Link Room');
    });
  });

  container.querySelectorAll('.btn-timer-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.getAttribute('data-preset');
      if (preset && handlers.onUpdateTimerConfig) {
        handlers.onUpdateTimerConfig({ preset });
      }
    });
  });

  container.querySelectorAll('.input-timer-num').forEach((input) => {
    input.addEventListener('change', () => {
      if (!handlers.onUpdateTimerConfig) return;
      const nextCfg = {
        enabled: true,
        preset: 'custom',
        orderDrawSec: Number(container.querySelector('#timer-order')?.value ?? tc.orderDrawSec),
        biddingSec: Number(container.querySelector('#timer-bidding')?.value ?? tc.biddingSec),
        actionSec: Number(container.querySelector('#timer-action')?.value ?? tc.actionSec),
        sellSec: Number(container.querySelector('#timer-sell')?.value ?? tc.sellSec),
        economySec: Number(container.querySelector('#timer-economy')?.value ?? tc.economySec),
        economyReadLockSec: Number(
          container.querySelector('#timer-econ-lock')?.value ?? tc.economyReadLockSec
        ),
      };
      handlers.onUpdateTimerConfig(nextCfg);
    });
  });

  container.querySelectorAll('.btn-select-bot-diff').forEach((btn) => {
    btn.addEventListener('click', () => {
      const diff = btn.getAttribute('data-difficulty');
      if (diff && handlers.onSelectBotDifficulty) {
        handlers.onSelectBotDifficulty(diff);
      }
    });
  });

  container.querySelectorAll('.select-bot-diff').forEach((select) => {
    select.addEventListener('change', () => {
      const targetId = select.getAttribute('data-player-id');
      if (targetId && handlers.onUpdateBotDifficulty) {
        handlers.onUpdateBotDifficulty(targetId, select.value);
      }
    });
  });

  container.querySelectorAll('.btn-remove-player').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-player-id');
      if (targetId) handlers.onRemovePlayer(targetId);
    });
  });

  container.querySelector('#btn-add-bot')?.addEventListener('click', () => {
    handlers.onAddBot?.(selectedBotDiff);
  });
  container.querySelector('#btn-start-game')?.addEventListener('click', handlers.onStartGame);
}

export function renderRulesModal(container, metadata, activeTab, onChangeTab, onClose) {
  const tabs = [
    { id: 'flow', label: 'Alur & Aturan Inti' },
    { id: 'actions', label: '5 Kartu Aksi' },
    { id: 'economy', label: 'Kartu Ekonomi & Prioritas' },
    { id: 'tracks', label: 'Papan Harga Sektor' },
  ];

  let bodyHtml = '';

  if (activeTab === 'flow') {
    bodyHtml = `
      <div class="rules-grid rules-grid-2col">
        <div class="rule-box">
          <h4>1. Modal &amp; Utang</h4>
          <p>Modal awal <strong>15 koin</strong> (rahasia). Utang bisa diambil kapan saja maksimal <strong>5 kali</strong>: dapat +10 koin sekarang, ditagih <strong>13 koin</strong> (bunga 30%) di akhir game.</p>
        </div>
        <div class="rule-box">
          <h4>2. Urutan Tiap Minggu (6 Minggu)</h4>
          <p><strong>Awal Game:</strong> Pilih Kartu Urutan tertutup (1–N) untuk tie-breaker Minggu 1.<br/><strong>Tiap Minggu:</strong> Buka Kartu Bursa (2 × pemain) → Bidding (min 1 koin; seri → urutan sebelumnya lebih kecil) → Bursa/Aksi → Fase Jual → Fase Ekonomi.</p>
        </div>
        <div class="rule-box">
          <h4>3. Batas Waktu &amp; Auto-Timeout</h4>
          <p>Host dapat memilih preset <strong>Standar</strong>, <strong>Blitz (5/7/5/20 dtk)</strong>, <strong>Santai</strong>, <strong>Custom</strong>, atau <strong>Tanpa Timer</strong>. Jika waktu habis: Bidding otomatis bid minimal, Aksi otomatis simpan 1 kartu teraman, Jual menahan saham, dan Ekonomi otomatis lanjut (dengan kunci baca 5 detik awal).</p>
        </div>
        <div class="rule-box">
          <h4>4. Crash, Split &amp; Reksadana</h4>
          <p><strong>Stock Crash</strong> (melewati bawah papan): semua saham sektor itu ditarik bank tanpa kompensasi, harga kembali ke 5.<br/>
          <strong>Stock Split</strong> (melewati atas papan): semua saham sektor itu ×2, harga kembali ke 5.<br/>
          <strong>Reksadana</strong>: ⌊(Kiri + Kanan) / 2⌋ — tidak dapat dijual saat Fase Jual dan cair otomatis di akhir permainan.</p>
        </div>
      </div>
    `;
  } else if (activeTab === 'actions') {
    const actions = metadata?.actions ?? {};
    bodyHtml = `
      <div class="rules-grid">
        ${Object.entries(actions)
          .map(
            ([, info]) => `
            <div class="rule-box">
              <h4>${esc(info.title)}</h4>
              <p>${esc(info.fullDesc)}</p>
            </div>
          `
          )
          .join('')}
      </div>
    `;
  } else if (activeTab === 'economy') {
    const recipes = metadata?.economyRecipes ?? [];
    bodyHtml = `
      <p class="muted-text" style="margin-bottom: 10px;">
        <strong>Prioritas Eksekusi:</strong> Restrukturisasi (batalkan semua) → World Oil Regulation (tukar Tambang) → Resesi → Kartu Ungu Prioritas lain → Merah / Hijau / Biru → Stimulus Ekonomi (paling akhir).
      </p>
      <div class="rules-grid">
        ${recipes
          .map(
            (r) => `
            <div class="rule-box">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
                <h4>${esc(r.title)}</h4>
                <span class="tag tag-${r.color === 'merah' ? 'red' : r.color === 'hijau' ? 'emerald' : r.color === 'biru' ? 'blue' : 'purple'}">
                  ×${r.count}
                </span>
              </div>
              <p>${esc(r.description)}</p>
            </div>
          `
          )
          .join('')}
      </div>
    `;
  } else if (activeTab === 'tracks') {
    const sectors = metadata?.sectors ?? {};
    bodyHtml = `
      <div class="rules-grid rules-grid-2col">
        ${Object.values(sectors)
          .map(
            (s) => `
            <div class="rule-box">
              <h4 style="color:${esc(s.color)}">${esc(s.name)}</h4>
              <p style="font-family:var(--font-mono); font-weight:700; margin:6px 0;">
                ${s.track.join(' · ')}
              </p>
              <p class="muted-text" style="font-size:0.8rem;">
                Harga awal: <strong>5</strong>. 1 poin = 1 langkah pada papan di atas.
              </p>
            </div>
          `
          )
          .join('')}
      </div>
    `;
  }

  container.innerHTML = `
    <div class="modal-header">
      <div>
        <h2>Panduan Stocklab by Money Lab</h2>
        <p class="muted-text">Referensi cepat aturan, 5 kartu aksi, dan 36 kartu ekonomi</p>
      </div>
      <button id="btn-close-rules" class="btn btn-ghost btn-sm" type="button">Tutup</button>
    </div>

    <div class="rules-tabs">
      ${tabs
        .map(
          (t) => `
          <button
            type="button"
            class="btn btn-sm ${activeTab === t.id ? 'btn-primary' : 'btn-secondary'} btn-rules-tab"
            data-tab="${t.id}"
          >
            ${esc(t.label)}
          </button>
        `
        )
        .join('')}
    </div>

    <div>${bodyHtml}</div>
  `;

  container.querySelector('#btn-close-rules')?.addEventListener('click', onClose);
  container.querySelectorAll('.btn-rules-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      onChangeTab(btn.getAttribute('data-tab'));
    });
  });
}
