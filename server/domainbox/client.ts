/**
 * The Domainbox SOAP API, as far as DomainBoost uses it. The only file that
 * knows the credentials, and the only one that knows command and field names.
 *
 * Rules kept here for everybody else:
 * - An answer counts only when its ResultCode begins with 1.
 * - A command that costs money is never repeated from here. When its answer is
 *   lost, DomainboxDown says so and the order engine finds out what happened.
 * - A dry run is only sent when the service is known to support it.
 */
import { isSuccess, verdictOf, transferVerdictOf, type TransferVerdict, type Verdict } from '../../src/core/availability';
import { registryPhone, type Contact } from '../../src/core/contact';
import type { ContactRole } from '../../src/core/tlds';
import type { Log } from '../log';
import { documentedService, dryRunOption, readWsdl, unknownElements, type Service } from './wsdl';
import { asList, asNode, asNumber, asText, envelope, readEnvelope, toXml, type XmlNode } from './xml';

export interface Credentials {
  reseller: string;
  username: string;
  password: string;
}

export interface FieldIssue {
  path: string;
  code: string;
  message: string;
}

/** Every command's answer: a code, a message, an id for support, and the errors field by field. */
export interface Result {
  code: number;
  message: string;
  txId: string;
  issues: FieldIssue[];
  data: Record<string, unknown>;
}

/** No usable answer: the network, a timeout or a server error. Whatever was asked may or may not have happened. */
export class DomainboxDown extends Error {}

/** The worst answer to a dry run: that it was not one. Carries what was registered. */
export class DryRunWasReal extends Error {
  constructor(
    public command: string,
    public result: Result,
  ) {
    super(`${command} with validateOnly was carried out for real (code ${result.code}).`);
  }
}

export interface RegisterInput {
  domain: string;
  years: number;
  contact: Contact;
  roles: ContactRole[];
  nameservers: string[];
  privacy: boolean;
  lock: boolean;
}

export interface TransferInput {
  domain: string;
  authCode: string;
  contact: Contact;
  roles: ContactRole[];
}

export interface CheckResult {
  name: string;
  verdict: Verdict;
}

export interface DomainRecord {
  domainId: number;
  status: string[];
  expiry: string | null;
  created: string | null;
  locked: boolean;
  privacy: boolean;
  nameservers: string[];
  registrant: { name: string; organisation: string; email: string } | null;
}

export const HOSTS = { sandbox: 'https://sandbox.domainbox.net', live: 'https://live.domainbox.net' } as const;

const yes = (v: unknown) => asText(v).toLowerCase() === 'true';
const day = (v: unknown) => /^\d{4}-\d{2}-\d{2}/.exec(asText(v))?.[0] ?? null;

/** Newer answers list every problem in ErrorDetail. Older ones only have a sentence in ResultMsg. */
function issuesIn(detail: unknown): FieldIssue[] {
  const out: FieldIssue[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    const n = asNode(v);
    if (asText(n.Path) || asText(n.Code)) out.push({ path: asText(n.Path), code: asText(n.Code), message: asText(n.Message) });
    else Object.values(n).forEach(walk);
  };
  walk(detail);
  return out;
}

/** "Contacts.Registrant.Name: Missing value" is all an answer without ErrorDetail says. It still names the field. */
function issueInMessage(message: string): FieldIssue[] {
  const m = /^([A-Za-z]+(?:\.[A-Za-z0-9]+)*): (.+)$/.exec(message);
  return m ? [{ path: m[1], code: '', message: m[2] }] : [];
}

/** A premium name carries a price category, under one of two names depending on the registry. */
const isPremium = (extra: unknown): boolean => {
  const n = asNode(extra);
  return Object.keys(asNode(n.DonutsPriceCategoryData)).length > 0 || Object.keys(asNode(n.PremiumPriceCategoryData)).length > 0;
};

function contactNode(c: Contact): XmlNode {
  return {
    Name: c.name,
    Organisation: c.organisation || undefined,
    Street1: c.street,
    City: c.city,
    State: c.state || undefined,
    Postcode: c.postcode || undefined,
    CountryCode: c.country,
    Telephone: registryPhone(c),
    Email: c.email,
  };
}
/** The buyer in every role the registry asks for. Order follows the WSDL. */
const contactsNode = (c: Contact, roles: ContactRole[]): XmlNode =>
  Object.fromEntries((['Registrant', 'Admin', 'Tech', 'Billing'] as const).filter((r) => roles.includes(r)).map((r) => [r, contactNode(c)]));
