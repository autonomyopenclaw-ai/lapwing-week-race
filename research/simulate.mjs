// Replays the race over history: every UTC day is a start, the bot joins two hours in, as it did live, and the week is scored
// as the bounty scores it. Same plan and signal code as the live bot. Levels are checked on 15-minute highs and lows, the
// stop first where a bar holds both, and a bar that opens past a level fills at its open.
// node research/simulate.mjs '<json overrides>' ...
import { readFileSync } from 'node:fs';
import { COINS } from '../src/market.mjs';
import { DAYS, dayTerm, makePlan, score, worth } from '../src/race.mjs';
import { GROSS, legsFrom, sameLegs } from '../src/orders.mjs';
import { HOURS_NEEDED, rank } from '../src/signal.mjs';

const BAR = 900_000, DAY = 86_400_000;
const SIDE = 0.00065; // taker fee 4.5 bp, plus 2 bp of spread and delay
const bars = Object.fromEntries(COINS.map((c) => [c, new Map(JSON.parse(readFileSync(new URL(`cache/${c}.json`, import.meta.url))).map((b) => [b[0], b])) ]));
const closeAt = (c, t) => bars[c].get(t - BAR)?.[4];

const ranks = new Map();
function rankAt(t, horizons) {
  const key = `${t}|${horizons}`;
  if (!ranks.has(key)) {
    const closes = {};
    for (const c of COINS) {
      if (!closeAt(c, t - (HOURS_NEEDED - 1) * 3_600_000)) continue;
      const xs = Array.from({ length: HOURS_NEEDED }, (_, i) => closeAt(c, t - (HOURS_NEEDED - 1 - i) * 3_600_000));
      if (xs.every(Boolean)) closes[c] = xs;
    }
    ranks.set(key, rank(closes, horizons));
  }
  return ranks.get(key);
}

/** The legs to hold as [coin, signed share of gross]. `pair` is what the bot trades; the others were compared with it. */
function pick(r, mode, keep) {
  const best = keep && r.slice(0, 2).some((x) => x.coin === keep) ? keep : r[0].coin;
  if (mode === 'best') return [[best, 1]];
  if (mode === 'pair') return Object.entries(legsFrom(r, 1));
  if (mode === 'two') return [[r[0].coin, 0.5], [r[1].coin, 0.5]];
  if (mode === 'three') return [[r[0].coin, 0.35], [r[1].coin, 0.35], [r.at(-1).coin, -0.3]];
  if (mode === 'four') return [[r[0].coin, 0.25], [r[1].coin, 0.25], [r.at(-1).coin, -0.25], [r.at(-2).coin, -0.25]];
  if (mode === 'any two') { const k = Math.floor(r[0].vol * 1e7); return [[r[k % r.length].coin, 0.5], [r[(k + 3) % r.length].coin, 0.5]]; } // a control
  if (mode === 'sign') { const x = r.toSorted((a, b) => Math.abs(b.z) - Math.abs(a.z))[0]; return [[x.coin, Math.sign(x.z)]]; }
  if (mode === 'wild') { const x = r.slice(0, 3).toSorted((a, b) => b.vol - a.vol)[0]; return [[x.coin, 1]]; }
  if (mode === 'coin') return [[r[(r.length * 7919 + Math.floor(r[0].vol * 1e7)) % r.length].coin, 1]]; // a control: any coin
  throw new Error(mode);
}

