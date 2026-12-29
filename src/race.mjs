// The race as a stopping problem. The bounty scores a week by its eight UTC days: with g = (1+r)^-9 for a day's return r,
// score = -(365/9) ln(mean g). A day's gain therefore saturates and a day's loss compounds, and the prizes are steps, so
// how far to push a day depends on the days already banked and on those left. `makePlan` solves that backwards.

export const DAYS = 8; // the splits of the window; the first and the last are partial
const RF = 0.00011726; // the daily cash rate the venue deducts

/** What one day adds to the sum the score is taken from; 1 is a flat day, less is better. */
export const dayTerm = (r) => ((1 + r) / (1 + RF)) ** -9;
export const score = (sum, days = DAYS) => (-365 / 9) * Math.log(sum / days);

// The scores a paid place is expected to need, and what each step adds in dollars. The first four races' boards suggest
// them; nobody knows this one's, so each step is smoothed.
export const LADDER = [[0.3, 0.1], [6, 3], [10, 2], [13, 10], [15.5, 15], [18, 20]];

export function worth(s, ladder = LADDER, blur = 0.9) {
  let sum = 0;
  for (const [at, usd] of ladder) sum += usd / (1 + Math.exp((at - s) / blur));
  return sum;
}

const STEP = 0.02, TOP = 14;
const GAINS = [0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.1, 0.12, 0.14, 0.16, 0.18, 0.2, 0.25];
const LOSSES = [0.01, 0.015, 0.02, 0.025, 0.03, 0.035, 0.04, 0.05, 0.06, 0.07, 0.08, 0.1, 0.13, 0.16, 0.2];

/**
 * plan(day, sum) answers {gain, loss, value}: the day's take-profit and stop as fractions of the equity it opened with, or
 * gain 0 to stay flat. `day` counts from 0, `sum` is the total of dayTerm over the days before it. A day is taken as a fair
 * bet between its two levels less `cost` plus `edge`, both fractions of equity.
 */
export function makePlan({ cost = 0.005, edge = 0, ladder = LADDER, blur = 0.9, maxGain = 0.2, maxLoss = 0.1, days = DAYS } = {}) {
  const n = Math.round(TOP / STEP) + 1;
  const bets = [];
  for (const gain of GAINS) for (const loss of LOSSES) {
    if (gain > maxGain + 1e-9 || loss > maxLoss + 1e-9) continue;
    const p = Math.min(1, Math.max(0, (loss - cost + edge) / (gain + loss)));
    bets.push({ gain, loss, p, up: dayTerm(gain), down: dayTerm(-loss) });
  }
  const read = (row, sum) => {
    const x = Math.min(Math.max(sum / STEP, 0), n - 1.001), i = Math.floor(x);
    return row[i] + (x - i) * (row[i + 1] - row[i]);
  };
  const best = (next, sum) => {
    let top = { gain: 0, loss: 0, value: read(next, sum + dayTerm(0)) };
    for (const b of bets) {
      const value = b.p * read(next, sum + b.up) + (1 - b.p) * read(next, sum + b.down);
      if (value > top.value + 1e-9) top = { gain: b.gain, loss: b.loss, value };
    }
    return top;
  };
  const table = [];
  table[days] = Float64Array.from({ length: n }, (_, i) => worth(score(Math.max(i * STEP, 1e-6), days), ladder, blur));
  for (let d = days - 1; d >= 1; d--) table[d] = Float64Array.from({ length: n }, (_, i) => best(table[d + 1], i * STEP).value);
  return (day, sum) => best(table[Math.min(day, days - 1) + 1], sum);
}
