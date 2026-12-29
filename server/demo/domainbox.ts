/**
 * A stand-in for Domainbox that speaks its SOAP: same envelopes, same result
 * codes, same habit of skipping elements it does not know. The demo and the
 * tests run the real client against it, so everything except the registry is
 * exercised. It keeps its domains in memory and registers nothing anywhere.
 *
 * Names steer it: "...taken" is taken, "...premium" costs extra, "...slow" times
 * out, "...refused" passes the check but is refused, "...locked" cannot move.
 */
import { createHash, randomUUID } from 'node:crypto';
import { asList, asNode, asText, envelope, readEnvelope, toXml, type XmlNode } from '../domainbox/xml';

const NS = 'https://live.domainbox.net/';

interface Held {
  id: number;
  owner: 'shop' | 'other';
  created: string;
  expiry: string;
  nameservers: string[];
  privacy: boolean;
  locked: boolean;
  registrant: Record<string, unknown>;
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const addYears = (from: Date, years: number) => {
  const d = new Date(from);
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return isoDay(d);
};
/** 0 to 255, the same every time for the same name. */
const dice = (s: string) => createHash('sha256').update('demo-registry:' + s).digest()[0];
const FAMOUS = new Set('google apple amazon bitcoin globalboost facebook microsoft youtube openai anthropic claude github paypal netflix tesla news shop music travel'.split(' '));

export interface DemoOptions {
  /** The WSDL lists validateOnly and the service honours it. */
  dryRuns?: boolean;
  /** The WSDL lists validateOnly, but the service carries the command out anyway. For the test of that very case. */
  dryRunsLie?: boolean;
  now?: () => Date;
}

export class DemoDomainbox {
  domains = new Map<string, Held>();
  transfers = new Map<number, { name: string; startedAt: number; contact: Record<string, unknown> }>();
  /** Commands received, newest last. Tests count RegisterDomain in here. */
  calls: { command: string; params: Record<string, unknown> }[] = [];
  /** Set to make the next answers get lost after the work was done, the way a broken connection does. */
  loseAnswers = 0;
  /** Set to a result code to have every RegisterDomain fail with it. */
  failWith: number | null = null;
  private nextId = 1000;

  constructor(private o: DemoOptions = {}) {}

  private get now(): Date {
    return this.o.now?.() ?? new Date();
  }

  /** Plugs into the client in place of the network. */
  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if ((init?.method ?? 'GET') === 'GET') {
      return /^\?wsdl$/i.test(url.search) ? new Response(this.wsdl(url.origin), { status: 200 }) : new Response('Not found', { status: 404 });
    }
    if (url.pathname !== '/DomainboxAPI.asmx') return new Response('Not found', { status: 404 });
    const body = readEnvelope(String(init?.body));
    const [command, content] = Object.entries(body)[0] ?? [];
    const auth = asNode(asNode(content).AuthenticationParameters);
    const params = asNode(asNode(content).CommandParameters);
    this.calls.push({ command, params });
    const result = asText(auth.Reseller) && asText(auth.Username) && asText(auth.Password) ? this.answer(command, params) : { ResultCode: 201, ResultMsg: 'Authentication Failure' };
    if (this.loseAnswers > 0) {
      this.loseAnswers--;
      throw new TypeError('fetch failed');
    }
    const xml = `<${command}Response xmlns="${NS}">${toXml({ [`${command}Result`]: { TxID: randomUUID(), ...result } })}</${command}Response>`;
    return new Response(envelope(xml), { status: 200, headers: { 'Content-Type': 'application/soap+xml; charset=utf-8' } });
  };

  /* ---------------- the registry ---------------- */

  private taken(name: string): boolean {
    if (this.domains.has(name)) return true;
    const [label, ...rest] = name.split('.');
    const tld = rest.join('.');
    if (label.endsWith('taken') || label.endsWith('locked') || FAMOUS.has(label)) return true;
    // The fewer letters and the better known the ending, the likelier somebody was first.
    const odds = (tld === 'com' ? 150 : ['net', 'org'].includes(tld) ? 90 : 35) - label.length * 7;
    return dice(name) < Math.max(odds, 6);
  }

