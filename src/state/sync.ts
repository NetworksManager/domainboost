/** Keeps things fresh while the page is visible, and locks a PIN-protected app after a period without input. */
import { loadShop, lock, refreshPurse } from './actions';
import { getState } from './store';

const POLL_MS = 30_000;
let started = false;

export function startSync(): void {
  if (started) return;
  started = true;
  let lastInput = Date.now();
  let shopAt = 0;
  const tick = () => {
    if (document.visibilityState !== 'visible' || getState().phase !== 'ready') return;
    void refreshPurse();
    // Prices follow the BSTY rate, so the shelf is read again every few minutes.
    if (!getState().shop || Date.now() - shopAt > 4 * 60_000) {
      shopAt = Date.now();
      void loadShop();
    }
  };
  setInterval(tick, POLL_MS);
  document.addEventListener('visibilitychange', tick);
  window.addEventListener('online', tick);
  for (const ev of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(ev, () => (lastInput = Date.now()), { passive: true });
  setInterval(() => {
    const { phase, hasPin, settings } = getState();
    if (phase === 'ready' && hasPin && settings.autoLockMin > 0 && Date.now() - lastInput > settings.autoLockMin * 60_000) lock();
  }, 10_000);
  tick();
}
