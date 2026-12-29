/** The server over real HTTP, the way a browser and a stranger would use it. */
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { readConfig } from '../server/config';
import type { OrderView, ShopConfig } from '../src/core/api';
import { signRequest } from '../src/core/auth';
import { addressesFor } from '../src/core/keys';
import { buildPayment } from '../src/core/tx';
import { burner, order, testShop } from './helpers';

const NAME = 'potomacforgeworks.com';
const ADMIN = 'a'.repeat(30);
let open: Server[] = [];
afterEach(() => {
  for (const s of open) s.close();
  open = [];
});

async function serve(o: { testPayments?: boolean; admin?: boolean } = {}) {
  const s = testShop({ testPayments: o.testPayments });
  const config = readConfig({ DOMAINBOX_RESELLER: 'r', DOMAINBOX_USERNAME: 'u', DOMAINBOX_PASSWORD: 'p', ...(o.admin ? { ADMIN_TOKEN: ADMIN } : {}) });
  // Orders live in the shop's own time in tests; requests are signed in the real one.
  s.clock.t = Math.floor(Date.now() / 1000);
  const server = createServer(createApp({ config, ...s, testPayments: o.testPayments ?? true, staticDir: null }));
  open.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async <T = Record<string, unknown>>(path: string, init: RequestInit = {}) => {
    const res = await fetch(base + path, init);
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: (text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text) as T };
  };
  const { body: shop } = await call<ShopConfig>('/api/config');
  const sign = (priv: Uint8Array, method: string, path: string, body = '', time = Math.floor(Date.now() / 1000), nonce = randomBytes(16).toString('hex')) => signRequest(priv, { method, path, body, server: shop.server, time, nonce });
  const signed = <T = Record<string, unknown>>(priv: Uint8Array, method: string, path: string, data?: unknown) => {
    const body = data === undefined ? '' : JSON.stringify(data);
    return call<T>(path, { method, body: body || undefined, headers: { Authorization: sign(priv, method, path, body) } });
  };
  return { ...s, call, sign, signed, shop };
}

