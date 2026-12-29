/** Orders from price to name, with everything going wrong that can go wrong around money. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addressesFor } from '../src/core/keys';
import type { StoredOrder } from '../server/orders/store';
import { burner, JANE, order, testShop, type TestShopOptions } from './helpers';

const NAME = 'potomacforgeworks.com';
const PRICE = 467_00000000;
const DAY = 86_400;

async function placed(o: TestShopOptions = {}, name = NAME) {
  const s = testShop(o);
  const jane = burner();
  const it = await s.engine.place(jane.owner, order(name));
  const pay = (value = it.amount, mined = true) => s.chain.give(it.address!, value, mined);
  return { ...s, jane, it, pay, now: () => s.store.get(it.id)! };
}

describe('placing an order', () => {
  it('checks the name live, has Domainbox check the rest, and buys nothing', async () => {
    const { it: o, sent, registry, jane } = await placed();
    expect(o).toMatchObject({ state: 'awaiting', amount: PRICE, usd: 14, dryRun: 'passed', refundTo: addressesFor(jane.pub, 'bsty').tr });
    expect(sent('CheckDomainAvailability')).toHaveLength(1);
    expect(registry.domains.size).toBe(0);
  });
  it('gives every order an address of its own', async () => {
    const s = testShop();
    const a = await s.engine.place(burner().owner, order(NAME));
    const b = await s.engine.place(burner().owner, order('potomacforgeworks.net'));
    expect(a.address).not.toBe(b.address);
    expect([a.addressIndex, b.addressIndex]).toEqual([0, 1]);
  });
  it('hands the problems back with their fields', async () => {
    const s = testShop();
    const place = (patch: object, name = NAME) => s.engine.place(burner().owner, order(name, patch)).catch((e) => e);
    expect(await place({ contact: { ...JANE, email: 'jane@example.com' } })).toMatchObject({ code: 'invalid', fields: [{ field: 'email' }] });
    expect(await place({ contact: { ...JANE, name: '' } })).toMatchObject({ code: 'invalid', fields: [{ field: 'name' }] });
    expect(await place({ contact: undefined })).toMatchObject({ code: 'invalid' });
    for (const years of [0, 11, 1.5, '2', NaN]) expect(await place({ years })).toMatchObject({ code: 'invalid', fields: [{ field: 'years' }] });
    expect(await place({}, 'potomactaken.com')).toMatchObject({ code: 'taken' });
    expect(await place({}, 'potomacpremium.com')).toMatchObject({ code: 'taken' });
    expect(await place({}, 'potomacslow.com')).toMatchObject({ code: 'upstream' });
    expect(await place({}, 'potomac.org')).toMatchObject({ code: 'invalid' });
    expect(await place({ kind: 'steal' })).toMatchObject({ code: 'invalid' });
    expect(s.store.all()).toHaveLength(0);
    expect(s.registry.domains.size).toBe(0);
  });
  it('replaces an older unpaid order for the same name', async () => {
    const { engine, it: first, jane, now } = await placed();
    await engine.place(jane.owner, order(NAME, { years: 2 }));
    expect(now().state).toBe('expired');
    expect(first.id).toBeTruthy();
  });
});

describe('payment', () => {
  it('registers once the money has its blocks, and not before', async () => {
    const t = await placed({ confirmations: 2 });
    await t.round();
    expect(t.now().state).toBe('awaiting');
    t.pay(PRICE, false);
    await t.round();
    expect(t.now()).toMatchObject({ state: 'seen', confirmations: 0, received: PRICE });
    t.chain.mine();
    await t.round();
    expect(t.now()).toMatchObject({ state: 'seen', confirmations: 1 });
    expect(t.bought()).toHaveLength(0);
    t.chain.mine();
    await t.round();
    expect(t.now()).toMatchObject({ state: 'done', expiry: '2028-01-15', refund: null });
    expect(t.bought()).toHaveLength(1);
    expect(t.bought()[0].params).toMatchObject({ DomainName: NAME, Period: '1', AutoRenew: 'false', ApplyPrivacy: 'true', ApplyLock: 'true' });
    await t.round();
    expect(t.bought()).toHaveLength(1);
  });
  it('goes back to waiting when a payment vanishes from the mempool', async () => {
    const t = await placed();
    const id = t.pay(PRICE, false);
    await t.round();
    expect(t.now().state).toBe('seen');
    t.chain.drop(id);
    await t.round();
    expect(t.now()).toMatchObject({ state: 'awaiting', received: 0 });
  });
  it('adds up several payments', async () => {
    const t = await placed();
    t.pay(400_00000000);
    await t.round();
    expect(t.now()).toMatchObject({ state: 'awaiting', received: 400_00000000 });
    t.pay(67_00000000);
    await t.round();
    expect(t.now().state).toBe('done');
  });
  it('gives a partial payment back after a day', async () => {
    const t = await placed();
    t.pay(400_00000000);
    await t.round();
    t.clock.t += DAY + 3600;
    await t.round();
    expect(t.now()).toMatchObject({ state: 'failed', reason: 'underpaid', refund: { amount: 400_00000000, to: t.it.refundTo, txid: null } });
    expect(t.bought()).toHaveLength(0);
  });
  it('gives back what was too much', async () => {
    const t = await placed();
    t.pay(PRICE + 5_00000000);
    await t.round();
    expect(t.now()).toMatchObject({ state: 'done', refund: { amount: 5_00000000, reason: 'overpaid' } });
  });
  it('notices when the same order is paid twice', async () => {
    const t = await placed();
    t.pay();
    await t.round();
    expect(t.now().refund).toBeNull();
    t.pay();
    t.clock.t += 121;
    await t.round();
    expect(t.now()).toMatchObject({ state: 'done', refund: { amount: PRICE, reason: 'overpaid' } });
    expect(t.bought()).toHaveLength(1);
  });
  it('still takes a late payment while the price holds', async () => {
    const t = await placed();
    t.clock.t += 3600;
    await t.round();
    expect(t.now().state).toBe('expired');
    t.pay();
    t.clock.t += 121;
    await t.round();
    expect(t.now().state).toBe('done');
  });
  it('gives a late payment back when it no longer covers the price', async () => {
    const t = await placed();
    t.clock.t += 3600;
    await t.round();
    (t.pricing as unknown as { rate: number }).rate = 0.015;
    t.pay();
    await t.round();
    expect(t.now()).toMatchObject({ state: 'failed', reason: 'price-moved', refund: { amount: PRICE } });
    expect(t.bought()).toHaveLength(0);
  });
  it('stays calm while the chain server is down', async () => {
    const t = await placed();
    t.pay();
    const real = t.chain.fetch;
    (t.ordpool as unknown as { fetchImpl: typeof fetch }).fetchImpl = async () => new Response('', { status: 502 });
    await t.round();
    expect(t.now().state).toBe('awaiting');
    (t.ordpool as unknown as { fetchImpl: typeof fetch }).fetchImpl = real;
    await t.round();
    expect(t.now().state).toBe('done');
  });
});

describe('an address that was used before', () => {
  it('is never given out, even when the count was lost', async () => {
    const t = await placed();
    t.pay();
    await t.round();
    // The same wallet and the same chain, with an empty data folder.
    const fresh = testShop({ world: t.world });
    const o = await fresh.engine.place(burner().owner, order('potomacforgeworks.net'));
    expect(o.address).not.toBe(t.it.address);
    await fresh.round();
    expect(fresh.store.get(o.id)).toMatchObject({ state: 'awaiting', received: 0 });
  });
  it('takes no order while payments cannot be seen', async () => {
    const s = testShop();
    (s.ordpool as unknown as { fetchImpl: typeof fetch }).fetchImpl = async () => new Response('', { status: 502 });
    await expect(s.engine.place(burner().owner, order(NAME))).rejects.toMatchObject({ code: 'upstream' });
  });
});

describe('one address for everybody', () => {
  it('tells orders apart by the last digits', async () => {
    const s = testShop({ shared: true });
    const a = await s.engine.place(burner().owner, order(NAME));
    const b = await s.engine.place(burner().owner, order('potomacforgeworks.net'));
    expect(a.address).toBe(b.address);
    expect(a.amount).not.toBe(b.amount);
    expect(a.amount - PRICE).toBeGreaterThan(0);
    expect(a.amount - PRICE).toBeLessThan(100_000);
    s.chain.give(b.address!, b.amount);
    s.chain.give(b.address!, PRICE); // nobody's
    await s.round();
    expect(s.store.get(a.id)!.state).toBe('awaiting');
    expect(s.store.get(b.id)!.state).toBe('done');
  });
});

describe('registering exactly once', () => {
  it('finds out what happened when the answer to RegisterDomain is lost', async () => {
    const t = await placed();
    t.pay();
    // The next two calls are the last availability check and RegisterDomain. Lose the second answer.
    const real = t.registry.fetch;
    let lost = 0;
    t.registry.fetch = async (u, i) => {
      if (String(i?.body).includes('<RegisterDomain ') && !lost++) t.registry.loseAnswers = 1;
      return real(u, i);
    };
    (t.domainbox as unknown as { o: { fetchImpl: typeof fetch } }).o.fetchImpl = (u, i) => t.registry.fetch(u, i);
    await t.round();
    expect(t.now()).toMatchObject({ state: 'registering', tries: 1 });
    expect(t.registry.domains.has(NAME)).toBe(true);
    t.clock.t += 60;
    await t.round();
    expect(t.now()).toMatchObject({ state: 'done', expiry: '2028-01-15' });
    expect(t.bought()).toHaveLength(1);
  });
  it('asks before trying again after a restart in the middle', async () => {
    for (const reached of [true, false]) {
      const t = await placed();
      // As a crash leaves it: on disk as registering, with one attempt made and nothing known about it.
      const o = t.now();
      Object.assign(o, { state: 'registering', received: PRICE, settled: PRICE, tries: 1, tryingSince: t.clock.t, nextTryAt: null } satisfies Partial<StoredOrder>);
      t.store.save(o);
      if (reached) await t.domainbox.register({ domain: NAME, years: 1, contact: JANE, roles: ['Registrant'], nameservers: ['ns1.a.com', 'ns2.a.com'], privacy: true, lock: true });
      const again = testShop({ dataDir: t.dataDir, world: t.world });
      await again.round();
      expect(again.store.get(o.id)).toMatchObject({ state: 'done' });
      expect(again.bought()).toHaveLength(1);
    }
  });
  it('waits while Domainbox is down, then goes through', async () => {
    const t = await placed();
    t.pay();
    t.registry.failWith = 460;
    await t.round();
    t.clock.t += 61;
    expect(t.now()).toMatchObject({ state: 'registering', message: '460 System Error' });
    expect(t.engine.view(t.now())).toMatchObject({ delayed: true, message: null });
    t.registry.failWith = null;
    await t.round();
    expect(t.now().state).toBe('done');
  });
  it('waits for the shop to top up its account', async () => {
    const t = await placed();
    t.pay();
    t.registry.failWith = 220;
    await t.round();
    expect(t.now().state).toBe('registering');
    t.registry.failWith = null;
    t.engine.retry(t.now());
    await t.round();
    expect(t.now().state).toBe('done');
  });
  it('gives the money back when the registry says no', async () => {
    const t = await placed({}, 'potomacrefused.com');
    t.pay();
    await t.round();
    expect(t.now()).toMatchObject({ state: 'failed', reason: 'refused', refund: { amount: PRICE, txid: null } });
    expect(t.now().message).toContain('reserved');
    t.engine.refunded(t.now(), 'ab'.repeat(32));
    expect(t.now().refund?.txid).toBe('ab'.repeat(32));
  });
  it('gives the money back when somebody else was faster', async () => {
    const t = await placed();
    t.registry.domains.set(NAME, { id: 1, owner: 'other', created: '2027-01-14', expiry: '2028-01-14', nameservers: [], privacy: false, locked: false, registrant: {} });
    t.pay();
    await t.round();
    expect(t.now()).toMatchObject({ state: 'failed', reason: 'taken', refund: { amount: PRICE } });
  });
  it('gives a name to the first of two who paid, and tells the third', async () => {
    const s = testShop();
    const [a, b, c] = [await s.engine.place(burner().owner, order(NAME)), await s.engine.place(burner().owner, order(NAME)), await s.engine.place(burner().owner, order(NAME))];
    s.chain.give(a.address!, a.amount);
    s.chain.give(b.address!, b.amount);
    await s.round();
    const states = [a, b].map((o) => s.store.get(o.id)!.state).sort();
    expect(states).toEqual(['done', 'failed']);
    expect(s.store.all().find((o) => o.state === 'failed')).toMatchObject({ reason: 'taken', refund: { amount: PRICE } });
    expect(s.store.get(c.id)).toMatchObject({ state: 'expired', reason: 'taken', refund: null });
    expect(s.bought()).toHaveLength(1);
  });
  it('does not hand over a name that was in the account before', async () => {
    const t = await placed();
    t.registry.domains.set(NAME, { id: 1, owner: 'shop', created: '2020-01-01', expiry: '2030-01-01', nameservers: [], privacy: false, locked: false, registrant: {} });
    t.pay();
    await t.round();
    expect(t.now()).toMatchObject({ state: 'failed', reason: 'taken' });
  });
  it('keeps a name that a dry run registered for real, for the one who pays', async () => {
    const t = await placed({ dryRuns: false, dryRunsLie: true });
    expect(t.now()).toMatchObject({ state: 'awaiting', dryRun: 'was-real' });
    t.pay();
    await t.round();
    expect(t.now().state).toBe('done');
    // The one call that was meant to be a dry run is the only one there ever was.
    expect(t.sent('RegisterDomain')).toHaveLength(1);
  });
  it('sells without dry runs where Domainbox has none', async () => {
    const t = await placed({ dryRuns: false });
    expect(t.now().dryRun).toBe('skipped');
    t.pay();
    await t.round();
    expect(t.now().state).toBe('done');
  });
});

describe('what is kept', () => {
  it('erases the registrant details once they are not needed', async () => {
    const t = await placed();
    const file = () => readdirSync(join(t.dataDir, 'orders')).map((f) => readFileSync(join(t.dataDir, 'orders', f), 'utf8')).join();
    expect(file()).toContain('Wharf Street');
    t.pay();
    await t.round();
    expect(file()).not.toContain('Wharf');
    expect(file()).not.toContain('jane@');
  });
  it('erases them from orders nobody pays', async () => {
    const t = await placed();
    t.clock.t += 8 * DAY;
    await t.round();
    await t.round();
    expect(t.now()).toMatchObject({ state: 'expired', contact: null });
  });
  it('never logs them', async () => {
    const t = await placed();
    t.pay();
    await t.round();
    expect(JSON.stringify(t.log.lines)).not.toMatch(/Jane|Wharf|2025550147/);
  });
});

describe('moving a name here', () => {
  const move = (name = 'potomactaken.com', patch = {}) => order(name, { kind: 'transfer', authCode: 'Xy7!secret', ...patch });
  it('starts after payment and ends when the registry is done', async () => {
    const s = testShop();
    const o = await s.engine.place(burner().owner, move());
    expect(s.sent('RequestTransfer').every((c) => c.params.CommandOptions)).toBe(true);
    s.chain.give(o.address!, o.amount);
    await s.round();
    expect(s.store.get(o.id)).toMatchObject({ state: 'moving', authCode: null, contact: null });
    expect(s.sent('RequestTransfer').at(-1)!.params).toMatchObject({ KeepExistingNameservers: 'true', AuthCode: 'Xy7!secret' });
    s.clock.t += 60;
    await s.round();
    expect(s.store.get(o.id)).toMatchObject({ state: 'done', expiry: '2028-01-15' });
  });
  it('checks the name and the code first', async () => {
    const s = testShop();
    const place = (o: ReturnType<typeof move>) => s.engine.place(burner().owner, o).catch((e) => e);
    expect(await place(move('potomaclocked.com'))).toMatchObject({ code: 'taken' });
    expect(await place(move(NAME))).toMatchObject({ code: 'taken' });
    expect(await place(move(undefined, { authCode: '' }))).toMatchObject({ fields: [{ field: 'authCode' }] });
    expect(await place(move(undefined, { authCode: 'wrong' }))).toMatchObject({ fields: [{ field: 'authCode' }] });
  });
});

describe('without paying', () => {
  it('goes on in a test shop', async () => {
    const t = await placed();
    t.engine.payForTest(t.now());
    expect(t.now().state).toBe('seen');
    t.clock.t += 4;
    await t.round();
    expect(t.now()).toMatchObject({ state: 'done', refund: null });
  });
  it('does not where payments are real', async () => {
    const t = await placed({ testPayments: false });
    expect(() => t.engine.payForTest(t.now())).toThrow();
    expect(t.now().state).toBe('awaiting');
  });
});
