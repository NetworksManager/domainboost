/**
 * The life of an order, from the price to the name.
 *
 *   awaiting ──► seen ──► registering ──► done
 *      │                      │   └─────► moving ──► done      (transfers)
 *      └──► expired           └──► failed, with a refund to send
 *
 * Two promises are kept here:
 *
 * A name is only registered once it is paid for. The money must have the number
 * of blocks on top that the shop asks for.
 *
 * A paid order is registered once. "registering" is on disk before the command
 * goes out. When an answer gets lost, nothing is repeated blindly: Domainbox is
 * asked whether the domain is in the account already, and only a clear no leads
 * to another attempt. The same happens for orders found in that state at start.
 */
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import type { FailReason, NewOrder, OrderView } from '../../src/core/api';
import { TRANSFER_TEXT } from '../../src/core/availability';
import { contactErrors, EMPTY_CONTACT, fieldOfPath, tidyContact, type Contact, type FieldError } from '../../src/core/contact';
import { exactName } from '../../src/core/domain';
import { CHAINS } from '../../src/core/networks';
import { rulesFor, type ContactRole } from '../../src/core/tlds';
import { DomainboxDown, DryRunWasReal, type Domainbox, type DomainRecord, type Result } from '../domainbox/client';
import type { Log } from '../log';
import type { Arrival, Chain } from '../ordpool';
import type { PayTo } from '../payto';
import type { Pricing } from '../pricing';
import { newOrderId, viewOf, type OrderStore, type StoredOrder } from './store';

const HOUR = 3600;
const DAY = 24 * HOUR;
/** An unpaid order is watched this long, in case the money comes late. */
const WATCH_UNPAID = 7 * DAY;
/** How long somebody has to add what is missing from a partial payment. */
const TOP_UP = DAY;
/** A finished order is watched this long, in case it is paid twice. */
const WATCH_DONE = DAY;
/** Orders that are over are looked at this often, in seconds. The ones somebody is waiting for are looked at every time. */
const SLOW = 120;
/** Block times can be off by up to two hours, so a payment may seem to be that much older than its order. */
const CLOCK_SLACK = 2 * HOUR;
/** Less than this too much is not worth a refund: 0.01 BSTY. */
const OVERPAID_FROM = 1_000_000;

/** Codes of RegisterDomain that mean the name is ours: registered, accepted, or registered with a small part missing. */
const REGISTERED = new Set([100, 101, 102, 110, 121]);
/** Codes that will not change by asking again. */
const REFUSED = new Set([230, 240, 250, 260, 261, 262, 263, 292]);
const EXISTS = 290;
/** QueryTransfer: 1 and 2 pending, 9 waiting for the other registrar, 3 completed. The rest ended without the domain. */
const TRANSFER_DONE = 3;
const TRANSFER_ENDED = new Set([4, 5, 6, 7, 8, 10]);

/** An order that cannot be placed. The message and fields can be shown as they are. */
export class OrderRefused extends Error {
  constructor(
    message: string,
    public code: 'invalid' | 'taken' | 'closed' | 'busy' | 'upstream',
    public fields: FieldError[] = [],
  ) {
    super(message);
  }
}

export interface EngineOptions {
  domainbox: Domainbox;
  store: OrderStore;
  chain: Chain;
  pricing: Pricing;
  /** Null: a sandbox where nothing is paid. */
  payTo: PayTo | null;
  confirmations: number;
  nameservers: string[];
  holdMinutes: number;
  testPayments: boolean;
  /** Seconds between two looks at a running transfer. */
  transferEvery?: number;
  log: Log;
  /** Unix seconds. */
  now?: () => number;
}

const taprootOf = (owner: string): string => btc.p2tr(hex.decode(owner), undefined, CHAINS.bsty.net).address!;
const dayOf = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);

export class Engine {
  private ticking = false;
  private working = new Map<string, Promise<void>>();
  /** When a finished or expired order was last looked at. */
  private looked = new Map<string, number>();

