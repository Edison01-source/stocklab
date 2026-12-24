import type {
  ActionType,
  AssetId,
  BotDifficulty,
  EconomyCard,
  EconomyCardType,
  EconomyColor,
  MarketCard,
  SectorConfig,
  SectorId,
  TimerConfig,
  TimerPresetId,
} from './types.ts';

export const INITIAL_COINS = 15;
export const MAX_WEEKS = 6;
export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 5;
export const MAX_DEBTS_PER_PLAYER = 5;
export const DEBT_PRINCIPAL = 10;
export const DEBT_REPAYMENT = 13; // 10 + 30% bunga

export const TIMER_PRESET_META: Record<
  Exclude<TimerPresetId, 'custom'>,
  { label: string; badge: string; description: string; config: TimerConfig }
> = {
  standard: {
    label: 'Standar',
    badge: 'Rekomendasi',
    description: 'Seimbang untuk permainan kompetitif & lintas HP',
    config: {
      enabled: true,
      preset: 'standard',
      orderDrawSec: 10,
      biddingSec: 15,
      actionSec: 15,
      sellSec: 12,
      economySec: 20,
      economyReadLockSec: 5,
    },
  },
  blitz: {
    label: 'Blitz / Cepat',
    badge: '5/7/5/20 dtk',
    description: 'Tempo super cepat untuk lomba adu refleks',
    config: {
      enabled: true,
      preset: 'blitz',
      orderDrawSec: 10,
      biddingSec: 5,
      actionSec: 7,
      sellSec: 5,
      economySec: 20,
      economyReadLockSec: 5,
    },
  },
  relaxed: {
    label: 'Santai',
    badge: 'Pemula',
    description: 'Waktu leluasa untuk diskusi & belajar aturan',
    config: {
      enabled: true,
      preset: 'relaxed',
      orderDrawSec: 15,
      biddingSec: 25,
      actionSec: 25,
      sellSec: 20,
      economySec: 25,
      economyReadLockSec: 5,
    },
  },
  off: {
    label: 'Tanpa Timer',
    badge: 'Bebas',
    description: 'Tidak ada batas waktu per fase',
    config: {
      enabled: false,
      preset: 'off',
      orderDrawSec: 10,
      biddingSec: 15,
      actionSec: 15,
      sellSec: 12,
      economySec: 20,
      economyReadLockSec: 0,
    },
  },
};

export function cloneTimerPreset(
  preset: Exclude<TimerPresetId, 'custom'> = 'standard'
): TimerConfig {
  return { ...TIMER_PRESET_META[preset].config };
}

export const SECTOR_IDS: readonly SectorId[] = [
  'keuangan',
  'konsumer',
  'agrikultur',
  'tambang',
] as const;

export const ASSET_IDS: readonly AssetId[] = [
  'keuangan',
  'konsumer',
  'agrikultur',
  'tambang',
  'reksadana',
] as const;

export const SECTOR_CONFIGS: Record<SectorId, SectorConfig> = {
  keuangan: {
    id: 'keuangan',
    name: 'Keuangan',
    shortName: 'KEU',
    track: [1, 3, 4, 5, 6, 7, 9],
    startIndex: 3, // harga awal 5
    color: '#1D5B79',
    bgTint: '#EBF4F8',
  },
  konsumer: {
    id: 'konsumer',
    name: 'Konsumer',
    shortName: 'KON',
    track: [1, 2, 3, 4, 5, 6, 7, 8],
    startIndex: 4, // harga awal 5
    color: '#B85D19',
    bgTint: '#FBF2E8',
  },
  agrikultur: {
    id: 'agrikultur',
    name: 'Agrikultur',
    shortName: 'AGR',
    track: [1, 2, 4, 5, 6, 8, 9],
    startIndex: 3, // harga awal 5
    color: '#2A7B4B',
    bgTint: '#ECF7F0',
  },
  tambang: {
    id: 'tambang',
    name: 'Tambang',
    shortName: 'TMB',
    track: [2, 3, 5, 6, 8, 9],
    startIndex: 2, // harga awal 5
    color: '#7C4A2D',
    bgTint: '#F7EFEA',
  },
};

