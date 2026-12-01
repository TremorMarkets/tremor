// Grid v2: who may change what. Owner, keeper, cards and settings. All of it carried over from v1 and re-tested.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time, takeSnapshot } = require("@nomicfoundation/hardhat-network-helpers");
const { E, COINS, CAPS, P, ALL, MIN, prices, candle, setup } = require("./shared");

describe("Grid v2: owner, keeper, cards, settings", function () {
  let x, grid, g, owner, keeper, treasury, a, b, c, d;

  beforeEach(async () => {
    x = await setup();
    ({ grid, g, owner, keeper, treasury, a, b, c, d } = x);
  });

  it("changes the keeper only with a day of notice, and removes one at once", async () => {
    await expect(grid.connect(a).proposeKeeper(a.address)).to.be.revertedWithCustomError(grid, "NotOwner");
    await expect(grid.connect(a).revokeKeeper()).to.be.revertedWithCustomError(grid, "NotOwner");
    expect(grid.interface.fragments.some((f) => f.name === "setKeeper")).to.equal(false);
    await expect(grid.proposeKeeper(a.address)).to.emit(grid, "Setting").withArgs("pendingKeeper", BigInt(a.address));
    expect(await grid.pendingKeeper()).to.equal(a.address);
    const at = await grid.keeperAt();
    expect(at).to.equal(BigInt(await time.latest()) + 86400n);
    await expect(grid.connect(a).acceptKeeper()).to.be.revertedWithCustomError(grid, "TooEarly");
    await expect(grid.connect(b).acceptKeeper()).to.be.revertedWithCustomError(grid, "NotKeeper");
    await time.setNextBlockTimestamp(at - 1n);
    await expect(grid.connect(a).acceptKeeper()).to.be.revertedWithCustomError(grid, "TooEarly");
    expect(await grid.keeper()).to.equal(keeper.address); // the old keeper works through the notice
    await time.setNextBlockTimestamp(at);
    await grid.connect(a).acceptKeeper();
    expect(await grid.keeper()).to.equal(a.address);
    expect(await grid.pendingKeeper()).to.equal(ethers.ZeroAddress);
    await expect(grid.connect(a).acceptKeeper()).to.be.revertedWithCustomError(grid, "NotKeeper");

    // A proposal starts the clock again, and proposing nobody cancels.
    await grid.proposeKeeper(b.address);
    await grid.proposeKeeper(ethers.ZeroAddress);
    await time.increase(2 * 86400);
    await expect(grid.connect(b).acceptKeeper()).to.be.revertedWithCustomError(grid, "NotKeeper");

    // A proposal lapses a week after it could first be taken up: to the second.
    expect(await grid.KEEPER_WINDOW()).to.equal(7n * 86400n);
    await grid.proposeKeeper(b.address);
    const at2 = await grid.keeperAt();
    await time.setNextBlockTimestamp(at2 + 7n * 86400n + 1n);
    await expect(grid.connect(b).acceptKeeper()).to.be.revertedWithCustomError(grid, "TooLate");
    expect(await grid.keeper()).to.equal(a.address);
    // It has to be made again, with a new day of notice. Then the last second of the week still counts.
    await grid.proposeKeeper(b.address);
    const at3 = await grid.keeperAt();
    expect(at3).to.equal(BigInt(await time.latest()) + 86400n);
    await expect(grid.connect(b).acceptKeeper()).to.be.revertedWithCustomError(grid, "TooEarly");
    await time.setNextBlockTimestamp(at3 + 7n * 86400n);
    await grid.connect(b).acceptKeeper();
    expect(await grid.keeper()).to.equal(b.address);
    await grid.proposeKeeper(a.address); // and back, for the rest of this test
    await time.increase(86400);
    await grid.connect(a).acceptKeeper();

    // Revoke is instant. Nothing settles, and players are refunded after the hour.
    const r = await x.freshRound();
    await x.enter(c, r, [0], [E(1)]);
    await x.enter(b, r, [1], [E(1)]);
    await grid.revokeKeeper();
    expect(await grid.keeper()).to.equal("0x000000000000000000000000000000000000dEaD");
    await x.toSettle(r);
    await expect(grid.connect(a).settle(r, ...prices(0))).to.be.revertedWithCustomError(grid, "NotKeeper");
    await expect(grid.connect(a).voidRound(r)).to.be.revertedWithCustomError(grid, "TooEarly");
    await time.increase(3600);
    await grid.connect(c).voidRound(r);
    await expect(grid.connect(c).claim([r])).to.changeEtherBalance(c, E(1));
  });

  it("the owner cannot make itself keeper for a day, and players see it coming", async () => {
    const r = await x.freshRound();
    await x.enter(a, r, [1], [E(2)]);
    await x.enter(b, r, [2], [E(2)]);
    await x.enter(d, r, [24], [MIN]); // the owner's second wallet
    await x.toSettle(r);
    await expect(grid.connect(owner).proposeKeeper(owner.address)).to.emit(grid, "Setting").withArgs("pendingKeeper", BigInt(owner.address));
    await expect(grid.connect(owner).acceptKeeper()).to.be.revertedWithCustomError(grid, "TooEarly");
    await expect(grid.connect(owner).settle(r, ...prices(24))).to.be.revertedWithCustomError(grid, "NotKeeper");
    await expect(grid.connect(owner).voidRound(r)).to.be.revertedWithCustomError(grid, "TooEarly");
    await x.settle(r, prices(1)); // the real keeper carries on through the notice
    expect((await grid.rounds(r)).winner).to.equal(1);
    expect(await grid.keeperAt()).to.be.gte(BigInt(await time.latest()) + 86000n);
  });

  it("moves ownership in two steps", async () => {
    expect(grid.interface.fragments.some((f) => f.name === "setOwner" || f.name === "transferOwnership")).to.equal(false);
    await expect(grid.connect(a).proposeOwner(a.address)).to.be.revertedWithCustomError(grid, "NotOwner");
    await grid.proposeOwner(a.address);
    expect(await grid.pendingOwner()).to.equal(a.address);
    expect(await grid.owner()).to.equal(owner.address);
    await expect(grid.connect(b).acceptOwner()).to.be.revertedWithCustomError(grid, "NotOwner");
    await grid.setFee(900, 2000); // the old owner is still the owner until the new one accepts
    await grid.proposeOwner(b.address); // a mistyped address is corrected by proposing again
    await expect(grid.connect(a).acceptOwner()).to.be.revertedWithCustomError(grid, "NotOwner");
    await expect(grid.connect(b).acceptOwner()).to.emit(grid, "Setting").withArgs("owner", BigInt(b.address));
    expect(await grid.owner()).to.equal(b.address);
    expect(await grid.pendingOwner()).to.equal(ethers.ZeroAddress);
    await expect(grid.setFee(900, 2000)).to.be.revertedWithCustomError(grid, "NotOwner");
    await grid.connect(b).setFee(800, 2000);
  });

  it("keeps settings inside their limits and owner only", async () => {
    for (const call of [
      () => grid.connect(a).setFee(100, 2000), () => grid.connect(a).setJackpot(1000, 1),
      () => grid.connect(a).setMinStake(1), () => grid.connect(a).setMaxPot(1), () => grid.connect(a).setPaused(true),
      () => grid.connect(a).setTreasury(a.address), () => grid.connect(a).proposeOwner(a.address),
      () => grid.connect(keeper).setFee(100, 2000), () => grid.connect(keeper).setTreasury(keeper.address),
    ]) await expect(call()).to.be.revertedWithCustomError(grid, "NotOwner");
    await expect(grid.setFee(1501, 2000)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.setFee(100, 10001)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.setJackpot(9, 0)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.setMinStake(0)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.setTreasury(ethers.ZeroAddress)).to.be.revertedWithCustomError(grid, "BadInput");
    // What a square can take is not a setting. It reads 24, one stake from each of the other squares, and nothing
    // in the interface can change it: the owner cannot switch the rule for a round of its choosing.
    expect(await grid.winMult()).to.equal(24);
    expect(grid.interface.fragments.some((f) => f.type === "function" && f.name === "setWinMult")).to.equal(false);
    for (const v of [2, 25, 10000]) {
      const data = ethers.id("setWinMult(uint16)").slice(0, 10) + v.toString(16).padStart(64, "0");
      await expect(owner.sendTransaction({ to: grid.target, data })).to.be.reverted;
    }
    expect(await grid.winMult()).to.equal(24);
    await expect(grid.setFee(1500, 5000)).to.emit(grid, "Setting").withArgs("feeBps", 1500);
    expect([await grid.feeBps(), await grid.jackpotShareBps()]).to.deep.equal([1500n, 5000n]);
    await expect(grid.setMinStake(5)).to.emit(grid, "Setting").withArgs("minStake", 5);
    await expect(grid.setTreasury(b.address)).to.emit(grid, "Setting").withArgs("treasury", BigInt(b.address));
    await expect(grid.setPaused(true)).to.emit(grid, "Setting").withArgs("paused", 1);
    await expect(grid.setPaused(false)).to.emit(grid, "Setting").withArgs("paused", 0);
    for (const [k, v] of [["TILES", 25n], ["ROUND", 60n], ["REFUND_AFTER", 3600n], ["ENTRY_CUTOFF", 5n], ["MAX_FEE_BPS", 1500n], ["MIN_HANDICAP", 1000n], ["MAX_CARD_AHEAD", 1440n], ["KEEPER_DELAY", 86400n], ["KEEPER_WINDOW", 604800n], ["TREASURY_GAS", 300000n], ["winMult", 24n]]) {
      expect(await grid[k](), k).to.equal(v);
    }
  });

  it("has no token reward left and no way for the owner to take HYPE", async () => {
    const fns = grid.interface.fragments.filter((f) => f.type === "function");
    const names = fns.map((f) => f.name);
    for (const n of names) {
      expect(/withdraw|sweep|rescue|drain|reward|token/i.test(n), n).to.equal(false);
    }
    for (const gone of ["fundRewards", "claimTokens", "setRewardToken", "setRewardPerRound", "setRewardPerHype", "rewardReserve", "tokensOwed", "setJackpotOdds", "setJackpotMult"]) {
      expect(names.includes(gone), gone).to.equal(false);
    }
    // Every function that can change state, by who may call it. Three send HYPE out. claim pays a player what the
    // round owes that player. payTreasury, which anyone can call, pays the treasury its fees. setTreasury, the
    // owner's, makes that same fee payment to the outgoing treasury before it is replaced, and to nobody else.
    // No function sends HYPE to an address the caller names, and none touches stakes or winnings but claim.
    const writes = fns.filter((f) => f.stateMutability !== "view" && f.stateMutability !== "pure").map((f) => f.name).sort();
    expect(writes).to.deep.equal([
      "acceptKeeper", "acceptOwner", "claim", "enter", "payTreasury", "proposeKeeper", "proposeOwner", "revokeKeeper", "seedJackpot",
      "setCard", "setFee", "setJackpot", "setMaxPot", "setMinStake", "setPaused", "setTreasury", "settle", "voidRound",
    ]);
    expect(fns.filter((f) => f.payable).map((f) => f.name).sort()).to.deep.equal(["enter", "seedJackpot"]);
    const events = grid.interface.fragments.filter((f) => f.type === "event").map((f) => f.name).sort();
    expect(events).to.deep.equal(["CardSet", "Claimed", "Entered", "FlatPrices", "JackpotSeeded", "Setting", "Settled", "TreasuryPaid", "Voided"]);
    const errors = grid.interface.fragments.filter((f) => f.type === "error").map((f) => f.name).sort();
    expect(errors).to.deep.equal(["BadInput", "Closed", "NotKeeper", "NotOwner", "NotPending", "NothingToClaim", "Paused", "PotFull", "SendFailed", "TooEarly", "TooLate", "WrongRound"]);
  });

  it("the interface is the one the page and the keeper are written against", async () => {
    const sig = (n) => grid.interface.getFunction(n).format("minimal");
    expect(sig("rounds")).to.equal("function rounds(uint256) view returns (uint128,uint128,uint128,uint128,uint8,uint8,uint8,uint8,uint16,uint16,uint32,uint16,uint16,uint32,uint64,uint64)");
    expect(grid.interface.getFunction("rounds").outputs.map((o) => o.name)).to.deep.equal(
      ["total", "paid", "fee", "jackpotPaid", "winner", "top", "state", "paidTiles", "feeBps", "jackpotShareBps", "jackpotOdds", "jackpotMult", "winMult", "players", "winOpen", "winClose"]);
    const want = {
      currentRound: "function currentRound() view returns (uint256)",
      enter: "function enter(uint256,uint8[],uint128[]) payable",
      claim: "function claim(uint256[])",
      owed: "function owed(address,uint256[]) view returns (uint256)",
      owedEach: "function owedEach(address,uint256[]) view returns (uint256[])",
      roundCount: "function roundCount(address) view returns (uint256)",
      roundsOf: "function roundsOf(address,uint256,uint256) view returns (uint256[])",
      tilesOf: "function tilesOf(uint256) view returns (uint128[25])",
      paysOf: "function paysOf(uint256) view returns (uint128[25])",
      stakesOf: "function stakesOf(uint256,address) view returns (uint128[25])",
      settle: "function settle(uint256,uint64[25],uint64[25])",
      voidRound: "function voidRound(uint256)",
      setCard: "function setCard(uint64,bytes32[25],uint32[25])",
      cardCount: "function cardCount() view returns (uint256)",
      cardIndexFor: "function cardIndexFor(uint256) view returns (uint256)",
      cardFor: "function cardFor(uint256) view returns (uint64,bytes32[25],uint32[25])",
      payTreasury: "function payTreasury()",
      seedJackpot: "function seedJackpot() payable",
      proposeOwner: "function proposeOwner(address)",
      acceptOwner: "function acceptOwner()",
      proposeKeeper: "function proposeKeeper(address)",
      acceptKeeper: "function acceptKeeper()",
      revokeKeeper: "function revokeKeeper()",
      setTreasury: "function setTreasury(address)",
      setPaused: "function setPaused(bool)",
      setMinStake: "function setMinStake(uint128)",
      setMaxPot: "function setMaxPot(uint128)",
      setFee: "function setFee(uint16,uint16)",
      setJackpot: "function setJackpot(uint32,uint16)",
      userTotal: "function userTotal(uint256,address) view returns (uint128)",
      claimed: "function claimed(uint256,address) view returns (bool)",
      owner: "function owner() view returns (address)",
      pendingOwner: "function pendingOwner() view returns (address)",
      keeper: "function keeper() view returns (address)",
      pendingKeeper: "function pendingKeeper() view returns (address)",
      keeperAt: "function keeperAt() view returns (uint256)",
      treasury: "function treasury() view returns (address)",
      feeBps: "function feeBps() view returns (uint16)",
      jackpotShareBps: "function jackpotShareBps() view returns (uint16)",
      jackpotOdds: "function jackpotOdds() view returns (uint32)",
      jackpotMult: "function jackpotMult() view returns (uint16)",
      winMult: "function winMult() view returns (uint16)",
      minStake: "function minStake() view returns (uint128)",
      maxPot: "function maxPot() view returns (uint128)",
      paused: "function paused() view returns (bool)",
      jackpot: "function jackpot() view returns (uint128)",
      treasuryOwed: "function treasuryOwed() view returns (uint128)",
      genesis: "function genesis() view returns (uint256)",
    };
    for (const [n, s] of Object.entries(want)) expect(sig(n), n).to.equal(s);
    const ev = (n) => grid.interface.getEvent(n).format("minimal");
    expect(ev("Entered")).to.equal("event Entered(uint256 indexed,address indexed,uint8[],uint128[])");
    expect(ev("Settled")).to.equal("event Settled(uint256 indexed,uint8,uint8,uint128,uint128,uint128,uint128,uint128[25],uint64[25],uint64[25])");
    expect(grid.interface.getEvent("Settled").inputs.map((i) => i.name)).to.deep.equal(["round", "winner", "top", "total", "fee", "toJackpot", "jackpotPaid", "pays", "opens", "closes"]);
    expect(ev("Voided")).to.equal("event Voided(uint256 indexed,uint8)");
    expect(ev("FlatPrices")).to.equal("event FlatPrices(uint256 indexed,uint64[25],uint64[25])");
    expect(ev("Claimed")).to.equal("event Claimed(uint256 indexed,address indexed,uint256)");
    expect(ev("CardSet")).to.equal("event CardSet(uint256 indexed,uint64,bytes32[25],uint32[25])");
    expect(ev("TreasuryPaid")).to.equal("event TreasuryPaid(address indexed,uint256)");
    expect(ev("JackpotSeeded")).to.equal("event JackpotSeeded(address indexed,uint256)");
    expect(ev("Setting")).to.equal("event Setting(string,uint256)");
    expect(grid.interface.deploy.format("minimal")).to.equal("constructor(address,address,bytes32[25],uint32[25])");
  });

  it("a new card needs notice, never changes a round that already opened, and replaces a queued one", async () => {
    const r = await x.freshRound();
    const caps = CAPS.slice(); caps[4] = 7700;
    await expect(grid.connect(keeper).setCard(r, COINS, caps)).to.be.revertedWithCustomError(grid, "BadInput");
    await expect(grid.connect(keeper).setCard(r + 1n, COINS, caps)).to.be.revertedWithCustomError(grid, "BadInput"); // under a minute of notice
    await expect(grid.connect(keeper).setCard(r + 1441n, COINS, caps)).to.be.revertedWithCustomError(grid, "BadInput"); // over a day ahead
    await expect(grid.connect(keeper).setCard(2n ** 64n - 1n, COINS, caps)).to.be.revertedWithCustomError(grid, "BadInput");
    await grid.connect(keeper).setCard(r + 5n, COINS, caps);
    expect(await grid.cardCount()).to.equal(2);
    expect(await grid.cardIndexFor(r + 4n)).to.equal(0);
    expect(await grid.cardIndexFor(r + 5n)).to.equal(1);
    expect((await grid.cardFor(r + 9n)).handicaps[4]).to.equal(7700);
    // A second card while one is queued for a round later than the next takes its place: the list does not grow and the old one never applies.
    const caps2 = CAPS.slice(); caps2[4] = 8800;
    await expect(grid.connect(keeper).setCard(r + 3n, COINS, caps2)).to.emit(grid, "CardSet").withArgs(1, r + 3n, COINS, caps2);
    expect(await grid.cardCount()).to.equal(2);
    expect((await grid.cardFor(r + 2n)).handicaps[4]).to.equal(10000);
    expect((await grid.cardFor(r + 3n)).handicaps[4]).to.equal(8800);
    expect((await grid.cardFor(r + 9n)).handicaps[4]).to.equal(8800);
    expect((await grid.cardFor(r + 9n)).fromRound).to.equal(r + 3n);
    // Once it is in force the next card is added after it.
    await x.roundAt(r + 3n);
    await grid.connect(keeper).setCard(r + 6n, COINS, caps);
    expect(await grid.cardCount()).to.equal(3);
    expect((await grid.cardFor(r + 5n)).handicaps[4]).to.equal(8800);
    await expect(grid.connect(a).setCard(r + 9n, COINS, caps)).to.be.revertedWithCustomError(grid, "NotKeeper");
    await expect(grid.connect(owner).setCard(r + 9n, COINS, caps)).to.be.revertedWithCustomError(grid, "NotKeeper");
    caps[0] = 0;
    await expect(grid.connect(keeper).setCard(r + 9n, COINS, caps)).to.be.revertedWithCustomError(grid, "BadInput");
    caps[0] = 999; // under the 0.1 bp floor
    await expect(grid.connect(keeper).setCard(r + 9n, COINS, caps)).to.be.revertedWithCustomError(grid, "BadInput");
    caps[0] = 1000;
    const coins = COINS.slice(); coins[13] = ethers.ZeroHash; // an unnamed market
    await expect(grid.connect(keeper).setCard(r + 9n, coins, caps)).to.be.revertedWithCustomError(grid, "BadInput");
  });

  it("a card can be replaced until one full round before it starts, and from then on it stands", async () => {
    const mark = (v) => { const c = CAPS.slice(); c[4] = v; return c; };
    const r = await x.freshRound();
    // Queued for r+3 while r is open: more than one round away, so a second card takes its place.
    await grid.connect(keeper).setCard(r + 3n, COINS, mark(1111));
    await grid.connect(keeper).setCard(r + 3n, COINS, mark(2222));
    expect(await grid.cardCount()).to.equal(2);
    // Still replaceable in the last second of round r+1: the card starts two rounds on.
    await time.setNextBlockTimestamp(g + (r + 2n) * 60n - 1n);
    await grid.connect(keeper).setCard(r + 3n, COINS, mark(3333));
    expect(await grid.cardCount()).to.equal(2);
    expect((await grid.cardFor(r + 3n)).handicaps[4]).to.equal(3333);
    // From the first second of round r+2 it starts with the next round and stands. A new card is added after it,
    // for r+4 at the earliest, and round r+3 keeps the card it showed all through the minute before it opened.
    await time.setNextBlockTimestamp(g + (r + 2n) * 60n);
    await expect(grid.connect(keeper).setCard(r + 3n, COINS, mark(4444))).to.be.revertedWithCustomError(grid, "BadInput"); // under a minute of notice
    await grid.connect(keeper).setCard(r + 4n, COINS, mark(4444));
    expect(await grid.cardCount()).to.equal(3);
    expect((await grid.cardFor(r + 2n)).handicaps[4]).to.equal(10000);
    expect((await grid.cardFor(r + 3n)).handicaps[4]).to.equal(3333);
    expect((await grid.cardFor(r + 4n)).handicaps[4]).to.equal(4444);
    // That last one is two rounds away again, so it can still be replaced, by a card for r+4 or any later round.
    await grid.connect(keeper).setCard(r + 6n, COINS, mark(5555));
    expect(await grid.cardCount()).to.equal(3);
    expect([(await grid.cardFor(r + 3n)).handicaps[4], (await grid.cardFor(r + 5n)).handicaps[4], (await grid.cardFor(r + 6n)).handicaps[4]]).to.deep.equal([3333n, 3333n, 5555n]);
    expect([await grid.cardIndexFor(r + 2n), await grid.cardIndexFor(r + 3n), await grid.cardIndexFor(r + 5n), await grid.cardIndexFor(r + 6n)]).to.deep.equal([0n, 1n, 1n, 2n]);
    // The rounds are scored under the cards they were announced with.
    await x.roundAt(r + 3n);
    await x.enter(a, r + 3n, [4], [E(1)]);
    await x.enter(b, r + 3n, [5], [E(1)]);
    await x.toSettle(r + 3n);
    // Market 4 moves 30 bp against a handicap of 0.3333 bp and scores 90. Market 5 moves 60 bp against 1 bp and
    // scores 60. Under the first card (1 bp each) square 5 would have won.
    await x.settle(r + 3n, candle({ 4: 30, 5: 60 }));
    expect((await grid.rounds(r + 3n)).winner).to.equal(4);
  });

  describe("replacing the treasury", () => {
    const fees = async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(b, r, [1], [E(1)]);
      await x.toSettle(r);
      await x.settle(r, prices(0)); // 1 taken, fee 0.1: 0.02 to the jackpot, 0.08 to the treasury
    };

    it("fees already collected are paid to the treasury they were collected under, by the same call that replaces it", async () => {
      await fees();
      await fees();
      expect(await grid.treasuryOwed()).to.equal(E(0.16));
      const tx = grid.setTreasury(c.address);
      await expect(tx).to.changeEtherBalances([grid, treasury, c], [-E(0.16), E(0.16), 0]);
      await expect(tx).to.emit(grid, "TreasuryPaid").withArgs(treasury.address, E(0.16));
      await expect(tx).to.emit(grid, "Setting").withArgs("treasury", BigInt(c.address));
      expect([await grid.treasury(), await grid.treasuryOwed()]).to.deep.equal([c.address, 0n]);
      await expect(grid.payTreasury()).to.be.revertedWithCustomError(grid, "NothingToClaim");
      // Fees collected from here on are the new treasury's.
      await fees();
      await expect(grid.payTreasury()).to.changeEtherBalances([c, treasury], [E(0.08), 0]);
      // With nothing owed the change sends nothing.
      await expect(grid.setTreasury(treasury.address)).to.changeEtherBalances([grid, c, treasury], [0, 0, 0]);
      // The books: the jackpot's share of three fees and a's unclaimed winnings are all that is left.
      const won = await grid.owed(a.address, [...(await grid.roundsOf(a.address, 0, 10))]);
      expect(won).to.equal(E(5.7));
      expect(await x.balance()).to.equal((await grid.jackpot()) + won);
      expect(await grid.jackpot()).to.equal(E(0.06));
    });

    it("cannot be made to skip that payment by sending too little gas: the call reverts and nothing changes", async () => {
      await fees();
      for (const gasLimit of [60000, 150000, 300000]) {
        await expect(grid.setTreasury(c.address, { gasLimit })).to.be.reverted;
      }
      expect([await grid.treasury(), await grid.treasuryOwed(), await grid.jackpot()]).to.deep.equal([treasury.address, E(0.08), E(0.02)]);
      await expect(grid.setTreasury(c.address, { gasLimit: 400000 })).to.changeEtherBalance(treasury, E(0.08));
    });

    it("with the BurnFund as the outgoing treasury there is no gas limit at which the change goes through and the fund is not paid", async () => {
      // The fund's receive writes two fresh storage slots the first time it is paid, the dearest it ever gets.
      const fund = await (await ethers.getContractFactory("BurnFund")).deploy(c.address, 5000, BigInt(await time.latest()) + 30n * 86400n);
      await grid.setTreasury(fund.target);
      await fees();
      expect([await grid.treasuryOwed(), await grid.jackpot()]).to.deep.equal([E(0.08), E(0.02)]);
      const snap = await takeSnapshot();
      let went = 0, refused = 0, least = 0;
      for (let gasLimit = 25000; gasLimit <= 420000; gasLimit += 2500) {
        let ok = true;
        try { await (await grid.setTreasury(d.address, { gasLimit })).wait(); } catch (err) { ok = false; }
        if (ok) {
          // It went through: then the fund has its fees, split as always, and the jackpot got none of them.
          expect([await fund.burnReserve(), await fund.payeeOwed()], "gas limit " + gasLimit).to.deep.equal([E(0.04), E(0.04)]);
          expect([await grid.treasury(), await grid.treasuryOwed(), await grid.jackpot()], "gas limit " + gasLimit).to.deep.equal([d.address, 0n, E(0.02)]);
          if (!least) least = gasLimit;
          went++;
        } else {
          expect([await grid.treasury(), await grid.treasuryOwed(), await grid.jackpot()], "gas limit " + gasLimit).to.deep.equal([fund.target, E(0.08), E(0.02)]);
          refused++;
        }
        await snap.restore();
      }
      expect(went).to.be.gt(10);
      expect(refused).to.be.gt(100);
      expect(least).to.be.gt(300000);
    });

    it("fees a treasury cannot take go to the jackpot when it is replaced, never to the new treasury", async () => {
      const refuser = await (await ethers.getContractFactory("Refuser")).deploy();
      await grid.setTreasury(refuser.target);
      await fees();
      const jackpot = await grid.jackpot();
      const tx = grid.setTreasury(c.address);
      await expect(tx).to.changeEtherBalances([grid, c, refuser], [0, 0, 0]);
      await expect(tx).to.emit(grid, "JackpotSeeded").withArgs(refuser.target, E(0.08));
      await expect(tx).to.not.emit(grid, "TreasuryPaid");
      expect([await grid.treasury(), await grid.treasuryOwed(), await grid.jackpot()]).to.deep.equal([c.address, 0n, jackpot + E(0.08)]);
    });
  });

  it("a card that starts later does not touch the rounds before it, also when they are settled after it started", async () => {
    const r = await x.freshRound();
    const heavy = CAPS.slice(); heavy[0] = 4000000; // from r+2 on, market 0 needs a 400 bp move to score what 1 bp scores now
    await grid.connect(keeper).setCard(r + 2n, COINS, heavy);
    await x.enter(a, r, [0], [E(1)]);
    await x.enter(b, r, [1], [E(1)]);
    const r2 = await x.roundAt(r + 2n);
    await x.enter(a, r2, [0], [E(1)]);
    await x.enter(b, r2, [1], [E(1)]);
    await x.toSettle(r2);
    const oc = candle({ 0: 50, 1: 10 }); // market 0 moves five times as much
    await x.settle(r, oc);   // under the first card: square 0 wins
    await x.settle(r2, oc);  // under the new card: 50 bp against a 400 bp handicap loses to 10 bp against 1 bp
    expect((await grid.rounds(r)).winner).to.equal(0);
    expect((await grid.rounds(r2)).winner).to.equal(1);
  });

  it("a far-future card is refused, at most one card is queued, and a queued card adds almost nothing to settle", async () => {
    const one = CAPS.slice(); one[0] = 1;
    let cur = await grid.currentRound();
    await expect(grid.connect(keeper).setCard(cur + 2n, COINS, one)).to.be.revertedWithCustomError(grid, "BadInput"); // a handicap of 1 would rig a square
    const measure = async () => {
      const r = await x.freshRound();
      await x.enter(a, r, [0], [E(1)]);
      await x.enter(b, r, [1], [E(1)]);
      await x.toSettle(r);
      return (await (await x.settle(r, prices(0))).wait()).gasUsed;
    };
    await measure();
    const base = await measure();
    cur = await grid.currentRound();
    for (let k = 0n; k < 40n; k++) await grid.connect(keeper).setCard(cur + 1000n + k, COINS, CAPS); // each replaces the last
    expect(await grid.cardCount()).to.equal(2);
    const loaded = await measure();
    expect(loaded - base).to.be.lt(5000n);
  });
});
