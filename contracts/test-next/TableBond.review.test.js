// Independent review of TableBond, 2 Dec 2026. See design/tables/review-bond.md.
// Run: npx hardhat test test-next/TableBond.review.test.js
//
// These tests run TableBond against the REAL runtime code of $TREMOR, copied from Elysium (chain 99901) with
// eth_getCode on 2 Dec 2026 and placed at the same address on the local chain with hardhat_setCode. Balances are
// written straight into its storage (solmate ERC20 layout: totalSupply slot 2, balanceOf slot 3).
//
// What is expected today:
// - "works with the real $TREMOR code" and the evidence tests PASS: TableBond itself is sound with this token.
// - "CRITICAL C1" FAILS: the live BurnFund cannot burn $TREMOR, because $TREMOR refuses any transfer to 0xdEaD.
//   It passes once the burn goes to an address $TREMOR accepts.
// - The "spec" tests PASS: they show contract behaviour the ledger and the pages must handle (see the review).
const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const TREMOR = "0x5b601A07748cE9868dD46012EbC7F7ecFb640871";
const TREMOR_CODE = "0x60806040526004361015610011575f80fd5b5f3560e01c806306fdde03146106b4578063095ea7b31461063b57806318160ddd1461061e57806323b872dd14610535578063313ce567146104f85780633644e515146104d657806370a082311461049e5780637ecebe001461046657806395d89b411461038c578063a9059cbb146102fb578063d505accf146100f15763dd62ed3e1461009d575f80fd5b346100ed5760403660031901126100ed576100b66107ee565b6100be610804565b6001600160a01b039182165f908152600460209081526040808320949093168252928352819020549051908152f35b5f80fd5b346100ed5760e03660031901126100ed5761010a6107ee565b610112610804565b6044356064359260843560ff81168091036100ed574285106102b65760805f9160209361013d61081a565b9060018060a01b03169687855260058652604085209889549960018b01905560405190878201927f6e71edae12b1b97f4d1f60370fef10105fa2faae0126114a169c64845d6126c984528a604084015260018060a01b03169a8b6060840152898784015260a083015260c082015260c081526101ba60e08261078e565b519020604051908682019261190160f01b845260228301526042820152604281526101e660628261078e565b519020906040519182528482015260a435604082015260c435606082015282805260015afa156102ab575f516001600160a01b0316801515806102a2575b1561026c577f8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925916020915f526004825260405f20855f5282528060405f2055604051908152a3005b60405162461bcd60e51b815260206004820152600e60248201526d24a72b20a624a22fa9a4a3a722a960911b6044820152606490fd5b50828114610224565b6040513d5f823e3d90fd5b60405162461bcd60e51b815260206004820152601760248201527f5045524d49545f444541444c494e455f455850495245440000000000000000006044820152606490fd5b346100ed5760403660031901126100ed576103146107ee565b6024359061032181610994565b335f52600360205260405f206103388382546109c9565b905560018060a01b031690815f52600360205260405f208181540190556040519081527fddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef60203392a3602060405160018152f35b346100ed575f3660031901126100ed576040515f6001546103ac81610756565b808452906001811690811561044257506001146103e4575b6103e0836103d48185038261078e565b604051918291826107c4565b0390f35b60015f9081527fb10e2d527612073b26eecdfd717e6a320cf44b4afac2b0732d9fcbe2b7fa0cf6939250905b808210610428575090915081016020016103d46103c4565b919260018160209254838588010152019101909291610410565b60ff191660208086019190915291151560051b840190910191506103d490506103c4565b346100ed5760203660031901126100ed576001600160a01b036104876107ee565b165f526005602052602060405f2054604051908152f35b346100ed5760203660031901126100ed576001600160a01b036104bf6107ee565b165f526003602052602060405f2054604051908152f35b346100ed575f3660031901126100ed5760206104f061081a565b604051908152f35b346100ed575f3660031901126100ed57602060405160ff7f0000000000000000000000000000000000000000000000000000000000000012168152f35b346100ed5760603660031901126100ed5761054e6107ee565b610556610804565b7fddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef60206044359361058684610994565b6001600160a01b03165f818152600483526040808220338352845290205490939085600182016105f9575b5050835f526003825260405f206105c98682546109c9565b90556001600160a01b03165f818152600383526040908190208054870190555194855293a3602060405160018152f35b610602916109c9565b5f858152600484526040808220338352855290205585856105b1565b346100ed575f3660031901126100ed576020600254604051908152f35b346100ed5760403660031901126100ed576106546107ee565b335f8181526004602090815260408083206001600160a01b03909516808452948252918290206024359081905591519182527f8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b92591a3602060405160018152f35b346100ed575f3660031901126100ed576040515f5f546106d381610756565b808452906001811690811561044257506001146106fa576103e0836103d48185038261078e565b5f8080527f290decd9548b62a8d60345a988386fc84ba6bc95484008f6362f93160ef3e563939250905b80821061073c575090915081016020016103d46103c4565b919260018160209254838588010152019101909291610724565b90600182811c92168015610784575b602083101461077057565b634e487b7160e01b5f52602260045260245ffd5b91607f1691610765565b90601f8019910116810190811067ffffffffffffffff8211176107b057604052565b634e487b7160e01b5f52604160045260245ffd5b602060409281835280519182918282860152018484015e5f828201840152601f01601f1916010190565b600435906001600160a01b03821682036100ed57565b602435906001600160a01b03821682036100ed57565b467f000000000000000000000000000000000000000000000000000000000001863d03610865577f5da63153ce89954e311d47865dcf727a6bc39a10db53685321002c63ee7fc09090565b6040515f905f54918161087784610756565b9182825260208201946001811690815f14610978575060011461091b575b6108a19250038261078e565b51902060405160208101917f8b73c3c69bb8fe3d512ecc4cf759cc79239f7b179b0ffacaa9a75d522b39400f835260408201527fc89efdaa54c0f20c7adf612882df0950f5a951637e0307cdcb4c672f298b8bc660608201524660808201523060a082015260a0815261091560c08261078e565b51902090565b505f80805290917f290decd9548b62a8d60345a988386fc84ba6bc95484008f6362f93160ef3e5635b81831061095c5750509060206108a192820101610895565b6020919350806001915483858801015201910190918392610944565b60ff19168652506108a192151560051b82016020019050610895565b6001600160a01b031680159081156109bd575b506109ae57565b634e46966960e11b5f5260045ffd5b61dead9150145f6109a7565b919082039182116109d657565b634e487b7160e01b5f52601160045260245ffdfea164736f6c634300081e000a";
const DEAD = "0x000000000000000000000000000000000000dEaD";
const DAY = 86400, WEEK = 7 * DAY;
const E = (x) => ethers.parseEther(String(x));
const coder = ethers.AbiCoder.defaultAbiCoder();
const word = (v) => ethers.zeroPadValue(ethers.toBeHex(v), 32);

