// /play, the racecard. Draws the engine (core.js) and the recorder sheet (sheet.js) into the page.
// Nothing is rebuilt on a tick: text is written only when it changes, rows never move under a thumb.
(() => {
  "use strict";
  const T = window.Tremor;
  if (!T) return;
  const C = T.C, S = T.state, REAL = T.REAL, fmt = T.fmt;
  const $ = (id) => document.getElementById(id);
  const all = (sel) => [...document.querySelectorAll(sel)];
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const put = (n, s) => { if (n.textContent !== s) n.textContent = s; };
  const cls = (n, c, on) => { if (n.classList.contains(c) !== !!on) n.classList.toggle(c, !!on); };
  const attr = (n, a, v) => { if (n.getAttribute(a) !== v) n.setAttribute(a, v); };
  const show = (n, on) => { if (n.hidden === !!on) n.hidden = !on; };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const hhmm = fmt.hhmm;
  const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");
  const ordinal = (n) => n + (n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th");
  const nextRace = () => T.minuteOfRound(T.curRound()); // the race that is open for entries
  // An amount: the figure in the mono face, its unit in words. Unknown is a dash.
  function money(node, wei) {
    const s = wei === null || wei === undefined ? "-" : fmt.num3(wei);
    if (node.dataset.m === s) return;
    node.dataset.m = s;
    node.textContent = "";
    if (s === "-") node.append(s); else node.append(el("span", "fig", s), " " + T.SYM);
  }
  const coinOf = (i) => (S.card ? S.card.coins[i] : "");

  // ---------------------------------------------------------------- nodes
  const N = {
    deck: $("deck"), left: $("left"), card: $("card"), acct: $("acct"), sheetFig: $("sheetFig"),
    clock: $("clock"), clockK: $("clockK"), clockMin: $("clockMin"), leadK: $("leadK"), lead: $("lead"), leadCoin: $("leadCoin"), leadVal: $("leadVal"), run: $("run"),
    under: $("under"), call: $("call"), orderLine: $("orderLine"), orderAll: $("orderAll"), tower: $("tower"),
    next: all("[data-next]"), offIn: $("offIn"), poolLine: $("poolLine"),
    slip: $("slip"), slipHint: $("slipHint"), picks: $("picks"), slipSum: $("slipSum"), slipN: $("slipN"), slipTotal: $("slipTotal"),
    stake: $("stake"), clear: $("clear"), go: $("go"), status: $("status"), slipNote: $("slipNote"),
    cardFail: $("cardFail"), tote: $("tote"), colA: $("colA"), colB: $("colB"),
    win: $("win"), winText: $("winText"), winCard: $("winCard"), jackpot: $("jackpot"), jackpotRow: $("jackpotRow"), burn: $("burn"), burnRow: $("burnRow"), owed: $("owed"), collect: $("collect"), inplay: $("inplay"), record: $("record"),
    wallet: $("wallet"), logTable: $("logTable"), logBody: $("logBody"), logEmpty: $("logEmpty"), logCheck: $("logCheck")
  };

  // ---------------------------------------------------------------- mode
  if (REAL) $("finHead").textContent = "First three of all 25";
  for (const n of all("[data-real]")) n.hidden = !REAL;
  for (const n of all("[data-practice]")) n.hidden = REAL;
  for (const n of all("[data-sym]")) n.textContent = T.SYM;
  N.wallet.hidden = !REAL;
  document.body.classList.toggle("is-real", REAL);

  // ---------------------------------------------------------------- state kept by the page
  let rows = [];            // racecard rows: nodes plus the last values written
  let trows = [];           // running order rows
  let picksArr = [], pickSet = new Set();
  let racing = [];          // your runners in the race on screen (held through the finished race)
  let lockedArr = [];       // practice picks locked, or live entries, for the next race
  let feedState = S.feed, downSince = 0;
  let chainFailed = false, cardFailed = false, logLoaded = false;
  const wins = new Map();   // race start -> index of the settled winner (live mode, from the results)
  const stakesIn = new Map(); // race start -> stake on each runner in that race (live mode)

  // ---------------------------------------------------------------- the sheet
  const mqWide = window.matchMedia("(min-width: 720px)");
  const mqDesk = window.matchMedia("(min-width: 1040px)");
  let sheet = null;
  function mountSheet() {
    if (sheet) sheet.destroy();
    // A phone shows the race being run and nothing else. A wide screen keeps finished races at its left.
    sheet = T.sheet($("sheet"), { minutes: mqWide.matches ? 3 : 0, picks: () => racing });
  }
  mountSheet();
  mqWide.addEventListener("change", mountSheet);

  // The collect block lives after the racecard on a phone and under the running order on a wide screen.
  function placeAcct() {
    if (mqDesk.matches) { if (N.acct.parentNode !== N.left) N.left.append(N.acct); }
    else if (N.acct.previousElementSibling !== N.card) N.card.after(N.acct);
  }
  placeAcct();
  mqDesk.addEventListener("change", () => { placeAcct(); sizeSlip(); renderTowerSize(); });

  // The slip is a bar fixed to the foot of a phone. The page keeps that much room clear under its last line.
  function sizeSlip() {
    if (mqDesk.matches) document.body.style.removeProperty("--slip-h");
    else document.body.style.setProperty("--slip-h", Math.ceil(N.slip.getBoundingClientRect().height) + "px");
  }
  new ResizeObserver(sizeSlip).observe(N.slip);

  // ---------------------------------------------------------------- racecard rows
  const HALF = 13; // 13 runners in the first column, 12 in the second
  function buildCard(card) {
    for (const n of all(".pl-run")) n.remove();
    rows = [];
    for (let i = 0; i < 25; i++) {
      const coin = card ? card.coins[i] : "";
      const row = el("label", card ? "pl-run is-none" : "pl-run is-none is-wait");
      row.dataset.i = String(i);
      const box = el("input", "pl-box"); box.type = "checkbox"; box.disabled = !card;
      const no = el("span", "pl-no fig", String(i + 1)); no.id = "pl-n" + i;
      const who = el("span", "pl-who");
      const name = el("b", "", coin); name.id = "pl-w" + i;
      const sub = el("span", "pl-sub"); sub.id = "pl-u" + i;
      const st = el("span", "pl-st", card ? "usual" : "");
      const cap = el("span", "fig", card ? fmt.pct(card.caps[i]) : "");
      sub.append(st, " ", cap);
      who.append(name, sub);
      const now = el("span", "pl-now");
      const val = el("span", "fig pl-val", card ? "+0.00" : "-");
      const needle = el("span", "pl-needle"); needle.setAttribute("aria-hidden", "true");
      const bar = el("i"); needle.append(bar);
      now.append(val, needle);
      const form = el("span", "pl-form");
      const sticks = [];
      for (let k = 0; k < 10; k++) { const s = el("i", "x"); s.setAttribute("aria-hidden", "true"); form.append(s); sticks.push(s); }
      const formSr = el("span", "sr-only", ""); formSr.id = "pl-f" + i; form.append(formSr);
      const share = el("span", "pl-share");
      const shareV = el("span", "fig", "-"), shareS = el("span", "pl-s2", "");
      share.append(shareV, " ", shareS);
      const pays = el("span", "pl-pays"); pays.id = "pl-p" + i;
      const paysV = el("span", "fig", "-"), paysS = el("span", "pl-s2", "");
      pays.append(paysV, " ", paysS);
      box.setAttribute("aria-labelledby", no.id + " " + name.id);
      box.setAttribute("aria-describedby", sub.id + " " + formSr.id + " " + pays.id);
      row.append(box, no, who, now, form, share, pays);
      box.addEventListener("change", () => T.togglePick(i));
      (i < HALF ? N.colA : N.colB).append(row);
      rows.push({ i, row, box, st, val, bar, sticks, formSr, shareV, shareS, paysV, paysS, state: "", needle: "" });
    }
    if (card) { renderPicks(); renderPool(); renderForm(); }
  }
  // Arrow keys walk the card, as well as Tab.
  N.tote.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const row = e.target.closest && e.target.closest(".pl-run");
    if (!row) return;
    const j = Number(row.dataset.i) + (e.key === "ArrowDown" ? 1 : -1);
    if (j < 0 || j > 24 || !rows[j]) return;
    e.preventDefault();
    rows[j].box.focus();
  });

  // ---------------------------------------------------------------- running order: a tower whose rows move, apart from the card
  const TR = 30; // row height, px
  let towerOpen = false, towerBase = 0, snaps = [], snapMinute = 0;
  // A phone shows the order as one line until it is opened. A wide screen shows as many rows as leave the
  // collect block under it on the first screen.
  function measureTower() {
    if (!mqWide.matches) return 0;
    if (!mqDesk.matches) return 5;
    const top = N.tower.offsetTop + (N.tower.offsetParent === N.left ? N.deck.offsetTop : 0);
    const under = N.acct.parentNode === N.left ? N.acct.getBoundingClientRect().height : 0;
    return clamp(Math.floor((window.innerHeight - top - under - 20) / TR), 3, 10);
  }
  const towerCount = () => (towerOpen ? 25 : towerBase);
  function buildTower(card) {
    N.tower.textContent = "";
    trows = [];
    card.coins.forEach((coin, i) => {
      const li = el("li", "pl-trow is-off");
      const pos = el("span", "fig pl-tpos", ""), name = el("b", "", coin), val = el("span", "fig pl-tval", ""), note = el("span", "pl-tnote", "");
      li.append(pos, name, val, note);
      N.tower.append(li);
      trows.push({ li, pos, val, note, y: -1, off: true, key: "" });
    });
    renderTowerSize();
  }
  function renderTowerSize() {
    towerBase = measureTower();
    const n = trows.length ? towerCount() : 0, base = towerBase;
    const h = n * TR + "px";
    if (N.tower.style.height !== h) N.tower.style.height = h;
    cls(N.tower, "is-open", n > 0);
    cls(N.deck, "is-long", towerOpen);
    attr(N.orderAll, "aria-expanded", towerOpen ? "true" : "false");
    put(N.orderAll, towerOpen ? (base ? "Top " + base : "Close") : "All 25");
  }
  N.orderAll.addEventListener("click", () => { towerOpen = !towerOpen; renderTowerSize(); tick(); });
  window.addEventListener("resize", renderTowerSize);
  new ResizeObserver(renderTowerSize).observe(N.acct);

  // three places on one line, for a phone
  const line = [0, 1, 2].map((k) => {
    const s = el("span"), no = el("span", "fig", String(k + 1)), b = el("b", "", "");
    s.append(no, b); N.orderLine.append(s);
    return { s, no, b };
  });

  function renderOrder(f, L, now) {
    const val = (i) => (L && L.frozen && L.index === i ? L.reading : f.series[i].last);
    // A finished race is listed by the figures shown, so the winner's final reading never sits under a smaller one.
    if (f.frozen) f = { ...f, order: f.order.slice().sort((a, b) => Math.abs(val(b)) - Math.abs(val(a)) || a - b) };
    // places gained and lost over the last five seconds, in words
    if (snapMinute !== f.minute || f.frozen) { snaps = []; snapMinute = f.minute; }
    const rank = new Array(25);
    f.order.forEach((i, k) => { rank[i] = k; });
    if (!f.frozen && (!snaps.length || now - snaps[snaps.length - 1].at >= 1000)) snaps.push({ at: now, rank });
    while (snaps.length > 1 && now - snaps[1].at >= 5000) snaps.shift();
    const ref = snaps.length && now - snaps[0].at >= 3000 ? snaps[0].rank : null;
    const tiles = REAL && L && L.pool === "backed" ? stakesIn.get(f.minute) : null;
    const mine = new Set(racing);
    const n = towerCount();
    const lead = L && L.marked ? L.index : -1;
    // The runner that leads for the pool is always on the list, even when unbacked runners have moved more.
    const slot = (count) => {
      const at = new Map();
      f.order.slice(0, count).forEach((i, k) => at.set(i, k));
      if (count > 0 && lead >= 0 && !at.has(lead)) { at.delete(f.order[count - 1]); at.set(lead, count - 1); }
      return at;
    };
    const at = slot(n);
    f.order.forEach((i, k) => {
      const t = trows[i];
      if (!t) return;
      const off = !at.has(i);
      const y = (off ? Math.min(k, n) : at.get(i)) * TR;
      if (t.y !== y) { t.y = y; t.li.style.transform = "translateY(" + y + "px)"; }
      if (t.off !== off) { t.off = off; cls(t.li, "is-off", off); }
      if (off) return;
      put(t.pos, String(k + 1));
      put(t.val, fmt.signed(val(i)));
      const dim = !!tiles && tiles[i] === 0n;
      const d = ref ? ref[i] - k : 0;
      const note = mine.has(i) ? "yours" : dim ? "unbacked" : d > 0 ? "up " + d : d < 0 ? "down " + -d : "";
      put(t.note, note);
      const key = (i === lead ? "l" : "") + (dim ? "d" : "") + (mine.has(i) ? "m" : "");
      if (t.key !== key) { t.key = key; cls(t.li, "is-lead", i === lead); cls(t.li, "is-dim", dim); cls(t.li, "is-mine", mine.has(i)); }
    });
    // three places on one line for a phone, with the same rule
    const three = [...slot(3)].sort((x, y) => x[1] - y[1]).map((x) => x[0]);
    for (let k = 0; k < 3; k++) {
      const i = three[k], on = i !== undefined && Math.abs(val(i)) > 0;
      show(line[k].s, on);
      if (!on) continue;
      put(line[k].no, String(rank[i] + 1));
      put(line[k].b, f.series[i].coin);
      cls(line[k].s, "is-lead", i === lead);
      cls(line[k].s, "is-dim", !!tiles && tiles[i] === 0n);
    }
  }

  // ---------------------------------------------------------------- picks and the slip
  let slipLis = [], slipKey = "";
  function renderPicks() {
    const n = picksArr.length;
    for (const r of rows) { if (r.box.checked !== pickSet.has(r.i)) r.box.checked = pickSet.has(r.i); }
    cls(N.slip, "is-empty", n === 0);
    show(N.slipHint, n === 0); show(N.picks, n > 0); show(N.slipSum, n > 0);
    N.clear.disabled = n === 0;
    const key = picksArr.join() + "|" + (S.card ? S.card.coins.join() : "");
    if (key !== slipKey) {
      slipKey = key;
      N.picks.textContent = "";
      slipLis = picksArr.map((i) => {
        const li = el("li"), k = el("span", "", ""), ret = el("span", "fig pl-ret", "");
        li.append(el("span", "fig", String(i + 1)), el("b", "", coinOf(i)), k, ret);
        N.picks.append(li);
        return { i, k, ret };
      });
    }
    renderSlip();
    picksMore();
  }
  function renderSlip() {
    const n = picksArr.length;
    const w = REAL ? T.stakeWei(N.stake.value) : null;
    // What the whole slip brings back if each pick wins, as the engine works it out under the contract's rule:
    // the pool as it stands with this slip in it. A runner of your own that loses is matched like anyone else's,
    // and the fee is taken on that too, so the figure is for the slip and not one stake multiplied up.
    const slip = REAL && w && T.slip ? T.slip(N.stake.value) : null;
    const byIndex = new Map((slip || []).map((r) => [r.index, r]));
    let any = false, short = slip && slip.length > 1;
    for (const p of slipLis) {
      const row = byIndex.get(p.i);
      const ret = row ? fmt.num3(row.collect) : "";
      if (ret) any = true;
      if (row && row.net >= 0n) short = false;
      put(p.k, ret ? "wins, collect" : "");
      put(p.ret, ret);
    }
    put(N.slipN, plural(n, "runner"));
    if (REAL) money(N.slipTotal, w && n ? w * BigInt(n) : null);
    let note;
    if (!REAL) {
      const t = S.tally;
      note = "Practice. Picks are scored and no money moves";
      put(N.record, t.played ? "Practice record: " + plural(t.hits, "hit") + " in " + plural(t.played, "race") : "");
    } else if (n && any) {
      const fee = S.terms.feeBps / 100 + "%";
      // One wallet alone in a race is refunded in full, whatever the figures say: they hold once a second wallet is in.
      const open = S.chain.open, mo = S.chain.mineOpen;
      const others = open ? open.total - (mo ? mo.reduce((a, v) => a + v, 0n) : 0n) : 0n;
      const alone = !!open && others <= 0n;
      const hs = T.C.house && T.C.house.address ? T.stakeWei(T.C.house.maxStake) : null;
      const st = T.stakeWei(N.stake.value);
      let aloneOne = "Nobody else is in this race yet. If it stays that way your stake comes back with no fee";
      if (hs && st) {
        const matched = st < hs ? st : hs;
        aloneOne = "Nobody else is in this race yet. The house wallet usually backs another runner within a few seconds, for up to " + T.C.house.maxStake + " " + T.SYM
          + ". Against it this stake would collect " + fmt.num3(st + matched * BigInt(10000 - S.terms.feeBps) / 10000n) + " if it wins. If nobody joins, your stake comes back with no fee"
          + (st > hs ? ". The house wallet matches at most " + T.C.house.maxStake + " " + T.SYM + ", so the rest of your stake comes back unplayed unless other players join" : "");
      }
      note = n === 1
        ? (alone ? aloneOne
          : "What comes back to you if it wins, your stake included, as the pool stands with it added. Not final until entries close")
        : (alone ? "Nobody else is in this race yet. If it stays that way every stake comes back with no fee. Once a second wallet is in, your "
          : short ? "Whichever of these wins, the slip brings back less than it stakes. Your "
          : "What comes back to you in all if that runner wins. Your ")
          + "other runners lose to the winner too, and the " + fee + " fee is charged on that" + (alone ? "" : ". Not final until entries close");
    } else {
      const tm = S.terms;
      note = (tm.minStake ? "Minimum stake " + fmt.hype(tm.minStake) + " a runner" : "") + (tm.maxPot ? (tm.minStake ? ". " : "") + "Pool cap " + fmt.hype(tm.maxPot) + " a race" : "") + (C.chain && C.chain.test ? ". Test " + T.SYM + ", it has no value" : "");
    }
    put(N.slipNote, note);
  }
  N.clear.addEventListener("click", () => T.clearPicks());
  T.on("picks", (arr) => {
    picksArr = arr.slice();
    pickSet = new Set(picksArr);
    renderPicks();
    renderAction();
    tick();
  });

  // ---------------------------------------------------------------- amount
  const quick = all("[data-stake]");
  function syncQuick() { for (const q of quick) attr(q, "aria-pressed", q.dataset.stake === N.stake.value.trim() ? "true" : "false"); }
  for (const q of quick) q.addEventListener("click", () => { N.stake.value = q.dataset.stake; syncQuick(); renderSlip(); renderAction(); });
  N.stake.addEventListener("input", () => { syncQuick(); renderSlip(); renderAction(); });
  syncQuick();

  // ---------------------------------------------------------------- the one button
  const pricesPaused = (now) => feedState === "down" && now - downSince > 2500;
  function currentAction() {
    const a = T.action(REAL ? N.stake.value : "");
    if (a.state === "ready" && picksArr.length && !S.busy) {
      if (feedState === "down") return { label: "Prices paused", disabled: true, state: "paused" };
      // The contract refuses an entry in the last 5 seconds of a minute, and the engine stops sending at 8.
      if (REAL && S.card && T.secondsLeft() < 8) return { label: "Too late for the " + hhmm(nextRace()) + " race", disabled: true, state: "closed" };
    }
    return a;
  }
  function renderAction() {
    const a = currentAction();
    put(N.go, a.label);
    N.go.disabled = !!a.disabled;
    attr(N.go, "aria-busy", a.state === "pending" ? "true" : "false");
    cls(N.slip, "is-busy", a.state === "pending");
    if (REAL) attr(N.stake, "aria-invalid", a.state === "invalid" && /^(Enter an amount|Minimum)/.test(a.label) && N.stake.value.trim() !== "" ? "true" : "false");
  }
  N.go.addEventListener("click", () => T.enter(REAL ? N.stake.value : ""));
  T.on("busy", () => { renderAction(); renderChain(); });

  // ---------------------------------------------------------------- status line
  function say(text, tone) {
    put(N.status, text || "");
    cls(N.status, "is-bad", tone === "bad");
  }
  T.on("note", (n) => say(n.text, n.bad ? "bad" : ""));

  // ---------------------------------------------------------------- wallet and money
  N.wallet.addEventListener("click", () => T.connect());
  // If the sign in window fails or is closed and this browser has a wallet of its own, offer that wallet directly.
  let direct = null;
  T.on("walletHelp", () => {
    if (direct || S.account) return;
    direct = el("button", "pl-direct", "Trouble signing in? Use this browser's wallet directly");
    direct.type = "button";
    direct.addEventListener("click", () => T.connect({ direct: true }));
    N.status.after(direct);
  });
  // The wallet can change account or disconnect while the page is open: show the new address, or the button again.
  let chip = null;
  T.on("account", (a) => {
    if (a && direct) { direct.remove(); direct = null; }
    if (!a) { if (chip) { chip.replaceWith(N.wallet); chip = null; } renderAction(); renderChain(); return; }
    // The address is a button: one press asks, a second within four seconds disconnects.
    const next = el("button", "chip fig pl-addr", fmt.short(a));
    next.type = "button";
    next.title = a + ". Press to disconnect";
    next.setAttribute("aria-label", "Wallet " + a + ". Press to disconnect");
    let asked = 0;
    next.addEventListener("click", () => {
      if (asked) { clearTimeout(asked); asked = 0; T.disconnect(); return; }
      next.textContent = "Disconnect?"; next.classList.remove("fig");
      asked = setTimeout(() => { asked = 0; next.textContent = fmt.short(a); next.classList.add("fig"); }, 4000);
    });
    (chip || N.wallet).replaceWith(next);
    chip = next;
    renderAction();
  });
  N.collect.addEventListener("click", () => T.claim());

  // What the wallet has in play: stakes in the race taking entries, the race being run, and races waiting for a
  // result. Counted down on the engine clock. Nothing is shown when nothing is in play.
  const sumWei = (a) => (a || []).reduce((t, v) => t + (typeof v === "bigint" ? v : 0n), 0n);
  const LATE = 120; // seconds past the expected result before the page says so
  function renderInPlay() {
    if (!REAL || !N.inplay) return;
    const ch = S.chain || {};
    const items = [];
    try {
      if (S.account && S.ready) {
        const nowMs = T.now(), cur = T.curRound();
        const waiting = Array.isArray(ch.waiting) ? ch.waiting.filter((w) => w && w.stake > 0n) : [];
        const inWaiting = new Set(waiting.map((w) => Number(w.round)));
        const open = sumWei(ch.mineOpen);
        // Who is on the other side: the house wallet's runner when it is in, or how many other wallets, or nobody yet.
        const versus = (houseTiles, mine, round, running) => {
          const h = Array.isArray(houseTiles) ? houseTiles.findIndex((v) => v > 0n) : -1;
          const isMe = T.C.house && S.account && String(T.C.house.address || "").toLowerCase() === String(S.account).toLowerCase();
          if (h >= 0 && !isMe) return " against the house wallet on " + coinOf(h);
          const n = round && Number.isFinite(round.players) ? round.players : null;
          if (n === null) return "";
          if (n >= 2) return " against " + (n - 1) + " other " + (n - 1 === 1 ? "wallet" : "wallets");
          return running ? ", alone, so the stake comes back" : ", nobody else in it yet";
        };
        if (open > 0n) items.push({ stake: open, t: T.minuteOfRound(cur), vs: versus(ch.house && ch.house.open, ch.mineOpen, ch.open, false), tail: "race starts in " + fmt.mmss(Math.max(0, (T.minuteOfRound(cur) - nowMs) / 1000)) });
        const rec = sumWei(ch.mineRec);
        if (rec > 0n && !inWaiting.has(cur - 1)) items.push({ stake: rec, t: T.minuteOfRound(cur - 1), vs: versus(ch.house && ch.house.rec, ch.mineRec, ch.rec, true), tail: "race ends in " + fmt.mmss(Math.max(0, (T.minuteOfRound(cur) - nowMs) / 1000)) });
        for (const w of waiting) {
          const left = Number(w.dueAt) - nowMs / 1000, r = Number(w.round);
          const it = { stake: w.stake, t: T.minuteOfRound(r), tail: "" };
          if (!Number.isFinite(left)) it.tail = "waiting for the result";
          else if (left > 0) it.tail = "result due in " + fmt.mmss(left);
          else if (-left <= LATE) it.tail = "result due now";
          else { it.tail = "the result is late"; it.late = true; }
          items.push(it);
        }
        items.sort((a, b) => a.t - b.t);
      }
    } catch (e) { items.length = 0; }
    const lines = items.map((it) => ({ key: it.stake + "|" + it.t + "|" + (it.vs || "") + "|" + it.tail, it }));
    const key = lines.map((l) => l.key).join("#");
    if (N.inplay.dataset.k === key) return;
    N.inplay.dataset.k = key;
    show(N.inplay, lines.length > 0);
    N.inplay.replaceChildren(...lines.map(({ it }) => {
      const p = el("p");
      p.append(el("span", "fig", fmt.num3(it.stake)), " " + T.SYM + " in the " + hhmm(it.t) + " race" + (it.vs || "") + ", " + it.tail);
      if (it.late) { p.classList.add("is-late"); p.append(". Your stake is safe in the contract and can be taken back after an hour if no result arrives"); }
      return p;
    }));
  }
  T.on("tick", renderInPlay);
  T.on("chain", renderInPlay);
  T.on("stats", renderInPlay);
  T.on("account", renderInPlay);

  function renderChain() {
    if (!REAL) return;
    const ch = S.chain;
    if (ch.jackpot !== null && ch.jackpot !== undefined) {
      // The jackpot is switched off at launch: no share of the fee and no multiple. Then nothing about it is shown.
      show(N.jackpotRow, S.terms.jackpotShareBps > 0 || S.terms.jackpotMult > 0);
      money(N.jackpot, ch.jackpot);
    }
    // HYPE set aside from fees that can only buy the token and burn it.
    if (ch.burn) { show(N.burnRow, true); money(N.burn, ch.burn.reserve); }
    const balRow = document.getElementById("balRow"), balV = document.getElementById("bal");
    if (balRow && balV) { const known = !!S.account && ch.balance !== null && ch.balance !== undefined; show(balRow, known); if (known) money(balV, ch.balance); }
    if (S.account) {
      if (ch.owed !== null && ch.owed !== undefined) money(N.owed, ch.owed);
      const stuck = (ch.stuck || []).length;
      const pays = ch.owed !== null && ch.owed > 0n && ch.owedRounds.length > 0;
      N.collect.disabled = !(pays || stuck > 0) || S.busy;
      // A race nobody settled for an hour can be cancelled by anyone; Collect does that first and the stake comes back.
      put(N.collect, pays ? "Collect " + fmt.hype(ch.owed) : stuck ? "Refund " + plural(stuck, "unsettled race") : "Nothing to collect");
    } else {
      money(N.owed, null);
      N.collect.disabled = true;
      put(N.collect, "Connect a wallet to collect");
    }
    renderPool();
    renderSlip();
  }
  T.on("chain", (ch) => {
    if (chainFailed) { chainFailed = false; if (N.status.classList.contains("is-bad")) say(""); }
    // Which runners carry a stake in which race. A reading that straddles the turn of the minute could belong
    // to either race, so those are left out.
    if (S.minute && ch) {
      const into = (T.now() - S.minute) / 1000;
      if (into >= 4 && into <= 58) {
        if (ch.rec) stakesIn.set(S.minute, ch.rec.tiles);
        if (ch.open) stakesIn.set(S.minute + 60000, ch.open.tiles);
        while (stakesIn.size > 6) stakesIn.delete(stakesIn.keys().next().value);
      }
    }
    renderChain();
  });

  // ---------------------------------------------------------------- the pool: one line above the card, two columns in it
  // parts: strings, or [text, "fig"] for a figure and [text, "b"] for the figure that matters most
  let poolKey = "";
  function setPool(parts) {
    const key = JSON.stringify(parts);
    if (key === poolKey) return;
    poolKey = key;
    N.poolLine.textContent = "";
    for (const p of parts) {
      if (typeof p === "string") N.poolLine.append(p);
      else if (p[1] === "b") { const b = el("b", "fig", p[0]); N.poolLine.append(b); }
      else N.poolLine.append(el("span", "fig", p[0]));
    }
  }
  function renderPool() {
    const now = Date.now();
    const paused = pricesPaused(now) ? ["Prices paused. Entries stay open only while prices are live"] : null;
    if (!REAL) {
      setPool(paused || ["No pool in practice. You play alone, so a pick only counts if your runner is the top mover of all 25. Picks are scored and no money moves"]);
      const locked = new Set(lockedArr);
      // No pool in practice, so the card has no Pool and Pays columns (play.css). A runner locked for the next
      // race says so under its name (tick).
      for (const r of rows) {
        put(r.shareV, ""); put(r.paysV, ""); put(r.paysS, ""); put(r.shareS, "");
        cls(r.row, "is-none", true);
      }
      return;
    }
    const tote = S.card ? T.tote(N.stake.value) : null;
    const tm = S.terms, at = S.card ? hhmm(nextRace()) : "";
    if (tm.paused) setPool(["Entries are paused. No new stake is accepted until they are resumed"]);
    else if (paused) setPool(paused);
    else if (!tote) setPool([chainFailed ? "The chain is not answering. The pool will appear when it does" : "Reading the pool from the chain"]);
    else if (tote.total === 0n) {
      setPool(["Nobody has backed a runner in the ", [at, "fig"], " yet", tote.cap ? ". While the game is new the pool is capped, at " : "", tote.cap ? [fmt.num3(tote.cap), "fig"] : "", tote.cap ? " " + T.SYM + " a race" : "", T.C.house && T.C.house.address
        ? ". Play alone and the house wallet usually takes the other side, for up to " + T.C.house.maxStake + " " + T.SYM + ", if you enter before second 50"
        : ". A lone player is refunded"]);
    } else if (tote.cap && tote.total >= tote.cap) {
      setPool([[fmt.num3(tote.total), "b"], " " + T.SYM + " in the pool for the ", [at, "fig"], ", which is the cap. An entry that would take the pool over the cap is refused and nothing is taken"]);
    } else {
      setPool([[fmt.num3(tote.total), "b"], " " + T.SYM + " in the pool on " + tote.backed + " of 25 runners", tote.cap ? ", capped at " : "", tote.cap ? [fmt.num3(tote.cap), "fig"] : "",
        ". Pays is what each " + T.SYM + " now on a runner returns if it wins, after the " + (tm.feeBps / 100) + "% fee. A stake of your own changes it: see the slip",
        S.chain && S.chain.house && S.chain.house.open && S.chain.house.open.some((v) => v > 0n) ? ". The house wallet is in this race, on " + coinOf(S.chain.house.open.findIndex((v) => v > 0n)) : "",
        S.chain && S.chain.open && S.chain.open.players === 1 && S.chain.mineOpen && S.chain.mineOpen.some((v) => v > 0n) ? ". You are the only player in this race so far" + (T.C.house && T.C.house.address ? ". The house wallet usually joins within a few seconds if your entry arrived before second 50. If it does not, your stake comes back in full" : ". If nobody else backs a different runner, your stake comes back in full") : ""]);
    }
    if (!tote) return;
    // The long shot is the backed runner with the least on it. With many level at the bottom, nobody is.
    let long = new Set();
    const backed = tote.rows.filter((r) => r.stake > 0n);
    if (backed.length >= 3 && tote.favourite >= 0) {
      let min = backed[0].stake;
      for (const r of backed) if (r.stake < min) min = r.stake;
      const low = backed.filter((r) => r.stake === min);
      if (min < tote.rows[tote.favourite].stake && low.length <= 3) long = new Set(low.map((r) => r.index));
    }
    const mo = S.chain.mineOpen;
    for (const r of rows) {
      const t = tote.rows[r.i];
      if (!t) continue;
      const none = t.pays === null;
      put(r.shareV, none ? "-" : t.share.toFixed(1) + "%");
      put(r.paysV, none ? "-" : t.pays.toFixed(2));
      put(r.paysS, none ? "" : r.i === tote.favourite ? "favourite" : long.has(r.i) ? "long shot" : "per 1");
      const m = mo ? mo[r.i] : 0n;
      if (m > 0n) { if (r.mine !== m) { r.mine = m; r.shareS.textContent = ""; r.shareS.append("you ", el("span", "fig", fmt.num3(m))); } }
      else if (r.mine) { r.mine = 0n; r.shareS.textContent = ""; }
      cls(r.row, "is-none", none);
    }
  }

  // ---------------------------------------------------------------- form: the last ten races of every runner
  function renderForm() {
    if (!S.card || !rows.length) return;
    const form = T.form(10);
    for (const r of rows) {
      const f = form[r.i];
      if (!f) continue;
      let won = 0;
      const words = [];
      for (let k = 0; k < 10; k++) {            // k = 0 is the newest race; it is drawn at the right
        const place = f.places[k], s = r.sticks[9 - k];
        // In a live game a race is won by the best placed runner that was backed, which the results give.
        const w = place > 0 && (REAL ? wins.get(S.minute - 60000 * (k + 1)) === r.i : place === 1);
        if (w) won++;
        const c = !place ? "x" : w ? "w" : "";
        const h = (!place ? 2 : Math.round(3 + ((25 - place) / 24) * 21)) + "px";
        if (s.className !== c) s.className = c;
        if (s.style.height !== h) s.style.height = h;
        words.push(place ? ordinal(place) : "not known");
      }
      put(r.formSr, "Last ten races, newest first: " + words.join(", ") + (won ? ". Won " + won : ""));
    }
  }

  // ---------------------------------------------------------------- feed
  T.on("feed", (s) => {
    if (s === "down" && feedState !== "down") downSince = Date.now();
    feedState = s;
    renderPool();
    renderAction();
  });

  // ---------------------------------------------------------------- tick
  const sameArr = (a, b) => a.length === b.length && a.every((x, k) => x === b[k]);
  const joinCoins = (arr) => arr.map(coinOf).join(", ");
  let wasPaused = false, formAt = 0;

  function tick() {
    const now = Date.now();
    const f = S.card ? T.frame() : null;
    if (!f) {
      // No runner list. Once the clock is known the page still counts the minute down.
      if (cardFailed && (!REAL || S.genesis)) {
        const left = T.secondsLeft(), t = nextRace();
        put(N.clock, fmt.mmss(Math.min(59.99, left)));
        put(N.clockK, "left in"); put(N.clockMin, hhmm(t - 60000));
        for (const n of N.next) put(n, hhmm(t));
        put(N.offIn, fmt.mmss(Math.min(59.99, left)));
        N.run.style.width = ((60 - left) / 60 * 100).toFixed(2) + "%";
      }
      return;
    }
    const L = T.leader();
    const left = f.left;

    // the readout
    put(N.clock, f.frozen ? "0:00" : fmt.mmss(Math.min(59.99, left)));
    put(N.clockK, f.frozen ? "end of" : "left in");
    put(N.clockMin, hhmm(f.minute));
    const w = (f.sec / 60 * 100).toFixed(2) + "%";
    if (N.run.style.width !== w) N.run.style.width = w;
    const stopped = pricesPaused(now) && !f.frozen;
    const has = !!L && L.index >= 0 && !stopped;
    put(N.leadK, has ? L.label : feedState === "down" ? "Prices paused" : feedState === "connecting" ? "Reading Hyperliquid" : "");
    put(N.leadCoin, has ? L.coin : "");
    put(N.leadVal, has ? fmt.times(L.reading) : "");
    cls(N.lead, "mark", has && L.marked);

    const t = nextRace();
    for (const n of N.next) put(n, hhmm(t));
    put(N.offIn, fmt.mmss(Math.min(59.99, left)));

    // whose runners are in the race on screen, and in the next one
    if (!f.frozen) {
      const r = T.myRecording().sort((a, b) => a - b);
      if (!sameArr(r, racing)) racing = r;
    }
    const nextLocked = REAL ? (S.chain.mineOpen || []).map((v, i) => (v > 0n ? i : -1)).filter((i) => i >= 0) : T.lockedNext().sort((a, b) => a - b);
    if (!sameArr(nextLocked, lockedArr)) { lockedArr = nextLocked; renderPool(); }
    const racingSet = new Set(racing), lockedSet = new Set(lockedArr);

    // the card: readings move, rows do not
    for (const r of rows) {
      const s = f.series[r.i];
      if (!s) continue;
      const v = has && L.frozen && L.index === r.i ? L.reading : s.last;
      put(r.val, fmt.signed(v));
      const nd = "scaleX(" + clamp(v / 3, -1, 1).toFixed(3) + ")";
      if (r.needle !== nd) { r.needle = nd; r.bar.style.transform = nd; }
      const lead = has && L.marked && L.index === r.i;
      const pick = pickSet.has(r.i), next = lockedSet.has(r.i), race = racingSet.has(r.i);
      const key = (lead ? "l" : "") + (pick ? "p" : "") + (next ? "n" : "") + (race ? "r" : "");
      if (key !== r.state) {
        r.state = key;
        cls(r.row, "is-lead", lead); cls(r.row, "is-pick", pick); cls(r.row, "is-next", next); cls(r.row, "is-racing", race);
        // practice has no Pool column to carry "locked", so the line under the name says it
        put(r.st, race ? "racing ·" : next && !REAL ? "locked ·" : "usual");
      }
    }

    if (trows.length) renderOrder(f, L, now);

    // the call at the close: winner and margin, held with the finished race
    const said = f.frozen ? T.call() : null;
    if (said) put(N.call, said.text);
    cls(N.under, "is-call", !!said);

    const paused = pricesPaused(now);
    if (paused !== wasPaused) { wasPaused = paused; renderPool(); }
    renderAction();
    // Form comes from Hyperliquid's candles, not from the chain: draw it as the history arrives, whether or not
    // the results have loaded. Nothing is written unless a stick changes.
    if (now - formAt > 2000) { formAt = now; renderForm(); }
  }

  // ---------------------------------------------------------------- the race ends
  T.on("minute", (m) => {
    const held = racing.slice();
    renderSlip();
    setTimeout(renderForm, 10000); // the closing candle can arrive a few seconds late
    if (m.winner < 0 || !held.length) { tick(); return; }
    const at = hhmm(m.t);
    const mine = held.length > 1 ? "Your runners " + joinCoins(held) : "Your runner " + joinCoins(held);
    if (REAL) {
      // With money on it the race goes to the best placed runner that somebody backed.
      const L = T.leader();
      const ahead = L && L.frozen && L.pool === "backed" && L.index >= 0 ? L : null;
      if (ahead && held.includes(ahead.index)) say(ahead.coin + " was ahead at the close of the " + at + " and you backed it. The contract settles it from the keeper's prices", "");
      else if (ahead) say(ahead.coin + " was ahead at the close of the " + at + ". " + mine + (held.length > 1 ? " were" : " was") + " behind it", "");
    } else if (held.includes(m.winner)) say(m.coin + " won the " + at + " race and you held it. A practice hit", "");
    else say(m.coin + " won the " + at + " race. " + mine + " did not", "");
    tick();
  });

  // ---------------------------------------------------------------- results
  // The picked runners sit in one row that scrolls sideways on a narrow screen. When some are off the edge the row
  // fades out there, so a pick cut by the edge reads as "there is more", not as a broken layout.
  function picksMore() { if (N.picks) cls(N.picks, "has-more", N.picks.scrollWidth - N.picks.clientWidth - N.picks.scrollLeft > 4); }
  if (N.picks) N.picks.addEventListener("scroll", picksMore, { passive: true });
  window.addEventListener("resize", picksMore);
  function td(text, className, k) { const c = el("td", className || "", text); if (k) c.dataset.k = k; return c; }
  function fieldOf(p, winner) {
    const box = el("span", "pl-field25");
    const at = new Array(25).fill(null);
    for (const q of p) at[q.index] = q.reading;
    for (let i = 0; i < 25; i++) {
      const v = at[i], s = el("i", v === null ? "x" : i === winner ? "w" : "");
      const h = v === null ? 2 : Math.max(2, Math.round(clamp(Math.abs(v) / 3, 0, 1) * 13));
      s.style.setProperty("--h", h + "px");
      s.style.setProperty("--t", (v !== null && v < 0 ? 14 : 14 - h) + "px");
      box.append(s);
    }
    return box;
  }
  function renderLog(list) {
    logLoaded = true;
    wins.clear();
    for (const r of list) if (!r.void && r.winner >= 0) wins.set(r.t, r.winner);
    N.logBody.textContent = "";
    if (!list.length) {
      N.logTable.hidden = true;
      N.logEmpty.hidden = false;
      put(N.logEmpty, REAL ? "No race has had a stake in the last four hours. A race appears here once it had a stake and its result is posted" : "No races recorded yet. The first result lands after " + hhmm(nextRace()) + " " + fmt.zone);
      renderForm();
      return;
    }
    N.logTable.hidden = false;
    N.logEmpty.hidden = true;
    // "Recomputed" is this browser's own check, which it can only make for recent races: no value, no column.
    cls(N.logTable, "no-check", REAL && !list.some((r) => r.check));
    for (const r of list) {
      const tr = el("tr");
      const won = r.you === "won" || r.you === "hit";
      if (won) tr.className = "is-lead";
      tr.dataset.t = hhmm(r.t);
      tr.dataset.you = r.you || "";
      const when = td(hhmm(r.t), "time c-time");
      if (REAL && Number.isInteger(r.round) && T.C.chain.id !== 31337) { const a = el("a", "c-race", hhmm(r.t)); a.href = "/race?r=" + r.round; a.title = "The page for this race"; when.textContent = ""; when.append(a); }
      tr.append(when);
      if (r.void) {
        // A cancelled race: no winner, every stake can be taken back.
        const c = td(r.alone ? "One player only, stake returned" : "Cancelled, stakes returned", "c-void"); c.colSpan = 6; tr.append(c);
        if (REAL) { const pot = td("", "num c-pot", "Pool"); money(pot, r.pot); tr.append(pot, td("", "c-check")); }
        tr.append(td(r.you ? "Refund" : "", "num c-you"));
        N.logBody.append(tr);
        continue;
      }
      const coin = el("td", "c-coin");
      coin.append(el("b", "", r.coin));
      if (r.jackpotPaid && r.jackpotPaid > 0n) coin.append(" ", el("span", "chip pl-jp", "Jackpot " + fmt.hype(r.jackpotPaid)));
      // The winner is the best placed runner somebody backed. When an unbacked runner moved more, say which.
      if (r.topCoin) coin.append(" ", el("span", "pl-sub2", r.topCoin + " moved more, nobody backed it"));
      tr.append(coin);
      tr.append(td(fmt.signed(r.move * 100, 3) + "%", "num c-move", "Moved"));
      tr.append(td(fmt.pct(r.usual), "num c-usual", "against a usual"));
      tr.append(td(fmt.times((r.move >= 0 ? 1 : -1) * r.reading), "num c-read"));
      // The last quarter of an hour is worked out from this page's own candles. Older races are asked for.
      const p = T.placings(r.t) || (REAL && r.round !== undefined ? T.fieldOfRound(r.round) : null);
      const fin = el("td", "c-fin pl-fin");
      // Practice: the winner is first of all 25, so the two behind it are given. With money on the race the
      // winner is the best placed backed runner, so the first three of all 25 are given and the winner is bold.
      if (p) p.slice(REAL ? 0 : 1, 3).forEach((q, n) => {
        const s = el("span");
        s.append(el("span", "fig", String(n + (REAL ? 1 : 2))), " ", el(q.index === r.winner ? "b" : "span", "", q.coin), " ", el("span", "fig", fmt.signed(q.reading)));
        fin.append(s);
      });
      tr.append(fin);
      const field = el("td", "c-field"); field.setAttribute("aria-hidden", "true");
      if (p) field.append(fieldOf(p, r.winner));
      tr.append(field);
      if (REAL) {
        const pot = td("", "num c-pot", "Pool"); money(pot, r.pot); tr.append(pot);
        tr.append(td(r.check === "ok" ? "matches" : r.check === "differs" ? "differs" : "", "c-check", r.check ? "Recomputed:" : ""));
      }
      // "back" (older engine builds: "share"): your runner lost and part of the stake came back, the part the
      // winner's backers could not match. Not entered: the cell is left empty.
      const youText = { won: "Won", back: "Part returned", share: "Part returned", lost: "Lost", hit: "Hit", miss: "Miss" }[r.you] || "";
      const y = el("td", "num c-you");
      if (won) y.append(el("span", "pl-you-won", youText)); else y.textContent = youText;
      if (!r.you) y.setAttribute("aria-label", "Not entered");
      tr.append(y);
      N.logBody.append(tr);
    }
    renderForm();
  }
  T.on("log", renderLog);

  // ---------------------------------------------------------------- your table
  // Once tables are open (config "tables.bond"), a connected wallet sees which table it is at, or hosts.
  const TABLES_ON = REAL && C.tables && /^0x[0-9a-fA-F]{40}$/.test(C.tables.bond || "") && C.chain.id !== 31337;
  async function loadTable() {
    const row = document.getElementById("tableRow"), val = document.getElementById("tableAt"), k = document.getElementById("tableK");
    if (!row || !val) return;
    const me = S.account;
    row.hidden = true;
    if (!TABLES_ON || !me) return;
    try {
      const r = await fetch("/api/member?a=" + me);
      const j = r.ok ? await r.json() : null;
      if (S.account !== me || !j || !j.open) return;
      const t = (j.member && j.member.table) || j.hosts;
      if (!t) return;
      put(k, j.member ? "Your table" : "You host");
      const a = el("a", "", t.name); a.href = "/table?c=" + t.code;
      val.textContent = ""; val.append(a);
      row.hidden = false;
    } catch (e) { /* the row stays hidden */ }
  }
  T.on("account", loadTable);

  // ---------------------------------------------------------------- free practice
  // On the live site the racecard offers practice to a visitor with no HYPE yet (/play?practice=1: no wallet, no
  // money, picks scored in this browser). In practice reached that way, the line leads back to the live game.
  (() => {
    const n = document.getElementById("practiceLine");
    if (!n) return;
    const link = (text, href) => { const a = el("a", "", text); a.href = href; return a; };
    if (C.practiceByChoice) n.append("Free practice, scored in this browser against live prices. ", link("Play the live game for " + T.SYM, "/play"));
    else if (REAL && C.chain && C.chain.id === 99901 && !C.chain.test && !C.chain.rehearsal) n.append("No " + T.SYM + " on " + C.chain.name + " yet? ", link("Practice free, no wallet needed", "/play?practice=1"));
    else return;
    n.hidden = false;
  })();

  // ---------------------------------------------------------------- feature races
  // Config "feature.every" (minutes; 0 = none). The race whose minute falls on a multiple of it is a feature race:
  // the house wallet enters it first. The line says whether the race taking entries is one, or when the next one is.
  const FE = REAL && C.house && C.house.address && C.feature && Number(C.feature.every) > 0 ? Math.floor(Number(C.feature.every)) : 0;
  function renderFeature() {
    const n = document.getElementById("featLine");
    if (!n) return;
    if (!FE || !S.ready) { n.hidden = true; return; }
    const race = T.minuteOfRound(T.curRound());
    const mine = Math.round(race / 60000) % FE === 0;
    const next = Math.ceil(race / (FE * 60000)) * FE * 60000;
    n.textContent = "";
    if (mine) n.append("Feature race: the house wallet enters this one first, so there is a runner to beat");
    else n.append("Next feature race at ", el("span", "fig", hhmm(next)), " " + fmt.zone + ". The house wallet enters it first");
    n.hidden = false;
  }
  T.on("minute", renderFeature);
  T.on("ready", renderFeature);
  setInterval(renderFeature, 5000);

  // ---------------------------------------------------------------- your record
  // A connected wallet's record, from /api/player: the contract's own figures for the races this wallet entered.
  // No wallet, no races or no answer: nothing is shown.
  const REC = { row: document.getElementById("recRow"), val: document.getElementById("rec"), line: document.getElementById("recLine") };
  let recAt = 0, recFor = "";
  const figs = (node, parts) => { node.textContent = ""; for (const p of parts) node.append(Array.isArray(p) ? el("span", "fig", p[0]) : p); };
  function hideRecord() { if (REC.row) REC.row.hidden = true; if (REC.line) REC.line.hidden = true; }
  async function loadRecord(force) {
    if (!REC.row || !REC.val || !REC.line) return;
    const me = S.account;
    if (!REAL || !me || C.chain.id === 31337) { recFor = ""; hideRecord(); return; }
    if (!force && me === recFor && Date.now() - recAt < 20000) return;
    if (me !== recFor) hideRecord();
    recFor = me; recAt = Date.now();
    try {
      const r = await fetch("/api/player?a=" + me);
      const j = r.ok ? await r.json() : null;
      if (S.account !== me || !j || j.v !== 1) return;
      const run = j.won + j.part + j.lost;
      if (!j.finished && !j.waiting) { hideRecord(); return; }
      figs(REC.val, run ? [[String(j.won)], j.won === 1 ? " win in " : " wins in ", [String(run)], run === 1 ? " race" : " races"] : ["No race run yet"]);
      REC.row.hidden = false;
      const parts = [];
      if (run) parts.push([fmt.num3(BigInt(j.stakedRun))], " " + T.SYM + " staked on those, ", [fmt.num3(BigInt(j.backRun))], " " + T.SYM + " came back");
      if (j.refunded) parts.push((parts.length ? ". " : "") + plural(j.refunded, "race") + " cancelled and refunded");
      if (j.waiting) parts.push((parts.length ? ". " : "") + plural(j.waiting, "race") + " waiting for a result");
      if (j.counted < j.races) parts.push((parts.length ? ". " : "") + "Your latest " + j.counted + " races");
      figs(REC.line, parts);
      const page = el("a", "", "Every race on your record page");
      page.href = "/record?a=" + me;
      REC.line.append(parts.length ? ". " : "", page);
      REC.line.hidden = false;
    } catch (e) { /* the record stays as it was */ }
  }
  // Asked for when the wallet connects and when its own figures change (a race of its own gets a result, or it
  // collects), never on a timer: an idle page asks for nothing.
  let recKey = "", recTimer = 0;
  T.on("account", () => { recKey = ""; loadRecord(true); });
  T.on("chain", (ch) => {
    if (!S.account) return;
    const key = S.account + ":" + (ch.waiting || []).length + ":" + String(ch.owed);
    if (key === recKey) return;
    const first = !recKey;
    recKey = key;
    if (first) return; // the connect already asked
    clearTimeout(recTimer);
    recTimer = setTimeout(() => loadRecord(true), 2500);
  });
  T.on("field", () => { if (S.log) renderLog(S.log); });
  // In live mode this browser works each recent result out again from Hyperliquid's candles and says so.
  T.on("log", (list) => {
    if (!REAL) return;
    const checked = list.filter((r) => r.check), bad = list.filter((r) => r.check === "differs");
    N.logCheck.hidden = !checked.length;
    cls(N.logCheck, "is-bad", bad.length > 0);
    put(N.logCheck, bad.length
      ? "The result of the " + bad.map((r) => hhmm(r.t)).join(", ") + (bad.length > 1 ? " races does" : " race does") + " not match Hyperliquid's candles as read by this browser"
      : "This browser recomputed the last " + (checked.length > 1 ? checked.length + " results" : "result") + " from Hyperliquid's own candles. " + (checked.length > 1 ? "All match" : "It matches"));
  });

  // ---------------------------------------------------------------- win card
  // After a recent win (or a practice hit) one line says so and offers a picture of the result to save or
  // share. Every figure on it comes from the row in the results table.
  let winRow = null;
  function renderWin(list) {
    const r = list.find((x) => !x.void && (x.you === "won" || x.you === "hit"));
    if (!r || T.now() - r.t > 12 * 60000) { N.win.hidden = true; winRow = null; return; }
    winRow = r;
    N.win.hidden = false;
    put(N.winText, (r.you === "hit" ? "Practice hit: " : "Won: ") + r.coin + " in the " + hhmm(r.t) + " race" + (r.amount ? ", " + fmt.hype(r.amount) : ""));
  }
  T.on("log", renderWin);

  const signed = (x) => (x >= 0 ? "+" : "-") + Math.abs(x).toFixed(2);
  async function drawCard(r) {
    const W = 1200, Hh = 630, c = document.createElement("canvas");
    c.width = W; c.height = Hh;
    const g = c.getContext("2d");
    try { await document.fonts.ready; } catch (e) { /* draw with what is loaded */ }
    const css = getComputedStyle(document.documentElement);
    const v = (n, d) => (css.getPropertyValue(n) || d).trim() || d;
    const ground = v("--ground", "#03070d"), text = v("--text", "#eef5f7"), text2 = v("--text-2", "#9bb0b8"), accent = v("--accent", "#6fcde8");
    const sans = "'DM Sans', system-ui, sans-serif", mono = "'Geist Mono', ui-monospace, monospace";
    g.fillStyle = ground; g.fillRect(0, 0, W, Hh);
    g.strokeStyle = "rgba(255,255,255,.06)"; g.lineWidth = 1;
    for (let x = 80; x < W; x += 130) { g.beginPath(); g.moveTo(x + 0.5, 150); g.lineTo(x + 0.5, Hh - 110); g.stroke(); }
    g.strokeStyle = accent; g.lineWidth = 5; g.lineCap = "round";
    g.beginPath(); g.arc(104, 100, 24, Math.PI, 0); g.stroke();
    g.beginPath(); g.arc(104, 100, 11, Math.PI, 0); g.stroke();
    g.textBaseline = "alphabetic";
    g.fillStyle = text; g.font = "600 34px " + sans; g.fillText(C.name || "Tremor", 146, 102);
    g.fillStyle = text2; g.font = "400 26px " + sans; g.textAlign = "right";
    g.fillText(fmt.utc(r.t) + " UTC race", W - 80, 102); // a card is shared, so it carries UTC g.textAlign = "left";
    // The market and how far it moved against its own usual move.
    let size = 150;
    g.font = "600 " + size + "px " + sans;
    while (g.measureText(r.coin).width > 560 && size > 80) { size -= 10; g.font = "600 " + size + "px " + sans; }
    g.fillStyle = text; g.fillText(r.coin, 76, 320);
    const wCoin = g.measureText(r.coin).width;
    g.fillStyle = accent; g.font = "500 92px " + mono;
    g.fillText(signed((r.move >= 0 ? 1 : -1) * r.reading) + "x", 76 + wCoin + 40, 318);
    g.fillStyle = text2; g.font = "400 32px " + sans;
    g.fillText("Moved " + fmt.pct(Math.abs(r.move)) + " in one minute, " + r.reading.toFixed(2) + " times its usual move", 80, 392);
    g.fillStyle = text; g.font = "500 46px " + sans;
    const line = r.you === "hit" ? "Picked it in practice. No money was played"
      : r.amount ? "Paid " + fmt.hype(r.amount) + " from a " + fmt.hype(r.pot) + " pool"
      : "Won a " + fmt.hype(r.pot) + " pool";
    g.fillText(line, 80, 486);
    g.fillStyle = text2; g.font = "400 26px " + sans;
    g.fillText("25 Hyperliquid markets race for one minute" + (C.chain && C.chain.test ? " · test network, test HYPE" : "") + " · " + location.host, 80, Hh - 56);
    return c;
  }
  N.winCard.addEventListener("click", async () => {
    if (!winRow) return;
    const r = winRow, c = await drawCard(r);
    c.toBlob(async (blob) => {
      if (!blob) return;
      const name = "tremor-" + r.coin + "-" + hhmm(r.t).replace(":", "") + ".png";
      try {
        const file = new File([blob], name, { type: "image/png" });
        if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; }
      } catch (e) { if (e && e.name === "AbortError") return; }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }, "image/png");
  });
  window.__drawCard = drawCard; // for the screenshot test only

  // ---------------------------------------------------------------- failures
  T.on("fail", (where) => {
    if (where === "card") {
      cardFailed = true;
      setInterval(tick, 1000);
      N.tote.hidden = true; N.cardFail.hidden = false; N.sheetFig.hidden = true; N.under.hidden = true; N.tower.hidden = true;
      put(N.slipHint, "");
      for (const n of all(".pl-key")) n.hidden = true;
      put(N.leadK, "The runner list did not load");
      say("The runner list did not load", "bad");
      if (!logLoaded) { N.logTable.hidden = true; N.logEmpty.hidden = false; put(N.logEmpty, "Results appear once the runner list loads"); }
    } else if (where === "chain") {
      if (!chainFailed) { chainFailed = true; say("The chain is not answering. Figures will appear when it does", "bad"); renderPool(); }
    } else if (where === "log" && !logLoaded) {
      N.logTable.hidden = true; N.logEmpty.hidden = false;
      put(N.logEmpty, "The results did not load. Trying again in a few seconds");
    }
  });
  $("retry").addEventListener("click", () => location.reload());

  // ---------------------------------------------------------------- start
  T.on("ready", (card) => {
    buildCard(card);
    buildTower(card);
    renderChain();
    renderAction();
    tick();
  });
  T.on("card", (card) => {
    const had = document.activeElement && document.activeElement.closest && document.activeElement.closest(".pl-run");
    const at = had ? Number(had.dataset.i) : -1;
    buildCard(card);
    buildTower(card);
    if (at >= 0 && rows[at]) rows[at].box.focus();
  });
  T.on("tick", tick);

  buildCard(null);
  renderPicks();
  renderAction();
  sizeSlip();
  T.start();
})();
