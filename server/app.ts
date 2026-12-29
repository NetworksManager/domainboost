/**
 * The HTTP side: a dozen routes on node:http, and the built app as static
 * files. Nothing here knows SOAP or money. It checks who is asking, how often,
 * and whether the question makes sense, and hands it on.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import type { ApiError, CheckReply, DomainDetails, NameResult, NewOrder, OwnedDomain, ShopConfig, SuggestReply, TransferReply } from '../src/core/api';
import { AUTH_WINDOW, readSignature } from '../src/core/auth';
import { isSuccess, TRANSFER_TEXT, type Verdict } from '../src/core/availability';
import { cleanNameservers, exactName, parseName } from '../src/core/domain';
import type { Config } from './config';
import { DomainboxDown, type Domainbox } from './domainbox/client';
import type { Log } from './log';
import { OrderRefused, type Engine } from './orders/engine';
import type { OrderStore, StoredOrder } from './orders/store';
import type { Ordpool } from './ordpool';
import type { Pricing } from './pricing';

export interface AppDeps {
  config: Config;
  domainbox: Domainbox;
  store: OrderStore;
  engine: Engine;
  pricing: Pricing;
  ordpool: Ordpool;
  testPayments: boolean;
  log: Log;
  /** Folder with the built app. */
  staticDir: string | null;
}

class Refused extends Error {
  constructor(
    public status: number,
    public body: ApiError,
  ) {
    super(body.error);
  }
}
const no = (status: number, error: string, code?: ApiError['code'], extra: Partial<ApiError> = {}): never => {
  throw new Refused(status, { error, code, ...extra });
};

/** So many requests per minute, per visitor and kind. Availability checks reach real registries. */
class Limiter {
  private hits = new Map<string, { n: number; until: number }>();
  allow(key: string, perMinute: number): boolean {
    const now = Date.now();
    if (this.hits.size > 20_000) for (const [k, h] of this.hits) if (h.until < now) this.hits.delete(k);
    const h = this.hits.get(key);
    if (!h || h.until < now) {
      this.hits.set(key, { n: 1, until: now + 60_000 });
      return true;
    }
    return ++h.n <= perMinute;
  }
}

/** Remembers an answer for a short time, so that ten people typing the same name ask the registry once. */
class Memo<T> {
  private m = new Map<string, { until: number; value: Promise<T> }>();
  constructor(private ms: number) {}
  get(key: string, make: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = this.m.get(key);
    if (hit && hit.until > now) return hit.value;
    if (this.m.size > 5000) this.m.clear();
    const value = make();
    this.m.set(key, { until: now + this.ms, value });
    value.catch(() => this.m.delete(key));
    return value;
  }
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};

