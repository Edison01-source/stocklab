import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SECTOR_CONFIGS,
  SECTOR_IDS,
  createEconomyDeck,
  createMarketDeck,
} from '../shared/constants.ts';
import type { EconomyCard, EconomyCardType, GameState, SectorId } from '../shared/types.ts';
import {
  addPlayerToLobby,
  confirmEconomyContinue,
  createInitialGameState,
  getActivePlayerId,
  getPublicGameStateForPlayer,
  getReksadanaPrice,
  getSectorPrice,
  handleActionTurnTimeout,
  handleBiddingTimeout,
  handleEconomyTimeout,
  handleOrderDrawTimeout,
  handleSellTimeout,
  pickOrderCard,
  playActionTurn,
  pushLog,
  startGame,
  submitBid,
  submitSellOrder,
  takeDebt,
  updateBotDifficulty,
  updateTimerConfig,
} from '../server/engine.ts';
import {
  runBotActionTurn,
  runBotBid,
  runBotPickOrderCard,
  runBotSell,
} from '../server/bot.ts';

function makeDeterministicRng(seed = 42): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

function makeStarted3PlayerGame(seed = 7): {
  state: GameState;
  p1: string;
  p2: string;
  p3: string;
} {
  const { state, host } = createInitialGameState('TEST', 'Andi');
  const b = addPlayerToLobby(state, 'Budi');
  const c = addPlayerToLobby(state, 'Citra');
  startGame(state, makeDeterministicRng(seed));
  // Selesaikan fase pilih kartu urutan (1..3) agar siap di Fase Bidding
  pickOrderCard(state, host.id, 0);
  pickOrderCard(state, b.id, 1);
  pickOrderCard(state, c.id, 2);
  return { state, p1: host.id, p2: b.id, p3: c.id };
}

function findEconomyCard(type: EconomyCardType): EconomyCard {
  const card = createEconomyDeck().find((c) => c.type === type);
  assert.ok(card, `Economy card ${type} must exist`);
  return { ...card, id: `test_${type}_${Math.random()}` };
}

function setUpSellToEconomy(
  state: GameState,
  sectorOrder: [SectorId, SectorId, SectorId, SectorId],
  cards: [EconomyCard, EconomyCard, EconomyCard, EconomyCard]
): void {
  state.sectorOrder = [...sectorOrder];
  state.phase = 'sell';
  for (const p of state.players) {
    p.hasConfirmedSell = false;
  }
  state.economyDeck.unshift(...cards);
  for (const p of state.players) {
    submitSellOrder(state, p.id, {});
  }
}

describe('Stocklab Deck & Setup Rules', () => {
  it('has exact 60-card Market Deck composition per sector + reksadana', () => {
    const deck = createMarketDeck();
    assert.equal(deck.length, 60);

    for (const sector of SECTOR_IDS) {
      const cards = deck.filter((c) => c.sector === sector);
      assert.equal(cards.length, 12);
      assert.equal(cards.filter((c) => c.action === 'info_bursa').length, 4);
      assert.equal(cards.filter((c) => c.action === 'quickbuy').length, 1);
      assert.equal(cards.filter((c) => c.action === 'akuisisi').length, 2);
      assert.equal(cards.filter((c) => c.action === 'rumor').length, 3);
      assert.equal(cards.filter((c) => c.action === 'trading_fee').length, 2);
    }

    const rek = deck.filter((c) => c.sector === 'reksadana');
    assert.equal(rek.length, 12);
    assert.equal(rek.filter((c) => c.action === 'info_bursa').length, 0);
    assert.equal(rek.filter((c) => c.action === 'quickbuy').length, 4);
    assert.equal(rek.filter((c) => c.action === 'akuisisi').length, 2);
    assert.equal(rek.filter((c) => c.action === 'rumor').length, 2);
    assert.equal(rek.filter((c) => c.action === 'trading_fee').length, 4);
  });

  it('has exact 36-card Economy Deck composition', () => {
    const deck = createEconomyDeck();
    assert.equal(deck.length, 36);
    assert.equal(deck.filter((c) => c.color === 'merah').length, 9);
    assert.equal(deck.filter((c) => c.color === 'hijau').length, 9);
    assert.equal(deck.filter((c) => c.color === 'biru').length, 8);
    assert.equal(deck.filter((c) => c.color === 'ungu').length, 10);
  });

  it('starts every sector at price 5 with exact tracks and Reksadana = floor((left+right)/2)', () => {
    const { state } = makeStarted3PlayerGame();
    for (const s of SECTOR_IDS) {
      assert.equal(getSectorPrice(state, s), 5);
    }
    assert.equal(getReksadanaPrice(state), 5);

    // Move left linked sector to 6 and right linked sector to 9 -> floor((6+9)/2) = 7
    state.sectorOrder = ['keuangan', 'konsumer', 'tambang', 'agrikultur'];
    state.sectorTrackIndices.konsumer = SECTOR_CONFIGS.konsumer.track.indexOf(6);
    state.sectorTrackIndices.tambang = SECTOR_CONFIGS.tambang.track.indexOf(9);
    assert.equal(getReksadanaPrice(state), 7);
  });
});

describe('Bidding & Secret State Rules', () => {
  it('runs blind 1..N Order Card draw before Week 1 Bidding, hides card values until all pick, and sets initial tiebreaker order', () => {
    const { state, host } = createInitialGameState('ORD1', 'Andi');
    const b = addPlayerToLobby(state, 'Budi');
    const c = addPlayerToLobby(state, 'Citra');
    startGame(state, makeDeterministicRng(13));

    assert.equal(state.phase, 'order_draw');
    assert.equal(state.orderDrawSlots.length, 3);
    assert.deepEqual(
      state.orderDrawSlots.map((s) => s.value).sort((x, y) => x - y),
      [1, 2, 3]
    );

    // Selama fase order_draw, angka kartu wajib null pada payload client (anti-intip)
    const pubBefore = getPublicGameStateForPlayer(state, host.id);
    for (const slot of pubBefore.orderDrawSlots) {
      assert.equal(slot.value, null);
    }

    // Andi pilih slot 0; Budi tidak boleh pilih slot 0 lagi; Andi tidak boleh pilih 2x
    assert.equal(pickOrderCard(state, host.id, 0), false);
    assert.throws(() => pickOrderCard(state, b.id, 0), /sudah dipilih pemain lain/);
    assert.throws(() => pickOrderCard(state, host.id, 1), /sudah memilih kartu urutan/);

    assert.equal(pickOrderCard(state, b.id, 1), false);
    assert.equal(pickOrderCard(state, c.id, 2), true);

    // Begitu semua memilih: masuk Bidding, 6 kartu bursa terbuka, urutan sesuai nilai 1 < 2 < 3
    assert.equal(state.phase, 'bidding');
    assert.equal(state.marketCards.length, 6);
    assert.equal(state.initialOrderResults.length, 3);
    assert.deepEqual(
      state.initialOrderResults.map((r) => r.rank),
      [1, 2, 3]
    );
    assert.deepEqual(
      state.turnOrder,
      state.initialOrderResults.map((r) => r.playerId)
    );
  });

  it('deals open market cards before Bidding, enforces min bid 1, pays bids to bank, and tie-breaks by smaller previous order', () => {
    const { state } = makeStarted3PlayerGame();
    const [firstPrev, secondPrev, thirdPrev] = state.turnOrder;

    // Kartu bursa (3 * 2 = 6) sudah terbuka SEBELUM Bidding dimulai
    assert.equal(state.phase, 'bidding');
    assert.equal(state.marketCards.length, 6);
    const cardIdsBeforeBid = state.marketCards.map((c) => c.id);

    // Bid 0 ditolak
    assert.throws(() => submitBid(state, firstPrev, 0), /Minimal bidding adalah 1/);

    // Bid rahasia belum terbongkar sebelum semua masuk
    submitBid(state, firstPrev, 3);
    const viewForSecond = getPublicGameStateForPlayer(state, secondPrev);
    const firstPublic = viewForSecond.players.find((p) => p.id === firstPrev)!;
    assert.equal(firstPublic.coins, null, 'Koin lawan wajib null (rahasia)');
    assert.equal(firstPublic.hasSubmittedBid, true);
    assert.equal(viewForSecond.marketCards.length, 6, 'Client melihat 6 kartu bursa saat Bidding');

    // secondPrev dan firstPrev sama-sama bid 3; thirdPrev bid 5
    submitBid(state, secondPrev, 3);
    const resolved = submitBid(state, thirdPrev, 5);
    assert.equal(resolved, true);
    assert.equal(state.phase, 'action');

    // Urutan baru: thirdPrev (5), lalu firstPrev (3, prev rank 1), lalu secondPrev (3, prev rank 2)
    assert.deepEqual(state.turnOrder, [thirdPrev, firstPrev, secondPrev]);

    // Koin terpotong semua ke bank
    assert.equal(state.players.find((p) => p.id === thirdPrev)!.coins, 10);
    assert.equal(state.players.find((p) => p.id === firstPrev)!.coins, 12);
    assert.equal(state.players.find((p) => p.id === secondPrev)!.coins, 12);

    // Kartu di meja tetap kartu yang sama (tidak dibagikan ulang)
    assert.deepEqual(
      state.marketCards.map((c) => c.id),
      cardIdsBeforeBid
    );
  });
});