describe('looking', () => {
  it('answers a search', async () => {
    const { call } = await serve();
    expect((await call('/api/check?name=Potomac%20Forge%20Works.com')).body).toEqual({ result: { name: NAME, label: 'potomacforgeworks', tld: 'com', verdict: 'available', price: 467_00000000, usd: 14 } });
    expect((await call('/api/check?name=potomactaken.com')).body).toMatchObject({ result: { verdict: 'taken', price: null } });
    expect((await call('/api/check?name=potomacslow.com')).body).toMatchObject({ result: { verdict: 'unsure', price: null } });
    expect((await call('/api/check?name=-x.com')).status).toBe(400);
    const more = await call<{ results: { name: string }[] }>('/api/suggest?label=potomacforgeworks');
    expect(more.body.results.map((r) => r.name)).toEqual([NAME, 'potomacforgeworks.net', 'potomacforgeworks.art']);
  });
  it('asks the registry once for the same name', async () => {
    const { call, sent } = await serve();
    await Promise.all([1, 2, 3].map(() => call(`/api/check?name=${NAME}`)));
    expect(sent('CheckDomainAvailability')).toHaveLength(1);
  });
  it('does not remember that it does not know', async () => {
    const { call, sent } = await serve();
    await call('/api/check?name=potomacslow.com');
    await call('/api/check?name=potomacslow.com');
    expect(sent('CheckDomainAvailability')).toHaveLength(2);
  });
  it('slows down somebody who asks too much', async () => {
    const { call } = await serve();
    const all = await Promise.all(Array.from({ length: 70 }, () => call('/api/check?name=potomactaken.com')));
    expect(all.filter((r) => r.status === 429)).toHaveLength(10);
  });
  it('sends the browser rules that keep others out', async () => {
    const { headers } = await (await serve()).call('/api/config');
    expect(headers.get('content-security-policy')).toContain("connect-src 'self'");
    expect(headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('buying, over HTTP, with a real signature on a real transaction', () => {
  it('goes from the name to the nameservers', async () => {
    const s = await serve();
    const jane = burner();
    const from = addressesFor(jane.pub, 'bsty').tr;
    const coin = s.chain.give(from, 1000_00000000);

    const placed = await s.signed<OrderView>(jane.priv, 'POST', '/api/orders', order(NAME));
    expect(placed.status).toBe(200);
    expect(JSON.stringify(placed.body)).not.toMatch(/Jane|Wharf|authCode|owner/);

    const plan = await buildPayment({ key: jane, utxos: [{ txid: coin, vout: 0, value: 1000_00000000, address: from, type: 'tr', confirmed: true }], to: placed.body.address!, amount: placed.body.amount, feeRate: 1, getRawTx: async () => '' });
    expect(plan.sent).toBe(467_00000000);
    expect((await s.call('/api/chain/tx', { method: 'POST', body: JSON.stringify({ hex: plan.hex }) })).body).toEqual({ txid: plan.txid });
    await s.round();
    expect((await s.call<OrderView>(`/api/orders/${placed.body.id}`)).body).toMatchObject({ state: 'seen', txids: [plan.txid] });
    s.chain.mine();
    await s.round();
    expect((await s.call<OrderView>(`/api/orders/${placed.body.id}`)).body.state).toBe('done');

    expect((await s.signed(jane.priv, 'GET', '/api/domains')).body).toMatchObject([{ domain: NAME, state: 'done' }]);
    expect((await s.signed(jane.priv, 'GET', `/api/domains/${NAME}`)).body).toMatchObject({ domain: NAME, locked: true, privacy: true, nameservers: ['ns1.dnsfarm.org', 'ns2.dnsfarm.org'], registrant: { email: 'jane@potomacforge.co' } });
    expect((await s.signed(jane.priv, 'PUT', `/api/domains/${NAME}/nameservers`, { nameservers: ['NS1.host.net', 'ns2.host.net'] })).body).toEqual({ nameservers: ['ns1.host.net', 'ns2.host.net'] });
    expect(s.registry.domains.get(NAME)!.nameservers).toEqual(['ns1.host.net', 'ns2.host.net']);
    expect((await s.signed(jane.priv, 'PUT', `/api/domains/${NAME}/nameservers`, { nameservers: ['x'] })).status).toBe(422);

    // Somebody else gets nowhere near it.
    const eve = burner();
    expect((await s.signed(eve.priv, 'GET', '/api/domains')).body).toEqual([]);
    expect((await s.signed(eve.priv, 'GET', `/api/domains/${NAME}`)).status).toBe(404);
    expect((await s.signed(eve.priv, 'PUT', `/api/domains/${NAME}/nameservers`, { nameservers: ['ns1.evil.net', 'ns2.evil.net'] })).status).toBe(404);
    expect((await s.call(`/api/domains/${NAME}`)).status).toBe(401);
    expect(s.registry.domains.get(NAME)!.nameservers).toEqual(['ns1.host.net', 'ns2.host.net']);
  });
});

describe('a name that ran out', () => {
  it('belongs to whoever registered it last', async () => {
    const s = await serve();
    const [old, next] = [burner(), burner()];
    const buy = async (priv: Uint8Array) => {
      const { body } = await s.signed<OrderView>(priv, 'POST', '/api/orders', order(NAME));
      s.chain.give(body.address!, body.amount);
      await s.round();
      expect(s.store.get(body.id)!.state).toBe('done');
    };
    await buy(old.priv);
    expect((await s.signed(old.priv, 'GET', `/api/domains/${NAME}`)).status).toBe(200);
    // A year and a bit later the registry lets go of it.
    s.registry.domains.delete(NAME);
    s.clock.t += 400 * 86_400;
    await buy(next.priv);
    expect((await s.signed(old.priv, 'GET', `/api/domains/${NAME}`)).status).toBe(404);
    expect((await s.signed(old.priv, 'PUT', `/api/domains/${NAME}/nameservers`, { nameservers: ['ns1.old.net', 'ns2.old.net'] })).status).toBe(404);
    expect((await s.signed(next.priv, 'GET', `/api/domains/${NAME}`)).status).toBe(200);
  });
});

describe('who is asking', () => {
  it('takes a signature once, on time, and for what it was made for', async () => {
    const s = await serve();
    const { priv } = burner();
    const get = (Authorization: string, path = '/api/domains') => s.call(path, { headers: { Authorization } });
    const good = s.sign(priv, 'GET', '/api/domains');
    expect((await get(good)).status).toBe(200);
    expect((await get(good)).body).toMatchObject({ code: 'auth' });
    const now = Math.floor(Date.now() / 1000);
    expect((await get(s.sign(priv, 'GET', '/api/domains', '', now - 400))).body).toMatchObject({ code: 'clock', now: expect.any(Number) });
    expect((await get(s.sign(priv, 'GET', '/api/domains', '', now + 400))).body).toMatchObject({ code: 'clock' });
    expect((await get(s.sign(priv, 'GET', '/api/domains'), `/api/domains/${NAME}`)).status).toBe(401);
  });
  it('needs one to order', async () => {
    const s = await serve();
    expect((await s.call('/api/orders', { method: 'POST', body: JSON.stringify(order(NAME)) })).status).toBe(401);
    expect(s.registry.calls).toHaveLength(0);
  });
  it('gives the problems of an order back by field', async () => {
    const s = await serve();
    const r = await s.signed(burner().priv, 'POST', '/api/orders', order(NAME, { years: 0 }));
    expect([r.status, r.body]).toEqual([422, { error: 'Some details need another look.', code: 'invalid', fields: [{ field: 'years', message: 'Choose 1 to 10 years.' }] }]);
    for (const junk of ['', 'x', '[]', '5', 'null', '{"domain":{}}']) {
      const { priv } = burner();
      const res = await s.call('/api/orders', { method: 'POST', body: junk || undefined, headers: { Authorization: s.sign(priv, 'POST', '/api/orders', junk) } });
      expect([400, 422]).toContain(res.status);
    }
    expect((await s.call('/api/orders', { method: 'POST', body: 'x'.repeat(70_000) })).status).toBe(413);
  });
});

describe('what is not open to everybody', () => {
  it('pretends to be paid in a test shop only', async () => {
    for (const testPayments of [true, false]) {
      const s = await serve({ testPayments });
      const { body } = await s.signed<OrderView>(burner().priv, 'POST', '/api/orders', order(NAME));
      const r = await s.call(`/api/orders/${body.id}/test-payment`, { method: 'POST' });
      expect(r.status).toBe(testPayments ? 200 : 404);
      expect(s.store.get(body.id)!.state).toBe(testPayments ? 'seen' : 'awaiting');
    }
  });
  it('passes on what a wallet asks, and nothing else', async () => {
    const s = await serve();
    const { pub } = burner();
    const a = addressesFor(pub, 'bsty').tr;
    expect((await s.call('/api/chain/blocks/tip')).body).toEqual({ height: expect.any(Number) });
    expect((await s.call(`/api/chain/address/${a}`)).status).toBe(200);
    expect((await s.call(`/api/chain/address/${a}/utxo?limit=500&page=0`)).status).toBe(200);
    for (const p of [`/address/${a}/txs`, '/market/listings', '/../../admin', '/address/x?y=1', '/tx/zz/hex']) expect((await s.call(`/api/chain${p}`)).status).toBe(404);
    expect((await s.call('/api/chain/blocks/tip', { method: 'POST', body: '{}' })).status).toBe(404);
    expect((await s.call('/api/chain/tx', { method: 'POST', body: '{"hex":"00"}' })).status).toBe(400);
  });
  it('shows the operator routes to the operator', async () => {
    const s = await serve({ admin: true });
    const { body } = await s.signed<OrderView>(burner().priv, 'POST', '/api/orders', order(NAME));
    const admin = { headers: { Authorization: `Bearer ${ADMIN}` } };
    expect((await s.call('/api/admin/orders')).status).toBe(404);
    expect((await s.call('/api/admin/orders', { headers: { Authorization: 'Bearer wrong' } })).status).toBe(404);
    const list = await s.call('/api/admin/orders', admin);
    expect(list.body).toMatchObject([{ id: body.id, hasContact: true }]);
    expect(JSON.stringify(list.body)).not.toContain('Wharf');
    expect((await s.call(`/api/admin/orders/${body.id}/refunded`, { ...admin, method: 'POST', body: JSON.stringify({ txid: 'ab'.repeat(32) }) })).status).toBe(422);
    expect((await s.call(`/api/admin/orders/${body.id}/stop`, { ...admin, method: 'POST', body: '{}' })).status).toBe(200);
    expect(s.store.get(body.id)!.state).toBe('failed');
    // Without a token set, there is no such thing at all.
    expect((await (await serve()).call('/api/admin/orders', { headers: { Authorization: 'Bearer ' } })).status).toBe(404);
  });
});