async function installTremor() {
  await network.provider.send("hardhat_setCode", [TREMOR, TREMOR_CODE]);
  // name "Tremor" and symbol "TREMOR" as short strings, as on chain, and the supply.
  await network.provider.send("hardhat_setStorageAt", [TREMOR, word(0), "0x5472656d6f72000000000000000000000000000000000000000000000000000c"]);
  await network.provider.send("hardhat_setStorageAt", [TREMOR, word(1), "0x5452454d4f52000000000000000000000000000000000000000000000000000c"]);
  await network.provider.send("hardhat_setStorageAt", [TREMOR, word(2), word(E(1000000000))]);
  return ethers.getContractAt([
    "function name() view returns (string)", "function symbol() view returns (string)", "function decimals() view returns (uint8)",
    "function totalSupply() view returns (uint256)", "function balanceOf(address) view returns (uint256)",
    "function approve(address,uint256) returns (bool)", "function transfer(address,uint256) returns (bool)",
    "function transferFrom(address,address,uint256) returns (bool)", "error InvalidRecipient()",
  ], TREMOR);
}
async function give(addr, amount) {
  const slot = ethers.keccak256(coder.encode(["address", "uint256"], [addr, 3]));
  await network.provider.send("hardhat_setStorageAt", [TREMOR, slot, word(amount)]);
}