export function week(start, plan, { mode, gross, horizons, fixed }) {
  let equity = 1, sum = 1, legs = [], fills = 0; // the opening evening is a flat day
  const px = (c, t) => bars[c].get(t);
  for (let day = 1; day < DAYS; day++) {
    const midnight = start + (day - 1) * DAY;
    const from = day === 1 ? midnight + 2 * 3_600_000 : midnight, to = midnight + (day === DAYS - 1 ? 21.75 * 3_600_000 : DAY);
    const open = equity;
    const target = fixed ?? plan(day, sum);
    const close = (prices) => { for (const l of legs) { equity -= Math.abs(l.qty) * prices[l.coin] * SIDE; fills++; } legs = []; };
    if (!target.gain) close(Object.fromEntries(legs.map((l) => [l.coin, px(l.coin, from)[1]])));
    else {
      const want = pick(rankAt(from, horizons), mode, legs[0]?.coin);
      const held = Object.fromEntries(legs.map((l) => [l.coin, (l.qty * px(l.coin, from)[1]) / equity]));
      if (!sameLegs(held, Object.fromEntries(want))) {
        close(Object.fromEntries(legs.map((l) => [l.coin, px(l.coin, from)[1]])));
        legs = want.map(([coin, share]) => ({ coin, qty: (share * gross * equity) / px(coin, from)[1] }));
        for (const l of legs) { equity -= Math.abs(l.qty) * px(l.coin, from)[1] * SIDE; fills++; }
      }
      for (let t = from; t < to && legs.length; t += BAR) {
        const now = Object.fromEntries(legs.map((l) => [l.coin, px(l.coin, t)]));
        const move = (f) => legs.reduce((a, l) => a + l.qty * (f(now[l.coin], l.qty) - now[l.coin][1]), 0);
        const hi = open * (1 + target.gain), lo = open * (1 - target.loss);
        if (equity <= lo || equity >= hi) { close(Object.fromEntries(legs.map((l) => [l.coin, now[l.coin][1]]))); break; }
        // With two legs the bar's extremes need not coincide, so their sum overstates the range: use the closes alone
        // and fill at the level: the live bot looks every few seconds, not every 15 minutes.
        const worst = legs.length === 1 ? move((b, q) => (q > 0 ? b[3] : b[2])) : move((b) => b[4]);
        const top = legs.length === 1 ? move((b, q) => (q > 0 ? b[2] : b[3])) : worst;
        if (equity + worst <= lo) { equity = lo; close(Object.fromEntries(legs.map((l) => [l.coin, now[l.coin][4]]))); break; }
        if (equity + top >= hi) { equity = hi; close(Object.fromEntries(legs.map((l) => [l.coin, now[l.coin][4]]))); break; }
        equity += move((b) => b[4]);
      }
    }
    if (day === DAYS - 1) close(Object.fromEntries(legs.map((l) => [l.coin, px(l.coin, to - BAR)[4]])));
    sum += dayTerm(equity / open - 1);
    if (equity <= 0.05) return { s: -100, equity, fills };
  }
  return { s: score(sum), equity, fills };
}

export const starts = [];
for (let t = Date.parse('2024-01-23T00:00:00Z'); t + 7 * DAY <= Date.parse('2026-12-27T00:00:00Z'); t += DAY) starts.push(t);

export function run(o = {}) {
  const c = { mode: 'pair', gross: GROSS, horizons: [72, 168, 336], edge: 0, maxLoss: 0.2, ...o };
  const plan = makePlan({ cost: 2 * SIDE * c.gross, edge: c.edge, maxGain: c.maxGain, maxLoss: c.maxLoss, ladder: c.ladder });
  return starts.map((t) => week(t, plan, c));
}
export function describe(out) {
  const share = (f, xs = out) => `${((100 * xs.filter(f).length) / xs.length).toFixed(0)}%`.padStart(4);
  const usd = (xs) => (xs.reduce((a, r) => a + worth(r.s), 0) / xs.length).toFixed(2).padStart(6);
  const third = out.length / 3, mean = out.reduce((a, r) => a + r.equity - 1, 0) / out.length;
  return `$${usd(out)} |${[0, 1, 2].map((k) => usd(out.slice(k * third, (k + 1) * third))).join('')} | >0${share((r) => r.s > 0)} >6${share((r) => r.s > 6)} >10${share((r) => r.s > 10)} >13${share((r) => r.s > 13)} >18${share((r) => r.s > 18)} | mean ${(100 * mean).toFixed(1).padStart(5)}% fills ${(out.reduce((a, r) => a + r.fills, 0) / out.length).toFixed(0)}`;
}
if (process.argv[1]?.endsWith('simulate.mjs')) for (const arg of process.argv.slice(2)) console.log(arg.padEnd(46), describe(run(JSON.parse(arg))));
