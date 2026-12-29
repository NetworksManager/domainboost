/** The burner behind the names: what it holds, how to top it up, how to take money out. */
import { useState } from 'react';
import { ArrowUpRight, KeyRound, Lock } from 'lucide-react';
import { formatCoin, inUnits, parseCoin, shortId } from '../../core/format';
import { parseAddress } from '../../core/keys';
import type { TxPlan } from '../../core/tx';
import { buildBip21 } from '../../core/uri';
import { planPayment, refreshPurse, sendPlan, switchBurner } from '../../state/actions';
import { toast, useStore } from '../../state/store';
import { Coin } from '../components/Coin';
import { PlanDetails, PlanFlow } from '../components/PlanSheet';
import { QR } from '../components/QR';
import { Banner, CopyRow, Field, HoldButton, Sheet, Spinner } from '../components/ui';
import { useAccount, useAddress, usePurse } from '../hooks';
import { go } from '../router';

export function Burner() {
  const account = useAccount();
  const accounts = useStore((s) => s.accounts);
  const saved = useStore((s) => !!(s.activeId && s.backedUp[s.activeId]));
  const address = useAddress();
  const purse = usePurse();
  const [out, setOut] = useState(false);
  if (!account) return null;
  const held = purse.utxos.filter((u) => u.hold === 'inscription').length;

  return (
    <div className="stack loose">
      <div className="row">
        <Coin name={account.name} hue={account.hue} size={84} />
        <div className="grow">
          <h1 className="h2">{account.name}</h1>
          <div className="row tight" style={{ alignItems: 'baseline', marginTop: 6 }}>
            <span className="num" style={{ fontSize: 'clamp(2rem, 10vw, 2.9rem)' }}>{purse.updatedAt ? formatCoin(purse.spendable, { max: 4 }) : '…'}</span>
            <span className="h2 muted">BSTY</span>
          </div>
          {purse.incoming > 0 && <div className="small ok">{formatCoin(purse.incoming)} BSTY on the way</div>}
        </div>
      </div>
      {purse.error && <Banner kind="warn">{purse.error}</Banner>}
      {held > 0 && <Banner>{held} coin{held === 1 ? '' : 's'} here carr{held === 1 ? 'ies' : 'y'} an inscription. DomainBoost never spends those. Open this key in GlobalBoost Burner to see them.</Banner>}

      {!saved && (
        <button className="card row" style={{ textAlign: 'left' }} onClick={() => go('/backup')}>
          <KeyRound size={22} className="ember" style={{ flex: 'none' }} />
          <span className="grow"><b>Save your key</b><br /><span className="small muted">Your names and your BSTY hang on it, and it exists in this browser only.</span></span>
        </button>
      )}

      <section className="stack">
        <h2 className="h2">Top it up</h2>
        <QR value={buildBip21({ address })} />
        <CopyRow value={address} label="Address" />
      </section>

      <div className="two">
        <button className="btn" onClick={() => void refreshPurse().then(() => toast('Up to date'))}>Refresh</button>
        <button className="btn" disabled={purse.spendable === 0} onClick={() => setOut(true)}><ArrowUpRight size={17} /> Take out</button>
      </div>

      {accounts.length > 1 && (
        <section>
          <div className="section-head"><h2 className="h2">Other burners</h2></div>
          <div className="card flush list">
            {accounts.filter((a) => a.id !== account.id).map((a) => (
              <button key={a.id} className="item" onClick={() => switchBurner(a.id)}>
                <Coin name={a.name} hue={a.hue} size={38} />
                <span className="grow" style={{ fontWeight: 650 }}>{a.name}</span>
                <span className="small muted">Use</span>
              </button>
            ))}
          </div>
        </section>
      )}
      {out && <TakeOut max={purse.spendable} onClose={() => setOut(false)} />}
    </div>
  );
}

function TakeOut({ max, onClose }: { max: number; onClose: () => void }) {
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [plan, setPlan] = useState<TxPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const units = amount === 'max' ? 'max' : parseCoin(amount);
  const valid = !!parseAddress(to, 'bsty');

  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    await job().catch((e: Error) => setError(e.message));
    setBusy(false);
  };

  return (
    <Sheet title={plan ? 'Review' : 'Take money out'} onClose={onClose}>
      {plan ? (
        <div className="stack">
          <div className="summary" style={{ margin: 0 }}>
            <div className="small muted">You send</div>
            <div className="num" style={{ marginTop: 6 }}>{formatCoin(plan.sent)} BSTY</div>
            <div className="small muted" style={{ marginTop: 8 }}>plus {inUnits(plan.fee, 'bsty')} network fee</div>
          </div>
          <PlanFlow plan={plan} />
          {error && <Banner kind="bad">Not sent. {error}</Banner>}
          {busy ? <button className="btn primary block" disabled><Spinner /> Sending</button> : (
            <HoldButton onConfirm={() => void run(async () => {
              const id = await sendPlan(plan);
              toast(`Sent, ${shortId(id)}`, 'success');
              onClose();
            })}><Lock size={17} /> Hold to send</HoldButton>
          )}
          <PlanDetails plan={plan} />
        </div>
      ) : (
        <div className="stack">
          <Field label="To" error={to.trim() && !valid ? 'That is not a GlobalBoost address.' : null}>
            <input className="input mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder="gb1p…" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          </Field>
          <Field label="Amount" hint={`${formatCoin(max)} BSTY to spend`}>
            <div className="amount">
              <input inputMode="decimal" placeholder="0" value={amount === 'max' ? 'All' : amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.,]/g, '').replace(',', '.'))} aria-label="Amount in BSTY" />
              <button type="button" className="btn sm" onClick={() => setAmount('max')}>All</button>
            </div>
          </Field>
          {error && <Banner kind="bad">{error}</Banner>}
          <button className="btn primary block" disabled={busy || !valid || !units} onClick={() => void run(async () => setPlan(await planPayment(to, units!)))}>{busy ? <Spinner /> : null} Review</button>
        </div>
      )}
    </Sheet>
  );
}
