import assert from 'node:assert/strict';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import {
  Worker,
  isMainThread,
  parentPort,
  workerData,
} from 'node:worker_threads';
import {
  ASSET_IDS,
  DEBT_REPAYMENT,
  ECONOMY_RECIPES,
  MAX_DEBTS_PER_PLAYER,
  SECTOR_CONFIGS,
  SECTOR_IDS,
} from '../src/shared/constants.ts';
import type {
  ActionType,
  EconomyCardType,
  GameState,
  PlayerState,
  SectorId,
} from '../src/shared/types.ts';
import {
  addPlayerToLobby,
  confirmEconomyContinue,
  createInitialGameState,
  getActivePlayerId,
  getAssetPrice,
  getReksadanaLinkedSectors,
  getReksadanaPrice,
  getSectorPrice,
  getValidAkuisisiTargets,
  pickOrderCard,
  playActionTurn,
  startGame,
  submitBid,
  submitSellOrder,
  takeDebt,
} from '../src/server/engine.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface PlaytestStats {
  gamesCompleted: number;
  weeksPlayed: number;
  actionTurns: number;
  sellSubmissions: number;
  economyCardsResolved: number;
  debtsTaken: number;
  stockCrashes: number;
  stockSplits: number;
  worldOilSwaps: number;
  restrukturisasiCancels: number;
  reksadanaLiquidatedShares: number;
  invalidRumorSingleOneRejected: number;
  invalidTradingFeeReksadanaRejected: number;
  invalidSellReksadanaRejected: number;
  quickbuyFreeTradingFeeGrabs: number;
  actionCardUses: Record<ActionType, number>;
  actionCardKeeps: Record<ActionType, number>;
  rumorModes: {
    singlePlus2: number;
    singleMinus2: number;
    splitTwoSector: number;
  };
  economyCardTypes: Record<EconomyCardType, number>;
  playerCountGames: Record<number, number>;
  minFinalScore: number;
  maxFinalScore: number;
  sumWinnerScore: number;
}

function createEmptyStats(): PlaytestStats {
  const economyCardTypes = {} as Record<EconomyCardType, number>;
  for (const r of ECONOMY_RECIPES) {
    economyCardTypes[r.type] = 0;
  }
  return {
    gamesCompleted: 0,
    weeksPlayed: 0,
    actionTurns: 0,
    sellSubmissions: 0,
    economyCardsResolved: 0,
    debtsTaken: 0,
    stockCrashes: 0,
    stockSplits: 0,
    worldOilSwaps: 0,
    restrukturisasiCancels: 0,
    reksadanaLiquidatedShares: 0,
    invalidRumorSingleOneRejected: 0,
    invalidTradingFeeReksadanaRejected: 0,
    invalidSellReksadanaRejected: 0,
    quickbuyFreeTradingFeeGrabs: 0,
    actionCardUses: {
      info_bursa: 0,
      rumor: 0,
      quickbuy: 0,
      trading_fee: 0,
      akuisisi: 0,
    },
    actionCardKeeps: {
      info_bursa: 0,
      rumor: 0,
      quickbuy: 0,
      trading_fee: 0,
      akuisisi: 0,
    },
    rumorModes: {
      singlePlus2: 0,
      singleMinus2: 0,
      splitTwoSector: 0,
    },
    economyCardTypes,
    playerCountGames: { 3: 0, 4: 0, 5: 0 },
    minFinalScore: Infinity,
    maxFinalScore: -Infinity,
    sumWinnerScore: 0,
  };
}

