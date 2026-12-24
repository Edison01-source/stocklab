import {
  DEFAULT_BOT_DIFFICULTY,
  MAX_DEBTS_PER_PLAYER,
  SECTOR_CONFIGS,
  SECTOR_IDS,
} from '../shared/constants.ts';
import type {
  ActionPlayPayload,
  AssetId,
  BotDifficulty,
  GameState,
  MarketCard,
  PeekedEconomyItem,
  PlayerState,
  RumorMove,
  SectorId,
  SellOrderPayload,
} from '../shared/types.ts';
import {
  getAssetPrice,
  getReksadanaPrice,
  getSectorPrice,
  getValidAkuisisiTargets,
  pickOrderCard,
  playActionTurn,
  submitBid,
  submitSellOrder,
  takeDebt,
} from './engine.ts';

function getDifficulty(bot: PlayerState): BotDifficulty {
  return bot.botDifficulty ?? DEFAULT_BOT_DIFFICULTY;
}

interface SectorForecast {
  known: boolean;
  currentPrice: number;
  expectedPrice: number;
  /** Nilai total 1 lembar saham jika ditahan melewati Fase Ekonomi (termasuk dividen/fee/split/crash) */
  holdValuePerShare: number;
  willCrash: boolean;
  willSplit: boolean;
  willBuyback: boolean;
  hasPenerbitan: boolean;
  isRestrukturisasi: boolean;
  isDanger: boolean;
  isPositive: boolean;
}

/**
 * Evaluasi proyeksi sektor SEPENUHNYA secara adil:
 * Hanya membaca kartu ekonomi yang SAH sudah diintip bot sendiri lewat Info Bursa (bot.peekedEconomy).
 * Tidak pernah menyentuh state.economyDeck ataupun data rahasia lawan.
 */
function evaluateSectorForecast(
  state: GameState,
  bot: PlayerState,
  sector: SectorId,
  useAdvancedPurple: boolean,
  overrideTrackIdx?: number
): SectorForecast {
  const cfg = SECTOR_CONFIGS[sector];
  const track = cfg.track;
  const idx =
    overrideTrackIdx !== undefined
      ? overrideTrackIdx
      : state.sectorTrackIndices[sector];
  const currentPrice = track[idx];
  const peeked = bot.peekedEconomy;

  if (!peeked || peeked.length === 0) {
    return {
      known: false,
      currentPrice,
      expectedPrice: currentPrice,
      holdValuePerShare: currentPrice,
      willCrash: false,
      willSplit: false,
      willBuyback: false,
      hasPenerbitan: false,
      isRestrukturisasi: false,
      isDanger: false,
      isPositive: false,
    };
  }

  let hasRestrukturisasi = false;
  let hasResesi = false;
  let hasStimulus = false;
  let hasTaxAmnesty = false;
  let hasWorldOil = false;
  let directItem: PeekedEconomyItem | null = null;

  for (let i = 0; i < peeked.length; i++) {
    const item = peeked[i];
    const t = item.card.type;
    if (t === 'restrukturisasi') hasRestrukturisasi = true;
    else if (t === 'resesi') hasResesi = true;
    else if (t === 'stimulus') hasStimulus = true;
    else if (t === 'tax_amnesty') hasTaxAmnesty = true;
    else if (t === 'world_oil_regulation') hasWorldOil = true;
    if (item.sector === sector) {
      directItem = item;
    }
  }

  // Restrukturisasi membatalkan seluruh efek ekonomi & mereset semua sektor ke harga awal (5)
  if (useAdvancedPurple && hasRestrukturisasi) {
    return {
      known: true,
      currentPrice,
      expectedPrice: 5,
      holdValuePerShare: 5,
      willCrash: false,
      willSplit: false,
      willBuyback: false,
      hasPenerbitan: false,
      isRestrukturisasi: true,
      isDanger: currentPrice > 5,
      isPositive: currentPrice < 5,
    };
  }

  let stepDelta = 0;
  let cashPerShare = 0;
  let willBuyback = false;
  let hasPenerbitan = false;
  let known = false;

  // Resesi (global) dijalankan sebelum kartu lain: sektor > harga awal turun -1
  if (useAdvancedPurple && hasResesi && idx > cfg.startIndex) {
    stepDelta -= 1;
    known = true;
  }

  // World Oil Regulation berpindah ke Tambang dan menaikkan Tambang +1
  if (useAdvancedPurple && hasWorldOil && sector === 'tambang') {
    stepDelta += 1;
    known = true;
  } else if (directItem) {
    const t = directItem.card.type;
    // Bila World Oil Regulation ada di sektor non-Tambang, ia akan bertukar dengan kartu Tambang (isi kartu baru belum diketahui)
    if (t !== 'world_oil_regulation') {
      known = true;
      switch (t) {
        case 'anjlok':
          stepDelta -= 1;
          break;
        case 'terjun':
          stepDelta -= 2;
          break;
        case 'crash':
          stepDelta -= 3;
          break;
        case 'naik':
          stepDelta += 1 + (useAdvancedPurple && hasTaxAmnesty ? 1 : 0);
          break;
        case 'melaju':
          stepDelta += 2 + (useAdvancedPurple && hasTaxAmnesty ? 1 : 0);
          break;
        case 'boom':
          stepDelta += 3 + (useAdvancedPurple && hasTaxAmnesty ? 1 : 0);
          break;
        case 'dividen':
          cashPerShare += 1;
          break;
        case 'extra_fee':
          cashPerShare -= 1;
          break;
        case 'buyback':
          stepDelta += 1;
          willBuyback = true;
          break;
        case 'tax_amnesty':
          stepDelta += 1;
          break;
        case 'penerbitan_saham':
          hasPenerbitan = true;
          break;
        default:
          break;
      }
    }
  }

  let nextIdx = idx + stepDelta;
  let willCrash = false;
  let willSplit = false;

  if (nextIdx < 0) {
    willCrash = true;
  } else if (nextIdx >= track.length) {
    willSplit = true;
  } else if (useAdvancedPurple && hasStimulus && nextIdx < cfg.startIndex) {
    nextIdx += 1;
    known = true;
  }

  let expectedPrice: number;
  let holdValuePerShare: number;

  if (willCrash) {
    expectedPrice = 5; // Papan reset ke 5, tapi semua saham ditarik bank!
    holdValuePerShare = 0;
  } else if (willSplit) {
    expectedPrice = 5; // Papan reset ke 5, tapi saham berlipat x2 (2 x 5 = 10 koin)!
    holdValuePerShare = 10 + cashPerShare;
  } else {
    expectedPrice = track[nextIdx];
    holdValuePerShare = expectedPrice + cashPerShare;
    if (hasPenerbitan) {
      const owned = Math.max(1, bot.shares[sector]);
      holdValuePerShare += expectedPrice / owned;
    }
  }

  const isDanger =
    willCrash ||
    (!willBuyback && !willSplit && holdValuePerShare <= currentPrice - 1);
  const isPositive =
    willSplit ||
    willBuyback ||
    hasPenerbitan ||
    holdValuePerShare >= currentPrice + 1;

  return {
    known,
    currentPrice,
    expectedPrice,
    holdValuePerShare,
    willCrash,
    willSplit,
    willBuyback,
    hasPenerbitan,
    isRestrukturisasi: false,
    isDanger,
    isPositive,
  };
}

