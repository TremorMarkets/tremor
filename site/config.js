// The one place launch facts live. Empty string = not live yet, and the page says so.
window.GRID_CONFIG = {
  name: "Tremor",                 // working name
  chain: {
    id: 99901,
    name: "Elysium",
    rpc: "https://rpc.elysium.kinetiq.xyz",
    explorer: "https://elysium.kinetiq.xyz", // Kinetiq's own explorer: the one the contract source is verified on
    symbol: "HYPE"
  },
  // Live since 1 Dec 2026. Empty strings here would put the whole site back in practice mode.
  grid: "0x2a4Dc474f00E54c8d48425b958747c3B6fb83F2d", // Grid contract address
  burn: "0x7e0f59F19Ed5011cCbf4F2bE45E7B7c7DE783C0B", // BurnFund contract address (the game's fee is paid to it)
  // The house wallet. Fill the address ONLY while it is running: the site then discloses it.
  house: { address: "0xFCB382D1e28401d2658002ccf0f07C857a59573b", maxStake: "0.05" },
  // Feature races: every this many minutes (60 = the race at the top of each hour) the house wallet enters first.
  // 0 = none. Set it ONLY while the house wallet is set to do the same: the site says the house enters first, so
  // the house must be doing it. stake is what it enters with.
  feature: { every: 0, stake: "0.01" },
  privyAppId: "cmx4xyo2900480gi9e2r8p8cx", // Privy app id (public). Empty = use the browser's own wallet.
  // A capped rehearsal on Elysium before the public switch: fill these, then open /play?rehearsal=1.
  rehearsal: { grid: "0x2a4Dc474f00E54c8d48425b958747c3B6fb83F2d", burn: "0x7e0f59F19Ed5011cCbf4F2bE45E7B7c7DE783C0B" },
  token: { symbol: "TREMOR", address: "0x5b601A07748cE9868dD46012EbC7F7ecFb640871", buyUrl: "" },
  // Tables (hosts who lock a bond and bring players). An empty bond means tables are not open. bondTokens is whole tokens.
  // "now" is where things stand today, shown on the tables pages and in Docs. Empty it when it stops being true.
  tables: { bond: "0x7Ae96cC23EbD5a6eC0AaDaeC393380A38945c1dc", bondTokens: "1000000", kickbackPct: 30, coverHypePerMillion: 5,
    now: "Where it stands today: nothing has been paid and nothing is accruing yet. The kickback is priced from the burn fund's own buys, and the fund that can burn the token makes its first buy no sooner than 4 Dec 2026. The purse that pays hosts has not been funded yet" },
  // The replacement burn fund (deployed 2 Dec 2026). The game's fee still goes to "burn" above until this one has
  // burned once. "from" is the first moment it may buy: two days after the token was named on it.
  burnNext: { fund: "0xfc75B490E000121D7e92BbdA75210B6fdf78f76D", sink: "0x8F71186a9AEB566bFc6dCc5026D3C1a82d09C07f", route: "0xeB6E3cDE599058DBDBa0759523174630bdB28695", from: "4 Dec 2026, 07:44 UTC" },
  hlApi: "https://api.hyperliquid.xyz/info",
  hlWs: "wss://api.hyperliquid.xyz/ws",
  // As built in Grid.sol and BurnFund.sol. Shown before a contract is live, then read from the contracts.
  defaults: { feeBps: 1000, jackpotShareBps: 0, jackpotOdds: 1000, jackpotMult: 0, winMult: 24, burnBps: 10000, maxPot: "" }
};

// Rehearsal on Elysium's test network: /play?testnet=<grid address>&burn=<burn fund address>
// Test HYPE only. The chain is fixed here, so this link can never point a wallet at the real network.
(() => {
  const q = new URLSearchParams(location.search);
  const addr = (v) => (/^0x[0-9a-fA-F]{40}$/.test(v || "") ? v : "");
  const C = window.GRID_CONFIG;
  // On the local preview server price history goes through its small cache (qa/serve.mjs), so many page loads
  // from one machine do not use up Hyperliquid's request allowance. Live prices still come over the websocket.
  if (["localhost", "127.0.0.1"].includes(location.hostname)) C.hlApi = "/hl";
  // Local testing only: point the page at a hardhat node. Ignored on any real host.
  if (["localhost", "127.0.0.1"].includes(location.hostname) && addr(q.get("grid"))) {
    C.grid = q.get("grid");
    C.burn = addr(q.get("burn"));
    C.chain = { id: 31337, name: "Local test chain", rpc: "http://127.0.0.1:8545", explorer: "", symbol: "HYPE", test: true };
    C.privyAppId = ""; // the local chain is tested with the browser's own wallet
    return;
  }
  // Free practice on the live site: /play?practice=1 (the racecard only) runs this one page view with no contract, so picks are scored
  // against live prices in the browser and no wallet or money is involved. The live game's address is kept in
  // C.liveGrid so the page can say that a real game exists and link to it.
  if (q.get("practice") === "1" && C.grid && /^\/play(\.html)?\/?$/.test(location.pathname)) {
    C.liveGrid = C.grid;
    C.grid = ""; C.burn = "";
    C.practiceByChoice = true;
    return;
  }
  // The real chain: the addresses come from this file, never from the link.
  if (q.get("rehearsal") === "1" && addr(C.rehearsal.grid) && !C.grid) {
    C.grid = C.rehearsal.grid;
    C.burn = addr(C.rehearsal.burn);
    C.chain = { ...C.chain, rehearsal: true };
    return;
  }
  const g = addr(q.get("testnet"));
  if (!g) return;
  C.grid = g;
  C.burn = addr(q.get("burn"));
  C.chain = { id: 99801, name: "Elysium test network", rpc: "https://testnet-rpc.elysium.kinetiq.xyz", explorer: "", symbol: "HYPE", test: true };
})();
