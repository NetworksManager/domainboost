/**
 * npm run domainbox:check [name.com]              talks to Domainbox and says what works
 * npm run domainbox:check -- --register name.com  sandbox only: registers a name and changes its nameservers
 *
 * Run it once after putting the credentials into .env. It needs nothing else.
 */
import { randomBytes } from 'node:crypto';
import type { Contact } from '../src/core/contact';
import { rulesFor } from '../src/core/tlds';
import { loadEnvFile } from './config';
import { Domainbox, HOSTS } from './domainbox/client';
import { silentLog } from './log';

loadEnvFile();
const args = process.argv.slice(2).filter((a) => a !== '--');
const register = args.includes('--register');
const mode = (process.env.DOMAINBOX_MODE ?? 'sandbox').trim().toLowerCase();
const name = args.find((a) => !a.startsWith('--'))?.toLowerCase() ?? `domainboost-test-${randomBytes(3).toString('hex')}.com`;

const ok = (what: string, detail = '') => console.log(`  ok    ${what}${detail ? `: ${detail}` : ''}`);
const note = (what: string) => console.log(`  note  ${what}`);
const bad = (what: string): never => {
  console.log(`  FAIL  ${what}\n`);
  process.exit(1);
};

if (mode !== 'sandbox' && mode !== 'live') bad('DOMAINBOX_MODE must be sandbox or live.');
if (register && mode !== 'sandbox') bad('--register works in the sandbox only. In live mode it would buy the name.');
const credentials = { reseller: process.env.DOMAINBOX_RESELLER?.trim() ?? '', username: process.env.DOMAINBOX_USERNAME?.trim() ?? '', password: process.env.DOMAINBOX_PASSWORD?.trim() ?? '' };
if (!credentials.reseller || !credentials.username || !credentials.password) bad('Put DOMAINBOX_RESELLER, DOMAINBOX_USERNAME and DOMAINBOX_PASSWORD into .env first (see .env.example).');

const base = HOSTS[mode as 'sandbox' | 'live'];
const box = new Domainbox({ base, credentials, log: silentLog });
console.log(`\nDomainbox, ${mode} (${base})\n`);

try {
  const { service, skipped, dryRuns } = await box.compare();
  if (!service.known) note(`The WSDL at ${base}/?WSDL could not be read. Using the documented address ${service.endpoint}.`);
  else {
    ok('Service description read', `${service.commands.size} commands, posting to ${service.endpoint}`);
    const lost = Object.entries(skipped).filter(([, l]) => l.length);
    if (lost.length) for (const [c, l] of lost) note(`${c}: Domainbox does not know ${l.join(', ')}, and would skip it silently.`);
    else ok('Every element DomainBoost sends is in the description');
    if (dryRuns.register) ok('Dry runs (validateOnly) are available', 'orders are checked by Domainbox before anybody pays');
    else note('No validateOnly in the description. DomainBoost will not send dry runs, because they would register for real. Orders rely on its own checks.');
  }

  const money = await box.balance();
  if (money.code === 201) bad('Domainbox refused the login. Check the three values, and that they belong to this environment: sandbox and live have separate accounts.');
  if (money.code < 200) ok('Logged in', `balance ${money.text}`);
  else note(`The balance could not be read: ${money.code} ${money.message}`);

  const one = await box.check(name);
  ok('CheckDomainAvailability', `${name} is ${one.verdict}`);
  const label = name.slice(0, name.indexOf('.'));
  const many = await box.checkMany(label, ['com', 'net', 'org', 'xyz'], false);
  ok('CheckDomainAvailabilityPlus', many.sameName.map((r) => `${r.name} ${r.verdict}`).join(', ') || 'no results');

  if (register) {
    const tld = name.slice(name.indexOf('.') + 1);
    const rules = rulesFor(tld);
    const contact: Contact = { name: 'Test Person', organisation: '', street: '1 Test Street', city: 'Washington', state: 'DC', postcode: '20001', country: 'US', phone: '2025550100', email: 'test@globalboost.ai' };
    const order = { domain: name, years: 1, contact, roles: rules.contacts, nameservers: ['ns1.dnsfarm.org', 'ns2.dnsfarm.org', 'ns3.dnsfarm.org'], privacy: false, lock: rules.lock };
    const dry = await box.dryRegister(order);
    if (dry) (dry.code === 130 ? ok : note)('RegisterDomain, dry run' + (dry.code === 130 ? '' : `: ${dry.code} ${dry.message}`));
    const r = await box.register(order);
    if (r.code >= 200) {
      for (const i of r.issues) note(`${i.path}: ${i.message}`);
      bad(`RegisterDomain: ${r.code} ${r.message}`);
    }
    ok('RegisterDomain', `${r.code} ${r.message}`);
    const rec = await box.query(name);
    if (!rec) bad('QueryDomain does not find the domain that was just registered.');
    ok('QueryDomain', `until ${rec!.expiry}, ${rec!.status.join(', ')}, ${rec!.nameservers.join(' ')}`);
    const n = await box.setNameservers(name, ['ns1.dnsfarm.org', 'ns2.dnsfarm.org']);
    if (n.code < 200) ok('ModifyDomainNameservers');
    else note(`ModifyDomainNameservers: ${n.code} ${n.message}`);
  }
  console.log('\nDone.\n');
} catch (e) {
  bad((e as Error).message);
}
