// The sign in and wallet window, by Privy. Built into one file (site/vendor/tremor-wallet.js) that the page only
// downloads when a visitor presses Connect. It gives the page a standard wallet object and nothing else:
//   await TremorWallet.connect({ appId, chain })  ->  { provider, address }
//   await TremorWallet.logout()
// Build:  cd wallet && npm run build
import React, { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { PrivyProvider, usePrivy, useWallets, useLogin } from "@privy-io/react-auth";
import { defineChain } from "viem";

let now = { ready: false, authenticated: false, wallets: [], walletsReady: false };
let fns = null, mounted = null, loginFail = null;
const waiting = new Set();
const until = (test, ms) => new Promise((res, rej) => {
  if (test(now)) return res(now);
  const w = { test, res, rej };
  waiting.add(w);
  if (ms) setTimeout(() => { if (waiting.delete(w)) rej(new Error("timeout")); }, ms);
});
const flush = () => { for (const w of [...waiting]) if (w.test(now)) { waiting.delete(w); w.res(now); } };
const failAll = (e) => { for (const w of [...waiting]) { waiting.delete(w); w.rej(e); } };

function Bridge() {
  const { ready, authenticated, logout, connectWallet } = usePrivy();
  const { wallets, ready: walletsReady } = useWallets();
  const { login } = useLogin({ onError: (e) => { if (loginFail) loginFail(e); } });
  useEffect(() => {
    now = { ready, authenticated, wallets, walletsReady };
    fns = { login, logout, connectWallet };
    flush();
  });
  return null;
}

function mount({ appId, chain }) {
  if (mounted) return;
  const net = defineChain({
    id: chain.id, name: chain.name,
    nativeCurrency: { name: chain.symbol, symbol: chain.symbol, decimals: 18 },
    rpcUrls: { default: { http: [chain.rpc] } },
    blockExplorers: chain.explorer ? { default: { name: "Explorer", url: chain.explorer } } : undefined,
  });
  const ethereum = defineChain({ id: 1, name: "Ethereum", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["https://eth.llamarpc.com"] } } });
  const hyperEvm = defineChain({ id: 999, name: "HyperEVM", nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 }, rpcUrls: { default: { http: ["https://rpc.hyperliquid.xyz/evm"] } } });
  const el = document.createElement("div");
  el.id = "tremor-wallet";
  document.body.append(el);
  mounted = createRoot(el);
  mounted.render(
    <PrivyProvider appId={appId} config={{
      // No default chain on purpose. With one, Privy makes the wallet add and switch to Elysium before it may even
      // sign in, and the sign in message names Elysium, which some wallets (phone wallets over WalletConnect, smart
      // contract wallets) cannot do or cannot be checked on. So a wallet signs in on whatever chain it is on, and
      // the switch to Elysium happens afterwards, where the page can say plainly if it did not work.
      supportedChains: [net, ethereum, hyperEvm],
      // Wallets only for now (1 Dec 2026). Email and social sign in make the visitor a new wallet, and the page has
      // no way yet to show its balance or send money out of it, so they stay off until that panel exists.
      loginMethods: ["wallet"],
      embeddedWallets: { ethereum: { createOnLogin: "off" } },
      appearance: { theme: "#03070d", accentColor: "#6fcde8", logo: location.origin + "/icon.svg", showWalletLoginFirst: true, walletChainType: "ethereum-only" },
    }}>
      <Bridge />
    </PrivyProvider>
  );
}

async function connect(opts) {
  mount(opts);
  await until((s) => s.ready, 20000);
  if (!now.authenticated) {
    const left = new Promise((_, rej) => { loginFail = (e) => rej(Object.assign(new Error("closed"), { code: "closed", cause: e })); });
    fns.login();
    try { await Promise.race([until((s) => s.authenticated), left]); } catch (e) { failAll(e); throw e; } finally { loginFail = null; }
  }
  // After signing in with an email or a social account the wallet is made in the background: wait for it.
  await until((s) => s.walletsReady && s.wallets.length > 0, 30000);
  const w = now.wallets[0];
  try { await w.switchChain(opts.chain.id); } catch (e) { /* the page checks the network itself and says so */ }
  const provider = await w.getEthereumProvider();
  return { provider, address: w.address, embedded: w.walletClientType === "privy" };
}

async function logout() { if (fns && now.authenticated) await fns.logout(); }

window.TremorWallet = { connect, logout };
