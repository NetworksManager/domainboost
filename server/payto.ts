/**
 * Where buyers pay. The server never has a key that can spend: it is given a
 * public account key and works out one fresh address per order from it, or it
 * is given one plain address and tells orders apart by the amount.
 */
import { HDKey } from '@scure/bip32';
import * as btc from '@scure/btc-signer';
import { base58, createBase58check } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { parseAddress } from '../src/core/keys';
import { CHAINS } from '../src/core/networks';
import { ConfigError } from './config';

const net = CHAINS.bsty.net;

export interface PayTo {
  /** The address of order number `index`. */
  addressFor(index: number): string;
  /** All orders share one address, so amounts must differ. */
  shared: boolean;
}

function readKey(text: string): HDKey {
  const raw = createBase58check(sha256).decode(text);
  const version = new DataView(raw.buffer, raw.byteOffset).getUint32(0);
  // The byte in front of the key tells private (0) from public (2 or 3), whatever the prefix looks like.
  if (raw.length !== 78) throw new Error('length');
  if (raw[45] === 0) throw new ConfigError(['BSTY_XPUB is a PRIVATE key. Take it out of the settings at once, and give the public one (xpub). The server must never be able to spend.']);
  return HDKey.fromExtendedKey(text, { public: version, private: 0 });
}

/**
 * Accepts what GlobalBoost Core's `listdescriptors` prints, for example
 * tr([d34db33f/86h/0h/0h]xpub6.../0/*)#checksum or wpkh(xpub6.../0/*), or a bare
 * xpub, which is read as Taproot with /0/* behind it.
 */
export function payToAccount(text: string): PayTo {
  const m = /^(?:(tr|wpkh)\()?(?:\[[0-9a-fA-F]{8}[0-9h'/]*\])?([1-9A-HJ-NP-Za-km-z]{100,120})((?:\/\d+)*)(\/\*)?\)?(?:#[a-z0-9]{8})?$/.exec(text.trim());
  if (!m) throw new ConfigError(['BSTY_XPUB is not an xpub or a tr(...) or wpkh(...) descriptor.']);
  const [, kind = 'tr', key, path, star] = m;
  let branch: HDKey;
  try {
    base58.decode(key);
    branch = readKey(key);
    for (const n of path ? path.slice(1).split('/') : star ? [] : ['0']) branch = branch.deriveChild(Number(n));
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    throw new ConfigError(['BSTY_XPUB is damaged: its checksum does not match.']);
  }
  return {
    shared: false,
    addressFor(index) {
      const pub = branch.deriveChild(index).publicKey!;
      return kind === 'wpkh' ? btc.p2wpkh(pub, net).address! : btc.p2tr(pub.slice(1), undefined, net).address!;
    },
  };
}

export function payToAddress(address: string): PayTo {
  if (!parseAddress(address, 'bsty')) throw new ConfigError(['BSTY_ADDRESS is not a GlobalBoost address.']);
  return { shared: true, addressFor: () => address };
}
