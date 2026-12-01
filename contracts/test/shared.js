// Shared by the Grid v2 test files: constants, candles, and a fresh Grid with the usual helpers around it.
// This file holds no tests of its own.
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const E = (n) => ethers.parseEther(String(n));
const coin = (s) => ethers.encodeBytes32String(s);
const COINS = Array.from({ length: 25 }, (_, i) => coin("M" + i));
const CAPS = Array.from({ length: 25 }, () => 10000); // 1 bp each
const P = 100n * 10n ** 8n; // every market opens at 100
const ALL = Array.from({ length: 25 }, (_, i) => i);
const MIN = E(0.001);
const U64 = 2n ** 64n - 1n;
const NO_JACKPOT = 4000000000; // odds so long that no candle in a test hits by chance
const coder = ethers.AbiCoder.defaultAbiCoder();
const jackpotHash = (r, o, c) => BigInt(ethers.keccak256(coder.encode(["uint256", "uint64[25]", "uint64[25]"], [r, o, c])));
const sum = (xs) => xs.reduce((x, y) => x + y, 0n);

// Market `w` moves by `bps`, every other market by one price unit (a millionth of a bp), so `w` is the top square.
function prices(w, bps = 50n) {
  const opens = Array(25).fill(P);
  const closes = opens.map((o, i) => (i === w ? o + (o * bps) / 10000n : o + 1n));
  return [opens, closes];
}

// A candle given by the moves of the markets that move, in bp (negative is down). Every other market is flat.
// candle({ 9: 50, 3: -20 }) : market 9 up 50 bp, market 3 down 20 bp.
function candle(moves) {
  const opens = Array(25).fill(P);
  const closes = opens.slice();
  for (const [i, bps] of Object.entries(moves)) closes[Number(i)] = P + (P * BigInt(bps)) / 10000n;
  return [opens, closes];
}

// The same candle with market `spare` nudged up one price unit at a time until the jackpot hash of round r hits
// (or misses) at the given odds. The nudge is at most 0.4 bp, so keep `spare` a market that plays no part.
function withHash(r, [opens, closes], odds, wantHit, spare = 24) {
  const cl = closes.slice();
  for (let k = 1n; k < 400000n; k++) {
    cl[spare] = P + k;
    if ((jackpotHash(r, opens, cl) % BigInt(odds) === 0n) === wantHit) return [opens, cl];
  }
  throw new Error("no such candle");
}

// A fresh Grid and the helpers every test file uses. Unless `jackpot` is set the odds are made so long that
// the jackpot never pays by chance.
async function setup(opts = {}) {
  const [owner, keeper, treasury, a, b, c, d, e, f, h, i] = await ethers.getSigners();
  const F = await ethers.getContractFactory("Grid");
  const grid = await F.deploy(keeper.address, opts.treasury || treasury.address, COINS, opts.caps || CAPS);
  if (!opts.jackpot) await grid.setJackpot(NO_JACKPOT, 200);
  const g = await grid.genesis();
  const x = { grid, g, owner, keeper, treasury, a, b, c, d, e, f, h, i, players: [a, b, c, d, e, f, h, i] };
  // Start of round r, so a test has the whole minute to enter.
  x.roundAt = async (r) => {
    await time.setNextBlockTimestamp(g + r * 60n);
    await ethers.provider.send("evm_mine");
    return r;
  };
  x.freshRound = async () => x.roundAt((await grid.currentRound()) + 1n);
  x.toSettle = async (r) => time.increaseTo(g + (r + 2n) * 60n);
  x.lastSecond = (r) => time.setNextBlockTimestamp(g + (r + 1n) * 60n - 6n); // the last second entries are open
  x.enter = (who, r, tiles, amounts) => grid.connect(who).enter(r, tiles, amounts, { value: sum(amounts) });
  x.settle = (r, oc) => grid.connect(keeper).settle(r, oc[0], oc[1]);
  // Put a new card in force and return the first round it applies to, already open.
  x.withCard = async (caps, coins = COINS) => {
    const from = (await grid.currentRound()) + 2n;
    await grid.connect(keeper).setCard(from, coins, caps);
    return x.roundAt(from);
  };
  x.balance = () => ethers.provider.getBalance(grid.target);
  x.logs = (rc) => rc.logs.map((l) => { try { return grid.interface.parseLog(l); } catch (err) { return null; } }).filter(Boolean);
  return x;
}

module.exports = { E, coin, COINS, CAPS, P, ALL, MIN, U64, NO_JACKPOT, jackpotHash, sum, prices, candle, withHash, setup };
