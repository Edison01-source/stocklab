import {
  ASSET_IDS,
  MAX_DEBTS_PER_PLAYER,
  SECTOR_CONFIGS,
  SECTOR_IDS,
} from '../shared/constants.ts';
import type {
  ActionPlayPayload,
  GameState,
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

function pickRandom<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function runBotPickOrderCard(state: GameState, bot: PlayerState): void {
  if (state.phase !== 'order_draw') return;
  const alreadyPicked = state.orderDrawSlots.some(
    (s) => s.pickedByPlayerId === bot.id
  );
  if (alreadyPicked) return;

  const available = state.orderDrawSlots.filter(
    (s) => s.pickedByPlayerId === null
  );
  if (available.length === 0) return;

  const chosen = pickRandom(available);
  pickOrderCard(state, bot.id, chosen.slotIndex);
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

  // Evaluasi kartu bursa yang sudah terbuka di meja sebelum bidding
  const hasHighValueAction = state.marketCards.some(
    (c) => c.action === 'info_bursa' || c.action === 'quickbuy'
  );
  const hasExpensiveShare = state.marketCards.some(
    (c) => getAssetPrice(state, c.sector) >= 7
  );
  const bonusAppetite = (hasHighValueAction ? 1 : 0) + (hasExpensiveShare ? 1 : 0);

  // Strategi bid realistis: 1–5 koin tergantung sisa modal, minggu, dan kartu terbuka
  const baseMax = state.week <= 2 ? 3 : 4;
  const maxComfort = Math.min(bot.coins, baseMax + bonusAppetite);
  const minBid = 1;
  const bid =
    maxComfort <= minBid
      ? minBid
      : minBid + Math.floor(Math.random() * (maxComfort - minBid + 1));

  submitBid(state, bot.id, Math.max(1, Math.min(bot.coins, bid)));
}

export function runBotActionTurn(state: GameState, bot: PlayerState): void {
  const cards = state.marketCards;
  if (cards.length === 0) return;

  // 1. Cek Info Bursa jika masih ada sektor yang belum diintip minggu ini
  const alreadyPeeked = new Set((bot.peekedEconomy ?? []).map((p) => p.sector));
  if (alreadyPeeked.size < 2) {
    const infoCard = cards.find((c) => c.action === 'info_bursa');
    if (infoCard && Math.random() < 0.72) {
      const prioritized = [...SECTOR_IDS].sort((a, b) => {
        const aUnseen = alreadyPeeked.has(a) ? 0 : 10;
        const bUnseen = alreadyPeeked.has(b) ? 0 : 10;
        return (
          bUnseen +
          bot.shares[b] * 3 +
          getSectorPrice(state, b) -
          (aUnseen + bot.shares[a] * 3 + getSectorPrice(state, a))
        );
      });
      playActionTurn(state, bot.id, {
        cardId: infoCard.id,
        mode: 'use_action',
        infoBursaSectors: [prioritized[0], prioritized[1]],
      });
      return;
    }
  }

  // 2. Cek Akuisisi jika ada target valid yang menguntungkan
  const akuisisiCard = cards.find((c) => c.action === 'akuisisi');
  if (akuisisiCard) {
    const validTargets = getValidAkuisisiTargets(state, bot.id);
    if (validTargets.length > 0 && Math.random() < 0.75) {
      validTargets.sort(
        (a, b) => getSectorPrice(state, b.sector) - getSectorPrice(state, a.sector)
      );
      const best = validTargets[0];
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
  const quickbuyCard = cards.find((c) => c.action === 'quickbuy');
  if (quickbuyCard && cards.length >= 3 && Math.random() < 0.45) {
    const others = cards
      .filter((c) => c.id !== quickbuyCard.id)
      .sort((a, b) => getAssetPrice(state, b.sector) - getAssetPrice(state, a.sector));
    playActionTurn(state, bot.id, {
      cardId: quickbuyCard.id,
      mode: 'use_action',
      quickbuyCardIds: [others[0].id, others[1].id],
    });
    return;
  }

  // 4. Cek Rumor (+2 di 1 sektor atau +1 di 2 sektor milik bot)
  const rumorCard = cards.find((c) => c.action === 'rumor');
  if (rumorCard && Math.random() < 0.55) {
    const ownedUp1 = SECTOR_IDS.filter(
      (s) =>
        bot.shares[s] > 0 &&
        state.sectorTrackIndices[s] + 1 < SECTOR_CONFIGS[s].track.length
    ).sort((a, b) => bot.shares[b] - bot.shares[a]);

    const bestUp2 = ownedUp1.find(
      (s) => state.sectorTrackIndices[s] + 2 < SECTOR_CONFIGS[s].track.length
    );

    if (ownedUp1.length >= 2 && Math.random() < 0.5) {
      playActionTurn(state, bot.id, {
        cardId: rumorCard.id,
        mode: 'use_action',
        rumorMoves: [
          { sector: ownedUp1[0], delta: 1 },
          { sector: ownedUp1[1], delta: 1 },
        ],
      });
      return;
    } else if (bestUp2) {
      playActionTurn(state, bot.id, {
        cardId: rumorCard.id,
        mode: 'use_action',
        rumorMoves: [{ sector: bestUp2, delta: 2 }],
      });
      return;
    } else if (ownedUp1.length > 0) {
      playActionTurn(state, bot.id, {
        cardId: rumorCard.id,
        mode: 'use_action',
        rumorMoves: [{ sector: ownedUp1[0], delta: 1 }],
      });
      return;
    }
  }

  // 5. Default: simpan kartu terbaik sebagai saham (hindari Trading Fee mahal kalau bisa)
  const badPeekedSectors = new Set<SectorId>();
  const goodPeekedSectors = new Set<SectorId>();
  if (bot.peekedEconomy) {
    for (const item of bot.peekedEconomy) {
      if (item.card.color === 'merah' || item.card.type === 'extra_fee') {
        badPeekedSectors.add(item.sector);
      } else if (
        item.card.color === 'hijau' ||
        item.card.type === 'dividen' ||
        item.card.type === 'penerbitan_saham'
      ) {
        goodPeekedSectors.add(item.sector);
      }
    }
  }

  const scored = cards.map((card) => {
    let score = getAssetPrice(state, card.sector);
    if (card.sector !== 'reksadana' && goodPeekedSectors.has(card.sector)) {
      score += 4;
    }
    if (card.sector !== 'reksadana' && badPeekedSectors.has(card.sector)) {
      score -= 4;
    }
    const fee =
      card.action === 'trading_fee' ? bot.shares[card.sector] + 1 : 0;
    score -= fee * 1.5;
    if (fee > bot.coins && bot.debts >= MAX_DEBTS_PER_PLAYER) {
      score -= 100;
    }
    return { card, fee, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const pick = scored[0];

  // Jika pick adalah Trading Fee yang terlalu mahal tapi bot punya saham sektor, pakai sebagai aksi jual
  if (pick.fee > bot.coins) {
    if (pick.card.action === 'trading_fee') {
      const sellable = SECTOR_IDS.filter((s) => bot.shares[s] > 0);
      if (sellable.length > 0) {
        const asset = pickRandom(sellable);
        const payload: ActionPlayPayload = {
          cardId: pick.card.id,
          mode: 'use_action',
          sellAsset: asset,
          sellQuantity: bot.shares[asset],
        };
        playActionTurn(state, bot.id, payload);
        return;
      }
    }
    while (pick.fee > bot.coins && bot.debts < MAX_DEBTS_PER_PLAYER) {
      takeDebt(state, bot.id);
    }
  }

  playActionTurn(state, bot.id, {
    cardId: pick.card.id,
    mode: 'keep',
  });
}

export function runBotSell(state: GameState, bot: PlayerState): void {
  if (state.phase !== 'sell' || bot.hasConfirmedSell) return;

  const orders: SellOrderPayload = {};
  const dangerSectors = new Set<SectorId>();

  if (bot.peekedEconomy) {
    for (const peek of bot.peekedEconomy) {
      if (peek.card.color === 'merah' || peek.card.type === 'extra_fee') {
        dangerSectors.add(peek.sector);
      }
    }
  }

  for (const asset of SECTOR_IDS) {
    const owned = bot.shares[asset];
    if (owned <= 0) continue;

    const price = getAssetPrice(state, asset);
    const isDanger = dangerSectors.has(asset);

    if (isDanger) {
      orders[asset] = owned;
    } else if (price >= 8) {
      // Ambil untung saat harga tinggi
      orders[asset] = owned;
    } else if (price >= 7 && bot.coins < 4 && state.week < state.maxWeeks) {
      // Jual sebagian buat modal bidding minggu depan
      orders[asset] = Math.max(1, Math.ceil(owned / 2));
    }
  }

  submitSellOrder(state, bot.id, orders);
}