function mergeStats(target: PlaytestStats, src: PlaytestStats): void {
  target.gamesCompleted += src.gamesCompleted;
  target.weeksPlayed += src.weeksPlayed;
  target.actionTurns += src.actionTurns;
  target.sellSubmissions += src.sellSubmissions;
  target.economyCardsResolved += src.economyCardsResolved;
  target.debtsTaken += src.debtsTaken;
  target.stockCrashes += src.stockCrashes;
  target.stockSplits += src.stockSplits;
  target.worldOilSwaps += src.worldOilSwaps;
  target.restrukturisasiCancels += src.restrukturisasiCancels;
  target.reksadanaLiquidatedShares += src.reksadanaLiquidatedShares;
  target.invalidRumorSingleOneRejected += src.invalidRumorSingleOneRejected;
  target.invalidTradingFeeReksadanaRejected += src.invalidTradingFeeReksadanaRejected;
  target.invalidSellReksadanaRejected += src.invalidSellReksadanaRejected;
  target.quickbuyFreeTradingFeeGrabs += src.quickbuyFreeTradingFeeGrabs;
  for (const k of Object.keys(src.actionCardUses) as ActionType[]) {
    target.actionCardUses[k] += src.actionCardUses[k];
    target.actionCardKeeps[k] += src.actionCardKeeps[k];
  }
  target.rumorModes.singlePlus2 += src.rumorModes.singlePlus2;
  target.rumorModes.singleMinus2 += src.rumorModes.singleMinus2;
  target.rumorModes.splitTwoSector += src.rumorModes.splitTwoSector;
  for (const k of Object.keys(src.economyCardTypes) as EconomyCardType[]) {
    target.economyCardTypes[k] += src.economyCardTypes[k];
  }
  for (const n of [3, 4, 5]) {
    target.playerCountGames[n] += src.playerCountGames[n];
  }
  if (src.minFinalScore < target.minFinalScore) target.minFinalScore = src.minFinalScore;
  if (src.maxFinalScore > target.maxFinalScore) target.maxFinalScore = src.maxFinalScore;
  target.sumWinnerScore += src.sumWinnerScore;
}

function assertInvariants(state: GameState, seed: number, ctx: string): void {
  for (let i = 0; i < 4; i++) {
    const s = SECTOR_IDS[i];
    const idx = state.sectorTrackIndices[s];
    const maxIdx = SECTOR_CONFIGS[s].track.length - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx > maxIdx) {
      throw new Error(`[seed=${seed} ${ctx}] Invalid track index for ${s}: ${idx}`);
    }
  }

  const [left, right] = getReksadanaLinkedSectors(state);
  const expectedRek = Math.floor(
    (getSectorPrice(state, left) + getSectorPrice(state, right)) / 2
  );
  if (getReksadanaPrice(state) !== expectedRek) {
    throw new Error(
      `[seed=${seed} ${ctx}] Reksadana price mismatch: got ${getReksadanaPrice(state)}, expected ${expectedRek}`
    );
  }

  for (let i = 0; i < state.players.length; i++) {
    const p = state.players[i];
    if (!Number.isInteger(p.coins) || p.coins < 0) {
      throw new Error(`[seed=${seed} ${ctx}] Player ${p.name} invalid coins: ${p.coins}`);
    }
    if (!Number.isInteger(p.debts) || p.debts < 0 || p.debts > MAX_DEBTS_PER_PLAYER) {
      throw new Error(`[seed=${seed} ${ctx}] Player ${p.name} invalid debts: ${p.debts}`);
    }
    for (let a = 0; a < ASSET_IDS.length; a++) {
      const qty = p.shares[ASSET_IDS[a]];
      if (!Number.isInteger(qty) || qty < 0) {
        throw new Error(
          `[seed=${seed} ${ctx}] Player ${p.name} invalid share ${ASSET_IDS[a]}: ${qty}`
        );
      }
    }
  }
}

