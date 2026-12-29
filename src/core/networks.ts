/**
 * GlobalBoost, the one chain DomainBoost pays on. The shape is the burner
 * wallet's (which has more chains), so modules can move between the two.
 *
 * Values mirror GlobalBoost Core 25.x (src/kernel/chainparams.cpp).
 */
import type { BTC_NETWORK } from '@scure/btc-signer/utils.js';

export type ChainId = 'bsty';
export type UtxoChainId = ChainId;
export type AddrType = 'tr' | 'wpkh' | 'pkh';

export interface ChainDef {
  id: ChainId;
  name: string;
  ticker: string;
  /** Name of the smallest unit: 1 BSTY = 100,000,000 boosts. */
  unit: string;
  units: string;
  net: BTC_NETWORK;
  /** Scheme of payment links (BIP21). */
  uriScheme: string;
  /** WIF version bytes written by old wallets. Read on import, never written. */
  legacyWif: number[];
  /** Lowest fee rate the network relays, in boosts per virtual byte. */
  minFeeRate: number;
  /** Address types. The first one is the default: receiving, change and what the interface shows. */
  types: AddrType[];
}

export const CHAINS: Record<ChainId, ChainDef> = {
  bsty: {
    id: 'bsty',
    name: 'GlobalBoost',
    ticker: 'BSTY',
    unit: 'boost',
    units: 'boosts',
    net: { bech32: 'gb', pubKeyHash: 77, scriptHash: 139, wif: 0x80 },
    uriScheme: 'globalboost',
    legacyWif: [0xd0, 0xcd], // GlobalBoost-Y 0.16 / 0.17
    minFeeRate: 1,
    types: ['tr', 'wpkh', 'pkh'],
  },
};

export const CHAIN_IDS: ChainId[] = ['bsty'];
export const UNITS_PER_COIN = 100_000_000;

export const ADDR_TYPE_LABEL: Record<AddrType, string> = { tr: 'Taproot', wpkh: 'SegWit', pkh: 'Legacy' };

/** Smallest output the network relays for each script type (Core's dust rule at 3 units/vB). */
export function dustLimit(type: AddrType | 'sh' | 'wsh' | 'unknown', _chain?: ChainId): number {
  switch (type) {
    case 'tr':
    case 'wsh':
      return 330;
    case 'wpkh':
      return 294;
    case 'sh':
      return 540;
    default:
      return 546;
  }
}
