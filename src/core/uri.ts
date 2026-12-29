/** Payment links other wallets understand, in the shapes GlobalBoost Burner uses. */
import { formatCoin } from './format';
import { CHAINS } from './networks';

export interface PayRequest {
  address: string;
  amount?: number;
  memo?: string;
}

/** BIP21: globalboost:gb1p...?amount=467&message=... Any GlobalBoost wallet reads this from a QR code. */
export function buildBip21(r: PayRequest): string {
  const q = new URLSearchParams();
  if (r.amount) q.set('amount', formatCoin(r.amount, { group: false }));
  if (r.memo) q.set('message', r.memo);
  const qs = q.toString().replace(/\+/g, '%20');
  return `${CHAINS.bsty.uriScheme}:${r.address}${qs ? '?' + qs : ''}`;
}

/** Opens GlobalBoost Burner with the payment filled in. Everything after the # stays in the browser. */
export function buildBurnerLink(r: PayRequest, burnerUrl: string): string {
  const q = new URLSearchParams({ c: 'bsty', to: r.address });
  if (r.amount) q.set('a', formatCoin(r.amount, { group: false }));
  if (r.memo) q.set('m', r.memo);
  return `${burnerUrl.replace(/\/*$/, '/')}#/pay?${q.toString()}`;
}
