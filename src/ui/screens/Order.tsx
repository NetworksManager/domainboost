/** Paying for a name, watching it happen, and having it. One screen, because it is one moment. */
import { useEffect, useState } from 'react';
import { Check, Clock, ExternalLink, FlaskConical, Globe, KeyRound, Lock, Mail, Smartphone } from 'lucide-react';
import type { OrderView } from '../../core/api';
import { formatCoin, inUnits, shortAddr } from '../../core/format';
import { dayLabel, failText, isPaid, missing } from '../../core/order';
import type { TxPlan } from '../../core/tx';
import { buildBip21, buildBurnerLink } from '../../core/uri';
import { payForTest, planPayment, sendPlan } from '../../state/actions';
import { toast, useStore } from '../../state/store';
import { PlanDetails, PlanFlow } from '../components/PlanSheet';
import { Plate } from '../components/Plate';
import { QR } from '../components/QR';
import { Track } from '../components/Track';
import { Banner, copyText, CopyRow, HoldButton, PageHead, Segmented, Spinner } from '../components/ui';
import { haptic } from '../haptics';
import { useAccount, useCountdown, useOrder, usePurse } from '../hooks';
import { go } from '../router';

export function Order({ id }: { id: string }) {
  const { order, error } = useOrder(id);
  const sent = useStore((s) => s.paid[id]);
  if (!order) return error ? <><PageHead title="Order" /><Banner kind="bad">{error}</Banner></> : <div className="empty"><Spinner size={22} /></div>;
  if (order.state === 'done') return <Yours order={order} />;
  if (order.state === 'failed') return <Failed order={order} />;
  if (isPaid(order) || (sent && order.received === 0 && order.state === 'awaiting')) return <Working order={order} />;
  return <Pay order={order} />;
}

/* ---------------- paying ---------------- */

