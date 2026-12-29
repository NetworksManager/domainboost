import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/app.css';
import { App } from './App';
import { boot } from './state/actions';
import { setState, toast } from './state/store';
import { startSync } from './state/sync';

/**
 * Without HTTPS the browser withholds WebCrypto, which keeps the key safe and
 * signs. Local development hosts count as secure and are left alone.
 */
if (!window.isSecureContext && location.protocol === 'http:') location.replace(`https://${location.host}${location.pathname}${location.search}${location.hash}`);
else {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  boot()
    .then(startSync)
    .catch((e: Error) => {
      setState({ phase: 'ready' });
      toast(`DomainBoost could not start: ${e.message}`, 'error');
    });
}