describe("TableBond review", function () {
  this.timeout(120000);
  let tremor, bond, a, b, c;
  const whole = async () => expect(await tremor.balanceOf(bond.target)).to.be.gte((await bond.totalBond()) + (await bond.totalNotice()));

  beforeEach(async () => {
    [a, b, c] = await ethers.getSigners();
    tremor = await installTremor();
    bond = await (await ethers.getContractFactory("TableBond")).deploy(TREMOR, WEEK);
    for (const s of [a, b]) { await give(s.address, E(5000000)); await tremor.connect(s).approve(bond.target, ethers.MaxUint256); }
  });

  describe("evidence: the real $TREMOR code", () => {
    it("is the plain token it claims to be", async () => {
      expect(await tremor.name()).to.equal("Tremor");
      expect(await tremor.symbol()).to.equal("TREMOR");
      expect(await tremor.decimals()).to.equal(18);
      // Moves exactly what is asked, no fee, both ways.
      await tremor.connect(a).transfer(c.address, E(123));
      expect(await tremor.balanceOf(c.address)).to.equal(E(123));
      expect(await tremor.balanceOf(a.address)).to.equal(E(5000000 - 123));
    });

    it("refuses any transfer to 0xdEaD and to address(0)", async () => {
      await expect(tremor.connect(a).transfer(DEAD, 1)).to.be.revertedWithCustomError(tremor, "InvalidRecipient");
      await expect(tremor.connect(a).transfer(ethers.ZeroAddress, 1)).to.be.revertedWithCustomError(tremor, "InvalidRecipient");
    });
  });

  describe("TableBond with the real $TREMOR code", () => {
    it("works with the real $TREMOR code: lock, notice, withdraw notice, unlock, to the wei", async () => {
      await bond.connect(a).lock(E(1000000));
      await bond.connect(b).lock(E(3000000));
      expect(await bond.bondOf(a.address)).to.equal(E(1000000));
      await bond.connect(a).giveNotice(E(400000));
      await bond.connect(a).withdrawNotice(E(100000));
      expect(await bond.bondOf(a.address)).to.equal(E(700000));
      await time.increase(WEEK - 10);
      await expect(bond.connect(a).unlock()).to.be.revertedWithCustomError(bond, "TooEarly");
      await time.increase(20);
      await bond.connect(a).unlock();
      expect(await tremor.balanceOf(a.address)).to.equal(E(5000000 - 700000));
      expect(await tremor.balanceOf(bond.target)).to.equal(E(3700000));
      expect((await bond.totalBond()) + (await bond.totalNotice())).to.equal(E(3700000));
      await whole();
    });

    it("lock and give notice in one block never shows the amount as bond at the end of that block", async () => {
      await network.provider.send("evm_setAutomine", [false]);
      try {
        const n0 = await ethers.provider.getBlockNumber();
        await bond.connect(a).lock(E(1000000), { gasLimit: 300000 });
        await bond.connect(a).giveNotice(E(1000000), { gasLimit: 300000 });
        await network.provider.send("evm_mine");
        expect(await ethers.provider.getBlockNumber()).to.equal(n0 + 1);
        expect(await bond.bondOf(a.address)).to.equal(0);
        expect(await bond.noticeOf(a.address)).to.equal(E(1000000));
      } finally {
        await network.provider.send("evm_setAutomine", [true]);
      }
    });

    it("note L2: a plain transfer to the bond is not credited to anyone and cannot be taken out", async () => {
      await bond.connect(a).lock(E(10));
      await tremor.connect(b).transfer(bond.target, E(5));
      expect(await bond.bondOf(b.address)).to.equal(0);
      expect(await tremor.balanceOf(bond.target)).to.equal(E(15));
      expect(await bond.totalBond()).to.equal(E(10)); // the balance covers the totals with 5 to spare, for good
    });
  });

  describe("CRITICAL C1: the live BurnFund and $TREMOR", () => {
    it("BurnFund can buy and burn $TREMOR (FAILS today: $TREMOR refuses 0xdEaD, so every buyAndBurn reverts)", async () => {
      const [owner, payee] = await ethers.getSigners();
      const deadline = (await time.latest()) + 90 * DAY;
      const fund = await (await ethers.getContractFactory("BurnFund")).deploy(payee.address, 10000, deadline); // as on Elysium: 100% to burn
      const swapper = await (await ethers.getContractFactory("ReviewSwapper")).deploy(E(1000)); // 1000 TREMOR per HYPE
      await give(swapper.target, E(1000000));
      await fund.setToken(TREMOR, swapper.target); // permanent on the real fund
      await time.increase(2 * DAY + 1);
      await owner.sendTransaction({ to: fund.target, value: E(1) });
      expect(await fund.burnReserve()).to.equal(E(1));
      // Once the token is named it can never be changed, and returnToPlayers is closed for good. If this reverts,
      // every fee the Grid sends the fund from then on is stuck in it with no way out.
      await expect(fund.buyAndBurn(E(1), E(900))).to.not.be.reverted;
      expect(await fund.totalBurned()).to.equal(E(1000));
    });
  });

  describe("spec: behaviour the ledger and pages must handle (these PASS; the fix is off chain)", () => {
    it("M1: a bond put in a moment before the week closes counts at the close and is decided after the week's fees are known", async () => {
      // a keeps the 1,000,000 minimum all week. The week's fees are known by Sunday evening. a locks 99,000,000
      // more one block before the close and gives notice on it one block after. bondOf at the close reads 100,000,000.
      await give(a.address, E(100000000));
      await bond.connect(a).lock(E(1000000));
      const close = (await time.latest()) + 3600;
      await time.setNextBlockTimestamp(close - 1);
      await bond.connect(a).lock(E(99000000));
      const atClose = await bond.bondOf(a.address);
      await time.setNextBlockTimestamp(close + 1);
      await bond.connect(a).giveNotice(E(99000000));
      expect(atClose).to.equal(E(100000000)); // cover for 100 million for the whole week just ended
      expect(await bond.bondOf(a.address)).to.equal(E(1000000));
      // ...and the 99 million are free one week later, a second after the next close.
      expect(await bond.freeAt(a.address)).to.equal(close + 1 + WEEK);
    });

    it("L1: notice on one more wei puts a ripe amount back to a full week of waiting", async () => {
      await bond.connect(a).lock(E(1000000));
      await bond.connect(a).giveNotice(E(1000000 - 1));
      await time.increase(WEEK + 1);
      expect(await bond.secondsLeft(a.address)).to.equal(0); // could unlock now
      await bond.connect(a).giveNotice(E(1));
      expect(await bond.secondsLeft(a.address)).to.equal(WEEK); // all of it waits a full week again
    });
  });
});
