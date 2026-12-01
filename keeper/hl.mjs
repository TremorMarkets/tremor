// Hyperliquid public data: markets, one minute candles, usual moves. No key needed.
// Everything that ends up on chain is computed in whole numbers so anyone can reproduce it exactly.
const API = process.env.HL_API || "https://api.hyperliquid.xyz/info";

export async function info(body, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
      if (r.ok) return await r.json();
      if (i >= tries) throw new Error("hyperliquid " + r.status);
    } catch (e) {
      if (i >= tries) throw e;
    }
    await new Promise((res) => setTimeout(res, 500 * (i + 1)));
  }
}

/** Perp markets by 24 hour volume, most traded first. */
export async function topMarkets(n = 40) {
  const [meta, ctx] = await info({ type: "metaAndAssetCtxs" });
  return meta.universe
    .map((u, i) => ({ coin: u.name, off: !!u.isDelisted, vol: Number(ctx[i].dayNtlVlm) }))
    .filter((m) => !m.off && m.vol > 0)
    .sort((a, b) => b.vol - a.vol)
    .slice(0, n)
    .map((m) => m.coin);
}

export async function candles(coin, startMs, endMs) {
  const cs = await info({ type: "candleSnapshot", req: { coin, interval: "1m", startTime: startMs, endTime: endMs } });
  if (!Array.isArray(cs)) throw new Error("bad candle answer for " + coin);
  return cs;
}

/** A plain decimal string as an integer times 1e8. Anything else is refused rather than guessed. */
export function toE8(s) {
  s = String(s);
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("not a plain decimal: " + s);
  const [a, b = ""] = s.split(".");
  return BigInt(a) * 100000000n + BigInt((b + "00000000").slice(0, 8));
}

/** Absolute move of one candle as a fraction times 1e16, in whole numbers. */
export function moveE16(o, c) {
  const O = toE8(o), C = toE8(c);
  if (O === 0n) throw new Error("zero open");
  return ((C > O ? C - O : O - C) * 10n ** 16n) / O;
}

export const MIN_HANDICAP = 1000;
const DAY = 24 * 3600000;

/**
 * Usual move from a list of per minute moves (times 1e16) inside [endMs - 24 h, endMs): their sum over 1440 minutes,
 * times 1e8, rounded. Minutes with no trade are not in the list and count as zero. This is the number on the card.
 */
export function handicapFrom(moves) {
  let sum = 0n;
  for (const m of moves) sum += m;
  const h = Number((sum / 1440n + 50000000n) / 100000000n);
  return Math.max(MIN_HANDICAP, Math.min(4000000000, h));
}

/**
 * The usual move since 1 Dec 2026: the day's one minute moves, weighted towards now. A minute's weight halves for
 * every HALF_LIFE_MIN minutes of age, so about 94% of the weight sits in the last hour. Minutes with no trade count
 * as zero, as before. The result is kept between 0.3 and 3 times the plain 24 hour mean, so a market that fell
 * silent cannot get a tiny number and one burst cannot give a huge one.
 *
 * Why: under the plain 24 hour mean, posted hourly, a market that woke up an hour ago was still measured against a
 * sleepy day, and the simplest reading of recent form beat a blind pick 67 races in 100 (qa/sim/handicap-fix.mjs,
 * 3,479 real minutes). Under this rule, posted every five minutes, that falls to about 59.
 *
 * entries: [minute start in ms, move times 1e16 as a BigInt] pairs. Floating point is used for the weights, so two
 * machines can differ in the last digit of the card; the card on chain is the one that counts.
 */
export const HALF_LIFE_MIN = 15;
export function handicapRecent(entries, endMs, halfLife = HALF_LIFE_MIN) {
  const r = Math.pow(0.5, 1 / halfLife);
  let sum = 0, daySum = 0n;
  for (const [t, mv] of entries) {
    if (t < endMs - DAY || t >= endMs) continue;
    const age = Math.round((endMs - 60000 - t) / 60000);     // 0 for the newest finished minute
    sum += Number(mv) * Math.pow(r, age);
    daySum += mv;
  }
  const weights = (1 - Math.pow(r, 1440)) / (1 - r);          // the weight of all 1,440 minutes, traded or not
  const day = Number(daySum) / 1440;
  const v = Math.min(3 * day, Math.max(0.3 * day, sum / weights));
  return Math.max(MIN_HANDICAP, Math.min(4000000000, Math.round(v / 1e8)));
}

/**
 * One request: the usual move of a market for the 24 hours before endMs (a minute edge). Returns null when the
 * market has under 23 hours of history, so a new listing cannot get a flattering small number.
 */
export async function handicap(coin, endMs) {
  const cs = await candles(coin, endMs - DAY, endMs - 1);
  if (cs.length < 60 || cs[0].t > endMs - 23 * 3600000) return null;
  return handicapRecent(cs.filter((k) => k.t < endMs).map((k) => [k.t, moveE16(k.o, k.c)]), endMs);
}

/** The first 25 of the most traded markets that have a full day of history, with their usual moves. */
export async function buildCard(endMs = Math.floor(Date.now() / 60000) * 60000, pauseMs = 1200) {
  const candidates = await topMarkets(40);
  const coins = [], caps = [];
  for (const c of candidates) {
    const h = await handicap(c, endMs);
    if (h !== null) { coins.push(c); caps.push(h); }
    if (coins.length === 25) break;
    await new Promise((res) => setTimeout(res, pauseMs));
  }
  if (coins.length < 25) throw new Error("only " + coins.length + " markets have a day of history");
  return { coins, caps, endMs };
}

/** Which square wins, the same arithmetic as Grid.settle. */
export function winnerOf(opens, closes, caps) {
  let best = 0n, w = 0;
  for (let i = 0; i < 25; i++) {
    const o = opens[i], c = closes[i];
    const s = ((c > o ? c - o : o - c) * 10n ** 26n) / o / BigInt(caps[i]);
    if (s > best) { best = s; w = i; }
  }
  return { winner: w, best };
}
