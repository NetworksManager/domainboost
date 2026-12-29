/** A whole shop with stand-ins for the registry and the chain, and a clock that moves when told to. */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NewOrder } from '../src/core/api';
import { bytesToHex, generatePrivateKey, publicKey } from '../src/core/keys';
import type { Contact } from '../src/core/contact';
import { DemoChain } from '../server/demo/chain';
import { DemoDomainbox, type DemoOptions } from '../server/demo/domainbox';
import { Domainbox } from '../server/domainbox/client';
import type { Log } from '../server/log';
import { Engine } from '../server/orders/engine';
import { OrderStore } from '../server/orders/store';
import { Ordpool } from '../server/ordpool';
import { payToAccount, payToAddress } from '../server/payto';
import { Pricing } from '../server/pricing';

/** From BIP86: the account key of the "abandon ... about" seed. */
export const XPUB = 'xpub6BgBgsespWvERF3LHQu6CnqdvfEvtMcQjYrcRzx53QJjSxarj2afYWcLteoGVky7D3UKDP9QyrLprQ3VCECoY49yfdDEHGCtMMj92pReUsQ';

export const JANE: Contact = { name: 'Jane Doe', organisation: '', street: '12 Wharf Street', city: 'Washington', state: 'DC', postcode: '20024', country: 'US', phone: '2025550147', email: 'jane@potomacforge.co' };

export const order = (domain: string, patch: Partial<NewOrder> = {}): NewOrder => ({ kind: 'register', domain, years: 1, privacy: true, contact: JANE, ...patch });

export interface Line {
  level: string;
  event: string;
  data: Record<string, unknown>;
}
export function memoryLog(): Log & { lines: Line[] } {
  const lines: Line[] = [];
  const at = (level: string) => (event: string, data: object = {}) => void lines.push({ level, event, data: data as Record<string, unknown> });
  return { lines, info: at('info'), warn: at('warn'), error: at('error') };
}

export const PASSWORD = 'p&ss<word>"!';

export interface TestShopOptions extends DemoOptions {
  shared?: boolean;
  confirmations?: number;
  dataDir?: string;
  testPayments?: boolean;
  /** Reuse the outside world, as after a restart. */
  world?: { registry: DemoDomainbox; chain: DemoChain; clock: { t: number } };
}

export function testShop(o: TestShopOptions = {}) {
  const clock = o.world?.clock ?? { t: 1_800_000_000 };
  const now = () => clock.t;
  const registry = o.world?.registry ?? new DemoDomainbox({ dryRuns: true, ...o, now: () => new Date(clock.t * 1000) });
  const chain = o.world?.chain ?? new DemoChain({ blockSeconds: 1e9, now });
  const log = memoryLog();
  const dataDir = o.dataDir ?? mkdtempSync(join(tmpdir(), 'dbo-test-'));
  const domainbox = new Domainbox({ base: 'https://sandbox.domainbox.net', credentials: { reseller: 'r', username: 'u', password: PASSWORD }, log, fetchImpl: registry.fetch });
  const ordpool = new Ordpool('https://ordpool.test', chain.fetch);
  const rate = { fixed: 0.03, url: null, path: [], min: 0, max: 0 };
  const pricing = new Pricing({ reviewed: true, tlds: [{ tld: 'com', register: 14, transfer: 14 }, { tld: 'net', register: 16, transfer: 16 }, { tld: 'art', register: 20, transfer: 20 }] }, rate, log, { mode: 'sandbox', sandboxAmount: null });
  const store = new OrderStore(dataDir);
  const shared = payToAccount(XPUB).addressFor(77);
  const engine = new Engine({
    domainbox, store, chain: ordpool, pricing, payTo: o.shared ? payToAddress(shared) : payToAccount(XPUB), confirmations: o.confirmations ?? 1,
    nameservers: ['ns1.dnsfarm.org', 'ns2.dnsfarm.org'], holdMinutes: 30, testPayments: o.testPayments ?? true, transferEvery: 10, log, now,
  });
  /** Lets a round run and everything it started finish. */
  const round = async () => {
    await engine.tick();
    await engine.settle();
  };
  const sent = (command: string) => registry.calls.filter((c) => c.command === command);
  /** RegisterDomain calls that were meant, not dry runs. */
  const bought = () => sent('RegisterDomain').filter((c) => !c.params.CommandOptions);
  return { clock, registry, chain, log, dataDir, domainbox, ordpool, pricing, store, engine, round, sent, bought, world: { registry, chain, clock } };
}

export function burner() {
  const priv = generatePrivateKey();
  const pub = publicKey(priv);
  return { priv, pub, owner: bytesToHex(pub.slice(1)) };
}

export function tempFile(name: string, text: string): string {
  const f = join(mkdtempSync(join(tmpdir(), 'dbo-file-')), name);
  writeFileSync(f, text);
  return f;
}
