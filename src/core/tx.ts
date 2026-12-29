/**
 * Building and signing payments, entirely in the browser. This is the payment
 * half of GlobalBoost Burner's tx.ts, for one chain.
 *
 * buildPayment returns a TxPlan: the fully signed transaction together with a
 * plain description of what it does (inputs, outputs, fee). The interface shows
 * the plan as the preview, and the hex in the plan is exactly what gets
 * broadcast when the person holds the button. Nothing is re-built in between.
 *
 * Ordinals safety: a coin that carries an inscription is held back and never
 * spent as money. To move one, open the same key in GlobalBoost Burner.
 */
import * as btc from '@scure/btc-signer';
import { hex } from '@scure/base';
import { formatCoin } from './format';
import { defaultAddress, parseAddress, watchList } from './keys';
import { CHAINS, dustLimit, type AddrType } from './networks';

export interface Utxo {
  txid: string;
  vout: number;
  value: number;
  address: string;
  type: AddrType;
  confirmed: boolean;
  /** Why this coin is not spent as money. Undefined: free to spend. */
  hold?: 'inscription' | 'immature';
}

export interface KeyPair {
  priv: Uint8Array;
  pub: Uint8Array;
}

export interface PlanInput {
  txid: string;
  vout: number;
  value: number;
  address: string;
  type: AddrType;
}

export interface PlanOutput {
  address: string;
  value: number;
  role: 'recipient' | 'change';
  /** True when the output pays back to this burner. */
  mine: boolean;
}

export interface TxPlan {
  inputs: PlanInput[];
  outputs: PlanOutput[];
  fee: number;
  feeRate: number;
  vsize: number;
  txid: string;
  hex: string;
  /** Value that leaves the burner to other addresses, without the fee. */
  sent: number;
  /** Plain-language notes shown in the preview. */
  warnings: string[];
}

export class TxError extends Error {
  constructor(
    message: string,
    public code: 'funds' | 'address' | 'amount' | 'fee' | 'state' = 'state',
  ) {
    super(message);
  }
}

interface DraftOutput {
  address: string;
  value: number;
  role: PlanOutput['role'];
}

const { net, ticker, units, unit, minFeeRate } = CHAINS.bsty;
const RBF_SEQUENCE = 0xfffffffd;
const sum = (xs: { value: number }[]) => xs.reduce((n, x) => n + x.value, 0);

/** Coins that can pay for things: settled ones first, then the largest. */
export function moneyCoins(utxos: Utxo[]): Utxo[] {
  return utxos.filter((u) => !u.hold).sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || b.value - a.value);
}

export function spendableTotal(utxos: Utxo[]): number {
  return sum(moneyCoins(utxos));
}

/* ---------------- low level: assemble and sign ---------------- */

function signTx(key: KeyPair, inputs: Utxo[], outputs: DraftOutput[], raw: Map<string, string>): btc.Transaction {
  const xonly = key.pub.slice(1);
  const taproot = btc.p2tr(xonly, undefined, net).script;
  const segwit = btc.p2wpkh(key.pub, net).script;
  const tx = new btc.Transaction();
  for (const u of inputs) {
    const base = { txid: u.txid, index: u.vout, sequence: RBF_SEQUENCE };
    const amount = BigInt(u.value);
    if (u.type === 'tr') tx.addInput({ ...base, witnessUtxo: { script: taproot, amount }, tapInternalKey: xonly });
    else if (u.type === 'wpkh') tx.addInput({ ...base, witnessUtxo: { script: segwit, amount } });
    else {
      // Legacy inputs are signed over the whole previous transaction.
      const prev = raw.get(u.txid);
      if (!prev) throw new TxError('A previous transaction could not be loaded. Try again.');
      tx.addInput({ ...base, nonWitnessUtxo: hex.decode(prev) });
    }
  }
  for (const o of outputs) tx.addOutputAddress(o.address, BigInt(o.value), net);
  tx.sign(key.priv);
  tx.finalize();
  return tx;
}

/** ECDSA signatures vary by a byte. Counting it for every such input keeps the rate at or above target. */
const cushion = (inputs: Utxo[]) => inputs.reduce((n, u) => n + (u.type === 'pkh' ? 1 : u.type === 'wpkh' ? 0.25 : 0), 0);
const feeFor = (tx: btc.Transaction, feeRate: number, inputs: Utxo[]) => Math.ceil((tx.vsize + cushion(inputs)) * feeRate);

