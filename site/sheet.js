// Tremor recorder sheet, version 0.5. One renderer for the strip of recorder paper, shared by every page.
// Load after core.js. It adds to window.Tremor:
//
//   Tremor.sheet(canvas, { minutes, picks, compact })  ->  { destroy() }
//     minutes  how many finished minutes stand at the left of the live one (0 = the live minute only).
//              It is a ceiling: a narrow canvas shows as many as fit.
//     picks    () => runner indexes to draw in white (the player's own). Optional.
//     compact  true for the phone layout, false for the wide one. Left out, it follows the canvas width.
//   Tremor.leader()  ->  who is ahead in the minute on screen, the way the money sees it (see below), or null.
//   Tremor.call()    ->  the sentence at the close, "The 12:21 went to XMR, won by 0.15 from WLFI", or null.
//
// The drawing rule, the same on every screen:
//   a straight line is a finished minute, known only from its open and close candle;
//   a line that wiggles was recorded in this browser, twice a second;
//   a dashed line joins two points this browser did not watch between (before it joined, or across a break).
// Nothing is invented between two known points. A move beyond the scale runs off the sheet at its true slope.
//
// Colour: the accent marks one line, the runner that is leading or that won. The player's own are white.
// The canvas caps device pixel ratio at 2, stops while the tab is hidden or the canvas is off screen, and keeps
// a visually hidden table of the running order beside it, refreshed once a second.
(() => {
  "use strict";
  const T = window.Tremor;
  if (!T) return;
  const S = T.state;
  const MINUS = "\u2212", TIMES = "\u00d7";
  const sgn = (x, d) => (x < 0 ? MINUS : "+") + Math.abs(x).toFixed(d === undefined ? 2 : d);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ease = (k) => 1 - Math.pow(1 - k, 3);
  const nice = (m) => { for (const s of [1, 1.5, 2, 3, 4, 5, 6]) if (m <= s) return s; return 6; };
  const hhmm = (ms) => T.fmt.hhmm(ms);
  const two = (n) => String(Math.floor(n)).padStart(2, "0");
  const still = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
  const GAP = 2.6;   // seconds between two samples beyond which this browser was not watching
  const LATE = 1.5;  // a recording that begins after this second did not see the start
  const DASH = [3, 4];

  // ---------------------------------------------------------------- colours and type, read once from the tokens
  const K = {};
  function readTokens() {
    const cs = getComputedStyle(document.documentElement);
    const v = (n, d) => cs.getPropertyValue(n).trim() || d;
    K.ground = v("--ground", "#03070d"); K.panel = v("--panel", "#07131a"); K.panel2 = v("--panel-2", "#0b1c25");
    K.text = v("--text", "#eef5f7"); K.text2 = v("--text-2", "#9bb0b8");
    K.hair = v("--hair", "rgba(160, 220, 240, 0.10)"); K.hair2 = v("--hair-2", "rgba(160, 220, 240, 0.18)");
    K.hair3 = "rgba(160, 220, 240, 0.34)"; // the same hairline blue, one weight up, for the zero line and the edges
    K.accent = v("--accent", "#6fcde8"); K.onAccent = v("--on-accent", "#04181c");
    K.sans = v("--sans", '"DM Sans", system-ui, sans-serif'); K.mono = v("--mono", '"Geist Mono", ui-monospace, monospace');
  }
  const FS = (w, px) => w + " " + px + "px " + K.sans;
  const FM = (w, px) => w + " " + px + "px " + K.mono;

  // ---------------------------------------------------------------- the engine's history, read without touching it
  const readingAt = (i, t) => { const m = S.hist.get(S.card.coins[i]); const k = m && m.get(t); return k && k[0] ? (k[1] - k[0]) / k[0] / S.card.caps[i] : null; };
  // Minutes this browser watched keep their second by second record, so a finished fan can show its real path.
  const watched = new Map(); // minute start ms -> Map(coin -> [[second, reading]])
  const memo = new Map();
  function keepWatched(t, pts) {
    if (!pts || !pts.size) return;
    watched.set(t, pts); memo.delete(t);
    if (watched.size > 20) watched.delete(watched.keys().next().value);
  }
  T.on("ready", () => keepWatched(S.minute - 60000, S.prev)); // handed over by the page before this one
  T.on("minute", (m) => keepWatched(m.t, S.prev));
  T.on("card", () => { watched.clear(); memo.clear(); });

  // In a live game only a runner that somebody backed can win. The stakes on each race are remembered as the
  // chain reports them, so the sheet can mark the runner that is ahead for the pool, not just the top mover.
  const backedBy = new Map(); // minute start ms -> stake on each runner (wei)
  if (T.REAL) T.on("chain", (ch) => {
    if (!S.minute || !ch) return;
    const into = (T.now() - S.minute) / 1000;
    if (into < 4 || into > 58) return; // a reading that straddles the turn of the minute could belong to either race
    if (ch.rec) backedBy.set(S.minute, ch.rec.tiles);
    if (ch.open) backedBy.set(S.minute + 60000, ch.open.tiles);
    while (backedBy.size > 8) backedBy.delete(backedBy.keys().next().value);
  });
  const backedIn = (t, order) => { const tiles = backedBy.get(t); return tiles && tiles.some((v) => v > 0n) ? order.filter((i) => tiles[i] > 0n) : null; };

  /** One finished minute: every runner's reading, the order, and the runner the sheet marks.
   *  kind "won": the winner (practice: the top mover; live: the backed winner). kind "top": it moved most and
   *  there is no winner on record for that minute. */
  function minuteData(t) {
    const at = performance.now(), hit = memo.get(t);
    if (hit && at - hit.at < 2000) return hit.d;
    let d = null;
    if (S.card) {
      const w = watched.get(t) || null, n = S.card.coins.length;
      const r = new Array(n).fill(null);
      let known = 0;
      for (let i = 0; i < n; i++) {
        let v = readingAt(i, t);
        if (v === null && w) { const p = w.get(S.card.coins[i]); if (p && p.length && p[p.length - 1][0] > 57) v = p[p.length - 1][1]; }
        r[i] = v; if (v !== null) known++;
      }
      if (known >= 20) {
        const order = r.map((v, i) => i).filter((i) => r[i] !== null).sort((a, b) => Math.abs(r[b]) - Math.abs(r[a]) || a - b);
        let win = order[0], field = order, kind = "won", settled = !T.REAL;
        if (T.REAL) {
          const backed = backedIn(t, order);
          const row = (S.log || []).find((x) => x.t === t && !x.void);
          if (row && row.winner >= 0 && row.coin === S.card.coins[row.winner] && r[row.winner] !== null) { win = row.winner; settled = true; field = backed && backed.includes(win) ? backed : [win]; }
          else if (backed) { win = backed[0]; field = backed; }
          else kind = "top";
        }
        const second = field.find((i) => i !== win);
        d = { t, r, w, order, top: order[0], win, kind, settled, second: second === undefined ? -1 : second, margin: second === undefined ? null : Math.abs(r[win]) - Math.abs(r[second]) };
      }
    }
    memo.set(t, { at, d });
    if (memo.size > 60) memo.delete(memo.keys().next().value);
    return d;
  }

  /** Who is ahead in the minute on screen, the way the money sees it.
   *  pool "practice": the top mover of all 25 (practice scores a pick only against all 25).
   *  pool "backed":   a live race with stakes: the best placed runner that somebody backed.
   *  pool "empty":    a live race nobody has backed. pool "unknown": the chain has not answered yet.
   *                   In both the top mover is given, and it is not marked in the accent: there is nothing to win.
   *  While a finished minute is held (frozen) the readings are the closing candles, as the results will show them. */
  function leader(f) {
    f = f || (S.card ? T.frame() : null);
    if (!f) return null;
    let val = f.series.map((s) => s.last), all = f.order;
    if (f.frozen) {
      const p = T.placings(f.minute);
      if (p) { val = val.map(() => 0); for (const r of p) val[r.index] = r.reading; all = p.map((r) => r.index); }
    }
    const backed = T.REAL ? backedIn(f.minute, all) : null;
    const pool = !T.REAL ? "practice" : backed ? "backed" : backedBy.has(f.minute) ? "empty" : "unknown";
    const field = backed || all;
    const first = field.length && Math.abs(val[field[0]]) > 0 ? field[0] : -1;
    const second = first >= 0 && field.length > 1 ? field[1] : -1;
    const top = all.length && Math.abs(val[all[0]]) > 0 ? all[0] : -1;
    const who = (i) => ({ index: i, coin: f.series[i].coin, reading: val[i] });
    const marked = pool === "practice" || pool === "backed";
    const label = f.frozen ? (pool === "practice" ? "Won" : pool === "backed" ? "Ahead at the close" : "Moved most") : marked ? "Leading" : "Moving most";
    return {
      minute: f.minute, frozen: f.frozen, sec: f.sec, left: f.left, pool, marked, label,
      index: first, coin: first >= 0 ? f.series[first].coin : "", reading: first >= 0 ? val[first] : 0,
      second: second >= 0 ? who(second) : null,
      margin: second >= 0 ? Math.abs(val[first]) - Math.abs(val[second]) : null,
      top: top >= 0 && top !== first ? who(top) : null
    };
  }

  /** The sentence at the close, in two halves so a narrow screen can break it. Null unless a finished minute is held. */
  function call(L) {
    L = L || leader();
    if (!L || !L.frozen || L.index < 0) return null;
    const at = hhmm(L.minute);
    const head = L.pool === "practice" ? "The " + at + " went to " + L.coin : L.pool === "backed" ? L.coin + " was ahead at the close of the " + at : L.coin + " moved most in the " + at;
    const how = L.second ? (L.pool === "practice" ? "won by " : "by ") : "";
    const tail = L.second ? how + L.margin.toFixed(2) + " from " + L.second.coin : "";
    return { head, tail, text: head + (tail ? ", " + tail : ""), at, how, margin: L.second ? L.margin : null, from: L.second ? L.second.coin : "" };
  }

  // ---------------------------------------------------------------- pens
  // The pen has a little inertia: each inner sample is drawn as the mean of itself and its neighbours, unless
  // a neighbour is across a break. Figures stay exact.
  function soften(p) {
    const n = p.length;
    if (n < 4) return p;
    const out = new Array(n);
    out[0] = p[0]; out[n - 1] = p[n - 1];
    for (let i = 1; i < n - 1; i++) {
      const a = p[i - 1], b = p[i], c = p[i + 1];
      out[i] = b[0] - a[0] > 1.2 || c[0] - b[0] > 1.2 ? b : [b[0], (a[1] + b[1] + c[1]) / 3];
    }
    return out;
  }
  // Lay one pen's path. The solid pass lays what was recorded. The dashed pass lays what was not: the run from
  // the start to the first sample when the page joined late, any break in the samples, and a late run to the end.
  function pen(ctx, p, X, Y, x0, mid, tail, dashed) {
    const n = p.length;
    if (!n) return;
    let ps = p[0][0], px = X(ps), py = Y(p[0][1]);
    if ((ps > LATE) === dashed) { ctx.moveTo(x0, mid); ctx.lineTo(px, py); }
    else if (!dashed) ctx.moveTo(px, py);
    for (let i = 1; i <= n; i++) {
      const q = i < n ? p[i] : tail;
      if (!q) break;
      const qx = X(q[0]), qy = Y(q[1]);
      if ((q[0] - ps > GAP) === dashed) { if (dashed) ctx.moveTo(px, py); ctx.lineTo(qx, qy); }
      else if (!dashed) ctx.moveTo(qx, qy);
      ps = q[0]; px = qx; py = qy;
    }
  }
  function valueAt(pts, sec) {
    if (!pts.length || sec < pts[0][0]) return null;
    let lo = 0, hi = pts.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (pts[m][0] <= sec) lo = m; else hi = m - 1; }
    return pts[lo][1];
  }

  // ---------------------------------------------------------------- labels: words in DM Sans, figures in Geist Mono
  // parts: [[text, "s" | "m", weight]]
  function measure(ctx, parts, px) {
    let w = 0;
    for (const p of parts) { ctx.font = p[1] === "m" ? FM(p[2] || 500, px) : FS(p[2] || 600, px); p.w = ctx.measureText(p[0]).width; w += p.w; }
    return w;
  }
  function write(ctx, parts, x, y, px, colour) {
    ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillStyle = colour;
    for (const p of parts) { ctx.font = p[1] === "m" ? FM(p[2] || 500, px) : FS(p[2] || 600, px); ctx.fillText(p[0], x, y + 0.5); x += p.w; }
  }
  function box(ctx, x, y, w, h, r) { ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h); }
  /** A small label. o: { fill, line, colour, right, h, px }. Returns its width. */
  function tag(ctx, parts, x, y, o) {
    const px = o.px || 12, h = o.h || 20;
    const tw = Math.ceil(measure(ctx, parts, px)) + 12, tx = o.right ? x - tw : x;
    if (o.fill) { box(ctx, tx, y - h / 2, tw, h, 4); ctx.fillStyle = o.fill; ctx.fill(); }
    if (o.line) { box(ctx, tx + 0.5, y - h / 2 + 0.5, tw - 1, h - 1, 3.5); ctx.strokeStyle = o.line; ctx.lineWidth = 1; ctx.stroke(); }
    write(ctx, parts, tx + 6, y, px, o.colour || K.text);
    return tw;
  }
  const named = (coin, v) => [[coin, "s", 600], [" " + sgn(v), "m", 500]];

  // ---------------------------------------------------------------- one loop for every sheet on the page
  const items = new Set();
  let raf = 0;
  function loop(ts) {
    raf = 0;
    if (document.visibilityState !== "visible") return; // nothing is drawn while the tab is hidden
    for (const it of items) if (it.visible && ts - it.last >= it.every) { it.last = ts; it.draw(ts); }
    if (items.size) raf = requestAnimationFrame(loop);
  }
  const kick = () => { if (!raf && items.size && document.visibilityState === "visible") raf = requestAnimationFrame(loop); };
  document.addEventListener("visibilitychange", kick);
  if (document.fonts && document.fonts.load) {
    Promise.all([document.fonts.load('600 12px "DM Sans"'), document.fonts.load('500 12px "Geist Mono"')]).then(() => { for (const it of items) it.last = 0; }).catch(() => {});
  }

  let seq = 0;

  // ---------------------------------------------------------------- the sheet
  function sheet(canvas, opts) {
    if (!K.text) readTokens();
    const opt = Object.assign({ minutes: 5, picks: null, compact: undefined }, opts);
    const ctx = canvas.getContext("2d");
    const it = { every: 40, last: 0, visible: true, w: 0, h: 0, dpr: 1 };
    let scale = 2, cur = null, tween = null, hover = null, noteTop = false;

    const size = () => {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      // A canvas with no height in CSS would take its height from its own pixel buffer and grow on every pass.
      if (it.h && it.dpr > 1 && Math.abs(r.height - canvas.height) < 1 && !canvas.style.height) { canvas.style.height = it.h + "px"; return; }
      it.dpr = Math.min(2, window.devicePixelRatio || 1);
      it.w = r.width; it.h = r.height;
      canvas.width = Math.round(r.width * it.dpr); canvas.height = Math.round(r.height * it.dpr);
      it.last = 0;
    };
    const ro = new ResizeObserver(size); ro.observe(canvas);
    const io = new IntersectionObserver((es) => { it.visible = es[0].isIntersecting; if (it.visible) kick(); }); io.observe(canvas);

    // The readout follows a mouse, and stays three seconds after a touch.
    const point = (e) => {
      const r = canvas.getBoundingClientRect(), touch = e.pointerType === "touch";
      hover = { x: e.clientX - r.left, y: e.clientY - r.top, until: touch ? performance.now() + 3000 : Infinity };
      it.last = 0;
    };
    const unpoint = (e) => { if (e.pointerType !== "touch") { hover = null; it.last = 0; } };
    canvas.addEventListener("pointermove", point); canvas.addEventListener("pointerdown", point);
    canvas.addEventListener("pointerleave", unpoint); canvas.addEventListener("pointercancel", unpoint);

    // ------------------------------------------------------------ the table behind the picture
    const el = (tag, text) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; return e; };
    const alt = el("div");
    alt.className = "sr-only";
    alt.id = "sheet-table-" + (++seq);
    alt.style.cssText = "position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap";
    const mk = (heads) => {
      const table = el("table"), cap = el("caption"), head = el("thead"), tr = el("tr"), body = el("tbody");
      for (const h of heads) { const th = el("th", h); th.scope = "col"; tr.append(th); }
      head.append(tr); table.append(cap, head, body);
      return { table, cap, body };
    };
    const now = mk(["Place", "Runner", "Reading, times usual", "Note"]);
    const past = mk(["Race, " + ((window.TremorTime && window.TremorTime.zone) || "UTC"), "Runner marked", "Reading, times usual", "Margin", "Second", "Note"]);
    alt.append(now.table, past.table);
    canvas.insertAdjacentElement("afterend", alt);
    if (!canvas.hasAttribute("role")) canvas.setAttribute("role", "img");
    if (!canvas.hasAttribute("aria-label")) canvas.setAttribute("aria-label", "Recorder sheet. Finished races stand as 25 straight lines from level to each runner's close, with the marked line the winner. The race being run is drawn at the right as it happens. The same figures are in the table that follows");
    const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    const fill = (body, rows) => {
      while (body.rows.length > rows.length) body.deleteRow(-1);
      rows.forEach((cells, k) => {
        let tr = body.rows[k];
        if (!tr) { tr = body.insertRow(); for (let c = 0; c < cells.length; c++) tr.insertCell(); }
        cells.forEach((text, c) => put(tr.cells[c], text));
      });
    };
    let shown = 0; // finished minutes on the sheet, as last drawn
    function describe() {
      if (document.hidden) return;
      const f = S.card ? T.frame() : null;
      if (!f) { put(now.cap, "The runner list is loading"); return; }
      const L = leader(f), mine = new Set(opt.picks ? opt.picks() : []);
      const j = T.joined ? T.joined() : null;
      let c = (f.frozen ? "Final order of the " : "Running order of the ") + hhmm(f.minute) + " " + ((window.TremorTime && window.TremorTime.zone) || "UTC") + " race" + (f.frozen ? "" : " at second " + Math.floor(f.sec)) + ". A reading is the runner's move divided by its usual one minute move";
      if (!f.frozen && j !== null && j > LATE) c += ". Joined at :" + two(j) + ", the earlier path was not recorded";
      if (!f.frozen && j === null) c += ". " + (S.feed === "down" ? "Prices are paused" : "Reading Hyperliquid");
      const said = call(L);
      if (said) c += ". " + said.text;
      put(now.cap, c);
      const val = (i) => (L.frozen && L.index === i ? L.reading : f.series[i].last);
      fill(now.body, f.order.map((i, k) => [String(k + 1), f.series[i].coin, T.fmt.times(val(i)), (i === L.index ? L.label : "") + (mine.has(i) ? (i === L.index ? ", yours" : "Yours") : "")]));
      const rows = [];
      for (let k = 1; k <= 18 && rows.length < shown; k++) {
        const d = minuteData(S.minute - k * 60000 - (f.frozen ? 60000 : 0));
        if (!d) continue;
        const note = d.kind === "top" ? "Moved most of all 25. No result on record for this race" : !T.REAL ? "Won" : d.settled ? "Won, settled by the contract" : "Ahead at the close by this browser's reading";
        rows.push([hhmm(d.t), S.card.coins[d.win], T.fmt.times(d.r[d.win]), d.margin === null ? "" : d.margin.toFixed(2), d.second >= 0 ? S.card.coins[d.second] : "", note]);
      }
      put(past.cap, rows.length ? "Finished races on this sheet, newest first" : "No finished race is on this sheet");
      fill(past.body, rows);
    }
    const timer = setInterval(describe, 1000);

    // ------------------------------------------------------------ the drawing
    it.draw = (ts) => {
      const W = it.w, H = it.h, dpr = it.dpr;
      if (!W) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const compact = opt.compact === undefined || opt.compact === null ? W < 620 : !!opt.compact;
      const padL = compact ? 44 : 58, padR = compact ? 10 : 30, top = 16, bot = 26;
      const ph = H - top - bot, mid = Math.round(top + ph / 2), half = ph / 2 - 8;
      const lw = compact ? 2.5 : 3; // the marked line
      const f = S.card ? T.frame() : null;
      const L = f ? leader(f) : null;
      if (hover && ts > hover.until) hover = null;

      // the sheet and its edges
      ctx.fillStyle = K.panel; ctx.fillRect(0, top, W, ph);
      ctx.fillStyle = K.hair3; ctx.fillRect(0, top, W, 1); ctx.fillRect(0, top + ph - 1, W, 1);

      // slots: finished minutes at the left, then the minute being written
      const span = W - padL - padR;
      const minLive = Math.min(span, compact ? 190 : 280), minSlot = compact ? 58 : 108;
      const n = Math.max(0, Math.min(Math.round(Number(opt.minutes)) || 0, Math.floor((span - minLive) / minSlot)));
      let liveW = n ? Math.max(minLive, Math.round(span * clamp(1 - n * 0.11, 0.44, 0.7))) : span;
      if (n && (span - liveW) / n < minSlot) liveW = span - n * minSlot;
      const slotW = n ? (span - liveW) / n : 0;
      shown = n;
      if (f) {
        if (cur === null) cur = f.minute;
        else if (f.minute !== cur) { if (f.minute === cur + 60000 && !still.matches) tween = { t0: ts }; cur = f.minute; }
      }
      let k = 1;
      if (tween) { k = ease(Math.min(1, (ts - tween.t0) / 720)); if (k >= 1) tween = null; }
      const slots = [];
      if (cur !== null) {
        let x = padL;
        if (k < 1) {
          // the paper feeds: the live slot narrows into a finished one and a new live slot opens
          if (n) { slots.push({ t: cur - (n + 1) * 60000, x, w: slotW * (1 - k) }); x += slotW * (1 - k); }
          for (let j = n; j >= 2; j--) { slots.push({ t: cur - j * 60000, x, w: slotW }); x += slotW; }
          const wj = liveW + (slotW - liveW) * k;
          slots.push({ t: cur - 60000, x, w: wj }); x += wj;
          slots.push({ t: cur, x, w: liveW * k, live: true });
        } else {
          for (let j = n; j >= 1; j--) { slots.push({ t: cur - j * 60000, x, w: slotW }); x += slotW; }
          slots.push({ t: cur, x, w: liveW, live: true });
        }
      }
      for (const s of slots) if (!s.live) s.d = s.w > 3 ? minuteData(s.t) : null;

      // one scale for every minute on the sheet, eased so the picture never jumps. Beyond 6 the pens leave the paper.
      let mx = 1;
      for (const s of slots) if (s.d) mx = Math.max(mx, Math.abs(s.d.r[s.d.top]));
      if (f) for (const sr of f.series) for (const q of sr.pts) if (Math.abs(q[1]) > mx) mx = Math.abs(q[1]);
      const target = nice(mx);
      scale = still.matches ? target : scale + (target - scale) * 0.14;
      if (Math.abs(target - scale) < 0.01) scale = target;
      const lim = (ph / 2 - 3) / half;
      const Y = (r) => mid - clamp(r / scale, -lim, lim) * half;   // where a flag or a pen head sits: always on the sheet
      const Yr = (r) => mid - clamp(r / scale, -4, 4) * half;      // where the line goes: a big move runs off at its true slope

      // rulings, and the scale down the left margin
      ctx.textBaseline = "middle"; ctx.lineWidth = 1;
      for (const kx of [-1, -0.5, 0, 0.5, 1]) {
        const y = Math.round(mid - kx * half) + 0.5;
        ctx.strokeStyle = kx === 0 ? K.hair3 : K.hair2; ctx.setLineDash(kx === 0 ? [] : [1, 4]);
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W, y); ctx.stroke(); ctx.setLineDash([]);
        const v = kx * target;
        ctx.font = FM(400, 12); ctx.fillStyle = K.text2; ctx.textAlign = "right";
        // On a phone the margin holds five characters. The one longer label, 0.75, goes without its times sign
        // so its plus or minus is never cut off at the edge of the screen.
        const lab = (v > 0 ? "+" : MINUS) + String(Number(Math.abs(v).toFixed(2)));
        ctx.fillText(kx === 0 ? "0" : compact && lab.length > 4 ? lab : lab + TIMES, padL - 8, y + 0.5);
      }

      if (!f || !slots.length) {
        ctx.font = FS(500, 14); ctx.fillStyle = K.text2; ctx.textAlign = "center";
        ctx.fillText("Reading the runner list", padL + span / 2, mid - 22);
        return;
      }

      const mine = new Set(opt.picks ? opt.picks() : []);
      const onSheet = (fn) => { ctx.save(); ctx.beginPath(); ctx.rect(0, top + 1, W, ph - 2); ctx.clip(); fn(); ctx.restore(); };
      const stamps = [];
      let liveSlot = null, said = null;
      ctx.lineJoin = "round"; ctx.lineCap = "round";

      for (const s of slots) {
        const x0 = s.x, x1 = s.x + s.w;
        // slot edge and the time under it
        ctx.strokeStyle = s.live ? K.hair3 : K.hair2; ctx.lineWidth = 1; ctx.setLineDash([]);
        ctx.beginPath(); ctx.moveTo(Math.round(x0) + 0.5, top); ctx.lineTo(Math.round(x0) + 0.5, top + ph); ctx.stroke();
        if (s.w > 44) {
          ctx.font = FM(s.live ? 500 : 400, 12); ctx.fillStyle = s.live ? K.text : K.text2; ctx.textAlign = "left"; ctx.textBaseline = "middle";
          ctx.fillText(hhmm(s.t), x0, top + ph + 14);
        }
        if (s.live && s.w > 120) {
          // seconds along both edges of the sheet, like the margin of chart paper
          ctx.fillStyle = K.hair3;
          for (let sec = 0; sec <= 60; sec++) {
            const x = Math.round(x0 + (sec / 60) * s.w), len = sec % 15 === 0 ? 8 : sec % 5 === 0 ? 5 : 3;
            ctx.fillRect(x, top, 1, len); ctx.fillRect(x, top + ph - len, 1, len);
          }
          ctx.font = FM(400, 12); ctx.fillStyle = K.text2;
          for (const sec of [15, 30, 45, 60]) {
            const x = x0 + (sec / 60) * s.w;
            if (sec === 60) { ctx.textAlign = "right"; ctx.fillText(":60", Math.min(W - 2, x + 11), top + ph + 14); }
            else { ctx.textAlign = "center"; ctx.fillText(":" + sec, x, top + ph + 14); }
          }
          ctx.strokeStyle = K.hair2; ctx.setLineDash([1, 4]);
          for (const sec of [15, 30, 45]) { const x = Math.round(x0 + (sec / 60) * s.w) + 0.5; ctx.beginPath(); ctx.moveTo(x, top + 9); ctx.lineTo(x, top + ph - 9); ctx.stroke(); }
          ctx.setLineDash([]);
        }

        if (!s.live) {
          // ---- a finished minute: a fan of 25 lines from level to each close
          const d = s.d;
          if (!d || s.w < 4) continue;
          const X = (sec) => x0 + (sec / 60) * s.w;
          const lay = (i, dashed) => {
            const p = d.w ? d.w.get(S.card.coins[i]) : null;
            if (p && p.length > 2) pen(ctx, soften(p), X, Yr, x0, mid, [60, d.r[i]], dashed);
            else if (!dashed) { ctx.moveTo(x0, mid); ctx.lineTo(x1, Yr(d.r[i])); }
          };
          onSheet(() => {
            ctx.strokeStyle = K.text; ctx.lineWidth = 1;
            ctx.globalAlpha = 0.26; ctx.beginPath(); for (let i = 0; i < d.r.length; i++) if (i !== d.win && d.r[i] !== null) lay(i, false); ctx.stroke();
            if (d.w) { ctx.globalAlpha = 0.2; ctx.setLineDash(DASH); ctx.beginPath(); for (let i = 0; i < d.r.length; i++) if (i !== d.win && d.r[i] !== null) lay(i, true); ctx.stroke(); ctx.setLineDash([]); }
            ctx.globalAlpha = 1;
            ctx.strokeStyle = d.kind === "won" ? K.accent : K.text; ctx.lineWidth = d.kind === "won" ? lw : 1.6;
            ctx.beginPath(); lay(d.win, false); ctx.stroke();
            if (d.w) { ctx.setLineDash(DASH); ctx.beginPath(); lay(d.win, true); ctx.stroke(); ctx.setLineDash([]); }
          });
          if (s.w >= 56) {
            const v = d.r[d.win];
            stamps.push({ x: x1 - 5, y: clamp(Y(v) + (v >= 0 ? -16 : 16), top + 13, top + ph - 13), parts: s.w >= 116 ? named(S.card.coins[d.win], v) : [[S.card.coins[d.win], "s", 600]], kind: d.kind });
          }
          continue;
        }

        // ---- the minute being written
        liveSlot = s;
        if (s.w < 6) continue;
        const X = (sec) => x0 + (sec / 60) * s.w;
        const down = S.feed === "down" && !f.frozen;
        const any = f.series.some((sr) => sr.pts.length);
        if (!any) {
          if (s.w > 150) { ctx.font = FS(500, 14); ctx.fillStyle = K.text2; ctx.textAlign = "center"; ctx.fillText(down ? "Prices paused, reconnecting" : "Reading Hyperliquid", x0 + s.w / 2, mid - 22); }
          continue;
        }
        const li = L.index, accent = L.marked;
        const lay = (sr, dashed) => pen(ctx, soften(sr.pts), X, Yr, x0, mid, down ? null : [f.frozen ? 60 : f.sec, sr.last], dashed);
        const both = (pick, alpha, dashAlpha) => {
          ctx.globalAlpha = alpha; ctx.beginPath(); for (const sr of f.series) if (pick(sr)) lay(sr, false); ctx.stroke();
          ctx.globalAlpha = dashAlpha; ctx.setLineDash(DASH); ctx.beginPath(); for (const sr of f.series) if (pick(sr)) lay(sr, true); ctx.stroke(); ctx.setLineDash([]);
          ctx.globalAlpha = 1;
        };
        onSheet(() => {
          ctx.strokeStyle = K.text; ctx.lineWidth = 1;
          both((sr) => sr.index !== li && !mine.has(sr.index), down ? 0.16 : 0.3, down ? 0.1 : 0.2);
          ctx.lineWidth = 1.6;
          both((sr) => sr.index !== li && mine.has(sr.index), down ? 0.45 : 0.95, down ? 0.3 : 0.6);
          if (li >= 0) {
            ctx.strokeStyle = accent ? K.accent : K.text; ctx.lineWidth = accent ? lw + 0.25 : 2;
            both((sr) => sr.index === li, down ? 0.5 : 1, down ? 0.4 : 0.8);
          }
        });
        if (down) { tag(ctx, [["Prices paused, reconnecting", "s", 500]], x0 + 10, top + 20, { fill: K.panel2, line: K.hair2, colour: K.text2, h: 24, px: 13 }); continue; }
        if (s.w < 150) continue;

        // What this browser did not see, said on the sheet, under the flags.
        if (!f.frozen) {
          const j = T.joined ? T.joined() : (f.series.find((sr) => sr.pts.length) || { pts: [[0]] }).pts[0][0];
          if (j !== null && j > LATE) {
            const a = "Joined at :" + two(j), b = "the earlier path was not recorded";
            ctx.font = FS(400, 12);
            const one = a + ", " + b;
            // on a narrow sheet the second line is kept short, so it stays clear of the flags at the pen
            const lines = ctx.measureText(one).width + 20 <= s.w ? [one] : [a + ",", "earlier path not recorded"];
            const tw = Math.max(...lines.map((t) => ctx.measureText(t).width));
            if (tw + 16 <= s.w) {
              // at the foot of the sheet, unless the leading pen is down there: then at the head, until it comes back up
              const hy = li >= 0 ? Y(f.series[li].last) : mid;
              if (hy > top + ph * 0.62) noteTop = true; else if (hy < mid + 4) noteTop = false;
              const y0 = noteTop ? top + 12 : top + ph - 12 - lines.length * 15;
              ctx.fillStyle = K.panel; ctx.fillRect(x0 + 4, y0 - 2, tw + 12, lines.length * 15 + 6);
              ctx.fillStyle = K.text2; ctx.textAlign = "left"; ctx.textBaseline = "middle";
              lines.forEach((t, q) => ctx.fillText(t, x0 + 10, y0 + 8 + q * 15));
            }
          }
        }

        // the pen carriage: one hairline with an index at the top, and a tick for every pen
        const hx = f.frozen ? x1 : X(f.sec), cx = Math.round(hx);
        ctx.fillStyle = K.text; ctx.globalAlpha = 0.75;
        ctx.fillRect(cx, top, 1, ph);
        if (f.frozen) ctx.fillRect(cx + 3, top, 1, ph); // the finishing line is double
        ctx.globalAlpha = 1;
        if (!f.frozen) { ctx.beginPath(); ctx.moveTo(cx - 5, top - 7); ctx.lineTo(cx + 6, top - 7); ctx.lineTo(cx + 0.5, top + 1); ctx.closePath(); ctx.fill(); }
        ctx.globalAlpha = 0.6;
        for (const sr of f.series) if (sr.pts.length && sr.index !== li) ctx.fillRect(cx - 2, Math.round(Y(sr.last)) - 1, 5, 1.5);
        ctx.globalAlpha = 1;
        // a square carriage tick at the leading pen
        if (li >= 0) {
          const y = Math.round(Y(f.series[li].last));
          ctx.fillStyle = K.panel; ctx.fillRect(cx - 5, y - 5, 11, 11);
          ctx.fillStyle = accent ? K.accent : K.text; ctx.fillRect(cx - 3, y - 3, 7, 7);
        }

        // flags: the leader, the next ones home, and anything of the player's
        const want = [];
        if (li >= 0) want.push(li);
        for (const i of f.order) { if (want.length >= (compact ? 2 : 3)) break; if (i !== li && Math.abs(f.series[i].last) > 0) want.push(i); }
        for (const i of mine) if (!want.includes(i)) want.push(i);
        const TH = 22;
        const heads = want.slice(0, 7).map((i) => ({ i, y: Y(f.series[i].last), ty: Y(f.series[i].last), lead: i === li }));
        heads.sort((a, b) => a.ty - b.ty);
        for (let j = 1; j < heads.length; j++) if (heads[j].ty - heads[j - 1].ty < TH + 2) heads[j].ty = heads[j - 1].ty + TH + 2;
        const over = heads.length ? heads[heads.length - 1].ty + TH / 2 - (top + ph - 4) : 0;
        if (over > 0) for (const h of heads) h.ty -= over;
        for (let j = 0; j < heads.length; j++) if (heads[j].ty - TH / 2 < top + 4) heads[j].ty = Math.max(heads[j].ty, top + 4 + TH / 2 + j * (TH + 2));
        let widest = 0;
        for (const h of heads) {
          const sr = f.series[h.i];
          h.parts = [];
          if (mine.has(h.i)) h.parts.push([(h.i + 1) + " ", "m", 500]);
          h.parts.push([sr.coin, "s", 600]);
          if (h.lead || !compact) h.parts.push([" " + sgn(h.lead ? L.reading : sr.last), "m", 500]);
          h.tw = Math.ceil(measure(ctx, h.parts, 12)) + 12;
          if (h.tw > widest) widest = h.tw;
        }
        const flip = f.frozen || hx + 12 + widest > W - 4;
        for (const h of heads) {
          const tx = flip ? hx - 12 : hx + 12;
          if (Math.abs(h.ty - h.y) > 3) { ctx.strokeStyle = K.hair3; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(flip ? hx - 5 : hx + 6, h.y); ctx.lineTo(tx, h.ty); ctx.stroke(); }
          if (h.lead && accent) tag(ctx, h.parts, tx, h.ty, { fill: K.accent, colour: K.onAccent, right: flip, h: TH - 2 });
          else tag(ctx, h.parts, tx, h.ty, { fill: K.panel2, line: h.lead || mine.has(h.i) ? K.text : K.hair2, colour: K.text, right: flip, h: TH - 2 });
        }

        if (f.frozen) said = call(L);
      }

      // the winners of the finished minutes, named over everything else
      for (const st of stamps) {
        if (st.kind === "won") tag(ctx, st.parts, st.x, st.y, { fill: K.accent, colour: K.onAccent, right: true, h: 20 });
        else tag(ctx, st.parts, st.x, st.y, { fill: K.panel2, line: K.text, colour: K.text, right: true, h: 20 });
      }

      // the call at the close: winner and margin, held with the finished minute
      if (said && liveSlot && liveSlot.w > 150) {
        const cut = said.head.indexOf(said.at), join = [[", ", "s", 400]];
        const head = cut < 0 ? [[said.head, "s", 600]] : [[said.head.slice(0, cut), "s", 600], [said.at, "m", 500], [said.head.slice(cut + said.at.length), "s", 600]];
        const tail = said.tail ? [[said.how, "s", 400], [said.margin.toFixed(2), "m", 500], [" from " + said.from, "s", 400]] : null;
        const hw = measure(ctx, head, 13), tw = tail ? measure(ctx, tail, 13) : 0, jw = tail ? measure(ctx, join, 13) : 0;
        const oneLine = !tail || hw + jw + tw + 24 <= liveSlot.w - 20;
        const bw = Math.ceil((oneLine ? hw + jw + tw : Math.max(hw, tw)) + 24), bh = oneLine ? 32 : 52;
        const bx = Math.max(4, Math.min(liveSlot.x + 10, W - padR - 10 - bw)), by = top + 10;
        box(ctx, bx, by, bw, bh, 6); ctx.fillStyle = K.panel2; ctx.fill();
        box(ctx, bx + 0.5, by + 0.5, bw - 1, bh - 1, 5.5); ctx.strokeStyle = K.hair3; ctx.lineWidth = 1; ctx.stroke();
        write(ctx, head, bx + 12, by + 16, 13, K.text);
        if (tail && oneLine) { write(ctx, join, bx + 12 + hw, by + 16, 13, K.text2); write(ctx, tail, bx + 12 + hw + jw, by + 16, 13, K.text2); }
        else if (tail) write(ctx, tail, bx + 12, by + 36, 13, K.text2);
      }

      // readout under the pointer
      if (hover && hover.y >= top && hover.y <= top + ph) {
        const s = slots.find((q) => hover.x >= q.x && hover.x <= q.x + q.w && q.w > 20);
        let title = null, rows = [], x = hover.x;
        if (s && !s.live && s.d) {
          title = [[hhmm(s.t), "m", 500], [" " + ((window.TremorTime && window.TremorTime.zone) || "UTC"), "s", 400]];
          const list = [s.d.win].concat(s.d.order.filter((i) => i !== s.d.win)).slice(0, 4);
          rows = list.map((i) => ({ coin: S.card.coins[i], v: s.d.r[i], on: i === s.d.win && s.d.kind === "won" }));
          if (s.d.kind === "won" && s.d.margin !== null) rows.push({ note: "Won by " + s.d.margin.toFixed(2) + " from " + S.card.coins[s.d.second] });
          x = s.x + s.w;
        } else if (s && s.live && f.series.some((sr) => sr.pts.length)) {
          const sec = clamp(((hover.x - s.x) / s.w) * 60, 0, f.frozen ? 60 : f.sec);
          title = [["At ", "s", 400], [":" + two(sec), "m", 500]];
          rows = f.series.map((sr) => ({ coin: sr.coin, v: valueAt(sr.pts, sec), i: sr.index })).filter((r) => r.v !== null).sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).slice(0, 5);
          if (!rows.length) rows = [{ note: "Not recorded" }];
          x = s.x + (sec / 60) * s.w;
        }
        if (title) {
          const cx = Math.round(x) + 0.5;
          ctx.strokeStyle = K.text2; ctx.lineWidth = 1; ctx.setLineDash([]); ctx.beginPath(); ctx.moveTo(cx, top); ctx.lineTo(cx, top + ph); ctx.stroke();
          const bw = 156, bh = 30 + rows.length * 19;
          let bx = cx + 12; if (bx + bw > W - 4) bx = cx - 12 - bw; if (bx < 4) bx = 4;
          const by = clamp(hover.y - bh / 2, top + 4, top + ph - bh - 4);
          box(ctx, bx, by, bw, bh, 6); ctx.fillStyle = K.panel2; ctx.fill();
          box(ctx, bx + 0.5, by + 0.5, bw - 1, bh - 1, 5.5); ctx.strokeStyle = K.hair3; ctx.stroke();
          measure(ctx, title, 12); write(ctx, title, bx + 10, by + 15, 12, K.text2);
          rows.forEach((r, q) => {
            const y = by + 35 + q * 19;
            if (r.note) { ctx.font = FS(400, 12); ctx.fillStyle = K.text2; ctx.textAlign = "left"; ctx.fillText(r.note, bx + 10, y + 0.5); return; }
            ctx.font = FS(r.on ? 600 : 500, 13); ctx.fillStyle = r.on ? K.accent : K.text; ctx.textAlign = "left"; ctx.fillText(r.coin, bx + 10, y + 0.5);
            ctx.font = FM(500, 12); ctx.textAlign = "right"; ctx.fillText(sgn(r.v) + TIMES, bx + bw - 10, y + 0.5);
          });
        }
      }
    };

    size();
    items.add(it); kick();
    describe();

    return {
      destroy() {
        items.delete(it); ro.disconnect(); io.disconnect(); clearInterval(timer);
        canvas.removeEventListener("pointermove", point); canvas.removeEventListener("pointerdown", point);
        canvas.removeEventListener("pointerleave", unpoint); canvas.removeEventListener("pointercancel", unpoint);
        alt.remove();
      }
    };
  }

  T.sheet = sheet;
  T.leader = () => leader();
  T.call = () => call();
})();