export const REKSADANA_CONFIG = {
  id: 'reksadana' as const,
  name: 'Reksadana',
  shortName: 'RKS',
  color: '#4B5563',
  bgTint: '#F2F4F6',
};

export const ACTION_METADATA: Record<
  ActionType,
  { title: string; shortDesc: string; fullDesc: string }
> = {
  info_bursa: {
    title: 'Info Bursa',
    shortDesc: '+2 Koin & pilih 2 sektor untuk intip kartu ekonominya',
    fullDesc:
      'Mendapat 2 koin dari bank dan memilih 2 sektor saham untuk mengintip kartu ekonomi minggu ini secara rahasia.',
  },
  rumor: {
    title: 'Rumor',
    shortDesc: '±2 poin di 1 sektor atau ±1 poin di 2 sektor (tanpa Crash/Split)',
    fullDesc:
      'Menggerakkan harga saham ±2 langkah pada 1 sektor ATAU masing-masing ±1 langkah pada 2 sektor berbeda (bukan Reksadana). Tidak dapat memicu Stock Crash atau Stock Split.',
  },
  quickbuy: {
    title: 'Quickbuy',
    shortDesc: 'Ambil & simpan 2 kartu lain (bebas fee); skip sisa giliran',
    fullDesc:
      'Buang kartu ini untuk langsung mengambil dan menyimpan 2 kartu lain di bursa sebagai saham tanpa mengaktifkan efek kartu aksi (kartu Trading Fee bebas biaya saat diambil lewat Quickbuy). Pemain di-skip dari sisa giliran pada Fase Bursa minggu ini.',
  },
  trading_fee: {
    title: 'Trading Fee',
    shortDesc: 'Jual 1 sektor sekarang; bila disimpan bayar 1 koin/saham',
    fullDesc:
      'Gunakan sebagai aksi untuk menjual saham 1 jenis sektor sebelum Fase Jual. Bila disimpan sebagai saham, wajib langsung membayar 1 koin untuk setiap saham sektor tersebut termasuk kartu ini.',
  },
  akuisisi: {
    title: 'Akuisisi',
    shortDesc: 'Ambil 1 saham lawan (harus ≥ saham lawan); bank beri kompensasi',
    fullDesc:
      'Ambil 1 kartu saham dari pemain lain (kecuali Reksadana). Kamu harus memiliki jumlah saham yang sama atau lebih banyak di sektor tersebut. Bank membayar kompensasi ⌊harga/2⌋ ke korban.',
  },
};

export const PLAYER_AVATAR_COLORS = [
  '#0F5C4D',
  '#B84A27',
  '#1E5AA8',
  '#8A6218',
  '#6E3B7B',
];

const SECTOR_ACTION_COUNTS: Record<ActionType, number> = {
  info_bursa: 4,
  quickbuy: 1,
  akuisisi: 2,
  rumor: 3,
  trading_fee: 2,
};

const REKSADANA_ACTION_COUNTS: Record<ActionType, number> = {
  info_bursa: 0,
  quickbuy: 4,
  akuisisi: 2,
  rumor: 2,
  trading_fee: 4,
};

const BASE_MARKET_DECK: readonly MarketCard[] = (() => {
  const deck: MarketCard[] = [];
  let seq = 1;

  for (const sector of SECTOR_IDS) {
    for (const [action, count] of Object.entries(SECTOR_ACTION_COUNTS) as Array<
      [ActionType, number]
    >) {
      for (let i = 0; i < count; i++) {
        deck.push(
          Object.freeze({
            id: `mkt_${seq++}_${sector}_${action}`,
            sector,
            action,
          })
        );
      }
    }
  }

  for (const [action, count] of Object.entries(REKSADANA_ACTION_COUNTS) as Array<
    [ActionType, number]
  >) {
    for (let i = 0; i < count; i++) {
      deck.push(
        Object.freeze({
          id: `mkt_${seq++}_reksadana_${action}`,
          sector: 'reksadana' as const,
          action,
        })
      );
    }
  }

  return Object.freeze(deck); // 4*12 + 12 = 60 kartu immutable
})();

