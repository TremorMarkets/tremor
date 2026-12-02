// BurnFundV2 + V4BuyRoute + BurnSink against the REAL Elysium state (chain 99901), on a local fork. Nothing is sent
// to the real chain: the fork only reads. Run: FORK=1 npx hardhat test test-next/BurnV2.fork.test.js
// (FORK_BLOCK=<n> pins a block). Without FORK=1 this file skips itself.
const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const FORK = process.env.FORK === "1";
const TREMOR = "0x5b601A07748cE9868dD46012EbC7F7ecFb640871";
const WHYPE = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
const HOOK = "0xe0dEF4221b9840a610D4e7d55812a79A6431a8eC";
const ROUTER = "0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a";
const QUOTER = "0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5";
const FEE = 0x800000, TICK = 200;
const E = (x) => ethers.parseEther(String(x));
const DAY = 86400n;
const f18 = (x) => Number(ethers.formatEther(x)).toLocaleString("en", { maximumFractionDigits: 4 });

(FORK ? describe : describe.skip)(FORK ? "BurnFundV2 on a fork of Elysium" : "BurnFundV2 on a fork (SKIPPED: set FORK=1 to run, e.g. FORK=1 npx hardhat test test-next/BurnV2.fork.test.js)", function () {
  this.timeout(600000);
  let owner, payee, a, b, tremor, quoter, route, sink;

  const quote = async (wei) =>
    (await quoter.quoteExactInputSingle.staticCall([[TREMOR, WHYPE, FEE, TICK, HOOK], false, wei, "0x"]))[0];
  const bal = (x) => ethers.provider.getBalance(x);

  before(async () => {
    [owner, payee, a, b] = await ethers.getSigners();
    for (const s of [owner, payee, a, b]) await network.provider.send("hardhat_setBalance", [s.address, "0x" + E(1000).toString(16)]);
    tremor = await ethers.getContractAt(["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)", "error InvalidRecipient()"], TREMOR);
    quoter = new ethers.Contract(QUOTER, ["function quoteExactInputSingle(((address,address,uint24,int24,address),bool,uint128,bytes)) returns (uint256,uint256)"], ethers.provider);
    expect(Number((await ethers.provider.getNetwork()).chainId)).to.equal(31337); // the fork keeps the local chain id
    expect(await ethers.provider.getCode(TREMOR)).to.not.equal("0x"); // real state is there
    expect(await ethers.provider.getCode(ROUTER)).to.not.equal("0x");
    route = await (await ethers.getContractFactory("V4BuyRoute")).deploy(ROUTER, WHYPE, TREMOR, HOOK, FEE, TICK);
    sink = await (await ethers.getContractFactory("BurnSink")).deploy();
    console.log("      forked block", await ethers.provider.getBlockNumber());
  });

  const left = async () => ({ hype: await bal(route.target), whype: await (await ethers.getContractAt(["function balanceOf(address) view returns (uint256)"], WHYPE)).balanceOf(route.target), tremor: await tremor.balanceOf(route.target) });

  describe("the route alone", () => {
    it("delivers TREMOR to the caller, close to the quoter, and keeps nothing", async () => {
      const q = await quote(E(0.001));
      const before = await tremor.balanceOf(a.address);
      const minOut = q * 95n / 100n;
      await route.connect(a).swap(TREMOR, minOut, { value: E(0.001) });
      const got = (await tremor.balanceOf(a.address)) - before;
      console.log(`      quote ${f18(q)} TREMOR, received ${f18(got)}`);
      expect(got).to.be.gte(minOut);
      expect(got).to.be.gte(q * 99n / 100n);
      expect(got).to.be.lte(q * 101n / 100n);
      expect(await left()).to.deep.equal({ hype: 0n, whype: 0n, tremor: 0n });
    });

    it("minOut one unit above what arrives reverts, exactly at it passes", async () => {
      const q = await quote(E(0.001));
      // Find what a buy delivers right now by a static call of the same swap from a contract-free account.
      const exact = await route.connect(a).swap.staticCall(TREMOR, q * 90n / 100n, { value: E(0.001) });
      // The refusal comes from the router: V4TooLittleReceived(min, actual), selector 0x8b063d73.
      let data = null;
      try { await route.connect(a).swap.staticCall(TREMOR, exact + 1n, { value: E(0.001) }); } catch (e) { data = e.data; }
      expect(data, "must revert").to.be.a("string");
      expect(data.slice(0, 10)).to.equal("0x8b063d73");
      await expect(route.connect(a).swap(TREMOR, exact + 1n, { value: E(0.001) })).to.be.reverted;
      await route.connect(a).swap(TREMOR, exact, { value: E(0.001) });
    });

    it("refuses another token, zero HYPE, and HYPE sent in by a stranger", async () => {
      await expect(route.connect(a).swap(WHYPE, 1, { value: E(0.001) })).to.be.revertedWithCustomError(route, "WrongToken");
      await expect(route.connect(a).swap(TREMOR, 1, { value: 0 })).to.be.revertedWithCustomError(route, "NothingSent");
      await expect(a.sendTransaction({ to: route.target, value: 1n })).to.be.revertedWithCustomError(route, "NotRouter");
      expect(await left()).to.deep.equal({ hype: 0n, whype: 0n, tremor: 0n });
    });
  });

  describe("the whole path", () => {
    async function setup(name, ...extra) {
      const now = BigInt(await time.latest());
      const fund = await (await ethers.getContractFactory(name)).deploy(payee.address, 10000, now + 30n * DAY, ...extra);
      await a.sendTransaction({ to: fund.target, value: E(1) }); // the way the Grid pays: a plain send
      await fund.setToken(TREMOR, route.target);
      await time.increase(2n * DAY + 60n);
      return fund;
    }

    it("BurnFundV2: buys, sends to the sink, books balance, a second buy works", async () => {
      const fund = await setup("BurnFundV2", sink.target);
      expect(await fund.sink()).to.equal(sink.target);
      expect(await fund.burnReserve()).to.equal(E(1));
      const amount = E(0.01);
      for (let i = 0; i < 2; i++) {
        const q = await quote(amount);
        const minOut = q * 95n / 100n;
        const sinkBefore = await tremor.balanceOf(sink.target), reserveBefore = await fund.burnReserve(), spentBefore = await fund.totalSpent(), burnedBefore = await fund.totalBurned();
        const rc = await (await fund.buyAndBurn(amount, minOut)).wait();
        const ev = rc.logs.map((l) => { try { return fund.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "Burned");
        const [spent, burned] = ev.args;
        console.log(`      buy ${i + 1}: spent ${f18(spent)} HYPE, burned ${f18(burned)} TREMOR (quote ${f18(q)})`);
        expect(spent).to.equal(amount);
        expect(burned).to.be.gte(minOut);
        expect((await tremor.balanceOf(sink.target)) - sinkBefore).to.equal(burned);
        expect(await fund.totalBurned()).to.equal(burnedBefore + burned);
        expect(await fund.totalSpent()).to.equal(spentBefore + spent);
        expect(await fund.burnReserve()).to.equal(reserveBefore - spent);
        expect(await tremor.balanceOf(fund.target)).to.equal(0n);
        expect(await bal(fund.target)).to.equal(await fund.burnReserve() + await fund.payeeOwed());
        expect(await left()).to.deep.equal({ hype: 0n, whype: 0n, tremor: 0n });
      }
    });

    it("the ORIGINAL BurnFund fails on the same steps with TokenFailed (finding C1, shown on the real token)", async () => {
      const fund = await setup("BurnFund");
      const q = await quote(E(0.01));
      await expect(fund.buyAndBurn(E(0.01), q * 95n / 100n)).to.be.revertedWithCustomError(fund, "TokenFailed");
      expect(await fund.burnReserve()).to.equal(E(1)); // the whole call rolled back: nothing spent
      expect(await fund.totalBurned()).to.equal(0n);
    });
  });

  describe("sizes", () => {
    it("0.001, 0.05 and 1 HYPE all succeed (and 10 as an extra); tokens received and effective price", async () => {
      console.log("      HYPE in | TREMOR out        | TREMOR per HYPE | HYPE per 1000 TREMOR | vs quote");
      let first;
      for (const h of [0.001, 0.05, 1, 10]) {
        const amt = E(h);
        const q = await quote(amt);
        const before = await tremor.balanceOf(b.address);
        await route.connect(b).swap(TREMOR, q * 90n / 100n, { value: amt });
        const got = (await tremor.balanceOf(b.address)) - before;
        const perHype = got * E(1) / amt;
        if (!first) first = perHype;
        console.log(`      ${String(h).padEnd(7)} | ${f18(got).padEnd(17)} | ${f18(perHype).padEnd(15)} | ${(Number(ethers.formatEther(amt)) / Number(ethers.formatEther(got)) * 1000).toFixed(6).padEnd(20)} | ${(Number(got * 10000n / q) / 100).toFixed(2)}%  (price vs smallest buy: ${(Number(perHype * 10000n / first) / 100).toFixed(2)}%)`);
        expect(got).to.be.gt(0n);
        expect(got).to.be.gte(q * 98n / 100n);
      }
    });
  });

  describe("the sink", () => {
    it("has no functions, refuses every call and every HYPE, and accepts TREMOR for good", async () => {
      expect(sink.interface.fragments.filter((f) => f.type === "function").length).to.equal(0);
      expect(sink.interface.fragments.length).to.equal(0);
      // Runtime code is a few bytes that revert, plus the compiler stamp: no room for a function.
      expect((await ethers.provider.getCode(sink.target)).length).to.be.lt(2 + 2 * 64);
      for (const data of ["0x", "0x12345678", "0xa9059cbb" + "00".repeat(64), "0x70a08231" + "00".repeat(32)]) {
        await expect(a.call({ to: sink.target, data }), data.slice(0, 10)).to.be.reverted;
        await expect(a.sendTransaction({ to: sink.target, data, gasLimit: 100000 }), data.slice(0, 10)).to.be.reverted;
      }
      await expect(a.sendTransaction({ to: sink.target, value: 1n, gasLimit: 100000 })).to.be.reverted;
      // The real token refuses 0xdEaD and 0x0 but accepts the sink.
      const own = await tremor.balanceOf(b.address);
      expect(own).to.be.gt(0n);
      await expect(tremor.connect(b).transfer("0x000000000000000000000000000000000000dEaD", 1)).to.be.revertedWithCustomError(tremor, "InvalidRecipient");
      const before = await tremor.balanceOf(sink.target);
      await tremor.connect(b).transfer(sink.target, own);
      expect((await tremor.balanceOf(sink.target)) - before).to.equal(own);
      expect(await ethers.provider.getBalance(sink.target)).to.equal(0n);
    });
  });
});
