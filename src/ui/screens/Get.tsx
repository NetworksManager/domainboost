/** The summary: the name, what it costs, what one gets, and whose name goes on record. */
import { useEffect, useRef, useState } from 'react';
import { Check, Minus, Pencil } from 'lucide-react';
import { shop as api, ShopError } from '../../chain/shop';
import type { Verdict } from '../../core/availability';
import { contactErrors, contactLine, EMPTY_CONTACT, tidyContact, type Contact, type FieldError } from '../../core/contact';
import { exactName } from '../../core/domain';
import { formatCoin } from '../../core/format';
import { dayLabel } from '../../core/order';
import { usdLabel } from '../../core/price';
import { placeOrder, saveContact } from '../../state/actions';
import { useStore } from '../../state/store';
import { ContactForm } from '../components/ContactForm';
import { Plate } from '../components/Plate';
import { Banner, PageHead, Segmented, Spinner, Switch } from '../components/ui';
import { usePrice } from '../hooks';
import { go } from '../router';

/** Registrant details: shown as one line once they are complete, as a form until then. */
export function useContact() {
  const saved = useStore((s) => s.contact);
  const [contact, setContact] = useState<Contact>(saved ?? EMPTY_CONTACT);
  const [editing, setEditing] = useState(!saved || contactErrors(saved).length > 0);
  const [errors, setErrors] = useState<FieldError[]>([]);
  const change = (c: Contact) => {
    // A corrected field loses its message, the others keep theirs.
    setErrors((list) => list.filter((e) => !(e.field in c) || c[e.field as keyof Contact] === contact[e.field as keyof Contact]));
    setContact(c);
  };
  return { contact, setContact, editing, setEditing, errors, setErrors, change };
}
export type ContactState = ReturnType<typeof useContact>;

export function ContactCard({ c }: { c: ContactState }) {
  return (
    <section className="card stack">
      <div className="row between">
        <h2 className="h2">Registered to</h2>
        {!c.editing && <button className="btn sm ghost" onClick={() => c.setEditing(true)}><Pencil size={14} /> Change</button>}
      </div>
      {c.editing ? (
        <>
          <p className="small muted" style={{ marginTop: -8 }}>Registries need a real name and address. You fill this in once. It is kept sealed in this browser.</p>
          <ContactForm value={c.contact} onChange={c.change} errors={c.errors} />
        </>
      ) : (
        <div>
          <div style={{ fontWeight: 650 }}>{c.contact.name}</div>
          <div className="small muted">{contactLine(c.contact)}</div>
          <div className="small muted">{c.contact.email}</div>
        </div>
      )}
    </section>
  );
}