const SECURITY = {
  // The app talks to this server and to nobody else, and no other page may frame it.
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

const MAX_BODY = 64 * 1024;
/** A signed transaction with many coins in it is longer than any other request. */
const MAX_TX_BODY = 512 * 1024;

export function createApp(d: AppDeps): (req: IncomingMessage, res: ServerResponse) => void {
  const { config, domainbox, store, engine, pricing, ordpool } = d;
  const limit = new Limiter();
  const nonces = new Map<string, number>();
  const checks = new Memo<Verdict>(60_000);
  const suggestions = new Memo<NameResult[]>(120_000);
  const chainReads = new Memo<{ status: number; type: string; body: string }>(3_000);

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY });
    res.end(JSON.stringify(body));
  };

  const priced = (name: string, verdict: Verdict): NameResult => {
    const p = parseName(name, pricing.endings);
    const q = verdict === 'available' && p.tld ? pricing.quote(p.tld, 'register') : null;
    return { name, label: p.label, tld: p.tld ?? '', verdict, price: q?.amount ?? null, usd: q?.usd ?? null };
  };

  const shop = (): ShopConfig => ({
    mode: config.mode,
    server: store.serverId,
    now: Math.floor(Date.now() / 1000),
    tlds: pricing.shelf(),
    rate: pricing.usdPerBsty,
    closed: pricing.closed,
    confirmations: config.confirmations,
    testPayments: d.testPayments,
    fixedAmount: config.sandboxAmount,
    holdMinutes: config.holdMinutes,
    burnerUrl: config.burnerUrl,
  });

  /** The burner that signed this request, or an error that says what to do. */
  const signer = (req: IncomingMessage, path: string, body: string): string => {
    const s = readSignature(req.headers.authorization, { method: req.method ?? 'GET', path, body, server: store.serverId });
    if (!s) return no(401, 'This request is not signed by a burner.', 'auth');
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(now - s.time) > AUTH_WINDOW) return no(401, "This device's clock is off.", 'clock', { now });
    for (const [n, until] of nonces) if (until < now) nonces.delete(n);
    if (nonces.has(s.nonce)) return no(401, 'This request was used before.', 'auth');
    nonces.set(s.nonce, s.time + AUTH_WINDOW + 1);
    return s.owner;
  };

  const orderOf = (id: string): StoredOrder => store.get(id) ?? no(404, 'There is no such order.', 'missing');

  /**
   * The order that gives this burner a say over a domain: the latest one that got it. A name that ran out can
   * be registered again by somebody else, and then the earlier owner has no say in it any more.
   */
  const ownedBy = (owner: string, domain: string): StoredOrder => {
    const latest = store.all().filter((o) => o.domain === domain && o.state === 'done').sort((a, b) => b.stateAt - a.stateAt)[0];
    return latest?.owner === owner ? latest : no(404, 'This burner has no such domain.', 'missing');
  };

  const isAdmin = (req: IncomingMessage): boolean => {
    const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!config.adminToken || !given) return false;
    const h = (s: string) => createHash('sha256').update(s).digest();
    return timingSafeEqual(h(given), h(config.adminToken));
  };

  async function api(req: IncomingMessage, url: URL, body: string, who: string): Promise<unknown> {
    const method = req.method ?? 'GET';
    const path = url.pathname.slice(4); // without "/api"
    const signedPath = url.pathname + url.search;
    const json = <T>(): T => {
      try {
        const v = JSON.parse(body) as unknown;
        if (v && typeof v === 'object') return v as T;
      } catch {
        /* told below */
      }
      return no(400, 'That request cannot be read.', 'invalid');
    };
    const allow = (kind: string, perMinute: number) => limit.allow(`${kind}:${who}`, perMinute) || no(429, 'That was a lot at once. Wait a minute.', 'busy');
    const route = `${method} ${path}`;
    let m: RegExpExecArray | null;

    if (route === 'GET /config') return shop();

    if (route === 'GET /check') {
      allow('check', 60);
      const p = parseName((url.searchParams.get('name') ?? '').slice(0, 300), pricing.endings);
      if (p.problem) return no(400, p.problem, 'invalid');
      if (!p.tld || !p.sold) return no(400, p.tld ? `.${p.tld} names are not sold here.` : 'Which ending?', 'invalid');
      const name = `${p.label}.${p.tld}`;
      const verdict = await checks.get(name, async () => {
        const v = (await domainbox.check(name)).verdict;
        // "Do not know" is not worth remembering. The next question may get an answer.
        if (v === 'unsure') throw new DomainboxDown('The registry did not answer.');
        return v;
      }).catch((e) => {
        if (e instanceof DomainboxDown) return 'unsure' as const;
        throw e;
      });
      return { result: priced(name, verdict) } satisfies CheckReply;
    }

    if (route === 'GET /suggest') {
      allow('suggest', 40);
      const p = parseName((url.searchParams.get('label') ?? '').slice(0, 300), pricing.endings);
      if (p.problem) return no(400, p.problem, 'invalid');
      const similar = url.searchParams.get('similar') === '1';
      const results = await suggestions.get(`${p.label}:${similar}`, async () => {
        const first = pricing.endings.slice(0, 10);
        const r = await domainbox.checkMany(p.label, first, similar);
        const known = new Map(r.sameName.map((x) => [x.name, x.verdict]));
        const same = first.map((t) => priced(`${p.label}.${t}`, known.get(`${p.label}.${t}`) ?? 'unsure'));
        const others = r.similar.filter((x) => x.verdict === 'available' && !known.has(x.name) && exactName(x.name, pricing.endings)).map((x) => priced(x.name, x.verdict));
        return [...same, ...others];
      });
      return { results } satisfies SuggestReply;
    }

    if (route === 'GET /transfer') {
      allow('check', 60);
      const p = parseName((url.searchParams.get('name') ?? '').slice(0, 300), pricing.endings);
      if (p.problem || !p.tld) return no(400, p.problem ?? 'Give the whole name, with its ending.', 'invalid');
      const q = p.sold ? pricing.quote(p.tld, 'transfer') : null;
      if (!q) return no(400, `.${p.tld} names cannot be moved here.`, 'invalid');
      const name = `${p.label}.${p.tld}`;
      const r = await domainbox.checkTransfer(name);
      return { name, verdict: r.verdict, text: TRANSFER_TEXT[r.verdict], registrar: r.registrar, price: q.amount, usd: q.usd } satisfies TransferReply;
    }

    if (route === 'POST /orders') {
      const owner = signer(req, signedPath, body);
      allow('order', 12);
      return engine.view(await engine.place(owner, json<NewOrder>()));
    }
    if ((m = /^GET \/orders\/([\w-]{22})$/.exec(route))) return engine.view(orderOf(m[1]));
    if ((m = /^POST \/orders\/([\w-]{22})\/test-payment$/.exec(route))) {
      if (!d.testPayments) return no(404, 'Not found.', 'missing');
      const o = orderOf(m[1]);
      engine.payForTest(o);
      return engine.view(o);
    }

    if (route === 'GET /domains') {
      const owner = signer(req, signedPath, body);
      const mine = store.all().filter((o) => o.owner === owner && (o.state !== 'expired' || o.received > 0) && (o.state !== 'awaiting' || o.received > 0 || o.expiresAt > Date.now() / 1000));
      return mine.sort((a, b) => b.createdAt - a.createdAt).map((o): OwnedDomain => ({ domain: o.domain, orderId: o.id, kind: o.kind, state: o.state, since: o.stateAt, expiry: o.expiry }));
    }
    if ((m = /^(GET|PUT) \/domains\/([a-z0-9.-]{3,253})(\/nameservers)?$/.exec(route))) {
      const owner = signer(req, signedPath, body);
      allow('domain', 40);
      const o = ownedBy(owner, m[2]);
      if (m[1] === 'PUT') {
        if (!m[3]) return no(404, 'Not found.', 'missing');
        let list: string[];
        try {
          list = cleanNameservers(json<{ nameservers?: unknown }>().nameservers);
        } catch (e) {
          if (e instanceof Refused) throw e;
          return no(422, (e as Error).message, 'invalid', { fields: [{ field: 'nameservers', message: (e as Error).message }] });
        }
        const r = await domainbox.setNameservers(o.domain, list);
        if (!isSuccess(r.code)) {
          const why = r.issues[0]?.message || r.message || 'The registry did not accept these nameservers.';
          return no(422, why, 'invalid', { fields: [{ field: 'nameservers', message: why }] });
        }
        return { nameservers: list };
      }
      if (m[3]) return no(404, 'Not found.', 'missing');
      const rec = await domainbox.query(o.domain);
      if (!rec) return no(502, 'Domainbox does not list this domain right now.', 'upstream');
      if (rec.expiry && rec.expiry !== o.expiry) store.save(Object.assign(o, { expiry: rec.expiry }));
      return { domain: o.domain, status: rec.status, created: rec.created, expiry: rec.expiry, locked: rec.locked, privacy: rec.privacy, nameservers: rec.nameservers, registrant: rec.registrant } satisfies DomainDetails;
    }

    if (path.startsWith('/admin/')) {
      allow('admin', 60);
      if (!isAdmin(req)) return no(404, 'Not found.', 'missing');
      if (route === 'GET /admin/orders')
        return store.all().sort((a, b) => b.createdAt - a.createdAt).map(({ contact, authCode, ...o }) => ({ ...o, hasContact: !!contact, hasAuthCode: !!authCode }));
      if ((m = /^POST \/admin\/orders\/([\w-]{22})\/(refunded|retry|stop)$/.exec(route))) {
        const o = orderOf(m[1]);
        if (m[2] === 'retry') engine.retry(o);
        else if (m[2] === 'stop') engine.giveUp(o);
        else {
          const txid = String(json<{ txid?: unknown }>().txid ?? '');
          if (!/^[0-9a-f]{64}$/.test(txid)) return no(400, 'Give the transaction id of the refund.', 'invalid');
          engine.refunded(o, txid);
        }
        d.log.info('admin', { action: m[2], id: o.id });
        return { ok: true };
      }
    }
    return no(404, 'Not found.', 'missing');
  }

  function files(req: IncomingMessage, res: ServerResponse, url: URL): void {
    if (!d.staticDir || (req.method !== 'GET' && req.method !== 'HEAD')) return send(res, 404, { error: 'Not found.' });
    let path: string;
    try {
      path = normalize(decodeURIComponent(url.pathname));
    } catch {
      return send(res, 400, { error: 'Bad address.' });
    }
    let file = join(d.staticDir, path);
    if (!file.startsWith(d.staticDir + sep) && file !== d.staticDir) return send(res, 404, { error: 'Not found.' });
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(d.staticDir, 'index.html');
    if (!existsSync(file)) return send(res, 404, { error: 'The app is not built yet. Run: npm run build' });
    // Built files carry a hash in their name and never change. Everything else is asked for again.
    const forever = path.startsWith(`${sep}assets${sep}`);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Content-Length': statSync(file).size, 'Cache-Control': forever ? 'public, max-age=31536000, immutable' : 'no-cache', ...SECURITY });
    if (req.method === 'HEAD') return void res.end();
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }

  const read = async (req: IncomingMessage, max: number): Promise<string> => {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > max) no(413, 'That request is too large.', 'invalid');
      parts.push(chunk as Buffer);
    }
    return Buffer.concat(parts).toString('utf8');
  };

  return (req, res) => {
    const url = new URL(req.url ?? '/', 'http://shop');
    // Behind a proxy of our own, the last address in the list is the one that proxy saw.
    const who = (config.trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim()) || req.socket.remoteAddress || '?';
    if (url.pathname === '/healthz') return send(res, 200, { ok: true, mode: config.mode });
    if (!url.pathname.startsWith('/api/')) return files(req, res, url);

    (async () => {
      if (url.pathname.startsWith('/api/chain/')) {
        if (!limit.allow(`chain:${who}`, 240)) no(429, 'That was a lot at once. Wait a minute.', 'busy');
        const path = url.pathname.slice('/api/chain'.length) + url.search;
        const body = req.method === 'POST' ? await read(req, MAX_TX_BODY) : '';
        const ask = async () => (await ordpool.pass(req.method ?? 'GET', path, body)) ?? no(404, 'Not found.', 'missing');
        const r = await (req.method === 'POST' ? ask() : chainReads.get(path, ask)).catch((e: Error) => {
          if (e instanceof Refused) throw e;
          d.log.warn('chain.unreachable', { error: e.message });
          return no(502, 'The GlobalBoost server did not answer.', 'upstream');
        });
        res.writeHead(r.status, { 'Content-Type': r.type, 'Cache-Control': 'no-store', ...SECURITY });
        return void res.end(r.body);
      }
      send(res, 200, await api(req, url, await read(req, MAX_BODY), who));
    })().catch((e: Error) => {
      if (res.headersSent) return void res.destroy();
      if (e instanceof Refused) return send(res, e.status, e.body);
      if (e instanceof OrderRefused) return send(res, { invalid: 422, taken: 409, closed: 503, busy: 429, upstream: 502 }[e.code], { error: e.message, code: e.code, fields: e.fields } satisfies ApiError);
      if (e instanceof DomainboxDown) return send(res, 502, { error: 'The registry did not answer. Try again in a moment.', code: 'upstream' } satisfies ApiError);
      d.log.error('request.failed', { path: url.pathname, error: e.message });
      send(res, 500, { error: 'Something went wrong on the server.' } satisfies ApiError);
    });
  };
}