const nameserverNode = (list: string[]): XmlNode => Object.fromEntries(list.map((h, i) => [`NS${i + 1}`, h]));

export interface ClientOptions {
  base: string;
  credentials: Credentials;
  log: Log;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class Domainbox {
  private service: Promise<Service> | null = null;
  private wsdlFailedAt = 0;
  /** Set for good once a dry run turned out to be real. */
  private dryRunsOff = false;

  constructor(private o: ClientOptions) {}

  /* ---------------- the wire ---------------- */

  private async http(url: string, init: RequestInit, timeoutMs = this.o.timeoutMs ?? 30_000): Promise<string> {
    let res: Response;
    try {
      res = await (this.o.fetchImpl ?? fetch)(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      const text = await res.text();
      // SOAP answers a fault with 500 and an envelope. Anything else that is not 200 is not Domainbox speaking.
      if (!res.ok && !text.includes('Envelope')) throw new DomainboxDown(`Domainbox answered HTTP ${res.status}.`);
      return text;
    } catch (e) {
      if (e instanceof DomainboxDown) throw e;
      const cause = (e as { cause?: { code?: string } }).cause?.code;
      throw new DomainboxDown((e as Error).name === 'TimeoutError' ? 'Domainbox took too long to answer.' : `Domainbox could not be reached${cause ? ` (${cause})` : ''}.`);
    }
  }

  /** The service description, asked for once. After a failure it is asked for again a minute later. */
  describe(): Promise<Service> {
    if (!this.service || (this.wsdlFailedAt && Date.now() - this.wsdlFailedAt > 60_000)) {
      this.wsdlFailedAt = 0;
      this.service = this.http(`${this.o.base}/?WSDL`, {})
        .then((xml) => readWsdl(xml, this.o.base))
        .catch((e: Error) => {
          this.wsdlFailedAt = Date.now();
          this.o.log.warn('domainbox.wsdl', { error: e.message, using: 'documented defaults, no dry runs' });
          return documentedService(this.o.base);
        });
    }
    return this.service;
  }

  async call(command: string, params: XmlNode, timeoutMs?: number): Promise<Result> {
    const s = await this.describe();
    const lost = unknownElements(s, command, params);
    if (lost.length) this.o.log.warn('domainbox.unknown-elements', { command, lost });
    const { reseller, username, password } = this.o.credentials;
    const auth = toXml({ AuthenticationParameters: { Reseller: reseller, Username: username, Password: password }, CommandParameters: params });
    const began = Date.now();
    const text = await this.http(
      s.endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': `application/soap+xml; charset=utf-8; action="${s.namespace}${command}"`, Accept: 'application/soap+xml, text/xml' },
        body: envelope(`<${command} xmlns="${s.namespace}">${auth}</${command}>`),
      },
      timeoutMs,
    );
    let data: Record<string, unknown>;
    try {
      data = asNode(asNode(readEnvelope(text)[`${command}Response`])[`${command}Result`]);
      if (asNumber(data.ResultCode) < 0) throw new Error('The answer has no ResultCode.');
    } catch (e) {
      this.o.log.error('domainbox.unreadable', { command, error: (e as Error).message });
      throw new DomainboxDown((e as Error).message);
    }
    const message = asText(data.ResultMsg);
    const r: Result = { code: asNumber(data.ResultCode), message, txId: asText(data.TxID), issues: issuesIn(data.ErrorDetail), data };
    if (!r.issues.length && !isSuccess(r.code)) r.issues = issueInMessage(message);
    this.o.log.info('domainbox.call', { command, code: r.code, message: isSuccess(r.code) ? undefined : r.message, txId: r.txId, ms: Date.now() - began });
    return r;
  }

  /**
   * Has Domainbox check a command without carrying it out. Null when that is not
   * possible here: then nothing was sent, and the shop relies on its own checks.
   */
  private async dryRun(command: string, params: XmlNode): Promise<Result | null> {
    const option = this.dryRunsOff ? null : dryRunOption(await this.describe(), command);
    if (!option) return null;
    const r = await this.call(command, { ...params, CommandOptions: option });
    if (r.code !== 130 && isSuccess(r.code)) {
      this.dryRunsOff = true;
      this.o.log.error('domainbox.dry-run-was-real', { command, code: r.code, txId: r.txId, action: 'Dry runs are off until restart. Check this domain in the Domainbox portal.' });
      throw new DryRunWasReal(command, r);
    }
    return r;
  }

  /* ---------------- looking ---------------- */

  /** Is this one name free? Asks the registry, live. */
  async check(name: string): Promise<CheckResult> {
    const r = await this.call('CheckDomainAvailability', { DomainName: name, LaunchPhase: 'GA', AdditionalOptions: { AllowOfflineLookups: false, NumberOfRetries: 1 } }, 15_000);
    return { name, verdict: verdictOf(r.code, asNumber(r.data.AvailabilityStatus), isPremium(r.data.AdditionalResults)) };
  }

  /** One name under many endings, and similar names when asked for. */
  async checkMany(label: string, tlds: string[], similar: boolean): Promise<{ sameName: CheckResult[]; similar: CheckResult[] }> {
    const off = { Include: false };
    const r = await this.call(
      'CheckDomainAvailabilityPlus',
      {
        DomainName: `${label}.${tlds[0]}`,
        TLDs: tlds.map((t) => '.' + t).join(','),
        Limit: 10,
        CheckAtRegistry: true,
        RegistryTimeout: '3000',
        DomainCheck: { Include: true },
        NameSuggestions: { Include: similar },
        TypoSuggestions: off,
        PrefixSuffixSuggestions: off,
        PremiumDomains: off,
      },
      20_000,
    );
    if (!isSuccess(r.code)) throw new DomainboxDown(r.message || 'The registries did not answer.');
    const read = (part: unknown): CheckResult[] => {
      const p = asNode(part);
      if (!isSuccess(asNumber(p.ResultCode))) return [];
      return asList(asNode(p.Domains).DomainAvailabilityResult).map((x) => {
        const d = asNode(x);
        const name = asText(d.DomainName).toLowerCase();
        // The manual names this list AdditionalOptions in one place and AdditionalResults in another.
        return { name, verdict: verdictOf(asNumber(d.ResultCode), asNumber(d.AvailabilityStatus), isPremium(d.AdditionalResults) || isPremium(d.AdditionalOptions)) };
      });
    };
    return { sameName: read(r.data.DomainCheck), similar: similar ? read(r.data.NameSuggestions) : [] };
  }

  async checkTransfer(name: string): Promise<{ verdict: TransferVerdict; registrar: string | null }> {
    const r = await this.call('CheckTransferAvailability', { DomainName: name }, 15_000);
    return { verdict: transferVerdictOf(r.code, asNumber(r.data.AvailabilityStatus)), registrar: asText(r.data.CurrentRegistrar) || null };
  }

  /** The domain as Domainbox holds it, or null when it is not in this reseller's account. Throws when that cannot be told. */
  async query(name: string): Promise<DomainRecord | null> {
    const r = await this.call('QueryDomain', { DomainName: name }, 15_000);
    if (r.code === 295) return null; // Domain Not Found
    if (!isSuccess(r.code)) throw new DomainboxDown(r.message || 'Domainbox could not look the domain up.');
    const d = r.data;
    const ns = asNode(d.Nameservers);
    const who = asNode(asNode(d.Contacts).Registrant);
    return {
      domainId: asNumber(d.DomainId, 0),
      status: asList(asNode(d.Status).string).map(asText).filter(Boolean),
      expiry: day(d.ExpiryDate),
      created: day(d.CreatedDate),
      locked: yes(d.ApplyLock),
      privacy: yes(d.ApplyPrivacy),
      nameservers: Array.from({ length: 13 }, (_, i) => asText(ns[`NS${i + 1}`])).filter(Boolean),
      registrant: asText(who.Name) ? { name: asText(who.Name), organisation: asText(who.Organisation), email: asText(who.Email) } : null,
    };
  }

  /** How far a transfer is. See TRANSFER_STATUS in orders/engine.ts for the numbers. */
  async queryTransfer(name: string, domainId: number): Promise<number | null> {
    const r = await this.call('QueryTransfer', { DomainName: name, DomainId: domainId || undefined }, 15_000);
    return isSuccess(r.code) ? asNumber(r.data.TransferStatus) : null;
  }

  /* ---------------- doing ---------------- */

  private registerParams(i: RegisterInput): XmlNode {
    return {
      LaunchPhase: 'GA',
      DomainName: i.domain,
      Period: i.years,
      ApplyLock: i.lock,
      // Domainbox would renew on the reseller's account. Nobody has paid for that.
      AutoRenew: false,
      AutoRenewDays: 1,
      ApplyPrivacy: i.privacy,
      AcceptTerms: true,
      Nameservers: nameserverNode(i.nameservers),
      Contacts: contactsNode(i.contact, i.roles),
    };
  }
  private transferParams(i: TransferInput): XmlNode {
    return {
      DomainName: i.domain,
      AutoRenew: false,
      AutoRenewDays: 1,
      AcceptTerms: true,
      // A site that works keeps working while its name moves.
      KeepExistingNameservers: true,
      Contacts: contactsNode(i.contact, i.roles),
      AuthCode: i.authCode,
    };
  }

  dryRegister = (i: RegisterInput) => this.dryRun('RegisterDomain', this.registerParams(i));
  dryTransfer = (i: TransferInput) => this.dryRun('RequestTransfer', this.transferParams(i));
  /** Registers and bills. Call it from the order engine only. */
  register = (i: RegisterInput) => this.call('RegisterDomain', this.registerParams(i), 90_000);
  /** Starts a transfer and bills. Call it from the order engine only. */
  requestTransfer = (i: TransferInput) => this.call('RequestTransfer', this.transferParams(i), 90_000);

  /** Replaces the nameservers. validateOnly does not exist for this command, so what goes in is checked before. */
  setNameservers = (name: string, list: string[]) => this.call('ModifyDomainNameservers', { DomainName: name, Nameservers: nameserverNode(list), AutoLockMode: 'auto' });

  /**
   * Holds every request this app makes against the service's own description,
   * without sending any of them. An element listed here would be skipped by
   * Domainbox without a word. Used by the setup check and the tests.
   */
  async compare(): Promise<{ service: Service; skipped: Record<string, string[]>; dryRuns: { register: boolean; transfer: boolean } }> {
    const service = await this.describe();
    const contact: Contact = { name: 'n', organisation: 'o', street: 's', city: 'c', state: 's', postcode: 'p', country: 'US', phone: '1', email: 'e' };
    const roles: ContactRole[] = ['Registrant', 'Admin', 'Tech', 'Billing'];
    const nameservers = ['a', 'b'];
    const on = { Include: true };
    const requests: Record<string, XmlNode> = {
      CheckDomainAvailability: { DomainName: 'x', LaunchPhase: 'GA', AdditionalOptions: { AllowOfflineLookups: false, NumberOfRetries: 1 } },
      CheckDomainAvailabilityPlus: { DomainName: 'x', TLDs: 'x', Limit: 1, CheckAtRegistry: true, RegistryTimeout: '1', DomainCheck: on, NameSuggestions: on, TypoSuggestions: on, PrefixSuffixSuggestions: on, PremiumDomains: on },
      RegisterDomain: this.registerParams({ domain: 'x', years: 1, contact, roles, nameservers, privacy: true, lock: true }),
      QueryDomain: { DomainName: 'x' },
      ModifyDomainNameservers: { DomainName: 'x', Nameservers: nameserverNode(nameservers), AutoLockMode: 'auto' },
      CheckTransferAvailability: { DomainName: 'x' },
      RequestTransfer: this.transferParams({ domain: 'x', authCode: 'x', contact, roles }),
      QueryTransfer: { DomainName: 'x', DomainId: 1 },
      AccountQueryBalance: {},
    };
    const skipped = Object.fromEntries(Object.entries(requests).map(([c, p]) => [c, unknownElements(service, c, p)]));
    return { service, skipped, dryRuns: { register: !!dryRunOption(service, 'RegisterDomain'), transfer: !!dryRunOption(service, 'RequestTransfer') } };
  }

  /** What is left on the reseller account. Used by the setup check. */
  async balance(): Promise<{ code: number; message: string; text: string }> {
    const r = await this.call('AccountQueryBalance', {});
    return { code: r.code, message: r.message, text: `${asText(r.data.AvailableBalance) || asText(r.data.Balance) || '?'} ${asText(r.data.CurrencyCode)}`.trim() };
  }
}
