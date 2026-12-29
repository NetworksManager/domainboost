/** The little XML that SOAP needs: writing an envelope and reading one back. */
import { XMLParser } from 'fast-xml-parser';

export type XmlValue = string | number | boolean | null | undefined | XmlNode | XmlValue[];
export interface XmlNode {
  [tag: string]: XmlValue;
}

const escape = (s: string) =>
  s
    // Characters XML 1.0 has no way to write are dropped.
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Elements in the order they are given. A list repeats its element. Null and undefined are left out. */
export function toXml(node: XmlNode): string {
  let out = '';
  for (const [tag, value] of Object.entries(node)) {
    for (const v of Array.isArray(value) ? value : [value]) {
      if (v === null || v === undefined) continue;
      out += `<${tag}>${typeof v === 'object' && !Array.isArray(v) ? toXml(v) : escape(String(v))}</${tag}>`;
    }
  }
  return out;
}

const SOAP12 = 'http://www.w3.org/2003/05/soap-envelope';

export function envelope(body: string): string {
  return `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="${SOAP12}"><soap12:Body>${body}</soap12:Body></soap12:Envelope>`;
}

const reader = new XMLParser({ ignoreAttributes: true, removeNSPrefix: true, parseTagValue: false, trimValues: true });

/** What is inside the Body of an envelope, without namespaces. Throws when it is not one, or when it is a fault. */
export function readEnvelope(xml: string): Record<string, unknown> {
  const doc = reader.parse(xml) as { Envelope?: { Body?: Record<string, unknown> } };
  const body = doc.Envelope?.Body;
  if (!body || typeof body !== 'object') throw new Error('The answer is not a SOAP message.');
  const fault = body.Fault as { Reason?: { Text?: unknown }; faultstring?: unknown } | undefined;
  if (fault) throw new Error(`SOAP fault: ${String(fault.Reason?.Text ?? fault.faultstring ?? 'no reason given').slice(0, 300)}`);
  return body;
}

export const asList = (v: unknown): unknown[] => (v === undefined || v === null || v === '' ? [] : Array.isArray(v) ? v : [v]);
export const asText = (v: unknown): string => (v === undefined || v === null || typeof v === 'object' ? '' : String(v));
export const asNumber = (v: unknown, fallback = -1): number => (/^-?\d+$/.test(asText(v)) ? Number(asText(v)) : fallback);
export const asNode = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
