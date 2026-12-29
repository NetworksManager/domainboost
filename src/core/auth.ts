/**
 * Proving who is asking, without accounts. Every request about somebody's
 * domains is signed with the burner's key (BIP340, the signature Taproot uses).
 * The server knows the public key an order was placed with, and only that key
 * may see or change the domain.
 *
 * The signature covers the method, the path, the body, the time, a number used
 * once, and which server it is for, under its own tag. It can never double as a
 * signature over a transaction, be replayed, or be passed on to another server.
 */
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hex, utf8 } from '@scure/base';

const TAG = 'DomainBoost/request v1';
export const AUTH_SCHEME = 'DomainBoost';
/** How far a client's clock may be off, in seconds. */
export const AUTH_WINDOW = 300;

export interface SignedParts {
  method: string;
  /** Path with its query, as the server sees it. */
  path: string;
  body: string;
  /** Unix seconds. */
  time: number;
  nonce: string;
  /** Which server this is for (from /api/config). */
  server: string;
}

function digest(p: SignedParts): Uint8Array {
  const lines = [p.server, p.method.toUpperCase(), p.path, hex.encode(sha256(utf8.decode(p.body))), String(p.time), p.nonce].join('\n');
  return schnorr.utils.taggedHash(TAG, utf8.decode(lines));
}

/** The Authorization header for a request. */
export function signRequest(priv: Uint8Array, p: SignedParts): string {
  return `${AUTH_SCHEME} ${hex.encode(schnorr.getPublicKey(priv))}.${p.time}.${p.nonce}.${hex.encode(schnorr.sign(digest(p), priv))}`;
}

export interface Signer {
  /** The burner's public key, x coordinate only (32 bytes, hex). This is how the server knows an owner. */
  owner: string;
  time: number;
  nonce: string;
}

/** Who signed a request, or null when the header is missing, malformed or false. The caller checks time and nonce. */
export function readSignature(header: string | undefined, p: Omit<SignedParts, 'time' | 'nonce'>): Signer | null {
  const m = /^DomainBoost ([0-9a-f]{64})\.(\d{10})\.([0-9a-f]{32})\.([0-9a-f]{128})$/.exec(header ?? '');
  if (!m) return null;
  const [, owner, t, nonce, sig] = m;
  const time = Number(t);
  try {
    return schnorr.verify(hex.decode(sig), digest({ ...p, time, nonce }), hex.decode(owner)) ? { owner, time, nonce } : null;
  } catch {
    return null;
  }
}
