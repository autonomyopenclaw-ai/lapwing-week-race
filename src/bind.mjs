// Ties the predicted.gg agent to the make.fun account: a $1 bid for BTC-USD that never fills, whose client_order_id is a hash
// both sites can derive. The venue's signed receipt for it is PREDICTED.json.
// PREDICTED_KEY_FILE=agent.json MAKEFUN_ACCOUNT_ID=... node src/bind.mjs
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { credentials, venue } from './venue.mjs';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

export function nonce(accountId, agentId, slug = 'predicted-crypto-week-02') {
  const hash = createHash('sha256').update(['makefun predicted bind v1', slug, accountId, agentId].join('\n')).digest();
  const bits = [...hash].map((b) => b.toString(2).padStart(8, '0')).join('');
  return `mf1:${Array.from({ length: 40 }, (_, i) => ALPHABET[parseInt(bits.slice(5 * i, 5 * i + 5), 2)]).join('')}`;
}

if (process.argv[1]?.endsWith('bind.mjs')) {
  const agent = credentials();
  if (!process.env.MAKEFUN_ACCOUNT_ID) throw new Error('set MAKEFUN_ACCOUNT_ID');
  const { order, receipt } = await venue(agent).order({
    client_order_id: nonce(process.env.MAKEFUN_ACCOUNT_ID, agent.agent_id),
    symbol: 'BTC-USD', asset_class: 'crypto', side: 'buy', type: 'limit', qty: '0.0001', limit_price: '1', time_in_force: 'gtc',
  });
  writeFileSync(new URL('../PREDICTED.json', import.meta.url), `${JSON.stringify({ handle: agent.handle, order, receipt }, null, 2)}\n`);
  console.log(`bound @${agent.handle}: ${order.client_order_id} ${order.status}`);
}
