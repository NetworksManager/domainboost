/**
 * The BSTY chain, through Ordpool GlobalBoost. The server asks it two things of
 * its own (how tall is the chain, what arrived at an address) and passes the
 * wallet's few questions through, so that the browser only ever talks to us.
 */
export interface Arrival {
  txid: string;
  /** Boosts that came in with it. */
  value: number;
  /** Null while it waits for a block. */
  height: number | null;
  /** Unix seconds: block time, or when it was first seen. */
  time: number;
}

export interface Chain {
  tip(): Promise<number>;
  /** What an address received, newest first, back to `since`. */
  arrivals(address: string, since: number): Promise<Arrival[]>;
}

/** What the wallet in the browser may ask. Everything else is refused, so this is not an open proxy. */
const GET = [/^\/blocks\/tip$/, /^\/fees\/recommended$/, /^\/address\/[a-zA-Z0-9]{14,100}$/, /^\/address\/[a-zA-Z0-9]{14,100}\/utxo\?limit=\d{1,3}&page=\d{1,2}$/, /^\/tx\/[0-9a-f]{64}\/hex$/];

export class Ordpool implements Chain {
  constructor(
    private base: string,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private request(path: string, init: RequestInit = {}): Promise<Response> {
    return this.fetchImpl(`${this.base}/api/v1${path}`, { ...init, signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json', ...init.headers } });
  }
  private async json<T>(path: string): Promise<T> {
    const res = await this.request(path);
    if (!res.ok) throw new Error(`Ordpool answered HTTP ${res.status} for ${path.split('?')[0]}`);
    return (await res.json()) as T;
  }

  async tip(): Promise<number> {
    const { height } = await this.json<{ height?: number }>('/blocks/tip');
    if (!Number.isSafeInteger(height)) throw new Error('Ordpool did not say how tall the chain is.');
    return height!;
  }

  async arrivals(address: string, since: number): Promise<Arrival[]> {
    const out = new Map<string, Arrival>();
    let before: string | null = null;
    for (let page = 0; page < 20; page++) {
      const r: {
        mempool?: { txid: string; received: number; sent: number; time: number }[];
        txs?: { txid: string; blockHeight: number | null; blockTime: number | null; delta: number }[];
        next?: string | null;
      } = await this.json(`/address/${address}/txs?limit=100${before ? `&before=${before}` : ''}`);
      for (const m of r.mempool ?? []) {
        const value = Number(m.received) - Number(m.sent);
        if (value > 0) out.set(m.txid, { txid: m.txid, value, height: null, time: Number(m.time) || 0 });
      }
      // A transaction that has just been mined can be in both lists: the block wins.
      for (const t of r.txs ?? []) if (Number(t.delta) > 0) out.set(t.txid, { txid: t.txid, value: Number(t.delta), height: t.blockHeight, time: Number(t.blockTime) || 0 });
      const last = r.txs?.[r.txs.length - 1];
      if (!r.next || !last || (last.blockTime ?? 0) < since) break;
      before = r.next;
    }
    return [...out.values()].filter((a) => a.height === null || a.time >= since);
  }

  /** Answers one of the wallet's questions, or null when it is not one the wallet asks. */
  async pass(method: string, path: string, body: string): Promise<{ status: number; type: string; body: string } | null> {
    const post = method === 'POST' && path === '/tx';
    if (!post && !(method === 'GET' && GET.some((r) => r.test(path)))) return null;
    const res = await this.request(path, post ? { method: 'POST', body, headers: { 'Content-Type': 'application/json' } } : {});
    return { status: res.status, type: res.headers.get('content-type') ?? 'application/json', body: await res.text() };
  }
}