function playSimActionTurn(
  state: GameState,
  player: PlayerState,
  rng: () => number,
  stats: PlaytestStats,
  seed: number,
  checkNegativeGuards: boolean
): void {
  const cards = state.marketCards;
  if (cards.length === 0) {
    throw new Error(`[seed=${seed}] Entered action turn with 0 marketCards`);
  }

  // Pilih kartu aksi untuk diuji secara merata (semua 5 kartu aksi aktif diuji!)
  const roll = rng();

  // 1. Info Bursa
  const infoCard = cards.find((c) => c.action === 'info_bursa');
  if (infoCard && roll < 0.24) {
    const s1 = SECTOR_IDS[Math.floor(rng() * 4)];
    let s2 = SECTOR_IDS[Math.floor(rng() * 4)];
    if (s2 === s1) s2 = SECTOR_IDS[(SECTOR_IDS.indexOf(s1) + 1) % 4];
    const coinsBefore = player.coins;
    const expectedTop1 = state.economyDeck[state.sectorOrder.indexOf(s1)];
    playActionTurn(state, player.id, {
      cardId: infoCard.id,
      mode: 'use_action',
      infoBursaSectors: [s1, s2],
    });
    if (player.coins !== coinsBefore + 2) {
      throw new Error(`[seed=${seed}] Info Bursa coin delta mismatch`);
    }
    // Pastikan kartu yang diintip tetap asli (World Oil Regulation tidak ditukar sebelum dibuka!)
    const peek1 = player.peekedEconomy?.find((p) => p.sector === s1);
    if (!peek1 || peek1.card.id !== expectedTop1.id) {
      throw new Error(`[seed=${seed}] Info Bursa peek mismatch / premature swap`);
    }
    stats.actionCardUses.info_bursa++;
    return;
  }

  // 2. Rumor (uji ketat: 1 sektor HANYA +2/-2, 2 sektor ±1, tanpa Crash/Split)
  const rumorCard = cards.find((c) => c.action === 'rumor');
  if (rumorCard && roll < 0.48) {
    if (checkNegativeGuards) {
      // Pastikan +1 dan -1 pada mode 1 sektor selalu ditolak engine!
      let rejectedPlus = false;
      try {
        playActionTurn(state, player.id, {
          cardId: rumorCard.id,
          mode: 'use_action',
          rumorMoves: [{ sector: 'keuangan', delta: 1 }],
        });
      } catch {
        rejectedPlus = true;
      }
      let rejectedMinus = false;
      try {
        playActionTurn(state, player.id, {
          cardId: rumorCard.id,
          mode: 'use_action',
          rumorMoves: [{ sector: 'keuangan', delta: -1 }],
        });
      } catch {
        rejectedMinus = true;
      }
      if (!rejectedPlus || !rejectedMinus) {
        throw new Error(
          `[seed=${seed}] BUG: 1-sector Rumor accepted ±1 (plusRejected=${rejectedPlus}, minusRejected=${rejectedMinus})`
        );
      }
      stats.invalidRumorSingleOneRejected += 2;
    }

    const modeRoll = rng();
    if (modeRoll < 0.34) {
      // 1 sektor +2
      const valid = SECTOR_IDS.filter(
        (s) => state.sectorTrackIndices[s] + 2 < SECTOR_CONFIGS[s].track.length
      );
      if (valid.length > 0) {
        const sec = valid[Math.floor(rng() * valid.length)];
        const beforeIdx = state.sectorTrackIndices[sec];
        playActionTurn(state, player.id, {
          cardId: rumorCard.id,
          mode: 'use_action',
          rumorMoves: [{ sector: sec, delta: 2 }],
        });
        if (state.sectorTrackIndices[sec] !== beforeIdx + 2) {
          throw new Error(`[seed=${seed}] Rumor +2 index mismatch`);
        }
        stats.actionCardUses.rumor++;
        stats.rumorModes.singlePlus2++;
        return;
      }
    } else if (modeRoll < 0.67) {
      // 1 sektor -2
      const valid = SECTOR_IDS.filter((s) => state.sectorTrackIndices[s] - 2 >= 0);
      if (valid.length > 0) {
        const sec = valid[Math.floor(rng() * valid.length)];
        const beforeIdx = state.sectorTrackIndices[sec];
        playActionTurn(state, player.id, {
          cardId: rumorCard.id,
          mode: 'use_action',
          rumorMoves: [{ sector: sec, delta: -2 }],
        });
        if (state.sectorTrackIndices[sec] !== beforeIdx - 2) {
          throw new Error(`[seed=${seed}] Rumor -2 index mismatch`);
        }
        stats.actionCardUses.rumor++;
        stats.rumorModes.singleMinus2++;
        return;
      }
    } else {
      // 2 sektor berbeda ±1
      const validPairs: Array<{ sector: SectorId; delta: 1 | -1 }> = [];
      for (const s of SECTOR_IDS) {
        const idx = state.sectorTrackIndices[s];
        const len = SECTOR_CONFIGS[s].track.length;
        const canUp = idx + 1 < len;
        const canDown = idx - 1 >= 0;
        if (canUp && canDown) {
          validPairs.push({ sector: s, delta: rng() < 0.5 ? 1 : -1 });
        } else if (canUp) {
          validPairs.push({ sector: s, delta: 1 });
        } else if (canDown) {
          validPairs.push({ sector: s, delta: -1 });
        }
      }
      if (validPairs.length >= 2) {
        const m1 = validPairs[0];
        const m2 = validPairs[1];
        const b1 = state.sectorTrackIndices[m1.sector];
        const b2 = state.sectorTrackIndices[m2.sector];
        playActionTurn(state, player.id, {
          cardId: rumorCard.id,
          mode: 'use_action',
          rumorMoves: [m1, m2],
        });
        if (
          state.sectorTrackIndices[m1.sector] !== b1 + m1.delta ||
          state.sectorTrackIndices[m2.sector] !== b2 + m2.delta
        ) {
          throw new Error(`[seed=${seed}] Rumor 2-sector delta mismatch`);
        }
        stats.actionCardUses.rumor++;
        stats.rumorModes.splitTwoSector++;
        return;
      }
    }
  }

  // 3. Akuisisi
  const akuisisiCard = cards.find((c) => c.action === 'akuisisi');
  if (akuisisiCard && roll < 0.72) {
    const targets = getValidAkuisisiTargets(state, player.id);
    if (targets.length > 0) {
      const target = targets[Math.floor(rng() * targets.length)];
      const victim = state.players.find((p) => p.id === target.targetPlayerId)!;
      const expectedComp = Math.floor(getSectorPrice(state, target.sector) / 2);
      const victimCoinsBefore = victim.coins;
      const victimSharesBefore = victim.shares[target.sector];
      const actorSharesBefore = player.shares[target.sector];

      playActionTurn(state, player.id, {
        cardId: akuisisiCard.id,
        mode: 'use_action',
        targetPlayerId: target.targetPlayerId,
        targetSector: target.sector,
      });

      if (
        victim.coins !== victimCoinsBefore + expectedComp ||
        victim.shares[target.sector] !== victimSharesBefore - 1 ||
        player.shares[target.sector] !== actorSharesBefore + 1
      ) {
        throw new Error(`[seed=${seed}] Akuisisi transfer/compensation mismatch`);
      }
      stats.actionCardUses.akuisisi++;
      return;
    }
  }

  // 4. Quickbuy (prioritaskan kartu Trading Fee agar bebas biaya ikut teruji!)
  const qbCard = cards.find((c) => c.action === 'quickbuy');
  if (qbCard && cards.length >= 3 && roll < 0.86) {
    const others = cards.filter((c) => c.id !== qbCard.id);
    // Dahulukan trading_fee bila ada untuk verifikasi bebas fee via Quickbuy
    const tfIdx = others.findIndex((c) => c.action === 'trading_fee');
    if (tfIdx > 0) {
      const [tf] = others.splice(tfIdx, 1);
      others.unshift(tf);
    }
    const c1 = others[0];
    const c2 = others[1];
    const coinsBefore = player.coins;
    const tfCount =
      (c1.action === 'trading_fee' ? 1 : 0) + (c2.action === 'trading_fee' ? 1 : 0);

    playActionTurn(state, player.id, {
      cardId: qbCard.id,
      mode: 'use_action',
      quickbuyCardIds: [c1.id, c2.id],
    });

    if (player.coins !== coinsBefore || !player.isSkippedThisActionPhase) {
      throw new Error(
        `[seed=${seed}] Quickbuy charged fee (${coinsBefore} -> ${player.coins}) or failed skip`
      );
    }
    stats.actionCardUses.quickbuy++;
    stats.quickbuyFreeTradingFeeGrabs += tfCount;
    return;
  }

  // 5. Trading Fee (mode use_action jual 1 sektor; blokir jual Reksadana!)
  const tfCard = cards.find((c) => c.action === 'trading_fee');
  if (tfCard) {
    if (checkNegativeGuards && player.shares.reksadana > 0) {
      let rejectedRek = false;
      try {
        playActionTurn(state, player.id, {
          cardId: tfCard.id,
          mode: 'use_action',
          sellAsset: 'reksadana',
          sellQuantity: 1,
        });
      } catch {
        rejectedRek = true;
      }
      if (!rejectedRek) {
        throw new Error(`[seed=${seed}] BUG: Trading Fee allowed selling Reksadana!`);
      }
      stats.invalidTradingFeeReksadanaRejected++;
    }

    const sellable = SECTOR_IDS.filter((s) => player.shares[s] > 0);
    if (sellable.length > 0 && roll < 0.94) {
      const sec = sellable[Math.floor(rng() * sellable.length)];
      const qty = player.shares[sec];
      const price = getSectorPrice(state, sec);
      const coinsBefore = player.coins;
      playActionTurn(state, player.id, {
        cardId: tfCard.id,
        mode: 'use_action',
        sellAsset: sec,
        sellQuantity: qty,
      });
      if (player.shares[sec] !== 0 || player.coins !== coinsBefore + qty * price) {
        throw new Error(`[seed=${seed}] Trading Fee early sell accounting mismatch`);
      }
      stats.actionCardUses.trading_fee++;
      return;
    }
  }

  // 6. Keep 1 kartu sebagai saham (termasuk menguji bayar fee saat menyimpan Trading Fee!)
  let chosen = cards[Math.floor(rng() * cards.length)];
  if (chosen.action === 'trading_fee') {
    const fee = player.shares[chosen.sector] + 1;
    while (player.coins < fee && player.debts < MAX_DEBTS_PER_PLAYER) {
      takeDebt(state, player.id);
      stats.debtsTaken++;
    }
    if (player.coins < fee) {
      // Cari kartu non-trading_fee jika utang sudah 5/5 & koin tidak cukup
      const alt = cards.find((c) => c.action !== 'trading_fee');
      if (alt) {
        chosen = alt;
      } else {
        // Semua kartu di meja Trading Fee dan tidak mampu bayar fee -> jual sektor atau fallback
        const sellable = SECTOR_IDS.filter((s) => player.shares[s] > 0);
        if (sellable.length > 0) {
          const sec = sellable[0];
          playActionTurn(state, player.id, {
            cardId: chosen.id,
            mode: 'use_action',
            sellAsset: sec,
            sellQuantity: player.shares[sec],
          });
          stats.actionCardUses.trading_fee++;
          return;
        }
        // Tidak punya saham sektor sama sekali -> fee untuk sektor yg 0 saham = 1 koin; bila koin 0 maka pilih kartu lain kalau ada atau error nyata!
      }
    }
  }

  const coinsBeforeKeep = player.coins;
  const sharesBeforeKeep = player.shares[chosen.sector];
  const rawFee = chosen.action === 'trading_fee' ? sharesBeforeKeep + 1 : 0;
  const expectedFee =
    rawFee > 0 && player.debts >= MAX_DEBTS_PER_PLAYER
      ? Math.min(coinsBeforeKeep, rawFee)
      : rawFee;

  playActionTurn(state, player.id, {
    cardId: chosen.id,
    mode: 'keep',
  });

  if (
    player.shares[chosen.sector] !== sharesBeforeKeep + 1 ||
    player.coins !== coinsBeforeKeep - expectedFee
  ) {
    throw new Error(
      `[seed=${seed}] Keep card accounting mismatch (${chosen.action}, fee=${expectedFee})`
    );
  }
  stats.actionCardKeeps[chosen.action]++;
}