function estimateAssetValue(
  state: GameState,
  bot: PlayerState,
  asset: AssetId,
  useAdvancedPurple: boolean
): number {
  if (asset === 'reksadana') {
    const left = state.sectorOrder[1];
    const right = state.sectorOrder[2];
    const fLeft = evaluateSectorForecast(state, bot, left, useAdvancedPurple);
    const fRight = evaluateSectorForecast(state, bot, right, useAdvancedPurple);
    const leftPrice = fLeft.known ? fLeft.expectedPrice : fLeft.currentPrice;
    const rightPrice = fRight.known ? fRight.expectedPrice : fRight.currentPrice;
    const projectedRks = Math.floor((leftPrice + rightPrice) / 2);
    // Reksadana tidak bisa dijual sebelum akhir game, jadi beri sedikit bobot stabilitas bila bukan minggu 6
    return state.week === state.maxWeeks ? projectedRks : projectedRks - 0.25;
  }

  const f = evaluateSectorForecast(state, bot, asset, useAdvancedPurple);
  return f.known ? f.holdValuePerShare : f.currentPrice;
}

/** Hitung estimasi nilai portofolio publik pemain lain (tanpa pernah membaca koin rahasia mereka!) */
function getPublicPortfolioValue(state: GameState, player: PlayerState): number {
  let total = 0;
  for (let i = 0; i < SECTOR_IDS.length; i++) {
    const s = SECTOR_IDS[i];
    total += player.shares[s] * getSectorPrice(state, s);
  }
  total += player.shares.reksadana * getReksadanaPrice(state);
  return total - player.debts * 3;
}

/** Hitung jumlah pemain yang belum di-skip pada Fase Aksi saat ini */
function countRemainingBotTurnsEstimate(state: GameState, bot: PlayerState): number {
  let activeCount = 0;
  for (let i = 0; i < state.players.length; i++) {
    if (!state.players[i].isSkippedThisActionPhase) activeCount++;
  }
  if (activeCount <= 0) return 1;
  // Jika sisa kartu di meja lebih sedikit atau sama dengan pemain aktif, ini hampir pasti giliran terakhir bot
  return state.marketCards.length <= activeCount + 1 ? 1 : 2;
}

export function runBotPickOrderCard(state: GameState, bot: PlayerState): void {
  if (state.phase !== 'order_draw') return;
  let availableCount = 0;
  let chosenSlot = -1;
  for (let i = 0; i < state.orderDrawSlots.length; i++) {
    const slot = state.orderDrawSlots[i];
    if (slot.pickedByPlayerId === bot.id) return;
    if (slot.pickedByPlayerId === null) {
      availableCount++;
      // Reservoir sampling (O(1) memory, seragam acak)
      if (Math.random() * availableCount < 1) {
        chosenSlot = slot.slotIndex;
      }
    }
  }
  if (chosenSlot !== -1) {
    pickOrderCard(state, bot.id, chosenSlot);
  }
}