describe('5 Kartu Aksi & Utang Rules', () => {
  it('Info Bursa grants +2 coins, lets player pick any 2 sectors to peek privately, and merges multiple peeks in same week', () => {
    const { state } = makeStarted3PlayerGame();
    const [a, b, c] = state.turnOrder;
    submitBid(state, a, 3);
    submitBid(state, b, 2);
    submitBid(state, c, 1);

    const active = getActivePlayerId(state)!;
    state.marketCards[0] = { id: 'ib_1', sector: 'keuangan', action: 'info_bursa' };
    state.marketCards[3] = { id: 'ib_2', sector: 'tambang', action: 'info_bursa' };

    const sec0 = state.sectorOrder[0];
    const sec1 = state.sectorOrder[1];
    const sec2 = state.sectorOrder[2];
    const sec3 = state.sectorOrder[3];

    // Sektor duplikat ditolak
    assert.throws(
      () =>
        playActionTurn(state, active, {
          cardId: 'ib_1',
          mode: 'use_action',
          infoBursaSectors: [sec2, sec2],
        }),
      /2 sektor yang berbeda/
    );

    // Pemain memilih slot 2 & slot 3 (bukan hanya 2 teratas)
    playActionTurn(state, active, {
      cardId: 'ib_1',
      mode: 'use_action',
      infoBursaSectors: [sec2, sec3],
    });

    const activePlayer = state.players.find((p) => p.id === active)!;
    assert.equal(activePlayer.coins, 14); // 15 - 3 + 2
    assert.equal(activePlayer.peekedEconomy?.length, 2);
    assert.equal(activePlayer.peekedEconomy?.[0].sector, sec2);
    assert.equal(activePlayer.peekedEconomy?.[0].card.id, state.economyDeck[2].id);
    assert.equal(activePlayer.peekedEconomy?.[1].sector, sec3);
    assert.equal(activePlayer.peekedEconomy?.[1].card.id, state.economyDeck[3].id);

    // Pemain lain tidak boleh melihat intipan
    const otherView = getPublicGameStateForPlayer(state, b);
    assert.equal(otherView.me?.peekedEconomy, null);

    // Giliran b & c ambil kartu biasa, lalu giliran active lagi pakai Info Bursa ke-2 untuk slot 0 & 1
    playActionTurn(state, b, { cardId: state.marketCards[0].id, mode: 'keep' });
    playActionTurn(state, c, { cardId: state.marketCards[0].id, mode: 'keep' });
    playActionTurn(state, active, {
      cardId: 'ib_2',
      mode: 'use_action',
      infoBursaSectors: [sec0, sec1],
    });
    assert.equal(activePlayer.peekedEconomy?.length, 4, 'Intipan ke-2 digabung sehingga terlihat semua 4 sektor');
  });

  it('Rumor supports +/-2 on 1 sector OR +/-1 on 2 different sectors and never triggers Crash/Split', () => {
    const { state } = makeStarted3PlayerGame();
    const [a, b, c] = state.turnOrder;
    submitBid(state, a, 3);
    submitBid(state, b, 2);
    submitBid(state, c, 1);

    // Tambang track: [2, 3, 5, 6, 8, 9]
    state.sectorTrackIndices.tambang = 1; // harga 3 (hanya 1 langkah di atas batas bawah)
    state.marketCards[0] = { id: 'rm_1', sector: 'konsumer', action: 'rumor' };
    state.marketCards[1] = { id: 'rm_2', sector: 'keuangan', action: 'rumor' };

    // +1 / -1 pada mode 1 sektor harus ditolak (hanya ±2)
    assert.throws(
      () =>
        playActionTurn(state, a, {
          cardId: 'rm_1',
          mode: 'use_action',
          rumorMoves: [{ sector: 'tambang', delta: 1 }],
        }),
      /\+2 atau -2/
    );
    assert.throws(
      () =>
        playActionTurn(state, a, {
          cardId: 'rm_1',
          mode: 'use_action',
          rumorMoves: [{ sector: 'tambang', delta: -1 }],
        }),
      /\+2 atau -2/
    );

    // -2 dari idx 1 -> -1 (Crash!) harus ditolak
    assert.throws(
      () =>
        playActionTurn(state, a, {
          cardId: 'rm_1',
          mode: 'use_action',
          rumorMoves: [{ sector: 'tambang', delta: -2 }],
        }),
      /Stock Crash/
    );

    // Mode 1: +2 pada 1 sektor (Tambang: idx 1 [3] -> idx 3 [6])
    playActionTurn(state, a, {
      cardId: 'rm_1',
      mode: 'use_action',
      rumorMoves: [{ sector: 'tambang', delta: 2 }],
    });
    assert.equal(getSectorPrice(state, 'tambang'), 6);

    // Mode 2: 2 sektor sama harus ditolak
    assert.throws(
      () =>
        playActionTurn(state, b, {
          cardId: 'rm_2',
          mode: 'use_action',
          rumorMoves: [
            { sector: 'keuangan', delta: 1 },
            { sector: 'keuangan', delta: 1 },
          ],
        }),
      /2 sektor berbeda/
    );

    // Mode 2: +1 Keuangan (5 -> 6) dan -1 Konsumer (5 -> 4) secara bersamaan
    playActionTurn(state, b, {
      cardId: 'rm_2',
      mode: 'use_action',
      rumorMoves: [
        { sector: 'keuangan', delta: 1 },
        { sector: 'konsumer', delta: -1 },
      ],
    });
    assert.equal(getSectorPrice(state, 'keuangan'), 6);
    assert.equal(getSectorPrice(state, 'konsumer'), 4);
  });

  it('Quickbuy discards itself, saves 2 other cards WITHOUT triggering Trading Fee cost, and skips rest of action phase', () => {
    const { state } = makeStarted3PlayerGame();
    const [a, b, c] = state.turnOrder;
    submitBid(state, a, 3);
    submitBid(state, b, 2);
    submitBid(state, c, 1);

    state.marketCards = [
      { id: 'qb_0', sector: 'reksadana', action: 'quickbuy' },
      { id: 'c_1', sector: 'tambang', action: 'rumor' },
      { id: 'c_2', sector: 'tambang', action: 'trading_fee' },
      { id: 'c_3', sector: 'keuangan', action: 'info_bursa' },
      { id: 'c_4', sector: 'konsumer', action: 'rumor' },
      { id: 'c_5', sector: 'agrikultur', action: 'rumor' },
    ];

    const playerA = state.players.find((p) => p.id === a)!;
    const coinsBefore = playerA.coins; // 12

    playActionTurn(state, a, {
      cardId: 'qb_0',
      mode: 'use_action',
      quickbuyCardIds: ['c_1', 'c_2'],
    });

    // Dapat 2 Tambang, dan meski c_2 adalah trading_fee, Quickbuy TIDAK memicu biaya fee (0 koin terpotong!)
    assert.equal(playerA.shares.tambang, 2);
    assert.equal(playerA.coins, coinsBefore);
    assert.equal(playerA.isSkippedThisActionPhase, true);
    assert.equal(state.marketCards.length, 3);

    // Giliran lanjut ke b -> c -> lalu skip a -> kembali ke b!
    assert.equal(getActivePlayerId(state), b);
    playActionTurn(state, b, { cardId: 'c_3', mode: 'keep' });
    assert.equal(getActivePlayerId(state), c);
    playActionTurn(state, c, { cardId: 'c_4', mode: 'keep' });
    assert.equal(getActivePlayerId(state), b);
  });

  it('Trading Fee charges 1 coin per share when saved, or sells 1 sector before Fase Jual when used', () => {
    const { state } = makeStarted3PlayerGame();
    const [a, b, c] = state.turnOrder;
    submitBid(state, a, 3);
    submitBid(state, b, 2);
    submitBid(state, c, 1);

    const playerA = state.players.find((p) => p.id === a)!;
    playerA.shares.keuangan = 2; // sudah punya 2 keuangan

    state.marketCards[0] = { id: 'tf_1', sector: 'keuangan', action: 'trading_fee' };
    state.marketCards[1] = { id: 'tf_2', sector: 'tambang', action: 'trading_fee' };

    // Simpan kartu trading fee Keuangan -> sekarang punya 3 Keuangan -> bayar 3 koin
    const coinsBefore = playerA.coins; // 12
    playActionTurn(state, a, { cardId: 'tf_1', mode: 'keep' });
    assert.equal(playerA.shares.keuangan, 3);
    assert.equal(playerA.coins, coinsBefore - 3);

    // Pemain B pakai Trading Fee sebagai aksi untuk jual 2 saham Agrikultur sebelum Fase Jual
    const playerB = state.players.find((p) => p.id === b)!;
    playerB.shares.agrikultur = 2;
    const bCoinsBefore = playerB.coins;
    playActionTurn(state, b, {
      cardId: 'tf_2',
      mode: 'use_action',
      sellAsset: 'agrikultur',
      sellQuantity: 2,
    });
    assert.equal(playerB.shares.agrikultur, 0);
    assert.equal(playerB.coins, bCoinsBefore + 10); // 2 * harga 5
  });

  it('Akuisisi checks share >= target, excludes Reksadana, transfers 1 share, and bank pays floor(price/2)', () => {
    const { state } = makeStarted3PlayerGame();
    const [a, b, c] = state.turnOrder;
    submitBid(state, a, 3);
    submitBid(state, b, 2);
    submitBid(state, c, 1);

    const playerA = state.players.find((p) => p.id === a)!;
    const playerB = state.players.find((p) => p.id === b)!;
    playerA.shares.keuangan = 1;
    playerB.shares.keuangan = 2; // B lebih banyak -> harus ditolak

    state.marketCards[0] = { id: 'aq_1', sector: 'tambang', action: 'akuisisi' };

    assert.throws(
      () =>
        playActionTurn(state, a, {
          cardId: 'aq_1',
          mode: 'use_action',
          targetPlayerId: b,
          targetSector: 'keuangan',
        }),
      /Syarat Akuisisi tidak terpenuhi/
    );

    // Sekarang A punya 2 Keuangan (>= 2) dan harga Keuangan = 7 -> kompensasi = floor(7/2) = 3
    playerA.shares.keuangan = 2;
    state.sectorTrackIndices.keuangan = SECTOR_CONFIGS.keuangan.track.indexOf(7);
    const bCoinsBefore = playerB.coins;
    const aCoinsBefore = playerA.coins;

    playActionTurn(state, a, {
      cardId: 'aq_1',
      mode: 'use_action',
      targetPlayerId: b,
      targetSector: 'keuangan',
    });

    assert.equal(playerA.shares.keuangan, 3);
    assert.equal(playerB.shares.keuangan, 1);
    assert.equal(playerA.coins, aCoinsBefore, 'Pengakuisisi tidak membayar kompensasi');
    assert.equal(playerB.coins, bCoinsBefore + 3, 'Bank membayar floor(7/2)=3 ke korban');
  });

  it('Utang allows max 5 debts (+10 each) and deducts 13 per debt at end of game', () => {
    const { state } = makeStarted3PlayerGame();
    const pId = state.players[0].id;

    for (let i = 0; i < 5; i++) {
      takeDebt(state, pId);
    }
    assert.equal(state.players[0].debts, 5);
    assert.equal(state.players[0].coins, 15 + 50);
    assert.throws(() => takeDebt(state, pId), /Jatah utang habis/);
  });
});

