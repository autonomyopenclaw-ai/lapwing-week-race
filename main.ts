// The sandbox entrypoint. It checks that the bind receipt is whole and copies it out; the trading bot is src/bot.mjs.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Bind = { handle?: string; order?: { client_order_id?: string; agent_id?: string }; receipt?: { client_order_id?: string; agent_id?: string; signature?: string } };

const from: string = existsSync('/bot/PREDICTED.json') ? '/bot/PREDICTED.json' : join(import.meta.dirname, 'PREDICTED.json');
const outDir: string = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const raw: Buffer = readFileSync(from);
const { handle, order, receipt }: Bind = JSON.parse(raw.toString('utf8'));

const problems: string[] = [];
if (raw.length > 16_384) problems.push('larger than 16,384 bytes');
if (!handle) problems.push('no handle');
if (!/^mf1:[a-z2-7]{40}$/.test(order?.client_order_id ?? '')) problems.push('the order carries no bind nonce');
if (receipt?.client_order_id !== order?.client_order_id || receipt?.agent_id !== order?.agent_id) problems.push('the receipt is for another order');
if (!receipt?.signature) problems.push('the receipt is unsigned');
if (problems.length) throw new Error(`PREDICTED.json: ${problems.join('; ')}`);

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'PREDICTED.json'), raw);
console.log(`handed over the receipt of @${handle}`);
