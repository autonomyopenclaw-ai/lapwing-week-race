// The live bot. After each UTC midnight it reads the race's own daily splits, asks the plan for the day's take-profit and
// stop, and holds the strongest coin against the weakest until one of them is reached; then it is flat until the next day.
// Env: PREDICTED_KEY_FILE; STATE_DIR; DRY_RUN=1 logs orders and sends none; ONCE=1 runs a single tick.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COINS, DAY, hourlyCloses, mids, symbolOf } from './market.mjs';
import { GROSS, legsFrom, ordersFor, sameLegs } from './orders.mjs';
import { dayTerm, makePlan } from './race.mjs';
import { HOURS_NEEDED, rank } from './signal.mjs';
import { credentials, venue } from './venue.mjs';

export const RACE = ['2026-12-28T21:54:00Z', '2027-01-04T21:54:00Z'];
export const FLAT_AT = Date.parse('2027-01-04T21:45:00Z'); // nine minutes before the window closes
const FIRST_DAY = Date.parse('2026-12-28T00:00:00Z');
export const PLAN = { cost: 2 * 0.00065 * GROSS, maxLoss: 0.2 }; // what research/simulate.mjs runs too
const SETTLE_MS = 90_000; // a new day begins this long after midnight, once the venue has closed the old day's split
const TICK_MS = 6000;
const ROUND_MS = 63_000; // the venue caps what a minute's orders may open at a tenth of the volume, so a book is built in rounds
const ROUNDS = 20; // after which what filled is kept as it is
const say = (...a) => console.log(new Date().toISOString(), ...a);
const pct = (x) => `${(100 * x).toFixed(2)}%`;

