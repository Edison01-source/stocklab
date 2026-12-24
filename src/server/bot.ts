import {
  MAX_DEBTS_PER_PLAYER,
  SECTOR_CONFIGS,
  SECTOR_IDS,
} from '../shared/constants.ts';
import type {
  ActionPlayPayload,
  GameState,
  MarketCard,
  PlayerState,
  SectorId,
  SellOrderPayload,
} from '../shared/types.ts';
import {
  getAssetPrice,
  getSectorPrice,
  getValidAkuisisiTargets,
  pickOrderCard,
  playActionTurn,
  submitBid,
  submitSellOrder,
  takeDebt,
} from './engine.ts';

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

  // Evaluasi kartu bursa yang sudah terbuka di meja dalam 1 pass
  let hasHighValueAction = false;
  let hasExpensiveShare = false;
  for (let i = 0; i < state.marketCards.length; i++) {
    const c = state.marketCards[i];
    if (c.action === 'info_bursa' || c.action === 'quickbuy') {
      hasHighValueAction = true;
    }
    if (getAssetPrice(state, c.sector) >= 7) {
      hasExpensiveShare = true;
    }
    if (hasHighValueAction && hasExpensiveShare) break;
  }
  const bonusAppetite = (hasHighValueAction ? 1 : 0) + (hasExpensiveShare ? 1 : 0);

  // Strategi bid realistis: 1–5 koin tergantung sisa modal, minggu, dan kartu terbuka
  const baseMax = state.week <= 2 ? 3 : 4;
  const maxComfort = Math.min(bot.coins, baseMax + bonusAppetite);
  const bid =
    maxComfort <= 1
      ? 1
      : 1 + Math.floor(Math.random() * maxComfort);

  submitBid(state, bot.id, Math.max(1, Math.min(bot.coins, bid)));
}

