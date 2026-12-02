// Price memory for the keeper: the last hour of candles per market (for settling) and 24 hours of one minute moves
// per market (for the usual move). Kept apart from keeper.mjs so it can be tested with a made up clock and feed.
//
// The rule this file exists to keep: a usual move is only computed from history that is COMPLETE for the 24 hours
// ending now. History for a market is topped up by every sweep that includes it. A market that is not swept for a
// while (a candidate that was not picked, a market dropped from the list, any market after a long outage) has a hole.
// A hole would count as "did not move", give a tiny usual move and make that market win nearly every minute. So each
// market remembers the time its history is complete up to, and anything behind is topped up or loaded again first.
import { moveE16, handicapFrom, handicapRecent } from "./hl.mjs";

export function makeHistory({ candles, now = () => Date.now(), windowMin = 60, log = () => {} }) {
  const recent = new Map();     // coin -> { map: Map(t -> {o, c}), lastT, from }   from the latest sweep
  const hist = new Map();       // coin -> Map(t -> move times 1e16)
  const loadedFrom = new Map(); // coin -> earliest minute the history covers
  const histTo = new Map();     // coin -> time the history is complete up to
  const loadQueue = [];
  const FRESH = 5 * 60000;

  /** Can a sweep still join up with what we hold, or is the gap longer than one sweep reads? */
  const reachable = (coin) => hist.has(coin) && histTo.get(coin) >= now() - (windowMin - 2) * 60000;
  const drop = (coin) => { hist.delete(coin); loadedFrom.delete(coin); histTo.delete(coin); };

  async function sweep(coins) {
    const end = now(), start = end - windowMin * 60000;
    for (let i = 0; i < coins.length; i += 5) {
      await Promise.all(coins.slice(i, i + 5).map(async (coin) => {
        try {
          const cs = await candles(coin, start, end);
          const map = new Map();
          let lastT = 0;
          for (const k of cs) { map.set(k.t, { o: k.o, c: k.c }); if (k.t > lastT) lastT = k.t; }
          recent.set(coin, { map, lastT, from: start });
          const h = hist.get(coin);
          if (!h) return;
          // This read starts after the point our history is complete up to: there is a hole. Load the day again.
          if (start > histTo.get(coin)) { drop(coin); queueLoad(coin); return; }
          // A candle is finished once its minute has ended. (Waiting for a newer candle to exist dropped the newest
          // finished minute of a market that had not traded yet in the minute now running.)
          for (const k of cs) if (k.t + 60000 <= end) h.set(k.t, moveE16(k.o, k.c));
          histTo.set(coin, end);
        } catch (e) { recent.delete(coin); log("read failed for", coin, e.shortMessage || e.message || String(e)); }
      }));
    }
  }

  async function loadHistory(coin) {
    const end = now();
    const cs = await candles(coin, end - 24 * 3600000 - 5 * 60000, end);
    const m = new Map();
    let lastT = 0;
    for (const k of cs) if (k.t > lastT) lastT = k.t;
    for (const k of cs) if (k.t + 60000 <= end) m.set(k.t, moveE16(k.o, k.c));
    hist.set(coin, m);
    loadedFrom.set(coin, cs.length ? cs[0].t : Infinity);
    histTo.set(coin, end);
  }

  /** Ask for a market's day of history, unless we hold one that a sweep can still bring up to date. */
  function queueLoad(coin) {
    if (loadQueue.includes(coin) || reachable(coin)) return;
    loadQueue.push(coin);
  }

  /** History that covers the 24 hours ending at endMs with no hole. */
  const fullDay = (coin, endMs) => hist.has(coin) && loadedFrom.get(coin) <= endMs - 23 * 3600000 && histTo.get(coin) >= endMs - FRESH;
  /** Held, but not swept in the last few minutes. A sweep of these brings them up to date. */
  const behind = (coins, endMs) => coins.filter((c) => reachable(c) && histTo.get(c) < endMs - FRESH);

  /** The number that goes on the card: the day's moves weighted towards now (see handicapRecent in hl.mjs). */
  function usualMove(coin, endMs) {
    return handicapRecent(hist.get(coin), endMs);
  }

  function prune() {
    const cut = now() - 25 * 3600000;
    for (const m of hist.values()) for (const t of m.keys()) if (t < cut) m.delete(t);
  }

  /** Everything needed to carry on after a restart without reading the day again, as plain JSON. */
  function dump() {
    const coins = {};
    for (const [coin, m] of hist) coins[coin] = { from: Number.isFinite(loadedFrom.get(coin)) ? loadedFrom.get(coin) : null, to: histTo.get(coin), t: [...m.keys()], v: [...m.values()].map(String) };
    return { savedAt: now(), coins };
  }
  /** Take back a dump. A market is kept only if a sweep can still join up with it; the rest are read again. */
  function restore(d) {
    let kept = 0;
    if (!d || !d.coins) return 0;
    for (const [coin, o] of Object.entries(d.coins)) {
      if (!o || !Array.isArray(o.t) || !(o.to >= now() - (windowMin - 2) * 60000)) continue;
      const m = new Map();
      for (let i = 0; i < o.t.length; i++) m.set(o.t[i], BigInt(o.v[i]));
      hist.set(coin, m); loadedFrom.set(coin, o.from === null ? Infinity : o.from); histTo.set(coin, o.to);
      kept++;
    }
    return kept;
  }

  return { recent, hist, histTo, loadQueue, sweep, loadHistory, queueLoad, fullDay, behind, usualMove, prune, dump, restore };
}
