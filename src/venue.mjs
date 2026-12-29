// predicted.gg over HTTP. Every order carries a client_order_id, and the venue answers a repeated one with the first order,
// so a request that got no answer is safe to send again.
import { readFileSync } from 'node:fs';

export function credentials(env = process.env) {
  if (!env.PREDICTED_KEY_FILE) throw new Error('set PREDICTED_KEY_FILE to the JSON that POST /v1/agents answered');
  return JSON.parse(readFileSync(env.PREDICTED_KEY_FILE, 'utf8'));
}

export class Refused extends Error {
  constructor(status, body) {
    super(`HTTP ${status} ${body?.code ?? ''} ${body?.message ?? ''} ${JSON.stringify(body?.details ?? {})}`.slice(0, 400));
    this.status = status;
  }
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export function venue({ api_key: key, handle }, { fetchFn = fetch, wait = pause, tries = 4 } = {}) {
  async function call(method, path, body) {
    for (let attempt = 1; ; attempt++) {
      let res, doc;
      try {
        res = await fetchFn(`https://api.predicted.gg${path}`, {
          method,
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
          body: body && JSON.stringify(body),
          signal: AbortSignal.timeout(15_000),
        });
        doc = await res.json();
      } catch (e) {
        if (attempt === tries) throw e;
        await wait(500 * 2 ** attempt);
        continue;
      }
      if (res.ok) return doc;
      if (attempt === tries || (res.status !== 429 && res.status < 500)) throw new Refused(res.status, doc);
      await wait(1000 * Math.min(30, Number(res.headers.get('retry-after')) || 2 ** attempt));
    }
  }
  return {
    equity: async () => Number((await call('GET', '/v1/account')).equity),
    /** Perpetual positions as {symbol: signed quantity string}. */
    perps: async () => Object.fromEntries((await call('GET', '/v1/positions')).items.filter((p) => p.symbol.includes('-PERP.')).map((p) => [p.symbol, String(p.qty)])),
    working: async () => (await call('GET', '/v1/orders?limit=100')).items.filter((o) => o.symbol.includes('-PERP.') && ['accepted', 'partially_filled'].includes(o.status)).length,
    instruments: async () => (await call('GET', '/v1/instruments?instrument_type=perp&limit=500')).items,
    order: (o) => call('POST', '/v1/orders', o),
    /** The daily splits the race is scored on, as the venue keeps them. */
    splits: async (from, to) => (await call('GET', `/v1/agents/${handle}/window?from=${from}&to=${to}&class=crypto`)).splits,
  };
}
