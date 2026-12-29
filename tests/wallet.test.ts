import { describe, expect, it } from 'vitest';
import { addressesFor, parsePrivateKey, toWif, watchList } from '../src/core/keys';
import { buildPayment, spendableTotal, type Utxo } from '../src/core/tx';
import { makeBackup, MemoryKV, readBackup, Vault } from '../src/core/vault';
import { DemoChain } from '../server/demo/chain';
import { payToAccount } from '../server/payto';
import { burner, JANE, XPUB } from './helpers';

const SHOP = payToAccount(XPUB).addressFor(0);

function purse(values: number[], extra: Partial<Utxo> = {}) {
  const key = burner();
  const chain = new DemoChain({ blockSeconds: 1e9 });
  const address = addressesFor(key.pub, 'bsty').tr;
  const utxos = values.map((value): Utxo => ({ txid: chain.give(address, value), vout: 0, value, address, type: 'tr', confirmed: true, ...extra }));
  const pay = (amount: number | 'max', coins = utxos, feeRate = 1) => buildPayment({ key, utxos: coins, to: SHOP, amount, feeRate, getRawTx: async () => '' });
  const send = async (hex: string) => (await chain.fetch('https://x/api/v1/tx', { method: 'POST', body: JSON.stringify({ hex }) })).status;
  return { key, chain, address, utxos, pay, send };
}

describe('paying from the burner', () => {
  it('shows exactly what it signs', async () => {
    const p = purse([500_00000000]);
    const plan = await p.pay(467_00000000);
    expect(plan.outputs).toEqual([
      { address: SHOP, value: 467_00000000, role: 'recipient', mine: false },
      { address: p.address, value: 33_00000000 - plan.fee, role: 'change', mine: true },
    ]);
    expect(plan.feeRate).toBeGreaterThanOrEqual(1);
    expect(plan.fee).toBeLessThan(400);
    expect(await p.send(plan.hex)).toBe(200);
    expect(await p.send(plan.hex)).toBe(400);
  });
  it('gathers as many coins as it takes', async () => {
    const p = purse([200_00000000, 200_00000000, 100_00000000]);
    const plan = await p.pay(450_00000000);
    expect(plan.inputs).toHaveLength(3);
    expect(await p.send(plan.hex)).toBe(200);
  });
  it('never spends a coin that carries an inscription', async () => {
    const p = purse([10_000], { hold: 'inscription' });
    expect(spendableTotal(p.utxos)).toBe(0);
    await expect(p.pay(1000)).rejects.toThrow('no BSTY it can spend');
  });
  it('says so when there is not enough', async () => {
    await expect(purse([467_00000000]).pay(467_00000000)).rejects.toThrow('Not enough BSTY');
    await expect(purse([1_00000000]).pay(100)).rejects.toThrow('smallest amount');
  });
  it('empties the burner', async () => {
    const p = purse([5_00000000, 1_00000000]);
    const plan = await p.pay('max');
    expect(plan.outputs).toHaveLength(1);
    expect(plan.sent + plan.fee).toBe(6_00000000);
  });
  it('refuses an address of another chain', async () => {
    const p = purse([5_00000000]);
    await expect(buildPayment({ key: p.key, utxos: p.utxos, to: 'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr', amount: 1_00000000, feeRate: 1, getRawTx: async () => '' })).rejects.toThrow('not a GlobalBoost address');
  });
});

describe('the vault', () => {
  it('keeps the key and the details sealed', async () => {
    const kv = new MemoryKV();
    const v = await Vault.open({ kv, mirror: null });
    const { priv } = burner();
    await v.put('a', priv);
    await v.putData('contact', JANE);
    const stored = JSON.stringify([await kv.get('secret:a'), await kv.get('data:contact')]);
    expect(stored).not.toContain('Wharf');
    const again = await Vault.open({ kv, mirror: null });
    expect(await again.get('a')).toEqual(priv);
    expect(await again.getData('contact')).toEqual(JANE);
    await again.putData('contact', null);
    expect(await again.getData('contact')).toBeNull();
  });
  it('locks with a PIN', async () => {
    const kv = new MemoryKV();
    const v = await Vault.open({ kv, mirror: null });
    const { priv } = burner();
    await v.put('a', priv);
    await v.setPin('123456');
    const again = await Vault.open({ kv, mirror: null });
    expect(again.locked).toBe(true);
    await expect(again.get('a')).rejects.toThrow('Unlock');
    expect(await again.unlock('000000')).toBe(false);
    expect(await again.unlock('123456')).toBe(true);
    expect(await again.get('a')).toEqual(priv);
  });
  it('writes backups GlobalBoost Burner opens, and keys every GlobalBoost wallet imports', async () => {
    const { priv, pub } = burner();
    const file = await makeBackup([{ name: 'x', wif: toWif(priv), createdAt: 1 }], 'long enough');
    expect(file.format).toBe('globalboost-burner-backup');
    const [b] = await readBackup(JSON.parse(JSON.stringify(file)), 'long enough');
    expect(parsePrivateKey(b.wif)).toEqual(priv);
    await expect(readBackup(file, 'wrong pass')).rejects.toThrow('Wrong passphrase');
    expect(watchList(pub, 'bsty').map((w) => w.address.slice(0, 4))).toEqual(['gb1p', 'gb1q', expect.stringMatching(/^[XY]/)]);
  });
});
