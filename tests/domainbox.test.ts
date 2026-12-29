import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DemoDomainbox } from '../server/demo/domainbox';
import { Domainbox, DomainboxDown, DryRunWasReal, HOSTS, type RegisterInput } from '../server/domainbox/client';
import { documentedService, readWsdl, unknownElements } from '../server/domainbox/wsdl';
import { envelope, readEnvelope, toXml } from '../server/domainbox/xml';
import { JANE, memoryLog, PASSWORD, testShop } from './helpers';

const input = (domain: string, patch: Partial<RegisterInput> = {}): RegisterInput => ({ domain, years: 1, contact: JANE, roles: ['Registrant'], nameservers: ['ns1.a.com', 'ns2.a.com'], privacy: true, lock: true, ...patch });

function client(fetchImpl: typeof fetch, base: string = HOSTS.sandbox) {
  const log = memoryLog();
  return { log, box: new Domainbox({ base, credentials: { reseller: 'r', username: 'u', password: PASSWORD }, log, fetchImpl }) };
}

describe('SOAP', () => {
  it('writes what it reads', () => {
    const nasty = `O'Neil & Söhne <b>"x"</b> ]]> \u0007`;
    const back = readEnvelope(envelope(`<A xmlns="urn:x">${toXml({ B: nasty, C: [1, 2], D: null, E: false, F: { G: '' } })}</A>`)).A as Record<string, unknown>;
    expect(back).toEqual({ B: nasty.replace('\u0007', '').trim(), C: ['1', '2'], E: 'false', F: { G: '' } });
  });
  it('raises faults and refuses other documents', () => {
    expect(() => readEnvelope('<html>down</html>')).toThrow('not a SOAP');
    expect(() => readEnvelope(envelope('<soap12:Fault><soap12:Reason><soap12:Text>Nope</soap12:Text></soap12:Reason></soap12:Fault>'))).toThrow('Nope');
  });
  it('sends SOAP 1.2 with the login, to the address in the WSDL', async () => {
    const demo = new DemoDomainbox();
    const seen: { url: string; type: string; body: string }[] = [];
    const { box, log } = client(async (u, i) => {
      if (i?.method === 'POST') seen.push({ url: String(u), type: new Headers(i.headers).get('content-type')!, body: String(i.body) });
      return demo.fetch(u, i);
    });
    expect(await box.check('potomacforgeworks.com')).toEqual({ name: 'potomacforgeworks.com', verdict: 'available' });
    expect(seen[0].url).toBe('https://sandbox.domainbox.net/DomainboxAPI.asmx');
    expect(seen[0].type).toBe('application/soap+xml; charset=utf-8; action="https://live.domainbox.net/CheckDomainAvailability"');
    expect(seen[0].body).toContain('<Password>p&amp;ss&lt;word&gt;&quot;!</Password>');
    expect(seen[0].body).toContain('<CommandParameters><DomainName>potomacforgeworks.com</DomainName><LaunchPhase>GA</LaunchPhase>');
    // The password goes to Domainbox and nowhere else.
    expect(JSON.stringify(log.lines)).not.toContain('ss<word');
  });
});

describe('the WSDL', () => {
  const xml = async (o = {}) => (await new DemoDomainbox(o).fetch('https://sandbox.domainbox.net/?WSDL')).text();
  it('never moves the sandbox to another host', async () => {
    const live = (await xml()).replace('https://sandbox.domainbox.net/DomainboxAPI.asmx', 'https://live.domainbox.net/Other.asmx');
    expect(readWsdl(live, HOSTS.sandbox).endpoint).toBe('https://sandbox.domainbox.net/DomainboxAPI.asmx');
  });
  it('lists what Domainbox would skip without a word', async () => {
    const s = readWsdl(await xml(), HOSTS.sandbox);
    expect(unknownElements(s, 'RegisterDomain', { DomainName: 'x', Contacts: { Registrant: { Name: 'a', Stret1: 'b' } }, CommandOptions: { Options: { string: ['validateOnly'] } } })).toEqual(['Contacts.Registrant.Stret1', 'CommandOptions.Options']);
    expect(unknownElements(s, 'NoSuchCommand', {})).toEqual(['NoSuchCommand']);
    expect(unknownElements(documentedService(HOSTS.live), 'RegisterDomain', { Whatever: 1 })).toEqual([]);
  });
  it('is not needed to look a name up', async () => {
    const demo = new DemoDomainbox();
    const { box, log } = client(async (u, i) => (i?.method === 'POST' ? demo.fetch(u, i) : new Response('nope', { status: 503 })));
    expect((await box.check('potomacforgeworks.com')).verdict).toBe('available');
    expect(log.lines.some((l) => l.event === 'domainbox.wsdl')).toBe(true);
  });

  // DOMAINBOX_WSDL=/path/to/saved.wsdl npm test: holds every request against the real description.
  const saved = process.env.DOMAINBOX_WSDL;
  it.skipIf(!saved || !existsSync(saved))('the real one knows every element we send', async () => {
    const real = readFileSync(saved!, 'utf8');
    const { service, skipped } = await client(async () => new Response(real)).box.compare();
    expect(service.known).toBe(true);
    expect(Object.values(skipped).flat()).toEqual([]);
  });
});