export function runBotBid(state: GameState, bot: PlayerState): void {
  if (state.phase !== 'bidding' || bot.currentBid !== null) return;

  // Pastikan punya minimal 1 koin; ambil utang bila kehabisan koin
  if (bot.coins < 1 && bot.debts < MAX_DEBTS_PER_PLAYER) {
    takeDebt(state, bot.id);
  }

  if (bot.coins < 1) {
    submitBid(state, bot.id, 0);
    return;
  }

  const diff = getDifficulty(bot);
  const prevRank = Math.max(1, state.turnOrder.indexOf(bot.id) + 1);
  const cards = state.marketCards;

  // ==================== EASY (SANTAI / PEMULA) ====================
  if (diff === 'easy') {
    // Pemula cenderung hemat koin: mayoritas bid 1 koin, sesekali 2 koin jika banyak uang
    const maxEasy = bot.coins >= 8 ? 2 : 1;
    const bid = maxEasy === 2 && Math.random() < 0.35 ? 2 : 1;
    submitBid(state, bot.id, Math.max(1, Math.min(bot.coins, bid)));
    return;
  }

  // Analisis meja terbuka (100% informasi publik)
  let infoCount = 0;
  let quickbuyCount = 0;
  let akuisisiCount = 0;
  let bestCardPrice = 0;
  let secondCardPrice = 0;
  let priceSum = 0;
  let totalMyShares = 0;

  for (let i = 0; i < SECTOR_IDS.length; i++) {
    totalMyShares += bot.shares[SECTOR_IDS[i]];
  }
  totalMyShares += bot.shares.reksadana;

  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    if (c.action === 'info_bursa') infoCount++;
    else if (c.action === 'quickbuy') quickbuyCount++;
    else if (c.action === 'akuisisi') akuisisiCount++;
    const p = getAssetPrice(state, c.sector);
    priceSum += p;
    if (p > bestCardPrice) {
      secondCardPrice = bestCardPrice;
      bestCardPrice = p;
    } else if (p > secondCardPrice) {
      secondCardPrice = p;
    }
  }
  const avgPrice = cards.length > 0 ? priceSum / cards.length : 5;

  // ==================== MEDIUM (STANDAR / SEIMBANG) ====================
  if (diff === 'medium') {
    let target = 1;
    if (bestCardPrice >= 7) target += 1;
    if (infoCount > 0 || quickbuyCount > 0) target += 1;
    if (akuisisiCount > 0 && getValidAkuisisiTargets(state, bot.id).length > 0) {
      target += 1;
    }
    // Tiebreaker: urutan awal 1 lebih mudah menang seri, urutan belakang tambah sedikit
    if (prevRank === 1 && target > 1) target -= 1;
    else if (prevRank >= 4 && bot.coins >= 8 && Math.random() < 0.45) target += 1;

    // Jaga agar tidak boros jika koin mulai tipis
    const comfortCap =
      bot.coins <= 4 ? 1 : bot.coins <= 7 ? 2 : state.week === state.maxWeeks ? 3 : 4;
    const jitter = Math.random() < 0.35 ? 0 : Math.random() < 0.5 ? 1 : -1;
    const bid = Math.max(1, Math.min(bot.coins, comfortCap, target + jitter));
    submitBid(state, bot.id, bid);
    return;
  }

  // ==================== HARD (PRO / TAKTIS) ====================
  // Hitung keunggulan nilai jalan lebih dulu (marginal gain) secara realistis
  let tableUrgency = Math.max(0, bestCardPrice - avgPrice) * 0.55;

  if (infoCount > 0) {
    // Info Bursa bernilai sangat tinggi jika bot memegang saham (bisa menghindari Crash/memicu Split)
    tableUrgency += totalMyShares >= 2 ? 1.4 : 0.8;
  }
  if (quickbuyCount > 0 && cards.length >= 3 && bestCardPrice + secondCardPrice >= 11) {
    tableUrgency += 1.25;
  }
  if (akuisisiCount > 0) {
    const validAkuisisi = getValidAkuisisiTargets(state, bot.id);
    if (validAkuisisi.length > 0) {
      let maxTargetPrice = 0;
      for (let i = 0; i < validAkuisisi.length; i++) {
        const tp = getSectorPrice(state, validAkuisisi[i].sector);
        if (tp > maxTargetPrice) maxTargetPrice = tp;
      }
      if (maxTargetPrice >= 6) tableUrgency += 1.8;
      else if (maxTargetPrice >= 4) tableUrgency += 0.9;
    }
  }

  // Tiebreaker adjustment: rank #1 menang seri otomatis, jadi tak perlu buang koin berlebih
  if (prevRank === 1) tableUrgency -= 0.7;
  else if (prevRank === 2) tableUrgency -= 0.25;
  else if (prevRank >= 4) tableUrgency += 0.45;

  // Disiplin kas: jangan habiskan koin untuk bidding hingga terpaksa ambil utang 13 koin!
  const remainingWeeks = Math.max(1, state.maxWeeks - state.week + 1);
  const reserveFloor = remainingWeeks > 1 ? Math.min(4, remainingWeeks) : 0;
  const spendable = Math.max(1, bot.coins - reserveFloor);

  // Di Minggu 6, setiap koin tunai = +1 skor akhir langsung; hanya bid tinggi jika kartu benar-benar bernilai
  const weekMaxBid = state.week === state.maxWeeks ? 4 : 5;
  const rawBid = Math.round(1 + tableUrgency * 0.85);
  // Sedikit variasi kecil agar lawan manusia tidak bisa menebak angka pasti tiap minggu
  const subtleNoise = Math.random() < 0.22 ? 1 : Math.random() < 0.22 ? -1 : 0;

  const finalBid = Math.max(
    1,
    Math.min(bot.coins, spendable, weekMaxBid, rawBid + subtleNoise)
  );
  submitBid(state, bot.id, finalBid);
}

