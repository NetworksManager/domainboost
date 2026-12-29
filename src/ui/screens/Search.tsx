/** The first screen: type a name, see at once whether it is free and what it costs. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronRight, KeyRound, RotateCcw, X } from 'lucide-react';
import { shop as api } from '../../chain/shop';
import type { NameResult } from '../../core/api';
import { parseName } from '../../core/domain';
import { formatCoin } from '../../core/format';
import { usdLabel } from '../../core/price';
import { useStore } from '../../state/store';
import { Plate } from '../components/Plate';
import { Banner, Spinner } from '../components/ui';
import { useSettled } from '../hooks';
import { go } from '../router';

/** What was typed last, so that coming back from a name does not start over. */
let kept = '';

const OFF: Record<string, string> = { taken: 'Taken', premium: 'Premium', invalid: 'Not possible', unsure: 'No answer' };

export function Search() {
  const shop = useStore((s) => s.shop);
  const shopError = useStore((s) => s.shopError);
  const [text, setText] = useState(kept);
  const input = useRef<HTMLInputElement>(null);
  const endings = useMemo(() => shop?.tlds.map((t) => t.tld) ?? [], [shop]);
  const typed = useMemo(() => parseName(text, endings), [text, endings]);
  const tld = typed.sold && typed.tld ? typed.tld : endings[0];
  const name = text.trim() && !typed.problem && tld ? `${typed.label}.${tld}` : '';

  // Two questions at once: this very name, which is quick, and the same name under other endings.
  const [exact, setExact] = useState<NameResult | null>(null);
  const [more, setMore] = useState<{ label: string; results: NameResult[] } | null>(null);
  const [again, setAgain] = useState(0);
  const ask = useSettled(name, 280);
  const askLabel = useSettled(name ? typed.label : '', 480);

  useEffect(() => {
    kept = text;
  }, [text]);

  useEffect(() => {
    if (!ask) return setExact(null);
    const c = new AbortController();
    api.check(ask, c.signal).then((r) => setExact(r.result), () => !c.signal.aborted && setExact({ name: ask, label: '', tld: '', verdict: 'unsure', price: null, usd: null }));
    return () => c.abort();
  }, [ask, again]);

  // When the name itself is gone, names like it are worth the longer wait.
  const similar = !!exact && exact.name === name && exact.verdict !== 'available' && exact.verdict !== 'unsure';
  useEffect(() => {
    if (!askLabel) return setMore(null);
    const c = new AbortController();
    api.suggest(askLabel, similar, c.signal).then((r) => setMore({ label: askLabel, results: r.results }), () => !c.signal.aborted && setMore({ label: askLabel, results: [] }));
    return () => c.abort();
  }, [askLabel, similar]);

  // While the next answer is on its way, the ending list may already know.
  const known = exact?.name === name ? exact : more?.results.find((r) => r.name === name && r.verdict !== 'unsure') ?? null;
  const rest = (more?.label === typed.label ? more.results : []).filter((r) => r.name !== name);
  const free = known?.verdict === 'available';

  return (
    <div className="stack loose">
      <h1 className="title">{name ? 'Is it free?' : 'Find a name. Hold to pay. It is yours.'}</h1>

      <form
        className="ask"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (free) go(`/get/${name}`);
          else input.current?.blur();
        }}
      >
        <input
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="yourname.com"
          aria-label="Domain name"
          autoFocus
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
          maxLength={260}
        />
        {text && (
          <button type="button" className="iconbtn" aria-label="Clear" onClick={() => (setText(''), input.current?.focus())}>
            <X size={22} />
          </button>
        )}
      </form>

      {shopError && !shop && <Banner kind="bad">{shopError}</Banner>}
      {shop?.closed && <Banner kind="warn">{shop.closed}</Banner>}
      {text.trim() && typed.problem && <Banner>{typed.problem}</Banner>}
      {name && !typed.sold && <Banner>.{typed.tld} names are not sold here. These are:</Banner>}

      {name && (
        <section className="stack" aria-live="polite">
          <Plate name={name} look={free ? 'steel' : 'dark'} />
          {!known ? (
            <p className="row tight muted" style={{ minHeight: 48 }}><Spinner /> Asking the registry</p>
          ) : free ? (
            <div className="offer">
              <div>
                <div className="small ok" style={{ fontWeight: 700 }}>Free to register</div>
                <div className="row tight" style={{ alignItems: 'baseline', marginTop: 6 }}>
                  <span className="num">{formatCoin(shop?.fixedAmount ?? known.price ?? 0)}</span>
                  <span className="ticker">BSTY</span>
                </div>
                <div className="small faint" style={{ marginTop: 6 }}>a year, {usdLabel(known.usd ?? 0)}</div>
              </div>
              <button className="btn primary" onClick={() => go(`/get/${name}`)}>Get it <ArrowRight size={18} /></button>
            </div>
          ) : known.verdict === 'unsure' ? (
            <div className="row between wrap">
              <span className="muted">The registry did not answer.</span>
              <button className="btn sm" onClick={() => (setExact(null), setAgain((n) => n + 1))}><RotateCcw size={15} /> Ask again</button>
            </div>
          ) : known.verdict === 'taken' ? (
            <div className="row between wrap">
              <span className="muted">Somebody has this one.</span>
              <button className="linkbtn" onClick={() => go(`/bring?name=${name}`)}>It is mine, move it here</button>
            </div>
          ) : (
            <span className="muted">{known.verdict === 'premium' ? 'Free, but its registry asks a special price. Premium names are not sold here.' : 'This cannot be a domain name.'}</span>
          )}
        </section>
      )}

      {name && more?.label !== typed.label && <p className="row tight small faint"><Spinner size={15} /> Trying other endings</p>}
      {rest.length > 0 && (
        <section>
          <div className="section-head" style={{ marginTop: 0 }}><h2 className="h2">Other endings</h2></div>
          <div className="card flush list names">
            {rest.map((r) => {
              const buy = r.verdict === 'available' && r.price !== null;
              return (
                <button key={r.name} className="item" data-off={!buy || undefined} disabled={!buy} onClick={() => go(`/get/${r.name}`)}>
                  <span className="nm">{r.label}<i>.{r.tld}</i></span>
                  {buy ? (
                    <>
                      <span className="amt">{formatCoin(shop?.fixedAmount ?? r.price!)} <span className="faint">BSTY</span></span>
                      <ChevronRight size={18} className="faint" />
                    </>
                  ) : (
                    <span className="small faint">{OFF[r.verdict]}</span>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}

      {!name && !text.trim() && (
        <p className="row top muted" style={{ maxWidth: 460 }}>
          <KeyRound size={19} className="arc" style={{ flex: 'none', marginTop: 2 }} />
          <span>No account and no password. The key your names will belong to was just made in this browser, and it stays here.</span>
        </p>
      )}
    </div>
  );
}
