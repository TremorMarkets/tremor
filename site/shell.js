// Shared page chrome: phone menu, mode chip, footer status, the words that differ in live mode.
// No dependency on the engine being started.
(() => {
  "use strict";
  const C = window.GRID_CONFIG || {};
  const live = !!C.grid;
  const test = live && !!(C.chain && C.chain.test);
  // The capped rehearsal on the real chain (/play?rehearsal=1): real HYPE, a small pot cap, not the public launch.
  const rehearsal = live && !test && !!(C.chain && C.chain.rehearsal);
  const VERSION = "0.9" + (!live ? " practice" : test || rehearsal ? " rehearsal" : "");

  // Times on the pages are the visitor's own local time, named by its short zone ("GMT", "CET", "GMT+5:30").
  // Link previews and the docs' worked examples stay in UTC and say so.
  const p2 = (n) => String(n).padStart(2, "0");
  let zone = "local time";
  try { zone = new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName").value || zone; } catch (e) { /* keeps the plain words */ }
  window.TremorTime = {
    zone,
    hhmm: (ms) => { const d = new Date(ms); return p2(d.getHours()) + ":" + p2(d.getMinutes()); },
    hhmmss: (ms) => { const d = new Date(ms); return p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds()); },
    utc: (ms) => new Date(ms).toISOString().slice(11, 16)
  };
  for (const n of document.querySelectorAll("[data-tz]")) n.textContent = zone;

  for (const n of document.querySelectorAll("[data-brand]")) n.textContent = C.name || "Tremor";

  for (const chip of document.querySelectorAll("[data-mode]")) {
    chip.textContent = "";
    chip.append(test ? "Test network" : rehearsal ? "Rehearsal" : live ? "Live on " + C.chain.name : "Practice mode");
    chip.title = test ? "Rehearsal on Elysium's test network. Test HYPE only, it has no value" : rehearsal ? "A capped rehearsal on " + C.chain.name + " with real HYPE. Not the public launch" : live ? "The game contract is deployed on " + C.chain.name : C.practiceByChoice ? "Practice: picks are scored in this browser and no money moves. The live game is on the racecard" : "No contract is live. Picks are scored and no money moves";
  }

  for (const n of document.querySelectorAll("[data-foot-status]")) {
    n.textContent = (test ? "Rehearsal on Elysium's test network, test HYPE only" : rehearsal ? "Capped rehearsal on " + C.chain.name + ", real HYPE" : live ? "Live on " + C.chain.name : "Practice mode, no money accepted") + " · " + (live ? "Game contract " + C.grid : C.practiceByChoice ? "The live game is on the racecard" : "No public contract yet") + " · Version " + VERSION;
  }

  // Wording that is only true in one mode. An element can carry the words for a live contract (data-live), for
  // a rehearsal with test money (data-test, falling back to data-live), or be dropped when a contract is live
  // (data-live-hide). The files themselves carry the live words, because that is what a reader without this script
  // gets (a search engine, a link preview). With no contract configured the practice words are put back from
  // data-practice-html, which holds this site's own markup.
  if (!live) {
    for (const n of document.querySelectorAll("[data-practice-html]")) n.innerHTML = n.getAttribute("data-practice-html");
    for (const n of document.querySelectorAll("[data-live-hide]")) n.hidden = false;
    for (const n of document.querySelectorAll("[data-live-show]")) n.hidden = true;
  }
  if (live) {
    for (const n of document.querySelectorAll("[data-live]")) n.textContent = (test && n.getAttribute("data-test")) || n.getAttribute("data-live");
    for (const n of document.querySelectorAll("[data-live-hide]")) n.hidden = true;
    // Shown only with a live contract: proof links, with the contract's page on the explorer filled in.
    for (const n of document.querySelectorAll("[data-live-show]")) n.hidden = false;
    if (C.chain.explorer && C.grid) for (const n of document.querySelectorAll("a[data-contract-link]")) n.href = C.chain.explorer.replace(/\/$/, "") + "/address/" + C.grid;
  }

  // Once the token exists (config.js "token"), the sentences that said there was none give way to the ones that
  // name it. The address is the only thing taken on trust from the settings file; everything else is wording.
  const tok = C.token || {};
  if (/^0x[0-9a-fA-F]{40}$/.test(tok.address || "")) {
    for (const n of document.querySelectorAll("[data-token-hide]")) n.hidden = true;
    for (const n of document.querySelectorAll("[data-token]")) n.hidden = false;
    for (const n of document.querySelectorAll("[data-token-sym]")) n.textContent = tok.symbol ? "$" + String(tok.symbol).replace(/^\$/, "") : "the project's token";
    for (const n of document.querySelectorAll("[data-token-addr]")) n.textContent = tok.address;
    for (const n of document.querySelectorAll("[data-token-buy]")) { if (/^https:\/\//.test(tok.buyUrl || "")) n.href = tok.buyUrl; else n.hidden = true; }
    // The token's own address, named as the token's, at the foot of every page. The game's contract is a different
    // address and is labelled as the game's, so nobody copies the wrong one.
    const sym = tok.symbol ? "$" + String(tok.symbol).replace(/^\$/, "") : "Token";
    for (const base of document.querySelectorAll(".site-foot .foot-base")) {
      const row = document.createElement("div"); row.className = "foot-token";
      const label = document.createElement("span"); label.textContent = sym + " token address";
      const code = document.createElement("code"); code.className = "fig"; code.textContent = tok.address;
      const btn = document.createElement("button"); btn.type = "button"; btn.className = "btn ghost sm"; btn.setAttribute("data-copy-token", ""); btn.textContent = "Copy";
      row.append(label, code, btn);
      base.parentNode.insertBefore(row, base);
    }
    // Copy buttons for the token's address. They show only where the browser can copy.
    const canCopy = !!(navigator.clipboard && window.isSecureContext);
    for (const b of document.querySelectorAll("[data-copy-token]")) {
      if (!canCopy) { b.hidden = true; continue; }
      const words = b.textContent;
      b.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(tok.address); b.textContent = "Copied"; } catch (e) { b.textContent = "Could not copy"; }
        setTimeout(() => { b.textContent = words; }, 1600);
      });
    }
  }

  // The house wallet is disclosed wherever a block is marked for it, and only while one is configured.
  if (live && C.house && /^0x[0-9a-fA-F]{40}$/.test(C.house.address || "")) {
    for (const n of document.querySelectorAll("[data-house]")) n.hidden = false;
    for (const n of document.querySelectorAll("[data-house-addr]")) n.textContent = C.house.address;
    for (const n of document.querySelectorAll("[data-house-max]")) n.textContent = C.house.maxStake;
  }

  // Feature races (config.js "feature"): shown only while they are switched on, and only with a house wallet configured.
  const fe = live && C.house && C.house.address && C.feature && Number(C.feature.every) > 0 ? Math.floor(Number(C.feature.every)) : 0;
  if (fe) {
    const every = fe === 60 ? "every hour, on the hour" : fe === 30 ? "every half hour" : "every " + fe + " minutes";
    const nextAt = () => window.TremorTime.hhmm(Math.ceil((Date.now() + 1000) / (fe * 60000)) * fe * 60000);
    for (const n of document.querySelectorAll("[data-feature]")) n.hidden = false;
    for (const n of document.querySelectorAll("[data-feature-every]")) n.textContent = every;
    for (const n of document.querySelectorAll("[data-feature-stake]")) n.textContent = String(C.feature.stake || "0.01");
    const tick = () => { for (const n of document.querySelectorAll("[data-feature-next]")) n.textContent = nextAt(); };
    tick(); setInterval(tick, 15000);
  }

  // The replacement burn fund (config.js "burnNext"): its addresses and the first moment it may buy.
  if (C.burnNext) {
    const X = (a) => (C.chain && C.chain.explorer ? C.chain.explorer.replace(/\/$/, "") + "/address/" + a : "");
    for (const [k, v] of [["fund", C.burnNext.fund], ["sink", C.burnNext.sink], ["route", C.burnNext.route]]) {
      for (const n of document.querySelectorAll("[data-next-" + k + "]")) { n.textContent = v; if (n.tagName === "A" && X(v)) n.href = X(v); }
    }
    for (const n of document.querySelectorAll("[data-next-from]")) n.textContent = C.burnNext.from;
  }

  // Tables (config.js "tables"): the links, the docs section and the racecard line show only once the bond
  // contract's address is set there, which is done when the contract is deployed and the owner says go.
  const tablesOn = live && C.tables && /^0x[0-9a-fA-F]{40}$/.test(C.tables.bond || "");
  if (tablesOn) {
    for (const n of document.querySelectorAll("[data-tables]")) n.hidden = false;
    for (const n of document.querySelectorAll("[data-bond-addr]")) n.textContent = C.tables.bond;
    for (const n of document.querySelectorAll("[data-bond-tokens]")) n.textContent = Number(C.tables.bondTokens || 1000000).toLocaleString("en-GB");
    for (const n of document.querySelectorAll("[data-kick-pct]")) n.textContent = String(C.tables.kickbackPct || 30) + "%";
    for (const n of document.querySelectorAll("[data-cover-hype]")) n.textContent = String(C.tables.coverHypePerMillion || 5);
    if (C.tables.now) for (const n of document.querySelectorAll("[data-tables-now]")) { n.textContent = C.tables.now; n.hidden = false; }
  }

  // The house wallet's running result, read from the contract through /api/player, with a link to its record page.
  // Shown only once it has run a race. Wins and losses alike: the figures are whatever the contract says.
  const houseRecs = document.querySelectorAll("[data-house-record]");
  if (live && houseRecs.length && C.house && /^0x[0-9a-fA-F]{40}$/.test(C.house.address || "") && C.chain && C.chain.id !== 31337) {
    fetch("/api/player?a=" + C.house.address).then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (!j || j.v !== 1) return;
      const run = j.won + j.part + j.lost;
      if (!run) return;
      const fig = (t) => { const s = document.createElement("span"); s.className = "fig"; s.textContent = t; return s; };
      const n3 = (wei) => (Number(BigInt(wei)) / 1e18).toFixed(3);
      const SYM = (C.chain && C.chain.symbol) || "HYPE";
      for (const n of houseRecs) {
        const a = document.createElement("a"); a.href = "/record?a=" + C.house.address; a.textContent = "The house wallet's record so far";
        n.textContent = "";
        n.append(a, ": ", fig(String(j.won)), j.won === 1 ? " win in " : " wins in ", fig(String(run)), run === 1 ? " race, " : " races, ", fig(n3(j.stakedRun)), " " + SYM + " staked and ", fig(n3(j.backRun)), " " + SYM + " back");
        n.hidden = false;
      }
    }).catch(() => { /* the disclosure stands without the figures */ });
  }

  // The link for the page you are on is marked, so the header can be pasted unchanged. Links to a section of
  // another page (Results, Scoring) are never marked.
  const here = (p) => p.replace(/\.html$/, "").replace(/\/index$/, "/").replace(/(.)\/$/, "$1");
  for (const a of document.querySelectorAll(".nav a, .menu a")) {
    if (a.hasAttribute("aria-current")) continue;
    let u; try { u = new URL(a.getAttribute("href"), location.href); } catch (e) { continue; }
    if (u.origin === location.origin && !u.hash && here(u.pathname) === here(location.pathname)) a.setAttribute("aria-current", "page");
  }

  const btn = document.querySelector(".menu-btn");
  const menu = document.getElementById("menu");
  if (btn && menu) {
    const set = (open) => { menu.hidden = !open; btn.setAttribute("aria-expanded", open ? "true" : "false"); };
    btn.addEventListener("click", () => set(menu.hidden));
    menu.addEventListener("click", (e) => { if (e.target.closest("a")) set(false); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !menu.hidden) { set(false); btn.focus(); } });
    // Wide screens show the links in the bar and hide the menu button: close the menu when that happens.
    window.addEventListener("resize", () => { if (!menu.hidden && getComputedStyle(btn).display === "none") set(false); });
  }
})();
