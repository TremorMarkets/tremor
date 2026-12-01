// Practice mode card: the 25 most traded Hyperliquid perps that have a full day of history, and each one's usual
// one minute move. Same whole number arithmetic as keeper/hl.mjs, so the practice board matches what the keeper
// would post. Cached for an hour at the edge, so visitors do not each pay for 26 Hyperliquid calls.
const API = "https://api.hyperliquid.xyz/info";
const DAY = 24 * 3600000;

async function post(body) {
  const r = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("hyperliquid " + r.status);
  return r.json();
}
function toE8(s) {
  s = String(s);
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error("not a plain decimal");
  const [a, b = ""] = s.split(".");
  return BigInt(a) * 100000000n + BigInt((b + "00000000").slice(0, 8));
}
async function usualMove(coin, endMs) {
  const cs = await post({ type: "candleSnapshot", req: { coin, interval: "1m", startTime: endMs - DAY, endTime: endMs - 1 } });
  if (!Array.isArray(cs) || cs.length < 60 || cs[0].t > endMs - 23 * 3600000) return null; // under a day of history
  let sum = 0n;
  for (const k of cs) {
    if (k.t >= endMs) continue;
    const o = toE8(k.o), c = toE8(k.c);
    if (o === 0n) return null;
    sum += ((c > o ? c - o : o - c) * 10n ** 16n) / o;
  }
  const h = Number((sum / 1440n + 50000000n) / 100000000n);
  return Math.max(1000, Math.min(4000000000, h));
}

module.exports = async (req, res) => {
  try {
    const [meta, ctx] = await post({ type: "metaAndAssetCtxs" });
    const candidates = meta.universe
      .map((u, i) => ({ coin: u.name, off: !!u.isDelisted, vol: Number(ctx[i].dayNtlVlm) }))
      .filter((m) => !m.off && m.vol > 0)
      .sort((a, b) => b.vol - a.vol)
      .slice(0, 35)
      .map((m) => m.coin);
    const endMs = Math.floor(Date.now() / 60000) * 60000;
    const coins = [], handicaps = [];
    for (let i = 0; i < candidates.length && coins.length < 25; i += 5) {
      const part = candidates.slice(i, i + 5);
      const caps = await Promise.all(part.map((c) => usualMove(c, endMs).catch(() => null)));
      part.forEach((c, k) => { if (caps[k] !== null && coins.length < 25) { coins.push(c); handicaps.push(caps[k]); } });
    }
    if (coins.length < 25) throw new Error("not enough markets");
    res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
    res.status(200).json({ at: new Date(endMs).toISOString(), coins, handicaps });
  } catch (e) {
    res.status(502).json({ error: "card unavailable" });
  }
};
