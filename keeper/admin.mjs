// Owner console for the game and the burn fund. Dry by default: it prints what it would send.
//
//   node keeper/admin.mjs status
//   node keeper/admin.mjs pause | unpause            stop or allow new entries (rounds already entered still settle)
//   node keeper/admin.mjs revoke-keeper              remove the keeper at once. Rounds then refund after an hour
//   node keeper/admin.mjs propose-keeper 0x...       name a new keeper. It can accept one day later
//   node keeper/admin.mjs accept-keeper              run with the NEW keeper's key in KEEPER_KEY
//   node keeper/admin.mjs propose-owner 0x...        then accept-owner with the new owner's key in OWNER_KEY
//   node keeper/admin.mjs accept-owner
//   node keeper/admin.mjs burn-propose-owner 0x...   the same two steps for the burn fund, which has its own owner
//   node keeper/admin.mjs burn-accept-owner
//   node keeper/admin.mjs max-pot 20                 HYPE cap on one minute's pot (0 = no cap)
//   node keeper/admin.mjs pay-treasury               anyone: move collected fees from the game to the burn fund
//   node keeper/admin.mjs withdraw                   anyone: send the project's share from the burn fund to the payee
//   node keeper/admin.mjs set-token 0xToken 0xSwapper    once, for good
//   node keeper/admin.mjs set-floor 1000             least tokens per HYPE any buy must return (18 decimal units
//                                                    per HYPE). The keeper cannot buy until this is set
//   node keeper/admin.mjs burn 1.5 1000              buy and burn: HYPE to spend, least tokens to accept
//   node keeper/admin.mjs return-to-players          anyone, after the deadline, if no token was ever set
//
// Add --live --yes to send. Needs RPC and the right key (OWNER_KEY, or KEEPER_KEY for accept-keeper).
// Addresses come from deploy-<chainId>.json, or GRID and BURN in the environment.
import { createRequire } from "module";
import fs from "fs";
const require = createRequire(new URL("../contracts/", import.meta.url));
const { ethers } = require("ethers");
const gridAbi = require("../contracts/artifacts/contracts/Grid.sol/Grid.json").abi;
const burnAbi = require("../contracts/artifacts/contracts/BurnFund.sol/BurnFund.json").abi;

const [cmd = "status", a1, a2] = process.argv.slice(2).filter((x) => !x.startsWith("--"));
const LIVE = process.argv.includes("--live") && process.argv.includes("--yes");
const RPC = process.env.RPC || "http://127.0.0.1:8545";
const provider = new ethers.JsonRpcProvider(RPC, undefined, { staticNetwork: true });
const chainId = Number((await provider.getNetwork()).chainId);
let dep = {};
try { dep = JSON.parse(fs.readFileSync(new URL("../deploy-" + chainId + ".json", import.meta.url), "utf8")); } catch (e) { /* env only */ }
const GRID = process.env.GRID || dep.address, BURN = process.env.BURN || dep.burnFund;
if (!GRID) { console.error("No game address: set GRID or deploy first"); process.exit(1); }
const key = cmd === "accept-keeper" ? process.env.KEEPER_KEY : process.env.OWNER_KEY;
const signer = key ? new ethers.Wallet(key, provider) : null;
const grid = new ethers.Contract(GRID, gridAbi, signer || provider);
const burn = BURN ? new ethers.Contract(BURN, burnAbi, signer || provider) : null;
const H = (v) => ethers.formatEther(v) + " HYPE";

