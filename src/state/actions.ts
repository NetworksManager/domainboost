/**
 * Everything the interface can ask the app to do. This is the only module that
 * touches the vault. A private key is decrypted inside `withKey`, used for one
 * job (a payment, or proof of who is asking) and wiped from memory right after.
 */
import { broadcast, getCoins, getFeeRate, getRawTx } from '../chain/wallet';
import { shop, ShopError, type Sign } from '../chain/shop';
import type { DomainDetails, NewOrder, OrderView } from '../core/api';
import { signRequest } from '../core/auth';
import type { Contact } from '../core/contact';
import { randomBytes, wipe } from '../core/crypto';
import { bytesToHex, generatePrivateKey, hexToBytes, parsePrivateKey, publicKey, toWif, watchList } from '../core/keys';
import { burnerHue, burnerName } from '../core/names';
import { buildPayment, type KeyPair, type TxPlan } from '../core/tx';
import { makeBackup, readBackup, Vault, type BackupBurner, type BackupFile } from '../core/vault';
import { activeAccount, coinsOf, EMPTY_PURSE, flushSave, getState, loadPersisted, purseOf, setState, toast, uid, type Account, type Settings } from './store';

let vault: Vault;

/* ---------------- start-up ---------------- */

export async function boot(): Promise<void> {
  loadPersisted();
  vault = await Vault.open();
  const ids = new Set(await vault.ids());
  // A burner whose key is gone cannot sign: drop it from the list.
  setState({ accounts: getState().accounts.filter((a) => ids.has(a.id)), hasPin: vault.hasPin, protection: vault.protection });
  if (!vault.locked) await adoptOrphans();
  // First visit: a key is ready before anything is asked.
  if (getState().accounts.length === 0 && ids.size === 0) await createBurner({ quiet: true });
  const s = getState();
  setState({ activeId: activeAccount(s)?.id ?? s.accounts[0]?.id ?? null, phase: vault.locked ? 'locked' : 'ready', contact: vault.locked ? null : await vault.getData<Contact>('contact') });
  // Ask the browser not to evict this origin's storage under pressure: the key in it owns domains.
  void navigator.storage?.persist?.().catch(() => undefined);
}

/** Keys that exist in the vault without a list entry (state was cleared) get one again. */
async function adoptOrphans(): Promise<void> {
  const known = new Set(getState().accounts.map((a) => a.id));
  for (const id of await vault.ids()) {
    if (known.has(id)) continue;
    try {
      const priv = await vault.get(id);
      const account = describe(id, publicKey(priv));
      wipe(priv);
      setState((s) => ({ accounts: [...s.accounts, account] }));
    } catch {
      /* unreadable on this device: leave it in the vault */
    }
  }
}

const describe = (id: string, pub: Uint8Array, name?: string, createdAt = Date.now()): Account => ({ id, name: name?.trim() || burnerName(pub), hue: burnerHue(pub), pub: bytesToHex(pub), createdAt });

async function withKey<T>(accountId: string, fn: (key: KeyPair) => Promise<T> | T): Promise<T> {
  const account = getState().accounts.find((a) => a.id === accountId);
  if (!account) throw new Error('That burner is not in this browser.');
  const priv = await vault.get(accountId);
  try {
    return await fn({ priv, pub: hexToBytes(account.pub) });
  } finally {
    wipe(priv);
  }
}

export function requireActive(): Account {
  const a = activeAccount(getState());
  if (!a) throw new Error('Create a burner first.');
  return a;
}

/* ---------------- burners ---------------- */

async function addKey(priv: Uint8Array, name?: string, createdAt?: number): Promise<Account | null> {
  const pub = publicKey(priv);
  if (getState().accounts.some((a) => a.pub === bytesToHex(pub))) return null;
  const account = describe(uid(), pub, name, createdAt);
  await vault.put(account.id, priv);
  setState((s) => ({ accounts: [...s.accounts, account], activeId: s.activeId ?? account.id }));
  flushSave();
  return account;
}

export async function createBurner(opts: { quiet?: boolean } = {}): Promise<Account> {
  const priv = generatePrivateKey();
  const account = (await addKey(priv))!;
  wipe(priv);
  setState({ activeId: account.id });
  if (!opts.quiet) toast(`${account.name} is ready`, 'success');
  return account;
}

