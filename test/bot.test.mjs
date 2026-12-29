import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nonce } from '../src/bind.mjs';
import { FLAT_AT, makeBot } from '../src/bot.mjs';
import { COINS, HOUR, symbolOf } from '../src/market.mjs';
import { ordersFor, roundDown, sameLegs } from '../src/orders.mjs';
import { dayTerm, makePlan, score, worth } from '../src/race.mjs';
import { HOURS_NEEDED, rank } from '../src/signal.mjs';
import { venue } from '../src/venue.mjs';

const specs = Object.fromEntries(COINS.map((c) => [c, { symbol: symbolOf(c), qty_increment: '0.01', min_qty: '0.01' }]));

/** A venue that fills market orders at once, without fees, at prices the test sets. */
function rig(start = '2026-12-29T01:00:00Z', { refuse = () => false } = {}) {
  const w = { t: Date.parse(start), px: Object.fromEntries(COINS.map((c) => [c, 100])), cash: 100_000, qty: {}, sent: [], splits: [], up: 'ZEC', down: 'DOGE' };
  const equity = () => w.cash + Object.entries(w.qty).reduce((a, [c, q]) => a + q * w.px[c], 0);
  const api = {
    equity: async () => equity(),
    perps: async () => Object.fromEntries(Object.entries(w.qty).filter(([, q]) => q).map(([c, q]) => [symbolOf(c), q.toFixed(2)])),
    working: async () => 0,
    instruments: async () => Object.values(specs),
    splits: async () => w.splits,
    order: async (o) => {
      w.sent.push(o);
      if (refuse(o, w)) throw Object.assign(new Error('size_cap'), { status: 422 });
      const c = o.symbol.split('-')[0], q = Number(o.qty) * (o.side === 'buy' ? 1 : -1);
      w.qty[c] = Number(((w.qty[c] ?? 0) + q).toFixed(2));
      w.cash -= q * w.px[c];
      return { order: { ...o, status: 'filled' } };
    },
  };
  const market = {
    mids: async (cs) => Object.fromEntries(cs.map((c) => [c, w.px[c]])),
    hourlyCloses: async (c, n) => Array.from({ length: n }, (_, i) => [i * HOUR, 100 * Math.exp((c === w.up ? 1 : c === w.down ? -1 : 0) * i * 0.0005 + 0.01 * Math.sin(i))]),
  };
  const settle = async (bot, n = 2) => { for (let i = 0; i < n; i++) { w.last = await bot.tick(); w.t += 64_000; } return w.last; };
  const file = join(mkdtempSync(join(tmpdir(), 'bot-')), 'state.json');
  const make = () => makeBot({ api, commit8: 'abcdef12', file, now: () => w.t, market, log: () => {} });
  return { w, make, file, equity, settle, bot: make() };
}

test('the score is the bounty\'s formula', () => {
  const rf = 0.00011726, r = [0, 0.05, -0.02, 0.01];
  const mean = r.reduce((a, x) => a + ((1 + x) / (1 + rf)) ** -9, 0) / 4;
  assert.ok(Math.abs(score(r.reduce((a, x) => a + dayTerm(x), 0), 4) - (365 / -9) * Math.log(mean)) < 1e-9);
  assert.ok(Math.abs(score(8 * dayTerm(rf))) < 1e-9, 'cash scores zero');
});

test('the plan never does worse than staying flat, and banks a lead that is worth nothing more', () => {
  const plan = makePlan({ cost: 0.005 });
  for (const sum of [3, 5, 6, 7, 8]) assert.ok(plan(7, sum).value >= worth(score(sum + dayTerm(0))) - 0.02); // the table is interpolated
  const only = makePlan({ cost: 0.005, ladder: [[6, 3]], blur: 0.1 });
  assert.equal(only(7, 5.2).gain, 0, 'already past the only step');
  assert.ok(only(7, 6.2).gain > 0, 'one good day short of it');
});

test('the plan holds less value the worse the days behind it', () => {
  const plan = makePlan();
  for (let d = 1; d < 8; d++) for (let s = 1; s < 12; s += 0.5) assert.ok(plan(d, s).value >= plan(d, s + 0.5).value - 1e-6);
});

