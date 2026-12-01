require("@nomicfoundation/hardhat-toolbox");
const fs = require("fs");
const path = require("path");

// Minimal .env loader, no dotenv dependency.
(function loadEnv() {
  const f = path.join(__dirname, ".env");
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/\s+#.*$/, "").replace(/^["']|["']$/g, "").trim();
  }
})();

const PRIVATE_KEY = process.env.PRIVATE_KEY && /^0x[0-9a-fA-F]{64}$/.test(process.env.PRIVATE_KEY) ? [process.env.PRIVATE_KEY] : [];

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true, evmVersion: "paris" },
  },
  networks: {
    hardhat: {
      chainId: 31337,
      // Local node for the keeper and the page: HH_INTERVAL=2000 npx hardhat node
      // One block every N ms and nothing in between. With automine on, two blocks in the same second push the
      // chain's clock a second ahead of real time for good, and the game is timed to the minute.
      ...(process.env.HH_INTERVAL ? { mining: { auto: false, interval: Number(process.env.HH_INTERVAL) } } : {}),
    },
    elysium: {
      url: process.env.ELYSIUM_RPC || "https://rpc.elysium.kinetiq.xyz",
      chainId: 99901,
      accounts: PRIVATE_KEY,
    },
    elysiumTestnet: {
      url: process.env.ELYSIUM_TESTNET_RPC || "https://testnet-rpc.elysium.kinetiq.xyz",
      chainId: 99801,
      accounts: PRIVATE_KEY,
    },
  },
  // Source verification on Kinetiq's explorer (Blockscout, Etherscan style API, no key needed):
  //   node ../keeper/verify.mjs            prints the two commands for the last deployment on a chain
  etherscan: {
    apiKey: { elysium: "none", elysiumTestnet: "none" },
    customChains: [
      { network: "elysium", chainId: 99901, urls: { apiURL: "https://elysium.kinetiq.xyz/api", browserURL: "https://elysium.kinetiq.xyz/explorer" } },
      { network: "elysiumTestnet", chainId: 99801, urls: { apiURL: "https://testnet.elysium.kinetiq.xyz/api", browserURL: "https://testnet.elysium.kinetiq.xyz/explorer" } },
    ],
  },
  sourcify: { enabled: false },
  gasReporter: { enabled: false },
};