export async function importBurner(keyText: string): Promise<void> {
  const priv = parsePrivateKey(keyText);
  const account = await addKey(priv);
  wipe(priv);
  if (!account) return toast('That key is here already.');
  setState({ activeId: account.id });
  toast(`${account.name} is here`, 'success');
  void refreshPurse();
}

export function switchBurner(id: string): void {
  if (!getState().accounts.some((a) => a.id === id)) return;
  setState({ activeId: id });
  void refreshPurse();
}

/** The private key as WIF and hex, for the export screen. The caller shows it and forgets it. */
export const exportKey = (accountId: string): Promise<{ wif: string; hex: string }> => withKey(accountId, ({ priv }) => ({ wif: toWif(priv), hex: bytesToHex(priv) }));

export async function exportBackup(passphrase: string): Promise<BackupFile> {
  const burners: BackupBurner[] = [];
  for (const a of getState().accounts) burners.push(await withKey(a.id, ({ priv }) => ({ name: a.name, wif: toWif(priv), createdAt: a.createdAt })));
  const file = await makeBackup(burners, passphrase);
  markBackedUp();
  return file;
}
export function markBackedUp(ids = getState().accounts.map((a) => a.id)): void {
  setState((s) => ({ backedUp: { ...s.backedUp, ...Object.fromEntries(ids.map((id) => [id, Date.now()])) } }));
}

/** Restores burners from a backup of this app or of GlobalBoost Burner. Returns how many were new. */
export async function importBackup(file: unknown, passphrase: string): Promise<number> {
  let added = 0;
  for (const b of await readBackup(file, passphrase)) {
    const priv = parsePrivateKey(b.wif);
    const account = await addKey(priv, b.name, b.createdAt);
    wipe(priv);
    if (!account) continue;
    added++;
    markBackedUp([account.id]);
    // The one with domains is the one somebody restores for: show the last one that came in.
    setState({ activeId: account.id });
  }
  if (added) void refreshPurse();
  return added;
}

/* ---------------- PIN and settings ---------------- */

export async function setPin(pin: string | null): Promise<void> {
  await vault.setPin(pin);
  setState({ hasPin: vault.hasPin });
  toast(pin ? 'PIN is on. DomainBoost locks when idle.' : 'PIN removed', 'success');
}
export function lock(): void {
  if (!vault?.hasPin) return;
  vault.lock();
  setState({ phase: 'locked', contact: null });
}
export async function unlock(pin: string): Promise<boolean> {
  if (!(await vault.unlock(pin))) return false;
  await adoptOrphans();
  const contact = await vault.getData<Contact>('contact');
  setState((s) => ({ phase: 'ready', contact, activeId: s.activeId ?? s.accounts[0]?.id ?? null }));
  void refreshPurse();
  return true;
}
export const updateSettings = (patch: Partial<Settings>): void => setState((s) => ({ settings: { ...s.settings, ...patch } }));

/** Keeps the registrant details for next time, sealed in this browser. Null forgets them. */
export async function saveContact(contact: Contact | null): Promise<void> {
  setState({ contact });
  await vault.putData('contact', contact);
}

/* ---------------- the shop ---------------- */

export async function loadShop(): Promise<void> {
  try {
    const config = await shop.config();
    setState({ shop: config, shopError: null, clock: config.now - Math.floor(Date.now() / 1000) });
  } catch (e) {
    setState({ shopError: (e as Error).message });
  }
}

/** Signs requests with a burner's key, for this server and this moment only. */
const signerFor = (accountId: string): Sign => async (method, path, body) => {
  if (!getState().shop) await loadShop();
  const { shop: s, clock } = getState();
  if (!s) throw new ShopError('Could not reach DomainBoost. Check your connection.', 0);
  return withKey(accountId, ({ priv }) => signRequest(priv, { method, path, body, server: s.server, time: Math.floor(Date.now() / 1000) + clock, nonce: bytesToHex(randomBytes(16)) }));
};

/** Runs a signed request, and once more when the server says this device's clock is off. */
async function signed<T>(accountId: string, run: (sign: Sign) => Promise<T>): Promise<T> {
  try {
    return await run(signerFor(accountId));
  } catch (e) {
    if (!(e instanceof ShopError) || e.code !== 'clock' || !e.now) throw e;
    setState({ clock: e.now - Math.floor(Date.now() / 1000) });
    return run(signerFor(accountId));
  }
}

