// 1200 x 630 preview picture for one race: /api/og?r=<round>. Drawn with @vercel/og (satori and resvg, no browser).
// Only figures from /api/race go on it. If anything fails the caller is sent to the static /og.png.
const { build } = require("./race.js");
const fonts = require("./_og-fonts.js");

const GROUND = "#03070d", TEXT = "#eef5f7", TEXT2 = "#9bb0b8", ACCENT = "#6fcde8", ON_ACCENT = "#04181c", HAIR = "rgba(160,220,240,0.18)";
const MINUS = "−";

const h = (type, style, children) => ({ type, props: { style: { display: "flex", ...style }, children } });
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
const hype = (wei) => {
  const v = Number(BigInt(wei)) / 1e18;
  if (v === 0) return "0 HYPE";
  const s = v >= 1 ? v.toFixed(3) : v >= 0.001 ? v.toFixed(4) : v.toPrecision(2);
  return (s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s) + " HYPE";
};

function view(d) {
  const t = d && d.raceAt ? hhmm(d.raceAt) : "";
  let big = "Tremor", sub = "A one minute pool game on 25 Hyperliquid markets", reading = null, foot = "";
  if (d && d.status === "settled") {
    const w = d.runners[d.winner];
    big = w.coin;
    if (w.reading !== null) {
      const neg = w.move < 0;
      reading = (neg ? MINUS : "+") + w.reading.toFixed(2) + "×";
      sub = "Moved " + (neg ? MINUS : "+") + Math.abs(w.move * 100).toFixed(3) + "% in one minute, " + w.reading.toFixed(2) + " times its usual move";
    } else sub = "Best reading among the runners somebody backed";
    foot = "Pool " + hype(d.pool) + (d.returnPerHype ? ", returned " + d.returnPerHype + " per HYPE" : "");
  } else if (d && d.status === "cancelled") {
    big = "Cancelled"; sub = d.cancel.text; foot = "Pool " + hype(d.pool);
  } else if (d && d.status === "empty") {
    big = "No entries"; sub = "Nobody backed a runner in this race";
  } else if (d && ["open", "racing", "waiting", "stuck"].includes(d.status)) {
    big = d.status === "open" ? "Open" : d.status === "racing" ? "Racing" : "Waiting"; sub = d.status === "stuck" ? "No result was posted within an hour" : "The result is posted on chain after the minute ends";
    foot = "Pool so far " + hype(d.pool);
  } else if (d && d.status === "notfound") { big = "No such race"; sub = ""; }
  const size = big.length > 8 ? 120 : big.length > 5 ? 150 : 180;
  return h("div", { width: 1200, height: 630, background: GROUND, color: TEXT, fontFamily: "DM Sans", flexDirection: "column", padding: "56px 80px 56px" }, [
    h("div", { alignItems: "center", justifyContent: "space-between" }, [
      h("div", { alignItems: "center" }, [
        { type: "svg", props: { width: 52, height: 52, viewBox: "0 0 24 24", fill: "none", stroke: ACCENT, strokeWidth: 2, strokeLinecap: "round", style: { display: "flex" }, children: [
          { type: "path", props: { d: "M3.5 17a8.5 8.5 0 0 1 17 0" } }, { type: "path", props: { d: "M7.5 17a4.5 4.5 0 0 1 9 0" } }, { type: "circle", props: { cx: 12, cy: 17, r: 1, fill: ACCENT, stroke: "none" } }] } },
        h("div", { fontSize: 36, fontWeight: 600, marginLeft: 16, WebkitTextStroke: "1px " + TEXT }, "Tremor")
      ]),
      h("div", { fontSize: 28, color: TEXT2 }, t ? t + " UTC race" : "")
    ]),
    h("div", { flexGrow: 1, flexDirection: "column", justifyContent: "center" }, [
      h("div", { alignItems: "baseline" }, [
        h("div", { fontSize: size, fontWeight: 600, letterSpacing: -4, lineHeight: 1, WebkitTextStroke: "3px " + TEXT }, big),
        reading ? h("div", { fontFamily: "Geist Mono", fontSize: 84, fontWeight: 500, color: ON_ACCENT, background: ACCENT, padding: "0 20px", borderRadius: 8, marginLeft: 40 }, reading) : ""
      ].filter(Boolean)),
      sub ? h("div", { fontSize: 32, color: TEXT2, marginTop: 28 }, sub) : ""
    ].filter(Boolean)),
    h("div", { borderTop: "1px solid " + HAIR, paddingTop: 24, justifyContent: "space-between", fontSize: 30, alignItems: "center" }, [
      h("div", { color: TEXT }, foot || " "),
      h("div", { color: ACCENT, fontFamily: "Geist Mono", fontSize: 28 }, "tremor.markets")
    ])
  ]);
}

module.exports = async (req, res, opts = {}) => {
  const q = req.query || Object.fromEntries(new URL(req.url, "http://x").searchParams);
  const raw = String(q.r === undefined ? "" : q.r);
  try {
    let d = null;
    if (/^\d{1,9}$/.test(raw)) d = await build(Number(raw), opts);
    const { ImageResponse } = await import("@vercel/og");
    const img = new ImageResponse(view(d), {
      width: 1200, height: 630,
      fonts: [
        { name: "DM Sans", data: Buffer.from(fonts.sans, "base64"), weight: 400, style: "normal" },
        { name: "DM Sans", data: Buffer.from(fonts.sans, "base64"), weight: 600, style: "normal" },
        { name: "Geist Mono", data: Buffer.from(fonts.mono, "base64"), weight: 400, style: "normal" },
        { name: "Geist Mono", data: Buffer.from(fonts.mono, "base64"), weight: 500, style: "normal" }
      ]
    });
    const buf = Buffer.from(await img.arrayBuffer());
    const final = d && ["settled", "cancelled", "empty"].includes(d.status);
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", final ? "public, s-maxage=3600, stale-while-revalidate=86400" : "public, s-maxage=5");
    res.status(200).send(buf);
  } catch (e) {
    console.error("og failed", e && e.message);
    res.setHeader("Cache-Control", "no-store");
    res.writeHead ? res.writeHead(302, { Location: "/og.png" }) : res.status(302).setHeader("Location", "/og.png");
    res.end();
  }
};
module.exports.view = view;
