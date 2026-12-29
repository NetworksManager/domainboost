/** The steps of an order, with the one it is at. */
import { Check } from 'lucide-react';
import type { OrderView } from '../../core/api';
import { stepsOf } from '../../core/order';
import { Spinner } from './ui';

export function Track({ order }: { order: OrderView }) {
  return (
    <ol className="track" aria-live="polite">
      {stepsOf(order).map((s) => (
        <li key={s.label} data-s={s.state} aria-current={s.state === 'now' ? 'step' : undefined}>
          <span className="mark">{s.state === 'done' ? <Check size={15} strokeWidth={3} /> : s.state === 'now' ? <Spinner size={14} /> : null}</span>
          <span>
            <b>{s.label}</b>
            {s.detail && <span className="small">{s.detail}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}
