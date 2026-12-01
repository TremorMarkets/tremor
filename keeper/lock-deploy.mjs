// Deploys a TokenLock on Elysium: one token, one beneficiary, one unlock time, none of which can be changed.
//   node keeper/with-keys.mjs 99901 --as keeper keeper/lock-deploy.mjs <token> <beneficiary> <days>                  shows the plan
//   node keeper/with-keys.mjs 99901 --as keeper keeper/lock-deploy.mjs <token> <beneficiary> <days> --live --yes     deploys
// After it is deployed, tokens are locked by sending them to the lock's address in the ordinary way. Whoever
// deploys it gets no power over it. The record goes to lock-99901.json for verifying the source on the explorer.
import { createRequire } from "module";
import fs from "fs";
const require = createRequire(new URL("../contracts/", import.meta.url));
const { ethers } = require("ethers");
const art = require("../contracts/artifacts/contracts/TokenLock.sol/TokenLock.json");
const args = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const LIVE = process.argv.includes("--live") && process.argv.includes("--yes");
const [tokenIn, benIn, daysIn] = args;
const days = Number(daysIn);
if (!ethers.isAddress(tokenIn || "") || !ethers.isAddress(benIn || "") || !(days >= 1 && days <= 3650)) { console.error("usage: keeper/lock-deploy.mjs <token> <beneficiary> <days, 1 to 3650> [--live --yes]"); process.exit(1); }
let rpc = process.env.RPC;
if (!rpc) { try { const m = fs.readFileSync(new URL("./.env", import.meta.url), "utf8").match(/^RPC=(https?:\S+)/m); if (m) rpc = m[1]; } catch (e) { /* public node */ } }
const provider = new ethers.JsonRpcProvider(rpc || "https://rpc.elysium.kinetiq.xyz", 99901, { staticNetwork: true });
const token = ethers.getAddress(tokenIn), ben = ethers.getAddress(benIn);
const erc = new ethers.Contract(token, ["function symbol() view returns (string)", "function decimals() view returns (uint8)", "function totalSupply() view returns (uint256)", "function balanceOf(address) view returns (uint256)"], provider);
const [symbol, decimals, supply] = await Promise.all([erc.symbol(), erc.decimals(), erc.totalSupply()]);
const unlockAt = Math.floor(Date.now() / 1000) + Math.round(days * 86400);
console.log("token", symbol, token, "| total supply", ethers.formatUnits(supply, decimals));
console.log("beneficiary", ben, "| holds", ethers.formatUnits(await erc.balanceOf(ben), decimals), symbol, "now");
console.log("unlocks", new Date(unlockAt * 1000).toISOString().slice(0, 16).replace("T", " "), "UTC (" + days + " days from now). Nothing can take the tokens out before then.");
if (!LIVE) { console.log("plan only. Add --live --yes to deploy."); process.exit(0); }
const wallet = new ethers.Wallet(process.env.DEPLOY_KEY, provider);
const lock = await new ethers.ContractFactory(art.abi, art.bytecode, wallet).deploy(token, ben, unlockAt);
const rc = await lock.deploymentTransaction().wait();
const out = { chainId: 99901, address: lock.target, token, symbol, beneficiary: ben, unlockAt, args: [token, ben, unlockAt], gasUsed: String(rc.gasUsed), deployedAt: new Date().toISOString() };
fs.writeFileSync(new URL("../lock-99901.json", import.meta.url), JSON.stringify(out, null, 2));
console.log("TokenLock deployed at", lock.target, "| gas", String(rc.gasUsed));
console.log("To lock tokens, send", symbol, "to that address. Check with locked() and secondsLeft() on the explorer.");
