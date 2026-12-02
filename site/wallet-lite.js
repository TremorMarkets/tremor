// A small wallet helper for pages that do not load the game engine (core.js): /tables and /table.
// It connects a wallet the way the racecard does: the sign in window when a Privy app is set, the browser's own
// wallet otherwise or when asked (connect({ direct: true })), a switch to the configured chain, and account changes.
//
//   TremorLite.connect({ direct })  Resolves to the address, or "" when it did not connect (a note says why).
//   TremorLite.account              The connected address, or "".
//   TremorLite.signer               An ethers signer for it, or null.
//   TremorLite.provider             An ethers provider for reads on the configured chain, once ethers is loaded.
//   TremorLite.on(event, fn)        account(address or "")  note({ text, bad })  walletHelp(true)
//   TremorLite.signMessage(text)    personal_sign by the connected wallet.
//   TremorLite.load()               Loads ethers if the page has not, and makes the read provider.
//   TremorLite.ensureChain()        True when the wallet is on the configured chain (asks it to switch first).
//   TremorLite.href(path)           A link inside the site. On a local test run it keeps the test settings.
//
// Local testing only (location.hostname is localhost or 127.0.0.1, checked as site/config.js does; ignored anywhere
// else): ?devkey=<private key> signs with an ethers.Wallet on the configured node, and
// ?chain=31337&rpc=http://127.0.0.1:<port>&bond=<address>&token=<address> point the page at a local chain, the bond
// contract and the token.
(() => {
  "use strict";
  const C = window.GRID_CONFIG;
  const qs = new URLSearchParams(location.search);
  const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
  const addr = (v) => (/^0x[0-9a-fA-F]{40}$/.test(v || "") ? v : "");
  const ROOT = (() => { try { return new URL(".", document.currentScript.src).href; } catch (e) { return "/"; } })();

  // The settings a local run is allowed to change, and the part of the address bar that carries them to the next page.
  const keep = new URLSearchParams();
  if (LOCAL) {
    const id = Number(qs.get("chain"));
    if (Number.isInteger(id) && id > 0 && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(qs.get("rpc") || "")) {
      C.chain = { id, name: "Local test chain", rpc: qs.get("rpc"), explorer: "", symbol: "HYPE", test: true };
      C.privyAppId = ""; // a local chain is tested with a key or the browser's own wallet
      keep.set("chain", String(id)); keep.set("rpc", qs.get("rpc"));
    }
    if (addr(qs.get("bond"))) { C.tables = { ...(C.tables || {}), bond: qs.get("bond") }; keep.set("bond", qs.get("bond")); }
    if (addr(qs.get("token"))) { C.token = { ...(C.token || {}), address: qs.get("token") }; keep.set("token", qs.get("token")); }
    if (/^0x[0-9a-fA-F]{64}$/.test(qs.get("devkey") || "")) keep.set("devkey", qs.get("devkey"));
  }
  const SYM = (C.chain && C.chain.symbol) || "HYPE";

  let E = window.ethers || null, provider = null, signer = null, account = "", eth = null, viaWallet = false, watching = false;
  const handlers = {};
  const emit = (ev, v) => { for (const f of handlers[ev] || []) { try { f(v); } catch (e) { /* one listener must not stop the others */ } } };
  const note = (text, bad) => emit("note", { text, bad: !!bad });

  function load() {
    if (provider) return Promise.resolve(E);
    const done = () => {
      E = window.ethers;
      provider = new E.JsonRpcProvider(C.chain.rpc, C.chain.id, { staticNetwork: true, batchMaxCount: 1, pollingInterval: LOCAL ? 500 : 4000, cacheTimeout: LOCAL ? -1 : 250 });
      return E;
    };
    if (window.ethers) return Promise.resolve(done());
    return new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = ROOT + "vendor/ethers.umd.min.js?v=6";
      s.onload = () => res(done());
      s.onerror = rej;
      document.head.append(s);
    });
  }
  function loadIsland() {
    if (window.TremorWallet) return Promise.resolve();
    return new Promise((res, rej) => { const s = document.createElement("script"); s.src = ROOT + "vendor/tremor-wallet.js?v=3"; s.onload = res; s.onerror = rej; document.head.append(s); });
  }

  const hex = () => "0x" + C.chain.id.toString(16);
  async function ensureChain() {
    if (!viaWallet) return true; // a test key signs on the configured node itself
    try {
      let id = await eth.request({ method: "eth_chainId" });
      if (Number(id) !== C.chain.id) {
        try { await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex() }] }); }
        catch (e) {
          // The wallet does not know the chain yet (or the switch was refused): offer to add it.
          try { await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: hex(), chainName: C.chain.name, rpcUrls: [C.chain.rpc], nativeCurrency: { name: SYM, symbol: SYM, decimals: 18 }, blockExplorerUrls: C.chain.explorer ? [C.chain.explorer] : [] }] }); } catch (e2) { /* checked below */ }
        }
        id = await eth.request({ method: "eth_chainId" });
      }
      if (Number(id) === C.chain.id) { signer = await new E.BrowserProvider(eth).getSigner(); return true; }
    } catch (e) { /* treated as the wrong network */ }
    note("Your wallet is on another network. Switch it to " + C.chain.name + ". Nothing was sent", true);
    return false;
  }

  function watch() {
    if (watching || !eth || !eth.on) return;
    watching = true;
    eth.on("chainChanged", (id) => { if (Number(id) !== C.chain.id) note("Your wallet is on another network. Switch it to " + C.chain.name, true); else note(""); });
    eth.on("accountsChanged", async (list) => {
      if (!viaWallet) return; // disconnected on the page: ignore the wallet until Connect is pressed again
      if (!list || !list.length) { signer = null; account = ""; emit("account", ""); return; }
      try { signer = await new E.BrowserProvider(eth).getSigner(); account = (await signer.getAddress()).toLowerCase(); emit("account", account); }
      catch (e) { signer = null; account = ""; emit("account", ""); }
    });
  }

  async function connect(opts) {
    const direct = !!(opts && opts.direct);
    try {
      await load();
      if (LOCAL && /^0x[0-9a-fA-F]{64}$/.test(qs.get("devkey") || "")) {
        signer = new E.Wallet(qs.get("devkey"), provider);
        viaWallet = false;
      } else {
        // With a Privy app set, Connect opens its sign in window and the wallet it returns is used from then on.
        // Without one, or when asked to go direct, the browser's own wallet is used.
        if (C.privyAppId && !direct) {
          note("Opening sign in");
          try {
            await loadIsland();
            eth = (await window.TremorWallet.connect({ appId: C.privyAppId, chain: { id: C.chain.id, name: C.chain.name, rpc: C.chain.rpc, explorer: C.chain.explorer, symbol: SYM } })).provider;
          } catch (e) {
            // The sign in service can fail or be full. A browser that has its own wallet can still connect with it.
            if (window.ethereum) emit("walletHelp", true);
            if (e && e.code === "closed") note(""); else note("Sign in did not finish. Try again", true);
            return "";
          }
          note("");
        } else eth = null;
        const w = eth || window.ethereum;
        if (!w) { note("No wallet found in this browser. Install one, or open this page inside your wallet app", true); return ""; }
        eth = w;
        await eth.request({ method: "eth_requestAccounts" });
        viaWallet = true;
        watch();
        if (!(await ensureChain())) return "";
      }
      account = (await signer.getAddress()).toLowerCase();
      note("");
      emit("account", account);
      return account;
    } catch (e) { note("Wallet did not connect", true); return ""; }
  }

  async function signMessage(text) {
    if (!signer) throw new Error("no wallet is connected");
    if (!(await ensureChain())) throw new Error("wrong network");
    return signer.signMessage(text);
  }

  window.TremorLite = {
    connect, load, ensureChain, signMessage,
    on(ev, fn) { (handlers[ev] = handlers[ev] || []).push(fn); },
    href(path) { const s = keep.toString(); return s ? path + (path.includes("?") ? "&" : "?") + s : path; },
    get account() { return account; },
    get signer() { return signer; },
    get provider() { return provider; }
  };
})();
