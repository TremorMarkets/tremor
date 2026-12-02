// Home page, version 0.5. Reads the engine (core.js) and draws the recorder sheet (sheet.js).
// Every figure on the page is read live, comes from Tremor.state.terms or the config defaults, or is a replay
// figure from design/replay.md. Market names and anything from the chain are written with textContent only.
(() => {
  "use strict";
  const T = window.Tremor;
  if (!T) return;
  const S = T.state;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];
  const set = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };
  const setAll = (sel, text) => { for (const node of $$(sel)) set(node, text); };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const MINUS = "−";
  const clean = (n) => String(Math.round(n * 100) / 100);
  const num = (n) => Number(n).toLocaleString("en-US");
  const pct = (f, d = 3) => (f * 100).toFixed(d) + "%";
  const spct = (f, d = 3) => { const t = (Math.abs(f) * 100).toFixed(d); return (Number(t) === 0 ? "" : f < 0 ? MINUS : "+") + t + "%"; };
  const hhmmss = (ms) => (window.TremorTime ? window.TremorTime.hhmmss(ms) : new Date(ms).toISOString().slice(11, 19));
  const DEF = ((window.GRID_CONFIG || T.C || {}).defaults) || {};

  // Words in DM Sans, figures in Geist Mono. parts: a string is words, a one item array is a figure.
  function mix(node, parts) {
    if (!node) return;
    const text = parts.map((p) => (Array.isArray(p) ? p[0] : p)).join("");
    if (node.dataset.k === text) return; // the same words are not written twice, so a live region says them once
    node.dataset.k = text;
    node.replaceChildren(...parts.filter((p) => (Array.isArray(p) ? p[0] : p) !== "").map((p) => (Array.isArray(p) ? el("span", "fig", p[0]) : document.createTextNode(p))));
  }

  // With a contract live the first screen carries the warning on every size of screen (home.css).
  document.documentElement.classList.toggle("is-real", !!T.REAL);
  setAll("[data-sym]", T.SYM);

  // The minute open for entries now, the minute it races, and when the result is known.
  function round() {
    const pick = T.minuteOfRound(T.curRound() - 1);
    return { pick, race: pick + 60000, result: pick + 120000 };
  }

  // ---------------------------------------------------------------- 1. the sheet and its readout
  const R = {
    min: $("#r-min"), left: $("#r-left"), leftW: $("#r-left-w"), label: $("#r-label"), lead: $("#r-lead"),
    coin: $("#r-coin"), val: $("#r-val"), run: $("#r-run"), call: $("#r-call"), cMin: $("#c-min"), msg: $("#h-sheet-msg")
  };
  let callAt = 0; // the race the line under the readout speaks of

  // The call at the close, from the candles this page holds while the finished race stays on the sheet.
  function writeCall(said) {
    const cut = said.head.indexOf(said.at);
    const parts = cut < 0 ? [said.head] : [said.head.slice(0, cut), [said.at], said.head.slice(cut + said.at.length)];
    if (said.tail && said.margin !== null) parts.push(", " + said.how, [said.margin.toFixed(2)], " from " + said.from);
    mix(R.call, parts);
  }
  // The same line from the results, which are the authority: it replaces the call a few seconds after the close
  // and is what a visitor sees on first open.
  function callFromLog(rows) {
    const row = (rows || []).find((r) => !r.void && r.coin);
    if (!row || row.t < callAt) return;
    callAt = row.t;
    const parts = ["The ", [T.fmt.hhmm(row.t)], " race went to " + row.coin];
    if (!T.REAL && row.second) parts.push(", won by ", [(row.reading - row.second.reading).toFixed(2)], " from " + row.second.coin);
    if (T.REAL && row.topCoin) parts.push(". " + row.topCoin + " moved more, nobody backed it");
    mix(R.call, parts);
  }

  let stepKey = 0;
  function tickSteps(r) {
    if (r.pick === stepKey) return;
    stepKey = r.pick;
    set($("#st-a"), hhmmss(r.pick)); set($("#st-b"), hhmmss(r.pick + 54000));
    set($("#st-c"), hhmmss(r.race)); set($("#st-d"), hhmmss(r.race + 59000));
    set($("#st-e"), hhmmss(r.result));
  }

  // The first screen's dome is a gauge of the minute. It fills as the minute runs, and when the minute turns over
  // (a race has just started) one wave leaves the centre. The two class names only exist so the same animation can
  // be started again without a reflow.
  const G = { arc: document.getElementById("sc-gauge"), svg: document.querySelector(".h-scene svg"), last: -1, flip: false, len: 0 };
  if (G.arc) G.len = Number(G.arc.getAttribute("stroke-dasharray")) || 0;
  function tickScene(left) {
    if (!G.arc || !G.len) return;
    if (G.last >= 0 && left > G.last + 1) {
      G.arc.style.transition = "none"; G.arc.style.strokeDashoffset = String(G.len);
      void G.arc.getBoundingClientRect(); G.arc.style.transition = "";
      G.flip = !G.flip;
      G.svg.classList.remove("go-a", "go-b"); G.svg.classList.add(G.flip ? "go-a" : "go-b");
    }
    G.last = left;
    // aim at where the minute will be a second from now, so the line arrives as the second does
    const p = Math.max(0, Math.min(1, (61 - left) / 60));
    G.arc.style.strokeDashoffset = (G.len * (1 - p)).toFixed(1);
  }

  let beat = 0;
  function tickHero() {
    const leftNow = T.secondsLeft();
    setAll("[data-left]", T.fmt.mmss(leftNow));
    tickScene(leftNow);
    const r = round();
    set(R.cMin, T.fmt.hhmm(r.race));
    tickSteps(r);
    const L = T.leader ? T.leader() : null;
    if (!L) { set(R.min, T.fmt.hhmm(r.pick)); return; }
    set(R.min, T.fmt.hhmm(L.minute));
    set(R.left, L.frozen ? "" : T.fmt.mmss(L.left));
    set(R.leftW, L.frozen ? "finished" : "left");
    R.run.style.width = ((L.sec / 60) * 100).toFixed(2) + "%";
    // A state is said in words, and only when it is not the normal one.
    const paused = S.feed === "down" && !L.frozen;
    const has = L.index >= 0 && !paused;
    set(R.label, paused ? "Prices paused, reconnecting" : has ? L.label : "");
    set(R.coin, has ? L.coin : "");
    set(R.val, has ? T.fmt.times(L.reading) : "");
    R.lead.className = has && L.marked ? "mark" : "";
    R.lead.hidden = !has;
    const said = T.call ? T.call() : null;
    if (said) { callAt = L.minute; writeCall(said); }
    if (++beat % 8 === 0) renderEq(); // a late candle can still correct the last race for a few seconds
  }

  // ---------------------------------------------------------------- 3. the handicap, worked on the last race
  function barRow(label, cls) {
    const tr = el("tr", cls || "");
    const th = el("th", "", label); th.scope = "row";
    const mid = el("td"), track = el("span", "h-track"), bar = el("i");
    track.setAttribute("aria-hidden", "true");
    track.append(bar); mid.append(track);
    const val = el("td", "num");
    tr.append(th, mid, val);
    return { tr, th, bar, val };
  }

  let pair = null; // [quietest, wildest] runner on the card
  const pairRows = { raw: [], rel: [] };
  function buildPair(card) {
    const idx = card.caps.map((c, i) => i).filter((i) => card.caps[i] > 0).sort((a, b) => card.caps[a] - card.caps[b]);
    if (idx.length < 2) return;
    pair = [idx[0], idx[idx.length - 1]];
    // the card in force: the quietest five and the wildest five, on one scale
    const top = card.caps[pair[1]];
    const five = (list) => list.map((i) => { const row = barRow(card.coins[i]); row.bar.style.width = ((card.caps[i] / top) * 100).toFixed(1) + "%"; row.val.textContent = pct(card.caps[i]); return row.tr; });
    $("#h-card-lo").tBodies[0].replaceChildren(...five(idx.slice(0, 5)));
    $("#h-card-hi").tBodies[0].replaceChildren(...five(idx.slice(-5).reverse()));
    $("#h-usual").hidden = false;
    for (const [id, key] of [["#h-pair-raw", "raw"], ["#h-pair-rel", "rel"]]) {
      pairRows[key] = pair.map((i) => barRow(card.coins[i]));
      $(id).tBodies[0].replaceChildren(...pairRows[key].map((x) => x.tr));
    }
    pair.forEach((i, k) => {
      set($('[data-eq="n' + k + '"]'), card.coins[i]);
      set($('[data-eq="u' + k + '"]'), pct(card.caps[i]));
    });
    renderEq();
  }
  // The newest finished minute this page holds candles for.
  function lastScored() {
    if (!S.card || !S.minute) return 0;
    if (!T.REAL && S.log.length && !S.log[0].void) return S.log[0].t; // in step with the results below
    for (let k = 1; k <= 14; k++) { const t = S.minute - k * 60000; if (T.placings(t)) return t; }
    return 0;
  }
  function renderEq() {
    if (!pair || !S.card) return;
    const t = lastScored();
    if (!t) return;
    const rd = pair.map((i) => T.reading(S.card.coins[i], t) || 0);
    const mv = pair.map((i, k) => rd[k] * S.card.caps[i]);
    const maxMv = Math.max(Math.abs(mv[0]), Math.abs(mv[1]), 1e-12), maxRd = Math.max(Math.abs(rd[0]), Math.abs(rd[1]), 1e-12);
    mix($("#eq-cap"), ["The ", [T.fmt.hhmm(t)], " race, worked for the quietest and the wildest runner on today's card"]);
    pair.forEach((i, k) => {
      set($('[data-eq="m' + k + '"]'), spct(mv[k]));
      set($('[data-eq="r' + k + '"]'), T.fmt.times(rd[k]));
      const a = pairRows.raw[k], b = pairRows.rel[k];
      if (!a || !b) return;
      a.bar.style.width = ((Math.abs(mv[k]) / maxMv) * 100).toFixed(1) + "%";
      set(a.val, pct(Math.abs(mv[k])));
      b.bar.style.width = ((Math.abs(rd[k]) / maxRd) * 100).toFixed(1) + "%";
      set(b.val, Math.abs(rd[k]).toFixed(2) + "×");
    });
  }

  // ---------------------------------------------------------------- 3b. replay bars (design/replay.md, unchanged)
  const RAW = [["XTEN", 56.8], ["CASHCAT", 12.5], ["WLFI", 8.3], ["TRUMP", 7.2], ["LIT", 5.3], ["VVV", 3.3], ["ZEC", 1.7], ["PONS", 1.4], ["SKY", 1.1], ["PUMP", 0.8], ["HYPE", 0.6], ["ENA", 0.3], ["XMR", 0.3], ["ZRO", 0.3], ["NEAR", 0.3],
    ["BTC", 0], ["ETH", 0], ["SOL", 0], ["XRP", 0], ["kPEPE", 0], ["AAVE", 0], ["UNI", 0], ["LINK", 0], ["DOGE", 0], ["SUI", 0]];
  const HC = [["XTEN", 21.9], ["TRUMP", 13.1], ["LIT", 12.8], ["VVV", 7.2], ["SUI", 5.6], ["WLFI", 4.2], ["ZRO", 3.9], ["LINK", 3.6], ["PUMP", 2.8], ["SKY", 2.5], ["DOGE", 2.5], ["CASHCAT", 2.5], ["UNI", 2.2],
    ["AAVE", 2.2], ["XMR", 1.9], ["ZEC", 1.9], ["BTC", 1.7], ["ETH", 1.7], ["HYPE", 1.7], ["XRP", 1.1], ["NEAR", 0.8], ["kPEPE", 0.8], ["ENA", 0.6], ["SOL", 0.6], ["PONS", 0.3]];
  function drawBars(id, data) {
    const table = $(id), max = 60; // both charts on one scale, 0 to 60%
    const rows = data.map(([coin, v], i) => {
      const row = barRow(coin, (coin === "XTEN" ? "is-top " : "") + (i >= 5 ? "h-rest" : ""));
      if (v > 0) { row.bar.style.width = ((v / max) * 100).toFixed(1) + "%"; row.val.textContent = v.toFixed(1) + "%"; }
      else { row.bar.remove(); row.val.textContent = "never won"; row.val.classList.add("h-none"); }
      return row.tr;
    });
    table.tBodies[0].replaceChildren(...rows);
  }
  for (const btn of $$(".h-more")) {
    btn.addEventListener("click", () => {
      const table = document.getElementById(btn.getAttribute("aria-controls"));
      const open = table.classList.toggle("is-open");
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      btn.textContent = open ? "Show the top five" : "Show all 25 markets";
    });
  }

  // ---------------------------------------------------------------- 4. where the stakes go
  // Everything here is a share of what the winning runner's backers take from the other runners, in percent
  // (the engine's rule, see Tremor.tote in core.js: at most what is staked on the winner from each other runner,
  // the fee out of what is taken, the rest of a losing stake back to its backers). The fee can split three ways:
  // a jackpot's share first, which is 0 while the jackpot is off, then the burn fund divides the rest by its
  // burnBps between itself and the project. As built the whole fee stays in the burn fund, so the picture has two
  // rows: a branch is drawn only when the terms give it something.
  function terms() {
    const t = S.terms;
    const b = S.chain && S.chain.burn;
    const burnBps = b && Number.isFinite(b.bps) ? b.bps : Number.isFinite(DEF.burnBps) ? DEF.burnBps : 10000;
    const fee = t.feeBps / 100;
    const jack = fee * t.jackpotShareBps / 10000;
    const rest = fee - jack;
    const burn = rest * burnBps / 10000;
    return {
      fee, jack, burn, proj: rest - burn, win: 100 - fee, share: t.jackpotShareBps / 100, burnShare: burnBps / 100,
      odds: t.jackpotOdds, mult: t.jackpotMult, winMult: t.winMult, maxPot: t.maxPot, minStake: t.minStake, fromChain: t.fromChain
    };
  }
  let flowKey = "";
  function drawFlow() {
    const host = $("#h-flow"), m = terms();
    const key = [m.win, m.jack, m.burn, m.proj, m.share].join(":");
    if (!host || key === flowKey) return;
    flowKey = key;
    const split = m.proj > 0; // only if a deployed burn fund says so
    const rows = [["The winners", m.win, "What they take less the " + clean(m.fee) + "% fee, on top of their own stakes"]];
    if (m.jack > 0) rows.push(["The jackpot", m.jack, clean(m.share) + "% of the fee"]);
    rows.push(["The burn fund", m.burn, split ? clean(m.burnShare) + "% of the rest of the fee" : m.jack > 0 ? "The rest of the fee" : "The whole " + clean(m.fee) + "% fee"]);
    if (split) rows.push(["The project", m.proj, "What is left of the fee"]);
    host.replaceChildren(...rows.map(([name, v, how]) => {
      const li = el("li");
      const track = el("span", "h-track");
      track.setAttribute("aria-hidden", "true");
      if (v > 0) { const bar = el("i"); bar.style.width = Math.min(100, v).toFixed(1) + "%"; track.append(bar); }
      li.append(el("span", "h-flow-n", name), el("b", "h-flow-v fig", clean(v)), track, el("span", "h-flow-s", how));
      return li;
    }));
    // What the picture leaves out, in words: stakes nobody could match, and who gets no share.
    const none = [];
    if (!split) none.push("the project");
    if (!(m.jack > 0)) none.push("a jackpot");
    set($("#h-flow-back"), "Stakes that nobody could match are not in this picture. They go back to the players who staked them, with no fee" + (none.length ? ". Nothing goes to " + none.join(" or ") : ""));
  }
  function fillTerms() {
    const m = terms();
    setAll('[data-t="fee"]', clean(m.fee) + "%");
    setAll('[data-t="win"]', clean(m.win));
    setAll('[data-t="share"]', clean(m.share) + "%");
    setAll('[data-t="odds"]', num(m.odds));
    setAll('[data-t="mult"]', num(m.mult));
    setAll('[data-t="jmax"]', clean(m.mult * m.fee / 100));
    setAll('[data-t="winmult"]', num(m.winMult));
    setAll('[data-t="winmax"]', clean(1 + m.winMult * (100 - m.fee) / 100)); // the stake back, plus at most winMult stakes less the fee
    setAll('[data-t="others"]', String((S.card ? S.card.coins.length : 25) - 1)); // the runners a winner can take from
    // A jackpot is spoken of only as these terms have it: paying (a multiple), fed and not paying (a share of the
    // fee and no multiple), or off (neither). At launch it is off, and nothing on the page shows a jackpot figure.
    const jack = m.mult > 0 ? "on" : m.share > 0 ? "fed" : "off";
    for (const node of $$("[data-jack]")) node.hidden = node.dataset.jack !== jack;
    setAll('[data-t="burn"]', clean(m.burn) + "%");
    setAll('[data-t="burn-n"]', clean(m.burn));
    // Stake limits are BigInt wei once a contract is read. Before that the config default stands.
    try {
      if (m.maxPot) setAll('[data-t="maxpot"]', T.fmt.hype(m.maxPot));
      else if (DEF.maxPot) setAll('[data-t="maxpot"]', DEF.maxPot + " " + T.SYM);
      if (m.minStake) setAll('[data-t="min"]', T.fmt.hype(m.minStake));
    } catch (e) { /* keep the words already on the page */ }
    set($("#h-flow-cap"), m.fromChain ? "Terms read from the contract" : "Terms as built in the contract. Nothing is deployed for the public yet");
  }

  // ---------------------------------------------------------------- 5. the burn fund
  // Live mode only: the engine reads the burn fund and hands it over in the chain event. Until then the page says
  // in words that nothing is deployed.
  const BF = { v: $("#b-reserve"), s: $("#b-reserve-s"), token: $("#b-token"), tokenS: $("#b-token-s") };
  function hype(wei) {
    try { return T.fmt.hype(wei); } catch (e) { return (Number(wei / 1000000000000n) / 1e6).toFixed(3) + " " + T.SYM; }
  }
  function renderBurn(b) {
    if (!BF.v) return;
    const has = !!b && b.reserve !== null && b.reserve !== undefined;
    BF.v.classList.toggle("fig", has);
    if (has) {
      set(BF.v, hype(b.reserve));
      set(BF.s, "Read from the burn fund contract");
      if (b.hasToken) { set(BF.token, "Named"); set(BF.tokenS, "Named once by the owner. It can never be changed"); }
      return;
    }
    const waiting = T.REAL && !!(T.C && T.C.burn); // an address is configured and the first read has not come back
    set(BF.v, waiting ? "-" : "Not public yet");
    set(BF.s, waiting ? "Reading the burn fund contract" : "Anyone can read it on chain once the public contract is deployed");
  }

  // ---------------------------------------------------------------- 6. recent results
  const RES = { body: $("#h-res-body"), head: $("#h-res-head") };
  const COLS = T.REAL ? 6 : 7;
  function resMsg(text, retry) {
    const tr = el("tr", "h-msg"), td = el("td", "", text);
    td.colSpan = COLS;
    if (retry) { const b = el("button", "btn ghost sm", "Retry"); b.type = "button"; b.addEventListener("click", () => location.reload()); td.append(b); }
    tr.append(td);
    RES.body.replaceChildren(tr);
  }
  // One race on one line: a tick for each runner, level at the left. The accent marks the winner.
  function strip(t, winner) {
    const td = el("td", "from-720 h-fin");
    const p = T.placings(t);
    if (!p || !(p[0].abs > 0)) return td;
    const s = el("span", "h-strip");
    s.setAttribute("aria-hidden", "true");
    for (const row of p) {
      const i = el("i", row.index === winner ? "h-won" : row === p[0] ? "h-top" : "");
      i.style.left = ((row.abs / p[0].abs) * 100).toFixed(2) + "%";
      if (row.index === winner) s.append(i); else s.prepend(i); // the winner is drawn last, on top
    }
    td.append(s);
    return td;
  }
  function renderResults(rows) {
    rows = (rows || []).slice(0, 10); // a cancelled race is a row too: no winner, the stakes went back
    if (!rows.length) {
      resMsg(T.REAL ? "No race has had a stake in the last four hours" : "No full race recorded yet. The first lands at " + T.fmt.hhmm(round().race) + " " + T.fmt.zone);
      return;
    }
    RES.body.replaceChildren(...rows.map((row) => {
      const tr = el("tr");
      const td = (cls, text) => { const c = el("td", cls, text); tr.append(c); return c; };
      const when = td("time", T.fmt.hhmm(row.t));
      if (T.REAL && Number.isInteger(row.round)) { const a = el("a", "h-race", T.fmt.hhmm(row.t)); a.href = "/race?r=" + row.round; a.title = "The page for this race"; when.textContent = ""; when.append(a); }
      if (row.void) {
        const c = td("h-void", row.alone ? "One player only, stake returned" : "Cancelled, stakes returned");
        c.colSpan = 2;
        td("num", row.pot !== undefined && row.pot !== null ? hype(row.pot) : "");
        td("from-720 h-gap"); td("from-720 h-fin");
        return tr;
      }
      const win = td("h-win");
      win.append(el("b", "", row.coin));
      const signed = row.usual ? row.move / row.usual : 0;
      td("num", T.fmt.times(signed));
      if (T.REAL) {
        // With players the winner is the best runner somebody backed. When an unbacked market moved more, say which.
        const notes = [];
        if (row.topCoin) notes.push(row.topCoin + " moved more, nobody backed it");
        if (row.jackpotPaid && row.jackpotPaid > 0n) notes.push("Jackpot paid " + hype(row.jackpotPaid));
        if (notes.length) win.append(el("span", "h-then", notes.join(". ")));
        td("num", row.pot !== undefined && row.pot !== null ? hype(row.pot) : "");
        td("from-720 h-gap", row.check === "ok" ? "Matches Hyperliquid" : row.check === "differs" ? "Differs from Hyperliquid" : "");
      } else {
        const p = (T.placings(row.t) || []).filter((x) => x.index !== row.winner).slice(0, 2);
        if (p.length) win.append(el("span", "h-then h-phone", "then " + p.map((x) => x.coin).join(", ")));
        td("num", row.second ? (row.reading - row.second.reading).toFixed(2) : "");
        for (let k = 0; k < 2; k++) {
          const c = td("from-720 h-place" + (k === 0 ? " h-gap" : ""));
          if (p[k]) c.append(el("b", "", p[k].coin), el("span", "fig", T.fmt.times(p[k].reading)));
        }
      }
      tr.append(strip(row.t, row.winner));
      return tr;
    }));
  }

  // ---------------------------------------------------------------- 6b. live figures band
  // Read from Tremor.state.stats when the engine provides it. Unknown is a dash, zero stays zero, and with no
  // contract configured the band is not shown at all.
  const LV = { sec: $("#live"), staked: $("#lv-staked"), races: $("#lv-races"), racesS: $("#lv-races-s"), fees: $("#lv-fees"), burn: $("#lv-burn"), link: $("#lv-burn-link"), keeper: $("#lv-keeper") };
  const known = (v) => v !== null && v !== undefined;
  function amount(node, wei) {
    if (!known(wei)) { mix(node, ["-"]); return; }
    let t;
    try { t = T.fmt.num3(wei); } catch (e) { t = "-"; }
    if (t === "-") { mix(node, ["-"]); return; }
    if (node.dataset.k === t + "|") return;
    node.dataset.k = t + "|";
    node.replaceChildren(document.createTextNode(t), el("span", "u", " " + T.SYM));
  }
  function count(node, n) { mix(node, [known(n) && Number.isFinite(Number(n)) ? [String(n)] : "-"]); }
  function renderLive() {
    if (!LV.sec) return;
    const on = !!(T.REAL && T.C && T.C.grid);
    LV.sec.hidden = !on;
    if (!on) return;
    const st = S.stats || {}, day = st.day || {}, burn = st.burn || (S.chain && S.chain.burn) || {}, keeper = st.keeper || {};
    // The four figures are shown once a day's stakes pass a set amount (config.js "figuresFrom", 1 HYPE unless it says
    // otherwise): a row of near-zero figures on a new game says only that it is new. The keeper's timing always shows,
    // and the figures themselves stay public at /api/stats.
    const gridBox = LV.sec.querySelector(".h-live-grid");
    let enough = false;
    try { enough = known(day.staked) && BigInt(day.staked) >= BigInt(Math.round(Number((T.C && T.C.figuresFrom) || 1) * 1e6)) * 10n ** 12n; } catch (e) { enough = false; }
    if (gridBox) gridBox.hidden = !enough;
    amount(LV.staked, day.staked);
    count(LV.races, day.races);
    const bits = [];
    if (known(day.settled)) bits.push(day.settled + " settled");
    if (known(day.cancelled)) bits.push(day.cancelled + " cancelled, stakes returned");
    set(LV.racesS, bits.join(", "));
    amount(LV.fees, day.fees);
    amount(LV.burn, known(burn.reserve) ? burn.reserve : null);
    const base = T.C && T.C.chain && T.C.chain.explorer, addr = T.C && T.C.burn;
    if (base && addr) { LV.link.href = base.replace(/\/+$/, "") + "/address/" + addr; set(LV.link, "On the explorer"); }
    const lag = known(keeper.lagSeconds) ? Math.round(Number(keeper.lagSeconds)) : null;
    const timed = lag !== null && Number.isFinite(lag) && lag >= 0;
    if (timed) mix(LV.keeper, ["Last result posted ", [String(lag)], lag === 1 ? " second after the race" : " seconds after the race"]);
    else mix(LV.keeper, ["Last result posted: -"]);
    // With the figures held back and no timing to give either, the band has nothing to say and is left out.
    LV.sec.hidden = !enough && !timed;
  }
  T.on("stats", renderLive);
  T.on("chain", renderLive);

  // ---------------------------------------------------------------- 7. check any result yourself
  const CK = { copy: $("#ck-copy"), body: $("#ck-body"), note: $("#ck-note"), sec: $("#check") };
  let curl = "", lastRows = null, ckSeen = false;
  // The section does the request it prints: once it is on screen, the finished candle of the newest winner is
  // asked for again, one request a race, and the figures shown are the ones in that reply.
  const asked = new Map(); // "coin:minute" -> [open, close] | "asked" | "failed"
  async function ask(coin, t) {
    const key = coin + ":" + t;
    if (asked.has(key)) return;
    asked.set(key, "asked");
    if (asked.size > 12) asked.delete(asked.keys().next().value);
    let got = "failed";
    try {
      const r = await fetch(T.C.hlApi, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval: "1m", startTime: t, endTime: t + 59999 } }) });
      const k = r.ok ? ((await r.json()) || []).find((x) => x.t === t) : null;
      if (k && Number(k.o) > 0) got = [Number(k.o), Number(k.c), String(k.o), String(k.c)]; // the prices as sent, too
    } catch (e) { /* the candle the page already holds stays on show */ }
    asked.set(key, got);
    renderCheck(lastRows);
  }
  if (CK.sec && "IntersectionObserver" in window) {
    new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { ckSeen = true; renderCheck(lastRows); } }, { rootMargin: "200px" }).observe(CK.sec);
  }
  function renderCheck(rows) {
    lastRows = rows;
    const row = (rows || []).find((r) => !r.void && r.coin);
    if (!row || !S.card) return;
    if (ckSeen) ask(row.coin, row.t);
    const reply = asked.get(row.coin + ":" + row.t);
    const k = Array.isArray(reply) ? reply : S.hist.get(row.coin) && S.hist.get(row.coin).get(row.t);
    if (!k || !k[0] || !row.usual) return; // older than the candles this page holds
    const c = (name) => $('[data-c="' + name + '"]');
    const move = (k[1] - k[0]) / k[0];
    // A page opened in the last seconds of a race can hold a close that is a moment old. Say so, and show the reply.
    const scored = row.move / row.usual, off = Array.isArray(reply) && Math.abs(move / row.usual - scored) >= 0.005;
    if (CK.note) { CK.note.hidden = !off; if (off) mix(CK.note, ["This page read the close a moment early and scored the race at ", [T.fmt.times(scored)], ". The figures above are from Hyperliquid's finished candle"]); }
    set(c("race"), T.fmt.utc(row.t) + " UTC"); // the worked check quotes the candle's own UTC minute
    set(c("coin"), row.coin);
    set(c("open"), k[2] || String(k[0]));
    set(c("close"), k[3] || String(k[1]));
    set(c("move"), spct(move, 4));
    set(c("usual"), pct(row.usual, 6)); // a usual move is a whole number of 1e-8, so six places of a percent is exact
    set(c("reading"), T.fmt.times(move / row.usual));
    if (T.REAL) {
      // An older race is outside this page's own recompute. The candle just fetched still says whether the posted
      // prices are Hyperliquid's: both sides as whole numbers of 1e-8, the way the keeper posts them.
      let chk = row.check;
      if (!chk && Array.isArray(reply) && typeof row.winOpen === "bigint" && row.winOpen > 0n) {
        const e8 = (s) => { s = String(s); if (!/^\d+(\.\d+)?$/.test(s)) return null; const [a, b = ""] = s.split("."); return BigInt(a) * 100000000n + BigInt((b + "00000000").slice(0, 8)); };
        const o = e8(reply[2]), cl = e8(reply[3]);
        if (o !== null && cl !== null) chk = o === row.winOpen && cl === row.winClose ? "ok" : "differs";
      }
      set(c("extra"), chk === "ok" ? "Matches the prices the keeper posted" : chk === "differs" ? "Differs from the prices the keeper posted" : "Not compared yet");
    } else if (row.second) {
      mix(c("extra"), [row.second.coin + " ", [T.fmt.times(T.reading(row.second.coin, row.t))]]);
    }
    const body = '{"type":"candleSnapshot","req":{"coin":"' + row.coin + '","interval":"1m","startTime":' + row.t + ',"endTime":' + (row.t + 59999) + "}}";
    mix(CK.body, ['{ "type": "candleSnapshot", "req": { "coin": "' + row.coin + '", "interval": "1m", "startTime": ', [String(row.t)], ', "endTime": ', [String(row.t + 59999)], " } }"]);
    curl = "curl -s https://api.hyperliquid.xyz/info -H \"Content-Type: application/json\" -d '" + body + "'";
    if (CK.copy && navigator.clipboard && window.isSecureContext) CK.copy.hidden = false;
  }
  if (CK.copy) CK.copy.addEventListener("click", async () => {
    if (!curl) return;
    try { await navigator.clipboard.writeText(curl); set(CK.copy, "Copied"); } catch (e) { set(CK.copy, "Could not copy"); }
    setTimeout(() => set(CK.copy, "Copy as a curl command"), 1800);
  });

  // ---------------------------------------------------------------- start
  let sheet = null;
  T.on("ready", (card) => {
    if (T.sheet && !sheet) sheet = T.sheet($("#record"), { minutes: 5, picks: () => T.myRecording() });
    buildPair(card);
    fillTerms(); drawFlow();
  });
  T.on("card", buildPair);
  T.on("tick", tickHero);
  T.on("log", (rows) => { renderResults(rows); renderCheck(rows); callFromLog(rows); renderEq(); });
  T.on("fail", (where) => {
    if (where === "card") {
      R.msg.hidden = false;
      resMsg("The runner list did not load, so no race can be scored", true);
    } else if (where === "log") {
      resMsg("The results could not be read just now", true);
    }
  });
  const retry = $("[data-retry]");
  if (retry) retry.addEventListener("click", () => location.reload());

  T.on("chain", (c) => { renderBurn(c && c.burn); fillTerms(); drawFlow(); });

  // The file says where the contract is, for a reader without this script. With none configured, say that.
  if (!T.REAL) { const hc0 = $("#h-contract"); if (hc0) set(hc0, "not deployed for the public yet"); }
  // A live contract settles real races, so the words for the practice replay are swapped for the settled ones.
  if (T.REAL) {
    // The full address is long: let it break anywhere so it never pushes a phone screen sideways.
    const hc = $("#h-contract");
    if (hc) { set(hc, "deployed on " + T.C.chain.name + " at " + T.C.grid); hc.style.overflowWrap = "anywhere"; }
    const heads = [["Race", ""], ["Winner", ""], ["Reading", "num"], ["Pool", "num"], ["Checked", "from-720 h-gap"], ["All 25 at the close, level to the top mover", "from-720 h-fin-h"]];
    const tr = el("tr");
    for (const [text, cls] of heads) { const th = el("th", cls, text); th.scope = "col"; tr.append(th); }
    RES.head.replaceChildren(tr);
    $(".h-msg td", RES.body).colSpan = COLS;
    set($("#rc-cap"), "The last settled races, newest first");
    set($("#rc-lede"), "The last races with a stake, newest first, read from the contract. The winner is the best scoring runner that somebody backed. A race with one player only is cancelled and the stake returned");
    set($("#rc-note"), "A reading is the move divided by that market's usual move. Checked means this browser worked the result out again from Hyperliquid's own candles");
    set($("#ck-extra-l"), "Against the contract");
    set($("#ck-req-l"), "The one request that returns the winner's candle");
  }
  drawBars("#h-bars-raw", RAW);
  drawBars("#h-bars-hc", HC);
  renderBurn(S.chain && S.chain.burn);
  renderLive();
  fillTerms();
  drawFlow();
  tickHero();
  setInterval(tickHero, 1000);
  T.start();
})();