function Pay({ order }: { order: OrderView }) {
  const shop = useStore((s) => s.shop);
  const purse = usePurse();
  // Clocks are compared in whole seconds, so the first second could read 30:01.
  const left = Math.min(useCountdown(order.expiresAt), order.expiresAt - order.createdAt);
  const due = missing(order);
  const [way, setWay] = useState<'burner' | 'other' | null>(null);
  // Starts where paying is possible: from this burner when it has enough.
  const shown = way ?? (purse.spendable > due ? 'burner' : 'other');
  const over = order.state === 'expired' || left === 0;

  if (over && order.received === 0)
    return (
      <div className="stack loose">
        <PageHead title="Time ran out" onBack={() => go('/', true)} />
        <Plate name={order.domain} look="dark" />
        <p className="muted">{order.reason === 'taken' ? `${order.domain} went to somebody else before it was paid. You were not charged.` : `The price held for ${shop?.holdMinutes ?? 30} minutes. Nothing was charged. If you have sent the payment already, leave it: it is still being watched, and either gets you the name or goes back.`}</p>
        {order.reason !== 'taken' && <button className="btn primary" onClick={() => go(order.kind === 'transfer' ? `/bring?name=${order.domain}` : `/get/${order.domain}`, true)}>Start again</button>}
      </div>
    );

  return (
    <div className="stack loose">
      <PageHead title={order.kind === 'transfer' ? 'Pay for the move' : 'Pay for your name'} onBack={() => go(order.kind === 'transfer' ? '/bring' : `/get/${order.domain}`)} />
      <Plate name={order.domain} />
      <div className="summary" style={{ margin: 0 }}>
        <div className="small muted">{order.received > 0 ? `${formatCoin(order.received)} BSTY arrived. Still to pay` : 'Hand over'}</div>
        <div className="num" style={{ marginTop: 6 }}>{formatCoin(due)} BSTY</div>
        <div className="small muted" style={{ marginTop: 8 }}>
          for {order.domain}, {order.kind === 'transfer' ? 'one more year included' : order.years === 1 ? 'one year' : `${order.years} years`}
        </div>
      </div>
      {left > 0 && <p className="row tight small muted" style={{ justifyContent: 'center', marginTop: -8 }}><Clock size={15} /> This price holds for {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</p>}

      {order.address && (
        <>
          <Segmented label="Pay from" value={shown} onChange={setWay} options={[['burner', 'From this burner'], ['other', 'From another wallet']]} />
          {shop?.mode === 'sandbox' && <Banner kind="warn">This is a test shop. BSTY sent here is real, and the name you get exists in the sandbox only.</Banner>}
          {shown === 'burner' ? <FromBurner key={due} order={order} due={due} /> : <FromElsewhere order={order} due={due} />}
        </>
      )}
      {shop?.testPayments && order.received === 0 && <TestPay order={order} />}
    </div>
  );
}

/** The transaction is built and signed first, then shown. Holding the button sends that one and no other. */
function FromBurner({ order, due }: { order: OrderView; due: number }) {
  const purse = usePurse();
  const account = useAccount();
  const enough = purse.spendable > due;
  const [plan, setPlan] = useState<TxPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!enough || sending) return;
    let live = true;
    planPayment(order.address!, due).then((p) => live && (setPlan(p), setError(null)), (e: Error) => live && setError(e.message));
    return () => void (live = false);
  }, [order.address, due, enough, purse.spendable, account?.id]);

  const pay = async () => {
    setSending(true);
    setError(null);
    try {
      await sendPlan(plan!, order.id);
      haptic('success');
    } catch (e) {
      setError(`Not sent. ${(e as Error).message}`);
      haptic('error');
    } finally {
      setSending(false);
    }
  };

  if (!enough)
    return (
      <div className="card stack">
        <p>
          {purse.updatedAt === 0 && !purse.error ? 'Looking at what this burner holds.' : <>This burner holds <b>{formatCoin(purse.spendable)} BSTY</b>{purse.incoming > 0 ? `, with ${formatCoin(purse.incoming)} on the way` : ''}. It takes {formatCoin(due)} and a tiny network fee.</>}
        </p>
        <button className="btn" onClick={() => go('/burner')}>Top it up</button>
      </div>
    );
  return (
    <div className="stack">
      {plan && (
        <>
          <PlanFlow plan={plan} toLabel="To DomainBoost" />
          <dl className="kv" style={{ margin: '0 2px' }}>
            <dt>Network fee</dt><dd>{inUnits(plan.fee, 'bsty')}</dd>
            <dt>Left in {account?.name}</dt><dd>{formatCoin(purse.spendable - due - plan.fee)} BSTY</dd>
          </dl>
          {plan.warnings.map((w) => <Banner key={w}>{w}</Banner>)}
        </>
      )}
      {plan && <PlanDetails plan={plan} />}
      {/* Pinned above the tab bar, so that paying is in reach however long the list above is. */}
      <div className="paybar">
        {error && <Banner kind="bad">{error}</Banner>}
        {sending || !plan ? (
          <button className="btn primary block" disabled><Spinner /> {sending ? 'Handing it over' : 'Getting it ready'}</button>
        ) : (
          <HoldButton onConfirm={() => void pay()}><Lock size={17} /> Hold to pay {formatCoin(due)} BSTY</HoldButton>
        )}
      </div>
    </div>
  );
}

function FromElsewhere({ order, due }: { order: OrderView; due: number }) {
  const shop = useStore((s) => s.shop);
  const request = { address: order.address!, amount: due, memo: order.domain };
  const uri = buildBip21(request);
  return (
    <div className="stack">
      <QR value={uri} />
      <CopyRow value={order.address!} label="Address" />
      <button className="copyline" onClick={() => void copyText(formatCoin(due, { group: false }), 'Amount copied')}>
        <span className="small muted">Exactly</span>
        <span className="num" style={{ fontSize: 'var(--t-lg)' }}>{formatCoin(due)} BSTY</span>
      </button>
      <div className="two">
        <a className="btn" href={buildBurnerLink(request, shop?.burnerUrl ?? '')} target="_blank" rel="noopener"><ExternalLink size={16} /> Open Burner</a>
        <a className="btn" href={uri}><Smartphone size={16} /> Wallet app</a>
      </div>
      <p className="row tight small muted" style={{ justifyContent: 'center' }}><Spinner size={14} /> Waiting for the payment. This page notices by itself.</p>
    </div>
  );
}

