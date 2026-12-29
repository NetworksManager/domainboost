/** Moving a name here from another registrar. The steps are the same: details, payment, and then some patience. */
import { useRef, useState } from 'react';
import { ShopError, shop as api } from '../../chain/shop';
import type { TransferReply } from '../../core/api';
import { contactErrors, EMPTY_CONTACT, tidyContact } from '../../core/contact';
import { formatCoin } from '../../core/format';
import { usdLabel } from '../../core/price';
import { placeOrder, saveContact } from '../../state/actions';
import { useStore } from '../../state/store';
import { Plate } from '../components/Plate';
import { Banner, Field, PageHead, Spinner } from '../components/ui';
import { go, useRoute } from '../router';
import { ContactCard, showFirstError, useContact } from './Get';

export function Bring() {
  const route = useRoute();
  const shop = useStore((s) => s.shop);
  const [name, setName] = useState(route.query.get('name') ?? '');
  const [found, setFound] = useState<TransferReply | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const c = useContact();
  const root = useRef<HTMLDivElement>(null);

  const look = async () => {
    setBusy(true);
    setProblem(null);
    try {
      setFound(await api.transfer(name));
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const order = async () => {
    const contact = tidyContact(c.contact);
    c.setContact(contact);
    setProblem(null);
    const errors = contactErrors(contact);
    if (code.trim().length < 4) errors.push({ field: 'authCode', message: 'Paste the transfer code.' });
    c.setErrors(errors);
    if (errors.some((e) => e.field in EMPTY_CONTACT)) c.setEditing(true);
    if (errors.length) return showFirstError(root.current);
    setBusy(true);
    try {
      const o = await placeOrder({ kind: 'transfer', domain: found!.name, years: 1, privacy: false, contact, authCode: code.trim() });
      void saveContact(contact);
      go(`/order/${o.id}`, true);
    } catch (e) {
      const fields = e instanceof ShopError ? e.fields : [];
      c.setErrors(fields);
      if (fields.some((f) => f.field in EMPTY_CONTACT)) c.setEditing(true);
      setProblem((e as Error).message);
      showFirstError(root.current);
    } finally {
      setBusy(false);
    }
  };

  const ready = found?.verdict === 'ready';
  const codeError = c.errors.find((e) => e.field === 'authCode')?.message;
  return (
    <div className="stack loose" ref={root}>
      <PageHead title="Move a name here" />
      {!ready ? (
        <form className="stack" onSubmit={(e) => (e.preventDefault(), void look())}>
          <p className="muted">A name you have somewhere else can come here, with one more year on it. Where it points stays as it is.</p>
          <Field label="The name">
            <input className="input" value={name} onChange={(e) => (setName(e.target.value), setFound(null))} placeholder="yourname.com" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          </Field>
          {found && <Banner kind="warn">{found.text}</Banner>}
          {problem && <Banner kind="bad">{problem}</Banner>}
          <button className="btn primary block" disabled={busy || !name.trim()}>{busy ? <Spinner /> : null} See if it can move</button>
          {found?.verdict === 'not-registered' && <button type="button" className="btn block" onClick={() => go(`/get/${found.name}`)}>Register it instead</button>}
        </form>
      ) : (
        <>
          <Plate name={found.name} />
          <div className="summary" style={{ margin: 0 }}>
            <div className="small muted">You pay</div>
            <div className="num" style={{ marginTop: 6 }}>{formatCoin(shop?.fixedAmount ?? found.price ?? 0)} BSTY</div>
            <div className="small muted" style={{ marginTop: 8 }}>{usdLabel(found.usd ?? 0)}, one more year included{found.registrar ? `. Now at ${found.registrar}` : ''}</div>
          </div>
          <Field label="Transfer code" error={codeError} hint="Also called auth code or EPP code. The registrar it is at now shows it, usually next to the lock.">
            <input className="input mono" value={code} onChange={(e) => setCode(e.target.value)} aria-invalid={!!codeError || undefined} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          </Field>
          <ContactCard c={c} />
          {problem && <Banner kind="bad">{problem}</Banner>}
          <div>
            <button className="btn primary block" disabled={busy} onClick={() => void order()}>{busy ? <><Spinner /> Checking with the registry</> : 'Continue to payment'}</button>
            <p className="small faint center" style={{ marginTop: 10 }}>Nothing is paid yet. The move takes up to five days after payment.</p>
          </div>
        </>
      )}
    </div>
  );
}
