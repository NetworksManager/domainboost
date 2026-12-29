/** Settings and the small print. */
import { useState } from 'react';
import { ArrowDownToLine, ChevronRight, KeyRound, Lock, UserRound } from 'lucide-react';
import { formatCoin } from '../../core/format';
import { saveContact, setPin, updateSettings } from '../../state/actions';
import { toast, useStore, type Settings } from '../../state/store';
import { PinPad } from '../components/PinPad';
import { Banner, Segmented, Sheet, Switch } from '../components/ui';
import { go } from '../router';

export function More() {
  const settings = useStore((s) => s.settings);
  const hasPin = useStore((s) => s.hasPin);
  const contact = useStore((s) => s.contact);
  const shop = useStore((s) => s.shop);
  const basic = useStore((s) => s.protection === 'basic');
  const [pin, setPinStep] = useState<{ first: string | null } | null>(null);

  const row = (Icon: typeof KeyRound, title: string, text: string, onClick: () => void) => (
    <button className="item" onClick={onClick}>
      <span className="badge"><Icon size={19} /></span>
      <span className="grow"><b>{title}</b><br /><span className="small muted">{text}</span></span>
      <ChevronRight size={18} className="faint" />
    </button>
  );

  return (
    <div className="stack loose">
      <h1 className="h1">More</h1>
      {basic && <Banner kind="warn">This browser cannot lock the key away properly (private window?). Use a normal window for names you want to keep.</Banner>}
      <div className="card flush list">
        {row(KeyRound, 'Your key', 'Save it, show it, or bring one in', () => go('/backup'))}
        {row(ArrowDownToLine, 'Move a name here', 'From another registrar', () => go('/bring'))}
        {contact && row(UserRound, 'Forget my details', `${contact.name}, kept in this browser`, () => void saveContact(null).then(() => toast('Forgotten', 'success')))}
      </div>

      <section className="card stack">
        <div className="row between">
          <span className="row tight"><Lock size={18} /> <b>Lock with a PIN</b></span>
          <Switch label="Lock with a PIN" checked={hasPin} onChange={(on) => (on ? setPinStep({ first: null }) : void setPin(null))} />
        </div>
        <div className="row between">
          <b>Vibrate</b>
          <Switch label="Vibrate" checked={settings.haptics} onChange={(haptics) => updateSettings({ haptics })} />
        </div>
        <Segmented<Settings['theme']> label="Look" value={settings.theme} onChange={(theme) => updateSettings({ theme })} options={[['dark', 'Dark'], ['light', 'Light'], ['system', 'System']]} />
      </section>

      {shop && !shop.closed && (
        <details className="more">
          <summary>All {shop.tlds.length} endings and prices</summary>
          <dl className="kv card">
            {shop.tlds.map((t) => (
              <span key={t.tld} style={{ display: 'contents' }}><dt>.{t.tld}</dt><dd>{formatCoin(t.price)} BSTY a year</dd></span>
            ))}
          </dl>
        </details>
      )}
      <p className="small faint">
        Names are registered through Domainbox and paid in BSTY. Your key never leaves this browser. DomainBoost sees your public key, the names you ask about, and your details while an order is open.
        {' '}<a href="https://github.com/NetworksManager/domainboost" target="_blank" rel="noopener">Source code</a>
      </p>

      {pin && (
        <Sheet title="Choose a PIN" onClose={() => setPinStep(null)}>
          <PinPad
            key={pin.first ?? 'first'}
            title={pin.first ? 'Once more' : 'Six digits'}
            subtitle={pin.first ? undefined : 'You will need it every time DomainBoost was idle for a while.'}
            onSubmit={async (p) => {
              if (!pin.first) return setPinStep({ first: p });
              if (p !== pin.first) {
                toast('Those were different. Start again.', 'error');
                return setPinStep({ first: null });
              }
              await setPin(p);
              setPinStep(null);
            }}
          />
        </Sheet>
      )}
    </div>
  );
}
