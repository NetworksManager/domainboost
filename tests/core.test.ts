import { describe, expect, it } from 'vitest';
import type { OrderView } from '../src/core/api';
import { readSignature, signRequest } from '../src/core/auth';
import { transferVerdictOf, verdictOf } from '../src/core/availability';
import { contactErrors, fieldOfPath, localPhone, plain, registryPhone, tidyContact } from '../src/core/contact';
import { cleanNameservers, exactName, parseName } from '../src/core/domain';
import { dayLabel, daysUntil, failText, stepsOf } from '../src/core/order';
import { boostsFor } from '../src/core/price';
import { canSell, rulesFor } from '../src/core/tlds';
import { buildBip21, buildBurnerLink } from '../src/core/uri';
import { burner, JANE } from './helpers';

const SOLD = ['com', 'net', 'uk.com'];

describe('reading a name', () => {
  it.each([
    ['myshop', 'myshop', null],
    ['My Coffee Shop', 'mycoffeeshop', null],
    ['myshop.com', 'myshop', 'com'],
    ['https://www.MyShop.com/about?x=1#y', 'myshop', 'com'],
    ['blog.myshop.com', 'myshop', 'com'],
    ['myshop.uk.com', 'myshop', 'uk.com'],
    [' myshop.com. ', 'myshop', 'com'],
  ])('%s', (typed, label, tld) => {
    const p = parseName(typed, SOLD);
    expect([p.label, p.tld, p.problem]).toEqual([label, tld, null]);
  });
  it('knows an ending it does not sell', () => {
    expect(parseName('foo.co.uk', SOLD)).toMatchObject({ label: 'foo', tld: 'co.uk', sold: false });
  });
  it.each(['', '-a.com', 'a-.com', 'ab--c.com', 'a_b.com', 'müller.com', 'a'.repeat(64) + '.com'])('refuses %s', (t) => {
    expect(parseName(t, SOLD).problem).toBeTruthy();
  });
  it('accepts only the finished form in an order', () => {
    expect(exactName('myshop.com', SOLD)?.name).toBe('myshop.com');
    for (const bad of ['MyShop.com', 'www.myshop.com', 'my shop.com', 'myshop.org', 'myshop', 'a.b.com', '', null, 5, { toString: () => 'myshop.com' }]) expect(exactName(bad, SOLD)).toBeNull();
  });
  it('cleans nameservers', () => {
    expect(cleanNameservers(['NS1.Example.com.', ' ns2.example.com ', ''])).toEqual(['ns1.example.com', 'ns2.example.com']);
    for (const bad of [['ns1.a.com'], ['ns1.a.com', 'ns1.a.com'], ['ns1.a.com', '<x>'], ['ns1.a.com', '1.2.3.4'], 'x', Array(14).fill(0).map((_, i) => `ns${i}.a.com`)]) expect(() => cleanNameservers(bad)).toThrow();
  });
});

