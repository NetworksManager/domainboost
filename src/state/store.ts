/**
 * App state: one plain object, a subscribe function and a React hook, the same
 * pattern as GlobalBoost Burner. Private keys are never part of it. They stay
 * in the vault and are only decrypted for the moment a signature is made (see
 * actions.ts). Registrant details are kept sealed in the vault too, and are
 * here in memory only.
 */
import { useSyncExternalStore } from 'react';
import type { OrderView, OwnedDomain, ShopConfig } from '../core/api';
import type { Contact } from '../core/contact';
import type { Utxo } from '../core/tx';

export interface Account {
  id: string;
  name: string;
  /** 0-359, colors the burner's coin. */
  hue: number;
  /** Compressed public key, hex. */
  pub: string;
  createdAt: number;
}

export interface Settings {
  theme: 'dark' | 'light' | 'system';
  haptics: boolean;
  /** Minutes of inactivity before a PIN-protected wallet locks. 0: never. */
  autoLockMin: number;
}

export interface Purse {
  utxos: Utxo[];
  incoming: number;
  feeRate: number;
  /** ms of the last successful refresh. 0: never loaded. */
  updatedAt: number;
  error: string | null;
}
export const EMPTY_PURSE: Purse = { utxos: [], incoming: 0, feeRate: 1, updatedAt: 0, error: null };

/** A payment this wallet sent that is not in a block yet. */
export interface Pending {
  accountId: string;
  txid: string;
  /** ms */
  at: number;
  /** Outpoints it spends ("txid:vout"). */
  spent: string[];
  /** Change that pays back to the burner, spendable right away. */
  change: Utxo[];
}

export interface Toast {
  id: string;
  kind: 'info' | 'success' | 'error';
  text: string;
}

export interface State {
  phase: 'loading' | 'locked' | 'ready';
  accounts: Account[];
  activeId: string | null;
  settings: Settings;
  purses: Record<string, Purse>;
  pending: Pending[];
  /** What the server says about itself. Null until it answered. */
  shop: ShopConfig | null;
  shopError: string | null;
  /** Server time minus this device's, in seconds. */
  clock: number;
  contact: Contact | null;
  orders: Record<string, OrderView>;
  /** Payments made from here, by order, so a page that is opened again knows. */
  paid: Record<string, string>;
  domains: Record<string, OwnedDomain[]>;
  toasts: Toast[];
  hasPin: boolean;
  protection: 'device-key' | 'basic';
  /** ms of the last backup, by burner. The key is the only proof of ownership, so the app keeps asking. */
  backedUp: Record<string, number>;
}

const DEFAULT_SETTINGS: Settings = { theme: 'dark', haptics: true, autoLockMin: 5 };
const STATE_KEY = 'dbo:state';

let state: State = {
  phase: 'loading',
  accounts: [],
  activeId: null,
  settings: DEFAULT_SETTINGS,
  purses: {},
  pending: [],
  shop: null,
  shopError: null,
  clock: 0,
  contact: null,
  orders: {},
  paid: {},
  domains: {},
  toasts: [],
  hasPin: false,
  protection: 'device-key',
  backedUp: {},
};

const listeners = new Set<() => void>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

export const getState = (): State => state;

export function setState(patch: Partial<State> | ((s: State) => Partial<State>)): void {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  listeners.forEach((l) => l());
  if (!saveTimer) saveTimer = setTimeout(save, 250);
}

export function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Subscribes a component to a slice of the state. Keep selectors cheap and stable. */
export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

export const activeAccount = (s: State): Account | null => s.accounts.find((a) => a.id === s.activeId) ?? null;
export const purseOf = (s: State, id: string | null = s.activeId): Purse => (id && s.purses[id]) || EMPTY_PURSE;

/** Coins of a burner, with its own unconfirmed payments already applied. */
export function coinsOf(s: State, id: string | null = s.activeId): Utxo[] {
  const base = purseOf(s, id).utxos;
  const mine = s.pending.filter((p) => p.accountId === id);
  if (!mine.length) return base;
  const spent = new Set(mine.flatMap((p) => p.spent));
  const key = (u: Utxo) => `${u.txid}:${u.vout}`;
  const have = new Set(base.map(key));
  return [...base, ...mine.flatMap((p) => p.change).filter((c) => !have.has(key(c)))].filter((u) => !spent.has(key(u)));
}

/* ---------------- persistence ---------------- */

function ls(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function save(): void {
  saveTimer = null;
  if (state.phase === 'loading') return;
  const { accounts, activeId, settings, purses, pending, paid, domains, backedUp } = state;
  try {
    ls()?.setItem(STATE_KEY, JSON.stringify({ accounts, activeId, settings, purses, pending, paid, domains, backedUp }));
  } catch {
    /* storage full or blocked: the vault is separate, so nothing critical is lost */
  }
}
export function flushSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  save();
}

export function loadPersisted(): void {
  try {
    const p = JSON.parse(ls()?.getItem(STATE_KEY) ?? '{}') as Partial<State>;
    state = {
      ...state,
      accounts: p.accounts ?? [],
      activeId: p.activeId ?? null,
      settings: { ...DEFAULT_SETTINGS, ...p.settings },
      purses: p.purses ?? {},
      pending: p.pending ?? [],
      paid: p.paid ?? {},
      domains: p.domains ?? {},
      backedUp: p.backedUp ?? {},
    };
  } catch {
    /* start clean */
  }
}

/* ---------------- small shared helpers ---------------- */

export function uid(): string {
  const b = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(b, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 14);
}

export function toast(text: string, kind: Toast['kind'] = 'info'): void {
  const t: Toast = { id: uid(), kind, text };
  setState((s) => ({ toasts: [...s.toasts.slice(-2), t] }));
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((x) => x.id !== t.id) })), kind === 'error' ? 6500 : 3600);
}
