/**
 * What a payment does, before it is made: every coin going in, every output
 * coming out, and the fee. Shown for the transaction that is already signed;
 * holding the button sends exactly that one.
 */
import { ArrowDown } from 'lucide-react';
import { feeRateLabel, formatCoin, inUnits, shortAddr, shortId } from '../../core/format';
import { ADDR_TYPE_LABEL } from '../../core/networks';
import type { TxPlan } from '../../core/tx';
import { copyText } from './ui';

export function PlanFlow({ plan, toLabel = 'To' }: { plan: TxPlan; toLabel?: string }) {
  return (
    <div className="flow" aria-label="What this payment does">
      {plan.inputs.map((i) => (
        <div className="io" key={`${i.txid}:${i.vout}`}>
          <span className="chip">{ADDR_TYPE_LABEL[i.type]} coin</span>
          <span className="mono faint clip">{shortId(i.txid)}:{i.vout}</span>
          <span className="v">{formatCoin(i.value)}</span>
        </div>
      ))}
      <div className="arrow"><ArrowDown size={16} /></div>
      {plan.outputs.map((o, n) => (
        <div className={`io ${o.mine ? 'out-mine' : 'out-other'}`} key={n}>
          <span className={`chip ${o.mine ? 'cool' : 'bsty'}`}>{o.role === 'change' ? 'Change, back to you' : o.mine ? 'To yourself' : toLabel}</span>
          <span className="mono clip">{shortAddr(o.address)}</span>
          <span className="v">{formatCoin(o.value)}</span>
        </div>
      ))}
    </div>
  );
}

export function PlanDetails({ plan }: { plan: TxPlan }) {
  return (
    <details className="more small">
      <summary>Technical details</summary>
      <dl className="kv">
        <dt>Network fee</dt>
        <dd>{inUnits(plan.fee, 'bsty')} at {feeRateLabel(plan.feeRate, 'bsty')}</dd>
        <dt>Transaction id</dt>
        <dd className="mono">{plan.txid}</dd>
        <dt>Size</dt>
        <dd>{plan.vsize} vB, {plan.inputs.length} in, {plan.outputs.length} out</dd>
        <dt>Signed in</dt>
        <dd>this browser</dd>
      </dl>
      <button className="btn sm ghost" style={{ marginTop: 10 }} onClick={() => void copyText(plan.hex, 'Signed transaction copied')}>Copy signed transaction</button>
    </details>
  );
}
