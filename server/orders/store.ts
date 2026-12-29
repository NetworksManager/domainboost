/**
 * Orders on disk: one JSON file each, written completely before anything that
 * depends on it happens. No database to run, and a folder one can read.
 *
 * Registrant details are in an order only while they are needed. Once the
 * domain is registered, or the order is over, they are erased (Domainbox has
 * them from then on).
 */
import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { FailReason, OrderKind, OrderState, OrderView, Refund } from '../../src/core/api';
import type { Contact } from '../../src/core/contact';
import type { ContactRole } from '../../src/core/tlds';

export interface StoredOrder {
  id: string;
  kind: OrderKind;
  domain: string;
  years: number;
  privacy: boolean;
  lock: boolean;
  /** The burner this domain belongs to: x coordinate of its public key, hex. */
  owner: string;
  /** Where money goes back to: that burner's Taproot address. */
  refundTo: string;
  nameservers: string[];
  contact: Contact | null;
  roles: ContactRole[];
  authCode: string | null;
  usd: number;
  amount: number;
  rate: number;
  address: string | null;
  addressIndex: number | null;
  createdAt: number;
  expiresAt: number;
  state: OrderState;
  stateAt: number;
  /** Boosts that arrived at all, and those with enough blocks on top. */
  received: number;
  settled: number;
  confirmations: number;
  txids: string[];
  firstSeenAt: number | null;
  /** Marked as paid by hand, in a sandbox. */
  testPaidAt: number | null;
  /** 'skipped': Domainbox offers no dry run here. 'was-real': it registered during the dry run (see client.ts). */
  dryRun: 'passed' | 'skipped' | 'was-real';
  tries: number;
  tryingSince: number | null;
  nextTryAt: number | null;
  domainId: number | null;
  expiry: string | null;
  message: string | null;
  reason: FailReason | null;
  refund: Refund | null;
}

export class OrderStore {
  private orders = new Map<string, StoredOrder>();
  private dir: string;
  private counterFile: string;
  /** Names this server in signed requests. Made once and kept. */
  readonly serverId: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'orders');
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.counterFile = join(dataDir, 'next-address');
    for (const f of readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      const o = JSON.parse(readFileSync(join(this.dir, f), 'utf8')) as StoredOrder;
      this.orders.set(o.id, o);
    }
    const idFile = join(dataDir, 'server-id');
    try {
      this.serverId = readFileSync(idFile, 'utf8').trim();
    } catch {
      this.serverId = randomBytes(12).toString('hex');
      this.write(idFile, this.serverId);
    }
  }

  /** Written next to its place, flushed, then moved there: a crash leaves the old file or the new one, never half of one. */
  private write(file: string, text: string): void {
    const tmp = `${file}.tmp`;
    const fd = openSync(tmp, 'w', 0o600);
    try {
      writeSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  }

  save(o: StoredOrder): void {
    this.write(join(this.dir, `${o.id}.json`), JSON.stringify(o, null, 1));
    this.orders.set(o.id, o);
  }
  get(id: string): StoredOrder | undefined {
    return this.orders.get(id);
  }
  all(): StoredOrder[] {
    return [...this.orders.values()];
  }

  /** The next unused address number. Counted up before it is handed out, so no address is ever given twice. */
  nextIndex(): number {
    let n = 0;
    try {
      n = Number(readFileSync(this.counterFile, 'utf8')) || 0;
    } catch {
      // First order. If the counter was lost, the orders know better.
      n = Math.max(-1, ...this.all().map((o) => o.addressIndex ?? -1)) + 1;
    }
    this.write(this.counterFile, String(n + 1));
    return n;
  }
}

export const newOrderId = (): string => randomBytes(16).toString('base64url');

export function viewOf(o: StoredOrder, need: number, now: number): OrderView {
  return {
    id: o.id,
    kind: o.kind,
    domain: o.domain,
    years: o.years,
    privacy: o.privacy,
    usd: o.usd,
    amount: o.amount,
    address: o.address,
    createdAt: o.createdAt,
    expiresAt: o.expiresAt,
    state: o.state,
    received: o.received,
    confirmations: Math.min(o.confirmations, need),
    confirmationsNeeded: need,
    txids: o.txids,
    expiry: o.expiry,
    delayed: o.state === 'registering' && o.tryingSince !== null && now - o.tryingSince > 60,
    // While it is still being tried, the reason is the shop's business and not something the buyer can act on.
    message: o.state === 'failed' ? o.message : null,
    reason: o.reason,
    refund: o.refund,
  };
}