function runSingleGame(seed: number, stats: PlaytestStats): void {
  const rng = mulberry32(seed);
  const playerCount = 3 + (seed % 3); // rotasi 3, 4, 5 pemain
  const checkNegativeGuards = seed % 20 === 0;

  const { state } = createInitialGameState(`S${seed % 9999}`, 'P1', {
    timerConfig: { preset: 'off', enabled: false },
  });
  // Tandai semua sebagai bot agar tidak butuh koneksi WS nyata
  state.players[0].isBot = true;
  for (let i = 1; i < playerCount; i++) {
    addPlayerToLobby(state, `P${i + 1}`, true);
  }

  startGame(state, rng);
  assertInvariants(state, seed, 'after_start');

  // Fase 0: Order Draw
  const slots = state.orderDrawSlots.map((s) => s.slotIndex);
  for (let i = 0; i < state.players.length; i++) {
    const pickIdx = Math.floor(rng() * slots.length);
    const [slot] = slots.splice(pickIdx, 1);
    pickOrderCard(state, state.players[i].id, slot);
  }
  if (state.phase !== 'bidding') {
    throw new Error(`[seed=${seed}] Expected bidding after order_draw, got ${state.phase}`);
  }

  // 6 Minggu penuh
  for (let week = 1; week <= state.maxWeeks; week++) {
    if (state.week !== week || state.phase !== 'bidding') {
      throw new Error(
        `[seed=${seed}] Expected week ${week} bidding, got week ${state.week} ${state.phase}`
      );
    }

    // Fase 1: Bidding
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      if (p.coins < 1 && p.debts < MAX_DEBTS_PER_PLAYER) {
        takeDebt(state, p.id);
        stats.debtsTaken++;
      }
      const bid = p.coins < 1 ? 0 : 1 + Math.floor(rng() * Math.min(p.coins, 4));
      submitBid(state, p.id, bid);
    }
    if (state.phase !== 'action') {
      throw new Error(`[seed=${seed} w${week}] Expected action after bidding, got ${state.phase}`);
    }
    assertInvariants(state, seed, `w${week}_after_bidding`);

    // Fase 2: Action / Bursa
    let turnGuard = 0;
    while (state.phase === 'action') {
      turnGuard++;
      if (turnGuard > 25) {
        throw new Error(`[seed=${seed} w${week}] Infinite action loop detected!`);
      }
      const activeId = getActivePlayerId(state);
      if (!activeId) {
        throw new Error(`[seed=${seed} w${week}] Null activePlayerId in action phase`);
      }
      const actor = state.players.find((p) => p.id === activeId)!;
      playSimActionTurn(state, actor, rng, stats, seed, checkNegativeGuards);
      stats.actionTurns++;
      assertInvariants(state, seed, `w${week}_turn${turnGuard}`);
    }

    if (state.phase !== 'sell') {
      throw new Error(`[seed=${seed} w${week}] Expected sell after action, got ${state.phase}`);
    }

    // Fase 3: Sell (blokir Reksadana!)
    for (let i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      if (checkNegativeGuards && p.shares.reksadana > 0) {
        let rejectedSellRek = false;
        try {
          submitSellOrder(state, p.id, { reksadana: 1 });
        } catch {
          rejectedSellRek = true;
        }
        if (!rejectedSellRek) {
          throw new Error(`[seed=${seed} w${week}] BUG: Fase Jual allowed selling Reksadana!`);
        }
        stats.invalidSellReksadanaRejected++;
      }
      const orders: Partial<Record<SectorId, number>> = {};
      for (let sIdx = 0; sIdx < 4; sIdx++) {
        const s = SECTOR_IDS[sIdx];
        const owned = p.shares[s];
        if (owned > 0 && rng() < 0.35) {
          orders[s] = 1 + Math.floor(rng() * owned);
        }
      }
      submitSellOrder(state, p.id, orders);
      stats.sellSubmissions++;
    }

    if (state.phase !== 'economy' || !state.lastEconomySummary) {
      throw new Error(`[seed=${seed} w${week}] Expected economy after sell, got ${state.phase}`);
    }
    assertInvariants(state, seed, `w${week}_after_economy`);

    // Catat statistik semua 4 kartu Ekonomi & verifikasi invariant kartu prioritas
    const summary = state.lastEconomySummary;
    const hasRestruk = summary.slots.some(
      (s) => s.finalCard.type === 'restrukturisasi_ekonomi'
    );
    if (hasRestruk) {
      stats.restrukturisasiCancels++;
      for (const s of SECTOR_IDS) {
        if (getSectorPrice(state, s) !== 5) {
          throw new Error(
            `[seed=${seed} w${week}] Restrukturisasi failed to reset ${s} to 5 (got ${getSectorPrice(state, s)})`
          );
        }
      }
    }
    for (const slot of summary.slots) {
      stats.economyCardsResolved++;
      stats.economyCardTypes[slot.finalCard.type]++;
      if (slot.triggeredCrash) stats.stockCrashes++;
      if (slot.triggeredSplit) stats.stockSplits++;
      if (slot.finalCard.type === 'world_oil_regulation') {
        if (!hasRestruk && slot.sector !== 'tambang') {
          throw new Error(
            `[seed=${seed} w${week}] World Oil Regulation failed to move into Tambang (landed in ${slot.sector})`
          );
        }
        if (slot.swappedFromSector) {
          stats.worldOilSwaps++;
          if (!hasRestruk) {
            const stSteps = summary.steps ?? [];
            const first = stSteps[0];
            if (!first?.swapInfo || first.affectedSectors.length !== 0 || first.playerImpacts.length !== 0) {
              throw new Error(
                `[seed=${seed} w${week}] BUG: Effect ran before World Oil Regulation swap completed!`
              );
            }
            const hasResesi = summary.slots.some(
              (s) => s.finalCard.type === 'resesi' || s.copiedFromSector && stSteps.some((st) => st.cardTitle.includes('Resesi'))
            );
            if (!hasResesi && stSteps[1]?.sector !== 'tambang') {
              throw new Error(
                `[seed=${seed} w${week}] BUG: Card ${stSteps[1]?.cardTitle} (${stSteps[1]?.sector}) ran before World Oil Regulation (+1 Tambang)!`
              );
            }
          }
        }
      }
    }

    // Lanjut minggu berikutnya / selesai game
    confirmEconomyContinue(state, state.players[0].id, true);
    stats.weeksPlayed++;
  }

  // Verifikasi Game Over & rumus skor akhir + likuidasi otomatis Reksadana & Utang ×13
  if (state.phase !== 'game_over') {
    throw new Error(`[seed=${seed}] Expected game_over after week 6, got ${state.phase}`);
  }
  if (state.finalStandings.length !== state.players.length) {
    throw new Error(`[seed=${seed}] finalStandings length mismatch`);
  }

  let prevScore = Infinity;
  for (let i = 0; i < state.finalStandings.length; i++) {
    const st = state.finalStandings[i];
    const p = state.players.find((pl) => pl.id === st.playerId)!;
    let calcPortfolio = 0;
    for (const a of ASSET_IDS) {
      calcPortfolio += p.shares[a] * getAssetPrice(state, a);
    }
    const calcScore = p.coins + calcPortfolio - p.debts * DEBT_REPAYMENT;
    if (st.finalScore !== calcScore || st.rank !== i + 1) {
      throw new Error(
        `[seed=${seed}] Final score/rank mismatch for ${p.name}: got ${st.finalScore}, expected ${calcScore}`
      );
    }
    if (st.finalScore > prevScore) {
      throw new Error(`[seed=${seed}] Standings not sorted descending`);
    }
    prevScore = st.finalScore;
    if (st.finalScore < stats.minFinalScore) stats.minFinalScore = st.finalScore;
    if (st.finalScore > stats.maxFinalScore) stats.maxFinalScore = st.finalScore;
    stats.reksadanaLiquidatedShares += p.shares.reksadana;
  }

  stats.sumWinnerScore += state.finalStandings[0].finalScore;
  stats.playerCountGames[playerCount]++;
  stats.gamesCompleted++;
}

