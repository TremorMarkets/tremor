// Independent review of BurnSink, BurnFundV2 and V4BuyRoute (see design/tables/review-burn-v2.md).
// Two parts:
//   1. In-process chain (always runs): the sink's bytecode, every byte the route hands the router in BOTH currency
//      orders, and the route's refund path into the fund (the author's fork test cannot reach it).
//   2. Fork of the real Elysium state (FORK=1 only, read only, nothing is sent): the router's own minimum check,
//      what is left behind, a wrong pool key, the hook's pause switch, a sandwich table, and finding M1.
// Run: cd contracts && npx hardhat test test-next/BurnV2.review.test.js
//      cd contracts && FORK=1 npx hardhat test test-next/BurnV2.review.test.js
// Tests named "FINDING ..." are expected to FAIL until the finding is fixed.
const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const FORK = process.env.FORK === "1";
const TREMOR = "0x5b601A07748cE9868dD46012EbC7F7ecFb640871";
const WHYPE = "0xbA876237B0F021A6c6D852d6c26E107997cC5E81";
const HOOK = "0xe0dEF4221b9840a610D4e7d55812a79A6431a8eC";
const ROUTER = "0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a";
const QUOTER = "0x379F556c5a748BD7Cc9baF0F7A344094Ac1814f5";
const SAFE = "0xb6832E477e9b34A826a9726D61690C8BAC8868b5"; // owner of the launchpad hook
const POOL_ID = "0x219a88bc2e7878308f2be4dbc31d2cbf696f4437db8658ef8f692193ed02e998"; // from the launchpad's Launched event
const FEE = 0x800000, TICK = 200;
const E = (x) => ethers.parseEther(String(x));
const F = (x) => Number(ethers.formatEther(x));
const DAY = 86400n;
const ab = ethers.AbiCoder.defaultAbiCoder();
const SWAP_STRUCT = "tuple(tuple(address,address,uint24,int24,address),bool,uint128,uint128,uint256,bytes)";

// ------------------------------------------------------------------------------------------------ part 1

describe("review: BurnSink bytecode", () => {
  it("runtime is PUSH1 0, DUP1, REVERT, then only the compiler stamp; no ABI entry", async () => {
    const sink = await (await ethers.getContractFactory("BurnSink")).deploy();
    const code = await ethers.provider.getCode(sink.target);
    // 60 00 80 fd = PUSH1 0x00, DUP1, REVERT. fe = INVALID. a2 64 'ipfs' ... = CBOR metadata, never executed.
    expect(code.slice(0, 12)).to.equal("0x600080fdfe");
    expect(code.slice(12, 22)).to.equal("a264697066");
    expect(sink.interface.fragments.length).to.equal(0);
  });
});

describe("review: V4BuyRoute router input, byte by byte, both currency orders", () => {
  async function decodeFor(whypeLower) {
    const [, caller] = await ethers.getSigners();
    const T = await ethers.getContractFactory("MockToken");
    const x = await T.deploy(), y = await T.deploy();
    const [lo, hi] = BigInt(x.target) < BigInt(y.target) ? [x, y] : [y, x];
    const [w, t] = whypeLower ? [lo, hi] : [hi, lo];
    const router = await (await ethers.getContractFactory("RecordingRouter")).deploy();
    const route = await (await ethers.getContractFactory("V4BuyRoute")).deploy(router.target, w.target, t.target, HOOK, FEE, TICK);
    await route.connect(caller).swap(t.target, 12345n, { value: 777n });
    expect(await router.commands()).to.equal("0x0b10");
    expect(await router.inputCount()).to.equal(2n);
    expect(await router.value()).to.equal(777n);
    expect(await router.deadline()).to.equal(BigInt((await ethers.provider.getBlock("latest")).timestamp));
    // WRAP_ETH: (recipient, amount). address(2) is the router's ADDRESS_THIS.
    const [wrapTo, wrapAmt] = ab.decode(["address", "uint256"], await router.input0());
    expect(wrapTo).to.equal("0x0000000000000000000000000000000000000002");
    expect(wrapAmt).to.equal(777n);
    const [actions, params] = ab.decode(["bytes", "bytes[]"], await router.input1());
    expect(actions).to.equal("0x060b0e"); // SWAP_EXACT_IN_SINGLE, SETTLE, TAKE
    expect(params.length).to.equal(3);
    // Decode params[0] the way the periphery's abi.decode(params, (ExactInputSingleParams)) sees it.
    const [s] = ab.decode([SWAP_STRUCT], params[0]);
    const [[c0, c1, fee, tick, hook], zeroForOne, amountIn, amountOutMin, hopLimit, hookData] = s;
    expect(BigInt(c0) < BigInt(c1), "currency0 < currency1").to.equal(true);
    expect([c0, c1].map((a) => a.toLowerCase()).sort()).to.deep.equal([w.target, t.target].map((a) => a.toLowerCase()).sort());
    // Selling WHYPE: zeroForOne must be true exactly when WHYPE is currency0.
    expect(zeroForOne).to.equal(c0.toLowerCase() === w.target.toLowerCase());
    expect(fee).to.equal(BigInt(FEE));
    expect(tick).to.equal(BigInt(TICK));
    expect(hook).to.equal(HOOK);
    expect(amountIn).to.equal(777n);
    expect(amountOutMin).to.equal(12345n);
    expect(hopLimit).to.equal(0n);
    expect(hookData).to.equal("0x");
    // Re-encoding the decoded struct gives back the same bytes: no stray or missing word.
    expect(ab.encode([SWAP_STRUCT], [s])).to.equal(params[0]);
    const [setCur, setAmt, payerIsUser] = ab.decode(["address", "uint256", "bool"], params[1]);
    expect(setCur).to.equal(w.target);
    expect(setAmt).to.equal(777n);
    expect(payerIsUser).to.equal(false);
    const [takeCur, takeTo, takeAmt] = ab.decode(["address", "address", "uint256"], params[2]);
    expect(takeCur).to.equal(t.target);
    expect(takeTo).to.equal(caller.address); // the caller, not the route, not the router
    expect(takeAmt).to.equal(0n); // OPEN_DELTA: all of it
    return zeroForOne;
  }

  it("WHYPE above the token (the real case): currency0 = token, zeroForOne false", async () => {
    expect(await decodeFor(false)).to.equal(false);
  });

  it("WHYPE below the token: currency0 = WHYPE, zeroForOne true", async () => {
    expect(await decodeFor(true)).to.equal(true);
  });
});