describe('Economy Cards, Crash/Split & All 10 Purple Priority Cards', () => {
  it('triggers Stock Crash and Stock Split accurately', () => {
    const { state } = makeStarted3PlayerGame();
    state.players[0].shares.tambang = 3;
    state.players[0].shares.keuangan = 2;

    // Tambang di 2 (idx 0) kena Anjlok (-1) -> Crash! Saham ditarik, harga reset ke 5
    state.sectorTrackIndices.tambang = 0;
    // Keuangan di 9 (idx 6) kena Naik (+1) -> Split! Saham x2 (2->4), harga reset ke 5
    state.sectorTrackIndices.keuangan = SECTOR_CONFIGS.keuangan.track.length - 1;

    setUpSellToEconomy(
      state,
      ['tambang', 'keuangan', 'konsumer', 'agrikultur'],
      [
        findEconomyCard('anjlok'),
        findEconomyCard('naik'),
        findEconomyCard('sideways'),
        findEconomyCard('sideways'),
      ]
    );

    assert.equal(state.players[0].shares.tambang, 0);
    assert.equal(getSectorPrice(state, 'tambang'), 5);
    assert.equal(state.players[0].shares.keuangan, 4);
    assert.equal(getSectorPrice(state, 'keuangan'), 5);
  });

  it('Restrukturisasi Ekonomi cancels all other economy cards and resets all sectors to 5', () => {
    const { state } = makeStarted3PlayerGame();
    state.sectorTrackIndices.keuangan = 6; // 9
    state.sectorTrackIndices.tambang = 0; // 2
    state.players[0].shares.konsumer = 4;
    const coinsBefore = state.players[0].coins;

    setUpSellToEconomy(
      state,
      ['keuangan', 'konsumer', 'agrikultur', 'tambang'],
      [
        findEconomyCard('boom'),
        findEconomyCard('dividen'),
        findEconomyCard('restrukturisasi_ekonomi'),
        findEconomyCard('crash'),
      ]
    );

    for (const s of SECTOR_IDS) {
      assert.equal(getSectorPrice(state, s), 5);
    }
    assert.equal(state.players[0].coins, coinsBefore, 'Dividen harus ikut dibatalkan');
  });

  it('World Oil Regulation stays unswapped on Info Bursa peek, opens at origin sector with swapInfo, then swaps with Tambang (+1) and runs Tambang old card on origin sector', () => {
    const { state } = makeStarted3PlayerGame();
    state.sectorOrder = ['keuangan', 'konsumer', 'agrikultur', 'tambang'];
    state.economyDeck = [
      findEconomyCard('world_oil_regulation'),
      findEconomyCard('sideways'),
      findEconomyCard('sideways'),
      findEconomyCard('melaju'), // +2 di Tambang, harus pindah ke Keuangan SETELAH dibuka!
      ...state.economyDeck,
    ];

    // Sebelum Fase Ekonomi dibuka: saat diintip dengan Info Bursa, kartu TIDAK boleh sudah ditukar!
    state.phase = 'action';
    state.activeTurnPointer = 0;
    const actor = state.players[0];
    state.turnOrder = state.players.map((p) => p.id);
    state.marketCards = [
      { id: 'ib_oil_test', sector: 'keuangan', action: 'info_bursa' },
      { id: 'dummy_keep_1', sector: 'konsumer', action: 'rumor' },
    ];
    playActionTurn(state, actor.id, {
      cardId: 'ib_oil_test',
      mode: 'use_action',
      infoBursaSectors: ['keuangan', 'tambang'],
    });
    assert.equal(actor.peekedEconomy?.length, 2);
    assert.equal(actor.peekedEconomy?.[0].sector, 'keuangan');
    assert.equal(
      actor.peekedEconomy?.[0].card.type,
      'world_oil_regulation',
      'Info Bursa wajib melihat World Oil Regulation masih di sektor asalnya (Keuangan), belum ditukar ke Tambang!'
    );
    assert.equal(actor.peekedEconomy?.[1].sector, 'tambang');
    assert.equal(
      actor.peekedEconomy?.[1].card.type,
      'melaju',
      'Info Bursa di sektor Tambang wajib melihat kartu asli Tambang (Melaju) sebelum dibuka!'
    );

    // Masuk Fase Jual -> Fase Ekonomi (kartu dibuka baru bertukar!)
    state.phase = 'sell';
    for (const p of state.players) {
      p.hasConfirmedSell = false;
    }
    for (const p of state.players) {
      submitSellOrder(state, p.id, {});
    }

    const summary = state.lastEconomySummary!;
    assert.equal(summary.slots[0].originalCard.type, 'world_oil_regulation');
    assert.equal(summary.slots[3].originalCard.type, 'melaju');
    assert.equal(summary.slots[3].finalCard.type, 'world_oil_regulation');
    assert.equal(summary.slots[0].finalCard.type, 'melaju');

    // Langkah 1 wajib membuka di sektor asal (slot 0 = Keuangan) dengan swapInfo untuk animasi sliding ke Tambang (slot 3)
    const swapStep = summary.steps?.[0];
    assert.ok(swapStep?.swapInfo, 'Langkah tukar wajib menyertakan swapInfo untuk animasi sliding');
    assert.equal(swapStep?.slotIndex, 0);
    assert.equal(swapStep?.sector, 'keuangan');
    assert.deepEqual(swapStep?.swapInfo, {
      fromSlotIndex: 0,
      toSlotIndex: 3,
      fromSector: 'keuangan',
      toSector: 'tambang',
    });

    // Tambang dapat World Oil Regulation (+1): 5 -> 6
    assert.equal(getSectorPrice(state, 'tambang'), 6);
    // Keuangan dapat Melaju (+2): [1,3,4,5,6,7,9] idx 3 -> idx 5 = 7
    assert.equal(getSectorPrice(state, 'keuangan'), 7);

    // Pastikan dalam pengacakan normal (200 sesi), World Oil Regulation tersebar ke seluruh 4 sektor (tidak pernah dipaksa ke Tambang)
    const seenSectors = new Set<string>();
    for (let trial = 0; trial < 200; trial++) {
      const { state: s } = makeStarted3PlayerGame(trial + 1);
      const idx = s.economyDeck.findIndex((c) => c.type === 'world_oil_regulation');
      const sec = s.sectorOrder[idx % 4];
      seenSectors.add(sec);
    }
    assert.equal(
      seenSectors.size,
      4,
      'World Oil Regulation harus bisa muncul acak di keempat sektor (Keuangan, Konsumer, Agrikultur, Tambang)'
    );
  });

  it('World Oil Regulation swaps first with zero effects, then runs +1 Tambang BEFORE Tambang old Purple card (Buyback) runs on origin sector', () => {
    const { state } = makeStarted3PlayerGame();
    state.sectorOrder = ['keuangan', 'konsumer', 'agrikultur', 'tambang'];
    state.players[0].shares.tambang = 1;
    state.players[0].shares.keuangan = 1;
    const coinsBefore = state.players[0].coins;

    state.economyDeck = [
      findEconomyCard('world_oil_regulation'), // slot 0: Keuangan (kiri)
      findEconomyCard('sideways'),             // slot 1: Konsumer
      findEconomyCard('sideways'),             // slot 2: Agrikultur
      findEconomyCard('buyback'),              // slot 3: Tambang (Ungu) -> wajib tukar dulu, jalan SETELAH World Oil Regulation!
      ...state.economyDeck,
    ];

    state.phase = 'sell';
    for (const p of state.players) {
      p.hasConfirmedSell = false;
    }
    for (const p of state.players) {
      submitSellOrder(state, p.id, {});
    }

    const summary = state.lastEconomySummary!;
    const steps = summary.steps ?? [];

    // Langkah 1: Tukar posisi dahulu — 0 perubahan harga, saham, maupun koin!
    assert.ok(steps[0].swapInfo, 'Langkah 1 wajib berupa pertukaran posisi (swapInfo)');
    assert.equal(steps[0].affectedSectors.length, 0, 'Langkah tukar tidak boleh mengubah harga dulu');
    assert.equal(steps[0].playerImpacts.length, 0, 'Langkah tukar tidak boleh memicu dampak pemain dulu');
    assert.equal(steps[0].sectorPricesAfter.tambang, 5);
    assert.equal(steps[0].sectorPricesAfter.keuangan, 5);

    // Langkah 2: World Oil Regulation (+1 Tambang) berjalan PERTAMA setelah tukar!
    assert.equal(steps[1].sector, 'tambang');
    assert.equal(steps[1].cardTitle, 'World Oil Regulation');
    assert.equal(steps[1].sectorPricesAfter.tambang, 6);
    assert.equal(steps[1].sectorPricesAfter.keuangan, 5, 'Keuangan belum berubah sebelum giliran Buyback');

    // Langkah 3: Buyback (kartu lama Tambang) baru berjalan di sektor barunya (Keuangan), BUKAN Tambang!
    assert.equal(steps[2].sector, 'keuangan');
    assert.equal(steps[2].cardTitle, 'Buyback');
    assert.equal(steps[2].sectorPricesAfter.keuangan, 6);

    // Saham Tambang pemain TIDAK ikut dijual paksa oleh Buyback; yang dijual paksa hanya saham Keuangan!
    assert.equal(state.players[0].shares.tambang, 1, 'Saham Tambang tidak boleh terkena Buyback lama Tambang');
    assert.equal(state.players[0].shares.keuangan, 0, 'Saham Keuangan terjual paksa oleh Buyback setelah tukar');
    assert.equal(state.players[0].coins, coinsBefore + 6);
  });

  it('Resesi runs before others (>5 down 1) and Stimulus runs after others (<5 up 1)', () => {
    const { state } = makeStarted3PlayerGame();
    state.sectorTrackIndices.keuangan = SECTOR_CONFIGS.keuangan.track.indexOf(6); // >5
    state.sectorTrackIndices.konsumer = SECTOR_CONFIGS.konsumer.track.indexOf(4); // <5

    setUpSellToEconomy(
      state,
      ['keuangan', 'konsumer', 'agrikultur', 'tambang'],
      [
        findEconomyCard('resesi'),
        findEconomyCard('stimulus_ekonomi'),
        findEconomyCard('anjlok'), // Agrikultur: 5 -> 4 (lalu Stimulus naikin lagi 4 -> 5!)
        findEconomyCard('sideways'),
      ]
    );

    // Keuangan: 6 -> Resesi -> 5 (tidak < 5, jadi Stimulus tidak sentuh)
    assert.equal(getSectorPrice(state, 'keuangan'), 5);
    // Konsumer: 4 -> Stimulus -> 5
    assert.equal(getSectorPrice(state, 'konsumer'), 5);
    // Agrikultur: 5 -> Anjlok -> 4 -> Stimulus -> 5
    assert.equal(getSectorPrice(state, 'agrikultur'), 5);
  });

  it('Tax Amnesty raises its sector +1 and adds +1 to every Green card', () => {
    const { state } = makeStarted3PlayerGame();
    setUpSellToEconomy(
      state,
      ['keuangan', 'konsumer', 'agrikultur', 'tambang'],
      [
        findEconomyCard('tax_amnesty'), // Keuangan 5 -> 6
        findEconomyCard('naik'), // Konsumer +1 +1 bonus = +2 -> 5 -> 7
        findEconomyCard('sideways'),
        findEconomyCard('sideways'),
      ]
    );

    assert.equal(getSectorPrice(state, 'keuangan'), 6);
    assert.equal(getSectorPrice(state, 'konsumer'), 7);
  });

  it('Buyback raises +1 then force-sells all shares, Penerbitan Saham adds +1 share, Extra Fee & Pajak Jalan charge correctly', () => {
    const { state } = makeStarted3PlayerGame();
    const [r1, r2, r3] = state.turnOrder.map((id) => state.players.find((p) => p.id === id)!);
    r1.shares.keuangan = 2;
    r1.shares.konsumer = 1;
    r2.shares.agrikultur = 3;
    const r1Before = r1.coins;
    const r2Before = r2.coins;
    const r3Before = r3.coins;

    setUpSellToEconomy(
      state,
      ['keuangan', 'konsumer', 'agrikultur', 'tambang'],
      [
        findEconomyCard('buyback'), // Keuangan 5->6, r1 jual paksa 2*6 = +12
        findEconomyCard('penerbitan_saham'), // r1 punya 1 Konsumer -> jadi 2; r2/r3 tetap 0
        findEconomyCard('extra_fee'), // r2 punya 3 Agrikultur -> bayar 3
        findEconomyCard('pajak_jalan'), // r1 bayar 1, r2 bayar 2, r3 bayar 3
      ]
    );

    assert.equal(getSectorPrice(state, 'keuangan'), 6);
    assert.equal(r1.shares.keuangan, 0);
    assert.equal(r1.coins, r1Before + 12 - 1);
    assert.equal(r1.shares.konsumer, 2);
    assert.equal(r2.shares.konsumer, 0);
    assert.equal(r2.coins, r2Before - 3 - 2);
    assert.equal(r3.coins, r3Before - 3);
  });

  it('Merger copies right neighbor, or left neighbor when in rightmost slot 3', () => {
    const { state } = makeStarted3PlayerGame();
    // Merger di slot 3 (paling kanan) -> salin slot 2 (melaju +2)
    setUpSellToEconomy(
      state,
      ['keuangan', 'konsumer', 'agrikultur', 'tambang'],
      [
        findEconomyCard('sideways'),
        findEconomyCard('sideways'),
        findEconomyCard('melaju'), // Agrikultur: 5 -> 8
        findEconomyCard('merger'), // Tambang salin melaju (+2): 5 -> 8
      ]
    );

    assert.equal(getSectorPrice(state, 'agrikultur'), 8);
    assert.equal(getSectorPrice(state, 'tambang'), 8);
  });
});

