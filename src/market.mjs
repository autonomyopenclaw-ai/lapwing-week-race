// Prices from Hyperliquid's public info endpoint (no key): the venue predicted.gg quotes these perpetuals from.
export const COINS = ['AAVE', 'BTC', 'DOGE', 'ETH', 'HYPE', 'NEAR', 'SOL', 'XRP', 'ZEC'];
export const symbolOf = (coin) => `${coin}-PERP.HYPERLIQUID`;
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function info(body, { fetchFn = fetch, tries = 4 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetchFn('https://api.hyperliquid.xyz/info', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return await res.json();
      last = new Error(`Hyperliquid HTTP ${res.status}`);
    } catch (e) {
      last = e;
    }
    await sleep(500 * 2 ** i);
  }
  throw last;
}

/** Hourly closes of completed hours, oldest first, as [closing time, close]. */
export async function hourlyCloses(coin, count, now = Date.now(), opts) {
  const lastOpen = Math.floor(now / HOUR) * HOUR - HOUR;
  const rows = await info({ type: 'candleSnapshot', req: { coin, interval: '1h', startTime: lastOpen - (count + 2) * HOUR, endTime: now } }, opts);
  const bars = rows.filter((b) => b.t <= lastOpen).map((b) => [b.t + HOUR, Number(b.c)]).sort((a, b) => a[0] - b[0]);
  if (bars.at(-1)?.[0] !== lastOpen + HOUR) throw new Error(`${coin}: the last hour's bar is not in yet`);
  if (bars.length < count) throw new Error(`${coin}: only ${bars.length} hourly bars`);
  return bars.slice(-count);
}

/** Mid prices of the coins asked for. A missing one is an error, never a guess. */
export async function mids(coins = COINS, opts) {
  const all = await info({ type: 'allMids' }, opts);
  return Object.fromEntries(coins.map((c) => {
    const px = Number(all[c]);
    if (!(px > 0)) throw new Error(`no mid for ${c}`);
    return [c, px];
  }));
}
