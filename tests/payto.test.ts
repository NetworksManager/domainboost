import { HDKey } from '@scure/bip32';
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { describe, expect, it } from 'vitest';
import { ConfigError, readConfig, readPrices } from '../server/config';
import { payToAccount, payToAddress } from '../server/payto';
import { Pricing } from '../server/pricing';
import { parseAddress } from '../src/core/keys';
import { silentLog } from '../server/log';
import { tempFile, XPUB } from './helpers';

const programOf = (address: string) => hex.encode(parseAddress(address, 'bsty')!.script).slice(4);

describe('addresses from an account key', () => {
  it('gives the addresses of BIP86, with the prefix of GlobalBoost', () => {
    // First receiving addresses in the test vectors of BIP86, decoded to the 32 bytes they carry.
    const published = ['bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr', 'bc1p4qhjn9zdvkux4e44uhx8tc55attvtyu358kutcqkudyccelu0was9fqzwh'];
    const pay = payToAccount(XPUB);
    published.forEach((p, i) => {
      const a = pay.addressFor(i);
      expect(a.startsWith('gb1p')).toBe(true);
      expect(programOf(a)).toBe(hex.encode(btc.OutScript.encode(btc.Address().decode(p))).slice(4));
    });
  });
  it('reads what listdescriptors prints', () => {
    const bare = payToAccount(XPUB).addressFor(5);
    expect(payToAccount(`tr([73c5da0a/86h/0h/0h]${XPUB}/0/*)#abcd1234`).addressFor(5)).toBe(bare);
    expect(payToAccount(`tr([73c5da0a/86'/0'/0']${XPUB}/0/*)`).addressFor(5)).toBe(bare);
    expect(payToAccount(`tr(${XPUB}/1/*)`).addressFor(5)).not.toBe(bare);
    expect(payToAccount(`wpkh(${XPUB}/0/*)`).addressFor(5)).toMatch(/^gb1q/);
  });
  it('refuses a private key loudly, and anything damaged', () => {
    const priv = HDKey.fromMasterSeed(new Uint8Array(32).fill(7)).privateExtendedKey;
    expect(() => payToAccount(priv)).toThrow('PRIVATE');
    expect(() => payToAccount(`tr(${priv}/0/*)`)).toThrow('PRIVATE');
    expect(() => payToAccount(XPUB.replace('W', 'X'))).toThrow('damaged');
    for (const bad of ['', 'hello', 'sh(wpkh(' + XPUB + '/0/*))']) expect(() => payToAccount(bad)).toThrow(ConfigError);
    expect(() => payToAddress('bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr')).toThrow('not a GlobalBoost address');
  });
});

describe('settings', () => {
  const login = { DOMAINBOX_RESELLER: 'r', DOMAINBOX_USERNAME: 'u', DOMAINBOX_PASSWORD: 'p' };
  const problems = (env: Record<string, string>) => {
    try {
      readConfig(env);
      return [];
    } catch (e) {
      return (e as ConfigError).problems;
    }
  };
  it('starts in the sandbox unless told otherwise', () => {
    expect(readConfig(login)).toMatchObject({ mode: 'sandbox', confirmations: 1, xpub: null, address: null });
    expect(problems({})).toHaveLength(3);
    expect(problems({ ...login, DOMAINBOX_MODE: 'production' })).toHaveLength(1);
  });
  it('does not go live with anything missing', () => {
    const live = { ...login, DOMAINBOX_MODE: 'live' };
    expect(problems(live).join()).toMatch(/BSTY_USD.*BSTY_XPUB/s);
    expect(readConfig({ ...live, BSTY_USD: '0.02', BSTY_XPUB: XPUB }).confirmations).toBe(2);
    expect(readConfig({ ...live, BSTY_USD: '0.02', BSTY_XPUB: XPUB, SANDBOX_AMOUNT_BSTY: '0.01' }).sandboxAmount).toBeNull();
  });
  it('wants limits around a rate from the web', () => {
    expect(problems({ ...login, BSTY_USD_URL: 'https://x.test' }).join()).toContain('BSTY_USD_MIN');
    expect(problems({ ...login, BSTY_USD: '0' })).toHaveLength(1);
    expect(problems({ ...login, BSTY_USD: 'abc' })).toHaveLength(1);
  });
  it('keeps example prices out of live mode', () => {
    expect(() => readPrices('config/prices.json', 'live')).toThrow('example prices');
    expect(readPrices('config/prices.json', 'sandbox').tlds[0]).toEqual({ tld: 'com', register: 14, transfer: 14 });
    for (const bad of ['{}', 'x', '{"tlds":{"com":0}}', '{"tlds":{"com":"14"}}', '{"tlds":{"<x>":3}}']) expect(() => readPrices(tempFile('p.json', bad), 'sandbox')).toThrow(ConfigError);
  });
});

describe('the rate', () => {
  const shop = (answer: () => Response) =>
    new Pricing({ reviewed: true, tlds: [{ tld: 'com', register: 14, transfer: null }, { tld: 'nyc', register: 30, transfer: null }] }, { fixed: null, url: 'https://rate.test', path: ['quotes', 'USD', 'price'], min: 0.01, max: 0.05 }, silentLog, {
      mode: 'live', sandboxAmount: null, fetchImpl: async () => answer(),
    });
  const price = (n: unknown) => () => new Response(JSON.stringify({ quotes: { USD: { price: n } } }));
  it('sells at a rate it believes', async () => {
    const p = shop(price(0.02));
    expect(p.closed).toBeTruthy();
    await p.refresh();
    expect(p.closed).toBeNull();
    expect(p.quote('com', 'register', 2)).toEqual({ usd: 28, amount: 1400_00000000, rate: 0.02 });
    expect(p.quote('com', 'transfer')).toBeNull();
    // In the price list, but its registry wants proof of an address in New York.
    expect(p.quote('nyc', 'register')).toBeNull();
  });
  it('sells nothing at one it does not', async () => {
    for (const n of [0.5, 0.0001, null, 'x', undefined]) {
      const p = shop(price(n));
      await p.refresh();
      expect(p.closed).toBeTruthy();
      expect(p.quote('com', 'register')).toBeNull();
    }
  });
});
