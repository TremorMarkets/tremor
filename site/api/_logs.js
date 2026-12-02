// Event logs near a moment in time.
//
// The chain makes about ten blocks a second, so a search "from the first block" grows by some 860,000 blocks a day
// and a node that limits the range of a search would refuse it. Here the block of a moment is estimated from the
// chain's recent pace and a window round it is searched first. Only when that finds nothing (a race settled or
// cancelled long after it was run, or a pace that has drifted) is the whole chain searched, as before.
const pace = { at: 0, n: 0, t: 0, perSec: 0 };

async function head(rpc) {
  if (pace.perSec > 0 && Date.now() - pace.at < 60000) return pace;
  const latest = await rpc("eth_getBlockByNumber", ["latest", false]);
  const n = parseInt(latest.number, 16), t = parseInt(latest.timestamp, 16);
  const back = Math.max(1, n - 50000);
  const old = await rpc("eth_getBlockByNumber", ["0x" + back.toString(16), false]);
  const dt = t - parseInt(old.timestamp, 16);
  Object.assign(pace, { at: Date.now(), n, t, perSec: dt > 0 ? (n - back) / dt : 10 });
  return pace;
}

/**
 * Logs matching `filter` (address and topics) emitted near `tSec`. `rpc` is (method, params) => result.
 * Looks from `before` seconds ahead of the moment to `after` seconds past it, widened by 3% of the distance looked
 * back because the pace is an average. Returns what the node returns for eth_getLogs.
 */
async function logsNear(rpc, filter, tSec, opts = {}) {
  const before = opts.before || 180, after = opts.after || 900;
  try {
    const h = await head(rpc);
    const est = (s) => Math.round(h.n - (h.t - s) * h.perSec);
    const slack = Math.round(Math.max(0, h.t - tSec) * h.perSec * 0.03);
    const from = Math.max(0, est(tSec - before) - slack), to = est(tSec + after) + slack;
    if (to >= from) {
      const logs = await rpc("eth_getLogs", [{ ...filter, fromBlock: "0x" + from.toString(16), toBlock: to >= h.n ? "latest" : "0x" + to.toString(16) }]);
      if (Array.isArray(logs) && logs.length) { logsNear.last = "window"; return logs; }
    }
  } catch (e) { /* the whole chain is searched below */ }
  logsNear.last = "whole chain";
  return rpc("eth_getLogs", [{ ...filter, fromBlock: process.env.GRID_FROM_BLOCK || "0x0", toBlock: "latest" }]);
}

module.exports = { logsNear };
