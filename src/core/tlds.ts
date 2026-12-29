/**
 * What is different about each ending. Prices live in config/prices.json; this
 * file only knows rules, so that a shop can add an ending by adding a price.
 *
 * Contacts: since 2025 most generic registries take the registrant only, and a
 * few also want a technical contact. Domainbox publishes the list ("TLD
 * Enablement Timelines"). An ending that is not known here gets all four, which
 * Domainbox trims with a warning where a registry does not want them.
 */
export type ContactRole = 'Registrant' | 'Admin' | 'Tech' | 'Billing';

export interface TldRules {
  contacts: ContactRole[];
  /** Longest registration, in years. */
  maxYears: number;
  /** The registry allows a privacy service in front of the registrant. */
  privacy: boolean;
  /** The registry supports the transfer lock. */
  lock: boolean;
  /** Something the buyer should know before paying. */
  note?: string;
}

const REGISTRANT: ContactRole[] = ['Registrant'];
const WITH_TECH: ContactRole[] = ['Registrant', 'Tech'];
const ALL: ContactRole[] = ['Registrant', 'Admin', 'Tech', 'Billing'];

/** Endings from Domainbox's list that need the registrant and nothing else. */
const REGISTRANT_ONLY = new Set(
  ('com net org info biz xyz online site store tech space website fun host press live life world today network digital email agency studio media ' +
    'money finance fund cash capital ventures exchange group global international solutions services systems technology software tools company ' +
    'business center community social events tours coffee pizza restaurant photography gallery design club shop cloud blog vip work ' +
    'team academy school training education games run rocks ninja guru expert consulting partners holdings gold diamonds dev how').split(' '),
);
/** The ones that also want a technical contact. */
const TECH_TOO = new Set(['art', 'best', 'co.com', 'com.se', 'fm', 'gr.com', 'inc', 'london', 'luxury', 'qpon', 'ru.com', 'ruhr', 'sa.com', 'saarland', 'za.com']);

const SPECIAL: Record<string, Partial<TldRules>> = {
  dev: { note: 'Browsers open .dev names over HTTPS only, so a site there needs a certificate. Most hosts add one by themselves.' },
  io: { maxYears: 1, lock: false },
};

/**
 * Endings that need more than a name and an address: proof of a profession, a
 * place, or answers to registry questions. Nothing here asks for those, so they
 * are refused even when somebody gives them a price.
 */
const NEEDS_MORE = new Set(
  ('uk co.uk org.uk me.uk us eu be es at de fr yt tf pm re wf it jp lv cat pro nl ca xxx adult porn law nyc scot wien archi bio ceo tel ' +
    'audio blackfriday christmas click diet gift guitars help hiphop hosting juegos link photo pics property sexy tattoo').split(' '),
);

export const canSell = (tld: string): boolean => !NEEDS_MORE.has(tld);

export function rulesFor(tld: string): TldRules {
  const contacts = REGISTRANT_ONLY.has(tld) ? REGISTRANT : TECH_TOO.has(tld) ? WITH_TECH : ALL;
  return { contacts, maxYears: 10, privacy: true, lock: true, ...SPECIAL[tld] };
}