describe("review: the route's refund path into BurnFundV2 (unreachable with the real router)", () => {
  it("HYPE the router hands back reaches the fund's reserve and is not counted as spent", async () => {
    const [owner, payee] = await ethers.getSigners();
    const token = await (await ethers.getContractFactory("MockToken")).deploy();
    const w = await (await ethers.getContractFactory("MockToken")).deploy();
    const router = await (await ethers.getContractFactory("RecordingRouter")).deploy();
    const route = await (await ethers.getContractFactory("V4BuyRoute")).deploy(router.target, w.target, token.target, HOOK, FEE, TICK);
    const sink = await (await ethers.getContractFactory("BurnSink")).deploy();
    const now = BigInt(await time.latest());
    const fund = await (await ethers.getContractFactory("BurnFundV2")).deploy(payee.address, 10000, now + 30n * DAY, sink.target);
    await owner.sendTransaction({ to: fund.target, value: E(1) });
    await fund.setToken(token.target, route.target);
    await time.increase(2n * DAY + 1n);
    await router.setUp(token.target, fund.target, E(500), E(0.3)); // deliver 500 tokens, hand 0.3 HYPE back
    await fund.buyAndBurn(E(1), E(400));
    expect(await token.balanceOf(sink.target)).to.equal(E(500));
    expect(await fund.burnReserve()).to.equal(E(0.3));
    expect(await fund.totalSpent()).to.equal(E(0.7));
    expect(await fund.payeeOwed()).to.equal(0n);
    expect(await ethers.provider.getBalance(route.target)).to.equal(0n);
    expect(await ethers.provider.getBalance(fund.target)).to.equal(E(0.3));
  });
});

// ------------------------------------------------------------------------------------------------ part 2