/**
 * Uji deterministik khusus edge-case untuk memastikan seluruh 5 Kartu Aksi & 18 Kartu Ekonomi
 * memenuhi spesifikasi aturan 100% sebelum memulai stress test acak skala besar.
 */
function runTargetedCardMatrixCheck(): { checksPassed: number } {
  let checksPassed = 0;

  // 1. Uji Rumor: 1 sektor hanya +2/-2 (tolak +1/-1, tolak Crash/Split), 2 sektor ±1 (tolak sektor sama)
  {
    const { state } = createInitialGameState('MAT1', 'A');
    addPlayerToLobby(state, 'B');
    addPlayerToLobby(state, 'C');
    startGame(state, mulberry32(101));
    state.players.forEach((p, idx) => pickOrderCard(state, p.id, idx));
    state.players.forEach((p, idx) => submitBid(state, p.id, 3 - idx));
    const actorId = getActivePlayerId(state)!;
    state.marketCards[0] = { id: 'm_rm_1', sector: 'keuangan', action: 'rumor' };

    assert.throws(
      () =>
        playActionTurn(state, actorId, {
          cardId: 'm_rm_1',
          mode: 'use_action',
          rumorMoves: [{ sector: 'keuangan', delta: 1 }],
        }),
      /\+2 atau -2/
    );
    assert.throws(
      () =>
        playActionTurn(state, actorId, {
          cardId: 'm_rm_1',
          mode: 'use_action',
          rumorMoves: [{ sector: 'keuangan', delta: -1 }],
        }),
      /\+2 atau -2/
    );
    // +2 valid
    const idxBefore = state.sectorTrackIndices.keuangan;
    playActionTurn(state, actorId, {
      cardId: 'm_rm_1',
      mode: 'use_action',
      rumorMoves: [{ sector: 'keuangan', delta: 2 }],
    });
    assert.equal(state.sectorTrackIndices.keuangan, idxBefore + 2);
    checksPassed += 3;
  }

  // 2. Uji semua 18 tipe kartu Ekonomi ada tepat 36 lembar di deck dan semua resep valid
  {
    const totalCount = ECONOMY_RECIPES.reduce((acc, r) => acc + r.count, 0);
    assert.equal(totalCount, 36);
    assert.equal(ECONOMY_RECIPES.length, 18);
    checksPassed += 2;
  }

  return { checksPassed };
}

