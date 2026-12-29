/** App shell: top bar, routes and tab bar. The same frame as GlobalBoost Burner, with fewer rooms. */
import { useEffect } from 'react';
import { Flame, Globe, Lock, Menu, Search as SearchIcon } from 'lucide-react';
import { formatCoin } from './core/format';
import { createBurner, lock, unlock } from './state/actions';
import { useStore } from './state/store';
import { Coin } from './ui/components/Coin';
import { PinPad } from './ui/components/PinPad';
import { Toasts } from './ui/components/ui';
import { useAccount, usePurse } from './ui/hooks';
import { go, useRoute } from './ui/router';
import { Backup } from './ui/screens/Backup';
import { Bring } from './ui/screens/Bring';
import { Burner } from './ui/screens/Burner';
import { Domain, Domains } from './ui/screens/Domains';
import { Get } from './ui/screens/Get';
import { More } from './ui/screens/More';
import { Order } from './ui/screens/Order';
import { Search } from './ui/screens/Search';

function useTheme() {
  const theme = useStore((s) => s.settings.theme);
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: light)');
    const apply = () => {
      const t = theme === 'system' ? (mq.matches ? 'light' : 'dark') : theme;
      document.documentElement.dataset.theme = t;
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#0A0C24' : '#EDF0F8');
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
}

const TABS: [string, string, typeof Flame, string[]][] = [
  ['/', 'Find', SearchIcon, ['', 'get', 'order']],
  ['/domains', 'Names', Globe, ['domains', 'bring']],
  ['/burner', 'Burner', Flame, ['burner', 'backup']],
  ['/more', 'More', Menu, ['more']],
];

function Shell() {
  const route = useRoute();
  const account = useAccount();
  const purse = usePurse();
  const hasPin = useStore((s) => s.hasPin);
  const mode = useStore((s) => s.shop?.mode);
  const [first, second] = route.parts;

  let page;
  if (!account) page = <NoBurner />;
  else if (first === 'get' && second) page = <Get key={second} name={second} />;
  else if (first === 'order' && second) page = <Order key={second} id={second} />;
  else if (first === 'domains' && second) page = <Domain key={second} name={second} />;
  else if (first === 'domains') page = <Domains />;
  else if (first === 'bring') page = <Bring key={route.query.toString()} />;
  else if (first === 'burner') page = <Burner />;
  else if (first === 'backup') page = <Backup key={account.id} />;
  else if (first === 'more') page = <More />;
  else page = <Search />;

  return (
    <div className="app">
      {mode && mode !== 'live' ? (
        <div className="mode">{mode === 'demo' ? <span><b>Demo.</b> The coins and the registry are made up.</span> : <span><b>Sandbox.</b> Names registered here are not real.</span>}</div>
      ) : (
        <div className="mode hide" />
      )}
      <header className="topbar">
        <button className="btn quiet sm brand" style={{ paddingLeft: 4, gap: 10 }} onClick={() => go('/')} aria-label="DomainBoost">
          <img src="./brand/icon-128.png" width={28} height={28} alt="" />
          <span className="h2" style={{ color: 'var(--text)' }}>DomainBoost</span>
        </button>
        <span className="grow" />
        {account && (
          <button className="btn quiet sm" style={{ gap: 8 }} onClick={() => go('/burner')} aria-label={`Burner ${account.name}`}>
            <span className="num" style={{ color: 'var(--text)' }}>{purse.updatedAt ? formatCoin(purse.spendable, { max: 2 }) : '…'}</span> BSTY
            <Coin name={account.name} hue={account.hue} size={28} />
          </button>
        )}
        {hasPin && <button className="iconbtn" aria-label="Lock" onClick={lock}><Lock size={19} /></button>}
      </header>
      <nav className="tabbar" aria-label="Main">
        <div className="rail-brand"><img src="./brand/icon-128.png" alt="" /> <span>Domain<br />Boost</span></div>
        {TABS.map(([path, label, Icon, owns]) => (
          <button key={path} className="tab" aria-current={owns.includes(first ?? '') ? 'page' : undefined} onClick={() => go(path)}>
            <Icon size={22} />
            {label}
          </button>
        ))}
      </nav>
      <main className="main narrow">{page}</main>
    </div>
  );
}

function NoBurner() {
  return (
    <div className="empty" style={{ paddingTop: '14vh' }}>
      <h1 className="h1">No key here</h1>
      <p style={{ margin: '8px 0 20px' }}>Your names belong to a key. Make a new one, or bring yours in.</p>
      <div className="stack">
        <button className="btn primary" onClick={() => void createBurner()}><Flame size={18} /> Make a new key</button>
      </div>
    </div>
  );
}

export function App() {
  const phase = useStore((s) => s.phase);
  useTheme();
  return (
    <>
      {phase === 'loading' ? (
        <div className="lock-screen"><img src="./brand/icon-128.png" width={72} height={72} alt="DomainBoost" className="tick-in" /></div>
      ) : phase === 'locked' ? (
        <div className="lock-screen"><PinPad title="Enter your PIN" subtitle="DomainBoost is locked." onSubmit={(pin) => unlock(pin)} /></div>
      ) : (
        <Shell />
      )}
      <Toasts />
    </>
  );
}
