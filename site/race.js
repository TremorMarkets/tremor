// The page for one race: /race?r=<round>. Everything comes from /api/race (the contract) and, for the check line,
// from Hyperliquid's own candles read by this browser. No wallet, no dependency on the game engine.
(() => {
  "use strict";
  const C = window.GRID_CONFIG || {};
  const SYM = (C.chain && C.chain.symbol) || "HYPE";
  const $ = (id) => document.getElementById(id);
  const MINUS = "−";
  const TIMES = "×";

  // ---- which race
  const fromPath = /^\/race\/(\d{1,9})\/?$/.exec(location.pathname);
  const qs = new URLSearchParams(location.search);
  const rawR = fromPath ? fromPath[1] : qs.get("r");
  const round = rawR !== null && /^\d{1,9}$/.test(rawR) ? Number(rawR) : null;

  // ---- formatting
  // The visitor's local time and its short zone name (shell.js). Link previews made on the server stay in UTC.
  const TT = window.TremorTime || { hhmm: (ms) => new Date(ms).toISOString().slice(11, 16), zone: "UTC" };
  const hhmm = (ms) => TT.hhmm(ms), ZONE = TT.zone;
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dayOf = (ms) => { const d = new Date(ms); return d.getDate() + " " + MONTHS[d.getMonth()] + " " + d.getFullYear(); };
  const hype = (wei) => {
    const v = Number(BigInt(wei)) / 1e18;
    if (v === 0) return "0 " + SYM;
    const s = v >= 1 ? v.toFixed(3) : v >= 0.001 ? v.toFixed(4) : v.toPrecision(2);
    return (s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s) + " " + SYM;
  };
  const sign = (x) => (x < 0 ? MINUS : "+");
  const pct = (x, signed) => (signed ? sign(x) : "") + Math.abs(x * 100).toFixed(Math.abs(x) < 0.0001 ? 4 : 3) + "%";
  const times = (x, neg) => (neg ? MINUS : "+") + x.toFixed(2) + TIMES;
  const mmss = (s) => Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
  const fig = (text) => el("span", "fig", text);
  function put(node, ...parts) { node.textContent = ""; for (const p of parts) node.append(p); }

  // ---- state
  let data = null, offset = 0, timer = null, checkedFor = null, ticker = null;
  const FINAL = new Set(["settled", "cancelled", "empty", "notfound"]);

  async function load() {
    try {
      const r = await fetch("/api/race?r=" + encodeURIComponent(rawR === null ? "" : rawR), { cache: "no-store" });
      if (!r.ok) throw new Error("status " + r.status);
      const d = await r.json();
      offset = (d.now || Date.now()) - Date.now();
      data = d;
      render(d);
    } catch (e) {
      if (!data) {
        $("rc-title").textContent = "The race could not be read";
        $("rc-lede").textContent = "The chain could not be reached just now. This page tries again every few seconds.";
        document.title = "A Tremor race · Tremor";
      }
    }
    clearTimeout(timer);
    if (!data || !FINAL.has(data.status)) timer = setTimeout(load, data ? 5000 : 8000);
  }

  // ---- the page
  function rows(show) {
    for (const row of $("rc-slip").querySelectorAll("[data-row]")) row.hidden = !show.includes(row.getAttribute("data-row"));
  }

  function render(d) {
    const coin = (i) => d.runners[i].coin;
    const t = d.raceAt ? hhmm(d.raceAt) : "";
    const slip = $("rc-slip");
    slip.hidden = true;
    $("field").hidden = true;
    $("rc-wait").hidden = true;
    clearInterval(ticker);
    try { who(d); } catch (e) { const w = $("who"); if (w) w.hidden = true; } // an extra: it never stops the page

    if (d.status === "notfound") {
      const known = d.round !== null && d.round !== undefined;
      put($("rc-title"), known ? "That race has not happened" : "No such race");
      put($("rc-lede"), known ? "Race " + d.round + " is not open yet. The latest race is number " + d.currentRound + "." : "A race link ends in a whole number, like /race?r=" + (d.currentRound || 100) + ".");
      document.title = (known ? "That race has not happened" : "No such race") + " · Tremor";
      setNext();
      return;
    }

    slip.hidden = false;
    put($("v-time"), fig(t + " " + ZONE), ", " + dayOf(d.raceAt));
    let title = "The " + t + " " + ZONE + " race", lede = "", show = ["time", "pool", "tx"];

    if (d.status === "settled") {
      const w = d.runners[d.winner], o = w.open !== null ? Number(w.open) : null, c = w.close !== null ? Number(w.close) : null;
      const move = o ? (c - o) / o : null;
      title = coin(d.winner) + " won the " + t + " race";
      document.title = coin(d.winner) + " won the " + t + " " + ZONE + " race · Tremor";
      lede = w.reading !== null
        ? coin(d.winner) + " moved " + pct(move, true) + " in the minute, " + w.reading.toFixed(2) + " times its usual move, the best reading among the runners somebody backed."
        : coin(d.winner) + " had the best reading among the runners somebody backed.";
      show = ["time", "winner", "margin", "top", "pool", "returned", "fee", "check", "tx"];
      if (BigInt(d.jackpotPaid || "0") > 0n) show.push("jackpot");

      const win = el("b", "", coin(d.winner));
      put($("v-winner"), win);
      if (w.reading !== null) {
        const m = el("span", "mark"); m.append(fig(times(w.reading, move < 0)));
        $("v-winner").append(" ", m, " ", el("span", "rc-sub-inline", "moved " + pct(move, true) + ", usual move " + pct(w.usual)));
      }
      if (d.second) {
        put($("v-margin"), fig(d.second.gap.toFixed(2) + TIMES), " ahead of " + coin(d.second.i) + ", the next best backed runner");
      } else put($("v-margin"), "No other runner was backed");
      if (d.top !== d.winner) {
        const x = d.runners[d.top];
        put($("v-top"), el("b", "", x.coin), ...(x.reading !== null ? [" ", fig(times(x.reading, x.move < 0)), ", nobody backed it"] : [", nobody backed it"]));
      } else $("v-top").textContent = "";
      $("v-top").closest("[data-row]").hidden = d.top === d.winner;
      if (d.top === d.winner) show = show.filter((k) => k !== "top");
      put($("v-pool"), fig(hype(d.pool)), " from " + d.players + " " + (d.players === 1 ? "player" : "players"));
      put($("v-returned"), "Each 1 " + SYM + " on " + coin(d.winner) + " returned ", fig(d.returnPerHype === null ? "-" : d.returnPerHype + " " + SYM));
      put($("v-fee"), fig(hype(d.fee)), d.feeBps ? ", " + (d.feeBps / 100) + "% of what the winning backers took from the other runners" : "");
      if (BigInt(d.jackpotPaid || "0") > 0n) put($("v-jackpot"), fig(hype(d.jackpotPaid)));
      put($("v-check"), el("span", "muted", "Checking against Hyperliquid's candles"));
      field(d, true);
      runCheck(d);
    } else if (d.status === "cancelled") {
      title = "The " + t + " race was cancelled";
      document.title = "The " + t + " " + ZONE + " race was cancelled · Tremor";
      lede = "The race was cancelled and every stake can be collected back.";
      show = ["time", "why", "pool", "tx"];
      put($("v-why"), d.cancel.text);
      put($("v-pool"), fig(hype(d.pool)), " from " + d.players + " " + (d.players === 1 ? "player" : "players") + ", all returned");
      field(d, false);
    } else if (d.status === "empty") {
      title = "Nobody entered the " + t + " race";
      document.title = "No entries in the " + t + " " + ZONE + " race · Tremor";
      lede = "No one backed a runner, so the race has no result.";
      show = ["time", "tx"];
    } else {
      const msg = {
        open: ["The " + t + " race is open", "Entries are open. The race is run over the minute that starts at " + t + " " + ZONE + " and the result is posted on chain after it. This page refreshes itself."],
        racing: ["The " + t + " race is running", "The minute is being raced. The result is posted on chain soon after it ends. This page refreshes itself."],
        waiting: ["The " + t + " race is waiting for its result", "The minute is over and the result is not posted yet. This page refreshes itself."],
        stuck: ["The " + t + " race has no result", "The result was not posted within an hour. Anyone can cancel the race on the contract, and every stake can then be collected."]
      }[d.status];
      title = msg[0]; lede = msg[1];
      document.title = msg[0] + " · Tremor";
      put($("v-pool"), fig(hype(d.pool)), d.players ? " from " + d.players + " " + (d.players === 1 ? "player" : "players") + " so far" : " so far");
      field(d, false);
      countdown(d);
    }

    put($("rc-title"), title);
    put($("rc-lede"), lede);
    rows(show);
    txRow(d);
    setNext();
    setMeta(d, title);
  }

  function countdown(d) {
    const w = $("rc-wait");
    const tick = () => {
      const now = (Date.now() + offset) / 1000;
      let text = "";
      if (d.status === "open") { const s = d.raceAt / 1000 - now; text = s > 0 ? "Entries close in " + mmss(s) : "Entries are closing"; }
      else if (d.status === "racing") { const s = d.resultAt / 1000 - now; text = s > 0 ? "The minute ends in " + mmss(s) : "The minute is over"; }
      w.textContent = text;
      w.hidden = !text;
    };
    tick();
    ticker = setInterval(tick, 1000);
  }

  function txRow(d) {
    const base = (C.chain && C.chain.explorer) || d.explorer || "";
    const dd = $("v-tx");
    dd.textContent = "";
    if (!base) { dd.textContent = "-"; return; }
    const root = base.replace(/\/+$/, "");
    const a = el("a", "link rc-link");
    a.target = "_blank"; a.rel = "noopener";
    if (d.tx && d.tx.hash) {
      a.href = root + "/tx/" + d.tx.hash;
      a.textContent = d.status === "cancelled" ? "The cancel transaction on the explorer" : "The settle transaction on the explorer";
    } else {
      a.href = root + "/address/" + d.contract;
      a.textContent = "The contract on the explorer";
    }
    dd.append(a);
  }

  function setNext() { const a = $("rc-next"); a.href = "/play"; }

  // The tags a crawler sees come from the server (api/race-page.js). These keep the tab title and the shared
  // link right for anyone who opens the page from the plain /race?r= address.
  function setMeta(d, title) {
    try {
      const url = location.origin + "/race?r=" + d.round;
      const link = document.querySelector('link[rel="canonical"]'); if (link) link.href = url;
    } catch (e) { /* the tags stay as they were */ }
  }

  // ---- the wallets: who is in the race, each linking to its record, with what came back once it is finished
  function who(d) {
    const sec = $("who");
    if (!sec) return;
    const list = Array.isArray(d.entrants) ? d.entrants : [];
    sec.hidden = !list.length;
    if (!list.length) return;
    const done = d.status === "settled" || d.status === "cancelled";
    const n3 = (wei) => (Number(BigInt(wei)) / 1e18).toFixed(3);
    $("who-title").textContent = done ? "Who was in it" : "Who is in it";
    $("who-note").textContent = (d.entrantsCount > list.length ? "The " + list.length + " biggest stakes of " + d.entrantsCount + " wallets. " : "")
      + "Each wallet links to its record. Amounts in " + SYM + (done ? "" : ". What comes back is known once the result is posted");
    $("who-back-h").hidden = !done;
    const body = $("who-body");
    body.textContent = "";
    for (const x of list) {
      const tr = el("tr");
      if (x.outcome === "won") tr.className = "is-lead";
      const w = el("td", "rc-name");
      const a = el("a", "fig", x.address.slice(0, 6) + "..." + x.address.slice(-4));
      a.href = "/record?a=" + x.address; a.title = x.address;
      w.append(a);
      if (x.house) w.append(el("span", "rc-under", "House wallet"));
      tr.append(w, el("td", "rc-name", x.runners.map((q) => q.coin).join(", ")));
      const s = el("td", "num"); s.append(fig(n3(x.staked))); tr.append(s);
      if (done) { const b = el("td", "num"); b.append(fig(n3(x.back || "0"))); tr.append(b); }
      body.append(tr);
    }
  }

  // ---- the runners
  function field(d, finished) {
    const ranked = d.runners.every((x) => x.rank);
    const head = $("field-head"), body = $("field-body");
    head.textContent = ""; body.textContent = "";
    $("field").hidden = false;
    document.querySelector(".rc-foot").hidden = !ranked;
    const th = (text, cls) => el("th", cls || "", text);
    const hr = el("tr");
    if (ranked) {
      hr.append(th("#", "rc-rank"), th("Runner"), th("Reading", "num"), th("Move", "num from-720"), th("Usual move", "num from-720"), th("Staked", "num"));
      $("field-note").textContent = "All 25 runners ranked by reading. Prices are the opening and closing prices the keeper posted in the settle transaction";
    } else {
      hr.append(th("Runner"), th("Usual move", "num"), th("Staked", "num"));
      $("field-note").textContent = d.status === "cancelled" ? "The runners on this race's card and what was staked on each. A cancelled race has no readings" : "The runners on this race's card and what is staked on each so far. Readings appear once the result is posted";
    }
    head.append(hr);
    const list = ranked ? [...d.runners].sort((a, b) => a.rank - b.rank) : d.runners;
    for (const x of list) {
      const tr = el("tr");
      const win = finished && x.i === d.winner;
      if (win) tr.className = "is-lead";
      const nameCell = el("td", "rc-name");
      nameCell.append(el(win ? "b" : "span", "", x.coin));
      if (win) nameCell.append(" ", el("span", "rc-tag", "Winner"));
      else if (finished && x.i === d.top) nameCell.append(" ", el("span", "rc-tag", "Top mover"));
      if (ranked) {
        tr.append(el("td", "fig rc-rank", String(x.rank)));
        if (x.reading !== null) nameCell.append(el("span", "rc-sub", pct(x.move, true) + ", usual " + pct(x.usual)));
        tr.append(nameCell);
        const rd = el("td", "num");
        if (win) { const m = el("span", "mark"); m.append(fig(times(x.reading, x.move < 0))); rd.append(m); } else rd.textContent = times(x.reading, x.move < 0);
        tr.append(rd, el("td", "num from-720", pct(x.move, true)), el("td", "num from-720", pct(x.usual)));
      } else {
        tr.append(nameCell, el("td", "num", pct(x.usual)));
      }
      tr.append(el("td", "num", x.backed ? hype(x.stake) : ""));
      body.append(tr);
    }
  }

  // ---- the check
  // This browser reads the finished minute from Hyperliquid for every runner that had a stake, scores each one with
  // the contract's own whole number arithmetic, and compares the winner and its prices with what the chain recorded.
  // If a candle cannot be read the line says so plainly and claims nothing.
  function e8(s) {
    s = String(s);
    if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("not a plain decimal");
    const [a, b = ""] = s.split(".");
    return BigInt(a) * 100000000n + BigInt((b + "00000000").slice(0, 8));
  }
  async function candle(coin, t) {
    const r = await fetch(C.hlApi, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "candleSnapshot", req: { coin, interval: "1m", startTime: t, endTime: t + 59999 } }) });
    if (!r.ok) throw new Error("hyperliquid " + r.status);
    const cs = await r.json();
    const k = Array.isArray(cs) && cs.find((c) => c.t === t);
    if (!k) throw new Error("no candle");
    return [e8(k.o), e8(k.c)];
  }
  async function runCheck(d) {
    if (checkedFor === d.round) return;
    checkedFor = d.round;
    const out = $("v-check");
    const backed = d.runners.filter((x) => x.backed);
    const got = new Map();
    const pull = async (x) => { try { got.set(x.i, await candle(x.coin, d.raceAt)); } catch (e) { /* tried again below */ } };
    await Promise.all(backed.map(pull));
    for (const x of backed) if (!got.has(x.i)) await pull(x);
    if (data && data.round !== d.round) return;
    if (backed.some((x) => !got.has(x.i))) {
      put(out, el("span", "muted", "Not checked here: Hyperliquid's candles could not be read just now"));
      return;
    }
    let best = -1n, w = -1;
    for (const x of backed) {
      const [o, c] = got.get(x.i);
      const cap = BigInt(x.cap);
      const s = o === 0n || cap === 0n ? 0n : ((c > o ? c - o : o - c) * 10n ** 26n) / o / cap;
      if (s > best) { best = s; w = x.i; }
    }
    const wk = got.get(d.winner), wr = d.runners[d.winner];
    const prices = !!wk && wr.open !== null && wk[0] === BigInt(wr.open) && wk[1] === BigInt(wr.close);
    const ok = w === d.winner && best > 0n && prices;
    const n = backed.length;
    put(out, el("b", "", ok ? "Matches" : "Differs"), ok
      ? ": this browser worked out the winner again from Hyperliquid's own candles for the " + n + (n === 1 ? " runner" : " runners") + " that had a stake"
      : ": this browser's reading of Hyperliquid's candles gives " + (w >= 0 ? d.runners[w].coin : "no winner") + (w === d.winner ? " with different prices" : "") + ", not what the chain recorded");
    if (!ok) out.classList.add("rc-bad"); else out.classList.remove("rc-bad");
  }

  // ---- copy link
  $("rc-copy").addEventListener("click", async () => {
    const url = location.origin + "/race?r=" + (data && data.round !== null && data.round !== undefined ? data.round : rawR || "");
    const say = $("rc-copied");
    try {
      await navigator.clipboard.writeText(url);
      say.textContent = "Link copied";
    } catch (e) {
      say.textContent = "Copy this link: " + url;
    }
    clearTimeout(say._t);
    say._t = setTimeout(() => { say.textContent = ""; }, 4000);
  });

  if (round === null) render({ status: "notfound", round: null, currentRound: null });
  else load();
})();