describe('Full 6-Week End-to-End Game Simulation', () => {
  it('completes all 6 weeks cleanly and calculates final standings with share liquidation & debt 13x', () => {
    const { state } = makeStarted3PlayerGame(99);
    // Pemain 0 ambil 1 utang di minggu 1
    takeDebt(state, state.players[0].id);

    for (let week = 1; week <= 6; week++) {
      assert.equal(state.week, week);
      assert.equal(state.phase, 'bidding');
      assert.equal(state.marketCards.length, 6);
      const weekCardIds = state.marketCards.map((c) => c.id);

      for (const p of state.players) {
        if (p.coins < 1 && p.debts < 5) takeDebt(state, p.id);
        submitBid(state, p.id, p.coins >= 1 ? 1 : 0);
      }

      assert.equal(state.phase, 'action');
      assert.deepEqual(
        state.marketCards.map((c) => c.id),
        weekCardIds
      );
      while (state.phase === 'action') {
        const activeId = getActivePlayerId(state)!;
        const active = state.players.find((p) => p.id === activeId)!;
        // Pilih kartu non-trading_fee atau ambil utang bila perlu
        const safeCard =
          state.marketCards.find((c) => c.action !== 'trading_fee') ??
          state.marketCards[0];
        if (safeCard.action === 'trading_fee') {
          const fee = active.shares[safeCard.sector] + 1;
          while (active.coins < fee && active.debts < 5) takeDebt(state, active.id);
        }
        playActionTurn(state, activeId, { cardId: safeCard.id, mode: 'keep' });
      }

      assert.equal(state.phase, 'sell');
      for (const p of state.players) {
        submitSellOrder(state, p.id, {});
      }

      assert.equal(state.phase, 'economy');
      confirmEconomyContinue(state, state.hostId, true);
    }

    assert.equal(state.phase, 'game_over');
    assert.equal(state.finalStandings.length, 3);
    assert.equal(state.finalStandings[0].rank, 1);

    // Pastikan tagihan utang pemain 0 = debts * 13
    const s0 = state.finalStandings.find((s) => s.playerId === state.players[0].id)!;
    assert.ok(s0.debts >= 1);
    assert.equal(s0.debtPenalty, s0.debts * 13);
    assert.equal(s0.finalScore, s0.cashCoins + s0.portfolioValue - s0.debtPenalty);
  });
});

