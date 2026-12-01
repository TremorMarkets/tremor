// BurnFund: the Grid's treasury. Every amount received is split at once: burnBps of it is set aside to buy the
// token and burn it, or to go back to the Grid's jackpot if no token is named by the deadline. The rest is the payee's.
// What the contract enforces and what rests on the owner's choice of token, route and Grid is said in its header,
// and pinned here test by test.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { E, COINS, CAPS, prices } = require("./shared");

const DEAD = "0x000000000000000000000000000000000000dEaD";
const DAY = 86400n;
const T = (n) => ethers.parseEther(String(n)); // token units, 18 decimals
// MockSwapper modes
const HONEST = 0, SHORT = 1, NOTHING = 2, REVERTS = 3, REENTERS = 4, LIES = 5, REFUNDS = 6;

describe("BurnFund", function () {
  this.timeout(300000);
  let owner, payee, op, a, b, c, fund, deadline;

  async function deployFund(burnBps = 5000, days = 30n) {
    const F = await ethers.getContractFactory("BurnFund");
    deadline = BigInt(await time.latest()) + days * DAY;
    return F.deploy(payee.address, burnBps, deadline);
  }
  const deploy = async (name, ...args) => (await ethers.getContractFactory(name)).deploy(...args);
  const send = (from, value) => from.sendTransaction({ to: fund.target, value });
  const bal = (addr) => ethers.provider.getBalance(addr);
  const state = async () => ({ reserve: await fund.burnReserve(), owed: await fund.payeeOwed(), spent: await fund.totalSpent(), burned: await fund.totalBurned(), balance: await bal(fund.target) });
  // The rule that must hold whatever happens: the contract holds at least what it has promised.
  async function covered(extra = 0n) {
    const s = await state();
    expect(s.balance, "balance == burnReserve + payeeOwed").to.equal(s.reserve + s.owed + extra);
    return s;
  }
  // A fund with a token, an honest swapper selling 1000 tokens per HYPE, and 2 HYPE received (1 set aside, 1 for the payee).
  // The two days a first route has to wait have passed, so buys go through.
  async function withToken(tokenName = "MockToken") {
    const token = await deploy(tokenName);
    const swapper = await deploy("MockSwapper", T(1000));
    await fund.setToken(token.target, swapper.target);
    await time.increase(2n * DAY);
    await send(a, E(2));
    return { token, swapper };
  }

  beforeEach(async () => {
    [owner, payee, op, a, b, c] = await ethers.getSigners();
    fund = await deployFund();
  });

  describe("set up", () => {
    it("fixes the split and the deadline for good, and refuses bad values", async () => {
      expect(await fund.owner()).to.equal(owner.address);
      expect(await fund.payee()).to.equal(payee.address);
      expect(await fund.burnBps()).to.equal(5000);
      expect(await fund.tokenDeadline()).to.equal(deadline);
      expect(await fund.SWAPPER_DELAY()).to.equal(2n * DAY);
      expect(await fund.DEAD()).to.equal(DEAD);
      for (const k of ["token", "swapper", "pendingSwapper", "grid", "operator", "pendingOwner"]) expect(await fund[k](), k).to.equal(ethers.ZeroAddress);
      for (const k of ["burnReserve", "payeeOwed", "totalSpent", "totalBurned", "buyFrom", "floor", "swapperAt"]) expect(await fund[k](), k).to.equal(0);
      const F = await ethers.getContractFactory("BurnFund");
      const now = BigInt(await time.latest());
      await expect(F.deploy(ethers.ZeroAddress, 5000, now + DAY)).to.be.revertedWithCustomError(fund, "BadInput");
      await expect(F.deploy(payee.address, 10001, now + DAY)).to.be.revertedWithCustomError(fund, "BadInput");
      await expect(F.deploy(payee.address, 5000, now)).to.be.revertedWithCustomError(fund, "BadInput");        // already past
      await time.setNextBlockTimestamp(now + 100n);
      await expect(F.deploy(payee.address, 5000, now + 100n)).to.be.revertedWithCustomError(fund, "BadInput"); // not in the future
      await time.setNextBlockTimestamp(now + 200n);
      const edge = await F.deploy(payee.address, 10000, now + 201n); // one second ahead is the future
      expect(await edge.burnBps()).to.equal(10000);
      expect(await (await F.deploy(payee.address, 0, now + 10n * DAY)).burnBps()).to.equal(0);
      // Nothing in the interface can change the split or the deadline afterwards.
      const names = fund.interface.fragments.filter((f) => f.type === "function").map((f) => f.name);
      expect(names.some((n) => /burnBps|deadline/i.test(n) && n !== "burnBps" && n !== "tokenDeadline")).to.equal(false);
    });

    it("the only functions that change anything, and the only three that send HYPE out", async () => {
      const writes = fund.interface.fragments.filter((f) => f.type === "function" && f.stateMutability !== "view" && f.stateMutability !== "pure").map((f) => f.name).sort();
      expect(writes).to.deep.equal(["acceptOwner", "acceptSwapper", "buyAndBurn", "proposeOwner", "proposeSwapper", "returnToPlayers", "setFloor", "setGrid", "setOperator", "setPayee", "setToken", "withdraw"]);
      // withdraw pays the payee what is the payee's. buyAndBurn sends reserve to the swapper. returnToPlayers sends reserve to the Grid.
      for (const n of writes) expect(/sweep|rescue|drain|skim|recover/i.test(n), n).to.equal(false);
      expect(fund.interface.getFunction("buyAndBurn").format("minimal")).to.equal("function buyAndBurn(uint256,uint256)");
      expect(fund.interface.getFunction("setToken").format("minimal")).to.equal("function setToken(address,address)");
      expect(fund.interface.deploy.format("minimal")).to.equal("constructor(address,uint16,uint64)");
      // There is no fallback: a call with data, with or without HYPE, is refused.
      await expect(a.sendTransaction({ to: fund.target, value: 1n, data: "0x12345678" })).to.be.reverted;
      await expect(a.sendTransaction({ to: fund.target, data: "0x12345678" })).to.be.reverted;
    });

    it("moves ownership in two steps", async () => {
      await expect(fund.connect(a).proposeOwner(a.address)).to.be.revertedWithCustomError(fund, "NotOwner");
      await fund.proposeOwner(a.address);
      expect(await fund.owner()).to.equal(owner.address);
      await expect(fund.connect(b).acceptOwner()).to.be.revertedWithCustomError(fund, "NotOwner");
      await fund.setOperator(op.address); // still the owner until the new one accepts
      await fund.proposeOwner(b.address); // a mistyped address is corrected by proposing again
      await expect(fund.connect(a).acceptOwner()).to.be.revertedWithCustomError(fund, "NotOwner");
      await expect(fund.connect(b).acceptOwner()).to.emit(fund, "Setting").withArgs("owner", BigInt(b.address));
      expect(await fund.owner()).to.equal(b.address);
      expect(await fund.pendingOwner()).to.equal(ethers.ZeroAddress);
      await expect(fund.setOperator(a.address)).to.be.revertedWithCustomError(fund, "NotOwner");
      await fund.connect(b).setOperator(a.address);
    });

    it("every owner function refuses everyone else: a stranger, the payee and the operator", async () => {
      await fund.setOperator(op.address);
      const token = await deploy("MockToken");
      for (const who of [a, payee, op]) {
        const f = fund.connect(who);
        for (const call of [
          () => f.proposeOwner(who.address), () => f.setPayee(who.address), () => f.setGrid(who.address), () => f.setOperator(who.address),
          () => f.setToken(token.target, who.address), () => f.proposeSwapper(who.address), () => f.acceptSwapper(), () => f.setFloor(1),
        ]) await expect(call()).to.be.revertedWithCustomError(fund, "NotOwner");
      }
      // buyAndBurn: the owner and the operator only, and the operator only once the owner has set a floor price.
      const { swapper } = await withToken();
      for (const who of [a, payee]) await expect(fund.connect(who).buyAndBurn(E(0.1), 1)).to.be.revertedWithCustomError(fund, "NotAllowed");
      await expect(fund.connect(op).buyAndBurn(E(0.1), 1)).to.be.revertedWithCustomError(fund, "NotAllowed"); // no floor yet
      await fund.setFloor(1);
      for (const who of [a, payee]) await expect(fund.connect(who).buyAndBurn(E(0.1), 1)).to.be.revertedWithCustomError(fund, "NotAllowed");
      await fund.connect(op).buyAndBurn(E(0.1), 1);
      await fund.connect(owner).buyAndBurn(E(0.1), 1);
      await fund.setOperator(ethers.ZeroAddress); // the operator can be removed
      await expect(fund.connect(op).buyAndBurn(E(0.1), 1)).to.be.revertedWithCustomError(fund, "NotAllowed");
      expect(await bal(swapper.target)).to.equal(E(0.2));
    });

    it("the Grid and the token are named once", async () => {
      const token = await deploy("MockToken");
      const other = await deploy("MockToken");
      const swapper = await deploy("MockSwapper", T(1000));
      await expect(fund.setGrid(ethers.ZeroAddress)).to.be.revertedWithCustomError(fund, "BadInput");
      await expect(fund.setGrid(a.address)).to.emit(fund, "Setting").withArgs("grid", BigInt(a.address));
      await expect(fund.setGrid(b.address)).to.be.revertedWithCustomError(fund, "AlreadySet");
      expect(await fund.grid()).to.equal(a.address);
      await expect(fund.setToken(ethers.ZeroAddress, swapper.target)).to.be.revertedWithCustomError(fund, "BadInput");
      await expect(fund.setToken(token.target, ethers.ZeroAddress)).to.be.revertedWithCustomError(fund, "BadInput");
      await expect(fund.setToken(token.target, swapper.target)).to.emit(fund, "TokenSet").withArgs(token.target, swapper.target);
      expect([await fund.token(), await fund.swapper()]).to.deep.equal([token.target, swapper.target]);
      await expect(fund.setToken(other.target, swapper.target)).to.be.revertedWithCustomError(fund, "AlreadySet");
      await expect(fund.setToken(token.target, swapper.target)).to.be.revertedWithCustomError(fund, "AlreadySet");
      expect(await fund.token()).to.equal(token.target);
      await expect(fund.setPayee(ethers.ZeroAddress)).to.be.revertedWithCustomError(fund, "BadInput");
      await expect(fund.setPayee(c.address)).to.emit(fund, "Setting").withArgs("payee", BigInt(c.address));
    });
  });

  describe("money in", () => {
    it("splits every amount to the wei, rounding the burn part down, odd amounts included", async () => {
      fund = await deployFund(3333);
      let reserve = 0n, owed = 0n;
      for (const v of [1n, 2n, 3n, 4n, 10001n, 29999n, E(1) + 7n, E(0.123456789) + 1n, 3n * 10n ** 18n, 9999n]) {
        const toBurn = (v * 3333n) / 10000n;
        await expect(send(a, v)).to.emit(fund, "Received").withArgs(a.address, v, toBurn);
        reserve += toBurn;
        owed += v - toBurn;
        const s = await covered();
        expect([s.reserve, s.owed]).to.deep.equal([reserve, owed]);
      }
      // By hand: 1, 2 and 3 wei are too small for a third to be a whole wei, so the payee gets all of them. 4 wei: 1 and 3.
      // 10001 wei: 3333.3 rounds down to 3333, the payee gets 6668.
      expect((1n * 3333n) / 10000n).to.equal(0n);
      expect((4n * 3333n) / 10000n).to.equal(1n);
      expect((10001n * 3333n) / 10000n).to.equal(3333n);
    });

    it("a split of 0 gives everything to the payee and a split of 10000 everything to the burn", async () => {
      fund = await deployFund(0);
      await send(a, E(1) + 1n);
      expect([await fund.burnReserve(), await fund.payeeOwed()]).to.deep.equal([0n, E(1) + 1n]);
      fund = await deployFund(10000);
      await send(a, E(1) + 1n);
      expect([await fund.burnReserve(), await fund.payeeOwed()]).to.deep.equal([E(1) + 1n, 0n]);
      await send(a, 0n); // an empty send is harmless
      await covered();
    });

    it("end to end: the Grid's payTreasury pays the fund, which splits it, pays the payee and can send the rest back to the jackpot", async () => {
      const [, , , , , , keeper] = await ethers.getSigners();
      const G = await ethers.getContractFactory("Grid");
      const grid = await G.deploy(keeper.address, fund.target, COINS, CAPS);
      await grid.setJackpot(4000000000, 200); // no chance hits in this test
      await fund.setGrid(grid.target);
      const g = await grid.genesis();
      const r = (await grid.currentRound()) + 1n;
      await time.setNextBlockTimestamp(g + r * 60n);
      await grid.connect(a).enter(r, [0], [E(1) + 30n], { value: E(1) + 30n });
      await grid.connect(b).enter(r, [1], [E(3)], { value: E(3) });
      await time.increaseTo(g + (r + 2n) * 60n);
      await grid.connect(keeper).settle(r, ...prices(0));
      // Square 0 takes 1 HYPE and 30 wei of the 3 on square 1. Fee 0.1 HYPE and 3 wei. A fifth of it, rounded down,
      // to the jackpot: 0.02 HYPE. The treasury is owed the rest: 0.08 HYPE and 3 wei.
      const fee = E(0.08) + 3n;
      expect(await grid.treasuryOwed()).to.equal(fee);
      const tx = grid.connect(c).payTreasury(); // anyone can trigger it
      await expect(tx).to.changeEtherBalances([grid, fund], [-fee, fee]);
      await expect(tx).to.emit(fund, "Received").withArgs(grid.target, fee, E(0.04) + 1n);
      await expect(tx).to.emit(grid, "TreasuryPaid").withArgs(fund.target, fee);
      // Half of 0.08 HYPE and 3 wei: the burn part is 0.04 HYPE and 1 wei, the payee gets 0.04 HYPE and 2 wei.
      expect([await fund.burnReserve(), await fund.payeeOwed()]).to.deep.equal([E(0.04) + 1n, E(0.04) + 2n]);
      await covered();
      await expect(fund.connect(c).withdraw()).to.changeEtherBalance(payee, E(0.04) + 2n);
      // No token by the deadline: the part set aside goes into the Grid's jackpot.
      await expect(fund.connect(c).returnToPlayers()).to.be.revertedWithCustomError(fund, "TooEarly");
      await time.increaseTo(deadline);
      const back = fund.connect(c).returnToPlayers();
      await expect(back).to.changeEtherBalances([fund, grid], [-(E(0.04) + 1n), E(0.04) + 1n]);
      await expect(back).to.emit(grid, "JackpotSeeded").withArgs(fund.target, E(0.04) + 1n);
      await expect(back).to.emit(fund, "Returned").withArgs(grid.target, E(0.04) + 1n);
      expect(await grid.jackpot()).to.equal(E(0.02) + E(0.04) + 1n);
      expect(await bal(fund.target)).to.equal(0);
      // The Grid's own books still balance: a's unclaimed 1.9 HYPE and 57 wei, the 2 HYPE less 30 wei that b has
      // back, the jackpot, nothing else.
      expect([await grid.owed(a.address, [r]), await grid.owed(b.address, [r])]).to.deep.equal([E(1.9) + 57n, E(2) - 30n]);
      expect(await bal(grid.target)).to.equal((await grid.owed(a.address, [r])) + (await grid.owed(b.address, [r])) + (await grid.jackpot()));
    });
  });

  it("closed for fees already in, AS SPECIFIED for later ones: when the Grid's owner points the treasury elsewhere the fund is first paid what was collected for it, and fees collected afterwards pass it by", async () => {
    const [, , , , , , keeper] = await ethers.getSigners();
    const grid = await (await ethers.getContractFactory("Grid")).deploy(keeper.address, fund.target, COINS, CAPS);
    await grid.setJackpot(4000000000, 200);
    const g = await grid.genesis();
    const fees = async () => {
      const r = (await grid.currentRound()) + 1n;
      await time.setNextBlockTimestamp(g + r * 60n);
      await grid.connect(a).enter(r, [0], [E(1)], { value: E(1) });
      await grid.connect(b).enter(r, [1], [E(1)], { value: E(1) });
      await time.increaseTo(g + (r + 2n) * 60n);
      await grid.connect(keeper).settle(r, ...prices(0));
    };
    await fees();
    const tx = grid.setTreasury(c.address); // no notice. The fees already collected do not go with it:
    await expect(tx).to.changeEtherBalances([c, fund], [0, E(0.08)]);
    await expect(tx).to.emit(fund, "Received").withArgs(grid.target, E(0.08), E(0.04));
    expect(await fund.burnReserve()).to.equal(E(0.04));
    // From here on the Grid's fees are the new treasury's. Nothing in either contract can prevent that, the
    // change shows as a Setting event, and so nobody should be told that every fee of the Grid reaches the fund.
    await fees();
    await expect(grid.payTreasury()).to.changeEtherBalances([c, fund], [E(0.08), 0]);
    expect(await fund.burnReserve()).to.equal(E(0.04));
  });

  describe("withdraw", () => {
    it("pays the payee what it is owed, whoever calls, and nothing twice", async () => {
      await send(a, E(1) + 1n);
      await expect(fund.connect(b).withdraw()).to.emit(fund, "PayeePaid").withArgs(payee.address, E(0.5) + 1n);
      expect(await fund.payeeOwed()).to.equal(0);
      expect(await fund.burnReserve()).to.equal(E(0.5)); // the part set aside is not the payee's
      await covered();
      await expect(fund.withdraw()).to.be.revertedWithCustomError(fund, "NothingToPay");
      await send(a, E(0.2));
      await expect(fund.connect(payee).withdraw()).to.changeEtherBalance(payee, E(0.1)); // the payee can call it too
      await covered();
    });

    it("the owner can change the payee, and what was owed goes to the new one", async () => {
      await send(a, E(1));
      await fund.setPayee(c.address);
      await expect(fund.withdraw()).to.changeEtherBalances([c, payee], [E(0.5), 0]);
    });

    it("a payee that cannot be paid blocks nothing but its own payment, and nothing is written off", async () => {
      const refuser = await deploy("Refuser");
      await fund.setPayee(refuser.target);
      await send(a, E(1));
      await expect(fund.withdraw()).to.be.revertedWithCustomError(fund, "SendFailed");
      expect(await fund.payeeOwed()).to.equal(E(0.5));
      const { token } = await withToken();
      await fund.buyAndBurn(E(0.5), 1); // the burn side works on
      expect(await token.balanceOf(DEAD)).to.equal(T(500));
      await fund.setPayee(payee.address);
      await expect(fund.withdraw()).to.changeEtherBalance(payee, E(1.5));
      await covered();
    });
  });

  describe("buy and burn", () => {
    it("spends reserve on the token and sends everything bought to the dead address", async () => {
      await expect(fund.buyAndBurn(E(0.4), T(400))).to.be.revertedWithCustomError(fund, "NotSet"); // no token yet
      const { token, swapper } = await withToken();
      await fund.setOperator(op.address);
      await fund.setFloor(1);
      const tx = fund.connect(op).buyAndBurn(E(0.4), T(400));
      await expect(tx).to.changeEtherBalances([fund, swapper], [-E(0.4), E(0.4)]);
      await expect(tx).to.emit(fund, "Burned").withArgs(E(0.4), T(400));
      expect(await token.balanceOf(DEAD)).to.equal(T(400));
      expect(await token.balanceOf(fund.target)).to.equal(0);
      let s = await covered();
      expect([s.reserve, s.owed, s.spent, s.burned]).to.deep.equal([E(0.6), E(1), E(0.4), T(400)]);
      // The rest of it, to the wei.
      await fund.buyAndBurn(E(0.6), 1);
      s = await covered();
      expect([s.reserve, s.owed, s.spent, s.burned]).to.deep.equal([0n, E(1), E(1), T(1000)]);
      expect(await token.balanceOf(DEAD)).to.equal(T(1000));
      await expect(fund.buyAndBurn(1, 1)).to.be.revertedWithCustomError(fund, "BadInput"); // nothing left, and the payee's HYPE is out of reach
      await expect(fund.withdraw()).to.changeEtherBalance(payee, E(1));
    });

    it("refuses an amount of 0, more than the reserve, and a minimum of 0", async () => {
      await withToken();
      await expect(fund.buyAndBurn(0, 1)).to.be.revertedWithCustomError(fund, "BadInput");
      await expect(fund.buyAndBurn(E(1) + 1n, 1)).to.be.revertedWithCustomError(fund, "BadInput"); // one wei into the payee's money
      await expect(fund.buyAndBurn(E(2), 1)).to.be.revertedWithCustomError(fund, "BadInput");
      await expect(fund.buyAndBurn(E(0.5), 0)).to.be.revertedWithCustomError(fund, "BadInput");
      const s = await covered();
      expect([s.reserve, s.owed, s.spent, s.burned]).to.deep.equal([E(1), E(1), 0n, 0n]);
    });

    it("counts what arrived, not what the swapper says, and burns only that", async () => {
      const { token, swapper } = await withToken();
      await token.mint(fund.target, T(77)); // tokens someone sent to the fund earlier are left alone
      await swapper.setRate(T(250));
      await expect(fund.buyAndBurn(E(0.2), T(50))).to.emit(fund, "Burned").withArgs(E(0.2), T(50));
      expect(await token.balanceOf(DEAD)).to.equal(T(50));
      expect(await token.balanceOf(fund.target)).to.equal(T(77));
      await expect(fund.buyAndBurn(E(0.2), T(50) + 1n)).to.be.revertedWithCustomError(fund, "SwapShort"); // the rate gives exactly 50
    });

    for (const [label, mode, error] of [
      ["delivers one unit less than the minimum and says it delivered it", SHORT, "SwapShort"],
      ["keeps the HYPE and delivers nothing", NOTHING, "SwapShort"],
      ["keeps the HYPE, delivers nothing and lies in its answer", LIES, "SwapShort"],
      ["reverts", REVERTS, null],
    ]) {
      it("a swapper that " + label + ": the whole call reverts and nothing has moved", async () => {
        const { token, swapper } = await withToken();
        await swapper.setMode(mode);
        const before = await covered();
        const call = fund.buyAndBurn(E(0.4), T(400));
        if (error) await expect(call).to.be.revertedWithCustomError(fund, error);
        else await expect(call).to.be.revertedWith("swap failed");
        expect(await covered()).to.deep.equal(before);
        expect(await bal(swapper.target)).to.equal(0);
        expect(await token.balanceOf(DEAD)).to.equal(0);
        // Back to honest: the same call goes through, so nothing was left half done.
        await swapper.setMode(HONEST);
        await fund.buyAndBurn(E(0.4), T(400));
        expect(await token.balanceOf(DEAD)).to.equal(T(400));
        await covered();
      });
    }

    it("a swapper that calls back into the fund is kept out of all three doors, and the buy itself completes cleanly", async () => {
      const { token, swapper } = await withToken();
      await fund.setOperator(swapper.target); // so that only the lock stands between the swapper and a second buy
      await fund.setGrid((await deploy("HostileGrid")).target);
      await swapper.setMode(REENTERS);
      await fund.buyAndBurn(E(0.4), T(400));
      expect([await swapper.triedBuy(), await swapper.triedWithdraw(), await swapper.triedReturn()]).to.deep.equal([2n, 2n, 2n]);
      const s = await covered();
      expect([s.reserve, s.owed, s.spent, s.burned]).to.deep.equal([E(0.6), E(1), E(0.4), T(400)]);
      expect(await token.balanceOf(DEAD)).to.equal(T(400));
    });

    it("closed, was REPORTED: HYPE a swapper sends back during a buy returns whole to the part set aside, and only what was spent is counted", async () => {
      // HYPE that arrives while a buy is running left the part set aside a moment ago. It is not income, so it is
      // not split: none of it goes to the payee.
      const { token, swapper } = await withToken();
      await swapper.setMode(REFUNDS);
      const tx = fund.buyAndBurn(E(0.4), T(400)); // the swapper hands the 0.4 back and still delivers
      await expect(tx).to.emit(fund, "Received").withArgs(swapper.target, E(0.4), E(0.4));
      await expect(tx).to.emit(fund, "Burned").withArgs(0, T(400));
      await expect(tx).to.changeEtherBalances([fund, swapper], [0, 0]);
      let s = await covered();                // the books balance
      expect(s.reserve).to.equal(E(1));       // 1 - 0.4 + the 0.4 sent back
      expect(s.owed).to.equal(E(1));          // the payee is owed what it was owed before
      expect(s.spent).to.equal(0);            // and nothing was spent
      expect(s.burned).to.equal(T(400));
      expect(await token.balanceOf(DEAD)).to.equal(T(400));
      // The exception ends with the buy: what arrives afterwards is income and is split as always.
      await expect(send(a, E(1))).to.emit(fund, "Received").withArgs(a.address, E(1), E(0.5));
      s = await covered();
      expect([s.reserve, s.owed]).to.deep.equal([E(1.5), E(1.5)]);
    });

    it("a route that sends back part of the HYPE: the part comes back whole, the rest counts as spent", async () => {
      const token = await deploy("MockToken");
      const route = await deploy("ExactOutSwapper", T(1000)); // buys exactly minOut and refunds what it did not need
      await fund.setToken(token.target, route.target);
      await time.increase(2n * DAY);
      await send(a, E(2));
      // 300 tokens cost 0.3 HYPE at 1000 a HYPE. The buy offers 0.8: 0.5 comes back.
      const tx = fund.buyAndBurn(E(0.8), T(300));
      await expect(tx).to.changeEtherBalances([fund, route], [-E(0.3), E(0.3)]);
      await expect(tx).to.emit(fund, "Burned").withArgs(E(0.3), T(300));
      const s = await covered();
      expect([s.reserve, s.owed, s.spent, s.burned]).to.deep.equal([E(0.7), E(1), E(0.3), T(300)]);
      expect(await token.balanceOf(DEAD)).to.equal(T(300));
    });

    it("the floor: the owner sets the fewest tokens a buy must ask for per HYPE, and neither the operator nor the owner can buy below it", async () => {
      const { token, swapper } = await withToken(); // the market price here is 1000 tokens per HYPE
      await fund.setOperator(op.address);
      await expect(fund.connect(op).setFloor(1)).to.be.revertedWithCustomError(fund, "NotOwner");
      // With no floor the operator cannot buy, whatever minimum it asks for. The owner can.
      await expect(fund.connect(op).buyAndBurn(E(0.1), T(100))).to.be.revertedWithCustomError(fund, "NotAllowed");
      await fund.buyAndBurn(E(0.1), 1);
      await expect(fund.setFloor(T(900))).to.emit(fund, "Setting").withArgs("floor", T(900));
      expect(await fund.floor()).to.equal(T(900));
      // 0.4 HYPE at a floor of 900 a HYPE: the least a buy may ask for is 360 tokens, to the unit.
      for (const who of [op, owner]) {
        await expect(fund.connect(who).buyAndBurn(E(0.4), 1)).to.be.revertedWithCustomError(fund, "BadInput");
        await expect(fund.connect(who).buyAndBurn(E(0.4), T(360) - 1n)).to.be.revertedWithCustomError(fund, "BadInput");
      }
      await expect(fund.connect(op).buyAndBurn(E(0.4), T(360))).to.emit(fund, "Burned").withArgs(E(0.4), T(400));
      // A route that delivers under the floor makes the buy revert, as any short delivery does.
      await swapper.setRate(T(800));
      await expect(fund.connect(op).buyAndBurn(E(0.1), T(90))).to.be.revertedWithCustomError(fund, "SwapShort");
      await expect(fund.buyAndBurn(E(0.1), T(90))).to.be.revertedWithCustomError(fund, "SwapShort");
      // The floor acts at once, both ways. Lowered, the buy goes through. Set to 0, the operator is out again.
      await fund.setFloor(T(800));
      await fund.connect(op).buyAndBurn(E(0.1), T(80));
      await fund.setFloor(0);
      await expect(fund.connect(op).buyAndBurn(E(0.1), T(80))).to.be.revertedWithCustomError(fund, "NotAllowed");
      await fund.buyAndBurn(E(0.1), 1);
      expect(await token.balanceOf(DEAD)).to.equal(T(100) + T(400) + T(80) + T(80));
      await covered();
    });

    it("a swapper address with no code cannot be paid: the buy reverts and the reserve stays", async () => {
      const token = await deploy("MockToken");
      await fund.setToken(token.target, c.address); // a plain wallet named as the swap route
      await time.increase(2n * DAY);                // past the two days, so it is the missing code that stops the buy
      await send(a, E(2));
      const before = await covered();
      await expect(fund.buyAndBurn(E(1), 1)).to.be.revertedWithoutReason();
      expect(await covered()).to.deep.equal(before);
    });

    it("the first route waits two days like every later one. AS SPECIFIED beyond that: the rule is only as good as the owner's choice of token and route", async () => {
      // Nothing on chain ties `token` to a real project token or `swapper` to a real market. What the contract adds
      // is notice: a route, the first one included, can be used only two days after it showed on chain.
      await send(a, E(2));
      const token = await deploy("MockToken");
      const route = await deploy("MockSwapper", 1n); // keeps the HYPE it is sent and hands out tokens that cost it nothing
      const tx = await fund.setToken(token.target, route.target);
      const from = BigInt((await ethers.provider.getBlock(tx.blockNumber)).timestamp) + 2n * DAY;
      expect(await fund.buyFrom()).to.equal(from);
      await expect(fund.buyAndBurn(E(1), 1)).to.be.revertedWithCustomError(fund, "TooEarly");
      await fund.setOperator(op.address);
      await fund.setFloor(1);
      await expect(fund.connect(op).buyAndBurn(E(1), 1)).to.be.revertedWithCustomError(fund, "TooEarly");
      await time.setNextBlockTimestamp(from - 1n);
      await expect(fund.buyAndBurn(E(1), 1)).to.be.revertedWithCustomError(fund, "TooEarly");
      expect([await fund.burnReserve(), await bal(route.target)]).to.deep.equal([E(1), 0n]);
      // After the two days an owner who named a token and a route of its own can move the whole reserve. This is
      // the trust the fund's header names, and it is why the token, the route and its code have to be read.
      await time.setNextBlockTimestamp(from);
      await expect(fund.buyAndBurn(E(1), 1)).to.changeEtherBalances([fund, route], [-E(1), E(1)]);
      expect(await fund.burnReserve()).to.equal(0);
      expect(await token.balanceOf(DEAD)).to.equal(1n); // one token unit "burned"
      await covered();                                    // the payee's half is untouched
    });

    it("a token whose transfer returns nothing is burned all the same", async () => {
      const { token } = await withToken("MockTokenNoReturn");
      await expect(fund.buyAndBurn(E(0.4), T(400))).to.emit(fund, "Burned").withArgs(E(0.4), T(400));
      expect(await token.balanceOf(DEAD)).to.equal(T(400));
      expect(await token.balanceOf(fund.target)).to.equal(0);
      await covered();
    });

    it("a token whose transfer returns false reverts the whole buy", async () => {
      const { token, swapper } = await withToken("MockTokenFalse");
      const before = await covered();
      await expect(fund.buyAndBurn(E(0.4), T(400))).to.be.revertedWithCustomError(fund, "TokenFailed");
      expect(await covered()).to.deep.equal(before);
      expect(await bal(swapper.target)).to.equal(0);
      expect(await token.balanceOf(fund.target)).to.equal(0); // the tokens minted during the failed call are gone with it
    });

    it("a token that answers with something that is not true reverts the buy; exactly true passes", async () => {
      const { token } = await withToken("MockTokenOddReturn");
      for (const answer of [2n, 0n, 2n ** 255n]) {
        await token.setAnswer(answer);
        await expect(fund.buyAndBurn(E(0.1), 1), "answer " + answer).to.be.revertedWithCustomError(fund, "TokenFailed");
      }
      await token.setAnswer(1);
      await fund.buyAndBurn(E(0.1), 1);
      expect(await token.balanceOf(DEAD)).to.equal(T(100));
      await covered();
    });

    it("an address with no code as the token makes every buy revert (and the reserve can then never be spent)", async () => {
      const swapper = await deploy("MockSwapper", T(1000));
      await fund.setToken(a.address, swapper.target);
      await time.increase(2n * DAY); // past the two days, so it is the missing code that stops the buy
      await send(b, E(2));
      await expect(fund.buyAndBurn(E(0.1), 1)).to.be.revertedWithoutReason();
      await time.increaseTo(deadline);
      await fund.setGrid((await deploy("HostileGrid")).target);
      await expect(fund.returnToPlayers()).to.be.revertedWithCustomError(fund, "AlreadySet"); // naming a token closed this for good
      const s = await covered();
      expect(s.reserve).to.equal(E(1));
    });
  });

  describe("swap route", () => {
    it("can only be changed with two days of notice", async () => {
      const next = await deploy("MockSwapper", T(2000));
      await expect(fund.proposeSwapper(next.target)).to.be.revertedWithCustomError(fund, "NotSet"); // there is no route to change before a token is named
      const { token, swapper } = await withToken();
      await expect(fund.acceptSwapper()).to.be.revertedWithCustomError(fund, "NotSet"); // nothing proposed
      const tx = await fund.proposeSwapper(next.target);
      const at = BigInt((await ethers.provider.getBlock(tx.blockNumber)).timestamp) + 2n * DAY;
      await expect(tx).to.emit(fund, "SwapperProposed").withArgs(next.target, at);
      expect([await fund.pendingSwapper(), await fund.swapperAt()]).to.deep.equal([next.target, at]);
      await expect(fund.acceptSwapper()).to.be.revertedWithCustomError(fund, "TooEarly");
      // The old route keeps working through the notice.
      await fund.buyAndBurn(E(0.1), T(100));
      expect(await bal(swapper.target)).to.equal(E(0.1));
      await time.setNextBlockTimestamp(at - 1n);
      await expect(fund.acceptSwapper()).to.be.revertedWithCustomError(fund, "TooEarly");
      await time.setNextBlockTimestamp(at);
      await expect(fund.acceptSwapper()).to.emit(fund, "SwapperSet").withArgs(next.target);
      expect([await fund.swapper(), await fund.pendingSwapper()]).to.deep.equal([next.target, ethers.ZeroAddress]);
      await expect(fund.acceptSwapper()).to.be.revertedWithCustomError(fund, "NotSet");
      await fund.buyAndBurn(E(0.1), T(200)); // the new route, at its own rate
      expect(await bal(next.target)).to.equal(E(0.1));
      expect(await token.balanceOf(DEAD)).to.equal(T(300));
      expect(await fund.token()).to.equal(token.target); // the token itself never changes
    });

    it("a new proposal starts the clock again, and proposing nobody cancels", async () => {
      await withToken();
      const s1 = await deploy("MockSwapper", T(1));
      const s2 = await deploy("MockSwapper", T(2));
      await fund.proposeSwapper(s1.target);
      await time.increase(2n * DAY - 10n);
      await fund.proposeSwapper(s2.target); // replaces the first, and waits two days of its own
      await time.increase(100n);
      await expect(fund.acceptSwapper()).to.be.revertedWithCustomError(fund, "TooEarly");
      await time.increase(2n * DAY);
      await fund.proposeSwapper(ethers.ZeroAddress);
      await time.increase(3n * DAY);
      await expect(fund.acceptSwapper()).to.be.revertedWithCustomError(fund, "NotSet");
      expect(await fund.swapper()).to.not.equal(s2.target);
    });
  });

  describe("return to players", () => {
    let grid;
    beforeEach(async () => { grid = await deploy("HostileGrid"); });

    it("needs the deadline to have passed, a Grid, something to return, and no token", async () => {
      await send(a, E(2));
      await expect(fund.returnToPlayers()).to.be.revertedWithCustomError(fund, "TooEarly");
      await time.setNextBlockTimestamp(deadline - 1n);
      await expect(fund.returnToPlayers()).to.be.revertedWithCustomError(fund, "TooEarly");
      await time.setNextBlockTimestamp(deadline);
      await expect(fund.returnToPlayers()).to.be.revertedWithCustomError(fund, "NotSet"); // no Grid named
      await fund.setGrid(grid.target);
      const tx = fund.connect(c).returnToPlayers(); // anyone
      await expect(tx).to.changeEtherBalances([fund, grid], [-E(1), E(1)]);
      await expect(tx).to.emit(fund, "Returned").withArgs(grid.target, E(1));
      expect(await grid.seeded()).to.equal(E(1));
      let s = await covered();
      expect([s.reserve, s.owed]).to.deep.equal([0n, E(1)]); // the payee's part is untouched
      await expect(fund.returnToPlayers()).to.be.revertedWithCustomError(fund, "NothingToPay");
      // Fees keep arriving, and each time the part set aside can be sent on again.
      await send(a, E(0.5) + 1n);
      await expect(fund.connect(a).returnToPlayers()).to.changeEtherBalance(grid, E(0.25));
      s = await covered();
      expect([s.reserve, s.owed]).to.deep.equal([0n, E(1.25) + 1n]);
    });

    it("is closed for good once a token is named, before the deadline or after it", async () => {
      await fund.setGrid(grid.target);
      await withToken();
      await expect(fund.returnToPlayers()).to.be.revertedWithCustomError(fund, "AlreadySet");
      await time.increaseTo(deadline + 10n * DAY);
      await expect(fund.returnToPlayers()).to.be.revertedWithCustomError(fund, "AlreadySet");
      await fund.buyAndBurn(E(1), 1); // the reserve is still good for its one purpose
      expect(await grid.seeded()).to.equal(0);
    });

    it("closed, was REPORTED: from the deadline on no token can be named, so the way back stays open. One second before, a token still closes it", async () => {
      const token = await deploy("MockToken");
      const swapper = await deploy("MockSwapper", T(1000));
      // A second fund with the same deadline to the second, for the other side of the line.
      const early = await (await ethers.getContractFactory("BurnFund")).deploy(payee.address, 5000, deadline);
      await early.setGrid(grid.target);
      await a.sendTransaction({ to: early.target, value: E(2) });
      await fund.setGrid(grid.target);
      await send(a, E(2));
      // One second before the deadline: the token is named, and that closes the way back for good.
      await time.setNextBlockTimestamp(deadline - 1n);
      await early.setToken(token.target, swapper.target);
      // At the deadline, to the second, and any time after: refused.
      await time.setNextBlockTimestamp(deadline);
      await expect(fund.setToken(token.target, swapper.target)).to.be.revertedWithCustomError(fund, "TooLate");
      await time.increaseTo(deadline + DAY);
      await expect(fund.setToken(token.target, swapper.target)).to.be.revertedWithCustomError(fund, "TooLate");
      expect([await fund.token(), await fund.swapper(), await fund.buyFrom()]).to.deep.equal([ethers.ZeroAddress, ethers.ZeroAddress, 0n]);
      await expect(fund.connect(c).returnToPlayers()).to.changeEtherBalance(grid, E(1));
      // With no token there is no route to propose either, so nothing can ever be bought through this fund.
      // Whatever it sets aside from here on can only go the same way.
      await expect(fund.proposeSwapper(swapper.target)).to.be.revertedWithCustomError(fund, "NotSet");
      await send(a, E(1));
      await expect(fund.buyAndBurn(E(0.5), 1)).to.be.revertedWithCustomError(fund, "NotSet");
      await expect(fund.connect(c).returnToPlayers()).to.changeEtherBalance(grid, E(0.5));
      // The fund that named its token in time: no way back, and its part set aside buys the token.
      await time.increaseTo(deadline + 10n * DAY);
      await expect(early.connect(c).returnToPlayers()).to.be.revertedWithCustomError(early, "AlreadySet");
      await early.buyAndBurn(E(1), 1);
      expect(await token.balanceOf(DEAD)).to.equal(T(1000));
    });

    it("a Grid that calls back while it is being paid is kept out", async () => {
      await fund.setGrid(grid.target);
      await fund.setOperator(grid.target);
      await send(a, E(2));
      await time.increaseTo(deadline);
      await fund.returnToPlayers();
      expect([await grid.triedBuy(), await grid.triedWithdraw(), await grid.triedReturn()]).to.deep.equal([2n, 2n, 2n]);
      const s = await covered();
      expect([s.reserve, s.owed]).to.deep.equal([0n, E(1)]);
      expect(await grid.seeded()).to.equal(E(1));
    });
  });

  describe("hostile payee and stray HYPE", () => {
    it("a payee that calls back while it is being paid is kept out of all three doors and is paid once", async () => {
      const hostile = await deploy("HostilePayee");
      await hostile.setFund(fund.target);
      await fund.setPayee(hostile.target);
      await fund.setOperator(hostile.target); // so that only the lock stands in its way
      await fund.setGrid((await deploy("HostileGrid")).target);
      await withToken();
      await time.increaseTo(deadline);
      await expect(fund.connect(a).withdraw()).to.changeEtherBalances([fund, hostile], [-E(1), E(1)]);
      expect([await hostile.triedBuy(), await hostile.triedWithdraw(), await hostile.triedReturn()]).to.deep.equal([2n, 2n, 2n]);
      const s = await covered();
      expect([s.reserve, s.owed, s.spent]).to.deep.equal([E(1), 0n, 0n]);
    });

    it("the same payee with no token named, after the deadline: it cannot push the reserve out from inside its own payment either", async () => {
      // Here returnToPlayers would go through if it were called from outside: no token, deadline passed, Grid named,
      // reserve not empty. From inside withdraw only the lock stops it.
      const hostile = await deploy("HostilePayee");
      const grid = await deploy("HostileGrid");
      await hostile.setFund(fund.target);
      await fund.setPayee(hostile.target);
      await fund.setGrid(grid.target);
      await send(a, E(2));
      await time.increaseTo(deadline);
      await fund.connect(a).withdraw();
      expect(await hostile.triedReturn()).to.equal(2);
      expect(await grid.seeded()).to.equal(0);
      let s = await covered();
      expect([s.reserve, s.owed]).to.deep.equal([E(1), 0n]);
      await fund.connect(a).returnToPlayers(); // from outside, a moment later, it works
      expect(await grid.seeded()).to.equal(E(1));
      s = await covered();
      expect([s.reserve, s.owed]).to.deep.equal([0n, 0n]);
    });

    it("HYPE forced into the contract belongs to nobody: it is not counted, and no function can take it out", async () => {
      // HYPE can reach a contract without its receive function running (a self-destructing contract can push it,
      // for one). The test network is simply told the balance is 3 higher.
      await send(a, E(2));
      await ethers.provider.send("hardhat_setBalance", [fund.target, ethers.toQuantity(E(5))]);
      expect(await bal(fund.target)).to.equal(E(5));
      await covered(E(3)); // 3 more than promised: the rule is "at least", and it holds
      await fund.withdraw();
      await covered(E(3));
      const { token } = await withToken();
      await expect(fund.buyAndBurn(E(2) + 1n, 1)).to.be.revertedWithCustomError(fund, "BadInput"); // the reserve is 2, the stray 3 does not raise it
      await fund.buyAndBurn(E(2), 1);
      await fund.withdraw();
      expect(await bal(fund.target)).to.equal(E(3)); // stuck for good
      expect(await token.balanceOf(DEAD)).to.equal(T(2000));
    });
  });

  it("300 random steps: the balance always equals the reserve plus what the payee is owed, and every wei is accounted for", async () => {
    // Two funds, 150 steps each, because one fund cannot do both any more: the first passes its deadline with no
    // token, so its part set aside goes back to the jackpot, and the second names a token in time, so its part
    // set aside is spent on buys, some of them through a route that sends the HYPE back.
    const token = await deploy("MockToken");
    const swapper = await deploy("MockSwapper", T(123));
    const grid = await deploy("HostileGrid");
    let seed = 99n;
    const rand = (n) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n; return Number((seed >> 20n) % BigInt(n)); };
    const seen = { in: 0, out: 0, buys: 0, refundBuys: 0, failedBuys: 0, underFloor: 0, returns: 0 };
    let burnedAll = 0n, spentAll = 0n, returnedAll = 0n;
    for (const withBuys of [false, true]) {
      fund = await deployFund(3700, 3n);
      await fund.setGrid(grid.target);
      await fund.setOperator(op.address);
      await fund.setFloor(T(100)); // under the route's 123 tokens per HYPE
      const m = { reserve: 0n, owed: 0n, spent: 0n, burned: 0n, received: 0n, paidOut: 0n, returned: 0n, hasToken: false };
      if (withBuys) { await fund.setToken(token.target, swapper.target); m.hasToken = true; await time.increase(2n * DAY); }
      for (let k = 0; k < 150; k++) {
        if (!withBuys && k === 60) await time.increaseTo(deadline);
        const what = rand(10);
        if (what < 4) {
          const v = [1n, 3n, BigInt(1 + rand(100000)), E(1 + rand(300)) / 1000n + BigInt(rand(977))][rand(4)];
          await send([a, b, c][rand(3)], v);
          const toBurn = (v * 3700n) / 10000n;
          m.reserve += toBurn; m.owed += v - toBurn; m.received += v;
          seen.in++;
        } else if (what < 6) {
          if (m.owed === 0n) await expect(fund.withdraw()).to.be.revertedWithCustomError(fund, "NothingToPay");
          else { await expect(fund.connect(a).withdraw()).to.changeEtherBalance(payee, m.owed); m.paidOut += m.owed; m.owed = 0n; seen.out++; }
        } else if (what < 9) {
          if (!m.hasToken) {
            await expect(fund.connect(op).buyAndBurn(1, 1)).to.be.revertedWithCustomError(fund, "NotSet");
            if (k >= 60 && m.reserve > 0n) { await fund.connect(b).returnToPlayers(); m.returned += m.reserve; m.reserve = 0n; seen.returns++; }
          } else if (m.reserve === 0n) {
            await expect(fund.connect(op).buyAndBurn(1, 1)).to.be.revertedWithCustomError(fund, "BadInput");
          } else {
            let amount = rand(3) === 0 ? m.reserve : (m.reserve * BigInt(1 + rand(99))) / 100n + 1n; // all of it, or a part
            if (amount > m.reserve) amount = m.reserve;
            const out = (amount * T(123)) / E(1);
            const mode = [HONEST, HONEST, HONEST, SHORT, NOTHING, LIES, REVERTS, REFUNDS][rand(8)];
            await swapper.setMode(mode);
            if (rand(6) === 0) {
              // Asking for one token unit less than the floor allows: refused before anything moves, whatever the route would do.
              const under = (amount * T(100)) / E(1) - 1n;
              await expect(fund.connect(op).buyAndBurn(amount, under > 0n ? under : 1n)).to.be.revertedWithCustomError(fund, "BadInput");
              seen.underFloor++;
            } else if (mode === HONEST) {
              await fund.connect(op).buyAndBurn(amount, out);
              m.reserve -= amount; m.spent += amount; m.burned += out;
              seen.buys++;
            } else if (mode === REFUNDS) {
              // The route delivers and hands every wei back: the reserve is whole again and nothing was spent.
              await expect(fund.connect(op).buyAndBurn(amount, out)).to.emit(fund, "Burned").withArgs(0, out);
              m.burned += out;
              seen.refundBuys++;
            } else {
              await expect(fund.connect(op).buyAndBurn(amount, out)).to.be.reverted;
              seen.failedBuys++;
            }
          }
        } else if (m.hasToken) {
          await expect(fund.returnToPlayers()).to.be.revertedWithCustomError(fund, "AlreadySet");
        }
        const s = await covered();
        expect([s.reserve, s.owed, s.spent, s.burned], "step " + k).to.deep.equal([m.reserve, m.owed, m.spent, m.burned]);
        // Everything that ever came in is either still here or went out through one of the three doors.
        expect(m.received, "step " + k).to.equal(s.balance + m.paidOut + m.spent + m.returned);
      }
      burnedAll += m.burned; spentAll += m.spent; returnedAll += m.returned;
    }
    expect(await token.balanceOf(DEAD)).to.equal(burnedAll);
    expect(await bal(swapper.target)).to.equal(spentAll);
    expect(await grid.seeded()).to.equal(returnedAll);
    for (const k of Object.keys(seen)) expect(seen[k], k).to.be.gt(0);
    console.log("      " + seen.in + " receipts, " + seen.out + " payee payouts, " + seen.buys + " buys, " + seen.refundBuys + " buys the route handed back, " + seen.failedBuys + " failed buys, "
      + seen.underFloor + " refused under the floor, " + seen.returns + " returns to the jackpot");
  });
});
