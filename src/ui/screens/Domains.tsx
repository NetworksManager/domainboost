/** The names of this burner, and one name in detail. Read live from Domainbox through a request signed by the owner's key. */
import { useCallback, useEffect, useState } from 'react';
import { ChevronRight, Globe, Plus, Trash2 } from 'lucide-react';
import type { DomainDetails, OwnedDomain } from '../../core/api';
import { cleanNameservers } from '../../core/domain';
import { dayLabel, daysUntil } from '../../core/order';
import { changeNameservers, loadDomain, loadDomains } from '../../state/actions';
import { getState, toast, useStore } from '../../state/store';
import { Plate } from '../components/Plate';
import { Banner, Empty, Field, PageHead, Spinner } from '../components/ui';
import { go } from '../router';

const STATE: Record<OwnedDomain['state'], string> = { awaiting: 'Waiting for the rest', seen: 'Paid, settling', registering: 'Registering', moving: 'Moving here', done: '', failed: 'Did not work out', expired: 'Ran out' };

function line(d: OwnedDomain): string {
  if (d.state !== 'done') return STATE[d.state];
  if (!d.expiry) return 'Yours';
  const n = daysUntil(d.expiry);
  return n < 0 ? `Ran out on ${dayLabel(d.expiry)}` : n <= 45 ? `Runs out in ${n} day${n === 1 ? '' : 's'}` : `Until ${dayLabel(d.expiry)}`;
}

export function Domains() {
  const accounts = useStore((s) => s.accounts);
  const domains = useStore((s) => s.domains);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const load = () => loadDomains().then(() => setError(null), (e: Error) => setError(e.message)).finally(() => setLoaded(true));
    void load();
    const t = setInterval(() => document.visibilityState === 'visible' && void load(), 10_000);
    return () => clearInterval(t);
  }, []);

  const lists = accounts.map((a) => ({ a, list: domains[a.id] ?? [] })).filter((x) => x.list.length);
  return (
    <div className="stack">
      <h1 className="h1">Your names</h1>
      {error && <Banner kind="bad">{error}</Banner>}
      {!lists.length && (loaded ? (
        <Empty title="None yet">
          <p style={{ marginBottom: 16 }}>Names you get show up here, on every device that has your key.</p>
          <button className="btn primary" onClick={() => go('/')}>Find one</button>
        </Empty>
      ) : <div className="empty"><Spinner size={22} /></div>)}
      {lists.map(({ a, list }) => (
        <section key={a.id}>
          {accounts.length > 1 && <div className="section-head"><h2 className="h2">{a.name}</h2></div>}
          <div className="card flush list names">
            {list.map((d) => {
              const dot = d.domain.indexOf('.');
              return (
                <button key={d.orderId} className="item" onClick={() => go(d.state === 'done' ? `/domains/${d.domain}` : `/order/${d.orderId}`)}>
                  <span className={`badge ${d.state === 'done' ? 'in' : d.state === 'failed' ? 'out' : ''}`}>{['seen', 'registering', 'moving'].includes(d.state) ? <Spinner /> : <Globe size={19} />}</span>
                  <span className="grow">
                    <span className="nm">{d.domain.slice(0, dot)}<i>{d.domain.slice(dot)}</i></span>
                    <span className="small muted" style={{ display: 'block' }}>{line(d)}</span>
                  </span>
                  <ChevronRight size={18} className="faint" />
                </button>
              );
            })}
          </div>
        </section>
      ))}
      <button className="btn ghost" onClick={() => go('/bring')}>Move a name here</button>
    </div>
  );
}

const STATUS: Record<string, [string, string]> = {
  OK: ['Working', 'okc'],
  VERIFIED: ['Email confirmed', 'okc'],
  UNVERIFIED: ['Email not confirmed yet', 'bsty'],
  HOLD: ['Switched off', 'bsty'],
  EXPIRED: ['Ran out', 'bsty'],
};

const isKnown = (name: string): boolean => Object.values(getState().domains).some((list) => list.some((d) => d.domain === name));