  constructor(private o: EngineOptions) {}

  private now(): number {
    return this.o.now?.() ?? Math.floor(Date.now() / 1000);
  }
  view(o: StoredOrder): OrderView {
    return viewOf(o, this.o.confirmations, this.now());
  }

  private to(o: StoredOrder, state: StoredOrder['state'], patch: Partial<StoredOrder> = {}): void {
    if (o.state !== state) this.o.log.info('order.state', { id: o.id, domain: o.domain, from: o.state, to: state, ...(patch.message ? { message: patch.message } : {}) });
    Object.assign(o, patch, { state, stateAt: o.state === state ? o.stateAt : this.now() });
    this.o.store.save(o);
  }

  /* ---------------- placing an order ---------------- */

  /**
   * Checks everything that can be checked before anybody pays: the details, the
   * name, live at the registry, and the whole registration as a dry run where
   * Domainbox offers one.
   */
  async place(owner: string, input: NewOrder): Promise<StoredOrder> {
    const { domainbox, pricing, store } = this.o;
    const now = this.now();
    if (pricing.closed) throw new OrderRefused(pricing.closed, 'closed');
    if (input.kind !== 'register' && input.kind !== 'transfer') throw new OrderRefused('That kind of order does not exist.', 'invalid');
    const name = exactName(input.domain, pricing.endings);
    if (!name) throw new OrderRefused('That name cannot be ordered here.', 'invalid', [{ field: 'domain', message: 'That name cannot be ordered here.' }]);
    const rules = rulesFor(name.tld);
    const moving = input.kind === 'transfer';
    const years = moving ? 1 : input.years;
    const contact = tidyContact(Object.fromEntries(Object.keys(EMPTY_CONTACT).map((k) => [k, String((input.contact as unknown as Record<string, unknown> | undefined)?.[k] ?? '').slice(0, 300)])) as unknown as Contact);
    const authCode = moving ? String(input.authCode ?? '').trim() : null;

    const fields = contactErrors(contact);
    if (!Number.isInteger(years) || years < 1 || years > rules.maxYears) fields.push({ field: 'years', message: `Choose 1 to ${rules.maxYears} years.` });
    if (moving && !/^[\x21-\x7e]{4,255}$/.test(authCode!)) fields.push({ field: 'authCode', message: 'Paste the transfer code from where the name is registered now.' });
    if (fields.length) throw new OrderRefused('Some details need another look.', 'invalid', fields);

    const quote = pricing.quote(name.tld, input.kind, years);
    if (!quote) throw new OrderRefused(`.${name.tld} names cannot be ${moving ? 'moved' : 'registered'} here.`, 'invalid');
    if (this.claimant(name.name)) throw new OrderRefused(`${name.name} is being registered for somebody else right now.`, 'taken');
    const open = store.all().filter((x) => x.owner === owner && x.state === 'awaiting' && x.received === 0);
    if (open.filter((x) => x.expiresAt > now).length >= 20) throw new OrderRefused('You have many unpaid orders open. Pay one, or wait until they run out.', 'busy');

    const nothing = 'The registry did not answer. Nothing was charged. Try again in a moment.';
    let roles = rules.contacts;
    let dryRun: StoredOrder['dryRun'] = 'skipped';
    let early: Result | null = null;
    try {
      if (moving) {
        const { verdict } = await domainbox.checkTransfer(name.name);
        if (verdict !== 'ready') throw new OrderRefused(TRANSFER_TEXT[verdict], verdict === 'unsure' ? 'upstream' : 'taken');
      } else {
        const { verdict } = await domainbox.check(name.name);
        if (verdict === 'premium') throw new OrderRefused(`${name.name} is a premium name. The registry asks a special price for it, and it is not sold here.`, 'taken');
        if (verdict === 'unsure') throw new OrderRefused(nothing, 'upstream');
        if (verdict !== 'available') throw new OrderRefused(`${name.name} was just taken.`, 'taken');
      }
      const draft = (): Promise<Result | null> =>
        moving
          ? domainbox.dryTransfer({ domain: name.name, authCode: authCode!, contact, roles })
          : domainbox.dryRegister({ domain: name.name, years, contact, roles, nameservers: this.o.nameservers, privacy: input.privacy && rules.privacy, lock: rules.lock });
      let r = await draft();
      // A registry that wants more contacts than we know of says which. The buyer is all of them.
      const wanted = this.missingRoles(r);
      if (wanted.length) {
        roles = [...new Set([...roles, ...wanted])];
        r = await draft();
      }
      if (r) dryRun = this.judge(r, name.name);
    } catch (e) {
      if (e instanceof DryRunWasReal) {
        // The domain is registered and nobody has paid. Keep the order: if it is paid, the domain is there already.
        dryRun = 'was-real';
        early = e.result;
      } else if (e instanceof DomainboxDown) throw new OrderRefused(nothing, 'upstream');
      else throw e;
    }

    // An older order for the same name makes way. It stays watched, so money sent to it is not lost.
    for (const old of open) if (old.domain === name.name && old.kind === input.kind) this.to(old, 'expired');

    const { address, index, amount } = await this.payment(quote.amount);
    const order: StoredOrder = {
      id: newOrderId(),
      kind: input.kind,
      domain: name.name,
      years,
      privacy: !moving && input.privacy === true && rules.privacy,
      lock: rules.lock,
      owner,
      refundTo: taprootOf(owner),
      nameservers: this.o.nameservers,
      contact,
      roles,
      authCode,
      usd: quote.usd,
      amount,
      rate: quote.rate,
      address,
      addressIndex: index,
      createdAt: now,
      expiresAt: now + this.o.holdMinutes * 60,
      state: 'awaiting',
      stateAt: now,
      received: 0,
      settled: 0,
      confirmations: 0,
      txids: [],
      firstSeenAt: null,
      testPaidAt: null,
      dryRun,
      tries: 0,
      tryingSince: null,
      nextTryAt: null,
      domainId: early ? Number(early.data.DomainId) || null : null,
      expiry: null,
      message: null,
      reason: null,
      refund: null,
    };
    store.save(order);
    this.o.log.info('order.placed', { id: order.id, kind: order.kind, domain: order.domain, usd: order.usd, amount, dryRun });
    return order;
  }