export function createMarketDeck(): MarketCard[] {
  return BASE_MARKET_DECK.slice();
}

interface EconomyRecipe {
  color: EconomyColor;
  type: EconomyCardType;
  count: number;
  title: string;
  shortEffect: string;
  description: string;
}

export const ECONOMY_RECIPES: readonly EconomyRecipe[] = [
  // Merah (9)
  {
    color: 'merah',
    type: 'anjlok',
    count: 5,
    title: 'Anjlok',
    shortEffect: '-1 Poin',
    description: 'Harga saham sektor ini turun 1 langkah pada papan harga.',
  },
  {
    color: 'merah',
    type: 'terjun',
    count: 3,
    title: 'Terjun',
    shortEffect: '-2 Poin',
    description: 'Harga saham sektor ini turun 2 langkah pada papan harga.',
  },
  {
    color: 'merah',
    type: 'crash',
    count: 1,
    title: 'Crash',
    shortEffect: '-3 Poin',
    description: 'Harga saham sektor ini turun 3 langkah pada papan harga.',
  },
  // Hijau (9)
  {
    color: 'hijau',
    type: 'naik',
    count: 5,
    title: 'Naik',
    shortEffect: '+1 Poin',
    description: 'Harga saham sektor ini naik 1 langkah pada papan harga.',
  },
  {
    color: 'hijau',
    type: 'melaju',
    count: 3,
    title: 'Melaju',
    shortEffect: '+2 Poin',
    description: 'Harga saham sektor ini naik 2 langkah pada papan harga.',
  },
  {
    color: 'hijau',
    type: 'boom',
    count: 1,
    title: 'Boom',
    shortEffect: '+3 Poin',
    description: 'Harga saham sektor ini naik 3 langkah pada papan harga.',
  },
  // Biru (8)
  {
    color: 'biru',
    type: 'dividen',
    count: 5,
    title: 'Dividen',
    shortEffect: '+1 Koin/Saham',
    description: 'Pemilik saham sektor ini mendapat 1 koin dari bank untuk setiap lembar saham yang dimiliki.',
  },
  {
    color: 'biru',
    type: 'sideways',
    count: 3,
    title: 'Sideways',
    shortEffect: 'Tetap (0)',
    description: 'Harga saham sektor ini tidak bergerak.',
  },
  // Ungu — Prioritas (10)
  {
    color: 'ungu',
    type: 'merger',
    count: 1,
    title: 'Merger',
    shortEffect: 'Salin kartu kanan',
    description:
      'Mengikuti efek kartu ekonomi di sebelah kanannya. Jika berada paling kanan, mengikuti efek kartu di sebelah kirinya.',
  },
  {
    color: 'ungu',
    type: 'buyback',
    count: 1,
    title: 'Buyback',
    shortEffect: '+1 Poin & Jual Paksa',
    description:
      'Harga saham sektor ini naik 1 langkah, lalu seluruh saham sektor ini yang beredar dijual paksa ke bank pada harga barunya.',
  },
  {
    color: 'ungu',
    type: 'penerbitan_saham',
    count: 1,
    title: 'Penerbitan Saham Baru',
    shortEffect: '+1 Saham Pemilik',
    description:
      'Setiap pemain yang sudah memiliki saham sektor ini mendapatkan 1 lembar saham tambahan gratis.',
  },
  {
    color: 'ungu',
    type: 'extra_fee',
    count: 1,
    title: 'Extra Fee',
    shortEffect: 'Bayar 1 Koin/Saham',
    description:
      'Setiap pemain membayar 1 koin ke bank untuk setiap saham sektor ini yang dimiliki.',
  },
  {
    color: 'ungu',
    type: 'tax_amnesty',
    count: 1,
    title: 'Tax Amnesty',
    shortEffect: '+1 Poin & Hijau +1',
    description:
      'Saham sektor ini naik 1 langkah, dan setiap kartu Hijau pada minggu ini mendapat tambahan +1 langkah.',
  },
  {
    color: 'ungu',
    type: 'stimulus_ekonomi',
    count: 1,
    title: 'Stimulus Ekonomi',
    shortEffect: 'Akhir: <5 Naik +1',
    description:
      'Dijalankan setelah efek kartu ekonomi lainnya. Setiap sektor dengan harga di bawah harga awal (5) naik 1 langkah.',
  },
  {
    color: 'ungu',
    type: 'restrukturisasi_ekonomi',
    count: 1,
    title: 'Restrukturisasi Ekonomi',
    shortEffect: 'Batal Semua → Harga 5',
    description:
      'Membatalkan seluruh efek kartu ekonomi minggu ini dan mengembalikan semua sektor ke harga awal (5).',
  },
  {
    color: 'ungu',
    type: 'pajak_jalan',
    count: 1,
    title: 'Pajak Jalan',
    shortEffect: 'Bayar sesuai urutan',
    description:
      'Setiap pemain membayar ke bank sesuai urutan jalannya minggu ini (urutan 1 bayar 1 koin, urutan 2 bayar 2 koin, dst).',
  },
  {
    color: 'ungu',
    type: 'resesi',
    count: 1,
    title: 'Resesi',
    shortEffect: 'Awal: >5 Turun -1',
    description:
      'Dijalankan sebelum efek kartu ekonomi lainnya. Semua sektor dengan harga di atas harga awal (5) turun 1 langkah.',
  },
  {
    color: 'ungu',
    type: 'world_oil_regulation',
    count: 1,
    title: 'World Oil Regulation',
    shortEffect: 'Tukar Tambang & +1',
    description:
      'Tukar kartu ini dengan kartu ekonomi di sektor Tambang, lalu sektor Tambang naik 1 langkah.',
  },
];

