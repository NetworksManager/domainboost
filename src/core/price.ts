/**
 * From dollars to boosts. Registries bill in dollars, so prices are set in
 * dollars and turned into BSTY at the moment somebody looks.
 *
 * The amount is rounded up to one that reads like a price ("467 BSTY", not
 * "466.66666667"): people hand over round sums.
 */
import { UNITS_PER_COIN } from './networks';

export function boostsFor(usd: number, usdPerBsty: number): number {
  if (!(usd > 0) || !(usdPerBsty > 0)) throw new Error('A price needs an amount and a rate above zero.');
  const coins = usd / usdPerBsty;
  const step = coins >= 100 ? 1 : coins >= 10 ? 0.1 : coins >= 1 ? 0.01 : 0.0001;
  // The tiny subtraction keeps 14 / 0.07 = 200.00000000000003 from becoming 201.
  const boosts = Math.round(Math.ceil(coins / step - 1e-9) * step * UNITS_PER_COIN);
  if (!Number.isSafeInteger(boosts) || boosts <= 0) throw new Error('That price does not fit in BSTY.');
  return boosts;
}

export const usdLabel = (usd: number): string => `$${usd.toFixed(2)}`;
