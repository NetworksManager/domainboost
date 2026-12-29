/** Hooks that turn stored state into what screens show. */
import { useEffect, useMemo, useState } from 'react';
import type { OrderView, ShopTld } from '../core/api';
import { isOver } from '../core/order';
import { boostsFor } from '../core/price';
import { spendableTotal } from '../core/tx';
import { addressesFor, hexToBytes } from '../core/keys';
import { refreshOrder } from '../state/actions';
import { activeAccount, coinsOf, purseOf, useStore, type Account, type Purse } from '../state/store';

export const useAccount = (): Account | null => useStore(activeAccount);

/** The active burner's Taproot address: where to top it up. */
export function useAddress(): string {
  const account = useAccount();
  return useMemo(() => (account ? addressesFor(hexToBytes(account.pub), 'bsty').tr : ''), [account]);
}

export function usePurse(): Purse & { spendable: number } {
  const purse = useStore((s) => purseOf(s));
  const pending = useStore((s) => s.pending);
  const id = useStore((s) => s.activeId);
  return useMemo(() => ({ ...purse, spendable: spendableTotal(coinsOf({ purses: { [id ?? '']: purse }, pending, activeId: id } as Parameters<typeof coinsOf>[0], id)) }), [purse, pending, id]);
}

/** A value that settles down: it follows `value` once that has been quiet for a moment. */
export function useSettled<T>(value: T, ms: number): T {
  const [v, set] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => set(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** An order, asked about every few seconds until it is over. */
export function useOrder(id: string): { order: OrderView | null; error: string | null } {
  const order = useStore((s) => s.orders[id] ?? null);
  const [error, setError] = useState<string | null>(null);
  const over = !!order && isOver(order) && (order.state !== 'done' || !!order.expiry);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      try {
        await refreshOrder(id);
        if (live) setError(null);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
      if (live) timer = setTimeout(() => void ask(), document.visibilityState === 'visible' ? 2500 : 15_000);
    };
    if (over) return;
    void ask();
    const now = () => document.visibilityState === 'visible' && (clearTimeout(timer), void ask());
    document.addEventListener('visibilitychange', now);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', now);
    };
  }, [id, over]);
  return { order, error };
}

/** Seconds until a moment, by the server's clock. Zero once it has passed. */
export function useCountdown(until: number): number {
  const clock = useStore((s) => s.clock);
  const left = () => Math.max(0, until - Math.floor(Date.now() / 1000) - clock);
  const [n, set] = useState(left);
  useEffect(() => {
    set(left());
    const t = setInterval(() => set(left()), 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line
  }, [until, clock]);
  return n;
}

/** What some years of an ending cost, worked out the way the server does. The order has the last word. */
export function usePrice(tld: string | null, years: number): { shelf: ShopTld; usd: number; amount: number } | null {
  const shop = useStore((s) => s.shop);
  return useMemo(() => {
    const shelf = shop?.tlds.find((t) => t.tld === tld);
    if (!shop || !shelf || shop.closed) return null;
    const usd = Math.round(shelf.usd * years * 100) / 100;
    return { shelf, usd, amount: shop.fixedAmount ?? boostsFor(usd, shop.rate) };
  }, [shop, tld, years]);
}
