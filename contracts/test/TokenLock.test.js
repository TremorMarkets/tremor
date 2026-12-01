const { expect } = require("chai");
const { ethers, network } = require("hardhat");

describe("TokenLock", function () {
  let token, lock, deployer, ben, other, unlockAt;
  const DAY = 86400;
  const now = async () => (await ethers.provider.getBlock("latest")).timestamp;
  const jump = async (s) => { await network.provider.send("evm_increaseTime", [s]); await network.provider.send("evm_mine"); };

  beforeEach(async () => {
    [deployer, ben, other] = await ethers.getSigners();
    token = await (await ethers.getContractFactory("MockToken")).deploy();
    unlockAt = (await now()) + 180 * DAY;
    lock = await (await ethers.getContractFactory("TokenLock")).deploy(token.target, ben.address, unlockAt);
    await token.mint(deployer.address, ethers.parseEther("1000"));
    await token.transfer(lock.target, ethers.parseEther("100"));
  });

  it("records the token, the beneficiary and the time, and none of them can be changed", async () => {
    expect(await lock.token()).to.equal(token.target);
    expect(await lock.beneficiary()).to.equal(ben.address);
    expect(await lock.unlockAt()).to.equal(unlockAt);
    expect(await lock.locked()).to.equal(ethers.parseEther("100"));
    const fns = lock.interface.fragments.filter((f) => f.type === "function").map((f) => f.name).sort();
    expect(fns).to.deep.equal(["beneficiary", "locked", "release", "secondsLeft", "token", "unlockAt"]);
  });

  it("refuses a release before the time, from anyone", async () => {
    for (const who of [deployer, ben, other]) await expect(lock.connect(who).release()).to.be.revertedWithCustomError(lock, "TooEarly");
    await jump(180 * DAY - 60);
    await expect(lock.connect(ben).release()).to.be.revertedWithCustomError(lock, "TooEarly");
    expect(await token.balanceOf(ben.address)).to.equal(0n);
  });

  it("releases everything to the beneficiary after the time, whoever calls", async () => {
    await jump(180 * DAY + 1);
    expect(await lock.secondsLeft()).to.equal(0n);
    await expect(lock.connect(other).release()).to.emit(lock, "Released").withArgs(ben.address, ethers.parseEther("100"));
    expect(await token.balanceOf(ben.address)).to.equal(ethers.parseEther("100"));
    expect(await token.balanceOf(other.address)).to.equal(0n);
    expect(await lock.locked()).to.equal(0n);
    await expect(lock.release()).to.be.revertedWithCustomError(lock, "NothingLocked");
  });

  it("tokens added later are locked too, and can be released after the time", async () => {
    await token.transfer(lock.target, ethers.parseEther("50"));
    expect(await lock.locked()).to.equal(ethers.parseEther("150"));
    await jump(180 * DAY + 1);
    await lock.release();
    await token.transfer(lock.target, ethers.parseEther("5"));
    await lock.connect(other).release();
    expect(await token.balanceOf(ben.address)).to.equal(ethers.parseEther("155"));
  });

  it("cannot be made with a bad token, beneficiary or time", async () => {
    const F = await ethers.getContractFactory("TokenLock");
    const t = await now();
    await expect(F.deploy(ethers.ZeroAddress, ben.address, t + DAY)).to.be.revertedWithCustomError(lock, "BadInput");
    await expect(F.deploy(other.address, ben.address, t + DAY)).to.be.revertedWithCustomError(lock, "BadInput"); // not a contract
    await expect(F.deploy(token.target, ethers.ZeroAddress, t + DAY)).to.be.revertedWithCustomError(lock, "BadInput");
    await expect(F.deploy(token.target, ben.address, t)).to.be.revertedWithCustomError(lock, "BadInput");
  });

  it("holds no HYPE and takes none", async () => {
    await expect(deployer.sendTransaction({ to: lock.target, value: 1n })).to.be.reverted;
  });
});
