// /race?r=<round> with the preview tags for that race in the HTML, so a link pasted into a chat or a post shows the
// winner. The page itself is site/race.html (copied into _race-template.js by qa/race-sync.mjs) and runs the same
// script. It needs a vercel.json rewrite from /race to this function. Without one, /race is the static page with
// generic tags and everything else still works.
const template = require("./_race-template.js");
const { build } = require("./race.js");

const ORIGIN = "https://tremor.markets";
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const MINUS = "−";
const hype = (wei) => {
  const v = Number(BigInt(wei)) / 1e18;
  if (v === 0) return "0 HYPE";
  const s = v >= 1 ? v.toFixed(3) : v >= 0.001 ? v.toFixed(4) : v.toPrecision(2);
  return (s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s) + " HYPE";
};

function tags(d, r) {
  const t = d && d.raceAt ? new Date(d.raceAt).toISOString().slice(11, 16) : "";
  let title = "A Tremor race", desc = "One minute race on 25 Hyperliquid markets: the winner, the pool and every runner's reading";
  if (d && d.status === "settled") {
    const w = d.runners[d.winner];
    title = w.coin + " won the " + t + " UTC race";
    desc = (w.reading !== null ? w.coin + " moved " + (w.move < 0 ? MINUS : "+") + Math.abs(w.move * 100).toFixed(3) + "% in the minute, " + w.reading.toFixed(2) + " times its usual move. " : "") + "Pool " + hype(d.pool) + (d.returnPerHype ? ", each 1 HYPE on the winner returned " + d.returnPerHype + " HYPE" : "") + ". Checked against Hyperliquid's candles on the page";
  } else if (d && d.status === "cancelled") { title = "The " + t + " UTC race was cancelled"; desc = d.cancel.text; }
  else if (d && d.status === "empty") { title = "Nobody entered the " + t + " UTC race"; desc = "No one backed a runner, so the race has no result"; }
  else if (d && ["open", "racing", "waiting", "stuck"].includes(d.status)) { title = "The " + t + " UTC race"; desc = "A one minute race on 25 Hyperliquid markets. The result is posted on chain after the minute ends"; }
  else if (d && d.status === "notfound") { title = "No such race"; desc = "There is no Tremor race with that number"; }
  const url = ORIGIN + "/race?r=" + r;
  const img = d && ["settled", "cancelled", "empty"].includes(d.status) ? ORIGIN + "/api/og?r=" + r : ORIGIN + "/og.png";
  return { title, desc, url, img };
}

function inject(html, m) {
  const set = (re, val) => { html = html.replace(re, (all, a, b) => a + esc(val) + b); };
  set(/(<title>)[^<]*(<\/title>)/, m.title + " · Tremor");
  set(/(<meta name="description" content=")[^"]*(">)/, m.desc);
  set(/(<link rel="canonical" href=")[^"]*(">)/, m.url);
  set(/(<meta property="og:url" content=")[^"]*(">)/, m.url);
  set(/(<meta property="og:title" content=")[^"]*(">)/, m.title);
  set(/(<meta property="og:description" content=")[^"]*(">)/, m.desc);
  set(/(<meta property="og:image" content=")[^"]*(">)/, m.img);
  set(/(<meta name="twitter:title" content=")[^"]*(">)/, m.title);
  set(/(<meta name="twitter:description" content=")[^"]*(">)/, m.desc);
  set(/(<meta name="twitter:image" content=")[^"]*(">)/, m.img);
  return html;
}

module.exports = async (req, res, opts = {}) => {
  const q = req.query || Object.fromEntries(new URL(req.url, "http://x").searchParams);
  const raw = String(q.r === undefined ? "" : q.r);
  let d = null, cache = "public, s-maxage=5";
  if (/^\d{1,9}$/.test(raw)) {
    try { d = await build(Number(raw), opts); cache = "public, s-maxage=" + d.cache + ", stale-while-revalidate=10"; } catch (e) { d = null; cache = "no-store"; }
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", cache);
  res.status(200).send(inject(template, tags(d, /^\d{1,9}$/.test(raw) ? raw : "")));
};
module.exports.inject = inject;
module.exports.tags = tags;
