/**
 * A stand-in for Ordpool GlobalBoost with a made-up chain behind it, for the
 * demo and the tests. It answers the routes DomainBoost uses, in the shapes the
 * real server uses, reads real signed transactions, and mines a block every few
 * seconds. The coins are worth nothing: every burner that looks gets some.
 */
import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { sha256 } from '@noble/hashes/sha2.js';
import { CHAINS } from '../../src/core/networks';

interface Tx {
  txid: string;
  raw: string;
  at: number;
  inputs: string[];
  outputs: { address: string | null; value: number }[];
}

const FIRST_BLOCK = 862_700;

export interface DemoChainOptions {
  blockSeconds?: number;
  /** Boosts every new gb1p address starts with. */
  gift?: number;
  now?: () => number;
}

export class DemoChain {
  private txs = new Map<string, Tx>();
  private gifted = new Set<string>();
  private start: number;
  /** Extra blocks, for tests. */
  private extra = 0;

  constructor(private o: DemoChainOptions = {}) {
    this.start = this.now;
  }
  private get now(): number {
    return this.o.now?.() ?? Date.now() / 1000;
  }
  get height(): number {
    return FIRST_BLOCK + this.extra + Math.floor((this.now - this.start) / (this.o.blockSeconds ?? 12));
  }
  mine(blocks = 1): void {
    this.extra += blocks;
  }
  private minedAt = new Map<string, number>();
  private heightOf(t: Tx): number | null {
    const h = this.minedAt.get(t.txid);
    return h !== undefined && this.height >= h ? h : null;
  }

  private add(t: Tx, mined = false): void {
    this.txs.set(t.txid, t);
    this.minedAt.set(t.txid, mined ? this.height : this.height + 1);
  }
  /** Coins from nowhere. */
  give(address: string, value: number, mined = true): string {
    const txid = hex.encode(sha256(new TextEncoder().encode(`demo:${address}:${value}:${this.txs.size}:${Math.random()}`)));
    this.add({ txid, raw: '', at: this.now, inputs: [], outputs: [{ address, value }] }, mined);
    return txid;
  }
  /** Forgets a transaction, the way a mempool can. */
  drop(txid: string): void {
    this.txs.delete(txid);
  }

  private spentBy(outpoint: string): Tx | undefined {
    return [...this.txs.values()].find((t) => t.inputs.includes(outpoint));
  }

  private broadcast(raw: string): string {
    const tx = btc.Transaction.fromRaw(hex.decode(raw), { allowUnknownOutputs: true });
    const inputs: string[] = [];
    let into = 0;
    let out = 0;
    for (let i = 0; i < tx.inputsLength; i++) {
      const inp = tx.getInput(i);
      const id = hex.encode(inp.txid!);
      const from = this.txs.get(id)?.outputs[inp.index!];
      const point = `${id}:${inp.index}`;
      if (!from || this.spentBy(point)) throw new Error('bad-txns-inputs-missingorspent');
      if (!inp.finalScriptWitness?.length && !inp.finalScriptSig?.length) throw new Error('mandatory-script-verify-flag-failed');
      into += from.value;
      inputs.push(point);
    }
    const outputs = Array.from({ length: tx.outputsLength }, (_, i) => {
      const o = tx.getOutput(i);
      const value = Number(o.amount);
      out += value;
      let address: string | null = null;
      try {
        address = btc.Address(CHAINS.bsty.net).encode(btc.OutScript.decode(o.script!));
      } catch {
        /* a script without an address */
      }
      return { address, value };
    });
    if (out > into) throw new Error('bad-txns-in-belowout');
    this.add({ txid: tx.id, raw, at: this.now, inputs, outputs });
    return tx.id;
  }

  private reply(path: string, init?: RequestInit): unknown {
    const [route, query] = path.split('?');
    const q = new URLSearchParams(query);
    let m: RegExpExecArray | null;
    if (init?.method === 'POST' && route === '/tx') return { txid: this.broadcast((JSON.parse(String(init.body)) as { hex: string }).hex) };
    if (route === '/blocks/tip') return { height: this.height };
    if (route === '/fees/recommended') return { fastestFee: 2, halfHourFee: 1, hourFee: 1, economyFee: 1, minimumFee: 1 };
    if ((m = /^\/tx\/([0-9a-f]{64})\/hex$/.exec(route)) && this.txs.get(m[1])) return this.txs.get(m[1])!.raw;
    if ((m = /^\/address\/([^/]+)(\/utxo|\/txs)?$/.exec(route))) {
      const [, address, part] = m;
      // Only the wallet asks for a balance, so only wallets get a gift. The shop's own addresses start empty.
      if (!part && this.o.gift && address.startsWith('gb1p') && !this.gifted.has(address)) {
        this.gifted.add(address);
        this.give(address, this.o.gift);
      }
      const all = [...this.txs.values()].map((t) => {
        const received = t.outputs.reduce((n, o) => n + (o.address === address ? o.value : 0), 0);
        const sent = t.inputs.reduce((n, p) => {
          const [id, v] = p.split(':');
          const o = this.txs.get(id)?.outputs[Number(v)];
          return n + (o?.address === address ? o.value : 0);
        }, 0);
        return { t, received, sent, height: this.heightOf(t) };
      }).filter((x) => x.received || x.sent);
      const mempool = all.filter((x) => x.height === null).map((x) => ({ txid: x.t.txid, received: x.received, sent: x.sent, time: Math.floor(x.t.at) }));
      const mined = all.filter((x) => x.height !== null).sort((a, b) => b.height! - a.height!);
      if (part === '/txs') return { mempool, txs: mined.map((x) => ({ txid: x.t.txid, blockHeight: x.height, blockTime: Math.floor(x.t.at), delta: x.received - x.sent, fee: 0, inputs: [], outputs: [] })), next: null };
      const coins = mined.flatMap((x) => x.t.outputs.map((o, vout) => ({ txid: x.t.txid, vout, value: o.value, height: x.height!, address: o.address }))).filter((c) => {
        const by = this.spentBy(`${c.txid}:${c.vout}`);
        return c.address === address && !(by && this.heightOf(by) !== null);
      });
      if (part === '/utxo') return { total: Number(q.get('page')) ? 0 : coins.length, page: 0, utxos: Number(q.get('page')) ? [] : coins.map((c) => ({ ...c, mature: true, inscriptions: [] })) };
      const sum = (k: 'received' | 'sent') => mempool.reduce((n, x) => n + x[k], 0);
      return { address, balance: coins.reduce((n, c) => n + c.value, 0), txCount: mined.length, utxoCount: coins.length, inscriptionCount: 0, mempool: { txCount: mempool.length, received: sum('received'), sent: sum('sent') } };
    }
    return undefined;
  }

  /** Plugs into Ordpool in place of the network. */
  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    try {
      const body = this.reply(url.pathname.replace(/^\/api\/v1/, '') + url.search, init);
      if (body === undefined) return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200, headers: { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json' } });
    } catch (e) {
      return new Response(JSON.stringify({ error: (e as Error).message }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
  };
}
