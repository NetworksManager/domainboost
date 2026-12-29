/** Starts DomainBoost: `npm start`, or `npm run start:demo` for made-up coins and a made-up registry. */
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { ConfigError, loadEnvFile, readConfig } from './config';
import { consoleLog } from './log';
import { openShop, type Shop } from './shop';

const demo = process.argv.includes('--demo');
if (!demo) loadEnvFile();

let shop: Shop;
const log = consoleLog();
try {
  const config = readConfig(process.env, demo);
  const dist = resolve('dist');
  shop = openShop(config, log, existsSync(dist) ? dist : null);
} catch (e) {
  if (!(e instanceof ConfigError)) throw e;
  console.error('\nDomainBoost cannot start:\n' + e.problems.map((p) => `  - ${p}`).join('\n') + '\n\nSettings go into .env (see .env.example).\n');
  process.exit(1);
}

const { config, engine, pricing } = shop;
await pricing.start();
const server = createServer(shop.handler);
server.requestTimeout = 120_000;
server.listen(config.port, config.host, () => log.info('started', { mode: config.mode, url: `http://${config.host}:${config.port}`, endings: pricing.endings.length, pays: config.xpub ? 'one address per order' : config.address ? 'one address, amounts differ' : demo ? 'demo coins' : 'test payments only' }));

// Every few seconds: has anything arrived, is anything due?
const beat = setInterval(() => void engine.tick(), demo ? 1500 : 8000);

/** Finishes what is running before leaving, so that no answer from Domainbox is lost to a restart. */
let leaving = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => {
    if (leaving) process.exit(1);
    leaving = true;
    clearInterval(beat);
    pricing.stop();
    server.close();
    log.info('stopping', { signal });
    const giveUp = setTimeout(() => process.exit(0), 95_000);
    void engine.settle().then(() => {
      clearTimeout(giveUp);
      process.exit(0);
    });
  });
