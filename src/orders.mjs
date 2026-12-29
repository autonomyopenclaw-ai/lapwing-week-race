// Turns the legs the strategy wants into orders the venue will take.
export const GROSS = 4; // notional held at entry, in multiples of equity; the venue caps a perpetual at 5
const KEEP = [3, 6]; // a position kept over midnight is sized back to GROSS once its multiple has left this range
const PIECE = 0.2; // an order may open at most 25 % of equity
const BAND = 0.05; // a leg this close to its size, as a fraction of equity, is left alone

/** Half the gross long the strongest coin, half short the weakest, as {coin: signed multiple of equity}. */
export function legsFrom(ranked, gross = GROSS) {
  return { [ranked[0].coin]: gross / 2, [ranked.at(-1).coin]: -gross / 2 };
}

/** Whether the coins held, {coin: signed notional / equity}, already are the legs wanted, so that a new day costs nothing. */
export function sameLegs(held, legs) {
  const coins = Object.keys(held), gross = coins.reduce((a, c) => a + Math.abs(held[c]), 0);
  return coins.length === Object.keys(legs).length && gross >= KEEP[0] && gross <= KEEP[1] && coins.every((c) => held[c] * (legs[c] ?? 0) > 0);
}

/** `qty` rounded down to the increment, as the decimal string an order carries. */
export function roundDown(qty, increment) {
  const digits = (String(increment).split('.')[1] ?? '').length;
  return (Math.floor(qty / Number(increment) + 1e-9) * Number(increment)).toFixed(digits);
}

/** Orders from `held` ({coin: signed quantity string}) to `legs`. Whatever shrinks a position goes first and frees margin. */
export function ordersFor({ equity, held, legs, prices, specs }) {
  const cuts = [], opens = [];
  for (const coin of new Set([...Object.keys(held), ...Object.keys(legs)])) {
    const px = prices[coin], spec = specs[coin];
    if (!(px > 0) || !spec) throw new Error(`no price or increment for ${coin}`);
    const text = held[coin] ?? '0', want = legs[coin] ?? 0;
    const closing = Number(text) > 0 ? 'sell' : 'buy';
    let has = (Number(text) * px) / equity;
    if (has !== 0 && has * want <= 0) {
      cuts.push({ coin, side: closing, qty: text.replace('-', '') }); // exactly what is held, so no dust is left
      has = 0;
    }
    const gap = want - has;
    if (Math.abs(gap) < BAND) continue;
    if (Math.abs(want) < Math.abs(has)) {
      cuts.push({ coin, side: closing, qty: roundDown((Math.abs(gap) * equity) / px, spec.qty_increment) });
      continue;
    }
    const pieces = Math.ceil(Math.abs(gap) / PIECE - 1e-9);
    const qty = roundDown((Math.abs(gap) * equity) / px / pieces, spec.qty_increment);
    if (Number(qty) >= Number(spec.min_qty)) for (let i = 0; i < pieces; i++) opens.push({ coin, side: gap > 0 ? 'buy' : 'sell', qty });
  }
  return [...cuts, ...opens];
}
