/** How an order reads to the person waiting for it. Pure text and arithmetic, so it is easy to test. */
import type { OrderView } from './api';
import { formatCoin } from './format';

export interface Step {
  label: string;
  detail: string;
  state: 'done' | 'now' | 'next';
}

export const isPaid = (o: OrderView): boolean => ['seen', 'registering', 'moving', 'done'].includes(o.state);
export const isOver = (o: OrderView): boolean => ['done', 'failed', 'expired'].includes(o.state);
export const missing = (o: OrderView): number => Math.max(0, o.amount - o.received);

/** The steps an order goes through, with the one it is at. */
export function stepsOf(o: OrderView): Step[] {
  const at = { awaiting: 0, seen: 1, registering: 2, moving: 3, done: 4, failed: 0, expired: 0 }[o.state];
  const need = o.confirmationsNeeded;
  const steps: [string, string][] = [
    ['Payment', at > 0 ? `${formatCoin(o.received || o.amount)} BSTY arrived` : o.received > 0 ? `${formatCoin(o.received)} BSTY arrived, ${formatCoin(missing(o))} to go` : 'Waiting for it'],
    ['In a block', at > 1 ? 'Settled' : at === 1 ? (need > 1 ? `${o.confirmations} of ${need} blocks` : 'Waiting for the next block') : need > 1 ? `${need} blocks` : 'The next block'],
    [o.kind === 'transfer' ? 'Asking for the move' : 'Registering', at > 2 ? 'Accepted' : at === 2 ? (o.delayed ? 'Taking longer than usual. Nothing you need to do' : 'Asking the registry') : 'A few seconds'],
  ];
  if (o.kind === 'transfer') steps.push(['Moving', at > 3 ? 'Moved' : at === 3 ? 'Its current registrar has up to five days' : 'Up to five days']);
  steps.push(['Yours', at === 4 ? o.domain : '']);
  const shift = o.kind === 'transfer' ? at : at >= 3 ? at - 1 : at;
  return steps.map(([label, detail], i) => ({ label, detail, state: i < shift || at === 4 ? 'done' : i === shift ? 'now' : 'next' }));
}

const REASON: Record<string, string> = {
  taken: 'Somebody else registered this name first.',
  refused: 'The registry did not accept this registration.',
  underpaid: 'Less than the price arrived, and the time to add the rest has passed.',
  'price-moved': 'The payment came after the price had expired, and no longer covers it.',
  'transfer-rejected': 'The move was turned down where the name is registered now.',
  operator: 'The shop stopped this order.',
};

/** Why an order did not work out, and what happens to the money. */
export function failText(o: OrderView): string {
  const why = REASON[o.reason ?? ''] ?? 'This order did not go through.';
  if (!o.refund) return why;
  const sum = `${formatCoin(o.refund.amount)} BSTY`;
  return o.refund.txid ? `${why} Your ${sum} were sent back to this burner.` : `${why} Your ${sum} go back to this burner.`;
}

/** "29 Dec 2027" out of 2027-12-29, without a time zone moving it by a day. */
export function dayLabel(iso: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return '';
  return `${Number(m[3])} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m[2]) - 1]} ${m[1]}`;
}

/** Whole days from now until a date. Negative once it has passed. */
export function daysUntil(iso: string, now = Date.now()): number {
  return Math.ceil((Date.parse(iso.slice(0, 10) + 'T00:00:00Z') - now) / 86_400_000);
}
