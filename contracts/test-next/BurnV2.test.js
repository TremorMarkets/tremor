// BurnFundV2 in the in-process chain (no fork). Two parts:
// 1. Every test of the original test/BurnFund.test.js is run again against BurnFundV2. The original file is not
//    edited: its source is read and four mechanical changes are made in memory, nothing else.
//      - the contract name BurnFund becomes BurnFundV2;
//      - every deploy gets a fourth argument, a BurnSink;
//      - the "dead address" in the tests (where burned tokens are looked for) becomes that sink;
//      - the check on the DEAD constant becomes a check on sink(), and the constructor signature gets its fourth type.
// 2. The constructor refuses a zero sink, a sink with no code and itself.
const fs = require("fs");
const path = require("path");
const Module = require("module");
const { expect } = require("chai");
const { ethers } = require("hardhat");

const original = path.join(__dirname, "..", "test", "BurnFund.test.js");
let src = fs.readFileSync(original, "utf8");
const swaps = [
  [/const DEAD = "0x000000000000000000000000000000000000dEaD";/, "let DEAD; before(async () => { DEAD = (await (await ethers.getContractFactory(\"BurnSink\")).deploy()).target; });"],
  [/describe\("BurnFund", /, 'describe("BurnFundV2 (the original BurnFund tests, run again)", '],
  [/getContractFactory\("BurnFund"\)/g, 'getContractFactory("BurnFundV2")'],
  [/\.deploy\((ethers\.ZeroAddress|payee\.address), ([^,]+), ([^)]*?)\)/g, ".deploy($1, $2, $3, DEAD)"],
  [/expect\(await fund\.DEAD\(\)\)\.to\.equal\(DEAD\);/, "expect(await fund.sink()).to.equal(DEAD);"],
  [/constructor\(address,uint16,uint64\)/, "constructor(address,uint16,uint64,address)"],
];
for (const [from, to] of swaps) {
  if (!from.test(src)) throw new Error("the original test no longer has: " + from);
  src = src.replace(from, to);
}
const m = new Module(original, module);
m.filename = original;
m.paths = Module._nodeModulePaths(path.dirname(original));
m._compile(src, original);

describe("BurnFundV2 constructor: the sink", function () {
  this.timeout(120000);
  it("refuses a zero sink, a sink with no code and itself, and accepts a contract", async () => {
    const [owner, payee, plain] = await ethers.getSigners();
    const F = await ethers.getContractFactory("BurnFundV2");
    const { time } = require("@nomicfoundation/hardhat-network-helpers");
    const dl = BigInt(await time.latest()) + 86400n;
    const sink = await (await ethers.getContractFactory("BurnSink")).deploy();
    await expect(F.deploy(payee.address, 5000, dl, ethers.ZeroAddress)).to.be.revertedWithCustomError(F, "BadInput");
    await expect(F.deploy(payee.address, 5000, dl, plain.address)).to.be.revertedWithCustomError(F, "BadInput");
    // Itself: the address this deployment is about to get.
    const nonce = await ethers.provider.getTransactionCount(owner.address);
    const itself = ethers.getCreateAddress({ from: owner.address, nonce });
    await expect(F.deploy(payee.address, 5000, dl, itself)).to.be.revertedWithCustomError(F, "BadInput");
    const ok = await F.deploy(payee.address, 5000, dl, sink.target);
    expect(await ok.sink()).to.equal(sink.target);
    // The sink is fixed: nothing in the interface changes it.
    expect(ok.interface.fragments.filter((f) => f.type === "function" && /sink/i.test(f.name)).map((f) => f.name)).to.deep.equal(["sink"]);
  });
});