export function makeBot({ api, commit8, file, now = Date.now, market = { hourlyCloses, mids }, dry = false, log = say }) {
  const plan = makePlan(PLAN);
  let state;
  try {
    state = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e; // a damaged file must not restart the order counter
    state = { seq: 0, day: 0, open: null, gain: 0, loss: 0, phase: 'done', legs: null, rounds: 0 };
  }
  const save = () => {
    writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 1));
    renameSync(`${file}.tmp`, file);
  };
  let specs, nextRound = 0;

  /** False when the venue refused the order. */
  async function send({ coin, side, qty }) {
    state.seq += 1;
    save(); // written before the order leaves: a crash may skip a number, never use one twice
    const order = { client_order_id: `mf1.${commit8}.${state.seq}`, symbol: symbolOf(coin), asset_class: 'crypto', side, type: 'market', qty, time_in_force: 'gtc' };
    if (dry) {
      log('dry', JSON.stringify(order));
      return true;
    }
    try {
      const { order: got } = await api.order(order);
      log('order', got.client_order_id, side, qty, coin, got.status);
      return true;
    } catch (e) {
      if (!e.status) throw e;
      log('refused', order.client_order_id, side, qty, coin, e.message);
      return false;
    }
  }

  const heldCoins = async () => Object.fromEntries(Object.entries(await api.perps()).map(([s, q]) => [s.split('-PERP.')[0], q]).filter(([, q]) => Number(q) !== 0));

  /** One round of orders toward `legs`; true once nothing is left to do. */
  async function trade(legs, equity) {
    if (await api.working()) return false;
    const held = await heldCoins();
    specs ??= Object.fromEntries((await api.instruments()).map((i) => [i.symbol.split('-PERP.')[0], i]));
    const prices = await market.mids([...new Set([...Object.keys(held), ...Object.keys(legs)])]);
    const orders = ordersFor({ equity, held, legs, prices, specs });
    const full = new Set(); // coins that took all they can this round
    for (const o of orders) if (!full.has(o.coin) && !(await send(o))) full.add(o.coin);
    return orders.length === 0;
  }

  async function newDay(day) {
    const splits = await api.splits(...RACE);
    const byDay = new Map(splits.map((s) => [Math.round((Date.parse(s.day) - FIRST_DAY) / DAY), s]));
    let sum = 0;
    for (let d = 0; d < day; d++) sum += byDay.has(d) ? dayTerm(Number(byDay.get(d).return)) : dayTerm(0); // before the agent existed: flat
    const open = Number(byDay.get(day)?.open_equity ?? byDay.get(day - 1)?.close_equity ?? (await api.equity()));
    const { gain, loss, value } = plan(day, sum);
    Object.assign(state, { day, open, gain, loss, phase: gain ? 'enter' : 'done', legs: null, rounds: ROUNDS });
    save();
    log(`day ${day}: sum ${sum.toFixed(3)}, open ${open.toFixed(2)}, take ${pct(gain)}, stop ${pct(-loss)}, worth $${value.toFixed(2)}`);
  }

  async function chooseLegs(equity) {
    const closes = Object.fromEntries(await Promise.all(COINS.map(async (c) => [c, (await market.hourlyCloses(c, HOURS_NEEDED, now())).map((b) => b[1])])));
    const ranked = rank(closes);
    const legs = legsFrom(ranked);
    const held = await heldCoins();
    const prices = Object.keys(held).length ? await market.mids(Object.keys(held)) : {};
    const kept = sameLegs(Object.fromEntries(Object.entries(held).map(([c, q]) => [c, (Number(q) * prices[c]) / equity])), legs);
    Object.assign(state, { legs, phase: kept ? 'hold' : 'enter' });
    save();
    log('trend', ranked.map((r) => `${r.coin} ${r.z.toFixed(2)}`).join(', '), '->', JSON.stringify(legs), kept ? '(already held)' : '');
  }

  async function tick() {
    if (now() >= FLAT_AT) {
      if (await trade({}, await api.equity())) return 'over';
      return 'closing for the end';
    }
    const day = Math.floor((now() - SETTLE_MS - FIRST_DAY) / DAY);
    if (state.day !== day) await newDay(day);
    const equity = await api.equity();
    if (!(equity > 0)) throw new Error('no equity figure');
    const r = equity / state.open - 1;
    if (state.phase !== 'done' && (r >= state.gain || r <= -state.loss)) {
      state.phase = 'done';
      save();
      log(r > 0 ? 'target reached' : 'stopped', pct(r), 'equity', equity.toFixed(2));
    }
    if (state.phase === 'done') return (await trade({}, equity)) ? 'flat until midnight' : 'closing';
    if (state.phase === 'enter') {
      if (!state.legs) await chooseLegs(equity);
      if (state.phase === 'enter') {
        if (now() < nextRound) return 'entering';
        nextRound = now() + ROUND_MS;
        if ((await trade(state.legs, equity)) || --state.rounds <= 0) {
          state.phase = 'hold';
          log('book built, equity', equity.toFixed(2), JSON.stringify(await heldCoins()));
        }
        save();
        if (state.phase === 'enter') return 'entering';
      }
    }
    return 'holding';
  }
  return { tick, state };
}

/** The commit this checkout runs. Edited source is refused, so an order's tag always names the code that sent it. */
function runningCommit(root) {
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
  const dirty = git('status', '--porcelain', '--', 'src');
  if (dirty) throw new Error(`src/ differs from the commit:\n${dirty}`);
  return git('rev-parse', 'HEAD').slice(0, 8);
}

if (process.argv[1]?.endsWith('bot.mjs')) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const dir = process.env.STATE_DIR ?? join(root, 'state');
  const dry = process.env.DRY_RUN === '1';
  mkdirSync(dir, { recursive: true });
  const commit8 = dry ? '00000000' : runningCommit(root);
  const bot = makeBot({ api: venue(credentials()), commit8, file: join(dir, dry ? 'dry.json' : 'state.json'), dry });
  say(`up, tagging mf1.${commit8}.*, last order ${bot.state.seq}`);
  for (let last; ; ) {
    try {
      const did = await bot.tick();
      if (did !== last) say(did);
      last = did;
      if (did === 'over') break;
    } catch (e) {
      say('tick failed:', e.message);
    }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
}