function toPlan(key: KeyPair, inputs: Utxo[], outputs: DraftOutput[], tx: btc.Transaction, feeRate: number, warnings: string[]): TxPlan {
  const mine = new Set(watchList(key.pub, 'bsty').map((w) => w.address));
  const fee = Number(tx.fee);
  if (fee !== sum(inputs) - sum(outputs)) throw new TxError('Internal check failed: the fee does not add up. Nothing was sent.');
  if (fee / tx.vsize > Math.max(2000, feeRate * 20)) throw new TxError('Internal check failed: the fee is far too high. Nothing was sent.', 'fee');
  const planOutputs = outputs.map((o) => ({ ...o, mine: mine.has(o.address) }));
  return {
    inputs: inputs.map(({ txid, vout, value, address, type }) => ({ txid, vout, value, address, type })),
    outputs: planOutputs,
    fee,
    feeRate: fee / tx.vsize,
    vsize: tx.vsize,
    txid: tx.id,
    hex: tx.hex,
    sent: sum(planOutputs.filter((o) => !o.mine)),
    warnings,
  };
}

/* ---------------- payments ---------------- */

export interface PaymentRequest {
  key: KeyPair;
  utxos: Utxo[];
  to: string;
  /** Boosts to send, or 'max' to empty the burner. */
  amount: number | 'max';
  feeRate: number;
  getRawTx: (txid: string) => Promise<string>;
}

export async function buildPayment(p: PaymentRequest): Promise<TxPlan> {
  if (!Number.isFinite(p.feeRate) || p.feeRate < minFeeRate) throw new TxError(`The fee rate must be at least ${minFeeRate} ${unit}/vB.`, 'fee');
  if (p.feeRate > 5000) throw new TxError('That fee rate is far too high.', 'fee');
  const dest = parseAddress(p.to, 'bsty');
  if (!dest) throw new TxError('That is not a GlobalBoost address.', 'address');

  const coins = moneyCoins(p.utxos);
  const total = sum(coins);
  if (total === 0) throw new TxError(`This burner has no ${ticker} it can spend yet.`, 'funds');
  const change = defaultAddress(p.key.pub, 'bsty').address;
  const raw = new Map<string, string>();
  const load = async (inputs: Utxo[]) => {
    for (const u of inputs) if (u.type === 'pkh' && !raw.has(u.txid)) raw.set(u.txid, await p.getRawTx(u.txid));
  };

  if (p.amount === 'max') {
    await load(coins);
    const probe = signTx(p.key, coins, [{ address: p.to, value: total, role: 'recipient' }], raw);
    const value = total - feeFor(probe, p.feeRate, coins);
    if (value < dustLimit(dest.type)) throw new TxError('The balance is too small to cover the network fee.', 'funds');
    const outputs: DraftOutput[] = [{ address: p.to, value, role: 'recipient' }];
    return toPlan(p.key, coins, outputs, signTx(p.key, coins, outputs, raw), p.feeRate, []);
  }

  if (!Number.isSafeInteger(p.amount) || p.amount <= 0) throw new TxError('Enter an amount.', 'amount');
  if (p.amount < dustLimit(dest.type)) throw new TxError(`The smallest amount the network accepts is ${dustLimit(dest.type)} ${units}.`, 'amount');
  const pay: DraftOutput = { address: p.to, value: p.amount, role: 'recipient' };
  const changeDust = dustLimit('tr');

  // Add coins, largest first, until the payment and its fee are covered.
  for (let n = 1; n <= coins.length; n++) {
    const inputs = coins.slice(0, n);
    const left = sum(inputs) - p.amount;
    if (left < 0) continue;
    await load(inputs);
    const warnings = inputs.some((u) => !u.confirmed) ? ['This spends change from a payment that is still confirming.'] : [];
    if (left >= changeDust) {
      const probe = signTx(p.key, inputs, [pay, { address: change, value: changeDust, role: 'change' }], raw);
      const back = left - feeFor(probe, p.feeRate, inputs);
      if (back >= changeDust) {
        const outputs: DraftOutput[] = [pay, { address: change, value: back, role: 'change' }];
        return toPlan(p.key, inputs, outputs, signTx(p.key, inputs, outputs, raw), p.feeRate, warnings);
      }
    }
    // What is left over is smaller than a coin the network would relay: it goes to the fee.
    const bare = signTx(p.key, inputs, [pay], raw);
    if (left >= feeFor(bare, p.feeRate, inputs)) return toPlan(p.key, inputs, [pay], bare, p.feeRate, warnings);
  }
  throw new TxError(`Not enough ${ticker}. This burner can spend ${formatCoin(total)} ${ticker}, and the network fee comes out of that.`, 'funds');
}
