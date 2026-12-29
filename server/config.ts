/**
 * Everything that can be set, read from the environment once at start. A shop
 * that would lose money or strand a buyer does not start: in live mode every
 * price, address and rate has to be there, and what is missing is listed.
 */
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Mode } from '../src/core/api';
import { cleanNameservers } from '../src/core/domain';
import { parseCoin } from '../src/core/format';
import type { Credentials } from './domainbox/client';

export interface RateSource {
  /** Dollars for one BSTY, set by hand. */
  fixed: number | null;
  /** Or a JSON address that knows it, and where in the JSON it is. */
  url: string | null;
  path: string[];
  /** A rate outside these is not believed, and nothing is sold until it is back inside. */
  min: number;
  max: number;
}

export interface Config {
  mode: Mode;
  credentials: Credentials;
  /** Account public key or descriptor: every order gets its own address. */
  xpub: string | null;
  /** Or one address for all orders, told apart by the last digits of the amount. */
  address: string | null;
  confirmations: number;
  rate: RateSource;
  pricesFile: string;
  nameservers: string[];
  holdMinutes: number;
  /** Sandbox only: charge this many boosts whatever the price list says, to try real payments with small change. */
  sandboxAmount: number | null;
  ordpoolUrl: string;
  burnerUrl: string;
  host: string;
  port: number;
  trustProxy: boolean;
  dataDir: string;
  adminToken: string | null;
}

export class ConfigError extends Error {
  constructor(public problems: string[]) {
    super(problems.join('\n'));
  }
}

/** Reads .env next to package.json, without overwriting what is already set. */
export function loadEnvFile(file = '.env'): void {
  if (existsSync(file)) process.loadEnvFile(file);
}

