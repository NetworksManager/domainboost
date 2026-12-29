/**
 * Who a domain is registered to. Registries require a real name and address;
 * the privacy service keeps them out of the public record. The details are
 * checked here, in the browser and again on the server, with the rules
 * Domainbox applies, so that a mistake shows up next to the field it is in.
 */
import { countryOf } from './countries';

export interface Contact {
  name: string;
  organisation: string;
  street: string;
  city: string;
  state: string;
  postcode: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  /** Digits only, without the country's dialing code. */
  phone: string;
  email: string;
}
export type ContactField = keyof Contact;

export interface FieldError {
  /** A contact field, 'domain', 'years', 'nameservers', 'authCode' or 'other'. */
  field: ContactField | 'domain' | 'years' | 'nameservers' | 'authCode' | 'other';
  message: string;
}

export const EMPTY_CONTACT: Contact = { name: '', organisation: '', street: '', city: '', state: '', postcode: '', country: '', phone: '', email: '' };

/** Letters that do not fall apart into a letter and an accent. */
const FOLD: Record<string, string> = { ß: 'ss', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ø: 'o', Ø: 'O', đ: 'd', Đ: 'D', ð: 'd', Ð: 'D', þ: 'th', Þ: 'Th', ł: 'l', Ł: 'L', ı: 'i', '’': "'", '‘': "'", '“': '"', '”': '"', '–': '-', '—': '-' };

/** Registries take plain letters only: "José Müller" becomes "Jose Muller". What cannot be converted stays, and is reported. */
export function plain(s: string): string {
  return s
    .replace(/[^\x00-\x7f]/g, (c) => FOLD[c] ?? c)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A phone number as typed, as digits without the dialing code. "+1 (202) 555-0147" in the US becomes 2025550147. */
export function localPhone(input: string, country: string): string {
  const dial = countryOf(country)?.dial ?? '';
  const t = input.trim();
  const international = /^(\+|00)/.test(t);
  let d = t.replace(/\D/g, '');
  if (international) {
    d = d.replace(/^00/, '');
    if (dial && d.startsWith(dial)) d = d.slice(dial.length);
  } else if (dial === '1' && d.length === 11 && d.startsWith('1')) d = d.slice(1);
  // The zero in front of a national number is not dialed from abroad. Italy keeps it.
  if (dial !== '39' && dial !== '1') d = d.replace(/^0+/, '');
  return d;
}

export function tidyContact(c: Contact): Contact {
  const country = c.country.trim().toUpperCase();
  return {
    name: plain(c.name),
    organisation: plain(c.organisation),
    street: plain(c.street),
    city: plain(c.city),
    state: plain(c.state),
    postcode: plain(c.postcode).toUpperCase(),
    country,
    phone: localPhone(c.phone, country),
    email: c.email.trim(),
  };
}

// What Domainbox accepts in names and addresses, from its validation rules.
const TEXT = /^[a-zA-Z0-9 '\-,.+@_!()/\\:;`"#$%*=?\][^}{|~&]{1,255}$/;
const EMAIL = /^[a-zA-Z0-9\-_+][a-zA-Z0-9.\-_+]{0,300}@[a-zA-Z0-9][a-zA-Z0-9.\-_]{0,100}\.[a-zA-Z][a-zA-Z.]{0,25}[a-zA-Z]$/;
/** Places without postal codes, or where few people have one. */
const NO_POSTCODE = new Set('AE AG AO AW BF BI BJ BO BS BW BZ CD CF CG CI CK CM DJ DM ER FJ GA GD GH GM GQ GY HK JM KI KM KN KP LC ML MO MR MW NR PA QA RW SB SC SL SR ST SY TD TG TK TO TT TV UG VU YE ZW'.split(' '));
/** Where an address is not complete without a state or province. */
export const NEEDS_STATE = new Set(['US', 'CA', 'AU', 'BR', 'IN', 'MX', 'MY', 'NG']);
export const needsPostcode = (country: string): boolean => !NO_POSTCODE.has(country);

/** Every problem at once, so nobody fixes a form one field at a time. Expects a tidied contact. */
export function contactErrors(c: Contact): FieldError[] {
  const out: FieldError[] = [];
  const text = (field: ContactField, what: string, required: boolean) => {
    const v = c[field];
    if (!v) return required ? void out.push({ field, message: `${what} is missing.` }) : undefined;
    if (!TEXT.test(v)) out.push({ field, message: 'Registries take plain letters only here (a to z, numbers and common signs).' });
  };
  text('name', 'Your name', true);
  if (c.name && !out.length && (c.name.match(/[a-zA-Z]/g) ?? []).length < 3) out.push({ field: 'name', message: 'Give your full name.' });
  text('organisation', 'The organization', false);
  text('street', 'The street', true);
  if (c.street && c.street.length < 3) out.push({ field: 'street', message: 'Give the whole street address.' });
  text('city', 'The city', true);
  if (!countryOf(c.country)) out.push({ field: 'country', message: 'Choose a country.' });
  text('state', 'The state or province', NEEDS_STATE.has(c.country));
  if (!c.postcode) {
    if (needsPostcode(c.country)) out.push({ field: 'postcode', message: 'The postal code is missing.' });
  } else if (!/^[0-9A-Z\-. ]{1,14}$/.test(c.postcode)) out.push({ field: 'postcode', message: 'That is not a postal code.' });
  if (!c.phone) out.push({ field: 'phone', message: 'A phone number is missing.' });
  else if (!/^[0-9]{4,14}$/.test(c.phone)) out.push({ field: 'phone', message: 'That is not a phone number.' });
  if (!c.email) out.push({ field: 'email', message: 'An email address is missing.' });
  else if (!EMAIL.test(c.email)) out.push({ field: 'email', message: 'That is not an email address.' });
  return out;
}

/** The phone number the way the registry writes it: +1.2025550147 */
export function registryPhone(c: Contact): string {
  return `+${countryOf(c.country)?.dial ?? ''}.${c.phone}`;
}

/** Turns a path from Domainbox's ErrorDetail into the field it is about. */
export function fieldOfPath(path: string): FieldError['field'] {
  const last = path.split('.').pop() ?? '';
  const map: Record<string, FieldError['field']> = {
    Name: 'name', Organisation: 'organisation', Street1: 'street', Street2: 'street', Street3: 'street', City: 'city', State: 'state',
    Postcode: 'postcode', CountryCode: 'country', Telephone: 'phone', TelephoneExtension: 'phone', Email: 'email',
    DomainName: 'domain', Period: 'years', AuthCode: 'authCode', Nameservers: 'nameservers',
  };
  if (/^NS\d+$/.test(last)) return 'nameservers';
  return map[last] ?? 'other';
}

/** "Jane Doe, 5 Main Street, Washington, DC 20005, US" */
export function contactLine(c: Contact): string {
  return [c.organisation, c.street, c.city, [c.state, c.postcode].filter(Boolean).join(' '), countryOf(c.country)?.name].filter(Boolean).join(', ');
}