  private missingRoles(r: Result | null): ContactRole[] {
    if (!r || r.code === 130) return [];
    return r.issues.flatMap((i) => {
      const m = /^Contacts\.(Admin|Tech|Billing)$/.exec(i.path);
      return m && /MISSING|required/i.test(`${i.code} ${i.message}`) ? [m[1] as ContactRole] : [];
    });
  }

  /** Reads the answer to a dry run. Anything but a clean yes stops the order before money moves. */
  private judge(r: Result, domain: string): 'passed' {
    if (r.code === 130) return 'passed';
    if (r.code === EXISTS) throw new OrderRefused(`${domain} was just taken.`, 'taken');
    if (r.issues.some((i) => /PriceCategory/.test(i.path))) throw new OrderRefused(`${domain} is a premium name. The registry asks a special price for it, and it is not sold here.`, 'taken');
    if (REFUSED.has(r.code)) {
      const fields = r.issues.map((i) => ({ field: fieldOfPath(i.path), message: i.message || 'The registry does not accept this.' }));
      const elsewhere = fields.filter((f) => f.field === 'other' || f.field === 'domain').map((f) => f.message);
      throw new OrderRefused(elsewhere.length ? `The registry does not accept this: ${elsewhere[0]}` : 'The registry does not accept some of these details.', 'invalid', fields);
    }
    // Not the buyer's doing: no funds on the account, a login that fails, a registry that is down.
    this.o.log.error('order.cannot-register', { domain, code: r.code, message: r.message });
    throw new OrderRefused('The shop cannot register names at the moment. Nothing was charged. Please try again later.', 'upstream');
  }