/** Pilih 2 sektor paling strategis untuk diintip lewat Info Bursa */
function pickInfoBursaSectors(
  state: GameState,
  bot: PlayerState,
  diff: BotDifficulty
): [SectorId, SectorId] {
  const peeked = bot.peekedEconomy;
  const peekCount = peeked ? peeked.length : 0;
  const linkedLeft = state.sectorOrder[1];
  const linkedRight = state.sectorOrder[2];
  const rksOwned = bot.shares.reksadana;

  let best1: SectorId = 'keuangan';
  let best1Score = -1e9;
  let best2: SectorId = 'konsumer';
  let best2Score = -1e9;

  for (let i = 0; i < 4; i++) {
    const s = SECTOR_IDS[i];
    let seen = false;
    if (peeked) {
      for (let k = 0; k < peekCount; k++) {
        if (peeked[k].sector === s) {
          seen = true;
          break;
        }
      }
    }

    let score = seen ? -50 : 20;
    if (diff === 'easy') {
      score += bot.shares[s] * 1.5 + Math.random() * 6;
    } else {
      const price = getSectorPrice(state, s);
      const trackIdx = state.sectorTrackIndices[s];
      const trackLen = SECTOR_CONFIGS[s].track.length;
      score += bot.shares[s] * 4 + price * 0.8;
      // Sektor terkait Reksadana sangat penting jika bot punya Reksadana
      if (rksOwned > 0 && (s === linkedLeft || s === linkedRight)) {
        score += rksOwned * 2.2;
      }
      if (diff === 'hard') {
        // Tambah bobot bila kartu sektor itu tersedia di bursa minggu ini atau dekat batas Crash/Split
        let onMarket = 0;
        for (let m = 0; m < state.marketCards.length; m++) {
          if (state.marketCards[m].sector === s) onMarket++;
        }
        score += onMarket * 1.6;
        if (trackIdx <= 1 || trackIdx >= trackLen - 2) {
          score += 2.5; // Sektor di tepi papan rawan Crash/Split -> info sangat mahal!
        }
      }
    }

    if (score > best1Score) {
      best2 = best1;
      best2Score = best1Score;
      best1 = s;
      best1Score = score;
    } else if (score > best2Score) {
      best2 = s;
      best2Score = score;
    }
  }

  return [best1, best2];
}

/** Evaluasi opsi kartu Rumor terbaik (termasuk kombo Split/Crash untuk Hard, dan tanpa sabotase untuk Easy) */
function findBestRumorMove(
  state: GameState,
  bot: PlayerState,
  diff: BotDifficulty
): { moves: RumorMove[]; ev: number } | null {
  const allowSabotage = diff !== 'easy';
  const usePurple = diff === 'hard';
  const rksOwned = bot.shares.reksadana;
  const linkedLeft = state.sectorOrder[1];
  const linkedRight = state.sectorOrder[2];
  const rksBefore = getReksadanaPrice(state);

  // Hitung total saham rival per sektor & bobot rival terkuat
  const rivalSharesBySector: Record<SectorId, number> = {
    keuangan: 0,
    konsumer: 0,
    agrikultur: 0,
    tambang: 0,
  };
  let topRivalId = '';
  let topRivalPortfolio = -1;
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id === bot.id) continue;
    const val = getPublicPortfolioValue(state, p);
    if (val > topRivalPortfolio) {
      topRivalPortfolio = val;
      topRivalId = p.id;
    }
  }
  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (p.id === bot.id) continue;
    const weight = diff === 'hard' && p.id === topRivalId ? 1.25 : 1;
    for (let sIdx = 0; sIdx < 4; sIdx++) {
      const s = SECTOR_IDS[sIdx];
      rivalSharesBySector[s] += p.shares[s] * weight;
    }
  }

  // Hitung nilai pergerakan `delta` pada 1 sektor
  const scoreSingleSectorShift = (sector: SectorId, delta: number): number => {
    const cfg = SECTOR_CONFIGS[sector];
    const idx = state.sectorTrackIndices[sector];
    const newIdx = idx + delta;
    if (newIdx < 0 || newIdx >= cfg.track.length) return -1e9;

    const oldPrice = cfg.track[idx];
    const newPrice = cfg.track[newIdx];
    const priceDiff = newPrice - oldPrice;
    const myOwned = bot.shares[sector];
    const rivalOwned = rivalSharesBySector[sector];

    // Easy tidak boleh sabotase ke bawah
    if (!allowSabotage && delta < 0) return -1e9;

    let ev = myOwned * priceDiff;

    // Dampak riak pada harga Reksadana milik bot
    if (rksOwned > 0 && (sector === linkedLeft || sector === linkedRight)) {
      const otherSector = sector === linkedLeft ? linkedRight : linkedLeft;
      const otherPrice = getSectorPrice(state, otherSector);
      const rksAfter = Math.floor((newPrice + otherPrice) / 2);
      ev += rksOwned * (rksAfter - rksBefore);
    }

    // Dampak sabotase terhadap rival
    const sabotageWeight = diff === 'hard' ? 0.55 : 0.35;
    if (allowSabotage && priceDiff < 0) {
      ev += rivalOwned * (-priceDiff) * sabotageWeight;
    } else if (priceDiff > 0) {
      // Sedikit penalti bila menaikkan saham yang juga dipegang banyak oleh rival
      ev -= rivalOwned * priceDiff * (diff === 'hard' ? 0.28 : 0.12);
    }

    // Kombo Intel Ekonomi (khusus Hard): apakah Rumor ini memicu Split milik sendiri atau Crash milik rival?
    if (diff === 'hard' && bot.peekedEconomy && bot.peekedEconomy.length > 0) {
      const forecastBefore = evaluateSectorForecast(state, bot, sector, usePurple);
      if (forecastBefore.known && !forecastBefore.isRestrukturisasi) {
        const forecastAfter = evaluateSectorForecast(
          state,
          bot,
          sector,
          usePurple,
          newIdx
        );

        if (!forecastBefore.willSplit && forecastAfter.willSplit && myOwned > 0) {
          // Memicu Stock Split x2 pada saham sendiri -> nilai ledakan!
          ev += myOwned * 5.5;
        }
        if (!forecastBefore.willCrash && forecastAfter.willCrash && rivalOwned > 0) {
          // Mendorong rival masuk Stock Crash (hangus total!)
          ev += rivalOwned * oldPrice * 0.65;
          if (myOwned > 0) ev -= myOwned * oldPrice * 1.1; // Jangan crash saham sendiri!
        }
        if (forecastBefore.willCrash && !forecastAfter.willCrash && myOwned > 0) {
          // Menyelamatkan saham sendiri dari Stock Crash!
          ev += myOwned * newPrice * 0.9;
        }
      }
    }

    return ev;
  };

  let bestMoves: RumorMove[] | null = null;
  let bestEv = 0;

  // Opsi A: 1 sektor ±2 langkah (aturan resmi: 1 sektor hanya +2 atau -2)
  const deltasSingle: Array<-2 | 2> = allowSabotage ? [2, -2] : [2];
  for (let i = 0; i < 4; i++) {
    const s = SECTOR_IDS[i];
    for (let d = 0; d < deltasSingle.length; d++) {
      const delta = deltasSingle[d];
      const ev = scoreSingleSectorShift(s, delta);
      if (ev > bestEv) {
        bestEv = ev;
        bestMoves = [{ sector: s, delta }];
      }
    }
  }

  // Opsi B: 2 sektor berbeda masing-masing ±1 langkah
  const deltasPair: Array<-1 | 1> = allowSabotage ? [1, -1] : [1];
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      const s1 = SECTOR_IDS[i];
      const s2 = SECTOR_IDS[j];
      for (let d1 = 0; d1 < deltasPair.length; d1++) {
        const ev1 = scoreSingleSectorShift(s1, deltasPair[d1]);
        if (ev1 < -1e8) continue;
        for (let d2 = 0; d2 < deltasPair.length; d2++) {
          const ev2 = scoreSingleSectorShift(s2, deltasPair[d2]);
          if (ev2 < -1e8) continue;
          const totalEv = ev1 + ev2;
          if (totalEv > bestEv) {
            bestEv = totalEv;
            bestMoves = [
              { sector: s1, delta: deltasPair[d1] },
              { sector: s2, delta: deltasPair[d2] },
            ];
          }
        }
      }
    }
  }

  return bestMoves && bestEv > 0 ? { moves: bestMoves, ev: bestEv } : null;
}