export function Domain({ name }: { name: string }) {
  const [d, setD] = useState<DomainDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      // A page opened directly does not know yet which burner the name belongs to.
      if (!isKnown(name)) await loadDomains().catch(() => undefined);
      setD(await loadDomain(name));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [name]);
  useEffect(() => void load(), [load]);

  return (
    <div className="stack loose">
      <PageHead title={name} onBack={() => go('/domains')} />
      <Plate name={name} look={d && d.status.includes('EXPIRED') ? 'dark' : 'steel'} />
      {error && <Banner kind="bad">{error}</Banner>}
      {!d && !error && <div className="empty"><Spinner size={22} /></div>}
      {d && (
        <>
          <div className="row tight wrap">{d.status.map((s) => <span key={s} className={`chip ${STATUS[s]?.[1] ?? ''}`}>{STATUS[s]?.[0] ?? s}</span>)}</div>
          {d.status.includes('UNVERIFIED') && <Banner kind="warn">Open the link in the email the registry sent{d.registrant ? ` to ${d.registrant.email}` : ''}. A name with an unconfirmed address can be switched off after 15 days.</Banner>}
          <Nameservers name={name} list={d.nameservers} onSaved={(nameservers) => setD({ ...d, nameservers })} />
          <section className="card">
            <dl className="kv">
              {d.expiry && <><dt>Yours until</dt><dd>{dayLabel(d.expiry)}</dd></>}
              {d.created && <><dt>Registered</dt><dd>{dayLabel(d.created)}</dd></>}
              {d.registrant && <><dt>On record</dt><dd>{d.registrant.organisation || d.registrant.name}</dd></>}
              <dt>Public record</dt><dd>{d.privacy ? 'A privacy service' : 'Your details'}</dd>
              <dt>Lock against moving away</dt><dd>{d.locked ? 'On' : 'Off'}</dd>
              <dt>Renews by itself</dt><dd>No</dd>
            </dl>
          </section>
          <p className="small faint">Changing the name, organization or email on record takes a confirmation by email from both the old and the new owner. That rule is ICANN's. It is not built into DomainBoost yet.</p>
        </>
      )}
    </div>
  );
}

/** Where the name points. Saved with one tap, because it can be changed back with one. */
function Nameservers({ name, list, onSaved }: { name: string; list: string[]; onSaved: (l: string[]) => void }) {
  const [edit, setEdit] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = edit ?? list;

  const save = async () => {
    setError(null);
    let clean: string[];
    try {
      clean = cleanNameservers(rows);
    } catch (e) {
      return setError((e as Error).message);
    }
    setBusy(true);
    try {
      onSaved((await changeNameservers(name, clean)).nameservers);
      setEdit(null);
      toast('Saved. It can take a day until everybody sees it.', 'success');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card stack">
      <div className="row between">
        <h2 className="h2">Where it points</h2>
        {!edit && <button className="btn sm" onClick={() => setEdit(list.length >= 2 ? list : [...list, '', ''].slice(0, 2))}>Change</button>}
      </div>
      {edit ? (
        <>
          <p className="small muted" style={{ marginTop: -8 }}>Your host or DNS provider calls these nameservers. The site and mail on this name follow them.</p>
          {rows.map((h, i) => (
            <Field key={i} label={`Nameserver ${i + 1}`}>
              <div className="row tight">
                <input className="input mono grow" value={h} placeholder={`ns${i + 1}.yourhost.com`} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => setEdit(rows.map((x, n) => (n === i ? e.target.value : x)))} />
                {rows.length > 2 && <button type="button" className="iconbtn" aria-label={`Remove nameserver ${i + 1}`} onClick={() => setEdit(rows.filter((_, n) => n !== i))}><Trash2 size={18} /></button>}
              </div>
            </Field>
          ))}
          {rows.length < 6 && <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setEdit([...rows, ''])}><Plus size={15} /> Another</button>}
          {error && <Banner kind="bad">{error}</Banner>}
          <div className="two">
            <button className="btn" disabled={busy} onClick={() => (setEdit(null), setError(null))}>Cancel</button>
            <button className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? <Spinner /> : null} Save</button>
          </div>
        </>
      ) : (
        <div className="stack tight">{list.length ? list.map((h) => <span key={h} className="mono">{h}</span>) : <span className="muted">Nowhere yet.</span>}</div>
      )}
    </section>
  );
}