  private async payment(price: number): Promise<{ address: string | null; index: number | null; amount: number }> {
    const { payTo, store } = this.o;
    if (!payTo) return { address: null, index: null, amount: price };
    if (!payTo.shared) {
      // An address that has been paid before would make this order look paid. That can only happen when the
      // data folder was lost and the count started over, so the used ones are stepped over.
      for (let n = 0; n < 200; n++) {
        const index = store.nextIndex();
        const address = payTo.addressFor(index);
        const used = await this.o.chain.arrivals(address, 0).catch((e: Error) => {
          this.o.log.warn('chain.unreachable', { error: e.message });
          throw new OrderRefused('Payments cannot be seen at the moment, so none are taken. Please try again in a few minutes.', 'upstream');
        });
        if (!used.length) return { address, index, amount: price };
      }
      this.o.log.error('payto.all-used', { hint: 'The first 200 addresses tried were all used. Set the number in data/<mode>/next-address higher.' });
      throw new OrderRefused('The shop cannot take payments at the moment. Please try again later.', 'upstream');
    }
    // One address for everybody: the last digits of the amount say whose payment it is.
    const recent = new Set(store.all().filter((x) => x.createdAt > this.now() - WATCH_UNPAID - DAY).map((x) => x.amount));
    for (let n = 0; n < 200; n++) {
      const amount = price + 1 + Math.floor(Math.random() * 99_999);
      if (!recent.has(amount)) return { address: payTo.addressFor(0), index: null, amount };
    }
    throw new OrderRefused('Too many orders are open right now. Try again in a few minutes.', 'busy');
  }

  /** The order that has first claim on a name: paid and being worked on, or running as a transfer. */
  private claimant(domain: string): StoredOrder | null {
    return this.o.store.all().filter((x) => x.domain === domain && (x.state === 'registering' || x.state === 'moving')).sort((a, b) => (a.tryingSince ?? 0) - (b.tryingSince ?? 0))[0] ?? null;
  }

  /* ---------------- watching for the money ---------------- */

  private watched(o: StoredOrder, now: number): boolean {
    if (o.testPaidAt) return o.state === 'awaiting' || o.state === 'seen';
    if (!o.address) return false;
    if (o.state === 'awaiting' || o.state === 'seen') return true;
    const until = o.state === 'expired' ? o.createdAt + WATCH_UNPAID : o.state === 'done' ? o.stateAt + WATCH_DONE : 0;
    if (now >= until) return void this.looked.delete(o.id), false;
    if (now - (this.looked.get(o.id) ?? 0) < SLOW) return false;
    this.looked.set(o.id, now);
    return true;
  }