/** Hitung kartu terbaik untuk disimpan (keep) serta skor EV-nya */
function evaluateBestKeepCard(
  state: GameState,
  bot: PlayerState,
  diff: BotDifficulty
): { card: MarketCard; fee: number; score: number } {
  const cards = state.marketCards;
  const usePurple = diff === 'hard';
  const usePeek = diff !== 'easy' || Math.random() < 0.5;

  let bestCard = cards[0];
  let bestFee = 0;
  let bestScore = -1e9;

  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    let score = usePeek
      ? estimateAssetValue(state, bot, card.sector, usePurple)
      : getAssetPrice(state, card.sector);

    // Bonus taktis Hard: menabung saham di sektor dengan harga murah yang aman atau mendekati dominasi Akuisisi
    if (diff === 'hard' && card.sector !== 'reksadana') {
      const myNextQty = bot.shares[card.sector] + 1;
      // Apakah punya saham ini membuat bot bisa memakai Akuisisi pada target mahal?
      for (let p = 0; p < state.players.length; p++) {
        const rival = state.players[p];
        if (rival.id === bot.id) continue;
        const rQty = rival.shares[card.sector];
        if (rQty > 0 && myNextQty >= rQty && bot.shares[card.sector] < rQty) {
          score += 0.6;
          break;
        }
      }
    }

    if (diff === 'easy') {
      // Sedikit variasi kasual pada pemula agar tidak selalu optimal
      score += (Math.random() - 0.5) * 3.5;
    }

    const fee = card.action === 'trading_fee' ? bot.shares[card.sector] + 1 : 0;
    const feePenaltyMult = diff === 'hard' ? 1.15 : diff === 'medium' ? 1.35 : 1.5;
    score -= fee * feePenaltyMult;

    // Penalti keras jika biaya Trading Fee melebihi uang & utang mentok (ilegal / fatal)
    if (fee > bot.coins && bot.debts >= MAX_DEBTS_PER_PLAYER) {
      score -= 1000;
    } else if (fee > bot.coins) {
      // Harus ambil utang 13 koin untuk simpan Trading Fee -> rugi 3 koin bunga!
      score -= 4.5;
    }

    if (score > bestScore) {
      bestScore = score;
      bestCard = card;
      bestFee = fee;
    }
  }

  return { card: bestCard, fee: bestFee, score: bestScore };
}

/** Helper akhir untuk menyimpan kartu dengan pengaman biaya Trading Fee */
function executeSafeKeepOrFallbackSell(
  state: GameState,
  bot: PlayerState,
  card: MarketCard,
  fee: number
): void {
  if (fee > bot.coins) {
    if (card.action === 'trading_fee') {
      let bestSellSector: SectorId | null = null;
      let bestSellVal = 0;
      for (let i = 0; i < 4; i++) {
        const s = SECTOR_IDS[i];
        const qty = bot.shares[s];
        if (qty > 0) {
          const val = qty * getSectorPrice(state, s);
          if (val > bestSellVal) {
            bestSellVal = val;
            bestSellSector = s;
          }
        }
      }
      if (bestSellSector) {
        const payload: ActionPlayPayload = {
          cardId: card.id,
          mode: 'use_action',
          sellAsset: bestSellSector,
          sellQuantity: bot.shares[bestSellSector],
        };
        playActionTurn(state, bot.id, payload);
        return;
      }
    }
    while (fee > bot.coins && bot.debts < MAX_DEBTS_PER_PLAYER) {
      takeDebt(state, bot.id);
    }
  }

  playActionTurn(state, bot.id, {
    cardId: card.id,
    mode: 'keep',
  });
}