test('trend ranks the coin that rose most for its volatility first', () => {
  const path = (drift, wobble) => Array.from({ length: HOURS_NEEDED }, (_, i) => 100 * Math.exp(drift * i + wobble * Math.sin(i / 9)));
  assert.deepEqual(rank({ flat: path(0, 0.02), up: path(0.001, 0.02), wild: path(0.001, 0.2), down: path(-0.001, 0.02) }).map((r) => r.coin).filter((c) => c !== 'wild'), ['up', 'flat', 'down']);
});

test('quantities are rounded down to the increment', () => {
  assert.equal(roundDown(1.2399, '0.01'), '1.23');
  assert.equal(roundDown(0.3, '0.1'), '0.3');
  assert.equal(roundDown(17588.9, '1'), '17588');
});

test('orders: closes come first and in full, and no opening order passes 25 % of equity', () => {
  const orders = ordersFor({ equity: 1000, held: { SOL: '-3.333', ZEC: '2' }, legs: { ZEC: 2, DOGE: -2 }, prices: { SOL: 100, ZEC: 100, DOGE: 100 }, specs });
  assert.deepEqual(orders[0], { coin: 'SOL', side: 'buy', qty: '3.333' });
  const total = (c) => orders.filter((o) => o.coin === c).reduce((a, o) => a + Number(o.qty), 0);
  assert.ok(Math.abs(total('ZEC') - 18) < 0.1 && Math.abs(total('DOGE') - 20) < 0.1);
  assert.ok(orders.slice(1).every((o) => Number(o.qty) * 100 <= 250));
});

test('a kept book is sized again once its leverage has drifted too far', () => {
  assert.ok(sameLegs({ ZEC: 2.4, DOGE: -2.5 }, { ZEC: 2, DOGE: -2 }));
  assert.ok(!sameLegs({ ZEC: 3.4, DOGE: -3.1 }, { ZEC: 2, DOGE: -2 }));
  assert.ok(!sameLegs({ ZEC: 1.4, DOGE: -1.3 }, { ZEC: 2, DOGE: -2 }));
  assert.ok(!sameLegs({ ZEC: -2, DOGE: 2 }, { ZEC: 2, DOGE: -2 }));
  assert.ok(!sameLegs({ ZEC: 2 }, { ZEC: 2, DOGE: -2 }));
});

test('a day: enter the pair, hold, take the target, stay flat, start again after midnight', async () => {
  const { settle, w, bot } = rig();
  assert.equal(await settle(bot, 1), 'entering');
  assert.equal(await settle(bot, 1), 'holding');
  assert.ok(Math.abs(w.qty.ZEC * 100 - 200_000) < 500 && Math.abs(w.qty.DOGE * 100 + 200_000) < 500);
  assert.ok(w.sent.length >= 10, 'enough fills for the gate on the first day');
  assert.deepEqual(w.sent.map((o) => o.client_order_id), w.sent.map((_, i) => `mf1.abcdef12.${i + 1}`));
  const n = w.sent.length;
  await bot.tick();
  assert.equal(w.sent.length, n, 'holding costs nothing');
  w.px.ZEC *= 1 + (bot.state.gain + 0.001) / 2;
  await bot.tick();
  assert.equal(await bot.tick(), 'flat until midnight');
  assert.ok(!w.qty.ZEC && !w.qty.DOGE);
  const banked = w.cash;
  w.t = Date.parse('2026-12-30T00:01:00Z');
  assert.equal(await bot.tick(), 'flat until midnight', 'the venue gets a moment to close the day');
  w.splits = [{ day: '2026-12-29', return: String(banked / 100_000 - 1), open_equity: '100000', close_equity: String(banked) }];
  w.t = Date.parse('2026-12-30T00:02:00Z');
  assert.equal(await bot.tick(), 'entering');
  assert.equal(bot.state.open, banked);
});

test('the stop closes the book', async () => {
  const { settle, w, bot } = rig();
  await settle(bot);
  w.px.ZEC *= 1 - (bot.state.loss + 0.002) / 2;
  await bot.tick();
  assert.equal(await bot.tick(), 'flat until midnight');
  assert.ok(!w.qty.ZEC && !w.qty.DOGE);
});