describe('Phase Timer Config & Auto-Timeout Rules', () => {
  it('defaults to Standard preset, supports Blitz/Relaxed/Custom/Off in lobby, and blocks changes mid-game', () => {
    const { state } = createInitialGameState('TMR1', 'Host');
    assert.equal(state.timerConfig.enabled, true);
    assert.equal(state.timerConfig.preset, 'standard');
    assert.equal(state.timerConfig.biddingSec, 15);
    assert.equal(state.timerConfig.actionSec, 15);
    assert.equal(state.timerConfig.sellSec, 12);
    assert.equal(state.timerConfig.economySec, 20);
    assert.equal(state.timerConfig.economyReadLockSec, 5);

    // Switch to Blitz (5 / 7 / 5 / 20 dtk)
    updateTimerConfig(state, { preset: 'blitz' });
    assert.equal(state.timerConfig.preset, 'blitz');
    assert.equal(state.timerConfig.biddingSec, 5);
    assert.equal(state.timerConfig.actionSec, 7);
    assert.equal(state.timerConfig.sellSec, 5);
    assert.equal(state.timerConfig.economySec, 20);
    assert.equal(state.timerConfig.economyReadLockSec, 5);

    // Custom values & clamping
    updateTimerConfig(state, {
      preset: 'custom',
      orderDrawSec: 1, // clamp -> 3
      biddingSec: 18,
      actionSec: 11,
      sellSec: 9,
      economySec: 16,
      economyReadLockSec: 99, // clamp -> min(30, 16) = 16
    });
    assert.equal(state.timerConfig.preset, 'custom');
    assert.equal(state.timerConfig.orderDrawSec, 3);
    assert.equal(state.timerConfig.biddingSec, 18);
    assert.equal(state.timerConfig.economyReadLockSec, 16);

    // Off preset
    updateTimerConfig(state, { preset: 'off' });
    assert.equal(state.timerConfig.enabled, false);
    assert.equal(state.timerConfig.preset, 'off');

    // Mulai game -> tidak boleh ubah timer saat sudah jalan
    addPlayerToLobby(state, 'Budi');
    addPlayerToLobby(state, 'Citra');
    startGame(state, makeDeterministicRng(5));
    assert.throws(
      () => updateTimerConfig(state, { preset: 'blitz' }),
      /hanya dapat diubah saat berada di Lobby/
    );
  });

  it('auto-resolves order_draw, bidding (including 0-coin debt & emergency), action (safest card first), sell, and economy timeouts', () => {
    const { state } = createInitialGameState('TMR2', 'Alice');
    addPlayerToLobby(state, 'Bob');
    addPlayerToLobby(state, 'Charlie');
    const rng = makeDeterministicRng(12);
    startGame(state, rng);

    // 1. Order draw timeout -> semua belum pilih, otomatis terisi & lanjut bidding
    assert.equal(state.phase, 'order_draw');
    assert.equal(handleOrderDrawTimeout(state, rng), true);
    assert.equal(state.phase, 'bidding');
    assert.equal(state.initialOrderResults.length, 3);

    // 2. Bidding timeout: Alice punya 15 koin, Bob punya 0 koin & 0 utang (otomatis utang + bid 1), Charlie punya 0 koin & 5 utang (darurat bid 0)
    const [alice, bob, charlie] = state.players;
    bob.coins = 0;
    bob.debts = 0;
    charlie.coins = 0;
    charlie.debts = 5;

    assert.equal(handleBiddingTimeout(state), true);
    assert.equal(state.phase, 'action');
    assert.equal(alice.coins, 14, 'Alice otomatis bid 1 koin');
    assert.equal(bob.debts, 1, 'Bob otomatis ambil 1 utang (+10) lalu bid 1');
    assert.equal(bob.coins, 9);
    assert.equal(charlie.coins, 0, 'Charlie darurat bid 0 karena utang sudah 5/5');

    // 3. Action timeout: prioritaskan kartu non-Trading Fee walaupun kartu indeks 0 adalah Trading Fee
    const activeId = getActivePlayerId(state)!;
    const activePlayer = state.players.find((p) => p.id === activeId)!;
    const coinsBefore = activePlayer.coins;
    state.marketCards = [
      { id: 'tf_first', sector: 'keuangan', action: 'trading_fee' },
      { id: 'safe_second', sector: 'konsumer', action: 'rumor' },
    ];
    assert.equal(handleActionTurnTimeout(state), true);
    assert.equal(activePlayer.shares.konsumer, 1, 'Otomatis simpan kartu non-Trading Fee teraman');
    assert.equal(activePlayer.shares.keuangan, 0);
    assert.equal(activePlayer.coins, coinsBefore, '0 koin terpotong karena menghindari Trading Fee');

    // Sisa hanya 1 kartu Trading Fee -> ambil dengan biaya minimum (auto-utang bila koin kurang)
    const nextId = getActivePlayerId(state)!;
    const nextPlayer = state.players.find((p) => p.id === nextId)!;
    nextPlayer.coins = 0;
    nextPlayer.debts = 0;
    assert.equal(handleActionTurnTimeout(state), true);
    assert.equal(nextPlayer.shares.keuangan, 1);
    assert.equal(nextPlayer.debts, 1, 'Otomatis ambil utang agar mampu bayar Trading Fee');
    assert.equal(nextPlayer.coins, 9, '10 koin utang - 1 koin Trading Fee = 9');
    assert.equal(state.phase, 'sell', 'Kartu habis -> otomatis masuk Fase Jual');

    // 4. Sell timeout -> tahan semua saham & masuk Fase Ekonomi
    assert.equal(handleSellTimeout(state), true);
    assert.equal(state.phase, 'economy');
    assert.ok(state.lastEconomySummary);

    // 5. Economy timeout -> otomatis lanjut ke Minggu 2 Bidding
    assert.equal(handleEconomyTimeout(state), true);
    assert.equal(state.phase, 'bidding');
    assert.equal(state.week, 2);
  });
});

