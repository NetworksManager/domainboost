/** Puts the parts together. index.ts starts it for real, the tests start it with stand-ins. */
import { HDKey } from '@scure/bip32';
import { sha256 } from '@noble/hashes/sha2.js';
import { createApp } from './app';
import { readPrices, type Config } from './config';
import { DemoChain } from './demo/chain';
import { DemoDomainbox } from './demo/domainbox';
import { Domainbox, HOSTS } from './domainbox/client';
import type { Log } from './log';
import { Engine } from './orders/engine';
import { OrderStore } from './orders/store';
import { Ordpool } from './ordpool';
import { payToAccount, payToAddress } from './payto';
import { Pricing } from './pricing';

export interface Shop {
  config: Config;
  engine: Engine;
  store: OrderStore;
  pricing: Pricing;
  domainbox: Domainbox;
  handler: ReturnType<typeof createApp>;
}

export interface Parts {
  registry?: DemoDomainbox;
  chain?: DemoChain;
}

export function openShop(config: Config, log: Log, staticDir: string | null, parts: Parts = {}): Shop {
  const demo = config.mode === 'demo';
  const registry = parts.registry ?? (demo ? new DemoDomainbox({ dryRuns: true }) : undefined);
  const chain = parts.chain ?? (demo ? new DemoChain({ gift: 1148_75000000 }) : undefined);

  const pricing = new Pricing(readPrices(config.pricesFile, config.mode), config.rate, log, { mode: config.mode, sandboxAmount: config.sandboxAmount });
  const domainbox = new Domainbox({ base: HOSTS[config.mode === 'live' ? 'live' : 'sandbox'], credentials: config.credentials, log, fetchImpl: registry?.fetch });
  const ordpool = new Ordpool(config.ordpoolUrl, chain?.fetch);
  const store = new OrderStore(config.dataDir);
  // The demo's shop has a key of its own, known to everybody. Its coins are made up.
  const demoAccount = () => payToAccount(HDKey.fromMasterSeed(sha256(new TextEncoder().encode('DomainBoost demo shop'))).derive("m/86'/0'/0'").publicExtendedKey);
  const payTo = config.xpub ? payToAccount(config.xpub) : config.address ? payToAddress(config.address) : demo ? demoAccount() : null;
  // Pretending to pay exists outside live mode only, and is decided here, in one place.
  const testPayments = config.mode !== 'live';

  const engine = new Engine({ domainbox, store, chain: ordpool, pricing, payTo, confirmations: config.confirmations, nameservers: config.nameservers, holdMinutes: config.holdMinutes, testPayments, transferEvery: demo ? 10 : 600, log });
  const handler = createApp({ config, domainbox, store, engine, pricing, ordpool, testPayments, log, staticDir });
  return { config, engine, store, pricing, domainbox, handler };
}
