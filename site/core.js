// Tremor engine. No DOM in here: live Hyperliquid data, scoring, the chain, the wallet, practice picks.
// Pages subscribe with Tremor.on(event, fn) and draw from Tremor.frame().
//
// Events: ready(card) card(card) tick() minute({t, winner, coin}) log(rows) chain(state) account(address)
//         note({text, bad}) feed(status) fail(where) stats(S.stats, every 30 s from /api/stats)
(() => {
  "use strict";
  const C = window.GRID_CONFIG;
  let E = window.ethers;
  const qs = new URLSearchParams(location.search);
  const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
  // Where the site's own files live: the folder this script was loaded from. A page that sits in a sub folder
  // still finds card.json and the wallet library at the site root.
  const ROOT = (() => { try { return new URL(".", document.currentScript.src).href; } catch (e) { return ""; } })();

  // Local testing only: point the page at a hardhat node. Ignored on any real host.
  if (LOCAL && qs.get("grid")) {
    C.grid = qs.get("grid");
    C.burn = qs.get("burn") || "";
    C.chain = { id: 31337, name: "Local test chain", rpc: "http://127.0.0.1:8545", explorer: "", symbol: "HYPE", test: true };
  }
  const REAL = !!C.grid;
  const SYM = C.chain.symbol;

  const ABI = [
    "function genesis() view returns (uint256)",
    "function REFUND_AFTER() view returns (uint256)",
    "function rounds(uint256) view returns (uint128 total, uint128 paid, uint128 fee, uint128 jackpotPaid, uint8 winner, uint8 top, uint8 state, uint8 paidTiles, uint16 feeBps, uint16 jackpotShareBps, uint32 jackpotOdds, uint16 jackpotMult, uint16 winMult, uint32 players, uint64 winOpen, uint64 winClose)",
    "function tilesOf(uint256) view returns (uint128[25])",
    "function paysOf(uint256) view returns (uint128[25])",
    "function stakesOf(uint256,address) view returns (uint128[25])",
    "function cardFor(uint256) view returns (uint64 fromRound, bytes32[25] coins, uint32[25] handicaps)",
    "function owedEach(address,uint256[]) view returns (uint256[])",
    "function roundCount(address) view returns (uint256)",
    "function roundsOf(address,uint256,uint256) view returns (uint256[])",
    "function jackpot() view returns (uint128)",
    "function feeBps() view returns (uint16)",
    "function jackpotShareBps() view returns (uint16)",
    "function jackpotOdds() view returns (uint32)",
    "function jackpotMult() view returns (uint16)",
    "function winMult() view returns (uint16)",
    "function minStake() view returns (uint128)",
    "function maxPot() view returns (uint128)",
    "function paused() view returns (bool)",
    "function treasury() view returns (address)",
    "function enter(uint256 round, uint8[] tiles, uint128[] amounts) payable",
    "function claim(uint256[] rs)",
    "function voidRound(uint256 r)",
    "error NotOwner()", "error NotKeeper()", "error Paused()", "error BadInput()", "error TooEarly()", "error TooLate()",
    "error NotPending()", "error WrongRound()", "error Closed()", "error PotFull()", "error NothingToClaim()", "error SendFailed()"
  ];
  // The burn fund: the contract the game's fee is paid to. Part of every fee can only buy and burn the token.
  const BURN_ABI = [
    "function burnBps() view returns (uint16)",
    "function burnReserve() view returns (uint256)",
    "function totalSpent() view returns (uint256)",
    "function totalBurned() view returns (uint256)",
    "function token() view returns (address)",
    "function tokenDeadline() view returns (uint64)"
  ];

  const S = {
    genesis: 0,            // seconds. Practice rounds are plain UTC minutes.
    card: null,            // { coins: [25], caps: [25] } caps = usual one minute move as a fraction
    hist: new Map(),       // coin -> Map(minuteStartMs -> [open, close])
    pts: new Map(),        // coin -> [[second, reading]] for the minute being recorded
    prev: null,            // the same for the minute before
    minute: 0,             // start of the minute being recorded, ms
    frozen: null,          // { until, pts, winner } while the finished minute is held on screen
    picks: new Set(),      // squares picked for the open round
    practice: new Map(),   // round -> Set of squares (practice mode)
    tally: { played: 0, hits: 0 },
    log: [],               // recorded minutes, newest first
    chain: { open: null, rec: null, mineOpen: null, mineRec: null, jackpot: null, owed: null, owedRounds: [], stuck: [], waiting: [], burn: null, balance: null },
    refundAfter: 3600,
    terms: { feeBps: C.defaults.feeBps, jackpotShareBps: C.defaults.jackpotShareBps, jackpotOdds: C.defaults.jackpotOdds, jackpotMult: C.defaults.jackpotMult, winMult: C.defaults.winMult, minStake: null, maxPot: null, paused: false, fromChain: false },
    account: null,
    signer: null,
    busy: false,
    ready: false,
    feed: "connecting"
  };

  // The wallet library is only needed when a contract is live, so practice mode never downloads it.
  let provider = null, grid = null, burn = null;
  function loadEthers() {
    if (window.ethers) return Promise.resolve();
    return new Promise((res, rej) => { const s = document.createElement("script"); s.src = ROOT + "vendor/ethers.umd.min.js?v=6"; s.onload = res; s.onerror = rej; document.head.append(s); });
  }
  // The public node allows about 25 calls a second from one address and refuses the rest one by one, inside an
  // answer that otherwise looks fine. So every read goes through one queue: at most RATE calls a second (the visitor's wallet shares the same allowance and needs most of it), and a
  // refused call is asked again after a short wait instead of failing the whole screen.
  function pace(p) {
    const raw = p._send.bind(p);
    const RATE = 5, TRIES = 5;
    let budget = RATE, stamp = Date.now(), line = Promise.resolve();
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const take = (n) => (line = line.then(async () => {
      n = Math.min(n, RATE);
      for (;;) {
        const t = Date.now();
        budget = Math.min(RATE, budget + ((t - stamp) / 1000) * RATE); stamp = t;
        if (budget >= n) { budget -= n; return; }
        await wait(Math.ceil(((n - budget) / RATE) * 1000) + 5);
      }
    }));
    const refused = (x) => !!(x && x.error) && (x.error.code === -32017 || x.error.code === 429 || /rate limit|too many|limit exceeded/i.test(String(x.error.message || "")));
    p._send = async (payload) => {
      const asked = Array.isArray(payload) ? payload : [payload];
      const got = new Map();
      let todo = asked;
      for (let n = 1; todo.length; n++) {
        await take(todo.length);
        let res = null;
        try { res = await raw(todo); } catch (e) { if (n >= TRIES) throw e; }
        const again = [];
        for (const q of todo) {
          const a = res ? res.find((x) => x.id === q.id) : null;
          if ((!a || refused(a)) && n < TRIES) again.push(q); else if (a) got.set(q.id, a);
        }
        todo = again;
        if (todo.length) await wait(300 * 2 ** (n - 1) + Math.floor(Math.random() * 200));
      }
      return asked.map((q) => got.get(q.id)).filter(Boolean);
    };
  }
  async function initChain() {
    await loadEthers();
    E = window.ethers;
    provider = new E.JsonRpcProvider(C.chain.rpc, C.chain.id, { staticNetwork: true, batchMaxCount: 10 });
    pace(provider);
    grid = new E.Contract(C.grid, ABI, provider);
    if (C.burn) burn = new E.Contract(C.burn, BURN_ABI, provider);
  }

  // ---------------------------------------------------------------- events
  const subs = {};
  const on = (name, fn) => { (subs[name] = subs[name] || []).push(fn); };
  const emit = (name, data) => { for (const fn of subs[name] || []) { try { fn(data); } catch (e) { console.error(e); } } };
  const note = (text, bad) => emit("note", { text: text || "", bad: !!bad });

  // ---------------------------------------------------------------- helpers
  // The device clock can be wrong. `skew` is added to it once we have a better time: the server's clock from /api/time.
  // Every device is corrected, however small its error, so two players never see different seconds. After the first
  // reading a change under 150 ms is ignored so the countdown does not twitch.
  let skew = 0, synced = false, chainAdj = 0;
  const now = () => Date.now() + skew + chainAdj;
  // Whole milliseconds only: times built from this clock are sent to Hyperliquid, which refuses a fraction.
  function setSkew(d) { d = Math.round(d); if (synced && Math.abs(d - skew) < 150) return; skew = d; synced = true; S.skew = skew; }
  // Ask the server three times and trust the answer that came back fastest: it carries the least network delay.
  async function syncClock() {
    let best = null;
    for (let i = 0; i < 3; i++) {
      try {
        const t0 = Date.now();
        const r = await fetch("/api/time", { cache: "no-store" });
        const j = await r.json();
        const t1 = Date.now();
        if (j && j.now && (!best || t1 - t0 < best.rtt)) best = { rtt: t1 - t0, d: j.now + (t1 - t0) / 2 - t1 };
      } catch (e) { /* keep what we have */ }
    }
    if (best) setSkew(best.d);
  }
  if (LOCAL && qs.get("skew")) skew = Number(qs.get("skew")) || 0; // local tests only: pretend the clock is this many ms ahead
  // In live mode the contract's clock is the judge of which minute an entry belongs to, so the page follows it.
  // A block's time stamp is in whole seconds: read just after a block is made, our clock should be 0 to 1 second
  // past it. The smallest gap over the last readings of NEW blocks is compared with that, and the page clock is
  // moved when the two disagree by more than a couple of seconds. A chain that makes no blocks changes nothing.
  const leads = []; let lastBlock = 0;
  function followChain(block) {
    if (!block) return;
    const fresh = block.number > lastBlock;
    lastBlock = Math.max(lastBlock, block.number);
    if (!fresh) return;
    noteLead(now() - block.timestamp * 1000);
  }
  // One reading of how far this page's clock is ahead of the chain's. The shared copy of the chain (followShared)
  // feeds the same list.
  function noteLead(lead0) {
    leads.push(lead0);
    if (leads.length > 12) leads.shift();
    if (leads.length < 6) return;
    const lead = Math.min(...leads);
    if (lead > 2000 || lead < -300) { chainAdj = Math.round(chainAdj + 500 - lead); S.chainAdj = chainAdj; leads.length = 0; }
  }
  const nowS = () => now() / 1000;
  const curRound = () => Math.floor((nowS() - S.genesis) / 60);
  const minuteOfRound = (r) => (S.genesis + (r + 1) * 60) * 1000; // the minute that decides round r
  const roundOfRace = (t) => Math.round((t / 1000 - S.genesis) / 60) - 1; // the round decided by minute t
  // S.card is the card of the race taking entries. The race being run, and every finished race, is scored with
  // the card that was in force for its own round: the usual moves change every five races.
  function cardAt(t) {
    if (!REAL || !S.card) return S.card;
    const r = roundOfRace(t);
    return sharedCard(r) || cardCache.get(r) || (t === S.minute && S.cardRun) || S.card;
  }
  const secondsLeft = () => 60 - ((nowS() - S.genesis) % 60);
  const fmt = {
    hhmm: (ms) => (window.TremorTime ? window.TremorTime.hhmm(ms) : new Date(ms).toISOString().slice(11, 16)), // the visitor's local time (shell.js)
    utc: (ms) => new Date(ms).toISOString().slice(11, 16),
    zone: (window.TremorTime && window.TremorTime.zone) || "UTC",
    mmss: (s) => Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0"),
    hype: (wei) => wei === null || wei === undefined ? "-" : Number(E.formatEther(wei)).toFixed(3) + " " + SYM,
    num3: (wei) => Number(E.formatEther(wei)).toFixed(3),
    pct: (f) => (f * 100).toFixed(3) + "%",
    short: (a) => a.slice(0, 6) + "…" + a.slice(-4),
    // A reading with its sign ("+1.23", a true minus sign when negative), and the same followed by a times sign.
    signed: (x, d = 2) => (x < 0 ? "\u2212" : "+") + Math.abs(x).toFixed(d),
    times: (x, d = 2) => (x < 0 ? "\u2212" : "+") + Math.abs(x).toFixed(d) + "\u00d7"
  };

  async function hl(body) {
    const r = await fetch(C.hlApi, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error("hyperliquid " + r.status);
    return r.json();
  }

  // Reading of one market for one minute: signed move divided by its usual move.
  function reading(coin, t) {
    const k = S.hist.get(coin) && S.hist.get(coin).get(t);
    const card = cardAt(t), i = card ? card.coins.indexOf(coin) : -1;
    if (!k || i < 0) return 0;
    return (k[1] - k[0]) / k[0] / card.caps[i];
  }

  // The finished minute, scored the same way the contract scores it.
  function resultOf(t) {
    let best = 0, w = -1, second = 0, sw = -1, seen = 0;
    S.card.coins.forEach((coin, i) => {
      if (S.hist.get(coin) && S.hist.get(coin).get(t)) seen++;
      const s = Math.abs(reading(coin, t));
      if (s > best) { second = best; sw = w; best = s; w = i; } else if (s > second) { second = s; sw = i; }
    });
    if (w < 0 || seen < 20) return null;
    const k = S.hist.get(S.card.coins[w]).get(t);
    const own = cardAt(t), oi = own ? own.coins.indexOf(S.card.coins[w]) : -1;
    return { t, winner: w, coin: S.card.coins[w], move: (k[1] - k[0]) / k[0], usual: oi >= 0 ? own.caps[oi] : S.card.caps[w], reading: best, second: sw >= 0 ? { coin: S.card.coins[sw], reading: second } : null };
  }

  // ---------------------------------------------------------------- the race as a racecard
  /** Every runner's place in a finished minute, best first: [{ index, coin, reading, abs }]. Null if not known. */
  function placings(t) {
    if (!S.card) return null;
    let seen = 0;
    const rows = S.card.coins.map((coin, index) => {
      if (S.hist.get(coin) && S.hist.get(coin).get(t)) seen++;
      const r = reading(coin, t) || 0;
      return { index, coin, reading: r, abs: Math.abs(r) };
    });
    if (seen < 20) return null;
    return rows.sort((a, b) => b.abs - a.abs || a.index - b.index);
  }
  /** Form of every runner over the last n finished minutes, newest first. A place of 1 is the top mover of that
   *  minute, 0 means the minute is not known to this page. */
  function form(n = 10) {
    const out = S.card ? S.card.coins.map(() => ({ places: [], wins: 0, top3: 0 })) : [];
    for (let t = S.minute - 60000, k = 0; k < n; t -= 60000, k++) {
      const p = placings(t);
      for (const f of out) f.places.push(0);
      if (!p) continue;
      p.forEach((row, pos) => { const f = out[row.index]; f.places[k] = pos + 1; if (pos === 0) f.wins++; if (pos < 3) f.top3++; });
    }
    return out;
  }
  /** The first five home in a finished minute and the margin between first and second, in units of usual move. */
  function finish(t) {
    const p = placings(t);
    return p ? { t, order: p.slice(0, 5), margin: p.length > 1 ? p[0].abs - p[1].abs : 0 } : null;
  }
  /** The pool on the race open for entries, runner by runner. Null when there is no pool, as in practice.
   *  The rule: if a runner wins, its backers take from every other runner at most what is staked on theirs, and
   *  the fee comes out of what they take. Whatever a losing runner holds beyond that goes back to its backers.
   *  `pays` is what one HYPE on that runner returns if it wins as the pool stands. `paysWithMine` is the same
   *  after adding a stake of the size typed in the box, so a player sees what their own money does to the price.
   *  `atRisk` is the most a stake on that runner can lose: no more than the largest stake on any other runner. */
  function tote(stakeText) {
    if (!REAL || !S.chain.open || !S.card) return null;
    const tiles = S.chain.open.tiles, total = S.chain.open.total;
    const fee = BigInt(S.terms.feeBps);
    const mine = (E && stakeWei(stakeText)) || 0n;
    const pays = (index, extra) => {
      const ws = tiles[index] + extra;
      if (ws <= 0n) return null;
      let taken = 0n;
      tiles.forEach((v, i) => { if (i !== index) taken += v < ws ? v : ws; });
      return Number((ws + taken * (10000n - fee) / 10000n) * 1000n / ws) / 1000;
    };
    let fav = 0;
    tiles.forEach((v, i) => { if (v > tiles[fav]) fav = i; });
    const rows = tiles.map((stake, index) => ({
      index, coin: S.card.coins[index], stake,
      share: total > 0n ? Number(stake * 10000n / total) / 100 : 0,
      pays: pays(index, 0n),
      paysWithMine: mine > 0n ? pays(index, mine) : null
    }));
    return { total, rows, favourite: total > 0n ? fav : -1, backed: rows.filter((r) => r.stake > 0n).length, cap: S.terms.maxPot };
  }

  /** What a slip returns. For each picked runner: the total this wallet would collect from the race if that
   *  runner won, with every runner on the slip counted. A runner of your own that loses is matched like anyone
   *  else's and the fee is taken on it too, so backing several runners costs something even when one of them wins.
   *  Each row: { index, coin, collect, staked, net } in wei. Null when there is no pool or nothing is picked. */
  function slip(stakeText) {
    if (!REAL || !S.chain.open || !S.card) return null;
    const a = (E && stakeWei(stakeText)) || 0n;
    const mine = picks();
    if (a <= 0n || !mine.length) return null;
    const fee = BigInt(S.terms.feeBps);
    const tiles = S.chain.open.tiles.map((v, i) => v + (mine.includes(i) ? a : 0n)); // the pool with this slip in it
    const staked = a * BigInt(mine.length);
    return mine.map((w) => {
      const ws = tiles[w];
      let taken = 0n, back = 0n;
      tiles.forEach((v, i) => {
        if (i === w) return;
        const lost = v < ws ? v : ws;
        taken += lost;
        if (mine.includes(i) && v > 0n) back += (v - lost) * a / v; // this wallet's part of what that runner gets back
      });
      const collect = (ws + taken * (10000n - fee) / 10000n) * a / ws + back;
      return { index: w, coin: S.card.coins[w], collect, staked, net: collect - staked };
    });
  }

  function setCandle(coin, t, o, c) {
    let m = S.hist.get(coin);
    if (!m) S.hist.set(coin, (m = new Map()));
    m.set(t, [o, c]);
    if (m.size > 40) m.delete(m.keys().next().value);
  }

  // Two samples a second per market, so every trace is an even time series.
  let lastSample = 0;
  function sample() {
    if (!S.ready || S.feed !== "live") return; // no prices, no samples: a gap is honest, a flat line is not
    const nowMs = now();
    if (nowMs - lastSample < 480) return;
    lastSample = nowMs;
    const sec = (nowMs - S.minute) / 1000;
    if (sec < 0 || sec > 60) return;
    const run = cardAt(S.minute) || S.card; // the card of the race being run, not of the one taking entries
    S.card.coins.forEach((coin, i) => {
      const k = S.hist.get(coin) && S.hist.get(coin).get(S.minute);
      const j = run === S.card ? i : run.coins.indexOf(coin);
      let p = S.pts.get(coin);
      if (!p) S.pts.set(coin, (p = []));
      p.push([sec, k && j >= 0 ? (k[1] - k[0]) / k[0] / run.caps[j] : 0]);
    });
  }

  // ---------------------------------------------------------------- the recording survives a change of page
  // Every page starts the engine afresh, so going from Home to the racecard would lose the race so far. The
  // recording of the minute being raced, and of the minute before it, is kept for this tab and handed back when
  // the next page opens. Nothing is filled in: the seconds between two pages stay a gap in the samples, and a
  // page draws a gap as not recorded.
  const KEEP = "tremor.rec";
  let lastKeep = 0;
  const packRec = (m) => { const o = {}; if (m) for (const [coin, p] of m) if (p.length) o[coin] = p.map((q) => [Math.round(q[0] * 10) / 10, Math.round(q[1] * 1000) / 1000]); return o; };
  function keepRec() {
    if (!S.minute || !S.pts.size) return;
    try { sessionStorage.setItem(KEEP, JSON.stringify({ minute: S.minute, pts: packRec(S.pts), prev: packRec(S.prev) })); } catch (e) { /* no storage, no continuity */ }
  }
  function restoreRec() {
    try {
      const j = JSON.parse(sessionStorage.getItem(KEEP) || "null");
      if (!j || !j.pts || !S.card) return;
      const upTo = (now() - S.minute) / 1000 + 0.5;
      const unpack = (o, max) => {
        const m = new Map();
        for (const coin of S.card.coins) {
          const p = Array.isArray(o && o[coin]) ? o[coin].filter((q) => Array.isArray(q) && Number.isFinite(q[0]) && Number.isFinite(q[1]) && q[0] >= 0 && q[0] <= max) : [];
          if (p.length) m.set(coin, p);
        }
        return m;
      };
      if (j.minute === S.minute) {
        const cur = unpack(j.pts, upTo), before = unpack(j.prev, 60);
        if (cur.size) S.pts = cur;
        if (before.size) S.prev = before;
      } else if (j.minute === S.minute - 60000) {
        const before = unpack(j.pts, 60);
        if (before.size) S.prev = before;
      }
    } catch (e) { /* start clean */ }
  }
  /** The second of the minute at which this browser's recording of the minute on screen begins: under 1 when it
   *  was watched from the start, null while nothing is recorded yet. What came before it was not recorded. */
  function joined() {
    const pts = S.frozen && now() < S.frozen.until ? S.frozen.pts : S.pts;
    for (const p of pts.values()) if (p.length) return p[0][0];
    return null;
  }

  // ---------------------------------------------------------------- card
  async function loadCard(round) {
    if (REAL) {
      const r = round === undefined ? curRound() : round;
      const sc = sharedCard(r);
      if (sc) return { coins: sc.coins.slice(), caps: sc.caps.slice() };
      const c = await grid.cardFor(r);
      return { coins: c.coins.map((b) => E.decodeBytes32String(b)), caps: c.handicaps.map((h) => Number(h) / 1e8) };
    }
    for (const url of LOCAL ? [ROOT + "card.json"] : ["/api/card", ROOT + "card.json"]) {
      try {
        const r = await fetch(url, { cache: "no-store" });
        if (!r.ok) continue;
        const j = await r.json();
        if (j && Array.isArray(j.coins) && j.coins.length === 25) return { coins: j.coins, caps: j.handicaps.map((h) => h / 1e8) };
      } catch (e) { /* try the next source */ }
    }
    throw new Error("no card");
  }

  // ---------------------------------------------------------------- Hyperliquid feed
  async function backfill() {
    const end = Math.floor(now()), start = end - 31 * 60000;
    const coins = S.card.coins.slice();
    for (let i = 0; i < coins.length; i += 5) {
      await Promise.all(coins.slice(i, i + 5).map(async (coin) => {
        try {
          const cs = await hl({ type: "candleSnapshot", req: { coin, interval: "1m", startTime: start, endTime: end } });
          let prev = null;
          for (const k of cs) { setCandle(coin, k.t, Number(k.o), Number(k.c)); prev = k; }
          // A minute with no trade has no candle. It is flat at the last close.
          if (prev) for (let t = prev.t + 60000; t <= S.minute; t += 60000) if (!S.hist.get(coin).has(t)) setCandle(coin, t, Number(prev.c), Number(prev.c));
        } catch (e) { /* the live feed will fill it in */ }
      }));
    }
  }

  let ws = null, wsTimer = null, lastMsg = 0;
  const setFeed = (s) => { if (S.feed !== s) { S.feed = s; emit("feed", s); } };
  function connectFeed() {
    try { ws = new WebSocket(C.hlWs); } catch (e) { setFeed("down"); wsTimer = setTimeout(connectFeed, 3000); return; }
    ws.onopen = () => {
      for (const coin of S.card.coins) ws.send(JSON.stringify({ method: "subscribe", subscription: { type: "candle", coin, interval: "1m" } }));
    };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.channel !== "candle" || !m.data) return;
      lastMsg = Date.now();
      setFeed("live");
      setCandle(m.data.s, m.data.t, Number(m.data.o), Number(m.data.c));
    };
    ws.onclose = () => { setFeed("down"); clearTimeout(wsTimer); wsTimer = setTimeout(connectFeed, 2000); };
    ws.onerror = () => { try { ws.close(); } catch (e) { /* closed already */ } };
  }

  // ---------------------------------------------------------------- frame
  function niceScale(m) { for (const s of [1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64]) if (m <= s) return s; return Math.ceil(m / 32) * 32; }

  /** Everything a page needs to draw this instant. Readings are in multiples of each market's usual move. */
  function frame() {
    if (!S.card) return null;
    const frozen = S.frozen && now() < S.frozen.until ? S.frozen : null;
    const pts = frozen ? frozen.pts : S.pts;
    const sec = frozen ? 60 : Math.max(0, Math.min(60, (now() - S.minute) / 1000));
    let max = 0;
    const series = S.card.coins.map((coin, index) => {
      const p = pts.get(coin) || [];
      for (const q of p) if (Math.abs(q[1]) > max) max = Math.abs(q[1]);
      return { coin, index, pts: p, last: p.length ? p[p.length - 1][1] : 0, prev: !frozen && S.prev ? S.prev.get(coin) || null : null };
    });
    const order = series.map((s) => s.index).sort((a, b) => Math.abs(series[b].last) - Math.abs(series[a].last));
    const leadV = order.length ? Math.abs(series[order[0]].last) : 0;
    const lead = leadV > 0 ? order[0] : -1;
    return { sec, frozen: !!frozen, scale: niceScale(max), series, order, lead, leadV, top: frozen ? frozen.winner : lead, minute: frozen ? S.minute - 60000 : S.minute, left: secondsLeft() };
  }

  // ---------------------------------------------------------------- picks
  function togglePick(i) { if (S.picks.has(i)) S.picks.delete(i); else S.picks.add(i); emit("picks", picks()); }
  const picks = () => [...S.picks].sort((a, b) => a - b);
  function clearPicks() { S.picks.clear(); emit("picks", []); }

  function myRecording() {
    if (REAL) return S.chain.mineRec ? S.chain.mineRec.map((v, i) => (v > 0n ? i : -1)).filter((i) => i >= 0) : [];
    return [...(S.practice.get(curRound() - 1) || [])];
  }
  const lockedNext = () => [...(S.practice.get(curRound()) || [])];

  function stakeWei(text) {
    try { const v = E.parseEther(String(text || "0").trim()); return v > 0n ? v : null; } catch (e) { return null; }
  }

  /** What the one button should say for this stake text. */
  let cardPending = false; // true from a minute change until that minute's runner list has been read
  function action(stakeText) {
    const n = S.picks.size;
    if (S.busy) return { label: "Waiting for the block", disabled: true, state: "pending" };
    if (cardPending && REAL) return { label: "Reading the runner list", disabled: true, state: "pending" };
    if (!n) return { label: "Pick a runner first", disabled: true, state: "empty" };
    if (!REAL) return { label: "Lock " + n + " practice pick" + (n > 1 ? "s" : ""), disabled: false, state: "ready", total: null };
    if (!S.account) return { label: "Connect wallet to enter", disabled: false, state: "connect" };
    const w = stakeWei(stakeText);
    if (!w) return { label: "Enter an amount", disabled: true, state: "invalid" };
    if (S.terms.minStake && w < S.terms.minStake) return { label: "Minimum " + fmt.hype(S.terms.minStake) + " a runner", disabled: true, state: "invalid" };
    if (S.terms.paused) return { label: "Entries are paused", disabled: true, state: "invalid" };
    // While the game is new each minute's pot is capped. The contract refuses anything over it.
    const room = S.terms.maxPot && S.chain.open ? S.terms.maxPot - S.chain.open.total : null;
    if (room !== null && w * BigInt(n) > room) return { label: room >= w ? "Only " + fmt.hype(room) + " left in this minute's pot" : "This minute's pot is full", disabled: true, state: "invalid" };
    // A stake the wallet cannot cover is refused by the wallet with an unhelpful message, so say it here. Only when
    // the balance is known: an unknown balance never blocks a stake. Gas is allowed for at the entry's own gas
    // limit and one gwei, about what a wallet asks for on this chain.
    const bal = S.chain.balance;
    if (bal !== null && bal !== undefined && w * BigInt(n) + (250000n + 60000n * BigInt(n)) * 1000000000n > bal) return { label: "Not enough HYPE in this wallet", disabled: true, state: "invalid" };
    return { label: "Back " + n + " runner" + (n > 1 ? "s" : "") + " for " + fmt.hype(w * BigInt(n)), disabled: false, state: "ready", total: w * BigInt(n) };
  }

  // ---------------------------------------------------------------- practice
  function loadTally() { try { const j = JSON.parse(localStorage.getItem("tremor.tally") || "null"); if (j && j.played >= 0) S.tally = j; } catch (e) { /* no storage */ } }
  function saveTally() { try { localStorage.setItem("tremor.tally", JSON.stringify(S.tally)); } catch (e) { /* no storage */ } }

  function practiceLog() {
    const rows = [];
    for (let t = S.minute - 60000; t >= S.minute - 14 * 60000; t -= 60000) {
      const res = resultOf(t);
      if (!res) continue;
      const p = S.practice.get(Math.round(t / 60000) - 1);
      res.you = p ? (p.has(res.winner) ? "hit" : "miss") : "";
      rows.push(res);
    }
    S.log = rows;
    emit("log", rows);
  }

  function lockPractice() {
    const r = curRound();
    const set = S.practice.get(r) || new Set();
    for (const i of S.picks) set.add(i);
    S.practice.set(r, set);
    clearPicks();
    note("Locked in for the " + fmt.hhmm(minuteOfRound(r)) + " race. Practice only, no money moves");
  }

  // ---------------------------------------------------------------- chain
  // Everything here reads contract views. Nothing depends on scanning event logs, so it keeps working on a
  // chain with 100 ms blocks and an RPC that limits log ranges.
  const roundCache = new Map(); // round -> finished round (settled or void never changes)
  const cardCache = new Map();  // round -> { coins, caps } (a round's card is fixed once the round has opened)
  const stakeCache = new Map(); // round -> my squares in it, once the round has closed

  // Many reads in one request. The node counts every read against the visitor's allowance, and the wallet needs
  // that allowance to send a stake, so the page asks for a whole screen of facts as a single call to Multicall3
  // (deployed on Elysium at its usual address). The local test chain has no Multicall3 and is read one by one.
  const LOOKBACK = 240; // minutes of finished races the results table looks back over (matches api/state.js)
  const MULTI = "0xcA11bde05977b3631167028862bE2a173976CA11";
  let multi = null;
  let balI = null;
  const balIface = () => balI || (balI = new E.Interface(["function getEthBalance(address) view returns (uint256)"]));
  async function many(calls) {
    if (!calls.length) return [];
    if (C.chain.id === 31337) return Promise.all(calls.map(([k, fn, args]) => k[fn](...(args || []))));
    if (!multi) multi = new E.Contract(MULTI, ["function aggregate3((address target, bool allowFailure, bytes callData)[] calls) view returns ((bool success, bytes returnData)[])"], provider);
    const out = await multi.aggregate3(calls.map(([k, fn, args]) => ({ target: k.target, allowFailure: false, callData: k.interface.encodeFunctionData(fn, args || []) })));
    return out.map((x, i) => { const [k, fn] = calls[i]; const d = k.interface.decodeFunctionResult(fn, x.returnData); return d.length === 1 ? d[0] : d; });
  }

  const roundShape = (r, R) => ({ round: r, total: R.total, paid: R.paid, fee: R.fee, jackpotPaid: R.jackpotPaid, winner: Number(R.winner), top: Number(R.top), state: Number(R.state), paidTiles: Number(R.paidTiles), players: Number(R.players), winOpen: R.winOpen, winClose: R.winClose });
  // A finished round never changes, and neither does a past round nobody entered (entries for it are closed).
  const keepRound = (o) => { if (o.state !== 0 || (o.total === 0n && o.round < curRound() - 1)) roundCache.set(o.round, o); return o; };
  async function roundInfo(r) {
    if (roundCache.has(r)) return roundCache.get(r);
    return keepRound(roundShape(r, await grid.rounds(r)));
  }
  async function roundInfos(list) {
    const need = list.filter((r) => !roundCache.has(r));
    const got = await many(need.map((r) => [grid, "rounds", [r]]));
    need.forEach((r, i) => keepRound(roundShape(r, got[i])));
  }
  // A finished race older than the candles this page holds: every runner's reading comes from /api/race, which
  // reads the prices the keeper posted with the result. Asked once per race; "field" says when one has arrived.
  const fieldCache = new Map(); // round -> [{ index, coin, reading, abs }] best first, or "asked"
  function fieldOfRound(r) {
    const got = fieldCache.get(r);
    if (Array.isArray(got)) return got;
    if (got || !SHARED) return null;
    fieldCache.set(r, "asked");
    getJson("/api/race?r=" + r, 8000).then((j) => {
      const ok = j && j.status === "settled" && Array.isArray(j.runners) && j.runners.length && j.runners.every((x) => x.reading !== null && x.move !== null);
      if (!ok) { setTimeout(() => fieldCache.delete(r), 90000); return; } // asked again later, not at once
      fieldCache.set(r, j.runners.map((x) => ({ index: x.i, coin: x.coin, reading: (x.move >= 0 ? 1 : -1) * x.reading, abs: x.reading })).sort((a, b) => b.abs - a.abs || a.index - b.index));
      emit("field", r);
    }).catch(() => { setTimeout(() => fieldCache.delete(r), 90000); });
    return null;
  }
  async function cardOf(r) {
    if (cardCache.has(r)) return cardCache.get(r);
    const c = await grid.cardFor(r);
    const card = { coins: c.coins.map((b) => E.decodeBytes32String(b)), caps: c.handicaps.map((h) => Number(h) / 1e8), raw: c.handicaps.map((h) => BigInt(h)) };
    if (r <= curRound()) cardCache.set(r, card);
    return card;
  }
  const owedBy = new Map();     // round -> what this wallet can still collect from it
  const payCache = new Map();   // round -> what each square's backers share, once settled
  async function paysOf(r) {
    if (payCache.has(r)) return payCache.get(r);
    const p = [...(await grid.paysOf(r))];
    payCache.set(r, p);
    return p;
  }
  // Every browser works the result out again from Hyperliquid's own candles. The contract supplies only the
  // usual moves and which squares had a stake; the prices come from Hyperliquid, not from the keeper. The same
  // whole number arithmetic as the contract, so a close call cannot differ by rounding.
  const checkCache = new Map(); // round -> "ok" | "differs"
  const tileCache = new Map();  // round -> stake on each square, once the round is finished
  const e8 = (x) => BigInt(Math.round(x * 1e8));
  function scoreOf(k, cap) {
    if (!k) return 0n;
    const o = e8(k[0]), c = e8(k[1]);
    return o === 0n ? 0n : ((c > o ? c - o : o - c) * 10n ** 26n) / o / cap;
  }
  async function checkRound(r, info, card) {
    if (checkCache.has(r)) return checkCache.get(r);
    const t = minuteOfRound(r);
    if (t < S.minute - 14 * 60000) return ""; // older than the candles this page holds
    let tiles = tileCache.get(r);
    if (!tiles) { tiles = [...(await grid.tilesOf(r))]; tileCache.set(r, tiles); }
    const candle = (coin) => (S.hist.get(coin) ? S.hist.get(coin).get(t) : null);
    const judge = () => {
      let best = -1n, w = -1, missing = false;
      card.coins.forEach((coin, i) => {
        if (tiles[i] === 0n) return;
        const k = candle(coin);
        if (!k) missing = true;
        const sc = scoreOf(k, card.raw[i]);
        if (sc > best) { best = sc; w = i; }
      });
      const k = candle(card.coins[info.winner]);
      const prices = !!k && e8(k[0]) === info.winOpen && e8(k[1]) === info.winClose;
      return { ok: w === info.winner && best > 0n && prices, missing };
    };
    let v = judge();
    if (!v.ok) {
      // Before saying a result does not match, read the finished candles again straight from Hyperliquid.
      await Promise.all(card.coins.map(async (coin, i) => {
        if (tiles[i] === 0n) return;
        try {
          const cs = await hl({ type: "candleSnapshot", req: { coin, interval: "1m", startTime: t, endTime: t + 59999 } });
          for (const k of cs) if (k.t === t) setCandle(coin, k.t, Number(k.o), Number(k.c));
        } catch (e) { /* stays as it was */ }
      }));
      v = judge();
      if (!v.ok && v.missing) return ""; // a candle could not be read: say nothing rather than guess
    }
    const out = v.ok ? "ok" : "differs";
    checkCache.set(r, out);
    return out;
  }
  // ---------------------------------------------------------------- shared figures
  // What is the same for every visitor (the clock, the pools, the terms, the burn fund, the finished rounds and the
  // cards) comes from /api/state: our own server reads the chain and the CDN hands out one copy, so a page load
  // barely touches the public node. If that endpoint fails, or its copy is older than STALE_MS, this page reads the
  // node itself exactly as it always did. The local test chain (id 31337) is never read through the endpoint.
  // Only what belongs to the connected wallet is always read from the node, see acct() below.
  const SHARED = REAL && C.chain.id !== 31337;
  const STALE_MS = 12000;
  const shared = { st: null, on: false, okAt: 0, cards: [], key: "", pending: null };
  const sharedInfo = new Map(); // round -> a round still waiting for its result, from the last shared read
  const big = (s) => BigInt(s);
  const sharedOn = () => SHARED && shared.on && Date.now() - shared.okAt < 20000;
  function getJson(url, ms) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
    return fetch(url, { cache: "no-store", signal: ctl.signal }).then((r) => { if (!r.ok) throw new Error(url + " " + r.status); return r.json(); }).finally(() => clearTimeout(t));
  }
  function fetchState() {
    if (!shared.pending) {
      shared.pending = getJson("/api/state", 3000).then((j) => {
        if (!j || j.v !== 1 || !j.open || !j.terms || !j.block || !Array.isArray(j.rounds) || !Array.isArray(j.cards) || !Array.isArray(j.open.tiles)) throw new Error("state has the wrong shape");
        return j;
      }).finally(() => { shared.pending = null; });
    }
    return shared.pending;
  }
  const roundFromJson = (j) => ({ round: j.round, total: big(j.total), paid: big(j.paid), fee: big(j.fee), jackpotPaid: big(j.jackpotPaid), winner: j.winner, top: j.top, state: j.state, paidTiles: j.paidTiles, players: j.players, winOpen: big(j.winOpen), winClose: big(j.winClose) });
  /** The card in force for round r, from the cards the shared read carried. Null when it cannot say. */
  function sharedCard(r) {
    const st = shared.st;
    if (!st || r > st.cur + 1) return null;
    let best = null;
    for (const c of shared.cards) if (c.fromRound <= r && (!best || c.fromRound > best.fromRound)) best = c;
    return best;
  }
  function applyShared(st) {
    S.refundAfter = st.refundAfter;
    const t = st.terms, mp = big(t.maxPot);
    Object.assign(S.terms, { feeBps: t.feeBps, jackpotShareBps: t.jackpotShareBps, jackpotOdds: t.jackpotOdds, jackpotMult: t.jackpotMult, winMult: t.winMult, minStake: big(t.minStake), maxPot: mp > 0n ? mp : null, paused: !!t.paused, fromChain: true });
    if (burn && st.burn) S.chain.burn = { bps: st.burn.bps, reserve: big(st.burn.reserve), spent: big(st.burn.spent), burned: big(st.burn.burned), hasToken: !/^0x0+$/.test(st.burn.token) };
    shared.cards = st.cards.map((c) => ({ fromRound: c.fromRound, coins: c.coins, caps: c.handicaps.map((h) => Number(h) / 1e8), raw: c.handicaps.map(big) }));
    sharedInfo.clear();
    for (const row of st.rounds) {
      const o = roundFromJson(row);
      if (o.state !== 0) roundCache.set(o.round, o); else sharedInfo.set(o.round, o);
      if (row.tiles) tileCache.set(o.round, row.tiles.map(big));
      if (row.pays) payCache.set(o.round, row.pays.map(big));
      const c = sharedCard(o.round);
      if (c && o.round <= st.cur) cardCache.set(o.round, c);
    }
  }
  // The page clock follows the chain's clock (see followChain). The copy was read at st.at on the server's clock, so
  // the lead is worked out at that moment, not when this page received the copy.
  let lastSharedAt = 0;
  function followShared(st) {
    if (st.at <= lastSharedAt) return;
    lastSharedAt = st.at;
    noteLead(st.at + chainAdj - st.block.time * 1000);
  }
  /** Take the shared read. True when the page now holds fresh shared figures, false when the caller must read the node. */
  async function pollShared() {
    let st;
    try { st = await fetchState(); } catch (e) { shared.on = false; return false; }
    if (Date.now() + skew - st.at > STALE_MS) { shared.on = false; return false; }
    shared.st = st; shared.on = true; shared.okAt = Date.now();
    applyShared(st); followShared(st);
    if (st.cur === curRound()) {
      S.chain.open = { total: big(st.open.total), tiles: st.open.tiles.map(big), players: st.open.players };
      S.chain.rec = st.rec ? { total: big(st.rec.total), tiles: st.rec.tiles.map(big), players: st.rec.players } : null;
      // Which runner the house wallet has backed in those two races, when the endpoint says (null when unknown).
      S.chain.house = st.house && Array.isArray(st.house.open) ? { open: st.house.open.map(big), rec: Array.isArray(st.house.rec) ? st.house.rec.map(big) : null } : null;
      S.chain.jackpot = big(st.jackpot);
      pollMisses = 0;
      emit("chain", S.chain);
    } else {
      // The copy was made just either side of a minute change: ask the node for the two rounds that moved.
      await pollDirect();
    }
    const key = st.rounds.map((r) => r.round + ":" + r.state).join() + "@" + curRound();
    if (key !== shared.key) { shared.key = key; await buildLog(); }
    return true;
  }

  // ---------------------------------------------------------------- the wallet's own figures
  // Everything that depends on the connected wallet is read from the node, but as one multicall at most every six
  // seconds (and straight away after the wallet's own transaction), never one call per round.
  const mine = new Set();      // rounds this wallet entered (the last 200)
  let mineN = 0;               // how many rounds the contract says it has entered, as last read
  const stakeSum = new Map();  // round -> this wallet's total stake in it, once the round has closed
  let acctAt = 0, acctBusy = null, acctAgain = false;
  function resetMine() { stakeCache.clear(); stakeSum.clear(); mine.clear(); mineN = 0; owedBy.clear(); olderPay.clear(); S.chain.balance = null; }
  // The regular read looks at a wallet's last 200 races. A win left uncollected before that would never show, so
  // once per connect, and again after each collect, the whole list is walked in pages and every older race that
  // still pays is kept. Five pages in a row with nothing owed end the walk.
  const olderPay = new Map();   // round -> what it still owes, for races before the last 200
  let olderBusy = false;
  async function olderOwed(me) {
    if (!REAL || !me || olderBusy) return;
    olderBusy = true;
    try {
      const n = Number(await grid.roundCount(me));
      const found = new Map();
      let quiet = 0;
      for (let end = n - 200, pages = 0; end > 0 && quiet < 5 && pages < 60; end -= 200, pages++) {
        const start = Math.max(0, end - 200);
        const page = [...(await grid.roundsOf(me, start, end - start))].map(Number);
        const owed = page.length ? [...(await grid.owedEach(me, page))] : [];
        let any = false;
        page.forEach((r, i) => { if (owed[i] > 0n) { found.set(r, owed[i]); any = true; } });
        quiet = any ? 0 : quiet + 1;
      }
      if (S.account === me) { olderPay.clear(); for (const [r, v] of found) olderPay.set(r, v); }
    } catch (e) { /* asked again at the next connect or collect */ }
    olderBusy = false;
  }
  async function acct(force) {
    if (!REAL || !S.account) return;
    if (acctBusy) { if (force) acctAgain = true; return acctBusy; }
    if (!force && Date.now() - acctAt < 5500) return;
    acctBusy = (async () => {
      try { await acctRead(); } catch (e) { /* the next cycle asks again */ }
      acctAt = Date.now(); acctBusy = null;
      if (acctAgain) { acctAgain = false; acct(true); }
    })();
    return acctBusy;
  }
  async function acctRead() {
    const me = S.account, fresh = new Map(); // fresh: rounds read in this call that are still waiting
    let needList = true, first = true, again = true, last = null, so = null, sr = null;
    for (let pass = 0; again && pass < 4; pass++) {
      again = false;
      const cur = curRound();
      const past = [...mine].filter((r) => r < cur - 1).sort((a, b) => a - b).slice(-200);
      const infoOf = (r) => roundCache.get(r) || sharedInfo.get(r) || fresh.get(r) || null;
      const unknown = past.filter((r) => !roundCache.has(r) && !sharedInfo.has(r) && !fresh.has(r));
      const wantStake = [...mine].filter((r) => r < cur - 1 && !stakeSum.has(r) && (r >= cur - LOOKBACK || (infoOf(r) && infoOf(r).state === 0)));
      const ask = [], tag = [];
      const add = (t, c) => { tag.push(t); ask.push(c); };
      if (needList) { add("count", [grid, "roundCount", [me]]); add("list", [grid, "roundsOf", [me, mineN, 200]]); }
      if (first) { add("so", [grid, "stakesOf", [cur, me]]); if (cur > 0) add("sr", [grid, "stakesOf", [cur - 1, me]]); }
      if (first && C.chain.id !== 31337) add("bal", [{ target: MULTI, interface: balIface() }, "getEthBalance", [me]]);
      if (past.length) add("owed", [grid, "owedEach", [me, past]]);
      unknown.forEach((r) => add("i" + r, [grid, "rounds", [r]]));
      wantStake.forEach((r) => add("s" + r, [grid, "stakesOf", [r, me]]));
      const got = await many(ask);
      if (S.account !== me) return;
      const at = {}; tag.forEach((t, i) => { at[t] = got[i]; });
      if (needList) {
        const n = Number(at.count), items = [...at.list].map(Number);
        if (n - mineN > 200) { mineN = n - 200; mine.clear(); again = true; }       // a long history: list its last 200
        else { items.forEach((r) => mine.add(r)); mineN = n; needList = false; if (items.some((r) => r < cur - 1)) again = true; }
      }
      if (first) {
        if (at.bal !== undefined) S.chain.balance = at.bal;
        else if (C.chain.id === 31337) provider.getBalance(me).then((b) => { if (S.account === me) S.chain.balance = b; }).catch(() => {}); // local test chain: not waited for
        so = [...at.so]; sr = at.sr ? [...at.sr] : null;
        if (sr) { stakeCache.set(cur - 1, new Set(sr.flatMap((v, i) => (v > 0n ? [i] : [])))); stakeSum.set(cur - 1, sr.reduce((a, v) => a + v, 0n)); }
        first = false;
      }
      if (at.owed) last = { past, vals: [...at.owed] };
      for (const r of unknown) { const o = keepRound(roundShape(r, at["i" + r])); if (o.state === 0) fresh.set(r, o); }
      for (const r of wantStake) {
        const st = [...at["s" + r]];
        stakeCache.set(r, new Set(st.flatMap((v, i) => (v > 0n ? [i] : []))));
        stakeSum.set(r, st.reduce((a, v) => a + v, 0n));
      }
      // A round that is still waiting needs this wallet's stake in it, to say what is owed when it is settled.
      if ([...mine].some((r) => r < cur - 1 && !stakeSum.has(r) && infoOf(r) && infoOf(r).state === 0)) again = true;
    }
    if (S.account !== me) return;
    const cur = curRound();
    const infoOf = (r) => roundCache.get(r) || sharedInfo.get(r) || fresh.get(r) || null;
    let owed = 0n; const pay = []; owedBy.clear();
    if (last) last.past.forEach((r, i) => { if (last.vals[i] > 0n) { pay.push(r); owed += last.vals[i]; owedBy.set(r, last.vals[i]); } });
    // Older races that still pay (see olderOwed), oldest first, ahead of the recent ones.
    const older = [...olderPay].filter(([r]) => !owedBy.has(r)).sort((a, b) => a[0] - b[0]);
    for (const [r, v] of older) { owed += v; owedBy.set(r, v); }
    pay.unshift(...older.map(([r]) => r));
    // A round nobody settled for an hour can be cancelled by anyone, which makes the stake collectable again.
    const stuck = last ? last.past.filter((r) => !pay.includes(r) && nowS() > S.genesis + (r + 2) * 60 + S.refundAfter && infoOf(r) && infoOf(r).state === 0 && infoOf(r).total > 0n).slice(-20) : [];
    // Rounds that have finished racing, or are racing now, with no result yet, and what this wallet has in each.
    const waiting = [];
    for (const r of [...mine].sort((a, b) => a - b)) {
      if (r > cur - 1) continue;
      const stake = stakeSum.get(r);
      if (!stake || stake <= 0n) continue;
      if (r < cur - 1) { const o = infoOf(r); if (!(o && o.state === 0 && o.total > 0n)) continue; }
      waiting.push({ round: r, stake, dueAt: S.genesis + (r + 2) * 60 + 45 });
    }
    S.chain.mineOpen = so; S.chain.mineRec = sr;
    S.chain.owed = owed; S.chain.owedRounds = pay; S.chain.stuck = stuck; S.chain.waiting = waiting;
    emit("chain", S.chain);
    // With the shared copy up the table can be redrawn now. Without it chainLog draws it after reading the node.
    if (sharedOn()) await buildLog();
  }

  // ---------------------------------------------------------------- reading the node directly
  // The two rounds in play, read from the node. Used while the shared copy is unavailable and at a minute change.
  async function pollDirect() {
    try {
      const cur = curRound();
      const ask = [[grid, "rounds", [cur]], [grid, "tilesOf", [cur]], [grid, "jackpot", []]];
      if (cur > 0) ask.push([grid, "rounds", [cur - 1]], [grid, "tilesOf", [cur - 1]]);
      const [got, blk] = await Promise.all([many(ask), provider.getBlock("latest")]);
      let k = 0;
      const o = got[k++], ot = got[k++], jp = got[k++];
      const r = cur > 0 ? got[k++] : null, rt = cur > 0 ? got[k++] : null;
      followChain(blk);
      pollMisses = 0;
      S.chain.open = { total: o.total, tiles: [...ot], players: Number(o.players) };
      S.chain.rec = r ? { total: r.total, tiles: [...rt], players: Number(r.players) } : null;
      S.chain.house = null; // read straight from the node: the house wallet's runner is not asked for here
      S.chain.jackpot = jp;
      emit("chain", S.chain);
    } catch (e) { if (++pollMisses >= 3) emit("fail", "chain"); }
  }
  async function pollChain() {
    if (!REAL) return;
    if (SHARED && (await pollShared())) return;
    await pollDirect();
  }
  let pollMisses = 0;

  // Settings the owner can change, the burn fund and the finished rounds, read from the node (the slow cycle). Only
  // used while the shared copy is unavailable.
  async function chainFacts() {
    const cur = curRound();
    const facts = [[grid, "maxPot", []], [grid, "paused", []], [grid, "minStake", []]];
    if (burn) facts.push([burn, "burnBps", []], [burn, "burnReserve", []], [burn, "totalSpent", []], [burn, "totalBurned", []], [burn, "token", []]);
    const [mp, ps, ms, bps, reserve, spent, burned, token] = await many(facts);
    S.terms.maxPot = mp > 0n ? mp : null; S.terms.paused = ps; S.terms.minStake = ms;
    if (burn) {
      S.chain.burn = { bps: Number(bps), reserve, spent, burned, hasToken: !/^0x0+$/.test(token) };
      emit("chain", S.chain);
    }
    // Ask for the whole window in one request, so the table does not wait on forty calls in a row.
    const span = []; for (let r = cur - 2; r >= Math.max(0, cur - LOOKBACK); r--) span.push(r);
    await roundInfos(span).catch(() => null);
  }

  // The results table. It reads only what is already held (the shared copy, or what chainFacts fetched, and what
  // acct() learned about the wallet), so it can be built at any time.
  let logBusy = false, logAgain = false;
  async function buildLog() {
    if (logBusy) { logAgain = true; return; }
    logBusy = true;
    try { do { logAgain = false; await buildLogOnce(); } while (logAgain); } finally { logBusy = false; }
  }
  async function buildLogOnce() {
    if (!REAL) return;
    try {
      const cur = curRound();
      const viaShared = sharedOn();
      const rows = [];
      for (let r = cur - 2; r >= Math.max(0, cur - LOOKBACK) && rows.length < 15; r--) {
        // In shared mode a round that is not in the copy had no stake.
        const info = roundCache.get(r) || (viaShared ? sharedInfo.get(r) : await roundInfo(r));
        if (!info || info.state === 0 || info.total === 0n) continue;
        const you = stakeCache.get(r) || null;
        if (info.state === 2) { rows.push({ t: minuteOfRound(r), round: r, void: true, alone: info.players === 1, coin: "Cancelled", move: 0, usual: 0, reading: 0, pot: info.total, you: you && you.size ? "refund" : "" }); continue; }
        const card = await cardOf(r);
        const o = Number(info.winOpen), c = Number(info.winClose);
        const move = o ? (c - o) / o : 0;
        // The winner is the best scoring runner that somebody backed. A losing runner gets back whatever part
        // of its stake the winners could not match.
        let mineIs = "";
        if (you && you.size) {
          if (you.has(info.winner)) mineIs = "won";
          else if (info.paidTiles > 1) { const pays = await paysOf(r); mineIs = [...you].some((i) => pays[i] > 0n) ? "back" : "lost"; }
          else mineIs = "lost";
        }
        rows.push({ t: minuteOfRound(r), round: r, coin: card.coins[info.winner], winner: info.winner, topCoin: info.top !== info.winner ? card.coins[info.top] : "", move, usual: card.caps[info.winner], reading: Math.abs(move) / card.caps[info.winner], pot: info.total, paid: info.paid, jackpotPaid: info.jackpotPaid, winOpen: info.winOpen, winClose: info.winClose, you: mineIs, amount: owedBy.get(r) || null, check: await checkRound(r, info, card).catch(() => "") });
      }
      S.log = rows;
      emit("log", rows);
    } catch (e) { emit("fail", "log"); }
  }

  /** The slow cycle: the wallet's figures, the node's terms when the shared copy is down, and the results table.
   *  `forceAcct` is true after anything the wallet did, false from a timer (which respects the six second rule). */
  async function chainLog(forceAcct = true) {
    if (!REAL) return;
    try {
      await acct(forceAcct);
      if (!sharedOn()) await chainFacts();
    } catch (e) { emit("fail", "log"); return; }
    await buildLog();
  }

  // ---------------------------------------------------------------- live numbers
  S.stats = null;
  const count = (v) => (Number.isFinite(v) ? v : null);
  const wei = (v) => { try { return v === null || v === undefined ? null : BigInt(v); } catch (e) { return null; } };
  async function loadStats() {
    if (!SHARED || document.hidden) return;
    try {
      const j = await getJson("/api/stats", 8000);
      if (!j || j.v !== 1 || !j.day || !j.all || !j.burn || !j.keeper) return;
      const part = (x) => ({ races: count(x.races), settled: count(x.settled), cancelled: count(x.cancelled), staked: wei(x.staked), paid: wei(x.paid), fees: wei(x.fees) });
      S.stats = {
        day: part(j.day), all: { ...part(j.all), partial: j.all.partial !== false },
        burn: { reserve: wei(j.burn.reserve), burned: wei(j.burn.burned), spent: wei(j.burn.spent), hasToken: !!j.burn.hasToken },
        keeper: { lastRound: count(j.keeper.lastRound), lagSeconds: count(j.keeper.lagSeconds), waiting: count(j.keeper.waiting), oldestWaiting: count(j.keeper.oldestWaiting) },
        at: j.at
      };
      emit("stats", S.stats);
    } catch (e) { /* the numbers stay as they were, or absent */ }
  }

  async function connect(opts) {
    if (!REAL) return;
    const direct = !!(opts && opts.direct);
    try {
      if (LOCAL && qs.get("devkey")) {
        S.signer = new E.Wallet(qs.get("devkey"), provider);
      } else {
        // With a Privy app set, Connect opens its sign in window (browser wallet or phone wallet) and the wallet it returns is used from then on. Without one, the browser's own wallet is used.
        if (C.privyAppId && !direct) {
          note("Opening sign in");
          try {
            await loadWallet();
            walletEth = (await window.TremorWallet.connect({ appId: C.privyAppId, chain: { id: C.chain.id, name: C.chain.name, rpc: C.chain.rpc, explorer: C.chain.explorer, symbol: SYM } })).provider;
          } catch (e) {
            // The sign in service can fail or be full. A browser that has its own wallet can still connect with it.
            if (window.ethereum) emit("walletHelp", true);
            if (e && e.code === "closed") note(""); else note("Sign in did not finish. Try again", true);
            return;
          }
          note("");
        }
        const eth = walletEth || window.ethereum, hex = "0x" + C.chain.id.toString(16);
        if (!eth) { note("No wallet found in this browser. Install one, or open this page inside your wallet app", true); return; }
        await eth.request({ method: "eth_requestAccounts" });
        viaWallet = true;
        watchWallet();
        if (Number(await eth.request({ method: "eth_chainId" })) !== C.chain.id) {
          try { await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] }); }
          catch (e) {
            // The wallet does not know the chain yet (or the switch was refused): offer to add it.
            try { await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: hex, chainName: C.chain.name, rpcUrls: [C.chain.rpc], nativeCurrency: { name: SYM, symbol: SYM, decimals: 18 }, blockExplorerUrls: C.chain.explorer ? [C.chain.explorer] : [] }] }); } catch (e2) { /* checked below */ }
          }
        }
        if (!(await onRightChain(false))) return; // already asked above
      }
      S.account = await S.signer.getAddress();
      resetMine();
      emit("account", S.account);
      note("");
      await pollChain(); await chainLog();
      olderOwed(S.account).then(() => acct(true)).catch(() => {});
    } catch (e) { note("Wallet did not connect", true); }
  }

  // A browser wallet can change network or account at any moment, and other chains use HYPE too: a stake sent on
  // one of them would go to an address with no game behind it. So the network is read again before every
  // transaction, the transaction names the chain so the wallet refuses a mismatch, and changes are listened for.
  let viaWallet = false, watching = false, walletEth = null;
  function loadWallet() {
    if (window.TremorWallet) return Promise.resolve();
    return new Promise((res, rej) => { const s = document.createElement("script"); s.src = ROOT + "vendor/tremor-wallet.js?v=3"; s.onload = res; s.onerror = rej; document.head.append(s); });
  }
  const wrongNet = () => "Your wallet is on another network. Switch it to " + C.chain.name + ". Nothing was sent";
  async function onRightChain(ask = true) {
    if (!viaWallet) return true;
    try {
      const eth = walletEth || window.ethereum, hex = "0x" + C.chain.id.toString(16);
      let id = await eth.request({ method: "eth_chainId" });
      if (Number(id) !== C.chain.id && ask) {
        try { await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] }); } catch (e) { /* read again below */ }
        id = await eth.request({ method: "eth_chainId" });
      }
      if (Number(id) === C.chain.id) { S.signer = await new E.BrowserProvider(eth).getSigner(); return true; }
    } catch (e) { /* treated as the wrong network */ }
    note(wrongNet(), true);
    return false;
  }
  // Forget the wallet on this page (and sign out of the sign in window). Stakes already in a race stay in it,
  // and anything to collect is still there when the same wallet connects again.
  async function disconnect() {
    try { if (window.TremorWallet) await window.TremorWallet.logout(); } catch (e) { /* the page forgets it either way */ }
    S.signer = null; S.account = null; walletEth = null; viaWallet = false;
    resetMine();
    S.chain.mineOpen = null; S.chain.mineRec = null; S.chain.owed = 0n; S.chain.owedRounds = []; S.chain.stuck = []; S.chain.waiting = [];
    emit("account", null); emit("chain", S.chain); note("");
  }
  const withChain = (o) => (viaWallet ? { ...o, chainId: C.chain.id } : o);
  function watchWallet() {
    const eth = walletEth || window.ethereum;
    if (watching || !eth || !eth.on) return;
    watching = true;
    eth.on("chainChanged", (id) => { if (Number(id) !== C.chain.id) note(wrongNet().replace(". Nothing was sent", " before you enter"), true); else note(""); });
    eth.on("accountsChanged", async (list) => {
      if (!viaWallet) return; // disconnected on the page: ignore the wallet until Connect is pressed again
      resetMine();
      if (!list || !list.length) { S.signer = null; S.account = null; S.chain.waiting = []; emit("account", null); return; }
      try {
        S.signer = await new E.BrowserProvider(eth).getSigner();
        S.account = await S.signer.getAddress();
        resetMine();
        emit("account", S.account);
        await pollChain(); await chainLog();
        olderOwed(S.account).then(() => acct(true)).catch(() => {});
      } catch (e) { S.signer = null; S.account = null; emit("account", null); }
    });
  }

  const revertName = (e) => { try { const d = e && (e.data || (e.info && e.info.error && e.info.error.data)); const p = d && grid.interface.parseError(d); return p ? p.name : ""; } catch (x) { return ""; } };

  async function enter(stakeText) {
    if (!REAL) return lockPractice();
    if (!S.account) return connect();
    const w = stakeWei(stakeText);
    const tiles = picks();
    if (!w || !tiles.length) return;
    if (!(await onRightChain())) return;
    // The contract refuses entries in the last 5 seconds of a minute and entries that name the wrong minute.
    if (secondsLeft() < 8) { note("This race has closed for entries. Back the next one", true); return; }
    const r = curRound();
    S.busy = true; emit("busy", true);
    let sent = false; // once the wallet has sent it, a failure to hear back does not mean nothing was taken
    try {
      const tx = await grid.connect(S.signer).enter(r, tiles, tiles.map(() => w), withChain({ value: w * BigInt(tiles.length), gasLimit: 250000n + 60000n * BigInt(tiles.length) }));
      sent = true;
      note("Sent. Waiting for the block");
      await tx.wait();
      clearPicks();
      note("You are in the " + fmt.hhmm(minuteOfRound(r)) + " race");
      await pollChain(); await acct(true);
    } catch (e) {
      const why = revertName(e);
      const busy = /rate.?limit|too many requests|-32017|\b429\b|limit exceeded/i.test(String((e && (e.shortMessage || e.message)) || "") + " " + JSON.stringify((e && (e.info || e.error)) || ""));
      note(e && e.code === "ACTION_REJECTED" ? "Cancelled in the wallet"
        : busy ? "The network refused your wallet's request as too many at once. Nothing was taken. Wait ten seconds and press again"
        : why === "WrongRound" || why === "Closed" ? "The minute closed before the entry arrived. Nothing was taken"
        : why === "Paused" ? "Entries are paused" : why === "PotFull" ? "This minute's pot is full. Nothing was taken"
        : sent && !why ? "The entry was sent but its result did not come back. It may still arrive: check the in play line before entering again"
        : "The entry did not go through. Nothing was taken", true);
      if (sent && !why) { try { await pollChain(); await acct(true); } catch (e2) { /* the next cycle reads it */ } }
    }
    S.busy = false; emit("busy", false);
  }

  async function claim() {
    if (!REAL || !S.account) return;
    if (!(await onRightChain())) return;
    S.busy = true; emit("busy", true);
    try {
      const me = grid.connect(S.signer);
      // Rounds left unsettled for an hour are cancelled first, so their stakes come back in the same collect.
      for (const r of S.chain.stuck || []) { const tx = await me.voidRound(r, withChain({ gasLimit: 300000n })); await tx.wait(); roundCache.delete(r); }
      await chainLog();
      if (S.chain.owedRounds.length) {
        const all = S.chain.owedRounds, each = new Map(owedBy);
        let got = 0n;
        // In lots of 40 races. The gas is measured for each lot and a margin added: a race where every runner got
        // part of its stake back costs far more to collect than one with a single paid runner.
        for (let i = 0; i < all.length; i += 40) {
          const lot = all.slice(i, i + 40);
          let gas = 250000n + 170000n * BigInt(lot.length);
          try { gas = (await me.claim.estimateGas(lot)) * 13n / 10n + 30000n; } catch (e) { /* keep the allowance */ }
          const tx = await me.claim(lot, withChain({ gasLimit: gas }));
          note(all.length > 40 ? "Collecting, part " + (i / 40 + 1) + ". Waiting for the block" : "Collecting. Waiting for the block");
          try { await tx.wait(); } catch (e) { if (got > 0n) { note("Collected " + fmt.hype(got) + " so far. The rest was not collected: press Collect again", true); S.busy = false; emit("busy", false); await acct(true); return; } throw e; }
          for (const r of lot) { got += each.get(r) || 0n; olderPay.delete(r); }
        }
        note("Collected " + fmt.hype(got));
      }
      await chainLog();
      olderOwed(S.account).then(() => acct(true)).catch(() => {});
    } catch (e) { note("Nothing was collected", true); }
    S.busy = false; emit("busy", false);
  }

  // ---------------------------------------------------------------- clock
  const minuteNow = () => Math.floor((now() - S.genesis * 1000) / 60000) * 60000 + S.genesis * 1000;

  function onMinute() {
    const prev = S.minute;
    S.minute = minuteNow();
    if (!prev || prev === S.minute) return;
    S.cardRun = S.card; // the race that was taking entries is the one now being run, with the card it had
    // Hold the finished minute on screen for a moment, winner marked, then clear the paper.
    const held = S.pts;
    S.pts = new Map();
    let w = -1, best = 0;
    S.card.coins.forEach((coin, i) => { const p = held.get(coin); const v = p && p.length ? Math.abs(p[p.length - 1][1]) : 0; if (v > best) { best = v; w = i; } });
    S.frozen = { until: now() + 3200, pts: held, winner: w };
    S.prev = held;
    if (!REAL) {
      const mine = S.practice.get(Math.round(prev / 60000) - 1);
      if (mine && mine.size && w >= 0) { S.tally.played++; if (mine.has(w)) S.tally.hits++; saveTally(); }
    }
    emit("minute", { t: prev, winner: w, coin: w >= 0 ? S.card.coins[w] : null, reading: best });
    // What this wallet had in the race that was open is now in the race being run. Move it over at once; the next
    // wallet read corrects it if anything differs.
    if (REAL && S.account && S.chain.mineOpen) { S.chain.mineRec = S.chain.mineOpen; S.chain.mineOpen = S.chain.mineOpen.map(() => 0n); emit("chain", S.chain); }
    setTimeout(() => { if (REAL) chainLog(false); else practiceLog(); }, 3500);
    // The pool shown for the race taking entries belonged to the race that has just started: move it over at once.
    if (REAL && S.chain.open) { S.chain.rec = S.chain.open; S.chain.open = { total: 0n, tiles: S.chain.open.tiles.map(() => 0n), players: 0 }; S.chain.house = S.chain.house ? { open: S.chain.house.open.map(() => 0n), rec: S.chain.house.open } : null; emit("chain", S.chain); }
    // Picks are row numbers. When the list of runners changes (once a day) a row is another market, so the picks
    // are cleared and the button waits until the new list has been read.
    if (REAL) {
      cardPending = true;
      loadCard().then((c) => {
        const changed = c.coins.join() !== S.card.coins.join();
        S.card = c;
        if (changed) { const had = S.picks.size; clearPicks(); emit("card", c); if (had) note("The runner list changed for the new day. Your picks were cleared, so pick again", true); }
      }).catch(() => {}).finally(() => { cardPending = false; emit("busy", S.busy); });
    }
  }

  function tick() {
    onMinute(); sample();
    if (Date.now() - lastKeep > 1500) { lastKeep = Date.now(); keepRec(); }
    if (ws && S.feed === "live" && Date.now() - lastMsg > 15000) setFeed("down");
    emit("tick");
  }

  // ---------------------------------------------------------------- start
  let started = false;
  async function start() {
    if (started) return;
    started = true;
    loadTally();
    if (REAL) {
      // The shared read is asked for while the wallet library loads. Without it the node is asked, as before.
      const early = SHARED ? fetchState().catch(() => null) : Promise.resolve(null);
      try {
        await initChain();
        const st = await early;
        if (st) {
          S.genesis = st.genesis; shared.st = st; applyShared(st);
        } else {
          S.genesis = Number(await grid.genesis());
          const [fee, js, odds, mult, win, min, ra, mp, ps] = await Promise.all([grid.feeBps(), grid.jackpotShareBps(), grid.jackpotOdds(), grid.jackpotMult(), grid.winMult(), grid.minStake(), grid.REFUND_AFTER(), grid.maxPot(), grid.paused()]);
          S.terms = { feeBps: Number(fee), jackpotShareBps: Number(js), jackpotOdds: Number(odds), jackpotMult: Number(mult), winMult: Number(win), minStake: min, maxPot: mp > 0n ? mp : null, paused: ps, fromChain: true };
          S.refundAfter = Number(ra);
        }
      } catch (e) { emit("fail", "chain"); }
    }
    if (!LOCAL) {
      await syncClock();
      // A device clock drifts and a sleeping tab can wake up minutes later: read the server clock again.
      setInterval(syncClock, 300000);
      document.addEventListener("visibilitychange", () => { if (!document.hidden) syncClock(); });
    }
    try { S.card = await loadCard(); } catch (e) { emit("fail", "card"); return; }
    S.cardRun = S.card;
    if (REAL && curRound() > 0 && !sharedCard(curRound() - 1)) { try { S.cardRun = await loadCard(curRound() - 1); } catch (e) { /* the card of the race taking entries stands in */ } }
    S.minute = minuteNow();
    restoreRec();
    window.addEventListener("pagehide", keepRec);
    emit("ready", S.card);
    connectFeed();
    setInterval(tick, 250);
    await backfill();
    S.ready = true;
    if (REAL) {
      await pollChain(); await chainLog(false);
      setInterval(pollChain, 3000); setInterval(() => chainLog(false), 12000); setInterval(() => acct(false), 6000);
      if (SHARED) { loadStats(); setInterval(loadStats, 30000); document.addEventListener("visibilitychange", () => { if (!document.hidden) loadStats(); }); }
    }
    else practiceLog();
    if (REAL && LOCAL && qs.get("devkey")) connect();
    if (REAL && C.privyAppId) setTimeout(() => { const l = document.createElement("link"); l.rel = "prefetch"; l.as = "script"; l.href = ROOT + "vendor/tremor-wallet.js?v=3"; document.head.append(l); }, 3000);
  }

  window.Tremor = {
    C, REAL, LOCAL, SYM, state: S, on, fmt, now,
    curRound, minuteOfRound, secondsLeft, frame, resultOf, reading, placings, fieldOfRound, form, finish, tote, slip,
    togglePick, picks, clearPicks, myRecording, lockedNext, stakeWei, action, joined,
    enter, claim, connect, disconnect, start
  };
})();
