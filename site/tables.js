// The tables page: what a table is, the list of tables, and the form to open one. Reads come from /api/tables and the
// chain; the host's wallet signs one message to open a table. Tokens are only ever moved by the host's own wallet,
// through the bond contract's lock function.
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

  const ERC20 = ["function balanceOf(address) view returns (uint256)", "function allowance(address,address) view returns (uint256)", "function approve(address,uint256) returns (bool)"];
  const BOND = ["function lock(uint256)", "function bondOf(address) view returns (uint256)", "error BadInput()", "error NothingToDo()", "error TooEarly()", "error TransferFailed()", "error Reentered()"];

  let need = String(T.bondTokens || "1000000"); // whole tokens; the list answer overrides it
  const S = { account: "", balance: 0n, bond: 0n, hosts: null, member: null, busy: false };

  // ---------------------------------------------------------------- words
  function say(node, text, bad) { node.textContent = text; node.classList.toggle("is-bad", !!bad); }
  // An ethers or wallet error, in words. Nothing internal is shown.
  function why(e) {
    const m = String((e && (e.shortMessage || e.message)) || "");
    if (e && (e.code === "ACTION_REJECTED" || e.code === 4001 || /user rejected|user denied|rejected the request/i.test(m))) return "You declined it in your wallet. Nothing was sent";
    if (e && e.code === "INSUFFICIENT_FUNDS") return "This wallet has no " + SYM + " for the network fee. Nothing was sent";
    const r = e && e.revert && e.revert.name;
    if (r === "BadInput") return "That amount is not allowed";
    if (r === "TransferFailed") return "The token did not move. Check the balance and try again";
    if (e && e.message === "wrong network") return "Your wallet is on another network. Switch it to " + C.chain.name + ". Nothing was sent";
    return "It did not go through: " + (m.replace(/\s+/g, " ").slice(0, 110) || "unknown error");
  }
  function apiWords(status, err) {
    const s = String(err || "");
    if (/already has a table/.test(s)) return "This wallet already has a table";
    if (/name is taken/.test(s)) return "That name is taken. Choose another";
    if (/bond is under/.test(s)) return "The bond is under " + group(need) + " " + TOK + ". Lock more first";
    if (/10 minutes/.test(s)) return "The clock on this device is more than 10 minutes out. Set it right and try again";
    if (/signature/.test(s)) return "The signature did not match this wallet. Try again";
    if (/name must be/.test(s)) return "The name needs 3 to 24 letters, digits and spaces";
    if (status === 503 || /not open/.test(s)) return "Tables are not open yet";
    if (!s) return "The server did not answer. Try again in a moment";
    return s.charAt(0).toUpperCase() + s.slice(1);
  }
  function nameProblem(raw) {
    const n = raw.replace(/ +/g, " ").trim();
    if (!n) return "";
    if (!/^[A-Za-z0-9 ]+$/.test(n)) return "Letters, digits and spaces only";
    if (n.length < 3) return "At least 3 characters";
    if (n.length > 24) return "At most 24 characters";
    return null; // fine
  }
  function wholeFrom(text) {
    const t = String(text).replace(/[,\s]/g, "");
    return /^[0-9]{1,15}$/.test(t) && BigInt(t) > 0n ? BigInt(t) * UNIT : null;
  }

  // ---------------------------------------------------------------- the explanation, from the settings
  function rules() {
    const rows = [
      ["Bond to open a table", [fig(group(need)), " " + TOK + ", locked in the bond contract"]],
      ["Notice before it comes back", [fig("7"), " days. The bond counts only while it is locked, and giving notice stops it counting at once"]],
      ["The kickback", [fig(String(T.kickbackPct || 30) + "%"), " of the fees your players generate, paid in " + TOK]],
      ["The cover", ["The kickback is paid on at most ", fig(String(T.coverHypePerMillion || 5)), " " + SYM + " of weekly fees for each ", fig("1,000,000"), " " + TOK + " locked. The lowest bond you held that week is the one that counts"]],
      ["Your players' money", ["Players stake from their own wallets, through the same game contract. The host never holds their money"]],
      ["How you are paid", ["The project pays the kickback by hand each week for now, from a public purse that is finite"]],
      ["Weeks with no burn", ["Nothing accrues in a week in which the burn fund did not buy"]],
      ["What does not count", ["A race the house wallet was in does not count. The host's own play does not count"]],
      ["Who is at a table", ["A wallet's first join is for good. It cannot be moved to another table"]]
    ];
    if (T.now) rows.unshift(["Today", [String(T.now).replace(/^Where it stands today: /, "").replace(/^./, (ch) => ch.toUpperCase())]]);
    const dl = $("tb-rules");
    for (const [k, parts] of rows) { const d = el("div"); d.append(el("dt", "", k)); const dd = el("dd"); put(dd, ...parts); d.append(dd); dl.append(d); }
  }

  // ---------------------------------------------------------------- closed
  function closed() {
    $("tb-list-sec").hidden = true;
    $("tb-open-sec").hidden = true;
    $("tb-closed").hidden = false;
  }

  // ---------------------------------------------------------------- the list
  const taking = (t) => (t.bond === null ? "Bond could not be read" : t.earning ? "Taking members" : "Not taking members: bond under the size");
  async function loadList() {
    let j = null;
    try { const r = await fetch("/api/tables"); j = r.ok ? await r.json() : null; } catch (e) { j = null; }
    if (!j) { put($("tb-list-line"), "The tables could not be read just now. Try again in a moment"); return null; }
    if (j.open === false) { closed(); return j; }
    if (j.bondTokens) need = String(j.bondTokens);
    const rows = j.tables || [];
    if (!rows.length) { put($("tb-list-line"), "No table has been opened yet"); return j; }
    $("tb-list-line").hidden = true;
    $("tb-list-wrap").hidden = false;
    const body = $("tb-list-body");
    body.textContent = "";
    for (const t of rows) {
      const tr = el("tr");
      const c1 = el("td", "tb-cell");
      const a = el("a", "tb-name", t.name); a.href = L.href("/table?c=" + t.code);
      c1.append(a, el("span", "tb-under", taking(t)));
      tr.append(c1);
      const c2 = el("td", "from-720"); const h = el("a", "fig", short(t.host)); h.href = "/record?a=" + t.host; h.title = t.host; c2.append(h); tr.append(c2);
      tr.append(el("td", "from-720", taking(t)));
      const c4 = el("td", "num"); c4.append(fig(String(t.members))); tr.append(c4);
      const c5 = el("td", "num"); c5.append(fig(t.bond === null ? "unknown" : group(t.bond))); tr.append(c5);
      body.append(tr);
    }
    return j;
  }

  // ---------------------------------------------------------------- the wallet and the form
  const contracts = () => { const E = window.ethers; return { tok: new E.Contract(C.token.address, ERC20, L.provider), bond: new E.Contract(T.bond, BOND, L.provider) }; };

  async function refresh() {
    if (!S.account) { $("tb-desk").hidden = true; $("tb-connect").hidden = false; return; }
    await L.load();
    const k = contracts();
    const [bal, bond] = await Promise.all([k.tok.balanceOf(S.account), k.bond.bondOf(S.account)]);
    S.balance = bal; S.bond = bond;
    let j = null;
    try { const r = await fetch("/api/member?a=" + S.account); j = r.ok ? await r.json() : null; } catch (e) { j = null; }
    S.hosts = j && j.hosts ? j.hosts : null;
    S.member = j && j.member ? j.member : null;
    draw();
  }

  function draw() {
    $("tb-connect").hidden = true;
    $("tb-desk").hidden = false;
    $("tb-open-lede").textContent = "This wallet is connected. Lock the bond first, then give the table a name";
    const w = el("a", "fig", short(S.account)); w.href = "/record?a=" + S.account; w.title = S.account;
    put($("tb-wallet"), w);
    put($("tb-balance"), fig(group(toWhole(S.balance))), " " + TOK);
    put($("tb-bond"), fig(group(toWhole(S.bond))), " " + TOK);

    const hosting = !!S.hosts;
    $("tb-hosting").hidden = !hosting;
    $("tb-steps").hidden = hosting;
    if (hosting) {
      put($("tb-hosting-title"), "You host " + S.hosts.name);
      put($("tb-hosting-line"), "This wallet already has a table. A wallet can host one");
      $("tb-hosting-link").href = L.href("/table?c=" + S.hosts.code);
      return;
    }

    const needWei = BigInt(need) * UNIT;
    const done = S.bond >= needWei;
    const missing = done ? 0n : needWei - S.bond;
    const missWhole = (missing + UNIT - 1n) / UNIT;
    $("tb-lock-form").hidden = done;
    if (done) put($("tb-lock-line"), "The bond is locked: ", fig(group(toWhole(S.bond))), " " + TOK + ", which is at the size of ", fig(group(need)), ". The next step is open");
    else {
      const parts = ["The bond is ", fig(group(need)), " " + TOK + ". This wallet has ", fig(group(toWhole(S.bond))), " locked, so ", fig(group(missWhole.toString())), " more is needed."];
      if (S.balance < missing) parts.push(" The wallet holds less than that, so add " + TOK + " to it first");
      put($("tb-lock-line"), ...parts);
      const amt = $("tb-lock-amount");
      if (!amt.dataset.touched) amt.value = group(missWhole.toString());
    }
    const member = S.member ? " This wallet is at the table " + S.member.table.name + ". It can still open a table of its own, and its play keeps counting for " + S.member.table.name + "." : "";
    put($("tb-name-line"), done ? "Give the table a name. The wallet signs one message to open it, and nothing is sent to the chain." + member : "Locking the bond comes first. This step opens when the bond is at the size." + member);
    $("tb-name").disabled = !done;
    nameInput();
  }

  function nameInput() {
    const v = $("tb-name").value, p = nameProblem(v);
    const done = S.bond >= BigInt(need) * UNIT;
    $("tb-name").setAttribute("aria-invalid", p ? "true" : "false");
    $("tb-name-hint").textContent = p || "3 to 24 letters, digits and spaces";
    $("tb-name-hint").classList.toggle("tb-note-bad", !!p);
    $("tb-name-go").disabled = !(done && p === null) || S.busy;
  }

  async function connect(direct) {
    $("tb-direct").hidden = true;
    const a = await L.connect({ direct });
    if (a) { S.account = a; await refresh(); }
  }

  async function lockBond(e) {
    e.preventDefault();
    const st = $("tb-lock-status");
    const wei = wholeFrom($("tb-lock-amount").value);
    if (!wei) return say(st, "Enter a whole number of " + TOK + " to lock", true);
    if (wei > S.balance) return say(st, "The wallet holds " + group(toWhole(S.balance)) + " " + TOK + ", which is less than that", true);
    S.busy = true; $("tb-lock-go").disabled = true;
    try {
      await L.load();
      if (!(await L.ensureChain())) throw new Error("wrong network");
      const k = contracts(), tok = k.tok.connect(L.signer), bond = k.bond.connect(L.signer);
      if ((await k.tok.allowance(S.account, T.bond)) < wei) {
        say(st, "Waiting for your wallet to approve");
        const t1 = await tok.approve(T.bond, wei);
        say(st, "Sent, waiting for the block");
        await t1.wait();
      }
      say(st, "Waiting for your wallet to lock");
      const t2 = await bond.lock(wei);
      say(st, "Sent, waiting for the block");
      await t2.wait();
      $("tb-lock-amount").dataset.touched = "";
      await refresh();
      say(st, "Locked");
    } catch (err) { say(st, why(err), true); }
    S.busy = false; $("tb-lock-go").disabled = false; nameInput();
  }

  async function openTable(e) {
    e.preventDefault();
    const st = $("tb-name-status");
    const raw = $("tb-name").value, p = nameProblem(raw);
    if (p !== null) return say(st, p || "Enter a name for the table", true);
    const name = raw.replace(/ +/g, " ").trim();
    S.busy = true; $("tb-name-go").disabled = true;
    try {
      const time = Math.floor(Date.now() / 1000);
      // The same text the server rebuilds (openMessage in site/api/_tables.js): one line each, lowercase address.
      const message = ["Tremor: open a table", "Name: " + name, "Host: " + S.account.toLowerCase(), "Chain: " + C.chain.id, "Time: " + time].join("\n");
      say(st, "Waiting for your wallet to sign");
      const signature = await L.signMessage(message);
      say(st, "Opening the table");
      let r, j = null;
      try { r = await fetch("/api/tables", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, host: S.account.toLowerCase(), time, signature }) }); j = await r.json(); } catch (x) { r = null; }
      if (!r || !r.ok || !j || !j.table) { say(st, apiWords(r && r.status, j && j.error), true); }
      else {
        const link = el("a", "link", "Open " + j.table.name);
        link.href = L.href("/table?c=" + j.table.code);
        st.classList.remove("is-bad");
        put(st, "Table opened. ", link);
        setTimeout(() => { location.href = link.href; }, 900);
        return;
      }
    } catch (err) { say(st, why(err), true); }
    S.busy = false; nameInput();
  }

  // ---------------------------------------------------------------- start
  function start() {
    rules();
    if (!T.bond) { closed(); return; }
    L.on("account", (a) => { S.account = a; refresh().catch(() => {}); });
    L.on("note", (n) => { const x = $("tb-note"); x.textContent = n.text; x.classList.toggle("tb-note-bad", n.bad); });
    L.on("walletHelp", () => { $("tb-direct").hidden = false; });
    $("tb-connect").addEventListener("click", () => connect(false));
    $("tb-direct").addEventListener("click", () => connect(true));
    $("tb-lock-form").addEventListener("submit", lockBond);
    $("tb-lock-amount").addEventListener("input", () => { $("tb-lock-amount").dataset.touched = "1"; });
    $("tb-name-form").addEventListener("submit", openTable);
    $("tb-name").addEventListener("input", nameInput);
    loadList();
  }
  start();
})();