export function runBotActionTurn(state: GameState, bot: PlayerState): void {
  const cards = state.marketCards;
  const cardLen = cards.length;
  if (cardLen === 0) return;

  const diff = getDifficulty(bot);

  // Temukan 1 kartu dari setiap tipe aksi dalam 1 pass
  let infoCard: MarketCard | null = null;
  let akuisisiCard: MarketCard | null = null;
  let quickbuyCard: MarketCard | null = null;
  let rumorCard: MarketCard | null = null;
  let tradingFeeCard: MarketCard | null = null;

  for (let i = 0; i < cardLen; i++) {
    const c = cards[i];
    if (!infoCard && c.action === 'info_bursa') infoCard = c;
    else if (!akuisisiCard && c.action === 'akuisisi') akuisisiCard = c;
    else if (!quickbuyCard && c.action === 'quickbuy') quickbuyCard = c;
    else if (!rumorCard && c.action === 'rumor') rumorCard = c;
    else if (!tradingFeeCard && c.action === 'trading_fee') tradingFeeCard = c;
  }

  const bestKeep = evaluateBestKeepCard(state, bot, diff);
  const peeked = bot.peekedEconomy;
  const peekCount = peeked ? peeked.length : 0;

  // ==================== HARD (EV-OPTIMIZED PRO AI) ====================
  if (diff === 'hard') {
    let bestActionPayload: ActionPlayPayload | null = null;
    let bestActionEv = bestKeep.score;

    // A. Evaluasi Info Bursa (+2 koin + intip 2 sektor belum terlihat; bisa hingga 4 sektor!)
    if (infoCard) {
      const [s1, s2] = pickInfoBursaSectors(state, bot, 'hard');
      const seenSet = new Set((peeked ?? []).map((item) => item.sector));
      const newlySeen = (seenSet.has(s1) ? 0 : 1) + (seenSet.has(s2) ? 0 : 1);
      let myExposure = 0;
      if (!seenSet.has(s1)) myExposure += bot.shares[s1] + 0.6;
      if (!seenSet.has(s2)) myExposure += bot.shares[s2] + 0.6;
      const rksOwned = bot.shares.reksadana;
      if (rksOwned > 0) {
        if (!seenSet.has(state.sectorOrder[1]) && (s1 === state.sectorOrder[1] || s2 === state.sectorOrder[1])) {
          myExposure += rksOwned * 0.5;
        }
        if (!seenSet.has(state.sectorOrder[2]) && (s1 === state.sectorOrder[2] || s2 === state.sectorOrder[2])) {
          myExposure += rksOwned * 0.5;
        }
      }
      // +2 koin kas pasti + nilai informasi intel (sangat berharga jika punya saham atau uang tipis)
      const cashUrgency = bot.coins <= 4 ? 1.2 : 0;
      const infoEv =
        2 +
        cashUrgency +
        newlySeen * 1.45 +
        Math.min(5, myExposure * 0.9);

      if (infoEv > bestActionEv) {
        bestActionEv = infoEv;
        bestActionPayload = {
          cardId: infoCard.id,
          mode: 'use_action',
          infoBursaSectors: [s1, s2],
        };
      }
    }

    // B. Evaluasi Akuisisi (curi saham mahal dari lawan terkuat, hindari sektor yang akan Crash!)
    if (akuisisiCard) {
      const validTargets = getValidAkuisisiTargets(state, bot.id);
      if (validTargets.length > 0) {
        // Cari lawan dengan portofolio publik terbesar
        let maxRivalPort = -1;
        let leaderId = '';
        for (let i = 0; i < state.players.length; i++) {
          const p = state.players[i];
          if (p.id === bot.id) continue;
          const pv = getPublicPortfolioValue(state, p);
          if (pv > maxRivalPort) {
            maxRivalPort = pv;
            leaderId = p.id;
          }
        }

        let bestTarget = validTargets[0];
        let bestAkEv = -1e9;
        for (let i = 0; i < validTargets.length; i++) {
          const t = validTargets[i];
          const forecast = evaluateSectorForecast(state, bot, t.sector, true);
          if (forecast.willCrash) continue; // Jangan akuisisi saham yang akan hangus!
          const myGain = forecast.known ? forecast.holdValuePerShare : forecast.currentPrice;
          const compensation = Math.floor(forecast.currentPrice / 2);
          const rivalDamage = Math.max(0, myGain - compensation);
          const leaderBonus = t.targetPlayerId === leaderId ? 1.2 : 0.4;
          const ev = myGain + rivalDamage * 0.45 + leaderBonus;
          if (ev > bestAkEv) {
            bestAkEv = ev;
            bestTarget = t;
          }
        }

        if (bestAkEv > bestActionEv) {
          bestActionEv = bestAkEv;
          bestActionPayload = {
            cardId: akuisisiCard.id,
            mode: 'use_action',
            targetPlayerId: bestTarget.targetPlayerId,
            targetSector: bestTarget.sector,
          };
        }
      }
    }

    // C. Evaluasi Quickbuy (ambil 2 kartu terbaik BEBAS Trading Fee!)
    if (quickbuyCard && cardLen >= 3) {
      let top1: MarketCard | null = null;
      let top1Val = -1e9;
      let top2: MarketCard | null = null;
      let top2Val = -1e9;

      for (let i = 0; i < cardLen; i++) {
        const c = cards[i];
        if (c.id === quickbuyCard.id) continue;
        // Quickbuy membebaskan biaya Trading Fee -> nilai penuh + bonus bebas fee!
        let val = estimateAssetValue(state, bot, c.sector, true);
        if (c.action === 'trading_fee') {
          val += Math.min(2.5, (bot.shares[c.sector] + 1) * 0.35);
        }
        if (val > top1Val) {
          top2 = top1;
          top2Val = top1Val;
          top1 = c;
          top1Val = val;
        } else if (val > top2Val) {
          top2 = c;
          top2Val = val;
        }
      }

      if (top1 && top2) {
        const turnsLeft = countRemainingBotTurnsEstimate(state, bot);
        // Jika ini giliran terakhir bot, tidak ada opportunity cost skip!
        const skipOpportunityCost = turnsLeft <= 1 ? 0 : 4.2;
        const quickbuyEv = top1Val + top2Val - skipOpportunityCost;
        if (quickbuyEv > bestActionEv) {
          bestActionEv = quickbuyEv;
          bestActionPayload = {
            cardId: quickbuyCard.id,
            mode: 'use_action',
            quickbuyCardIds: [top1.id, top2.id],
          };
        }
      }
    }

    // D. Evaluasi Rumor (termasuk kombo Stock Split / Crash / Sabotase Rival / Reksadana)
    if (rumorCard) {
      const bestRumor = findBestRumorMove(state, bot, 'hard');
      if (bestRumor && bestRumor.ev > bestActionEv) {
        bestActionEv = bestRumor.ev;
        bestActionPayload = {
          cardId: rumorCard.id,
          mode: 'use_action',
          rumorMoves: bestRumor.moves,
        };
      }
    }

    // E. Evaluasi Trading Fee proaktif bila bot butuh kas cepat agar terhindar utang atau selamatkan saham mahal
    if (tradingFeeCard && bot.coins <= 2 && bestKeep.score < 4) {
      let bestSellSector: SectorId | null = null;
      let bestSellScore = 0;
      for (let i = 0; i < 4; i++) {
        const s = SECTOR_IDS[i];
        const qty = bot.shares[s];
        if (qty <= 0) continue;
        const f = evaluateSectorForecast(state, bot, s, true);
        if (f.willSplit || f.willBuyback) continue;
        const cashVal = qty * f.currentPrice;
        if (f.isDanger || f.currentPrice >= 7) {
          const score = cashVal * 0.45 + (f.willCrash ? qty * 5 : 0);
          if (score > bestSellScore) {
            bestSellScore = score;
            bestSellSector = s;
          }
        }
      }
      if (bestSellSector && bestSellScore > bestActionEv) {
        bestActionEv = bestSellScore;
        bestActionPayload = {
          cardId: tradingFeeCard.id,
          mode: 'use_action',
          sellAsset: bestSellSector,
          sellQuantity: bot.shares[bestSellSector],
        };
      }
    }

    if (bestActionPayload) {
      playActionTurn(state, bot.id, bestActionPayload);
      return;
    }

    executeSafeKeepOrFallbackSell(state, bot, bestKeep.card, bestKeep.fee);
    return;
  }

  // ==================== EASY & MEDIUM ====================
  const infoChance = diff === 'easy' ? 0.25 : 0.72;
  const maxPeeks = diff === 'easy' ? 1 : 2;
  if (
    infoCard &&
    peekCount < maxPeeks &&
    (diff === 'easy' || bestKeep.score < 8) &&
    Math.random() < infoChance
  ) {
    const [s1, s2] = pickInfoBursaSectors(state, bot, diff);
    playActionTurn(state, bot.id, {
      cardId: infoCard.id,
      mode: 'use_action',
      infoBursaSectors: [s1, s2],
    });
    return;
  }

  const akuisisiChance = diff === 'easy' ? 0.18 : 0.8;
  if (akuisisiCard && Math.random() < akuisisiChance) {
    const validTargets = getValidAkuisisiTargets(state, bot.id);
    if (validTargets.length > 0) {
      let best = validTargets[0];
      let bestVal = -1e9;
      for (let i = 0; i < validTargets.length; i++) {
        const t = validTargets[i];
        const f = evaluateSectorForecast(state, bot, t.sector, false);
        if (diff === 'medium' && f.willCrash) continue;
        const val =
          diff === 'medium' && f.known ? f.holdValuePerShare : f.currentPrice;
        if (val > bestVal) {
          bestVal = val;
          best = t;
        }
      }
      if (bestVal >= (diff === 'easy' ? 5 : Math.max(5, bestKeep.score - 1))) {
        playActionTurn(state, bot.id, {
          cardId: akuisisiCard.id,
          mode: 'use_action',
          targetPlayerId: best.targetPlayerId,
          targetSector: best.sector,
        });
        return;
      }
    }
  }

  const quickbuyChance = diff === 'easy' ? 0.2 : 0.68;
  if (quickbuyCard && cardLen >= 3 && Math.random() < quickbuyChance) {
    let top1: MarketCard | null = null;
    let top1Val = -1e9;
    let top2: MarketCard | null = null;
    let top2Val = -1e9;
    for (let i = 0; i < cardLen; i++) {
      const c = cards[i];
      if (c.id === quickbuyCard.id) continue;
      let val =
        diff === 'medium'
          ? estimateAssetValue(state, bot, c.sector, false)
          : getAssetPrice(state, c.sector);
      if (diff === 'medium' && c.action === 'trading_fee') {
        val += 1;
      }
      if (val > top1Val) {
        top2 = top1;
        top2Val = top1Val;
        top1 = c;
        top1Val = val;
      } else if (val > top2Val) {
        top2 = c;
        top2Val = val;
      }
    }
    if (
      top1 &&
      top2 &&
      (diff === 'easy' || top1Val + top2Val >= Math.max(10, bestKeep.score + 3.5))
    ) {
      playActionTurn(state, bot.id, {
        cardId: quickbuyCard.id,
        mode: 'use_action',
        quickbuyCardIds: [top1.id, top2.id],
      });
      return;
    }
  }

  const rumorChance = diff === 'easy' ? 0.25 : 0.62;
  if (rumorCard && Math.random() < rumorChance) {
    const bestRumor = findBestRumorMove(state, bot, diff);
    const minEv = diff === 'easy' ? 2 : Math.max(3, bestKeep.score - 1.5);
    if (bestRumor && bestRumor.ev >= minEv) {
      playActionTurn(state, bot.id, {
        cardId: rumorCard.id,
        mode: 'use_action',
        rumorMoves: bestRumor.moves,
      });
      return;
    }
  }

  executeSafeKeepOrFallbackSell(state, bot, bestKeep.card, bestKeep.fee);
}