  private availability(name: string): XmlNode {
    const label = name.split('.')[0];
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z]+)+$/.test(name)) return { ResultCode: 260, ResultMsg: 'DomainName: Invalid format', AvailabilityStatus: 2, AvailabilityStatusDescr: 'Invalid' };
    if (label.endsWith('slow')) return { ResultCode: 215, ResultMsg: 'Timeout', AvailabilityStatus: 6, AvailabilityStatusDescr: 'TimedOut' };
    const taken = this.taken(name);
    return {
      ResultCode: 100,
      ResultMsg: 'Command Successful',
      AvailabilityStatus: taken ? 1 : 0,
      AvailabilityStatusDescr: taken ? 'Unavailable' : 'Available',
      LaunchPhase: 'GA',
      DropDate: '',
      BackOrderAvailable: taken,
      AdditionalResults: !taken && label.endsWith('premium') ? { PremiumPriceCategoryData: { PriceCategory: 'Category4' } } : undefined,
    };
  }

  private similar(label: string, tlds: string[]): string[] {
    const names = ['get' + label, label + 'hq', 'the' + label, label + 'online', 'my' + label].flatMap((l) => tlds.slice(0, 2).map((t) => `${l}.${t}`));
    return names.filter((n) => n.length < 60 && !this.taken(n));
  }

  /** The checks a registry makes, answered field by field like Domainbox does since its validation update. */
  private problems(params: Record<string, unknown>): XmlNode[] {
    const out: XmlNode[] = [];
    const contacts = asNode(params.Contacts);
    const add = (Path: string, Code: string, Message: string) => out.push({ Path, Code, Message });
    if (!contacts.Registrant) add('Contacts.Registrant', 'MISSING_VALUE', 'Missing value');
    for (const [role, c] of Object.entries(contacts)) {
      const f = asNode(c);
      for (const k of ['Name', 'Street1', 'City', 'CountryCode', 'Telephone', 'Email']) if (!asText(f[k])) add(`Contacts.${role}.${k}`, 'MISSING_VALUE', 'Missing value');
      if (asText(f.Telephone) && !/^\+[0-9]{1,3}\.[0-9]{1,14}$/.test(asText(f.Telephone))) add(`Contacts.${role}.Telephone`, 'MISMATCH_FORMAT', 'Invalid format');
      if (/@(example|invalid)\./.test(asText(f.Email))) add(`Contacts.${role}.Email`, 'INVALID_VALUE', 'This address does not take mail');
    }
    return out;
  }

  private answer(command: string, p: Record<string, unknown>): XmlNode {
    const name = asText(p.DomainName).toLowerCase();
    // Like the real one, this only sees validateOnly when it knows the option.
    const dry = !!this.o.dryRuns && asList(asNode(asNode(p.CommandOptions).Options).string).map(asText).includes('validateOnly');
    const invalid = (issues: XmlNode[]): XmlNode => ({ ResultCode: 260, ResultMsg: `${asText(issues[0].Path)}: ${asText(issues[0].Message)}`, ErrorDetail: { ErrorDetail: issues } });
    const mine = this.domains.get(name);

    switch (command) {
      case 'CheckDomainAvailability':
        return this.availability(name);

      case 'CheckDomainAvailabilityPlus': {
        const label = name.split('.')[0];
        const tlds = asText(p.TLDs).split(',').map((t) => t.replace(/^\./, ''));
        const list = (names: string[]) => ({ ResultCode: 100, ResultMsg: 'Domain Check completed successfully', Domains: { DomainAvailabilityResult: names.map((n) => ({ DomainName: n, ...this.availability(n) })) } });
        return {
          ResultCode: 100,
          ResultMsg: 'Command Successful',
          DomainCheck: list([...new Set([name, ...tlds.map((t) => `${label}.${t}`)])]),
          NameSuggestions: asText(asNode(p.NameSuggestions).Include) === 'true' ? list(this.similar(label, tlds)) : undefined,
        };
      }

      case 'RegisterDomain': {
        const issues = this.problems(p);
        if (issues.length) return invalid(issues);
        if (this.taken(name)) return { ResultCode: 290, ResultMsg: 'Domain Exists' };
        if (dry) return { ResultCode: 130, ResultMsg: 'Validation successful.' };
        if (this.failWith) return { ResultCode: this.failWith, ResultMsg: this.failWith === 220 ? 'Billing Failure - Insufficient Funds' : 'System Error' };
        if (name.split('.')[0].endsWith('refused')) return { ResultCode: 260, ResultMsg: 'DomainName: This name is reserved by the registry' };
        const ns = asNode(p.Nameservers);
        const id = this.nextId++;
        this.domains.set(name, {
          id,
          owner: 'shop',
          created: isoDay(this.now),
          expiry: addYears(this.now, Number(asText(p.Period))),
          nameservers: Object.values(ns).map(asText).filter(Boolean),
          privacy: asText(p.ApplyPrivacy) === 'true',
          locked: asText(p.ApplyLock) === 'true',
          registrant: asNode(asNode(p.Contacts).Registrant),
        });
        return { ResultCode: 100, ResultMsg: 'Domain Registered Successfully', OrderId: id + 5000, DomainId: id, RegistrantContactId: id + 7000, AdminContactId: 0, TechContactId: 0, BillingContactId: 0 };
      }

      case 'QueryDomain':
        if (!mine || mine.owner !== 'shop') return { ResultCode: 295, ResultMsg: 'Domain Not Found', DomainId: 0, ApplyLock: false, AutoRenew: false, AutoRenewDays: 0, ApplyPrivacy: false };
        return {
          ResultCode: 100,
          ResultMsg: 'Domain Queried Successfully',
          Status: { string: ['OK', 'UNVERIFIED'] },
          DomainId: mine.id,
          ExpiryDate: mine.expiry,
          CreatedDate: mine.created,
          ApplyLock: mine.locked,
          AutoRenew: false,
          AutoRenewDays: 1,
          ApplyPrivacy: mine.privacy,
          Nameservers: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`NS${i + 1}`, mine.nameservers[i] ?? ''])),
          Contacts: { Registrant: mine.registrant as XmlNode },
        };

      case 'ModifyDomainNameservers': {
        if (!mine || mine.owner !== 'shop') return { ResultCode: 295, ResultMsg: 'Domain Not Found' };
        mine.nameservers = Object.values(asNode(p.Nameservers)).map(asText).filter(Boolean);
        return { ResultCode: 100, ResultMsg: 'Domain Nameservers Modified Successfully' };
      }

      case 'CheckTransferAvailability': {
        const status = mine?.owner === 'shop' ? 3 : !this.taken(name) ? 4 : name.split('.')[0].endsWith('locked') ? 5 : 1;
        return { ResultCode: 100, ResultMsg: 'Command Successful', AvailabilityStatus: status, CurrentRegistrar: status === 4 ? '' : 'Some Other Registrar' };
      }

      case 'RequestTransfer': {
        const issues = this.problems(p);
        if (asText(p.AuthCode).length < 6) issues.push({ Path: 'AuthCode', Code: 'INVALID_VALUE', Message: 'That is not the code for this domain' });
        if (issues.length) return invalid(issues);
        if (dry) return { ResultCode: 130, ResultMsg: 'Validation successful.' };
        const id = this.nextId++;
        this.transfers.set(id, { name, startedAt: this.now.getTime(), contact: asNode(asNode(p.Contacts).Registrant) });
        return { ResultCode: 100, ResultMsg: 'Transfer Requested Successfully', OrderId: id + 5000, DomainId: id };
      }

      case 'QueryTransfer': {
        const id = Number(asText(p.DomainId));
        const t = this.transfers.get(id);
        if (!t) return { ResultCode: 297, ResultMsg: 'Transfer Not Found' };
        const age = this.now.getTime() - t.startedAt;
        if (age > 45_000 && !this.domains.has(t.name)) {
          this.domains.set(t.name, { id, owner: 'shop', created: isoDay(this.now), expiry: addYears(this.now, 1), nameservers: ['ns1.old-host.net', 'ns2.old-host.net'], privacy: false, locked: true, registrant: t.contact });
        }
        return { ResultCode: 100, ResultMsg: 'Transfer Queried Successfully', DomainId: id, TransferStatus: age > 45_000 ? 3 : 2 };
      }

      case 'AccountQueryBalance':
        return { ResultCode: 100, ResultMsg: 'Account Balance Queried Successfully', Balance: '1256.22', AvailableBalance: '1256.22', CurrencyCode: 'USD', AccountType: 'Prepayment' };

      default:
        return { ResultCode: 230, ResultMsg: 'Command Unavailable' };
    }
  }

  /* ---------------- its description ---------------- */

  private wsdl(origin: string): string {
    const S = 'string';
    const contact = ['Name', 'Organisation', 'Street1', 'Street2', 'Street3', 'City', 'State', 'Postcode', 'CountryCode', 'Telephone', 'Email'];
    const plain = (names: string[]) => Object.fromEntries(names.map((n) => [n, S]));
    const types: Record<string, Record<string, string>> = {
      AuthenticationParameters: plain(['Reseller', 'Username', 'Password']),
      Named: plain(['DomainName']),
      Check: { DomainName: S, LaunchPhase: S, AdditionalOptions: 'CheckOptions' },
      CheckOptions: plain(['AllowOfflineLookups', 'NumberOfRetries']),
      Part: plain(['Include']),
      Plus: { ...plain(['DomainName', 'TLDs', 'Limit', 'CheckAtRegistry', 'RegistryTimeout']), DomainCheck: 'Part', NameSuggestions: 'Part', TypoSuggestions: 'Part', PrefixSuffixSuggestions: 'Part', PremiumDomains: 'Part' },
      Contact: plain(contact),
      Contacts: { Registrant: 'Contact', Admin: 'Contact', Tech: 'Contact', Billing: 'Contact' },
      Nameservers: plain(Array.from({ length: 13 }, (_, i) => `NS${i + 1}`)),
      CommandOptions: { StrictValidation: 'boolean', ...(this.o.dryRuns || this.o.dryRunsLie ? { Options: 'ArrayOfString' } : {}) },
      ArrayOfString: { string: S },
      Register: { ...plain(['LaunchPhase', 'DomainName', 'Period', 'ApplyLock', 'AutoRenew', 'AutoRenewDays', 'ApplyPrivacy', 'AcceptTerms']), Nameservers: 'Nameservers', Contacts: 'Contacts', CommandOptions: 'CommandOptions' },
      Transfer: { ...plain(['DomainName', 'AutoRenew', 'AutoRenewDays', 'AcceptTerms', 'KeepExistingNameservers', 'AuthCode']), Contacts: 'Contacts', CommandOptions: 'CommandOptions' },
      SetNs: { DomainName: S, Nameservers: 'Nameservers', AutoLockMode: S },
      TransferQuery: plain(['DomainName', 'DomainId']),
      None: {},
    };
    const commands: Record<string, string> = {
      CheckDomainAvailability: 'Check', CheckDomainAvailabilityPlus: 'Plus', RegisterDomain: 'Register', QueryDomain: 'Named', ModifyDomainNameservers: 'SetNs',
      CheckTransferAvailability: 'Named', RequestTransfer: 'Transfer', QueryTransfer: 'TransferQuery', AccountQueryBalance: 'None',
    };
    const el = (name: string, type: string) => `<s:element minOccurs="0" maxOccurs="1" name="${name}" type="${/^(string|boolean)$/.test(type) ? 's' : 'tns'}:${type}"/>`;
    const seq = (fields: Record<string, string>) => `<s:sequence>${Object.entries(fields).map(([n, t]) => el(n, t)).join('')}</s:sequence>`;
    return (
      `<?xml version="1.0" encoding="utf-8"?><wsdl:definitions xmlns:s="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://schemas.xmlsoap.org/wsdl/soap12/" xmlns:tns="${NS}" targetNamespace="${NS}" xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/">` +
      `<wsdl:types><s:schema elementFormDefault="qualified" targetNamespace="${NS}">` +
      Object.entries(commands).map(([c, t]) => `<s:element name="${c}"><s:complexType>${seq({ AuthenticationParameters: 'AuthenticationParameters', CommandParameters: t })}</s:complexType></s:element>`).join('') +
      Object.entries(types).map(([n, f]) => `<s:complexType name="${n}">${seq(f)}</s:complexType>`).join('') +
      `</s:schema></wsdl:types><wsdl:service name="DomainboxAPI"><wsdl:port name="DomainboxAPISoap12"><soap12:address location="${origin}/DomainboxAPI.asmx"/></wsdl:port></wsdl:service></wsdl:definitions>`
    );
  }
}
