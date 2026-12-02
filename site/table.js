// One table: /table?c=<code>. Anyone can read it and copy its link. A visitor can join it with one signed message,
// and the host, once connected, gets a desk to lock more, take out, give notice and withdraw notice.
// Money only ever moves from the host's own wallet, through the bond contract.
(() => {
  "use strict";
  const C = window.GRID_CONFIG || {};
  const L = window.TremorLite;
  const T = C.tables || {};
  const TOK = "$" + String((C.token && C.token.symbol) || "TREMOR").replace(/^\$/, "");
  const SYM = (C.chain && C.chain.symbol) || "HYPE";
  const UNIT = 10n ** 18n;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const fig = (text) => el("span", "fig", text);
  const put = (node, ...parts) => { node.textContent = ""; for (const p of parts) node.append(p); };
  const group = (v) => BigInt(v).toLocaleString("en-US");
  const short = (a) => a.slice(0, 6) + "..." + a.slice(-4);
  const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");
  const toWhole = (wei) => (BigInt(wei) / UNIT).toString();
  const hype = (wei) => [fig((Number(BigInt(wei)) / 1e18).toFixed(3)), " " + SYM];
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const utcDay = (s) => { const d = new Date(String(s).slice(0, 10) + "T00:00:00Z"); return isNaN(d) ? String(s) : d.getUTCDate() + " " + MONTHS[d.getUTCMonth()] + " " + d.getUTCFullYear(); };
  const localDay = (s) => { const d = new Date(s); return isNaN(d) ? "" : d.getDate() + " " + MONTHS[d.getMonth()] + " " + d.getFullYear(); };
  const localTime = (sec) => { const d = new Date(Number(sec) * 1000); return d.getDate() + " " + MONTHS[d.getMonth()] + " " + d.getFullYear() + ", " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
  // A figure from the week's statement: base units for a token, or whole tokens if the figure is small.
  const tokens = (v) => { const b = BigInt(v); return group(b >= 10n ** 15n ? (b / UNIT).toString() : b.toString()); };

  const ERC20 = ["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)", "function approve(address,uint256) returns (bool)"];
  const BOND = ["function lock(uint256)", "function giveNotice(uint256)", "function withdrawNotice(uint256)", "function unlock()",
    "function bondOf(address) view returns (uint256)", "function noticeOf(address) view returns (uint256)", "function freeAt(address) view returns (uint64)", "function secondsLeft(address) view returns (uint256)",
    "error BadInput()", "error NothingToDo()", "error TooEarly()", "error TransferFailed()", "error Reentered()"];

  const code = new URLSearchParams(location.search).get("c") || "";
  const S = { t: null, account: "", member: null, d: null, busy: false, armed: "", pending: null };
  const needTokens = () => String(T.bondTokens || "1000000");

  // ---------------------------------------------------------------- words
  function say(node, text, bad) { node.textContent = text; node.classList.toggle("is-bad", !!bad); }
  function why(e) {
    const m = String((e && (e.shortMessage || e.message)) || "");
    if (e && (e.code === "ACTION_REJECTED" || e.code === 4001 || /user rejected|user denied|rejected the request/i.test(m))) return "You declined it in your wallet. Nothing was sent";
    if (e && e.code === "INSUFFICIENT_FUNDS") return "This wallet has no " + SYM + " for the network fee. Nothing was sent";
    const r = e && e.revert && e.revert.name;
    if (r === "BadInput") return "That amount is not allowed";
    if (r === "TooEarly") return "Not yet: the time on the notice has not passed";
    if (r === "NothingToDo") return "Nothing is under notice";
    if (r === "TransferFailed") return "The token did not move. Check the balance and try again";
    if (e && e.message === "wrong network") return "Your wallet is on another network. Switch it to " + C.chain.name + ". Nothing was sent";
    return "It did not go through: " + (m.replace(/\s+/g, " ").slice(0, 110) || "unknown error");
  }
  function joinWords(status, err) {
    const s = String(err || "");
    if (/not taking members/.test(s)) return "This table is not taking members: its host's bond is under the size";
    if (/already at a table/.test(s)) return "This wallet is already at a table, and the first join is for good";
    if (/host of a table/.test(s)) return "This wallet hosts this table, so it cannot be a member of it";
    if (/10 minutes/.test(s)) return "The clock on this device is more than 10 minutes out. Set it right and try again";
    if (/signature/.test(s)) return "The signature did not match this wallet. Try again";
    if (/no such table/.test(s)) return "No such table";
    if (status === 503 || /not open/.test(s)) return "Tables are not open yet";
    if (!s) return "The server did not answer. Try again in a moment";
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  function wholeFrom(text) {
    const t = String(text).replace(/[,\s]/g, "");
    return /^[0-9]{1,15}$/.test(t) && BigInt(t) > 0n ? BigInt(t) * UNIT : null;
  }
  const unit = (n, w) => " " + w + (n === 1 ? "" : "s");
  const timeLeft = (s) => {
    s = Number(s);
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.max(Math.floor((s % 3600) / 60), 1);
    return d ? [fig(String(d)), unit(d, "day") + " ", fig(String(h)), unit(h, "hour")] : h ? [fig(String(h)), unit(h, "hour") + " ", fig(String(m)), unit(m, "minute")] : [fig(String(m)), unit(m, "minute")];
  };

  // ---------------------------------------------------------------- the table
  function missing(line) {
    $("tt-title").textContent = "No such table";
    document.title = "No such table · Tremor";
    $("tt-lede").textContent = "";
    $("tt-missing-line").textContent = line || "No such table";
    $("tt-missing").hidden = false;
    for (const id of ["tt-slip", "tt-join-sec", "tt-desk-sec", "tt-week-sec", "tt-past-sec", "tt-mem-sec"]) $(id).hidden = true;
  }
  async function loadTable() {
    let r = null, j = null;
    if (/^[a-z0-9]{8}$/.test(code)) { try { r = await fetch("/api/table?c=" + code); j = await r.json(); } catch (e) { r = null; } }
    if (!r) { if (/^[a-z0-9]{8}$/.test(code)) { $("tt-title").textContent = "The table could not be read"; $("tt-lede").textContent = "Try again in a moment"; $("tt-all").hidden = false; return false; } missing(); return false; }
    if (j && j.open === false) { missing("Tables are not open yet"); return false; }
    if (!r.ok || !j || !j.table) { missing(); return false; }
    S.t = j.table;
    draw();
    return true;
  }
  function draw() {
    const t = S.t, earning = t.earning;
    put($("tt-title"), t.name);
    document.title = t.name + " · Tremor";
    $("tt-lede").textContent = "Players join by the host's link and play from their own wallets. The host never holds their money";
    $("tt-copy").hidden = false; $("tt-all").hidden = false; $("tt-slip").hidden = false; $("tt-missing").hidden = true;
    const h = el("a", "fig", short(t.host)); h.href = "/record?a=" + t.host; h.title = t.host;
    put($("tt-host"), h);
    put($("tt-bond"), fig(group(t.bond)), " " + TOK);
    $("tt-notice-row").hidden = BigInt(t.notice_wei) === 0n;
    put($("tt-notice"), fig(group(t.notice)), " " + TOK);
    put($("tt-members"), fig(String(t.members.length)));
    $("tt-state").textContent = earning ? "Taking members" : "Not taking members: bond under the size";
    drawMembers();
    drawJoin();
    drawDesk();
  }
  function drawMembers() {
    const m = S.t.members;
    $("tt-mem-sec").hidden = false;
    $("tt-mem-wrap").hidden = !m.length;
    $("tt-mem-line").hidden = !!m.length;
    put($("tt-mem-line"), "No one has joined yet. Share the link to bring players in");
    const body = $("tt-mem-body");
    body.textContent = "";
    for (const x of m) {
      const tr = el("tr");
      const c1 = el("td"); const a = el("a", "fig", short(x.wallet)); a.href = "/record?a=" + x.wallet; a.title = x.wallet; c1.append(a); tr.append(c1);
      tr.append(el("td", "num", localDay(x.joined_at)));
      body.append(tr);
    }
  }

  // ---------------------------------------------------------------- joining
  const isHost = () => !!S.account && S.account === S.t.host;
  function drawJoin() {
    const t = S.t;
    $("tt-join-sec").hidden = isHost();
    $("tt-host-connect").hidden = !!S.account;
    const btn = $("tt-join"), line = $("tt-join-line");
    btn.hidden = false;
    btn.disabled = false;
    if (S.member && S.member.table.code === t.code) {
      put($("tt-join-title"), "You are at this table");
      put(line, "Your first join was through this table's link, and the first join is for good");
      btn.hidden = true;
      return;
    }
    put($("tt-join-title"), "Join this table");
    if (S.member) {
      const a = el("a", "link", S.member.table.name); a.href = L.href("/table?c=" + S.member.table.code);
      put(line, "You are already at the table ", a, ". The first join is for good, so this wallet cannot join another");
      btn.disabled = true;
      return;
    }
    if (!t.earning) {
      put(line, "This table is not taking members: its host's bond is under the size. It takes members again when the bond is back");
      btn.disabled = true;
      return;
    }
    put(line, "Sign one message in your wallet to join. You play as you do now, from your own wallet");
  }
  async function lookup() {
    if (!S.account) { S.member = null; return; }
    try { const r = await fetch("/api/member?a=" + S.account); const j = r.ok ? await r.json() : null; S.member = j && j.member ? j.member : null; } catch (e) { /* kept as it was */ }
  }
  async function onAccount(a) {
    S.account = a;
    await lookup();
    if (S.t) { drawJoin(); await readDesk(); drawDesk(); }
  }
  async function connect(direct) {
    $("tt-direct").hidden = true;
    const a = await L.connect({ direct });
    if (a && S.pending) await S.pending;
    return a;
  }
  async function join() {
    const st = $("tt-join-status");
    say(st, "");
    S.busy = true; $("tt-join").disabled = true;
    try {
      let a = S.account;
      if (!a) a = await connect(false);
      if (!a) return;
      if (isHost()) { say(st, "This wallet hosts this table. The host's desk is below"); return; }
      if (S.member) return;
      const time = Math.floor(Date.now() / 1000);
      // The same text the server rebuilds (joinMessage in site/api/_tables.js): one line each, lowercase address.
      const message = ["Tremor: join a table", "Table: " + code, "Wallet: " + a.toLowerCase(), "Chain: " + C.chain.id, "Time: " + time].join("\n");
      say(st, "Waiting for your wallet to sign");
      const signature = await L.signMessage(message);
      say(st, "Joining");
      let r = null, j = null;
      try { r = await fetch("/api/join", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, wallet: a.toLowerCase(), time, signature }) }); j = await r.json(); } catch (e) { r = null; }
      if (r && r.ok && j && j.member) { say(st, ""); S.member = j.member; await loadTable(); return; }
      if (r && r.status === 409) await lookup();
      say(st, joinWords(r && r.status, j && j.error), true);
      if (r && r.status === 403) await loadTable(); // the table may have stopped taking members
      else drawJoin();
    } catch (err) { say(st, why(err), true); }
    finally { S.busy = false; if (S.t) drawJoin(); }
  }

  // ---------------------------------------------------------------- the host's desk
  const kc = () => { const E = window.ethers; return { tok: new E.Contract(C.token.address, ERC20, L.provider), bond: new E.Contract(T.bond, BOND, L.provider) }; };
  async function readDesk() {
    S.d = null;
    if (!isHost() || !T.bond) return;
    try {
      await L.load();
      const k = kc();
      const [bond, notice, left, free, bal] = await Promise.all([k.bond.bondOf(S.account), k.bond.noticeOf(S.account), k.bond.secondsLeft(S.account), k.bond.freeAt(S.account), k.tok.balanceOf(S.account)]);
      S.d = { bond, notice, left: Number(left), free: Number(free), bal };
    } catch (e) { S.d = null; }
  }
  const ripe = () => !!S.d && S.d.notice > 0n && S.d.left === 0;
  function drawDesk() {
    const on = isHost() && !!S.d;
    $("tt-desk-sec").hidden = !on;
    if (!on) return;
    const d = S.d;
    put($("tt-d-bond"), fig(group(toWhole(d.bond))), " " + TOK);
    put($("tt-d-notice"), fig(group(toWhole(d.notice))), " " + TOK);
    put($("tt-d-wallet"), fig(group(toWhole(d.bal))), " " + TOK);
    if (d.notice === 0n) put($("tt-d-left"), "Nothing is under notice");
    else if (d.left === 0) put($("tt-d-left"), "None, it can be taken out now");
    else put($("tt-d-left"), ...timeLeft(d.left));
    const out = $("tt-out");
    out.disabled = !ripe() || S.busy;
    if (d.notice === 0n) put($("tt-out-line"), "Nothing is under notice, so there is nothing to take out. Give notice first, and take the tokens out when its time has passed");
    else if (ripe()) put($("tt-out-line"), fig(group(toWhole(d.notice))), " " + TOK + " is ready. Taking it out sends all of it back to this wallet. Do this before you give notice on more");
    else put($("tt-out-line"), fig(group(toWhole(d.notice))), " " + TOK + " is under notice and is free from ", fig(localTime(d.free)), ". Until then it cannot be taken out");
    $("tt-wd-box").hidden = d.notice === 0n;
    resetNotice();
  }
  // Giving notice while a ripe amount waits starts its 7 days again, and giving notice below the size stops the table
  // earning. Both need a second press, inline, on the same button.
  function noticeNeedsConfirm(wei) {
    const warns = [];
    if (ripe()) warns.push(group(toWhole(S.d.notice)) + " " + TOK + " is already free to take out. Giving notice now starts the 7 days again for all of it. Take it out first, or press again to go on.");
    if (S.d.bond >= BigInt(needTokens()) * UNIT && S.d.bond - wei < BigInt(needTokens()) * UNIT) warns.push("This puts the bond under " + group(needTokens()) + " " + TOK + ". The table stops taking members and earns nothing until the bond is back. Press again to go on.");
    return warns;
  }
  function resetNotice() { S.armed = ""; $("tt-notice-warn").hidden = true; $("tt-notice-go").textContent = "Give notice"; }
  async function act(st, done, fn) {
    S.busy = true; $("tt-out").disabled = true;
    for (const id of ["tt-lock-go", "tt-notice-go", "tt-wd-go"]) $(id).disabled = true;
    try {
      await L.load();
      if (!(await L.ensureChain())) throw new Error("wrong network");
      say(st, "Waiting for your wallet");
      const tx = await fn();
      say(st, "Sent, waiting for the block");
      await tx.wait();
      await reload();
      say(st, done);
    } catch (err) { say(st, why(err), true); }
    S.busy = false;
    for (const id of ["tt-lock-go", "tt-notice-go", "tt-wd-go"]) $(id).disabled = false;
    drawDesk();
  }
  async function reload() {
    const j = await (async () => { try { const r = await fetch("/api/table?c=" + code, { cache: "no-store" }); return r.ok ? await r.json() : null; } catch (e) { return null; } })();
    if (j && j.table) S.t = j.table;
    await readDesk();
    draw();
  }
  async function lockMore(e) {
    e.preventDefault();
    const st = $("tt-lock-status"), wei = wholeFrom($("tt-lock-amount").value);
    if (!wei) return say(st, "Enter a whole number of " + TOK + " to lock", true);
    if (wei > S.d.bal) return say(st, "The wallet holds " + group(toWhole(S.d.bal)) + " " + TOK + ", which is less than that", true);
    await act(st, "Locked", async () => {
      const k = kc();
      if ((await k.tok.allowance(S.account, T.bond)) < wei) {
        say(st, "Waiting for your wallet to approve");
        const t1 = await k.tok.connect(L.signer).approve(T.bond, wei);
        say(st, "Sent, waiting for the block");
        await t1.wait();
      }
      say(st, "Waiting for your wallet to lock");
      return k.bond.connect(L.signer).lock(wei);
    });
  }
  async function takeOut() {
    if (!ripe()) return;
    await act($("tt-out-status"), "Taken out", () => kc().bond.connect(L.signer).unlock());
  }
  async function giveNotice(e) {
    e.preventDefault();
    const st = $("tt-notice-status"), wei = wholeFrom($("tt-notice-amount").value);
    if (!wei) return say(st, "Enter a whole number of " + TOK, true);
    if (wei > S.d.bond) return say(st, "The bond is " + group(toWhole(S.d.bond)) + " " + TOK + ", which is less than that", true);
    const warns = noticeNeedsConfirm(wei);
    const key = wei.toString();
    if (warns.length && S.armed !== key) {
      S.armed = key;
      say(st, "");
      $("tt-notice-warn").textContent = warns.join(" ");
      $("tt-notice-warn").hidden = false;
      $("tt-notice-go").textContent = "Give notice anyway";
      return;
    }
    resetNotice();
    await act(st, "Notice given", () => kc().bond.connect(L.signer).giveNotice(wei));
  }
  async function withdrawNotice(e) {
    e.preventDefault();
    const st = $("tt-wd-status"), wei = wholeFrom($("tt-wd-amount").value);
    if (!wei) return say(st, "Enter a whole number of " + TOK, true);
    if (wei > S.d.notice) return say(st, "Only " + group(toWhole(S.d.notice)) + " " + TOK + " is under notice", true);
    await act(st, "Put back into the bond", () => kc().bond.connect(L.signer).withdrawNotice(wei));
  }

  // ---------------------------------------------------------------- the weeks (shown only when /api/table-week answers)
  async function loadWeeks() {
    let j = null;
    try { const r = await fetch("/api/table-week?c=" + code); j = r.ok ? await r.json() : null; } catch (e) { j = null; }
    if (!j || j.open === false) return;
    try {
      if (j.current) {
        const c = j.current, dl = $("tt-week");
        dl.textContent = "";
        const rows = [
          ["Fees credited to the table", hype(c.credited_wei)],
          ["Covered by the bond", hype(c.covered_wei)],
          ["Kickback so far", hype(c.kickback_wei)],
          ["Lowest bond this week", [fig(tokens(c.lowest_bond)), " " + TOK]],
          ["Races counted", [fig(String(c.races_counted))]]
        ];
        if (c.as_of_block !== undefined && c.as_of_block !== null) rows.push(["Read at block", [fig(String(c.as_of_block))]]);
        for (const [k, parts] of rows) { const d = el("div"); d.append(el("dt", "", k)); const dd = el("dd"); put(dd, ...parts); d.append(dd); dl.append(d); }
        put($("tt-week-note"), "Week of " + utcDay(c.week_start) + ", Monday to Sunday UTC. These figures can still change. Nothing accrues in a week in which the burn fund did not buy");
        $("tt-week-sec").hidden = false;
      }
      const past = Array.isArray(j.past) ? j.past : [];
      if (past.length) {
        const box = $("tt-past");
        box.textContent = "";
        for (const w of past) {
          const wk = el("div", "tb-week");
          wk.append(el("h3", "h-sub", "Week of " + utcDay(w.week_start)));
          const dl = el("dl", "ruled");
          // kickback_tokens is before the purse limit: what is owed is that times scale_ppm over a million
          const owed = (BigInt(w.kickback_tokens) * BigInt(Math.round(Number(w.scale_ppm)))) / 1000000n;
          const rows = [
            ["Fees credited to the table", hype(w.credited_wei)],
            ["Covered by the bond", hype(w.covered_wei)],
            ["Kickback in " + SYM, hype(w.kickback_wei)],
            ["Kickback in " + TOK, BigInt(w.kickback_tokens) === 0n && BigInt(w.credited_wei) > 0n ? [fig("0"), ". The burn fund did not buy that week, so nothing accrued"] : [fig(tokens(owed)), " " + TOK]]
          ];
          if (Number(w.scale_ppm) < 1000000) rows.push(["Purse limit", ["Every kickback that week was cut to ", fig((Number(w.scale_ppm) / 10000).toFixed(2) + "%"), " of its size, because the purse limit was reached"]]);
          const pay = [];
          const ex = C.chain && C.chain.explorer ? C.chain.explorer.replace(/\/$/, "") : "";
          for (const p of w.payments || []) {
            const row = el("span", "tb-pay");
            if (ex) { const a = el("a", "fig", short(p.tx_hash)); a.href = ex + "/tx/" + p.tx_hash; a.target = "_blank"; a.rel = "noopener"; row.append(a); } else row.append(fig(short(p.tx_hash)));
            row.append(fig(tokens(p.amount_tokens)), " " + TOK);
            pay.push(row);
          }
          rows.push(["Paid by the project", pay.length ? pay : ["Not paid yet"]]);
          for (const [k, parts] of rows) { const d = el("div"); d.append(el("dt", "", k)); const dd = el("dd"); put(dd, ...parts); d.append(dd); dl.append(d); }
          wk.append(dl);
          box.append(wk);
        }
        $("tt-past-sec").hidden = false;
      }
    } catch (e) { $("tt-week-sec").hidden = true; $("tt-past-sec").hidden = true; }
  }

  // ---------------------------------------------------------------- start
  async function start() {
    for (const a of document.querySelectorAll("[data-tables-link]")) a.href = L.href("/tables");
    $("tt-all").href = L.href("/tables");
    if (!T.bond) { missing("Tables are not open yet"); return; }
    L.on("account", (a) => { S.pending = onAccount(a).catch(() => {}); });
    L.on("note", (n) => { const x = $("tt-join-status"); if (n.text || !x.classList.contains("is-bad")) say(x, n.text, n.bad); });
    L.on("walletHelp", () => { $("tt-direct").hidden = false; });
    const copy = $("tt-copy");
    copy.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(location.origin + "/table?c=" + code); put($("tt-copied"), "Link copied"); }
      catch (e) { put($("tt-copied"), "Copy the address bar to share this table"); }
    });
    $("tt-join").addEventListener("click", join);
    $("tt-direct").addEventListener("click", () => connect(true));
    $("tt-host-connect").addEventListener("click", () => connect(false));
    $("tt-lock-form").addEventListener("submit", lockMore);
    $("tt-out").addEventListener("click", takeOut);
    $("tt-notice-form").addEventListener("submit", giveNotice);
    $("tt-notice-amount").addEventListener("input", resetNotice);
    $("tt-notice-all").addEventListener("click", () => { if (S.d) { $("tt-notice-amount").value = toWhole(S.d.bond); resetNotice(); } });
    $("tt-wd-form").addEventListener("submit", withdrawNotice);
    $("tt-wd-all").addEventListener("click", () => { if (S.d) $("tt-wd-amount").value = toWhole(S.d.notice); });
    const ok = await loadTable();
    if (ok) loadWeeks();
  }
  start();
})();
