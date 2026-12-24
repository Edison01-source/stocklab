export const ASSET_COLORS = {
  keuangan: '#1D5B79',
  konsumer: '#B85D19',
  agrikultur: '#2A7B4B',
  tambang: '#7C4A2D',
  reksadana: '#4B5563',
};

export const ASSET_NAMES = {
  keuangan: 'Keuangan',
  konsumer: 'Konsumer',
  agrikultur: 'Agrikultur',
  tambang: 'Tambang',
  reksadana: 'Reksadana',
};

export const ASSET_SHORT = {
  keuangan: 'KEU',
  konsumer: 'KON',
  agrikultur: 'AGR',
  tambang: 'TMB',
  reksadana: 'RKS',
};

export const PHASE_LABELS = {
  lobby: 'Lobby Room',
  order_draw: 'Fase 0 · Pilih Kartu Urutan',
  bidding: 'Fase 1 · Bidding Rahasia',
  action: 'Fase 2 · Bursa & Kartu Aksi',
  sell: 'Fase 3 · Fase Jual (Pra-Ekonomi)',
  economy: 'Fase 4 · Kartu Ekonomi',
  game_over: 'Permainan Selesai',
};

export const ECO_COLOR_LABELS = {
  merah: 'Merah',
  hijau: 'Hijau',
  biru: 'Biru',
  ungu: 'Prioritas',
};

export const BOT_DIFFICULTY_LABELS = {
  easy: 'Mudah',
  medium: 'Sedang',
  hard: 'Sulit',
};

export const BOT_DIFFICULTY_DESCS = {
  easy: 'Santai & ramah pemula · bid hemat, jarang sabotase',
  medium: 'Seimbang & kompetitif · baca peluang bursa & intipan dasar',
  hard: 'Agresif & pro · kombo Info Bursa + Rumor + Akuisisi + kartu Ungu',
};

export const BOT_DIFFICULTY_TAG_CLASS = {
  easy: 'tag-emerald',
  medium: 'tag-blue',
  hard: 'tag-red',
};

export function getBotDifficultyLabel(difficulty) {
  return BOT_DIFFICULTY_LABELS[difficulty] ?? BOT_DIFFICULTY_LABELS.medium;
}

export function renderBotTagHtml(player, prefix = 'Bot · ') {
  if (!player?.isBot) return '';
  const diff = player.botDifficulty ?? 'medium';
  const label = getBotDifficultyLabel(diff);
  const cls = BOT_DIFFICULTY_TAG_CLASS[diff] ?? 'tag-blue';
  return `<span class="tag ${cls}" title="${esc(BOT_DIFFICULTY_DESCS[diff] ?? '')}">${esc(prefix)}${esc(label)}</span>`;
}

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getAssetPrice(state, asset) {
  if (asset === 'reksadana') return state.reksadanaPrice;
  return state.sectors[asset]?.price ?? 5;
}

export function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'toast-error' : type === 'success' ? 'toast-success' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s ease';
    setTimeout(() => el.remove(), 260);
  }, 3400);
}

export async function copyToClipboard(text, label = 'Link') {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast(`${label} berhasil disalin!`, 'success');
  } catch {
    showToast('Gagal menyalin otomatis. Salin secara manual.', 'error');
  }
}