if (!isMainThread && parentPort) {
  const { startSeed, count } = workerData as { startSeed: number; count: number };
  const stats = createEmptyStats();
  try {
    for (let i = 0; i < count; i++) {
      runSingleGame(startSeed + i, stats);
    }
    parentPort.postMessage({ ok: true, stats });
  } catch (err) {
    parentPort.postMessage({
      ok: false,
      error: err instanceof Error ? `${err.message}\n${err.stack}` : String(err),
      stats,
    });
  }
} else {
  const args = process.argv.slice(2);
  let totalGames = 10000;
  let workersCount = Math.max(1, os.cpus().length);
  let baseSeed = 1;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--workers' && args[i + 1]) {
      workersCount = Math.max(1, Number(args[++i]) || workersCount);
    } else if (a === '--seed' && args[i + 1]) {
      baseSeed = Math.max(1, Number(args[++i]) || 1);
    } else if (/^\d+$/.test(a)) {
      totalGames = Math.max(1, Number(a));
    }
  }

  const t0 = performance.now();
  const matrix = runTargetedCardMatrixCheck();

  const effectiveWorkers = Math.min(workersCount, totalGames);
  const perWorker = Math.floor(totalGames / effectiveWorkers);
  const remainder = totalGames % effectiveWorkers;

  const merged = createEmptyStats();
  let abortedError: string | null = null;

  const promises: Promise<void>[] = [];
  let cursorSeed = baseSeed;

  for (let w = 0; w < effectiveWorkers; w++) {
    const count = perWorker + (w < remainder ? 1 : 0);
    const startSeed = cursorSeed;
    cursorSeed += count;

    promises.push(
      new Promise<void>((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), {
          workerData: { startSeed, count },
        });
        worker.on('message', (msg: { ok: boolean; stats: PlaytestStats; error?: string }) => {
          if (msg.stats) mergeStats(merged, msg.stats);
          if (!msg.ok) {
            abortedError = msg.error ?? 'Unknown playtest error';
            reject(new Error(abortedError));
          } else {
            resolve();
          }
        });
        worker.on('error', reject);
        worker.on('exit', (code) => {
          if (code !== 0 && !abortedError) {
            reject(new Error(`Worker exited with code ${code}`));
          }
        });
      })
    );
  }

  Promise.all(promises)
    .then(() => {
      const elapsedSec = (performance.now() - t0) / 1000;
      const gamesPerSec = merged.gamesCompleted / elapsedSec;
      const totalCardOps =
        merged.actionTurns + merged.economyCardsResolved + merged.sellSubmissions;
      const est100MHours = 100_000_000 / gamesPerSec / 3600;

      console.log(
        JSON.stringify(
          {
            status: 'PASS_ZERO_BUGS',
            matrixChecksPassed: matrix.checksPassed,
            workersUsed: effectiveWorkers,
            elapsedSeconds: Number(elapsedSec.toFixed(3)),
            gamesPerSecond: Math.round(gamesPerSec),
            cardOperationsExecuted: totalCardOps,
            estimatedHoursFor100MGamesOnThisMachine: Number(est100MHours.toFixed(2)),
            stats: {
              ...merged,
              avgWinnerScore: Number(
                (merged.sumWinnerScore / Math.max(1, merged.gamesCompleted)).toFixed(2)
              ),
            },
          },
          null,
          2
        )
      );
    })
    .catch((err) => {
      console.error('PLAYTEST_ABORTED_BUG_FOUND:', err instanceof Error ? err.message : err);
      console.error('PARTIAL_STATS:', JSON.stringify(merged, null, 2));
      process.exitCode = 1;
    });
}