describe('dry runs', () => {
  it('checks without registering, where Domainbox offers it', async () => {
    const s = testShop({ dryRuns: true });
    expect((await s.domainbox.dryRegister(input('potomacforgeworks.com')))?.code).toBe(130);
    expect(s.registry.domains.size).toBe(0);
  });
  it('is not sent at all where the WSDL does not list the option', async () => {
    const s = testShop({ dryRuns: false });
    expect(await s.domainbox.dryRegister(input('potomacforgeworks.com'))).toBeNull();
    expect(s.sent('RegisterDomain')).toHaveLength(0);
  });
  it('is not sent when the WSDL cannot be read', async () => {
    const demo = new DemoDomainbox({ dryRuns: true });
    const { box } = client(async (u, i) => (i?.method === 'POST' ? demo.fetch(u, i) : new Response('', { status: 500 })));
    expect(await box.dryRegister(input('potomacforgeworks.com'))).toBeNull();
    expect(demo.calls).toHaveLength(0);
  });
  it('stops for good once one of them registered for real', async () => {
    const s = testShop({ dryRuns: false, dryRunsLie: true });
    await expect(s.domainbox.dryRegister(input('potomacforgeworks.com'))).rejects.toBeInstanceOf(DryRunWasReal);
    expect(await s.domainbox.dryRegister(input('potomacforgeyard.com'))).toBeNull();
    expect(s.registry.domains.size).toBe(1);
    expect(s.log.lines.some((l) => l.level === 'error' && l.event === 'domainbox.dry-run-was-real')).toBe(true);
  });
});

describe('answers', () => {
  it('lists every problem with its path', async () => {
    const s = testShop();
    const r = await s.domainbox.dryRegister(input('potomacforgeworks.com', { contact: { ...JANE, name: '', city: '' } }));
    expect(r?.code).toBe(260);
    expect(r?.issues.map((i) => i.path)).toEqual(['Contacts.Registrant.Name', 'Contacts.Registrant.City']);
  });
  it('finds the path in the message when there is no list', async () => {
    const { box } = client(async (_u, i) =>
      i?.method === 'POST' ? new Response(envelope('<QueryDomainResponse><QueryDomainResult><ResultCode>260</ResultCode><ResultMsg>DomainName: Invalid format</ResultMsg></QueryDomainResult></QueryDomainResponse>')) : new Response('', { status: 404 }),
    );
    expect((await box.call('QueryDomain', { DomainName: 'x' })).issues).toEqual([{ path: 'DomainName', code: '', message: 'Invalid format' }]);
  });
  it('tells "not in the account" from "cannot say"', async () => {
    const s = testShop();
    expect(await s.domainbox.query('potomacforgeworks.com')).toBeNull();
    s.registry.loseAnswers = 1;
    await expect(s.domainbox.query('potomacforgeworks.com')).rejects.toBeInstanceOf(DomainboxDown);
  });
  it.each([
    ['a web page', () => new Response('<html>Bad gateway</html>', { status: 502 })],
    ['an empty envelope', () => new Response(envelope(''))],
    ['no result code', () => new Response(envelope('<CheckDomainAvailabilityResponse><CheckDomainAvailabilityResult/></CheckDomainAvailabilityResponse>'))],
  ])('does not trust %s', async (_n, res) => {
    await expect(client(async () => res()).box.check('a.com')).rejects.toBeInstanceOf(DomainboxDown);
  });
  it('reads the many-endings answer', async () => {
    const s = testShop();
    const r = await s.domainbox.checkMany('potomacforgepremium', ['com', 'net'], true);
    expect(r.sameName).toEqual([{ name: 'potomacforgepremium.com', verdict: 'premium' }, { name: 'potomacforgepremium.net', verdict: 'premium' }]);
    expect(r.similar.length).toBeGreaterThan(0);
  });
});
