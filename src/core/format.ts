/** Amount, address and time formatting. Amounts are whole numbers of the smallest unit. */
import { CHAINS, UNITS_PER_COIN, type ChainId } from './networks';

/** 150000000 -> "1.5". Trailing zeros are dropped; `min` keeps a minimum number of decimals. */
export function formatCoin(units: number, opts: { min?: number; max?: number; group?: boolean } = {}): string {
  const { min = 0, max = 8, group = true } = opts;
  const neg = units < 0;
  const abs = Math.abs(Math.round(units));
  const whole = Math.floor(abs / UNITS_PER_COIN);
  let frac = String(abs % UNITS_PER_COIN).padStart(8, '0').slice(0, max);
  frac = frac.replace(/0+$/, '');
  if (frac.length < min) frac = frac.padEnd(min, '0');
  const w = group ? whole.toLocaleString('en-US') : String(whole);
  return (neg ? '-' : '') + w + (frac ? '.' + frac : '');
}

/** Fewer decimals for bigger amounts, for places read at a glance: 1,148.75 / 5.0001 / 0.00186592. */
export function glanceDecimals(units: number): number {
  const coins = Math.abs(units) / UNITS_PER_COIN;
  return coins >= 100 ? 2 : coins >= 1 ? 4 : 8;
}

/** "1.5" -> 150000000. Returns null for anything that is not a plain positive amount. */
export function parseCoin(input: string): number | null {
  const t = input.trim().replace(/,/g, '');
  if (!/^\d*\.?\d*$/.test(t) || t === '' || t === '.') return null;
  const [whole = '0', frac = ''] = t.split('.');
  if (frac.length > 8) return null;
  const units = Number(whole || '0') * UNITS_PER_COIN + Number((frac + '00000000').slice(0, 8));
  return Number.isSafeInteger(units) ? units : null;
}

/** "1,250.5 BSTY" */
export function withTicker(units: number, chain: ChainId, opts?: { min?: number; max?: number }): string {
  return `${formatCoin(units, opts)} ${CHAINS[chain].ticker}`;
}

/** Small amounts read better in the base unit: "330 boosts", "1 sat". */
export function inUnits(units: number, chain: ChainId): string {
  const c = CHAINS[chain];
  return `${Math.round(units).toLocaleString('en-US')} ${Math.abs(units) === 1 ? c.unit : c.units}`;
}

export function feeRateLabel(rate: number, chain: ChainId): string {
  return `${Number(rate.toFixed(2))} ${CHAINS[chain].unit}/vB`;
}

export function shortAddr(a: string, head = 8, tail = 6): string {
  return a.length <= head + tail + 1 ? a : `${a.slice(0, head)}…${a.slice(-tail)}`;
}

export function shortId(id: string): string {
  return id.length > 16 ? `${id.slice(0, 6)}…${id.slice(-6)}` : id;
}