export function runBotSell(state: GameState, bot: PlayerState): void {
  if (state.phase !== 'sell' || bot.hasConfirmedSell) return;

  const diff = getDifficulty(bot);
  const orders: SellOrderPayload = {};
  const isFinalWeek = state.week >= state.maxWeeks;

  // ==================== EASY (SANTAI / PEMULA) ====================
  if (diff === 'easy') {
    for (let i = 0; i < 4; i++) {
      const asset = SECTOR_IDS[i];
      const owned = bot.shares[asset];
      if (owned <= 0) continue;
      const price = getSectorPrice(state, asset);
      const forecast = evaluateSectorForecast(state, bot, asset, false);
      if (forecast.known && forecast.isDanger && Math.random() < 0.5) {
        orders[asset] = owned;
      } else if (price >= 8 && Math.random() < 0.75) {
        orders[asset] = owned;
      } else if (price >= 7 && bot.coins < 3 && !isFinalWeek) {
        orders[asset] = 1;
      }
    }
    submitSellOrder(state, bot.id, orders);
    return;
  }

  // ==================== MEDIUM & HARD ====================
  const usePurple = diff === 'hard';
  let projectedCash = bot.coins;

  for (let i = 0; i < 4; i++) {
    const asset = SECTOR_IDS[i];
    const owned = bot.shares[asset];
    if (owned <= 0) continue;

    const f = evaluateSectorForecast(state, bot, asset, usePurple);
    const price = f.currentPrice;

    if (f.known) {
      // 1. Wajib tahan jika akan Split atau Buyback (+1 lalu jual paksa otomatis di harga lebih tinggi!)
      if (f.willSplit || f.willBuyback) {
        continue;
      }
      // 2. Wajib jual 100% jika akan Stock Crash (hangus jadi 0) atau Restrukturisasi menurunkan harga > 5
      if (f.willCrash || (f.isRestrukturisasi && price > 5)) {
        orders[asset] = owned;
        projectedCash += owned * price;
        continue;
      }
      // 3. Jika ada Penerbitan Saham (+1 lembar gratis), tahan minimal 1 lembar (jual sisanya hanya jika rugi)
      if (f.hasPenerbitan) {
        if (f.expectedPrice < price && owned > 1) {
          orders[asset] = owned - 1;
          projectedCash += (owned - 1) * price;
        }
        continue;
      }
      // 4. Jika nilai tahan < harga jual saat ini -> jual penuh sebelum harga jatuh / kena Extra Fee!
      if (f.holdValuePerShare <= price - (diff === 'hard' ? 0.5 : 1)) {
        orders[asset] = owned;
        projectedCash += owned * price;
        continue;
      }
      // 5. Jika diketahui aman/positif -> tahan!
      continue;
    }

    // Tidak diintip -> pakai manajemen risiko harga & likuiditas
    if (diff === 'hard') {
      const idx = state.sectorTrackIndices[asset];
      const maxIdx = SECTOR_CONFIGS[asset].track.length - 1;
      // Harga mentok puncak papan: jual bila sudah sangat mahal (9) atau di Minggu 6 >= 8
      if (price >= 9 && idx === maxIdx) {
        // Di puncak papan ada peluang Split (kartu hijau) vs risiko turun (merah/resesi); amankan sebagian atau semua jika punya >1
        if (owned >= 2 && !isFinalWeek) {
          orders[asset] = owned - 1; // Sisakan 1 untuk lotre Stock Split!
          projectedCash += (owned - 1) * price;
        } else if (isFinalWeek) {
          orders[asset] = owned;
          projectedCash += owned * price;
        }
      } else if (price >= 8 && isFinalWeek) {
        orders[asset] = owned;
        projectedCash += owned * price;
      } else if (price >= 8 && !isFinalWeek && projectedCash < 5) {
        orders[asset] = Math.max(1, Math.ceil(owned / 2));
        projectedCash += orders[asset]! * price;
      }
    } else {
      // Medium
      if (price >= 8) {
        orders[asset] = owned;
        projectedCash += owned * price;
      } else if (price >= 7 && projectedCash < 4 && !isFinalWeek) {
        orders[asset] = Math.max(1, Math.ceil(owned / 2));
        projectedCash += orders[asset]! * price;
      }
    }
  }

  // Hard: pastikan punya kas minimal 3 koin untuk Bidding minggu depan tanpa perlu berutang 13 koin!
  if (diff === 'hard' && !isFinalWeek && projectedCash < 3) {
    let bestCashSector: SectorId | null = null;
    let bestCashPrice = 0;
    for (let i = 0; i < 4; i++) {
      const asset = SECTOR_IDS[i];
      const remaining = bot.shares[asset] - (orders[asset] ?? 0);
      if (remaining <= 0) continue;
      const f = evaluateSectorForecast(state, bot, asset, true);
      if (f.willSplit || f.willBuyback || f.hasPenerbitan) continue;
      if (f.currentPrice > bestCashPrice && f.currentPrice >= 5) {
        bestCashPrice = f.currentPrice;
        bestCashSector = asset;
      }
    }
    if (bestCashSector) {
      orders[bestCashSector] = (orders[bestCashSector] ?? 0) + 1;
    }
  }

  submitSellOrder(state, bot.id, orders);
}
