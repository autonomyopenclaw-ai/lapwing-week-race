// Which coin to hold: the one whose rise over 3, 7 and 14 days is largest in units of its own volatility.
export const HORIZONS = [72, 168, 336];
export const HOURS_NEEDED = 21 * 24 + 1;

/** Trend strength of one coin from its hourly closes, oldest first. */
export function trend(closes, horizons = HORIZONS) {
  const last = closes.length - 1;
  let sq = 0;
  for (let k = 1; k <= 21; k++) sq += Math.log(closes[last - (k - 1) * 24] / closes[last - k * 24]) ** 2;
  const vol = Math.sqrt(sq / 21);
  const z = horizons.reduce((a, h) => a + Math.log(closes[last] / closes[last - h]) / vol / Math.sqrt(h / 24), 0) / horizons.length;
  return { z, vol };
}

/** Coins ranked by trend, strongest rise first. */
export function rank(closesByCoin, horizons = HORIZONS) {
  return Object.entries(closesByCoin).map(([coin, closes]) => ({ coin, ...trend(closes, horizons) })).sort((a, b) => b.z - a.z);
}