test('the same pair is kept over midnight, another one is swapped for it', async () => {
  const { settle, w, bot, equity } = rig();
  await settle(bot);
  const n = w.sent.length;
  w.t = Date.parse('2026-12-30T00:02:00Z');
  assert.equal(await bot.tick(), 'holding');
  assert.equal(w.sent.length, n);
  w.up = 'SOL';
  w.t = Date.parse('2026-12-31T00:02:00Z');
  await settle(bot);
  assert.ok(!w.qty.ZEC && Math.abs(w.qty.SOL * 100 - 2 * equity()) < 1000 && w.qty.DOGE < 0);
});

test('a restart continues the counter and the day; a damaged state file stops the bot', async () => {
  const { settle, w, bot, make, file } = rig();
  await settle(bot);
  const n = w.sent.length, again = make();
  assert.equal(await again.tick(), 'holding');
  assert.equal(w.sent.length, n);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).seq, n);
  writeFileSync(file, '{"seq": 1');
  assert.throws(make);
});

test('refused orders are retried a few times and then left', async () => {
  const { settle, w, bot } = rig(undefined, { refuse: (o) => o.symbol.startsWith('DOGE') });
  await settle(bot, 25);
  const n = w.sent.length;
  assert.equal(await bot.tick(), 'holding');
  assert.equal(w.sent.length, n);
  assert.equal(new Set(w.sent.map((o) => o.client_order_id)).size, n);
});

test('a book bigger than the minute allows is built over several minutes', async () => {
  const room = {}; // the venue's rule: 700 units a minute on one side of a symbol
  const refuse = (o, w) => {
    const r = (room[o.symbol] ??= []);
    if (r.filter(([t]) => w.t - t < 60_000).reduce((a, [, q]) => a + q, 0) + Number(o.qty) > 700) return true;
    r.push([w.t, Number(o.qty)]);
    return false;
  };
  const { w, bot, settle } = rig(undefined, { refuse });
  await bot.tick();
  const n = w.sent.length;
  w.t += 6000;
  assert.equal(await bot.tick(), 'entering');
  assert.equal(w.sent.length, n, 'no order inside the same minute');
  assert.equal(w.sent.filter((o) => o.symbol.startsWith('ZEC')).length, 4, 'three fill, the first refusal ends the round');
  w.t += 60_000;
  assert.equal(await settle(bot, 6), 'holding');
  assert.ok(Math.abs(w.qty.ZEC * 100 - 200_000) < 5000 && Math.abs(w.qty.DOGE * 100 + 200_000) < 5000);
});

test('everything is closed before the window ends', async () => {
  const { settle, w, bot } = rig('2027-01-04T01:00:00Z');
  await settle(bot);
  w.t = FLAT_AT;
  await bot.tick();
  assert.equal(await bot.tick(), 'over');
  assert.ok(!w.qty.ZEC && !w.qty.DOGE);
});

test('the bind nonce matches the starter kit\'s derivation', () => {
  assert.equal(nonce('account', 'agt_x'), 'mf1:nxspdzfdqalje3h6o4ekb2dljzeeae3g6fygnr47'); // printed by the kit's own bind.mjs
  assert.notEqual(nonce('account', 'agt_x'), nonce('account', 'agt_y'));
});

test('the client resends after a server error with the same body, and reports a refusal at once', async () => {
  const seen = [];
  const reply = (status, doc) => ({ ok: status < 400, status, headers: new Headers(), json: async () => doc });
  const answers = [reply(503, {}), reply(200, { order: { status: 'filled' } }), reply(422, { code: 'size_cap' })];
  const api = venue({ api_key: 'k', handle: 'h' }, { wait: async () => {}, fetchFn: async (u, o) => (seen.push(o.body), answers.shift()) });
  await api.order({ client_order_id: 'a' });
  assert.equal(seen[0], seen[1]);
  await assert.rejects(api.order({ client_order_id: 'b' }), /size_cap/);
  assert.equal(seen.length, 3);
});