  /** One round: look at the chain, move orders on, start what is due. Called every few seconds. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const now = this.now();
      const orders = this.o.store.all().filter((o) => this.watched(o, now));
      for (const o of this.o.store.all()) {
        // Without an address nothing can arrive, so only the clock ends such an order.
        if (!o.address && !o.testPaidAt && o.state === 'awaiting' && now > o.expiresAt) this.to(o, 'expired');
        // Nobody paid in all this time. What was typed into the form has no business here any more.
        if (o.state === 'expired' && o.contact && now >= o.createdAt + WATCH_UNPAID) this.to(o, 'expired', { contact: null, authCode: null });
      }

      const byAddress = new Map<string, StoredOrder[]>();
      for (const o of orders) if (o.address && !o.testPaidAt) byAddress.set(o.address, [...(byAddress.get(o.address) ?? []), o]);
      if (byAddress.size) {
        const tip = await this.o.chain.tip();
        const queue = [...byAddress];
        const worker = async () => {
          for (let next = queue.shift(); next; next = queue.shift()) {
            const [address, mine] = next;
            const got = await this.o.chain.arrivals(address, Math.min(...mine.map((o) => o.createdAt)) - CLOCK_SLACK);
            for (const o of mine) {
              // Nothing older than the order can be a payment for it. On a shared address, only its exact amount is.
              const fresh = got.filter((a) => a.height === null || a.time >= o.createdAt - CLOCK_SLACK);
              this.weigh(o, this.o.payTo?.shared ? fresh.filter((a) => a.value === o.amount) : fresh, tip);
            }
          }
        };
        const results = await Promise.allSettled(Array.from({ length: 4 }, worker));
        for (const r of results) if (r.status === 'rejected') this.o.log.warn('chain.unreachable', { error: (r.reason as Error).message });
      }
      for (const o of orders) if (o.testPaidAt) this.weigh(o, [{ txid: '', value: o.amount, height: now - o.testPaidAt >= 3 ? 1 : null, time: o.testPaidAt }], this.o.confirmations);
      for (const o of this.o.store.all()) if ((o.state === 'registering' || o.state === 'moving') && (o.nextTryAt ?? 0) <= now) this.start(o);
    } catch (e) {
      this.o.log.warn('chain.unreachable', { error: (e as Error).message });
    } finally {
      this.ticking = false;
    }
  }

  /** Puts what arrived next to what was asked for. */
  private weigh(o: StoredOrder, got: Arrival[], tip: number): void {
    const now = this.now();
    const need = this.o.confirmations;
    const blocks = (a: Arrival) => (a.height === null ? 0 : tip - a.height + 1);
    const received = got.reduce((n, a) => n + a.value, 0);
    const settled = got.filter((a) => blocks(a) >= need).reduce((n, a) => n + a.value, 0);
    const patch: Partial<StoredOrder> = {
      received,
      settled,
      txids: got.map((a) => a.txid).filter(Boolean),
      confirmations: settled >= o.amount ? need : got.length ? Math.min(...got.map(blocks)) : 0,
      firstSeenAt: o.firstSeenAt ?? (received > 0 ? now : null),
    };
    const changed = received !== o.received || settled !== o.settled || patch.confirmations !== o.confirmations;

    if (o.state === 'done') {
      if (!changed) return;
      Object.assign(o, patch);
      this.noteOverpaid(o);
      return this.o.store.save(o);
    }
    if (settled >= o.amount) {
      if (this.priceMoved({ ...o, ...patch } as StoredOrder)) return this.fail(o, 'price-moved', null, patch);
      this.to(o, 'registering', { ...patch, tryingSince: now, nextTryAt: now, tries: 0 });
      return this.start(o);
    }
    if (received >= o.amount) return this.to(o, 'seen', patch);
    if (received > 0) {
      if (now > o.expiresAt + TOP_UP && settled === received) return this.fail(o, 'underpaid', null, patch);
      return changed || o.state !== 'awaiting' ? this.to(o, 'awaiting', patch) : undefined;
    }
    if (o.state === 'seen') return this.to(o, 'awaiting', patch); // it vanished from the mempool
    if (o.state === 'awaiting' && now > o.expiresAt) return this.to(o, 'expired', patch);
    if (changed) this.to(o, o.state, patch);
  }

  /** Money that came after the price ran out is welcome, as long as it still covers the price of today. */
  private priceMoved(o: StoredOrder): boolean {
    if (o.testPaidAt || (o.firstSeenAt ?? 0) <= o.expiresAt + 10 * 60) return false;
    const today = this.o.pricing.quote(o.domain.slice(o.domain.indexOf('.') + 1), o.kind, o.years);
    return !today || o.received < today.amount * 0.98;
  }

  private noteOverpaid(o: StoredOrder): void {
    const extra = o.received - o.amount;
    if (extra >= OVERPAID_FROM && !o.refund?.txid) o.refund = { amount: extra, reason: 'overpaid', to: o.refundTo, txid: null };
  }

  private fail(o: StoredOrder, reason: FailReason, message: string | null, patch: Partial<StoredOrder> = {}): void {
    Object.assign(o, patch);
    const refund = o.received > 0 && !o.testPaidAt ? { amount: o.received, reason, to: o.refundTo, txid: null } : null;
    this.to(o, 'failed', { reason, message, refund, contact: null, authCode: null, nextTryAt: null });
    if (refund) this.o.log.error('order.refund-due', { id: o.id, domain: o.domain, amount: refund.amount, to: refund.to, reason });
  }

