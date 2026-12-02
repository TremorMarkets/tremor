// Deploys TableBond on Elysium: the bond contract for tables. One token and one notice period, fixed for good.
//   node keeper/with-keys.mjs 99901 --as owner keeper/bond-deploy.mjs                    shows the plan, sends nothing
//   node keeper/with-keys.mjs 99901 --as owner keeper/bond-deploy.mjs --live --yes       deploys
// Whoever deploys it gets no power over it: the contract has no owner. Before anything is sent the token is checked
// against what $TREMOR is known to be (review finding L3: the constructor accepts any address with code, including a
// wallet with delegated code, so the check is made here). The record goes to bond-99901.json.
import { createRequire } from "module";
import fs from "fs";
const require = createRequire(new URL("../contracts/", import.meta.url));
const { ethers } = require("ethers");
const art = require("../contracts/artifacts/contracts/TableBond.sol/TableBond.json");
const LIVE = process.argv.includes("--live") && process.argv.includes("--yes");
const TOKEN = ethers.getAddress(process.env.TOKEN || "0x5b601A07748cE9868dD46012EbC7F7ecFb640871");
const NOTICE_DAYS = Number(process.env.NOTICE_DAYS || 7);
const WANT = { name: "Tremor", symbol: "TREMOR", decimals: 18, supply: 1000000000n * 10n ** 18n };

let rpc = process.env.RPC;
if (!rpc) { try { const m = fs.readFileSync(new URL("./.env", import.meta.url), "utf8").match(/^RPC=(https?:\S+)/m); if (m) rpc = m[1]; } catch (e) { /* public node */ } }
const provider = new ethers.JsonRpcProvider(rpc || "https://rpc.elysium.kinetiq.xyz", 99901, { staticNetwork: true });
const stop = (why) => { console.error("STOPPED: " + why + ". Nothing was sent."); process.exit(1); };

if (!(NOTICE_DAYS >= 1 && NOTICE_DAYS <= 90 && Number.isInteger(NOTICE_DAYS))) stop("the notice must be a whole number of days from 1 to 90");
const code = await provider.getCode(TOKEN);
if (code === "0x") stop("there is no contract at the token address");
if (code.toLowerCase().startsWith("0xef0100")) stop("the token address is a wallet with delegated code, not a token contract");
const erc = new ethers.Contract(TOKEN, ["function name() view returns (string)", "function symbol() view returns (string)", "function decimals() view returns (uint8)", "function totalSupply() view returns (uint256)"], provider);
const [name, symbol, decimals, supply] = await Promise.all([erc.name(), erc.symbol(), erc.decimals(), erc.totalSupply()]);
console.log("token:", name, symbol, "| decimals", Number(decimals), "| supply", ethers.formatUnits(supply, decimals), "|", TOKEN, "| code", (code.length - 2) / 2, "bytes");
if (name !== WANT.name || symbol !== WANT.symbol || Number(decimals) !== WANT.decimals || supply !== WANT.supply) stop("the token does not match what $TREMOR is known to be (" + WANT.name + ", " + WANT.symbol + ", 18 decimals, 1,000,000,000)");
console.log("notice:", NOTICE_DAYS, "days (" + NOTICE_DAYS * 86400 + " seconds), fixed in the contract");

const factory = new ethers.ContractFactory(art.abi, art.bytecode, provider);
const tx = await factory.getDeployTransaction(TOKEN, NOTICE_DAYS * 86400);
const gas = await provider.estimateGas({ ...tx, from: process.env.DEPLOY_KEY ? new ethers.Wallet(process.env.DEPLOY_KEY).address : "0x0000000000000000000000000000000000000001" }).catch(() => null);
const fee = await provider.getFeeData();
if (gas) console.log("deployment: about", String(gas), "gas, about", ethers.formatEther(gas * (fee.maxFeePerGas || fee.gasPrice || 0n)), "HYPE at the current gas price");
if (process.env.DEPLOY_KEY) { const w = new ethers.Wallet(process.env.DEPLOY_KEY); console.log("deployer:", w.address, "| holds", ethers.formatEther(await provider.getBalance(w.address)), "HYPE"); }
if (!LIVE) { console.log("plan only. Add --live --yes to deploy."); process.exit(0); }

if (!process.env.DEPLOY_KEY) stop("no deployer key (run through keeper/with-keys.mjs)");
const wallet = new ethers.Wallet(process.env.DEPLOY_KEY, provider);
const bond = await new ethers.ContractFactory(art.abi, art.bytecode, wallet).deploy(TOKEN, NOTICE_DAYS * 86400);
const rc = await bond.deploymentTransaction().wait();
// read back what was fixed
const made = new ethers.Contract(bond.target, art.abi, provider);
const [t, n] = await Promise.all([made.token(), made.NOTICE()]);
if (t !== TOKEN || Number(n) !== NOTICE_DAYS * 86400) stop("the deployed contract does not hold the token and notice that were sent: do not use it (" + bond.target + ")");
const out = { chainId: 99901, address: bond.target, token: TOKEN, symbol, noticeSeconds: NOTICE_DAYS * 86400, args: [TOKEN, NOTICE_DAYS * 86400], block: rc.blockNumber, gasUsed: String(rc.gasUsed), deployedAt: new Date().toISOString() };
fs.writeFileSync(new URL("../bond-99901.json", import.meta.url), JSON.stringify(out, null, 2));
console.log("TableBond deployed at", bond.target, "| block", rc.blockNumber, "| gas", String(rc.gasUsed));
console.log("Next: verify the source on the explorer, set TABLE_BOND_ADDRESS for the site's functions and tables.bond in site/config.js.");