function TestPay({ order }: { order: OrderView }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    await payForTest(order.id).catch((e: Error) => toast(e.message, 'error'));
    setBusy(false);
  };
  const button = busy ? <button className="btn block" disabled><Spinner /></button> : <HoldButton plain onConfirm={() => void run()}>Hold to pretend it is paid</HoldButton>;
  // Where a payment is possible, skipping it is the exception and stays folded away.
  if (order.address)
    return (
      <details className="more small">
        <summary><FlaskConical size={15} style={{ display: 'inline', verticalAlign: -2, marginRight: 6 }} />Test shop: go on without paying</summary>
        {button}
      </details>
    );
  return (
    <div className="card stack" style={{ borderStyle: 'dashed' }}>
      <p className="row top small muted"><FlaskConical size={18} className="arc" style={{ flex: 'none' }} /> <span>This test shop has no BSTY address set up, so there is nothing to pay. Go on as if you had.</span></p>
      {button}
    </div>
  );
}

/* ---------------- paid ---------------- */

function Working({ order }: { order: OrderView }) {
  const late = order.delayed;
  return (
    <div className="stack loose">
      <PageHead title={order.kind === 'transfer' ? 'Moving your name' : 'Making it yours'} onBack={() => go('/domains')} />
      <Plate name={order.domain} look="hot" />
      <div className="card pad-lg"><Track order={order.state === 'awaiting' ? { ...order, state: 'seen', received: order.amount, confirmations: 0 } : order} /></div>
      <p className="small muted center">
        {order.state === 'moving'
          ? 'The registrar it is at now may ask you to confirm by email. The site on it stays up the whole time.'
          : late
            ? 'Your payment is safe. The registry is slow to answer, and DomainBoost keeps trying. If it cannot be done, the BSTY goes back to this burner.'
            : 'You can close this page. It carries on without you, and shows up under Names.'}
      </p>
    </div>
  );
}

function Yours({ order }: { order: OrderView }) {
  const account = useAccount();
  const saved = useStore((s) => !!(s.activeId && s.backedUp[s.activeId]));
  useEffect(() => haptic('success'), []);
  return (
    <div className="stack loose">
      <Plate name={order.domain} look="struck" />
      <div className="center">
        <h1 className="title">It is yours.</h1>
        <p className="muted" style={{ marginTop: 10 }}>{order.expiry ? `Until ${dayLabel(order.expiry)}. ` : ''}It belongs to {account?.name ?? 'this burner'}.</p>
      </div>
      {order.message && <Banner>The registry added: {order.message}</Banner>}
      {order.refund && <Banner>You paid {formatCoin(order.refund.amount)} BSTY more than the price. {order.refund.txid ? 'It was sent back to this burner.' : 'It goes back to this burner.'}</Banner>}
      <div className="card flush list">
        {!saved && (
          <button className="item" onClick={() => go('/backup')}>
            <span className="badge out"><KeyRound size={19} /></span>
            <span className="grow"><b>Save your key</b><br /><span className="small muted">It is the only proof that the name is yours. If this browser loses it, so do you.</span></span>
          </button>
        )}
        <div className="item">
          <span className="badge"><Mail size={19} /></span>
          <span className="grow"><b>Open the email from the registry</b><br /><span className="small muted">It has a link to confirm your address. A name with an unconfirmed address can be switched off after 15 days.</span></span>
        </div>
        <button className="item" onClick={() => go(`/domains/${order.domain}`)}>
          <span className="badge in"><Globe size={19} /></span>
          <span className="grow"><b>Point it at your site</b><br /><span className="small muted">Enter the nameservers your host gave you.</span></span>
        </button>
      </div>
      <button className="btn" onClick={() => go('/')}>Find another name</button>
    </div>
  );
}

function Failed({ order }: { order: OrderView }) {
  return (
    <div className="stack loose">
      <PageHead title="It did not work out" onBack={() => go('/', true)} />
      <Plate name={order.domain} look="dark" />
      <Banner kind="bad">{failText(order)}</Banner>
      {order.message && <p className="small muted">The registry said: {order.message}</p>}
      {order.refund && (
        <dl className="kv card">
          <dt>Refund</dt><dd>{formatCoin(order.refund.amount)} BSTY</dd>
          <dt>To</dt><dd className="mono">{shortAddr(order.refund.to)}</dd>
          <dt>State</dt><dd>{order.refund.txid ? <span className="ok"><Check size={14} style={{ display: 'inline' }} /> sent</span> : 'The shop sends it by hand'}</dd>
        </dl>
      )}
      <button className="btn primary" onClick={() => go('/', true)}>Find another name</button>
    </div>
  );
}