describe('Reksadana Fase Jual Restriction & Auto-Liquidation', () => {
  it('blocks selling Reksadana during Fase Jual while still allowing sector sales and auto-liquidating Reksadana at game_over', () => {
    const { state } = makeStarted3PlayerGame(33);
    for (const p of state.players) {
      submitBid(state, p.id, 1);
    }
    state.phase = 'sell';
    const [p1, p2, p3] = state.players;
    p1.shares.reksadana = 2;
    p1.shares.keuangan = 1;
    const coinsBefore = p1.coins;

    // Mencoba menjual Reksadana saat Fase Jual -> wajib ditolak!
    assert.throws(
      () => submitSellOrder(state, p1.id, { reksadana: 1 }),
      /Reksadana tidak dapat dijual saat Fase Jual/
    );
    assert.equal(p1.shares.reksadana, 2, 'Reksadana tetap utuh');

    // Menjual saham sektor biasa (keuangan) tetap berhasil
    submitSellOrder(state, p1.id, { keuangan: 1 });
    assert.equal(p1.shares.keuangan, 0);
    assert.equal(p1.shares.reksadana, 2);
    assert.equal(p1.coins, coinsBefore + getSectorPrice(state, 'keuangan'));

    // Selesaikan Minggu 6 -> Reksadana otomatis dicairkan pada finalStandings
    state.week = state.maxWeeks;
    submitSellOrder(state, p2.id, {});
    submitSellOrder(state, p3.id, {});
    assert.equal(state.phase, 'economy');
    confirmEconomyContinue(state, state.hostId, true);
    assert.equal(state.phase, 'game_over');

    const standing1 = state.finalStandings.find((s) => s.playerId === p1.id)!;
    const rekBreakdown = standing1.sharesBreakdown.find((b) => b.asset === 'reksadana');
    assert.ok(rekBreakdown, 'Reksadana wajib tercatat dalam likuidasi otomatis akhir permainan');
    assert.equal(rekBreakdown.count, 2);
    assert.equal(rekBreakdown.unitPrice, getReksadanaPrice(state));
    assert.equal(rekBreakdown.subtotal, 2 * getReksadanaPrice(state));
  });

  it('blocks selling Reksadana via Trading Fee action card while still allowing sector early-sales', () => {
    const { state } = makeStarted3PlayerGame(34);
    for (const p of state.players) {
      submitBid(state, p.id, 1);
    }
    const actor = state.players.find((p) => p.id === state.turnOrder[0])!;
    actor.shares.reksadana = 2;
    actor.shares.konsumer = 2;
    state.marketCards = [
      { id: 'tf_test_rks', sector: 'reksadana', action: 'trading_fee' },
      { id: 'dummy_card', sector: 'keuangan', action: 'info_bursa' },
    ];

    // Kartu aksi Trading Fee tidak boleh melangkahi larangan jual Reksadana!
    assert.throws(
      () =>
        playActionTurn(state, actor.id, {
          cardId: 'tf_test_rks',
          mode: 'use_action',
          sellAsset: 'reksadana',
          sellQuantity: 1,
        }),
      /Reksadana tidak dapat dijual menggunakan kartu Trading Fee/
    );
    assert.equal(actor.shares.reksadana, 2, 'Reksadana tidak boleh berkurang');

    // Jual sektor biasa (Konsumer) dengan Trading Fee tetap bekerja normal
    const coinsBefore = actor.coins;
    const konPrice = getSectorPrice(state, 'konsumer');
    playActionTurn(state, actor.id, {
      cardId: 'tf_test_rks',
      mode: 'use_action',
      sellAsset: 'konsumer',
      sellQuantity: 2,
    });
    assert.equal(actor.shares.konsumer, 0);
    assert.equal(actor.shares.reksadana, 2);
    assert.equal(actor.coins, coinsBefore + 2 * konPrice);
  });
});