describe('what the codes mean', () => {
  it('sells on a live yes only', () => {
    expect(verdictOf(100, 0, false)).toBe('available');
    expect(verdictOf(100, 0, true)).toBe('premium');
    // The answer has a status in it even when the question failed. It means nothing then.
    for (const code of [201, 215, 260, 500, -1]) expect(verdictOf(code, 0, false)).toBe('unsure');
    // Offline lookups are guesses from yesterday.
    for (const s of [3, 4, 5, 6, 7, 9, 13, 99, -1]) expect(verdictOf(100, s, false)).toBe('unsure');
    for (const s of [1, 8, 10, 11, 12]) expect(verdictOf(100, s, false)).toBe('taken');
    expect(verdictOf(100, 2, false)).toBe('invalid');
  });
  it('moves a name on 1 only', () => {
    expect(transferVerdictOf(100, 1)).toBe('ready');
    expect(transferVerdictOf(215, 1)).toBe('unsure');
    expect([0, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((s) => transferVerdictOf(100, s))).not.toContain('ready');
  });
});

describe('registrant details', () => {
  it('turns accents into plain letters', () => {
    expect(plain('  José  Müller-Łukasz Straße ’x’ ')).toBe("Jose Muller-Lukasz Strasse 'x'");
  });
  it('writes phone numbers the registry way', () => {
    const phone = (n: string, country: string) => registryPhone(tidyContact({ ...JANE, phone: n, country }));
    expect(phone('(202) 555-0147', 'US')).toBe('+1.2025550147');
    expect(phone('+1 202 555 0147', 'US')).toBe('+1.2025550147');
    expect(phone('1-202-555-0147', 'US')).toBe('+1.2025550147');
    expect(phone('020 7946 0000', 'GB')).toBe('+44.2079460000');
    expect(phone('0044 20 7946 0000', 'GB')).toBe('+44.2079460000');
    expect(localPhone('06 1234 5678', 'IT')).toBe('0612345678');
  });
  it('reports every problem at once', () => {
    expect(contactErrors(tidyContact(JANE))).toEqual([]);
    const all = contactErrors(tidyContact({ ...JANE, name: '', street: '', city: '', postcode: '', country: '', phone: '', email: 'x' })).map((e) => e.field);
    expect(all).toEqual(expect.arrayContaining(['name', 'street', 'city', 'postcode', 'country', 'phone', 'email']));
    expect(contactErrors(tidyContact({ ...JANE, name: '東京' }))[0].field).toBe('name');
    expect(contactErrors(tidyContact({ ...JANE, state: '' }))[0].field).toBe('state');
    expect(contactErrors(tidyContact({ ...JANE, country: 'HK', state: '', postcode: '' }))).toEqual([]);
  });
  it('finds the field behind a Domainbox path', () => {
    expect(fieldOfPath('Contacts.Registrant.Street2')).toBe('street');
    expect(fieldOfPath('Contacts.Tech.Email')).toBe('email');
    expect(fieldOfPath('Nameservers.NS11')).toBe('nameservers');
    expect(fieldOfPath('Extension.ClaimsToken')).toBe('other');
  });
});

describe('prices', () => {
  it('rounds up to a sum that reads like a price', () => {
    expect(boostsFor(14, 0.03)).toBe(467_00000000);
    expect(boostsFor(14, 0.07)).toBe(200_00000000);
    expect(boostsFor(14, 0.5)).toBe(28_00000000);
    expect(boostsFor(14, 0.9)).toBe(15_60000000);
    expect(boostsFor(14, 3)).toBe(4_67000000);
    expect(boostsFor(14, 1000)).toBe(1400000);
  });
  it('never comes out below the dollars asked for', () => {
    for (let i = 1; i < 400; i++) {
      const usd = i * 0.37;
      const rate = 0.004 + (i % 37) * 0.013;
      expect((boostsFor(usd, rate) / 1e8) * rate).toBeGreaterThanOrEqual(usd - 1e-6);
    }
  });
  it('refuses nonsense', () => {
    for (const [a, b] of [[0, 1], [1, 0], [-1, 1], [1, NaN], [1e12, 1e-9]]) expect(() => boostsFor(a, b)).toThrow();
  });
  it('does not sell endings that need more than it asks for', () => {
    expect(canSell('com')).toBe(true);
    for (const t of ['co.uk', 'us', 'nyc', 'de', 'click']) expect(canSell(t)).toBe(false);
    expect(rulesFor('com').contacts).toEqual(['Registrant']);
    expect(rulesFor('art').contacts).toEqual(['Registrant', 'Tech']);
    expect(rulesFor('unheardof').contacts).toHaveLength(4);
  });
});

describe('signed requests', () => {
  const { priv, owner } = burner();
  const parts = { method: 'POST', path: '/api/orders', body: '{"a":1}', server: 's1' };
  const header = signRequest(priv, { ...parts, time: 1_800_000_000, nonce: 'ab'.repeat(16) });
  it('names the key that signed', () => {
    expect(readSignature(header, parts)).toEqual({ owner, time: 1_800_000_000, nonce: 'ab'.repeat(16) });
  });
  it('holds for this request on this server only', () => {
    expect(readSignature(header, { ...parts, method: 'PUT' })).toBeNull();
    expect(readSignature(header, { ...parts, path: '/api/orders?x' })).toBeNull();
    expect(readSignature(header, { ...parts, body: '{"a":2}' })).toBeNull();
    expect(readSignature(header, { ...parts, server: 's2' })).toBeNull();
    expect(readSignature(header.replace('.1800000000.', '.1800000001.'), parts)).toBeNull();
    expect(readSignature(header.replace(owner, burner().owner), parts)).toBeNull();
    for (const h of [undefined, '', 'Bearer x', 'DomainBoost x.y.z.w']) expect(readSignature(h, parts)).toBeNull();
  });
});

describe('telling somebody where their order is', () => {
  const base: OrderView = {
    id: 'x', kind: 'register', domain: 'a.com', years: 1, privacy: true, usd: 14, amount: 100, address: 'gb1', createdAt: 0, expiresAt: 0, state: 'awaiting',
    received: 0, confirmations: 0, confirmationsNeeded: 2, txids: [], expiry: null, delayed: false, message: null, reason: null, refund: null,
  };
  const states = (o: Partial<OrderView>) => stepsOf({ ...base, ...o }).map((s) => s.state).join(' ');
  it('walks through the steps', () => {
    expect(states({})).toBe('now next next next');
    expect(states({ state: 'seen' })).toBe('done now next next');
    expect(states({ state: 'registering' })).toBe('done done now next');
    expect(states({ state: 'done' })).toBe('done done done done');
    expect(states({ kind: 'transfer', state: 'moving' })).toBe('done done done now next');
    expect(states({ kind: 'transfer', state: 'done' })).toBe('done done done done done');
  });
  it('says where the money is', () => {
    const refund = { amount: 5_00000000, reason: 'taken' as const, to: 'gb1', txid: null };
    expect(failText({ ...base, state: 'failed', reason: 'taken', refund })).toContain('Your 5 BSTY go back');
    expect(failText({ ...base, state: 'failed', reason: 'taken', refund: { ...refund, txid: 'ff' } })).toContain('were sent back');
  });
  it('writes dates without a time zone moving them', () => {
    expect(dayLabel('2027-12-29')).toBe('29 Dec 2027');
    expect(daysUntil('2027-01-02', Date.parse('2027-01-01T12:00:00Z'))).toBe(1);
  });
  it('makes links other wallets read', () => {
    const r = { address: 'gb1pabc', amount: 467_00000000, memo: 'my shop.com' };
    expect(buildBip21(r)).toBe('globalboost:gb1pabc?amount=467&message=my%20shop.com');
    expect(buildBurnerLink(r, 'https://burner.globalboost.ai')).toBe('https://burner.globalboost.ai/#/pay?c=bsty&to=gb1pabc&a=467&m=my+shop.com');
  });
});