/** Scrolls to the first thing that needs another look. */
export function showFirstError(root: HTMLElement | null): void {
  requestAnimationFrame(() => root?.querySelector<HTMLElement>('[aria-invalid="true"], .banner.bad')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
}

export function Get({ name: raw }: { name: string }) {
  const shop = useStore((s) => s.shop);
  const name = exactName(raw, shop?.tlds.map((t) => t.tld) ?? []);
  const [years, setYears] = useState(1);
  const [privacy, setPrivacy] = useState(true);
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const c = useContact();
  const root = useRef<HTMLDivElement>(null);
  const price = usePrice(name?.tld ?? null, years);

  useEffect(() => {
    if (!name) return;
    let live = true;
    api.check(name.name).then((r) => live && setVerdict(r.result.verdict), () => live && setVerdict('unsure'));
    return () => void (live = false);
  }, [name?.name]);

  if (!shop) return <div className="empty"><Spinner size={22} /></div>;
  if (!name || !price) return <><PageHead title="Not for sale" /><Banner>{shop.closed ?? 'That name cannot be registered here.'}</Banner></>;

  const until = new Date();
  until.setUTCFullYear(until.getUTCFullYear() + years);
  const terms = [1, 2, 3, 5, 10].filter((y) => y <= price.shelf.maxYears);

  const order = async () => {
    const contact = tidyContact(c.contact);
    c.setContact(contact);
    setProblem(null);
    const errors = contactErrors(contact);
    c.setErrors(errors);
    if (errors.length) return c.setEditing(true), showFirstError(root.current);
    setBusy(true);
    try {
      const o = await placeOrder({ kind: 'register', domain: name.name, years, privacy: privacy && price.shelf.privacy, contact });
      void saveContact(contact);
      go(`/order/${o.id}`, true);
    } catch (e) {
      const fields = e instanceof ShopError ? e.fields : [];
      c.setErrors(fields);
      if (fields.some((f) => f.field in EMPTY_CONTACT)) c.setEditing(true);
      if (e instanceof ShopError && e.code === 'taken') setVerdict('taken');
      setProblem((e as Error).message);
      showFirstError(root.current);
    } finally {
      setBusy(false);
    }
  };

  const gone = verdict === 'taken' || verdict === 'premium' || verdict === 'invalid';
  return (
    <div className="stack loose" ref={root}>
      <PageHead title="Your name" />
      <Plate name={name.name} look={gone ? 'dark' : 'steel'} />
      {gone ? (
        <>
          <Banner kind="bad">{problem ?? (verdict === 'taken' ? `${name.name} was just taken.` : `${name.name} cannot be registered here.`)}</Banner>
          <button className="btn" onClick={() => go('/')}>Look for another</button>
        </>
      ) : (
        <>
          <div className="summary" style={{ margin: 0 }}>
            <div className="small muted">You pay</div>
            <div className="num" style={{ marginTop: 6 }}>{formatCoin(price.amount)} BSTY</div>
            <div className="small muted" style={{ marginTop: 8 }}>{usdLabel(price.usd)} at {usdLabel(shop.rate).length > 4 && shop.rate >= 0.01 ? `$${Number(shop.rate.toPrecision(3))}` : `$${shop.rate}`} for one BSTY</div>
          </div>

          {terms.length > 1 && (
            <div className="field">
              <span className="label">For how long</span>
              <Segmented label="Years" value={String(years)} onChange={(v) => setYears(Number(v))} options={terms.map((y) => [String(y), y === 1 ? '1 year' : `${y} years`])} />
            </div>
          )}

          <section className="card stack">
            <h2 className="h2">What you get</h2>
            <ul className="checks">
              <li><Check size={18} /> <span><b style={{ color: 'var(--text)' }}>{name.name}</b> is yours until {dayLabel(until.toISOString())}.</span></li>
              <li><Check size={18} /> <span>You decide where it points, from this browser.</span></li>
              {price.shelf.note && <li><Check size={18} /> <span>{price.shelf.note}</span></li>}
              <li className="minus"><Minus size={18} /> <span>It does not renew by itself, so nothing is ever charged later.</span></li>
            </ul>
            {price.shelf.privacy && (
              <div className="row between" style={{ borderTop: '1px solid var(--line)', paddingTop: 14 }}>
                <span><b>Keep my details private</b><br /><span className="small muted">The public record shows a privacy service in your place.</span></span>
                <Switch label="Keep my details private" checked={privacy} onChange={setPrivacy} />
              </div>
            )}
          </section>

          <ContactCard c={c} />
          {c.errors.filter((e) => !(e.field in EMPTY_CONTACT)).map((e) => <Banner key={e.message} kind="bad">{e.message}</Banner>)}
          {problem && <Banner kind="bad">{problem}</Banner>}
          <div>
            <button className="btn primary block" disabled={busy || !!shop.closed} onClick={() => void order()}>{busy ? <><Spinner /> Checking with the registry</> : 'Continue to payment'}</button>
            <p className="small faint center" style={{ marginTop: 10 }}>Nothing is paid yet. By ordering you accept the registry's terms for .{name.tld} names.</p>
          </div>
        </>
      )}
    </div>
  );
}

