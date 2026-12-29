/**
 * Reading Domainbox's WSDL. It is asked for once, for three things:
 *
 * 1. The address to post to and the namespace, instead of guessing them.
 * 2. Which elements a command knows. Domainbox runs on .NET, whose SOAP reader
 *    SILENTLY SKIPS an element it does not know. A misspelled field would be
 *    dropped without a word.
 * 3. Whether `validateOnly` exists over SOAP. This one is about money: sent to
 *    a server that does not know it, a "dry run" of RegisterDomain would skip
 *    the option and register the domain for real. So a dry run is only ever
 *    sent when the WSDL says the option is there (see client.ts).
 */
import { XMLParser } from 'fast-xml-parser';
import { asList } from './xml';

interface TypeDef {
  base: string | null;
  /** Element name to type name. */
  fields: Map<string, string>;
}

export interface Service {
  endpoint: string;
  namespace: string;
  /** False: the WSDL could not be read, and these are the documented defaults. */
  known: boolean;
  types: Map<string, TypeDef>;
  /** Command name to the type of its CommandParameters. */
  commands: Map<string, string>;
}

type El = Record<string, unknown>;
const local = (t: unknown) => String(t ?? '').split(':').pop() ?? '';

export function readWsdl(xml: string, base: string): Service {
  const doc = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true }).parse(xml) as { definitions?: El };
  const def = doc.definitions;
  if (!def) throw new Error('That is not a WSDL.');
  const namespace = String(def['@targetNamespace'] ?? '');
  const types = new Map<string, TypeDef>();
  const commands = new Map<string, string>();

  const fieldsOf = (holder: El | undefined): Map<string, string> => {
    const out = new Map<string, string>();
    for (const seq of asList(holder?.sequence) as El[]) for (const e of asList(seq.element) as El[]) out.set(String(e['@name']), local(e['@type']));
    return out;
  };
  for (const schema of asList((def.types as El | undefined)?.schema) as El[]) {
    for (const t of asList(schema.complexType) as El[]) {
      const ext = (t.complexContent as El | undefined)?.extension as El | undefined;
      types.set(String(t['@name']), { base: ext ? local(ext['@base']) : null, fields: fieldsOf(ext ?? t) });
    }
    for (const e of asList(schema.element) as El[]) {
      const params = fieldsOf(e.complexType as El | undefined).get('CommandParameters');
      if (params) commands.set(String(e['@name']), params);
    }
  }

  // The address in the document must be on the host we asked. A sandbox must never be talked into posting to live.
  const home = new URL(base);
  let endpoint = new URL('/DomainboxAPI.asmx', home).href;
  for (const s of asList(def.service) as El[])
    for (const p of asList(s.port) as El[]) {
      const at = String((p.address as El | undefined)?.['@location'] ?? '');
      if (at && URL.canParse(at) && new URL(at).host === home.host) endpoint = new URL(new URL(at).pathname, home).href;
    }
  if (!namespace || commands.size === 0) throw new Error('That WSDL describes no commands.');
  return { endpoint, namespace, known: true, types, commands };
}

/** What the documentation says, for when the WSDL cannot be read. */
export function documentedService(base: string): Service {
  return { endpoint: new URL('/DomainboxAPI.asmx', base).href, namespace: 'https://live.domainbox.net/', known: false, types: new Map(), commands: new Map() };
}

function fieldType(s: Service, type: string, field: string): string | null {
  for (let t: string | null = type, n = 0; t && n < 8; n++) {
    const d: TypeDef | undefined = s.types.get(t);
    if (!d) return null;
    const hit = d.fields.get(field);
    if (hit !== undefined) return hit;
    t = d.base;
  }
  return null;
}

/** Paths in `params` that the server would skip without saying so. Empty when all is well, or when the WSDL is not known. */
export function unknownElements(s: Service, command: string, params: object): string[] {
  const type = s.commands.get(command);
  if (!s.known) return [];
  if (!type) return [command];
  const out: string[] = [];
  const walk = (value: unknown, t: string, path: string) => {
    if (Array.isArray(value)) return value.forEach((v) => walk(v, t, path));
    if (!value || typeof value !== 'object') return;
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || v === null) continue;
      const ft = fieldType(s, t, k);
      if (ft === null) out.push(path + k);
      else walk(v, ft, `${path}${k}.`);
    }
  };
  walk(params, type, '');
  return out;
}

/**
 * How `validateOnly` is written for a command, or null when the service does not
 * offer it. The option is a list, and .NET names a list's items after their
 * type, so that name is taken from the WSDL too.
 */
export function dryRunOption(s: Service, command: string): { Options: Record<string, string[]> } | null {
  const type = s.known ? s.commands.get(command) : undefined;
  if (!type) return null;
  const options = fieldType(s, type, 'CommandOptions');
  const list = options ? fieldType(s, options, 'Options') : null;
  const item = list ? [...(s.types.get(list)?.fields.keys() ?? [])][0] : undefined;
  return item ? { Options: { [item]: ['validateOnly'] } } : null;
}