(FORK ? describe : describe.skip)("review on a fork of Elysium" + (FORK ? "" : " (SKIPPED: set FORK=1)"), function () {
  this.timeout(1800000);
  let owner, payee, att, op, tremor, whype, quoter, router, route, sink;
  const quote = async (wei) => (await quoter.quoteExactInputSingle.staticCall([[TREMOR, WHYPE, FEE, TICK, HOOK], false, wei, "0x"]))[0];
  const snap = () => network.provider.send("evm_snapshot");
  const back = (s) => network.provider.send("evm_revert", [s]);

  // Sell `bal` TREMOR that `who` holds back into the pool through the router; returns the WHYPE received.
  async function sell(who, bal) {
    await tremor.connect(who).transfer(ROUTER, bal);
    const p0 = ab.encode([SWAP_STRUCT], [[[TREMOR, WHYPE, FEE, TICK, HOOK], true, bal, 0, 0, "0x"]]);
    const p1 = ab.encode(["address", "uint256", "bool"], [TREMOR, bal, false]);
    const p2 = ab.encode(["address", "address", "uint256"], [WHYPE, who.address, 0]);
    const w0 = await whype.balanceOf(who.address);
    await router.connect(who).execute("0x10", [ab.encode(["bytes", "bytes[]"], ["0x060b0e", [p0, p1, p2]])], 2n ** 40n);
    return (await whype.balanceOf(who.address)) - w0;
  }

  // The largest front-run buy after which a buy of `amt` still returns at least `minOut`.
  async function maxFrontRun(amt, minOut) {
    let lo = 0n, hi = E(2000);
    for (let i = 0; i < 26; i++) {
      const mid = (lo + hi) / 2n;
      const s = await snap();
      await route.connect(att).swap(TREMOR, 1, { value: mid });
      const ok = (await quote(amt)) >= minOut;
      await back(s);
      if (ok) lo = mid; else hi = mid;
    }
    return lo;
  }

  before(async () => {
    [owner, payee, att, op] = await ethers.getSigners();
    for (const s of [owner, payee, att, op]) await network.provider.send("hardhat_setBalance", [s.address, "0x" + E(100000).toString(16)]);
    tremor = await ethers.getContractAt(["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)"], TREMOR);
    whype = await ethers.getContractAt(["function balanceOf(address) view returns (uint256)"], WHYPE);
    quoter = new ethers.Contract(QUOTER, ["function quoteExactInputSingle(((address,address,uint24,int24,address),bool,uint128,bytes)) returns (uint256,uint256)"], ethers.provider);
    router = new ethers.Contract(ROUTER, ["function execute(bytes,bytes[],uint256) payable"], owner);
    route = await (await ethers.getContractFactory("V4BuyRoute")).deploy(ROUTER, WHYPE, TREMOR, HOOK, FEE, TICK);
    sink = await (await ethers.getContractFactory("BurnSink")).deploy();
    console.log("      forked block", await ethers.provider.getBlockNumber());
  });

  it("the route's immutables hash to the launchpad's pool id", async () => {
    const [c0, c1] = BigInt(WHYPE) < BigInt(TREMOR) ? [WHYPE, TREMOR] : [TREMOR, WHYPE];
    const id = ethers.keccak256(ab.encode(["address", "address", "uint24", "int24", "address"], [c0, c1, await route.fee(), await route.tickSpacing(), await route.hook()]));
    expect(id).to.equal(POOL_ID);
  });

  it("the router itself enforces amountOutMinimum: V4TooLittleReceived(min, actual) carries exactly our minOut", async () => {
    const exact = await route.connect(att).swap.staticCall(TREMOR, 1, { value: E(0.01) });
    let data;
    try { await route.connect(att).swap.staticCall(TREMOR, exact + 1n, { value: E(0.01) }); } catch (e) { data = e.data; }
    expect(data.slice(0, 10)).to.equal("0x8b063d73");
    const [min, actual] = ab.decode(["uint256", "uint256"], "0x" + data.slice(10));
    expect(min).to.equal(exact + 1n);
    expect(actual).to.equal(exact);
  });

  it("nothing is left in the route or the router, and the router's own balances are untouched", async () => {
    const r0 = { h: await ethers.provider.getBalance(ROUTER), w: await whype.balanceOf(ROUTER), t: await tremor.balanceOf(ROUTER) };
    await route.connect(att).swap(TREMOR, 1, { value: E(0.37) });
    expect({ h: await ethers.provider.getBalance(ROUTER), w: await whype.balanceOf(ROUTER), t: await tremor.balanceOf(ROUTER) }).to.deep.equal(r0);
    expect(await ethers.provider.getBalance(route.target)).to.equal(0n);
    expect(await whype.balanceOf(route.target)).to.equal(0n);
    expect(await tremor.balanceOf(route.target)).to.equal(0n);
  });

  it("a wrong pool key reverts instead of buying somewhere else", async () => {
    const bad = await (await ethers.getContractFactory("V4BuyRoute")).deploy(ROUTER, WHYPE, TREMOR, HOOK, FEE, 60);
    await expect(bad.connect(att).swap(TREMOR, 1, { value: E(0.01) })).to.be.reverted;
  });

  it("the hook's setPaused(true) does NOT stop buys (burn-v2.md says it would)", async () => {
    const s = await snap();
    await network.provider.send("hardhat_impersonateAccount", [SAFE]);
    await network.provider.send("hardhat_setBalance", [SAFE, "0x" + E(10).toString(16)]);
    const hook = new ethers.Contract(HOOK, ["function setPaused(bool)", "function paused() view returns (bool)"], await ethers.getSigner(SAFE));
    await hook.setPaused(true);
    expect(await hook.paused()).to.equal(true);
    const b = await tremor.balanceOf(att.address);
    await route.connect(att).swap(TREMOR, 1, { value: E(0.01) });
    expect(await tremor.balanceOf(att.address)).to.be.gt(b);
    await network.provider.send("hardhat_stopImpersonatingAccount", [SAFE]);
    await back(s);
  });

  it("sandwich table: best attacker profit for buys of 0.05, 1 and 10 HYPE with minOut 1%, 3%, 10% under the quote", async () => {
    console.log("      buy | slack | largest front-run | best attacker profit (HYPE) | what the buy lost vs its quote (HYPE)");
    for (const A of [0.05, 1, 10]) {
      const amt = E(A);
      for (const slack of [1, 3, 10]) {
        const q = await quote(amt);
        const m = q * BigInt(100 - slack) / 100n;
        const xmax = await maxFrontRun(amt, m);
        let best = -Infinity, at = 0n, lost = 0;
        for (const f of [10, 25, 50, 75, 100]) {
          const X = xmax * BigInt(f) / 100n;
          const s = await snap();
          const t0 = await tremor.balanceOf(att.address);
          await route.connect(att).swap(TREMOR, 1, { value: X });
          const bought = (await tremor.balanceOf(att.address)) - t0;
          const vb = await tremor.balanceOf(op.address);
          await route.connect(op).swap(TREMOR, m, { value: amt });
          const got = (await tremor.balanceOf(op.address)) - vb;
          const p = F(await sell(att, bought)) - F(X);
          if (p > best) { best = p; at = X; lost = A * (1 - Number((got * 1000000n) / q) / 1e6); }
          await back(s);
        }
        console.log(`      ${A} | ${slack}% | ${F(xmax).toFixed(3)} | ${best.toFixed(5)} (front-run ${F(at).toFixed(3)}) | ${lost.toFixed(5)}`);
      }
    }
  });

  async function fundWithOperator(reserve) {
    const now = BigInt(await time.latest());
    const fund = await (await ethers.getContractFactory("BurnFundV2")).deploy(payee.address, 10000, now + 30n * DAY, sink.target);
    await owner.sendTransaction({ to: fund.target, value: reserve });
    await fund.setToken(TREMOR, route.target);
    await time.increase(2n * DAY + 60n);
    await fund.setOperator(op.address);
    return fund;
  }

  // Operator buy with the floor `slack`% under the quote for that size, sandwiched as well as the attacker can.
  async function sandwichedOperatorBuy(fund, amt, slack) {
    const q = await quote(amt);
    const floor = (q * E(1) / amt) * BigInt(100 - slack) / 100n;
    await fund.setFloor(floor);
    const minOut = (amt * floor + E(1) - 1n) / E(1); // the least the floor lets the operator ask for
    const X = await maxFrontRun(amt, minOut);
    const t0 = await tremor.balanceOf(att.address);
    await route.connect(att).swap(TREMOR, 1, { value: X });
    const bought = (await tremor.balanceOf(att.address)) - t0;
    const s0 = await tremor.balanceOf(sink.target);
    try { await fund.connect(op).buyAndBurn(amt, minOut); } catch (e) { console.log("      operator buy refused:", (e.shortMessage || e.message).slice(0, 120)); return { refused: true }; }
    const burned = (await tremor.balanceOf(sink.target)) - s0;
    const profit = F(await sell(att, bought)) - F(X);
    return { refused: false, profit, burned, q };
  }

  it("1 HYPE operator buy with the floor 10% under: no profitable sandwich (supports the recommended size)", async () => {
    const s = await snap();
    const fund = await fundWithOperator(E(1));
    const r = await sandwichedOperatorBuy(fund, E(1), 10);
    console.log(`      1 HYPE, floor 10% under: attacker ${r.profit.toFixed(5)} HYPE, burned ${F(r.burned).toFixed(0)} of quoted ${F(r.q).toFixed(0)}`);
    expect(r.refused || r.profit <= 0).to.equal(true);
    await back(s);
  });

  it("FINDING M1: an operator buy of 10 HYPE with the floor only 3% under the market is sandwiched for a profit", async () => {
    const s = await snap();
    const fund = await fundWithOperator(E(10));
    const r = await sandwichedOperatorBuy(fund, E(10), 3);
    if (!r.refused) console.log(`      10 HYPE, floor 3% under: attacker ${r.profit.toFixed(5)} HYPE, burned ${F(r.burned).toFixed(0)} of quoted ${F(r.q).toFixed(0)}`);
    await back(s);
    // Fixed when either the operator cannot buy this much in one call, or nobody can profit from sandwiching it.
    expect(r.refused || r.profit <= 0, "operator buy of 10 HYPE was sandwiched for profit").to.equal(true);
  });
});