  /* ---------------- registering ---------------- */

  /** Works on an order in the background, one worker per order. */
  private start(o: StoredOrder): void {
    if (this.working.has(o.id)) return;
    const job = (o.state === 'moving' ? this.follow(o) : this.fulfil(o))
      .catch((e: Error) => this.later(o, e.message))
      .finally(() => this.working.delete(o.id));
    this.working.set(o.id, job);
  }
  /** Waits for everything that is running. Used when shutting down, and by the tests. */
  async settle(): Promise<void> {
    while (this.working.size) await Promise.all(this.working.values());
  }

  private later(o: StoredOrder, message: string): void {
    const wait = o.state === 'moving' ? (this.o.transferEvery ?? 600) : Math.min(10 * 2 ** Math.min(o.tries, 7), 600);
    this.o.log.warn('order.waiting', { id: o.id, domain: o.domain, tries: o.tries, message, next: wait });
    this.to(o, o.state, { message, nextTryAt: this.now() + wait });
  }

  /** Is this domain in the account because of this order? Not when it was there before, or when another order got it. */
  private isOurs(o: StoredOrder, rec: DomainRecord): boolean {
    if (this.o.store.all().some((x) => x.id !== o.id && x.domain === o.domain && x.state === 'done' && (!x.expiry || x.expiry > dayOf(this.now())))) return false;
    if (o.domainId) return rec.domainId === o.domainId;
    return !!rec.created && rec.created >= dayOf(o.createdAt - DAY);
  }

  private async fulfil(o: StoredOrder): Promise<void> {
    const { domainbox } = this.o;
    const first = this.claimant(o.domain);
    if (first && first.id !== o.id) return this.fail(o, 'taken', null);
    const again = o.tries > 0 || o.dryRun === 'was-real';
    // On disk before anything is sent: whatever happens next, a restart knows that something was tried.
    this.to(o, 'registering', { tries: o.tries + 1, nextTryAt: null });

    const found = async (): Promise<boolean> => {
      const rec = await domainbox.query(o.domain);
      if (!rec || !this.isOurs(o, rec)) return false;
      this.finish(o, rec.domainId, rec.expiry);
      return true;
    };
    if (o.kind === 'transfer') return this.requestTransfer(o, again);

    if (again && (await found())) return;
    const { verdict } = await domainbox.check(o.domain);
    if (verdict === 'taken' || verdict === 'invalid') return (await found()) ? undefined : this.fail(o, 'taken', null);
    if (verdict === 'premium') return this.fail(o, 'refused', 'This is a premium name.');
    if (verdict === 'unsure') return this.later(o, 'The registry did not say whether the name is free.');

    const r = await domainbox.register({ domain: o.domain, years: o.years, contact: o.contact!, roles: o.roles, nameservers: o.nameservers, privacy: o.privacy, lock: o.lock });
    if (REGISTERED.has(r.code)) {
      const id = Number(r.data.DomainId) || null;
      // Saved at once. The date comes from a second question that is allowed to fail.
      this.finish(o, id, null, r.code === 100 ? null : r.message);
      const rec = await domainbox.query(o.domain).catch(() => null);
      if (rec?.expiry) this.to(o, 'done', { expiry: rec.expiry });
      return;
    }
    if (r.code === EXISTS) return (await found()) ? undefined : this.fail(o, 'taken', r.message);
    if (REFUSED.has(r.code)) return this.fail(o, 'refused', r.message);
    this.later(o, `${r.code} ${r.message}`);
  }