export function readConfig(env: NodeJS.ProcessEnv = process.env, demo = false): Config {
  const problems: string[] = [];
  const get = (k: string) => env[k]?.trim() || null;
  const number = (k: string, fallback: number, min: number, max: number, whole = true): number => {
    const v = get(k);
    if (v === null) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) {
      problems.push(`${k} must be a ${whole ? 'whole ' : ''}number from ${min} to ${max}.`);
      return fallback;
    }
    return n;
  };
  const link = (k: string, fallback: string): string => {
    const v = get(k) ?? fallback;
    if (!URL.canParse(v) || !/^https?:$/.test(new URL(v).protocol)) problems.push(`${k} is not a web address.`);
    return v.replace(/\/+$/, '');
  };

  const wanted = demo ? 'demo' : (get('DOMAINBOX_MODE') ?? 'sandbox').toLowerCase();
  if (!['demo', 'sandbox', 'live'].includes(wanted)) problems.push('DOMAINBOX_MODE must be sandbox, live or demo.');
  const mode = wanted as Mode;
  const live = mode === 'live';

  const credentials = { reseller: get('DOMAINBOX_RESELLER') ?? '', username: get('DOMAINBOX_USERNAME') ?? '', password: get('DOMAINBOX_PASSWORD') ?? '' };
  if (mode === 'demo') Object.assign(credentials, { reseller: 'demo', username: 'demo', password: 'demo' });
  else for (const k of ['reseller', 'username', 'password'] as const) if (!credentials[k]) problems.push(`DOMAINBOX_${k.toUpperCase()} is missing. To look around without an account, run: npm run dev:demo`);

  const url = mode === 'demo' ? null : get('BSTY_USD_URL');
  const rate: RateSource = {
    fixed: get('BSTY_USD') ? number('BSTY_USD', 0, 1e-8, 1e6, false) : null,
    url,
    path: (get('BSTY_USD_PATH') ?? '').split('.').filter(Boolean),
    min: number('BSTY_USD_MIN', 0, 0, 1e6, false),
    max: number('BSTY_USD_MAX', 0, 0, 1e6, false),
  };
  if (url && !(rate.min > 0 && rate.max > rate.min)) problems.push('BSTY_USD_URL needs BSTY_USD_MIN and BSTY_USD_MAX: the lowest and highest rate you are willing to sell at.');
  if (!url && rate.fixed === null) {
    if (live) problems.push('BSTY_USD is missing: how many dollars one BSTY counts for.');
    else rate.fixed = 0.03; // a stand-in, only outside live mode
  }

  const xpub = get('BSTY_XPUB');
  const address = get('BSTY_ADDRESS');
  if (xpub && address) problems.push('Set BSTY_XPUB or BSTY_ADDRESS, not both.');
  if (live && !xpub && !address) problems.push('BSTY_XPUB (or BSTY_ADDRESS) is missing: where buyers pay to.');

  let nameservers: string[] = [];
  try {
    // Domainbox's own DNS, where a zone can be made for any domain in the account.
    nameservers = cleanNameservers((get('DEFAULT_NAMESERVERS') ?? 'ns1.dnsfarm.org,ns2.dnsfarm.org,ns3.dnsfarm.org').split(','));
  } catch (e) {
    problems.push(`DEFAULT_NAMESERVERS: ${(e as Error).message}`);
  }

  const small = get('SANDBOX_AMOUNT_BSTY');
  const sandboxAmount = small ? parseCoin(small) : null;
  if (small && (!sandboxAmount || sandboxAmount < 1000)) problems.push('SANDBOX_AMOUNT_BSTY must be an amount of at least 0.00001.');

  const adminToken = get('ADMIN_TOKEN');
  if (adminToken && adminToken.length < 24) problems.push('ADMIN_TOKEN must have at least 24 characters. Try: openssl rand -hex 24');

  const config: Config = {
    mode,
    credentials,
    xpub,
    address,
    confirmations: number('BSTY_CONFIRMATIONS', live ? 2 : 1, 1, 100),
    rate,
    pricesFile: resolve(get('PRICES_FILE') ?? 'config/prices.json'),
    nameservers,
    holdMinutes: number('HOLD_MINUTES', 30, 5, 1440),
    sandboxAmount: mode === 'sandbox' ? sandboxAmount : null,
    ordpoolUrl: link('ORDPOOL_URL', 'https://ordpool.globalboost.ai'),
    burnerUrl: link('BURNER_URL', 'https://burner.globalboost.ai'),
    host: get('HOST') ?? '127.0.0.1',
    port: number('PORT', 8787, 1, 65535),
    trustProxy: get('TRUST_PROXY') === '1',
    // Orders of different modes never share a folder. The demo forgets everything, like its made-up registry does.
    dataDir: mode === 'demo' ? mkdtempSync(join(tmpdir(), 'domainboost-demo-')) : resolve(get('DATA_DIR') ?? 'data', mode),
    adminToken,
  };
  if (problems.length) throw new ConfigError(problems);
  return config;
}

export interface PriceList {
  reviewed: boolean;
  /** Ending to dollars per year. Order is the order they are shown in. */
  tlds: { tld: string; register: number; transfer: number | null }[];
}

export function readPrices(file: string, mode: Mode): PriceList {
  let raw: { reviewed?: unknown; tlds?: Record<string, unknown> };
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new ConfigError([`The price list ${file} cannot be read: ${(e as Error).message}`]);
  }
  const problems: string[] = [];
  const tlds: PriceList['tlds'] = [];
  for (const [key, value] of Object.entries(raw.tlds ?? {})) {
    const tld = key.replace(/^\./, '').toLowerCase();
    const v = (typeof value === 'number' ? { register: value } : value) as { register?: unknown; transfer?: unknown };
    const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0 && n < 100_000;
    if (!/^[a-z]{2,}(\.[a-z]{2,})?$/.test(tld) || !ok(v?.register) || (v.transfer !== undefined && !ok(v.transfer))) problems.push(`Price list: "${key}" needs a price in dollars above zero.`);
    else tlds.push({ tld, register: v.register, transfer: (v.transfer as number | undefined) ?? null });
  }
  if (!tlds.length) problems.push('The price list has no endings in it.');
  if (mode === 'live' && raw.reviewed !== true) problems.push('config/prices.json still has example prices. Put in your own, above what Domainbox charges you, and set "reviewed": true.');
  if (problems.length) throw new ConfigError(problems);
  return { reviewed: raw.reviewed === true, tlds };
}