async function status() {
  const [owner, keeper, pk, kAt, paused, maxPot, jackpot, owed, fee, share, odds, mult, win, min, treasury, cur] = await Promise.all([
    grid.owner(), grid.keeper(), grid.pendingKeeper(), grid.keeperAt(), grid.paused(), grid.maxPot(), grid.jackpot(), grid.treasuryOwed(),
    grid.feeBps(), grid.jackpotShareBps(), grid.jackpotOdds(), grid.jackpotMult(), grid.winMult(), grid.minStake(), grid.treasury(), grid.currentRound()]);
  console.log("chain", chainId, "| game", GRID, "| round now", String(cur));
  console.log("owner", owner, "| keeper", keeper, pk !== ethers.ZeroAddress ? "| proposed keeper " + pk + " from " + new Date(Number(kAt) * 1000).toISOString() : "");
  console.log("paused", paused, "| pot cap", maxPot === 0n ? "none" : H(maxPot), "| minimum", H(min));
  console.log("fee", Number(fee) / 100 + "%", "| jackpot share of fee", Number(share) / 100 + "%", "| jackpot 1 in", String(odds), "up to", String(mult), "times the minute's fee | win cap", String(win) + "x");
  console.log("held: game balance", H(await provider.getBalance(GRID)), "| jackpot", H(jackpot), "| fees not yet paid out", H(owed));
  console.log("keeper balance", H(await provider.getBalance(keeper)), "| fees are paid to", treasury, BURN && treasury.toLowerCase() === BURN.toLowerCase() ? "(the burn fund)" : "(NOT the burn fund on file)");
  for (let r = Number(cur) - 2, n = 0; r >= 0 && n < 6; r--, n++) {
    const R = await grid.rounds(r);
    if (R.total > 0n) console.log("  round", r, ["pending", "settled", "cancelled"][Number(R.state)], "pot", H(R.total), "players", String(R.players), Number(R.state) === 1 ? "paid " + H(R.paid) + " fee " + H(R.fee) : "");
  }
  if (burn) {
    const [bps, reserve, payeeOwed, spent, burned, token, swapper, deadline, payee, op] = await Promise.all([burn.burnBps(), burn.burnReserve(), burn.payeeOwed(), burn.totalSpent(), burn.totalBurned(), burn.token(), burn.swapper(), burn.tokenDeadline(), burn.payee(), burn.operator()]);
    console.log("burn fund", BURN, "| burn share", Number(bps) / 100 + "%", "| reserve", H(reserve), "| project share waiting", H(payeeOwed), "| payee", payee);
    console.log("  token", token === ethers.ZeroAddress ? "not set (deadline " + new Date(Number(deadline) * 1000).toISOString().slice(0, 10) + ")" : token, "| swapper", swapper, "| operator", op, "| spent", H(spent), "| tokens burned", String(burned));
  }
}

const need = (v, what) => { if (!v) { console.error("missing " + what); process.exit(1); } return v; };
const acts = {
  "pause": () => [grid, "setPaused", [true]],
  "unpause": () => [grid, "setPaused", [false]],
  "revoke-keeper": () => [grid, "revokeKeeper", []],
  "propose-keeper": () => [grid, "proposeKeeper", [ethers.getAddress(need(a1, "address"))]],
  "accept-keeper": () => [grid, "acceptKeeper", []],
  "propose-owner": () => [grid, "proposeOwner", [ethers.getAddress(need(a1, "address"))]],
  "accept-owner": () => [grid, "acceptOwner", []],
  "burn-propose-owner": () => [need(burn, "burn fund address"), "proposeOwner", [ethers.getAddress(need(a1, "address"))]],
  "burn-accept-owner": () => [need(burn, "burn fund address"), "acceptOwner", []],
  "max-pot": () => [grid, "setMaxPot", [ethers.parseEther(need(a1, "amount"))]],
  "pay-treasury": () => [grid, "payTreasury", []],
  "withdraw": () => [need(burn, "burn fund address"), "withdraw", []],
  "set-token": () => [need(burn, "burn fund address"), "setToken", [ethers.getAddress(need(a1, "token")), ethers.getAddress(need(a2, "swapper"))]],
  "set-floor": () => [need(burn, "burn fund address"), "setFloor", [ethers.parseEther(need(a1, "tokens per HYPE"))]],
  "burn": () => [need(burn, "burn fund address"), "buyAndBurn", [ethers.parseEther(need(a1, "amount")), ethers.parseEther(need(a2, "least tokens"))]],
  "return-to-players": () => [need(burn, "burn fund address"), "returnToPlayers", []],
};

if (cmd === "status") { await status(); process.exit(0); }
if (!acts[cmd]) { console.error("unknown command " + cmd); process.exit(1); }
const [c, fn, args] = acts[cmd]();
console.log((LIVE ? "SENDING " : "dry run: would send ") + fn + "(" + args.map(String).join(", ") + ") to " + c.target + " on chain " + chainId);
if (!LIVE) process.exit(0);
if (!signer) { console.error("no key in the environment"); process.exit(1); }
try {
  await c[fn].staticCall(...args);                // fails here, with the contract's reason, before anything is sent
  const tx = await c[fn](...args);
  const rc = await tx.wait();
  console.log("ok", tx.hash, "gas", String(rc.gasUsed));
} catch (e) { console.error("refused:", (e.revert && e.revert.name) || e.shortMessage || e.reason || e.message); process.exit(1); }
