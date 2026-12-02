// The page for one wallet's record: /record?a=<address>. Everything comes from /api/player, which reads the
// contract. No wallet is connected here and nothing can be staked from this page.
(() => {
  "use strict";
  const C = window.GRID_CONFIG || {};
  const SYM = (C.chain && C.chain.symbol) || "HYPE";
  const MINUS = "−";
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const fig = (text) => el("span", "fig", text);
  const put = (node, ...parts) => { node.textContent = ""; for (const p of parts) node.append(p); };
  const num = (wei) => (Number(BigInt(wei)) / 1e18).toFixed(3);
  const hype = (wei) => [fig(num(wei)), " " + SYM];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const TT = window.TremorTime || { hhmm: (ms) => new Date(ms).toISOString().slice(11, 16), zone: "UTC" };
  const when = (ms) => { const d = new Date(ms); return d.getDate() + " " + MONTHS[d.getMonth()] + ", " + TT.hhmm(ms); };
  const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");

  const a = new URLSearchParams(location.search).get("a") || "";
  const ok = /^0x[0-9a-fA-F]{40}$/.test(a);
  const house = ok && C.house && String(C.house.address || "").toLowerCase() === a.toLowerCase();
  const short = ok ? a.slice(0, 6) + "..." + a.slice(-4) : "";

  function fail(title, line) { put($("rd-title"), title); put($("rd-lede"), line); }
  if (!ok) { fail("No wallet to show", "A record page needs a wallet address. Connect a wallet on the racecard and open your record from there"); return; }

  put($("rd-title"), house ? "The house wallet's record" : "Record of " + short);
  document.title = (house ? "The house wallet's record" : "Record of " + short) + " · Tremor";

  const copy = $("rd-copy");
  copy.hidden = false;
  copy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(location.origin + "/record?a=" + a); put($("rd-copied"), "Link copied"); }
    catch (e) { put($("rd-copied"), "Copy the address bar to share this page"); }
  });

  async function load() {
    let j = null;
    try { const r = await fetch("/api/player?a=" + a); j = r.ok ? await r.json() : null; } catch (e) { j = null; }
    if (!j || j.v !== 1) { put($("rd-lede"), "The record could not be read just now. Try again in a moment"); return; }

    const run = j.won + j.part + j.lost;
    const lede = !j.races ? "This wallet has not entered a race"
      : (house ? "A wallet run by the project that takes the other side when a player would otherwise be alone. " : "")
        + plural(j.races, "race") + " entered" + (j.counted < j.races ? ", and the figures cover the latest " + j.counted : "") + ". Read from the contract, so anyone can check it";
    put($("rd-lede"), lede);

    const w = $("rd-wallet");
    const ex = C.chain && C.chain.explorer ? C.chain.explorer.replace(/\/$/, "") + "/address/" + a : "";
    if (ex) { const link = el("a", "fig", short); link.href = ex; link.target = "_blank"; link.rel = "noopener"; link.title = a; put(w, link); } else put(w, fig(short));
    put($("rd-run"), fig(String(run)));
    put($("rd-won"), fig(String(j.won)));
    put($("rd-lost"), fig(String(j.lost)));
    $("rd-part-row").hidden = !j.part; put($("rd-part"), fig(String(j.part)));
    $("rd-ref-row").hidden = !j.refunded; put($("rd-ref"), fig(String(j.refunded)));
    $("rd-wait-row").hidden = !j.waiting; put($("rd-wait"), fig(String(j.waiting)));
    put($("rd-staked"), ...hype(j.stakedRun));
    put($("rd-back"), ...hype(j.backRun));
    // Losses are shown as plainly as wins.
    const net = BigInt(j.backRun) - BigInt(j.stakedRun);
    put($("rd-net"), fig((net < 0n ? MINUS : net > 0n ? "+" : "") + num(net < 0n ? -net : net)), " " + SYM + (net < 0n ? " down" : net > 0n ? " up" : ""));
    $("rd-slip").hidden = !j.races;

    const body = $("rd-body");
    body.textContent = "";
    const WORD = { won: "Won", part: "Part returned", lost: "Lost", refunded: "Refunded", waiting: "Waiting" };
    for (const x of j.last || []) {
      const tr = el("tr");
      const t = el("td"); const link = el("a", "fig", when(x.t)); link.href = "/race?r=" + x.round; t.append(link); tr.append(t);
      const oc = el("td", "rc-name", WORD[x.you] || "");
      oc.dataset.round = String(x.round);
      tr.append(oc);
      // figures only: the unit is in the line above the table, which keeps four columns on a phone screen
      const s = el("td", "num"); s.append(fig(num(x.staked))); tr.append(s);
      const b = el("td", "num"); if (x.you !== "waiting") b.append(fig(num(x.back))); tr.append(b);
      body.append(tr);
    }
    put($("rd-note"), (j.last || []).length < j.counted ? "The latest " + j.last.length + " of " + plural(j.races, "race") + ", newest first. Times are " + TT.zone + ", amounts in " + SYM + ". Each links to the race" : "Newest first. Times are " + TT.zone + ", amounts in " + SYM + ". Each links to the race");
    $("rd-races").hidden = !(j.last || []).length;
    places(j.last || []);
  }

  // Under each outcome: which runner this wallet backed and where it finished among all 25. Asked for race by race
  // from /api/race, which the race pages use too. A race that cannot be read simply keeps its one line.
  const nth = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd", "th", "th", "th", "th", "th", "th"][n % 10]);
  async function places(rows) {
    for (const x of rows) {
      if (x.state !== 1) continue; // only a race that was run has places
      try {
        const r = await fetch("/api/race?r=" + x.round);
        const d = r.ok ? await r.json() : null;
        const mine = d && Array.isArray(d.entrants) ? d.entrants.find((e) => e.address === a.toLowerCase()) : null;
        if (!mine || !mine.runners.length) continue;
        const bits = mine.runners.slice(0, 3).map((q) => { const run = d.runners[q.i]; return q.coin + (run && run.rank ? " " + nth(run.rank) : ""); });
        const cell = document.querySelector('#rd-body td[data-round="' + x.round + '"]');
        if (!cell || cell.querySelector(".rc-under")) continue;
        cell.append(el("span", "rc-under", bits.join(", ") + (mine.runners.length > 3 ? " and " + (mine.runners.length - 3) + " more" : "") + (mine.runners.length === 1 ? " of 25" : "")));
      } catch (e) { /* the row stays as it is */ }
    }
  }
  load();
})();