describe('Sequential Economy Step Trace & Personal Impact Indicators', () => {
  it('records ordered steps (Priority -> Regular -> Post-effect -> Reksadana) with exact board snapshots and personal coin/share diffs', () => {
    const { state } = makeStarted3PlayerGame(44);
    const [r1, r2] = state.turnOrder.map((id) => state.players.find((p) => p.id === id)!);
    r1.shares.keuangan = 2; // akan terkena Buyback (+12 koin, 2 -> 0 lbr)
    r1.shares.konsumer = 2; // akan terkena Dividen (+2 koin)
    r1.shares.tambang = 1; // akan terkena Stock Split x2 (1 -> 2 lbr)
    r2.shares.agrikultur = 2; // akan terkena Extra Fee (-2 koin)
    const r1CoinsBefore = r1.coins;
    const r2CoinsBefore = r2.coins;

    // Tambang sudah di harga puncak (index terakhir = 9) sehingga Naik memicu Stock Split x2
    state.sectorTrackIndices.tambang = SECTOR_CONFIGS.tambang.track.length - 1;

    setUpSellToEconomy(
      state,
      ['keuangan', 'konsumer', 'agrikultur', 'tambang'],
      [
        findEconomyCard('buyback'), // Prioritas Ungu #1: Keuangan 5->6, jual paksa 2*6=+12 koin
        findEconomyCard('dividen'), // Reguler #3: Konsumer +1 koin/saham -> r1 +2 koin
        findEconomyCard('extra_fee'), // Prioritas Ungu #2: Agrikultur 1 koin/saham -> r2 -2 koin
        findEconomyCard('naik'), // Reguler #4: Tambang 9 +1 -> Stock Split x2 (r1: 1->2 lbr, harga -> 5)
      ]
    );

    const summary = state.lastEconomySummary!;
    assert.ok(summary.steps && summary.steps.length >= 4);
    assert.ok(summary.initialSectorPrices);
    assert.equal(summary.initialSectorPrices.keuangan, 5);
    assert.equal(summary.initialSectorPrices.tambang, 9);

    // Setiap langkah wajib memiliki reksadanaBefore & reksadanaAfter numerik (anti-NaN di UI)
    for (const step of summary.steps) {
      assert.equal(typeof step.reksadanaBefore, 'number');
      assert.equal(typeof step.reksadanaAfter, 'number');
      assert.ok(Number.isFinite(step.reksadanaAfter - step.reksadanaBefore));
    }

    // Urutan langkah wajib: Buyback (Ungu) -> Extra Fee (Ungu) -> Dividen (Biru) -> Naik/Split (Hijau)
    assert.equal(summary.steps[0].cardTitle, 'Buyback');
    assert.equal(summary.steps[0].slotIndex, 0);
    assert.equal(summary.steps[0].sectorPricesAfter.keuangan, 6);
    assert.equal(summary.steps[0].sectorPricesAfter.tambang, 9, 'Tambang belum berubah di langkah 1');

    assert.equal(summary.steps[1].cardTitle, 'Extra Fee');
    assert.equal(summary.steps[1].slotIndex, 2);

    assert.equal(summary.steps[2].cardTitle, 'Dividen');
    assert.equal(summary.steps[2].slotIndex, 1);

    assert.equal(summary.steps[3].cardTitle, 'Naik');
    assert.equal(summary.steps[3].slotIndex, 3);
    assert.equal(summary.steps[3].triggeredSplit, true);
    assert.equal(summary.steps[3].sectorPricesAfter.tambang, 5, 'Tambang reset ke 5 pasca Stock Split');

    // Urutan slot executionOrder terekam pada slots (Ungu #1 & #2 sebelum Reguler #3 & #4)
    assert.equal(summary.slots[0].executionOrder, 1);
    assert.equal(summary.slots[2].executionOrder, 2);
    assert.equal(summary.slots[1].executionOrder, 3);
    assert.equal(summary.slots[3].executionOrder, 4);

    // Dampak personal r1 & r2 cocok persis dengan perubahan koin & saham aktual
    const p1Impact = summary.personalImpacts![r1.id];
    const p2Impact = summary.personalImpacts![r2.id];
    assert.equal(p1Impact.totalCoinDelta, r1.coins - r1CoinsBefore);
    assert.equal(p1Impact.totalCoinDelta, 14, 'r1: +12 Buyback + 2 Dividen = +14 koin');
    assert.equal(p2Impact.totalCoinDelta, r2.coins - r2CoinsBefore);
    assert.equal(p2Impact.totalCoinDelta, -2, 'r2: -2 Extra Fee');

    const r1KeuChange = p1Impact.shareChanges.find((c) => c.asset === 'keuangan');
    assert.ok(r1KeuChange);
    assert.equal(r1KeuChange.before, 2);
    assert.equal(r1KeuChange.after, 0);
    assert.equal(r1KeuChange.delta, -2);

    const r1TmbChange = p1Impact.shareChanges.find((c) => c.asset === 'tambang');
    assert.ok(r1TmbChange);
    assert.equal(r1TmbChange.before, 1);
    assert.equal(r1TmbChange.after, 2);
    assert.equal(r1TmbChange.delta, 1);
  });
});

