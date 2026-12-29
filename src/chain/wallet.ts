/**
 * What the wallet needs from the GlobalBoost chain, in the shapes of Ordpool
 * GlobalBoost, passed through our server. Keys never go near this layer: it
 * reads public data and relays transactions that are already signed.
 */
import type { WatchAddress } from '../core/keys';
import type { Utxo } from '../core/tx';
import { request } from './shop';

interface ApiAddress {
  balance: number;
  txCount: number;
  mempool: { txCount: number; received: number; sent: number };
}
interface ApiUtxo {
  txid: string;
  vout: number;
  value: number;
  mature: boolean;
  inscriptions: unknown[];
}

const api = (path: string) => `/api/chain${path}`;
const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v) || 0);

export interface Coins {
  utxos: Utxo[];
  /** Boosts on their way in. */
  incoming: number;
}

export async function getCoins(watch: WatchAddress[]): Promise<Coins> {
  const parts = await Promise.all(
    watch.map(async (w): Promise<Coins> => {
      const a = await request<ApiAddress>(api(`/address/${w.address}`));
      const incoming = num(a.mempool?.received);
      if (!num(a.txCount) && !num(a.balance)) return { utxos: [], incoming };
      const utxos: Utxo[] = [];
      for (let page = 0; page < 4; page++) {
        const r = await request<{ total: number; utxos: ApiUtxo[] }>(api(`/address/${w.address}/utxo?limit=500&page=${page}`));
        for (const u of r.utxos)
          utxos.push({
            txid: u.txid,
            vout: u.vout,
            value: num(u.value),
            address: w.address,
            type: w.type,
            confirmed: true,
            // The explorer indexes every inscription, so this answer is definitive.
            hold: u.inscriptions?.length ? 'inscription' : u.mature === false ? 'immature' : undefined,
          });
        if (utxos.length >= r.total || r.utxos.length === 0) break;
      }
      return { utxos, incoming };
    }),
  );
  return { utxos: parts.flatMap((p) => p.utxos), incoming: parts.reduce((n, p) => n + p.incoming, 0) };
}

/** The rate for the next few blocks, in boosts per virtual byte. */
export async function getFeeRate(): Promise<number> {
  const f = await request<{ halfHourFee: number; minimumFee: number }>(api('/fees/recommended'));
  return Math.max(1, num(f.minimumFee), num(f.halfHourFee));
}

export const getRawTx = (txid: string): Promise<string> => request<string>(api(`/tx/${txid}/hex`)).then((t) => String(t).trim());

export const broadcast = (hex: string): Promise<string> => request<{ txid: string }>(api('/tx'), { method: 'POST', body: { hex } }).then((r) => r.txid);