const BASE_ECONOMY_DECK: readonly EconomyCard[] = (() => {
  const deck: EconomyCard[] = [];
  let seq = 1;
  for (const recipe of ECONOMY_RECIPES) {
    for (let i = 0; i < recipe.count; i++) {
      deck.push(
        Object.freeze({
          id: `eco_${seq++}_${recipe.type}`,
          color: recipe.color,
          type: recipe.type,
          title: recipe.title,
          shortEffect: recipe.shortEffect,
          description: recipe.description,
        })
      );
    }
  }
  return Object.freeze(deck); // 9 + 9 + 8 + 10 = 36 kartu immutable
})();

export function createEconomyDeck(): EconomyCard[] {
  return BASE_ECONOMY_DECK.slice();
}

export const BOT_DIFFICULTIES: readonly BotDifficulty[] = [
  'easy',
  'medium',
  'hard',
];

export const DEFAULT_BOT_DIFFICULTY: BotDifficulty = 'medium';

export const BOT_DIFFICULTY_META: Record<
  BotDifficulty,
  {
    id: BotDifficulty;
    label: string;
    shortLabel: string;
    tagline: string;
  }
> = {
  easy: {
    id: 'easy',
    label: 'Mudah (Santai)',
    shortLabel: 'Mudah',
    tagline: 'Ramah pemula · bid hemat, jarang sabotase & main santai',
  },
  medium: {
    id: 'medium',
    label: 'Sedang (Standar)',
    shortLabel: 'Sedang',
    tagline: 'Seimbang & kompetitif · baca peluang kartu bursa & intipan dasar',
  },
  hard: {
    id: 'hard',
    label: 'Sulit (Pro)',
    shortLabel: 'Sulit',
    tagline: 'Taktis & agresif · kombo Info Bursa + Rumor + Akuisisi + antisipasi kartu Ungu',
  },
};

export function normalizeBotDifficulty(raw: unknown): BotDifficulty {
  if (raw === 'easy' || raw === 'medium' || raw === 'hard') {
    return raw;
  }
  return DEFAULT_BOT_DIFFICULTY;
}

