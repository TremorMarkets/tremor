// Deploys the replacement burn fund on Elysium: BurnSink, BurnFundV2 (with that sink) and V4BuyRoute.
//   node keeper/with-keys.mjs 99901 --as owner keeper/burn-v2-deploy.mjs                    shows the plan, sends nothing
//   node keeper/with-keys.mjs 99901 --as owner keeper/burn-v2-deploy.mjs --live --yes       deploys the three contracts
// It deploys and checks. It does NOT set the game, name the token or move the game's fees: those are separate owner
// steps, in the order given in design/tables/burn-v2.md. The record goes to burn-v2-99901.json.
import { createRequire } from "module";
import fs from "fs";
const require = createRequire(new URL("../contracts/", import.meta.url));
const { ethers } = require("ethers");
const art = (n) => require("../contracts/artifacts/contracts/next/" + n + ".sol/" + n + ".json");
const LIVE = process.argv.includes("--live") && process.argv.includes("--yes");
const env = (k, d) => ethers.getAddress(process.env[k] || d);
const TOKEN = env("TOKEN", "0x5b601A07748cE9868dD46012EbC7F7ecFb640871");
const ROUTER = env("ROUTER", "0x1B341FDD55d56F8E08409A2C25DDFad93Eb03C1a");
const WHYPE = env("WHYPE", "0xbA876237B0F021A6c6D852d6c26E107997cC5E81");
const HOOK = env("HOOK", "0xe0dEF4221b9840a610D4e7d55812a79A6431a8eC");
const FEE = 0x800000, TICK = 200;
const live = JSON.parse(fs.readFileSync(new URL("../deploy-99901.json", import.meta.url), "utf8"));

let rpc = process.env.RPC;
if (!rpc) { try { const m = fs.readFileSync(new URL("./.env", import.meta.url), "utf8").match(/^RPC=(https?:\S+)/m); if (m) rpc = m[1]; } catch (e) { /* public node */ } }
const provider = new ethers.JsonRpcProvider(rpc || "https://rpc.elysium.kinetiq.xyz", 99901, { staticNetwork: true });
const stop = (why) => { console.error("STOPPED: " + why + ". Nothing more was sent."); process.exit(1); };

// the token is what it should be, and every outside contract has code
const erc = new ethers.Contract(TOKEN, ["function name() view returns (string)", "function symbol() view returns (string)", "function decimals() view returns (uint8)", "function totalSupply() view returns (uint256)"], provider);
const [name, symbol, decimals, supply] = await Promise.all([erc.name(), erc.symbol(), erc.decimals(), erc.totalSupply()]);
if (name !== "Tremor" || symbol !== "TREMOR" || Number(decimals) !== 18 || supply !== 1000000000n * 10n ** 18n) stop("the token is not $TREMOR as known");
for (const [k, a] of [["router", ROUTER], ["WHYPE", WHYPE], ["hook", HOOK]]) if ((await provider.getCode(a)) === "0x") stop("no contract at the " + k + " address " + a);
console.log("token:", name, symbol, TOKEN);
console.log("router:", ROUTER, "| WHYPE:", WHYPE, "| hook:", HOOK, "| fee", "0x" + FEE.toString(16), "| tick spacing", TICK);

// the settings the new fund copies from the live one (same payee, same split, same deadline)
const old = new ethers.Contract(process.env.BURN || live.burnFund, ["function payee() view returns (address)", "function burnBps() view returns (uint16)", "function tokenDeadline() view returns (uint64)", "function owner() view returns (address)"], provider);
const [payee, burnBps, deadline, oldOwner] = await Promise.all([old.payee(), old.burnBps(), old.tokenDeadline(), old.owner()]);
console.log("copied from the live fund: payee", payee, "| burn share", Number(burnBps) / 100 + "%", "| token deadline", new Date(Number(deadline) * 1000).toISOString().slice(0, 10), "| its owner", oldOwner);
if (Number(deadline) * 1000 < Date.now() + 14 * 86400000) stop("the live fund's token deadline is less than two weeks away");

const key = process.env.DEPLOY_KEY;
if (key) { const w = new ethers.Wallet(key); console.log("deployer and owner of the new fund:", w.address, "| holds", ethers.formatEther(await provider.getBalance(w.address)), "HYPE"); if (w.address !== oldOwner) console.log("NOTE: that is not the live fund's owner"); }
if (!LIVE) { console.log("plan only: three deployments (sink, fund, route). Add --live --yes to deploy."); process.exit(0); }
if (!key) stop("no deployer key (run through keeper/with-keys.mjs)");
const wallet = new ethers.Wallet(key, provider);
const deploy = async (n, args) => { const a = art(n); const c = await new ethers.ContractFactory(a.abi, a.bytecode, wallet).deploy(...args); const rc = await c.deploymentTransaction().wait(); console.log(n, "deployed at", c.target, "| gas", String(rc.gasUsed)); return c; };

const sink = await deploy("BurnSink", []);
// finding L2: the sink must be exactly the compiled BurnSink, nothing else
if ((await provider.getCode(sink.target)) !== art("BurnSink").deployedBytecode) stop("the sink's code on chain is not the compiled BurnSink");
const fund = await deploy("BurnFundV2", [payee, burnBps, deadline, sink.target]);
const route = await deploy("V4BuyRoute", [ROUTER, WHYPE, TOKEN, HOOK, FEE, TICK]);

// read everything back
const f = new ethers.Contract(fund.target, art("BurnFundV2").abi, provider), r = new ethers.Contract(route.target, art("V4BuyRoute").abi, provider);
const back = { sink: await f.sink(), payee: await f.payee(), burnBps: Number(await f.burnBps()), owner: await f.owner(), routeToken: await r.token(), routeRouter: await r.router(), routeHook: await r.hook() };
if (back.sink !== sink.target || back.payee !== payee || back.burnBps !== Number(burnBps) || back.owner !== wallet.address || back.routeToken !== TOKEN || back.routeRouter !== ROUTER || back.routeHook !== HOOK) stop("a value read back from the new contracts does not match what was sent: do not use them");
// the token accepts the sink, and the route can buy (both as reads)
try { await provider.call({ from: fund.target, to: TOKEN, data: new ethers.Interface(["function transfer(address,uint256) returns (bool)"]).encodeFunctionData("transfer", [sink.target, 0n]) }); } catch (e) { stop("the token refuses a transfer to the new sink"); }
let quote = null;
try { quote = await r.swap.staticCall(TOKEN, 1n, { value: ethers.parseEther("0.001"), from: wallet.address }); } catch (e) { console.log("NOTE: the route's trial buy as a read did not pass:", (e.shortMessage || e.message || "").slice(0, 100)); }
if (quote !== null) console.log("trial buy as a read: 0.001 HYPE would buy", ethers.formatUnits(quote, 18), "TREMOR");
const out = { chainId: 99901, sink: sink.target, fund: fund.target, route: route.target, token: TOKEN, args: { fund: [payee, Number(burnBps), Number(deadline), sink.target], route: [ROUTER, WHYPE, TOKEN, HOOK, FEE, TICK] }, deployedAt: new Date().toISOString() };
fs.writeFileSync(new URL("../burn-v2-99901.json", import.meta.url), JSON.stringify(out, null, 2));
console.log("written burn-v2-99901.json. Next, one at a time and each on the owner's go: setGrid, setToken, wait two days, one small buy, then Grid.setTreasury (design/tables/burn-v2.md).");