export function runBotActionTurn(state: GameState, bot: PlayerState): void {
  const cards = state.marketCards;
  const cardLen = cards.length;
  if (cardLen === 0) return;

  // Temukan 1 kartu dari setiap tipe aksi dalam 1 pass
  let infoCard: MarketCard | null = null;
  let akuisisiCard: MarketCard | null = null;
  let quickbuyCard: MarketCard | null = null;
  let rumorCard: MarketCard | null = null;
  for (let i = 0; i < cardLen; i++) {
    const c = cards[i];
    if (!infoCard && c.action === 'info_bursa') infoCard = c;
    else if (!akuisisiCard && c.action === 'akuisisi') akuisisiCard = c;
    else if (!quickbuyCard && c.action === 'quickbuy') quickbuyCard = c;
    else if (!rumorCard && c.action === 'rumor') rumorCard = c;
  }

  // 1. Cek Info Bursa jika masih ada sektor yang belum diintip minggu ini
  const peeked = bot.peekedEconomy;
  const peekCount = peeked ? peeked.length : 0;
  if (infoCard && peekCount < 2 && Math.random() < 0.72) {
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
      const score = (seen ? 0 : 10) + bot.shares[s] * 3 + getSectorPrice(state, s);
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

    playActionTurn(state, bot.id, {
      cardId: infoCard.id,
      mode: 'use_action',
      infoBursaSectors: [best1, best2],
    });
    return;
  }

  // 2. Cek Akuisisi jika ada target valid yang menguntungkan
  if (akuisisiCard && Math.random() < 0.75) {
    const validTargets = getValidAkuisisiTargets(state, bot.id);
    if (validTargets.length > 0) {
      let best = validTargets[0];
      let bestPrice = getSectorPrice(state, best.sector);
      for (let i = 1; i < validTargets.length; i++) {
        const p = getSectorPrice(state, validTargets[i].sector);
        if (p > bestPrice) {
          best = validTargets[i];
          bestPrice = p;
        }
      }
      playActionTurn(state, bot.id, {
        cardId: akuisisiCard.id,
        mode: 'use_action',
        targetPlayerId: best.targetPlayerId,
        targetSector: best.sector,
      });
      return;
    }
  }

  // 3. Cek Quickbuy bila masih ada >= 2 kartu lain (kartu Trading Fee bebas biaya via Quickbuy!)
  if (quickbuyCard && cardLen >= 3 && Math.random() < 0.45) {
    let top1: MarketCard | null = null;
    let top1Price = -1;
    let top2: MarketCard | null = null;
    let top2Price = -1;
    for (let i = 0; i < cardLen; i++) {
      const c = cards[i];
      if (c.id === quickbuyCard.id) continue;
      const p = getAssetPrice(state, c.sector);
      if (p > top1Price) {
        top2 = top1;
        top2Price = top1Price;
        top1 = c;
        top1Price = p;
      } else if (p > top2Price) {
        top2 = c;
        top2Price = p;
      }
    }
    if (top1 && top2) {
      playActionTurn(state, bot.id, {
        cardId: quickbuyCard.id,
        mode: 'use_action',
        quickbuyCardIds: [top1.id, top2.id],
      });
      return;
    }
  }

  // 4. Cek Rumor (1 sektor ±2 poin ATAU 2 sektor berbeda ±1 poin — tanpa Crash/Split)
  if (rumorCard && Math.random() < 0.55) {
    let up1First: SectorId | null = null;
    let up1FirstShares = -1;
    let up1Second: SectorId | null = null;
    let up1SecondShares = -1;
    let bestUp2: SectorId | null = null;
    let bestUp2Shares = -1;
    let bestSabotageDown2: SectorId | null = null;
    let bestSabotageRivalShares = 0;

    for (let i = 0; i < 4; i++) {
      const s = SECTOR_IDS[i];
      const idx = state.sectorTrackIndices[s];
      const len = SECTOR_CONFIGS[s].track.length;
      const owned = bot.shares[s];

      if (owned > 0 && idx + 1 < len) {
        if (owned > up1FirstShares) {
          up1Second = up1First;
          up1SecondShares = up1FirstShares;
          up1First = s;
          up1FirstShares = owned;
        } else if (owned > up1SecondShares) {
          up1Second = s;
          up1SecondShares = owned;
        }
        if (idx + 2 < len && owned > bestUp2Shares) {
          bestUp2 = s;
          bestUp2Shares = owned;
        }
      } else if (owned === 0 && idx - 2 >= 0) {
        let rivalShares = 0;
        for (let p = 0; p < state.players.length; p++) {
          const pl = state.players[p];
          if (pl.id !== bot.id) rivalShares += pl.shares[s];
        }
        if (rivalShares > bestSabotageRivalShares) {
          bestSabotageRivalShares = rivalShares;
          bestSabotageDown2 = s;
        }
      }
    }

    if (up1First && up1Second && Math.random() < 0.5) {
      playActionTurn(state, bot.id, {
        cardId: rumorCard.id,
        mode: 'use_action',
        rumorMoves: [
          { sector: up1First, delta: 1 },
          { sector: up1Second, delta: 1 },
        ],
      });
      return;
    }
    if (bestUp2) {
      playActionTurn(state, bot.id, {
        cardId: rumorCard.id,
        mode: 'use_action',
        rumorMoves: [{ sector: bestUp2, delta: 2 }],
      });
      return;
    }
    if (bestSabotageDown2) {
      playActionTurn(state, bot.id, {
        cardId: rumorCard.id,
        mode: 'use_action',
        rumorMoves: [{ sector: bestSabotageDown2, delta: -2 }],
      });
      return;
    }
  }

  // 5. Default: pilih 1 kartu terbaik untuk disimpan (1 pass tanpa alokasi array)
  let bestCard = cards[0];
  let bestFee = 0;
  let bestScore = -1e9;

  for (let i = 0; i < cardLen; i++) {
    const card = cards[i];
    let score = getAssetPrice(state, card.sector);
    if (peeked && card.sector !== 'reksadana') {
      for (let k = 0; k < peekCount; k++) {
        const item = peeked[k];
        if (item.sector !== card.sector) continue;
        if (item.card.color === 'merah' || item.card.type === 'extra_fee') {
          score -= 4;
        } else if (
          item.card.color === 'hijau' ||
          item.card.type === 'dividen' ||
          item.card.type === 'penerbitan_saham'
        ) {
          score += 4;
        }
      }
    }
    const fee = card.action === 'trading_fee' ? bot.shares[card.sector] + 1 : 0;
    score -= fee * 1.5;
    if (fee > bot.coins && bot.debts >= MAX_DEBTS_PER_PLAYER) {
      score -= 100;
    }
    if (score > bestScore) {
      bestScore = score;
      bestCard = card;
      bestFee = fee;
    }
  }

  // Jika pick adalah Trading Fee yang terlalu mahal tapi bot punya saham sektor, pakai sebagai aksi jual
  if (bestFee > bot.coins) {
    if (bestCard.action === 'trading_fee') {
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
          cardId: bestCard.id,
          mode: 'use_action',
          sellAsset: bestSellSector,
          sellQuantity: bot.shares[bestSellSector],
        };
        playActionTurn(state, bot.id, payload);
        return;
      }
    }
    while (bestFee > bot.coins && bot.debts < MAX_DEBTS_PER_PLAYER) {
      takeDebt(state, bot.id);
    }
  }

  playActionTurn(state, bot.id, {
    cardId: bestCard.id,
    mode: 'keep',
  });
}

export function runBotSell(state: GameState, bot: PlayerState): void {
  if (state.phase !== 'sell' || bot.hasConfirmedSell) return;

  const orders: SellOrderPayload = {};
  const peeked = bot.peekedEconomy;
  const peekCount = peeked ? peeked.length : 0;

  for (let i = 0; i < 4; i++) {
    const asset = SECTOR_IDS[i];
    const owned = bot.shares[asset];
    if (owned <= 0) continue;

    let isDanger = false;
    if (peeked) {
      for (let k = 0; k < peekCount; k++) {
        const p = peeked[k];
        if (p.sector === asset && (p.card.color === 'merah' || p.card.type === 'extra_fee')) {
          isDanger = true;
          break;
        }
      }
    }

    const price = getSectorPrice(state, asset);
    if (isDanger || price >= 8) {
      orders[asset] = owned;
    } else if (price >= 7 && bot.coins < 4 && state.week < state.maxWeeks) {
      orders[asset] = Math.max(1, Math.ceil(owned / 2));
    }
  }

  submitSellOrder(state, bot.id, orders);
}
