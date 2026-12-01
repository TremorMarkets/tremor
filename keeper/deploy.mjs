// Deploys the burn fund and the game, wired together, with a first card built from live Hyperliquid data.
//
//   node keeper/deploy.mjs                 dry run: builds the card, prints the arguments and gas estimates
//   node keeper/deploy.mjs --live --yes    deploys. Needs RPC, DEPLOY_KEY, KEEPER_ADDR, PAYEE_ADDR
//
// Optional: BURN_BPS (default 10000: everything the burn fund receives can only buy and burn the token),
//           TOKEN_DAYS (default 90: if no token is set by then, the burn reserve can go back to players),
//           MAX_POT (default 5: HYPE cap on one minute's pot, 0 for no cap),
//           JACKPOT (default off: the whole fee goes to the burn fund. "on" keeps the contract's built in
//           jackpot, 20% of the fee, one race in 1,000. The owner can switch it either way later).
//
// Order: BurnFund, then Grid with the burn fund as its treasury, then BurnFund.setGrid and setOperator(keeper).
// The deployer becomes owner of both. Keep the owner key off the keeper machine: the owner can remove the keeper
// at once and a new keeper only takes over a day after it is proposed.
import { createRequire } from "module";
import fs from "fs";
import { buildCard } from "./hl.mjs";
const require = createRequire(new URL("../contracts/", import.meta.url));
const { ethers } = require("ethers");
const gridArt = require("../contracts/artifacts/contracts/Grid.sol/Grid.json");
const burnArt = require("../contracts/artifacts/contracts/BurnFund.sol/BurnFund.json");

const LIVE = process.argv.includes("--live") && process.argv.includes("--yes");
const RPC = process.env.RPC || "http://127.0.0.1:8545";
const BURN_BPS = Number(process.env.BURN_BPS || 10000);
const TOKEN_DAYS = Number(process.env.TOKEN_DAYS || 90);
const MAX_POT = ethers.parseEther(process.env.MAX_POT || "5");

const { coins, caps, endMs } = await buildCard();
console.log("usual move window ends", new Date(endMs).toISOString());
console.log("markets and usual moves (bp):", coins.map((c, i) => c + " " + (caps[i] / 1e4).toFixed(2)).join(" | "));
const gridArgs = (keeper, treasury) => [keeper, treasury, coins.map((c) => ethers.encodeBytes32String(c)), caps];

const provider = new ethers.JsonRpcProvider(RPC, undefined, { staticNetwork: true });
const net = await provider.getNetwork();
const deadline = Math.floor(Date.now() / 1000) + TOKEN_DAYS * 86400;
console.log("chain", String(net.chainId), "| burn share", BURN_BPS / 100 + "%", "| token deadline", new Date(deadline * 1000).toISOString().slice(0, 10), "| pot cap", ethers.formatEther(MAX_POT), "HYPE");

if (!LIVE) {
  try {
    const one = ethers.ZeroAddress.replace(/0$/, "1"), two = ethers.ZeroAddress.replace(/0$/, "2");
    const fee = await provider.getFeeData();
    const price = (g) => (fee.gasPrice ? " = about " + ethers.formatEther(g * fee.gasPrice) + " at this chain's gas price" : "");
    const b = await provider.estimateGas({ data: (await new ethers.ContractFactory(burnArt.abi, burnArt.bytecode).getDeployTransaction(one, BURN_BPS, deadline)).data });
    const g = await provider.estimateGas({ data: (await new ethers.ContractFactory(gridArt.abi, gridArt.bytecode).getDeployTransaction(...gridArgs(one, two))).data });
    console.log("burn fund deploy gas", String(b) + price(b));
    console.log("grid deploy gas", String(g) + price(g));
  } catch (e) { console.log("no gas estimate:", e.shortMessage || e.message); }
  console.log("dry run, nothing sent");
  process.exit(0);
}

const keeper = process.env.KEEPER_ADDR, payee = process.env.PAYEE_ADDR;
if (!process.env.DEPLOY_KEY || !ethers.isAddress(keeper || "") || !ethers.isAddress(payee || "")) { console.error("DEPLOY_KEY, KEEPER_ADDR and PAYEE_ADDR are required"); process.exit(1); }
const wallet = new ethers.Wallet(process.env.DEPLOY_KEY, provider);
let nonce = await provider.getTransactionCount(wallet.address, "pending");
const sent = async (label, txp) => { const tx = await txp; const rc = await tx.wait(); console.log(label, "ok", tx.hash, "gas", String(rc.gasUsed)); return rc; };

const burn = await new ethers.ContractFactory(burnArt.abi, burnArt.bytecode, wallet).deploy(payee, BURN_BPS, deadline, { nonce: nonce++ });
const burnRc = await burn.deploymentTransaction().wait();
console.log("burn fund", burn.target, "gas", String(burnRc.gasUsed));
const grid = await new ethers.ContractFactory(gridArt.abi, gridArt.bytecode, wallet).deploy(...gridArgs(keeper, burn.target), { nonce: nonce++ });
const gridRc = await grid.deploymentTransaction().wait();
console.log("grid", grid.target, "gas", String(gridRc.gasUsed));
await sent("burn fund: set grid", burn.setGrid(grid.target, { nonce: nonce++ }));
await sent("burn fund: set operator", burn.setOperator(keeper, { nonce: nonce++ }));
if (MAX_POT !== (await grid.maxPot())) await sent("grid: set pot cap", grid.setMaxPot(MAX_POT, { nonce: nonce++ }));
if ((process.env.JACKPOT || "off") !== "on") {
  // Order matters: the contract refuses a jackpot multiple that the fee share cannot fund, so the multiple goes first.
  await sent("grid: jackpot multiple to 0", grid.setJackpot(await grid.jackpotOdds(), 0, { nonce: nonce++ }));
  await sent("grid: whole fee to the burn fund", grid.setFee(await grid.feeBps(), 0, { nonce: nonce++ }));
}

const out = {
  chainId: Number(net.chainId), address: grid.target, burnFund: burn.target, genesis: Number(await grid.genesis()),
  owner: wallet.address, keeper, payee, burnBps: BURN_BPS, tokenDeadline: deadline, maxPot: ethers.formatEther(await grid.maxPot()),
  feeBps: Number(await grid.feeBps()), jackpotShareBps: Number(await grid.jackpotShareBps()), jackpotMult: Number(await grid.jackpotMult()),
  // Constructor arguments, kept for verifying the source on the explorer.
  gridArgs: gridArgs(keeper, burn.target), burnArgs: [payee, BURN_BPS, deadline],
  gasUsed: { burnFund: String(burnRc.gasUsed), grid: String(gridRc.gasUsed) }, deployedAt: new Date().toISOString()
};
// DEPLOY_OUT names another record file, so a trial deployment does not overwrite the real record for a chain.
fs.writeFileSync(new URL("../" + (process.env.DEPLOY_OUT || "deploy-" + out.chainId + ".json"), import.meta.url), JSON.stringify(out, null, 2));
console.log(JSON.stringify({ ...out, gridArgs: "(saved)", burnArgs: out.burnArgs }, null, 2));
