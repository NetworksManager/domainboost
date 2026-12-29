/**
 * The operator's side, over the running server's admin routes:
 *
 * npm run orders                         what needs a hand: refunds to send, orders that are stuck
 * npm run orders -- all                  every order
 * npm run orders -- refunded <id> <txid> a refund was sent
 * npm run orders -- retry <id>           try a waiting order now
 * npm run orders -- stop <id>            give an order up; what was paid becomes a refund
 */
import { formatCoin } from '../src/core/format';
import { loadEnvFile } from './config';
import type { StoredOrder } from './orders/store';

loadEnvFile();
const [what = 'open', id, txid] = process.argv.slice(2).filter((a) => a !== '--');
const token = process.env.ADMIN_TOKEN?.trim();
const base = `http://${process.env.HOST?.trim() || '127.0.0.1'}:${process.env.PORT?.trim() || 8787}`;
if (!token) {
  console.error('Set ADMIN_TOKEN in .env (openssl rand -hex 24) and restart the server first.');
  process.exit(1);
}

async function call<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) }).catch(() => null);
  if (!res) {
    console.error(`No server answers at ${base}.`);
    process.exit(1);
  }
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    console.error(data.error ?? `HTTP ${res.status}`);
    process.exit(1);
  }
  return data;
}

if (what === 'refunded' || what === 'retry' || what === 'stop') {
  if (!id || (what === 'refunded' && !txid)) {
    console.error(`Usage: npm run orders -- ${what} <id>${what === 'refunded' ? ' <txid>' : ''}`);
    process.exit(1);
  }
  await call(`/api/admin/orders/${id}/${what}`, { txid });
  console.log('Done.');
} else {
  const orders = await call<StoredOrder[]>('/api/admin/orders');
  const now = Date.now() / 1000;
  const owed = orders.filter((o) => o.refund && !o.refund.txid);
  const stuck = orders.filter((o) => o.state === 'registering' && o.tryingSince && now - o.tryingSince > 600);
  const unpaid = orders.filter((o) => o.dryRun === 'was-real' && o.state !== 'done');
  const line = (o: StoredOrder) => console.log(`  ${o.id}  ${o.state.padEnd(11)}  ${o.domain}  ${formatCoin(o.received)} of ${formatCoin(o.amount)} BSTY${o.message ? `  (${o.message})` : ''}`);
  if (what === 'all') orders.forEach(line);
  else {
    console.log(`\nRefunds to send: ${owed.length}`);
    for (const o of owed) console.log(`  ${o.id}  ${o.domain}, ${o.refund!.reason}\n      globalboost-cli sendtoaddress ${o.refund!.to} ${formatCoin(o.refund!.amount, { group: false })}`);
    console.log(`\nPaid, but not registered for more than ten minutes: ${stuck.length}`);
    stuck.forEach(line);
    if (unpaid.length) {
      console.log(`\nRegistered by a dry run that was not one, and not paid: ${unpaid.length}. Look at these in the Domainbox portal.`);
      unpaid.forEach(line);
    }
    console.log('');
  }
}
