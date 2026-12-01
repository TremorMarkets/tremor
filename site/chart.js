// Tremor charts. Canvas 2D, drawn from Tremor.frame(). Two renderers:
//   Tremor.chart.race(canvas, { picks: () => [indexes to emphasise] })   the 25 line race
//   Tremor.chart.spark(canvas, index)                                     one market, small
// Both return { destroy() }. Drawing stops while the tab is hidden or the canvas is off screen.
(() => {
  "use strict";
  const T = window.Tremor;
  const root = document.documentElement;
  const v = (name) => getComputedStyle(root).getPropertyValue(name).trim();
  const K = {};
  function readColours() {
    K.text = v("--text") || "#eef5f7"; K.text2 = v("--text-2") || "#9bb0b8"; K.text3 = v("--text-3") || "#64787f";
    K.hair = v("--hair") || "rgba(160,220,240,.10)"; K.hair2 = v("--hair-2") || "rgba(160,220,240,.18)";
    K.accent = v("--accent") || "#6fcde8"; K.onAccent = v("--on-accent") || "#04181c";
    K.panel = v("--panel") || "#07131a"; K.panel2 = v("--panel-2") || "#0b1c25";
    K.mono = v("--mono") || "monospace"; K.sans = v("--sans") || "sans-serif";
  }
  const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return "rgba(" + (n >> 16) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + a + ")"; };

  // ---------------------------------------------------------------- one loop for every chart on the page
  const items = new Set();
  let raf = 0;
  function loop(now) {
    raf = 0;
    if (document.visibilityState === "visible") {
      for (const it of items) if (it.visible && now - it.last >= it.every) { it.last = now; it.draw(now); }
    }
    if (items.size) raf = requestAnimationFrame(loop);
  }
  const kick = () => { if (!raf && items.size) raf = requestAnimationFrame(loop); };
  document.addEventListener("visibilitychange", kick);

  function mount(canvas, every, draw) {
    if (!K.text) readColours();
    const it = { canvas, every, draw, last: 0, visible: true, w: 0, h: 0, dpr: 1, ctx: canvas.getContext("2d") };
    const size = () => {
      const r = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (!r.width || !r.height) return;
      it.w = r.width; it.h = r.height; it.dpr = dpr;
      canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
      it.last = 0;
    };
    const ro = new ResizeObserver(size); ro.observe(canvas);
    const io = new IntersectionObserver((es) => { it.visible = es[0].isIntersecting; if (it.visible) kick(); }); io.observe(canvas);
    size();
    items.add(it); kick();
    it.destroy = () => { items.delete(it); ro.disconnect(); io.disconnect(); };
    return it;
  }

  // Monotone cubic through pixel points, so a line never overshoots its own samples.
  function curve(ctx, p) {
    const n = p.length;
    if (!n) return;
    ctx.moveTo(p[0][0], p[0][1]);
    if (n < 3) { for (let i = 1; i < n; i++) ctx.lineTo(p[i][0], p[i][1]); return; }
    const d = [], m = [];
    for (let i = 0; i < n - 1; i++) { const h = p[i + 1][0] - p[i][0]; d.push(h > 0 ? (p[i + 1][1] - p[i][1]) / h : 0); }
    m.push(d[0]);
    for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
    m.push(d[n - 2]);
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
      if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
    for (let i = 0; i < n - 1; i++) {
      const h = (p[i + 1][0] - p[i][0]) / 3;
      ctx.bezierCurveTo(p[i][0] + h, p[i][1] + m[i] * h, p[i + 1][0] - h, p[i + 1][1] - m[i + 1] * h, p[i + 1][0], p[i + 1][1]);
    }
  }

  // A price holds between trades and then jumps, which draws as stairs. Each inner sample is averaged with its
  // two neighbours (1.5 seconds) for drawing only. The first and last samples, and every figure, stay exact.
  function soften(pts) {
    const n = pts.length;
    if (n < 4) return pts;
    const out = new Array(n);
    out[0] = pts[0]; out[n - 1] = pts[n - 1];
    for (let i = 1; i < n - 1; i++) out[i] = [pts[i][0], (pts[i - 1][1] + pts[i][1] + pts[i + 1][1]) / 3];
    return out;
  }

  const signed = (x) => (x >= 0 ? "+" : "-") + Math.abs(x).toFixed(2);
  function valueAt(pts, sec) {
    if (!pts.length || sec < pts[0][0]) return null;
    let lo = 0, hi = pts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (pts[mid][0] <= sec) lo = mid; else hi = mid - 1; }
    return pts[lo][1];
  }
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  // ---------------------------------------------------------------- race
  function race(canvas, opts) {
    opts = opts || {};
    let scale = 1, hover = null;
    const onMove = (e) => { const r = canvas.getBoundingClientRect(); hover = { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const onLeave = () => { hover = null; };
    canvas.addEventListener("pointermove", onMove); canvas.addEventListener("pointerdown", onMove);
    canvas.addEventListener("pointerleave", onLeave); canvas.addEventListener("pointercancel", onLeave);

    const it = mount(canvas, 33, () => {
      const { ctx, w, h, dpr } = it;
      if (!w) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const narrow = w < 560;
      const L = narrow ? 46 : 52, R = narrow ? 14 : 100, Tp = 14, B = 26;
      const pw = w - L - R, ph = h - Tp - B, mid = Tp + ph / 2;
      const f = T.frame();
      ctx.font = "12px " + K.mono; ctx.textBaseline = "middle";

      if (f) scale += (f.scale - scale) * 0.12;
      if (Math.abs((f ? f.scale : 1) - scale) < 0.01 && f) scale = f.scale;
      const X = (s) => L + (s / 60) * pw;
      const Y = (r) => mid - Math.max(-1.25, Math.min(1.25, r / scale)) * (ph / 2);

      // grid
      ctx.lineWidth = 1;
      ctx.strokeStyle = K.hair; ctx.setLineDash([]);
      for (const s of [0, 15, 30, 45, 60]) { ctx.beginPath(); ctx.moveTo(Math.round(X(s)) + 0.5, Tp); ctx.lineTo(Math.round(X(s)) + 0.5, Tp + ph); ctx.stroke(); }
      ctx.setLineDash([2, 4]);
      const tgt = f ? f.scale : scale; // grid lines and labels use the round target value and slide while the scale eases
      for (const k of [-1, -0.5, 0.5, 1]) { const y = Math.round(Y(k * tgt)) + 0.5; if (y < Tp - 1 || y > Tp + ph + 1) continue; ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + pw, y); ctx.stroke(); }
      ctx.setLineDash([]);
      ctx.strokeStyle = K.hair2; ctx.beginPath(); ctx.moveTo(L, Math.round(mid) + 0.5); ctx.lineTo(L + pw, Math.round(mid) + 0.5); ctx.stroke();
      // axis labels
      ctx.fillStyle = K.text3; ctx.textAlign = "right";
      for (const k of [-1, -0.5, 0, 0.5, 1]) { const y = Y(k * tgt); if (y < Tp - 1 || y > Tp + ph + 1) continue; ctx.fillText(k === 0 ? "0" : (k > 0 ? "+" : "-") + String(Number((Math.abs(k) * tgt).toFixed(2))) + "x", L - 8, y); }
      ctx.textAlign = "center";
      for (const s of [0, 15, 30, 45, 60]) ctx.fillText(":" + String(s).padStart(2, "0"), X(s), Tp + ph + 14);

      if (!f || !f.series.some((s) => s.pts.length)) {
        ctx.fillStyle = K.text3; ctx.textAlign = "center"; ctx.font = "13px " + K.sans;
        ctx.fillText(T.state.feed === "down" ? "Prices paused" : "Reading Hyperliquid", L + pw / 2, mid - 18);
        return;
      }

      const mine = new Set(opts.picks ? opts.picks() : []);
      // With the feed down nothing is extended to "now": lines stop where the record stops, dimmed, under a label.
      const down = T.state.feed === "down" && !f.frozen;
      const dim = down ? 0.4 : 1;
      const px = (s) => { const p = soften(s.pts).map((q) => [X(q[0]), Y(q[1])]); if (!down) p.push([X(f.sec), Y(s.last)]); return p; };
      const joined = f.series[0].pts.length ? f.series[0].pts[0][0] : 0;
      // Only the leader and your own lines show the unrecorded start, as one dashed segment. The rest begin where the record begins.
      const stroke = (s, colour, width, alpha, leadIn) => {
        const p = px(s);
        ctx.globalAlpha = alpha; ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.lineJoin = "round"; ctx.lineCap = "round";
        if (joined > 1.5 && leadIn) { ctx.setLineDash([3, 4]); ctx.globalAlpha = alpha * 0.55; ctx.beginPath(); ctx.moveTo(X(0), mid); ctx.lineTo(p[0][0], p[0][1]); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = alpha; }
        ctx.beginPath(); curve(ctx, p); ctx.stroke();
        ctx.globalAlpha = 1;
        return p;
      };

      for (const s of f.series) if (s.index !== f.top && !mine.has(s.index)) stroke(s, K.text, 1, 0.26 * dim);
      for (const s of f.series) if (s.index !== f.top && mine.has(s.index)) stroke(s, K.text, 1.75, 0.95 * dim, true);

      const heads = [];
      if (f.top >= 0) {
        const s = f.series[f.top];
        const p = px(s);
        ctx.fillStyle = rgba(K.accent, 0.1); ctx.beginPath(); // a flat tint: no gradients anywhere on the site curve(ctx, p); ctx.lineTo(p[p.length - 1][0], mid); ctx.lineTo(p[0][0], mid); ctx.closePath(); ctx.fill();
        stroke(s, K.accent, 2.5, dim, true);
      }
      if (down) {
        ctx.font = "13px " + K.sans; ctx.textAlign = "center";
        const label = "Prices paused, reconnecting to Hyperliquid";
        const tw = ctx.measureText(label).width + 24;
        roundRect(ctx, L + pw / 2 - tw / 2, mid - 15, tw, 30, 8); ctx.fillStyle = K.panel2; ctx.fill(); ctx.strokeStyle = K.hair2; ctx.lineWidth = 1; ctx.stroke();
        ctx.fillStyle = K.text2; ctx.fillText(label, L + pw / 2, mid + 1);
        return;
      }

      // now line
      if (!f.frozen) { ctx.strokeStyle = K.hair2; ctx.setLineDash([3, 4]); ctx.beginPath(); ctx.moveTo(Math.round(X(f.sec)) + 0.5, Tp); ctx.lineTo(Math.round(X(f.sec)) + 0.5, Tp + ph); ctx.stroke(); ctx.setLineDash([]); }

      // heads and end tags: the leader, the next two, and anything of yours
      const want = [];
      if (f.top >= 0) want.push(f.top);
      for (const i of f.order) { if (want.length >= 3) break; if (i !== f.top && Math.abs(f.series[i].last) > 0) want.push(i); }
      for (const i of mine) if (!want.includes(i)) want.push(i);
      const hx = X(f.sec);
      for (const i of want.slice(0, 7)) heads.push({ i, y: Y(f.series[i].last), lead: i === f.top, mine: mine.has(i) });
      for (const hd of heads) {
        if (hd.lead) { ctx.fillStyle = rgba(K.accent, 0.25); ctx.beginPath(); ctx.arc(hx, hd.y, 8, 0, 6.3); ctx.fill(); }
        ctx.fillStyle = hd.lead ? K.accent : K.text; ctx.beginPath(); ctx.arc(hx, hd.y, hd.lead ? 3.5 : 2.5, 0, 6.3); ctx.fill();
      }
      const TH = 20;
      const sorted = heads.map((hd) => ({ hd, ty: hd.y })).sort((a, b) => a.ty - b.ty);
      for (let k = 1; k < sorted.length; k++) if (sorted[k].ty - sorted[k - 1].ty < TH + 3) sorted[k].ty = sorted[k - 1].ty + TH + 3;
      const over = sorted.length ? sorted[sorted.length - 1].ty + TH / 2 - (Tp + ph) : 0;
      if (over > 0) for (const t of sorted) t.ty -= over;
      for (const t of sorted) if (t.ty - TH / 2 < Tp) t.ty = Tp + TH / 2;
      ctx.font = "500 12px " + K.mono; ctx.textAlign = "left";
      // Tags sit to the right of the heads. On a narrow chart, once the widest would not fit, they all move left together.
      let widest = 0;
      for (const t of sorted) {
        const s = f.series[t.hd.i];
        t.label = t.hd.lead || !narrow ? s.coin + " " + signed(s.last) : s.coin;
        t.tw = Math.ceil(ctx.measureText(t.label).width) + 14;
        if (t.tw > widest) widest = t.tw;
      }
      const flip = narrow && hx + 12 + widest > w - 2;
      for (const t of sorted) {
        const label = t.label, tw = t.tw;
        let tx = flip ? hx - 12 - tw : Math.min(hx + 12, w - tw - 2);
        if (Math.abs(t.ty - t.hd.y) > 3) { ctx.strokeStyle = K.hair2; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(tx > hx ? hx + 4 : hx - 4, t.hd.y); ctx.lineTo(tx > hx ? tx : tx + tw, t.ty); ctx.stroke(); }
        roundRect(ctx, tx, t.ty - TH / 2, tw, TH, 5);
        if (t.hd.lead) { ctx.fillStyle = K.accent; ctx.fill(); ctx.fillStyle = K.onAccent; }
        else { ctx.fillStyle = K.panel2; ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = t.hd.mine ? K.text : K.hair2; ctx.stroke(); ctx.fillStyle = t.hd.mine ? K.text : K.text2; }
        ctx.fillText(label, tx + 7, t.ty + 0.5);
      }

      if (joined > 8 && !f.frozen) { ctx.font = "12px " + K.sans; ctx.fillStyle = K.text3; ctx.textAlign = "left"; ctx.fillText("Joined at :" + String(Math.floor(joined)).padStart(2, "0") + (narrow ? "" : ", earlier path not recorded"), L + 8, Tp + 10); }

      // hover
      if (hover && hover.x >= L && hover.x <= L + pw && hover.y >= Tp && hover.y <= Tp + ph) {
        const sec = Math.min(f.sec, ((hover.x - L) / pw) * 60);
        const rows = f.series.map((s) => ({ coin: s.coin, val: valueAt(s.pts, sec) })).filter((r) => r.val !== null).sort((a, b) => Math.abs(b.val) - Math.abs(a.val)).slice(0, 5);
        const cx = Math.round(X(sec)) + 0.5;
        ctx.strokeStyle = K.text3; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(cx, Tp); ctx.lineTo(cx, Tp + ph); ctx.stroke();
        if (rows.length) {
          const bw = 132, bh = 26 + rows.length * 18;
          let bx = cx + 12; if (bx + bw > w - 4) bx = cx - 12 - bw;
          const by = Math.max(Tp, Math.min(Tp + ph - bh, hover.y - bh / 2));
          roundRect(ctx, bx, by, bw, bh, 8); ctx.fillStyle = K.panel2; ctx.fill(); ctx.strokeStyle = K.hair2; ctx.stroke();
          ctx.font = "12px " + K.mono; ctx.fillStyle = K.text3; ctx.textAlign = "left";
          ctx.fillText("At :" + String(Math.floor(sec)).padStart(2, "0"), bx + 10, by + 14);
          rows.forEach((r, k) => {
            const y = by + 32 + k * 18;
            ctx.fillStyle = k === 0 ? K.accent : K.text2; ctx.textAlign = "left"; ctx.fillText(r.coin, bx + 10, y);
            ctx.textAlign = "right"; ctx.fillText(signed(r.val) + "x", bx + bw - 10, y);
          });
        }
      }
    });
    return { destroy() { it.destroy(); canvas.removeEventListener("pointermove", onMove); canvas.removeEventListener("pointerdown", onMove); canvas.removeEventListener("pointerleave", onLeave); canvas.removeEventListener("pointercancel", onLeave); } };
  }

  // ---------------------------------------------------------------- spark
  function spark(canvas, index) {
    const it = mount(canvas, 160, () => {
      const { ctx, w, h, dpr } = it;
      if (!w) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const f = T.frame();
      const mid = h / 2;
      ctx.lineWidth = 1; ctx.strokeStyle = K.hair2; ctx.beginPath(); ctx.moveTo(0, Math.round(mid) + 0.5); ctx.lineTo(w, Math.round(mid) + 0.5); ctx.stroke();
      if (!f) return;
      const s = f.series[index];
      if (!s) return;
      const X = (sec) => (sec / 60) * w;
      const Y = (r) => mid - Math.max(-1, Math.min(1, r / f.scale)) * (h / 2 - 2);
      if (s.prev && s.prev.length) {
        ctx.globalAlpha = 0.16; ctx.strokeStyle = K.text; ctx.lineWidth = 1; ctx.beginPath();
        curve(ctx, s.prev.map((q) => [X(q[0]), Y(q[1])]).concat([[w, Y(s.prev[s.prev.length - 1][1])]])); ctx.stroke(); ctx.globalAlpha = 1;
      }
      if (!s.pts.length) return;
      const lead = index === f.top;
      const p = soften(s.pts).map((q) => [X(q[0]), Y(q[1])]).concat([[X(f.sec), Y(s.last)]]);
      const colour = lead ? K.accent : K.text;
      ctx.fillStyle = rgba(lead ? K.accent : "#eef5f7", lead ? 0.16 : 0.07);
      ctx.beginPath(); curve(ctx, p); ctx.lineTo(p[p.length - 1][0], mid); ctx.lineTo(p[0][0], mid); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = colour; ctx.lineWidth = 1.5; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.globalAlpha = lead ? 1 : 0.85;
      ctx.beginPath(); curve(ctx, p); ctx.stroke(); ctx.globalAlpha = 1;
      ctx.fillStyle = colour; ctx.beginPath(); ctx.arc(p[p.length - 1][0], p[p.length - 1][1], 2, 0, 6.3); ctx.fill();
    });
    return { destroy: it.destroy };
  }

  T.chart = { race, spark, signed };
})();
