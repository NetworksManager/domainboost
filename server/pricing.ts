/** What things cost right now: the price list in dollars, times the rate. */
import type { Mode, OrderKind, ShopTld } from '../src/core/api';
import { boostsFor } from '../src/core/price';
import { canSell, rulesFor } from '../src/core/tlds';
import type { PriceList, RateSource } from './config';
import type { Log } from './log';

/** A rate older than this is not used to sell anything. */
const STALE_MS = 60 * 60_000;
const REFRESH_MS = 5 * 60_000;

export class Pricing {
  private rate: number | null;
  private rateAt = Date.now();
  private timer: NodeJS.Timeout | null = null;
  readonly sold: PriceList['tlds'];

  constructor(
    list: PriceList,
    private source: RateSource,
    private log: Log,
    private o: { mode: Mode; sandboxAmount: number | null; fetchImpl?: typeof fetch },
  ) {
    this.rate = source.url ? null : source.fixed;
    this.sold = list.tlds.filter((t) => {
      if (!canSell(t.tld)) log.warn('prices.not-sold', { tld: t.tld, why: 'its registry asks for more than DomainBoost collects' });
      return canSell(t.tld);
    });
  }

  get endings(): string[] {
    return this.sold.map((t) => t.tld);
  }

  async start(): Promise<void> {
    if (!this.source.url) return;
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
    this.timer.unref();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Asks the rate source. A number that is missing or out of bounds is not used, and the last good one runs out by itself. */
  async refresh(): Promise<void> {
    try {
      const res = await (this.o.fetchImpl ?? fetch)(this.source.url!, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      let v: unknown = await res.json();
      for (const k of this.source.path) v = (v as Record<string, unknown> | null)?.[k];
      const rate = Number(v);
      if (v === null || v === undefined || !Number.isFinite(rate)) throw new Error('No number at BSTY_USD_PATH.');
      if (rate < this.source.min || rate > this.source.max) throw new Error(`${rate} is outside BSTY_USD_MIN and BSTY_USD_MAX.`);
      this.rate = rate;
      this.rateAt = Date.now();
    } catch (e) {
      this.log.warn('rate.not-updated', { error: (e as Error).message });
    }
  }

  /** Why nothing can be sold, or null. */
  get closed(): string | null {
    if (this.rate === null || (this.source.url && Date.now() - this.rateAt > STALE_MS)) return 'There is no current BSTY price, so nothing can be sold right now. Please come back in a while.';
    return null;
  }
  get usdPerBsty(): number {
    return this.rate ?? 0;
  }

  /** Dollars and boosts for an order, or null when that is not sold. */
  quote(tld: string, kind: OrderKind, years = 1): { usd: number; amount: number; rate: number } | null {
    const t = this.sold.find((x) => x.tld === tld);
    const each = kind === 'transfer' ? t?.transfer : t?.register;
    if (!each || this.closed) return null;
    const usd = Math.round(each * (kind === 'transfer' ? 1 : years) * 100) / 100;
    return { usd, amount: this.o.sandboxAmount ?? boostsFor(usd, this.usdPerBsty), rate: this.usdPerBsty };
  }

  shelf(): ShopTld[] {
    return this.sold.map((t) => {
      const rules = rulesFor(t.tld);
      const reg = this.quote(t.tld, 'register');
      const mov = this.quote(t.tld, 'transfer');
      return { tld: t.tld, usd: t.register, price: reg?.amount ?? 0, transferUsd: t.transfer, transferPrice: mov?.amount ?? null, maxYears: rules.maxYears, privacy: rules.privacy, note: rules.note };
    });
  }
}