  private finish(o: StoredOrder, domainId: number | null, expiry: string | null, message: string | null = null): void {
    const until = new Date(this.now() * 1000);
    until.setUTCFullYear(until.getUTCFullYear() + o.years);
    this.noteOverpaid(o);
    this.to(o, 'done', { domainId: domainId ?? o.domainId, expiry: expiry ?? until.toISOString().slice(0, 10), message, contact: null, authCode: null, nextTryAt: null });
    // Whoever else was about to pay for this name should not.
    for (const x of this.o.store.all()) if (x.id !== o.id && x.domain === o.domain && x.state === 'awaiting' && x.received === 0) this.to(x, 'expired', { reason: 'taken' });
  }

  /* ---------------- transfers ---------------- */

  private async requestTransfer(o: StoredOrder, again: boolean): Promise<void> {
    const { domainbox } = this.o;
    if (again) {
      // Did the first attempt get through? Then the name is on its way, or here.
      const { verdict } = await domainbox.checkTransfer(o.domain);
      if (verdict === 'busy') return this.to(o, 'moving', { message: 'Accepted, but the answer was lost. Look up its DomainId in the Domainbox portal.', nextTryAt: this.now() + (this.o.transferEvery ?? 600), authCode: null });
      if (verdict === 'here-already') return this.finish(o, null, null);
      if (verdict !== 'ready') return this.later(o, `Transfer check: ${verdict}`);
    }
    const r = await domainbox.requestTransfer({ domain: o.domain, authCode: o.authCode!, contact: o.contact!, roles: o.roles });
    if (REGISTERED.has(r.code)) return this.to(o, 'moving', { domainId: Number(r.data.DomainId) || null, message: null, nextTryAt: this.now() + (this.o.transferEvery ?? 600), contact: null, authCode: null });
    if (REFUSED.has(r.code) || r.code === 270 || r.code === 280 || r.code === EXISTS) return this.fail(o, 'refused', r.message);
    this.later(o, `${r.code} ${r.message}`);
  }

  private async follow(o: StoredOrder): Promise<void> {
    const status = await this.o.domainbox.queryTransfer(o.domain, o.domainId ?? 0);
    if (status === TRANSFER_DONE) {
      const rec = await this.o.domainbox.query(o.domain).catch(() => null);
      return this.finish(o, rec?.domainId ?? o.domainId, rec?.expiry ?? null);
    }
    // Domainbox gives the fee back only after CancelTransfer, which is left to a person (see the README).
    if (status !== null && TRANSFER_ENDED.has(status)) return this.fail(o, 'transfer-rejected', `Transfer status ${status}`);
    this.to(o, 'moving', { nextTryAt: this.now() + (this.o.transferEvery ?? 600) });
  }

  /* ---------------- by hand ---------------- */

  /** Sandbox and demo only: goes on as if the payment had arrived. */
  payForTest(o: StoredOrder): void {
    if (!this.o.testPayments) throw new OrderRefused('This shop takes real payments only.', 'invalid');
    if (o.state !== 'awaiting' || o.received > 0) throw new OrderRefused('This order is not waiting for a payment.', 'invalid');
    this.to(o, 'seen', { testPaidAt: this.now(), received: o.amount, firstSeenAt: this.now() });
  }
  /** The operator has sent the money back. */
  refunded(o: StoredOrder, txid: string): void {
    if (!o.refund) throw new OrderRefused('Nothing is owed on this order.', 'invalid');
    this.to(o, o.state, { refund: { ...o.refund, txid } });
  }
  /** The operator gives an order up, and owes what was paid. */
  giveUp(o: StoredOrder): void {
    if (this.working.has(o.id) || !['awaiting', 'seen', 'registering', 'moving'].includes(o.state)) throw new OrderRefused('This order cannot be stopped now.', 'invalid');
    this.fail(o, 'operator', o.message);
  }
  /** Tries a waiting order right away, for example after topping up the Domainbox account. */
  retry(o: StoredOrder): void {
    if (o.state !== 'registering' && o.state !== 'moving') throw new OrderRefused('This order is not waiting.', 'invalid');
    this.to(o, o.state, { nextTryAt: this.now() });
  }
}
