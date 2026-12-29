/**
 * Domain names as people type them. No network and no React: the browser and
 * the server read a name with the same code, so they can never disagree.
 */
export interface DomainName {
  /** "blockchainweek.com" */
  name: string;
  /** "blockchainweek" */
  label: string;
  /** "com", without the dot. */
  tld: string;
}

export interface ParsedName {
  label: string;
  /** The ending that was typed, or null when there was none. */
  tld: string | null;
  /** False: an ending was typed that this shop does not sell. */
  sold: boolean;
  /** Why this cannot be a domain, in words that can be shown as they are. */
  problem: string | null;
}

/** Why a label cannot be registered, or null. The rules every ending shares; a registry may be stricter. */
export function labelProblem(label: string): string | null {
  if (!label) return 'Type a name first.';
  if (/[^\x00-\x7f]/.test(label)) return 'Names with letters outside a to z are not supported here yet.';
  if (!/^[a-z0-9-]+$/.test(label)) return 'A name can have letters, numbers and hyphens.';
  if (label.length > 63) return 'That is too long. A name has at most 63 characters.';
  if (label.startsWith('-') || label.endsWith('-')) return 'A name cannot start or end with a hyphen.';
  if (label.slice(2, 4) === '--') return 'A name cannot have two hyphens in third and fourth place.';
  return null;
}

/**
 * Reads whatever was typed or pasted: "my shop", "myshop.com",
 * "https://www.myshop.com/about". `sold` are the endings this shop has.
 */
export function parseName(input: string, sold: string[]): ParsedName {
  let t = input.trim().toLowerCase();
  t = t.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#:].*$/, '');
  // Words become one name: that is what somebody typing "my coffee shop" means.
  t = t.replace(/\s+/g, '').replace(/^www\./, '').replace(/^\.+|\.+$/g, '');
  const dot = t.indexOf('.');
  if (dot < 0) return { label: t, tld: null, sold: true, problem: labelProblem(t) };
  // The longest ending we sell wins, so "uk.com" is never read as "com" with a dot in the name.
  const tld = [...sold].sort((a, b) => b.length - a.length).find((x) => t.endsWith('.' + x));
  if (tld) {
    // "blog.myshop.com" asks about myshop.com: a part in front of a domain is not something one buys.
    const label = t.slice(0, -tld.length - 1).split('.').pop() ?? '';
    return { label, tld, sold: true, problem: labelProblem(label) };
  }
  const label = t.slice(0, dot);
  return { label, tld: t.slice(dot + 1), sold: false, problem: labelProblem(label) };
}

/** A complete name with an ending we sell, or null. What the server accepts in an order. */
export function exactName(input: unknown, sold: string[]): DomainName | null {
  if (typeof input !== 'string' || input.length > 253 || input !== input.toLowerCase()) return null;
  const p = parseName(input, sold);
  if (p.problem || !p.sold || !p.tld) return null;
  const name = `${p.label}.${p.tld}`;
  return name === input ? { name, label: p.label, tld: p.tld } : null;
}

const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])$/;

/** Cleans a list of nameservers. Throws a message that can be shown as it is. */
export function cleanNameservers(list: unknown): string[] {
  if (!Array.isArray(list)) throw new Error('Nameservers are missing.');
  const out = list.map((x) => String(x).trim().toLowerCase().replace(/\.$/, '')).filter(Boolean);
  for (const h of out) if (!HOST.test(h)) throw new Error(`"${h.slice(0, 60)}" is not a nameserver. It looks like ns1.example.com.`);
  if (new Set(out).size !== out.length) throw new Error('Each nameserver can be listed once.');
  if (out.length < 2) throw new Error('Give at least two nameservers.');
  if (out.length > 13) throw new Error('At most 13 nameservers fit.');
  return out;
}
