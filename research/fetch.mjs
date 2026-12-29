// Downloads 15-minute futures candles (Binance's public archive) into research/cache as [openTime, open, high, low, close].
// node research/fetch.mjs [first month, default 2024-01]
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COINS } from '../src/market.mjs';

const dir = new URL('./cache/', import.meta.url);
mkdirSync(dir, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'klines-'));
const base = 'https://data.binance.vision/data/futures/um';
const first = process.argv[2] ?? '2024-01';

const periods = [];
const today = new Date();
for (let d = new Date(`${first}-01T00:00:00Z`); ; d.setUTCMonth(d.getUTCMonth() + 1)) {
  const month = d.toISOString().slice(0, 7);
  if (month === today.toISOString().slice(0, 7)) break;
  periods.push(['monthly', month]);
}
for (let day = 1; day < today.getUTCDate(); day++) periods.push(['daily', `${today.toISOString().slice(0, 8)}${String(day).padStart(2, '0')}`]);

async function rows(coin, [kind, stamp]) {
  const name = `${coin}USDT-15m-${stamp}.zip`;
  const res = await fetch(`${base}/${kind}/klines/${coin}USDT/15m/${name}`);
  if (res.status === 404) return []; // not listed yet, or the day is not published
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const file = join(tmp, name);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return execFileSync('unzip', ['-p', file], { encoding: 'utf8', maxBuffer: 1 << 28 })
    .split('\n').filter((l) => /^\d/.test(l)).map((l) => l.split(',').slice(0, 5).map(Number));
}

for (const coin of COINS) {
  const out = [];
  for (let i = 0; i < periods.length; i += 8) out.push(...(await Promise.all(periods.slice(i, i + 8).map((p) => rows(coin, p)))).flat());
  out.sort((a, b) => a[0] - b[0]);
  writeFileSync(new URL(`${coin}.json`, dir), JSON.stringify(out));
  console.log(coin, out.length, out.length ? new Date(out[0][0]).toISOString() : '-', out.length ? new Date(out.at(-1)[0]).toISOString() : '-');
}
rmSync(tmp, { recursive: true });
