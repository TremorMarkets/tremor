// TableBond is written and tested here and NOT deployed. Run: npx hardhat test test-next/TableBond.test.js
const { expect } = require("chai");
const { ethers, network } = require("hardhat");

describe("TableBond", function () {
  let token, bond, a, b, c;
  const DAY = 86400, WEEK = 7 * DAY;
  const E = (x) => ethers.parseEther(String(x));
  const now = async () => (await ethers.provider.getBlock("latest")).timestamp;
  const jump = async (s) => { await network.provider.send("evm_increaseTime", [s]); await network.provider.send("evm_mine"); };
  const whole = async () => expect(await token.balanceOf(bond.target)).to.equal((await bond.totalBond()) + (await bond.totalNotice()));

  beforeEach(async () => {
    [a, b, c] = await ethers.getSigners();
    token = await (await ethers.getContractFactory("MockToken")).deploy();
    bond = await (await ethers.getContractFactory("TableBond")).deploy(token.target, WEEK);
    for (const s of [a, b]) { await token.mint(s.address, E(5000000)); await token.connect(s).approve(bond.target, ethers.MaxUint256); }
  });

  it("fixes the token and the notice, and has no function for an owner", async () => {
    expect(await bond.token()).to.equal(token.target);
    expect(await bond.NOTICE()).to.equal(WEEK);
    const fns = bond.interface.fragments.filter((f) => f.type === "function").map((f) => f.name).sort();
    expect(fns).to.deep.equal(["NOTICE", "bondOf", "freeAt", "giveNotice", "lock", "noticeOf", "secondsLeft", "token", "totalBond", "totalNotice", "unlock", "withdrawNotice"]);
  });

  it("refuses a token that is not a contract and a notice outside one to ninety days", async () => {
    const F = await ethers.getContractFactory("TableBond");
    await expect(F.deploy(ethers.ZeroAddress, WEEK)).to.be.revertedWithCustomError(bond, "BadInput");
    await expect(F.deploy(c.address, WEEK)).to.be.revertedWithCustomError(bond, "BadInput");
    await expect(F.deploy(token.target, DAY - 1)).to.be.revertedWithCustomError(bond, "BadInput");
    await expect(F.deploy(token.target, 91 * DAY)).to.be.revertedWithCustomError(bond, "BadInput");
  });

  it("locks what was approved and counts it as bond", async () => {
    await expect(bond.connect(a).lock(E(1000000))).to.emit(bond, "Locked").withArgs(a.address, E(1000000), E(1000000));
    await bond.connect(a).lock(E(500000));
    expect(await bond.bondOf(a.address)).to.equal(E(1500000));
    expect(await bond.totalBond()).to.equal(E(1500000));
    await expect(bond.connect(a).lock(0)).to.be.revertedWithCustomError(bond, "BadInput");
    await expect(bond.connect(c).lock(E(1))).to.be.reverted; // nothing approved, nothing held
    await whole();
  });

  it("notice stops the amount counting at once and frees it only after the notice period", async () => {
    await bond.connect(a).lock(E(1000000));
    await bond.connect(a).giveNotice(E(400000));
    expect(await bond.bondOf(a.address)).to.equal(E(600000));
    expect(await bond.noticeOf(a.address)).to.equal(E(400000));
    expect(await bond.secondsLeft(a.address)).to.be.closeTo(WEEK, 3);
    await expect(bond.connect(a).unlock()).to.be.revertedWithCustomError(bond, "TooEarly");
    await jump(WEEK - 60);
    await expect(bond.connect(a).unlock()).to.be.revertedWithCustomError(bond, "TooEarly");
    await jump(120);
    const before = await token.balanceOf(a.address);
    await expect(bond.connect(a).unlock()).to.emit(bond, "Unlocked").withArgs(a.address, E(400000));
    expect((await token.balanceOf(a.address)) - before).to.equal(E(400000));
    expect(await bond.noticeOf(a.address)).to.equal(0);
    expect(await bond.freeAt(a.address)).to.equal(0);
    expect(await bond.bondOf(a.address)).to.equal(E(600000));
    await expect(bond.connect(a).unlock()).to.be.revertedWithCustomError(bond, "NothingToDo");
    await whole();
  });

  it("more notice restarts the wait for everything under notice", async () => {
    await bond.connect(a).lock(E(1000000));
    await bond.connect(a).giveNotice(E(100000));
    await jump(6 * DAY);
    await bond.connect(a).giveNotice(E(100000));
    await jump(2 * DAY); // eight days after the first notice, two after the second
    await expect(bond.connect(a).unlock()).to.be.revertedWithCustomError(bond, "TooEarly");
    await jump(5 * DAY + 60);
    await bond.connect(a).unlock();
    expect(await token.balanceOf(a.address)).to.equal(E(5000000 - 800000));
    await whole();
  });

  it("notice can be withdrawn, in part or in full", async () => {
    await bond.connect(a).lock(E(1000000));
    await bond.connect(a).giveNotice(E(600000));
    const at = await bond.freeAt(a.address);
    await bond.connect(a).withdrawNotice(E(200000));
    expect(await bond.bondOf(a.address)).to.equal(E(600000));
    expect(await bond.noticeOf(a.address)).to.equal(E(400000));
    expect(await bond.freeAt(a.address)).to.equal(at); // what stays under notice keeps its time
    await bond.connect(a).withdrawNotice(E(400000));
    expect(await bond.freeAt(a.address)).to.equal(0);
    expect(await bond.totalNotice()).to.equal(0);
    await expect(bond.connect(a).withdrawNotice(E(1))).to.be.revertedWithCustomError(bond, "BadInput");
    await expect(bond.connect(a).giveNotice(E(1000001))).to.be.revertedWithCustomError(bond, "BadInput");
    await whole();
  });

  it("one holder's tokens never go to another", async () => {
    await bond.connect(a).lock(E(1000000));
    await bond.connect(b).lock(E(2000000));
    await bond.connect(a).giveNotice(E(1000000));
    await jump(WEEK + 60);
    await expect(bond.connect(b).unlock()).to.be.revertedWithCustomError(bond, "NothingToDo");
    await expect(bond.connect(c).unlock()).to.be.revertedWithCustomError(bond, "NothingToDo");
    await expect(bond.connect(b).giveNotice(E(2000001))).to.be.revertedWithCustomError(bond, "BadInput");
    await bond.connect(a).unlock();
    expect(await token.balanceOf(a.address)).to.equal(E(5000000));
    expect(await bond.bondOf(b.address)).to.equal(E(2000000));
    expect(await token.balanceOf(bond.target)).to.equal(E(2000000));
    await whole();
  });

  it("credits a token that takes a fee on transfer with what arrived", async () => {
    const fee = await (await ethers.getContractFactory("MockFeeToken")).deploy();
    const fb = await (await ethers.getContractFactory("TableBond")).deploy(fee.target, WEEK);
    await fee.mint(a.address, E(1000)); await fee.connect(a).approve(fb.target, ethers.MaxUint256);
    await fb.connect(a).lock(E(1000));
    expect(await fb.bondOf(a.address)).to.equal(E(990));
    expect(await fee.balanceOf(fb.target)).to.equal(E(990));
  });

  it("works with a token whose transfers return nothing", async () => {
    const q = await (await ethers.getContractFactory("MockQuietToken")).deploy();
    const qb = await (await ethers.getContractFactory("TableBond")).deploy(q.target, DAY);
    await q.mint(a.address, E(10)); await q.connect(a).approve(qb.target, E(10));
    await qb.connect(a).lock(E(10));
    await qb.connect(a).giveNotice(E(10));
    await jump(DAY + 5);
    await qb.connect(a).unlock();
    expect(await q.balanceOf(a.address)).to.equal(E(10));
  });

  it("a token that calls back in while it is being moved is refused", async () => {
    const r = await (await ethers.getContractFactory("MockReenterToken")).deploy();
    const rb = await (await ethers.getContractFactory("TableBond")).deploy(r.target, DAY);
    await r.mint(a.address, E(10)); await r.connect(a).approve(rb.target, E(10));
    await rb.connect(a).lock(E(10));
    await rb.connect(a).giveNotice(E(10));
    await jump(DAY + 5);
    await r.aim(rb.target);
    await rb.connect(a).unlock();
    expect(await r.tried()).to.equal(true);
    expect(await r.blocked()).to.equal(true);
    expect(await r.balanceOf(a.address)).to.equal(E(10));
    expect(await rb.totalNotice()).to.equal(0);
  });
});