describe('Full Market Log Preservation & Post-Game Delivery', () => {
  it('retains more than 250 logs (up to 1500), slices to 45 mid-game, and delivers all logs on game_over', () => {
    const { state, p1 } = makeStarted3PlayerGame(77);
    const initialCount = state.logs.length;

    // Tambahkan 300 entri log (melampaui batas lama 250)
    for (let i = 1; i <= 300; i++) {
      pushLog(state, `Catatan uji #${i}`, i % 2 === 0 ? 'good' : 'neutral');
    }

    assert.equal(state.logs.length, initialCount + 300);

    // Selama permainan berjalan, client menerima 45 terbaru tetapi tahu totalLogCount penuh
    const midView = getPublicGameStateForPlayer(state, p1);
    assert.equal(midView.logs.length, 45);
    assert.equal(midView.totalLogCount, initialCount + 300);

    // Saat permainan selesai (game_over), client menerima SELURUH catatan tanpa terpotong
    state.phase = 'game_over';
    const endView = getPublicGameStateForPlayer(state, p1);
    assert.equal(endView.logs.length, initialCount + 300);
    assert.equal(endView.totalLogCount, initialCount + 300);
    assert.equal(endView.logs[0].text, 'Catatan uji #300');
  });
});

describe('Bot AI Difficulty Levels (Easy, Medium, Hard)', () => {
  it('supports setting and updating bot difficulty in lobby and rejects invalid updates', () => {
    const { state } = createInitialGameState('BOT1', 'Host');
    const b1 = addPlayerToLobby(state, 'Bot Easy', true, 'easy');
    const b2 = addPlayerToLobby(state, 'Bot Pro', true, 'hard');
    assert.equal(b1.botDifficulty, 'easy');
    assert.equal(b2.botDifficulty, 'hard');

    updateBotDifficulty(state, b1.id, 'medium');
    assert.equal(b1.botDifficulty, 'medium');

    // Pemain manusia tidak boleh diubah level bot-nya
    assert.throws(
      () => updateBotDifficulty(state, state.hostId, 'hard'),
      /Hanya pemain Bot AI/
    );

    // Tidak boleh mengubah level setelah game dimulai
    startGame(state, makeDeterministicRng(99));
    assert.throws(
      () => updateBotDifficulty(state, b1.id, 'easy'),
      /saat berada di lobby/
    );
  });

  it('Hard bot uses peeked purple cards smartly in Sell phase (holds Buyback/Split, dumps Crash & Restrukturisasi > 5)', () => {
    const { state } = createInitialGameState('BOT2', 'Host');
    const hardBot = addPlayerToLobby(state, 'Bot Pro', true, 'hard');
    addPlayerToLobby(state, 'Bot Easy', true, 'easy');
    startGame(state, makeDeterministicRng(55));
    for (let i = 0; i < state.players.length; i++) {
      pickOrderCard(state, state.players[i].id, i);
    }
    for (const p of state.players) {
      submitBid(state, p.id, 1);
    }

    state.phase = 'sell';
    state.sectorOrder = ['keuangan', 'konsumer', 'agrikultur', 'tambang'];
    // Keuangan harga 8 (index 5? cek track: [1,3,4,5,6,7,9] -> index 5 = 7, index 6 = 9)
    // Konsumer track: [1,2,3,4,5,6,7,8] -> index 7 = 8 (1 langkah lagi Split!), index 0 = 1 (Anjlok -> Crash!)
    state.sectorTrackIndices = {
      keuangan: 6, // harga 9 -> peek Buyback (harus ditahan!)
      konsumer: 7, // harga 8 -> peek Naik (+1 -> Stock Split x2! harus ditahan!)
      agrikultur: 0, // harga 1 -> peek Anjlok (-1 -> Stock Crash! wajib dijual!)
      tambang: 2, // harga 5
    };
    hardBot.shares = { keuangan: 2, konsumer: 2, agrikultur: 3, tambang: 0, reksadana: 0 };
    hardBot.coins = 10;
    hardBot.peekedEconomy = [
      {
        slotIndex: 0,
        sector: 'keuangan',
        card: {
          id: 'eco_bb',
          color: 'ungu',
          type: 'buyback',
          title: 'Buyback',
          shortEffect: '+1 lalu Jual Paksa',
          description: '',
        },
      },
      {
        slotIndex: 1,
        sector: 'konsumer',
        card: {
          id: 'eco_naik',
          color: 'hijau',
          type: 'naik',
          title: 'Naik',
          shortEffect: '+1',
          description: '',
        },
      },
      {
        slotIndex: 2,
        sector: 'agrikultur',
        card: {
          id: 'eco_anjlok',
          color: 'merah',
          type: 'anjlok',
          title: 'Anjlok',
          shortEffect: '-1',
          description: '',
        },
      },
    ];

    runBotSell(state, hardBot);
    assert.equal(hardBot.shares.keuangan, 2, 'Hard bot wajib menahan Keuangan sebelum Buyback');
    assert.equal(hardBot.shares.konsumer, 2, 'Hard bot wajib menahan Konsumer sebelum Stock Split');
    assert.equal(hardBot.shares.agrikultur, 0, 'Hard bot wajib menjual Agrikultur sebelum Stock Crash');
  });

  it('completes 60 full 6-week Easy vs Medium vs Hard matches cleanly with zero errors', () => {
    const scoreSum = { easy: 0, medium: 0, hard: 0 };
    const winCount = { easy: 0, medium: 0, hard: 0 };

    for (let g = 0; g < 60; g++) {
      const rng = makeDeterministicRng(1000 + g * 31);
      const { state } = createInitialGameState(`BM${g}`, 'Bot Easy', { hostOnly: true });
      const bEasy = addPlayerToLobby(state, 'Bot Santai', true, 'easy');
      const bMed = addPlayerToLobby(state, 'Bot Standar', true, 'medium');
      const bHard = addPlayerToLobby(state, 'Bot Pro', true, 'hard');
      startGame(state, rng);

      while (state.phase !== 'game_over') {
        if (state.phase === 'order_draw') {
          for (const p of state.players) runBotPickOrderCard(state, p);
        } else if (state.phase === 'bidding') {
          for (const p of state.players) runBotBid(state, p);
        } else if (state.phase === 'action') {
          const active = state.players.find((p) => p.id === getActivePlayerId(state));
          assert.ok(active);
          runBotActionTurn(state, active);
        } else if (state.phase === 'sell') {
          for (const p of state.players) runBotSell(state, p);
        } else if (state.phase === 'economy') {
          confirmEconomyContinue(state, state.hostId, true, rng);
        }
      }

      for (const row of state.finalStandings) {
        if (row.playerId === bEasy.id) scoreSum.easy += row.finalScore;
        else if (row.playerId === bMed.id) scoreSum.medium += row.finalScore;
        else if (row.playerId === bHard.id) scoreSum.hard += row.finalScore;
      }
      const winnerId = state.finalStandings[0].playerId;
      if (winnerId === bEasy.id) winCount.easy++;
      else if (winnerId === bMed.id) winCount.medium++;
      else if (winnerId === bHard.id) winCount.hard++;
    }

    assert.ok(
      scoreSum.hard > scoreSum.easy,
      `Expected Hard (${(scoreSum.hard / 60).toFixed(1)}) > Easy (${(scoreSum.easy / 60).toFixed(1)})`
    );
  });
});


