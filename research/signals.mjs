// Does the sign or the rank of a coin's past return say anything about its next day? One line per rule: the mean next-day
// return taken by the rule, before costs, with its t-value, over the whole history and in three equal parts.
import { readFileSync } from 'node:fs';
import { COINS } from '../src/market.mjs';

const STEP = 96; // a day of 15-minute bars
const data = Object.fromEntries(COINS.map((c) => [c, new Map(JSON.parse(readFileSync(new URL(`cache/${c}.json`, import.meta.url))).map((b) => [b[0], b[4]]))]));
const times = [...data.BTC.keys()].filter((t) => t % 86_400_000 === 0);
const at = (c, t) => data[c].get(t - 900_000); // the close of the bar that ends at t

const rules = {};
const note = (name, i, x) => (rules[name] ??= []).push([i, x]);
times.forEach((t, i) => {
  if (i < 60 || i + 1 >= times.length) return;
  for (const hours of [12, 24, 72, 168, 336, 672]) {
    const seen = COINS.flatMap((c) => {
      const p = at(c, t), q = at(c, t - hours * 3_600_000), n = at(c, t + STEP * 900_000);
      if (!p || !q || !n) return [];
      let v = 0;
      for (let k = 1; k <= 21; k++) v += Math.log((at(c, t - (k - 1) * 86_400_000) ?? p) / (at(c, t - k * 86_400_000) ?? p)) ** 2;
      const vol = Math.sqrt(v / 21);
      return [{ c, z: Math.log(p / q) / vol / Math.sqrt(hours / 24), vol, next: n / p - 1 }];
    });
    const wild = seen.toSorted((a, b) => b.vol - a.vol)[0];
    const strong = seen.toSorted((a, b) => Math.abs(b.z) - Math.abs(a.z))[0];
    const move = seen.toSorted((a, b) => Math.abs(b.z) * b.vol - Math.abs(a.z) * a.vol)[0];
    const best = seen.toSorted((a, b) => b.z - a.z);
    note(`wildest coin, with its ${hours}h trend`, i, Math.sign(wild.z) * wild.next);
    note(`strongest |trend| ${hours}h`, i, Math.sign(strong.z) * strong.next);
    note(`largest vol x |trend| ${hours}h`, i, Math.sign(move.z) * move.next);
    note(`long best less short worst ${hours}h`, i, (best[0].next - best.at(-1).next) / 2);
    note(`long the best ${hours}h`, i, best[0].next);
    const zec = seen.find((s) => s.c === 'ZEC');
    note(`ZEC with its ${hours}h trend`, i, Math.sign(zec.z) * zec.next);
  }
});
const stat = (xs) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length, sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
  return `${(100 * m).toFixed(2).padStart(6)}% t${((m / sd) * Math.sqrt(xs.length)).toFixed(1).padStart(5)}`;
};
for (const [name, xs] of Object.entries(rules).sort()) {
  const third = times.length / 3;
  console.log(name.padEnd(42), stat(xs.map((x) => x[1])), '|', [0, 1, 2].map((k) => stat(xs.filter((x) => Math.floor(x[0] / third) === k).map((x) => x[1]))).join(' | '));
}