const keepOrder = (o: OrderView): OrderView => (setState((s) => ({ orders: { ...s.orders, [o.id]: o } })), o);

export const placeOrder = async (o: NewOrder): Promise<OrderView> => keepOrder(await signed(requireActive().id, (sign) => shop.place(o, sign)));
export const refreshOrder = async (id: string): Promise<OrderView> => keepOrder(await shop.order(id));
export const payForTest = async (id: string): Promise<OrderView> => keepOrder(await shop.testPayment(id));

/** Domains of every burner in this browser. */
export async function loadDomains(): Promise<void> {
  for (const a of getState().accounts) {
    const list = await signed(a.id, (sign) => shop.domains(sign));
    setState((s) => ({ domains: { ...s.domains, [a.id]: list } }));
  }
}
/** Which burner a domain belongs to, as far as this browser knows. */
export const ownerOf = (domain: string): string | null => Object.entries(getState().domains).find(([, list]) => list.some((d) => d.domain === domain && d.state === 'done'))?.[0] ?? getState().activeId;
export const loadDomain = (name: string): Promise<DomainDetails> => signed(ownerOf(name) ?? requireActive().id, (sign) => shop.domain(name, sign));
export const changeNameservers = (name: string, list: string[]): Promise<{ nameservers: string[] }> => signed(ownerOf(name) ?? requireActive().id, (sign) => shop.setNameservers(name, list, sign));

/* ---------------- the purse ---------------- */

const running = new Map<string, Promise<void>>();

/** Loads what the active burner holds. Safe to call often. */
export function refreshPurse(): Promise<void> {
  const account = activeAccount(getState());
  if (!account || getState().phase !== 'ready') return Promise.resolve();
  const busy = running.get(account.id);
  if (busy) return busy;
  const job = (async () => {
    const before = purseOf(getState(), account.id);
    try {
      const [coins, feeRate] = await Promise.all([getCoins(watchList(hexToBytes(account.pub), 'bsty')), getFeeRate().catch(() => before.feeRate)]);
      const have = new Set(coins.utxos.map((u) => `${u.txid}:${u.vout}`));
      setState((s) => ({
        purses: { ...s.purses, [account.id]: { ...coins, feeRate, updatedAt: Date.now(), error: null } },
        // The server lists coins in blocks. Once a payment's coins are gone from that list, it is in one.
        pending: s.pending.filter((p) => p.accountId !== account.id || (p.spent.some((k) => have.has(k)) && Date.now() - p.at < 3 * 86_400_000)),
      }));
    } catch (e) {
      setState((s) => ({ purses: { ...s.purses, [account.id]: { ...(s.purses[account.id] ?? EMPTY_PURSE), error: (e as Error).message } } }));
    }
  })().finally(() => running.delete(account.id));
  running.set(account.id, job);
  return job;
}

/** Builds and signs a payment. Nothing is sent: the plan is what the preview shows. */
export async function planPayment(to: string, amount: number | 'max'): Promise<TxPlan> {
  const account = requireActive();
  if (Date.now() - purseOf(getState()).updatedAt > 60_000) await refreshPurse();
  const s = getState();
  return withKey(account.id, (key) => buildPayment({ key, utxos: coinsOf(s, account.id), to: to.trim(), amount, feeRate: purseOf(s, account.id).feeRate, getRawTx }));
}

/** Sends exactly the transaction that was previewed. */
export async function sendPlan(plan: TxPlan, orderId?: string): Promise<string> {
  const account = requireActive();
  const txid = await broadcast(plan.hex);
  const mine = new Map(watchList(hexToBytes(account.pub), 'bsty').map((w) => [w.address, w.type]));
  setState((s) => ({
    pending: [
      ...s.pending,
      {
        accountId: account.id,
        txid,
        at: Date.now(),
        spent: plan.inputs.map((i) => `${i.txid}:${i.vout}`),
        change: plan.outputs.flatMap((o, vout) => (o.mine ? [{ txid, vout, value: o.value, address: o.address, type: mine.get(o.address)!, confirmed: false }] : [])),
      },
    ],
    paid: orderId ? { ...s.paid, [orderId]: txid } : s.paid,
  }));
  flushSave();
  return txid;
}
