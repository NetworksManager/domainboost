/** What the browser and the server say to each other. One file, used by both. */
import type { TransferVerdict, Verdict } from './availability';
import type { Contact, FieldError } from './contact';

export type Mode = 'demo' | 'sandbox' | 'live';

export interface ShopTld {
  tld: string;
  usd: number;
  /** Boosts for one year. */
  price: number;
  transferUsd: number | null;
  transferPrice: number | null;
  maxYears: number;
  privacy: boolean;
  note?: string;
}

/** GET /api/config */
export interface ShopConfig {
  mode: Mode;
  /** Names this server in signed requests. */
  server: string;
  /** Unix seconds, so a browser with a wrong clock can still sign. */
  now: number;
  tlds: ShopTld[];
  /** Dollars for one BSTY. */
  rate: number;
  /** Why nothing can be bought right now, or null. */
  closed: string | null;
  confirmations: number;
  /** An order can be marked as paid without paying. Never true in live mode. */
  testPayments: boolean;
  /** Sandbox: every order costs this many boosts, whatever the shelf says. Null otherwise. */
  fixedAmount: number | null;
  /** Minutes a price holds. */
  holdMinutes: number;
  /** GlobalBoost Burner, for paying from another wallet. */
  burnerUrl: string;
}

export interface NameResult {
  name: string;
  label: string;
  tld: string;
  verdict: Verdict;
  /** Boosts for one year. Null when it is not for sale. */
  price: number | null;
  usd: number | null;
}

/** GET /api/check?name= */
export interface CheckReply {
  result: NameResult;
}
/** GET /api/suggest?label= */
export interface SuggestReply {
  results: NameResult[];
}

/** GET /api/transfer?name= */
export interface TransferReply {
  name: string;
  verdict: TransferVerdict;
  text: string;
  registrar: string | null;
  price: number | null;
  usd: number | null;
}

export type OrderKind = 'register' | 'transfer';

/** POST /api/orders, signed */
export interface NewOrder {
  kind: OrderKind;
  domain: string;
  years: number;
  privacy: boolean;
  contact: Contact;
  /** Transfers only: the code from the registrar the name is at now. */
  authCode?: string;
}

/**
 * 'awaiting': nothing or not enough has arrived. 'seen': enough is on its way
 * and waits for blocks. 'registering': paid, Domainbox is being asked. 'moving':
 * a transfer was accepted and takes days. 'done', 'failed' and 'expired' are final.
 */
export type OrderState = 'awaiting' | 'seen' | 'registering' | 'moving' | 'done' | 'failed' | 'expired';

export type FailReason = 'taken' | 'refused' | 'underpaid' | 'price-moved' | 'transfer-rejected' | 'operator';

export interface Refund {
  /** Boosts. */
  amount: number;
  reason: FailReason | 'overpaid';
  to: string;
  /** Set once the shop has sent it. */
  txid: string | null;
}

/** GET /api/orders/:id. Holds nothing private: whoever has the id may see how far it is. */
export interface OrderView {
  id: string;
  kind: OrderKind;
  domain: string;
  years: number;
  privacy: boolean;
  usd: number;
  /** Boosts to pay. */
  amount: number;
  /** Where to pay. Null in a sandbox without an address: there is nothing to pay then. */
  address: string | null;
  createdAt: number;
  /** The price holds until then. Unix seconds. */
  expiresAt: number;
  state: OrderState;
  /** Boosts that have arrived, settled or not. */
  received: number;
  confirmations: number;
  confirmationsNeeded: number;
  txids: string[];
  /** YYYY-MM-DD, once the registry has said so. */
  expiry: string | null;
  /** Paid, but the shop or the registry is taking longer than it should. */
  delayed: boolean;
  /** What the registry said, when it said no. */
  message: string | null;
  reason: FailReason | null;
  refund: Refund | null;
}

/** GET /api/domains, signed */
export interface OwnedDomain {
  domain: string;
  orderId: string;
  kind: OrderKind;
  state: OrderState;
  since: number;
  expiry: string | null;
}

/** GET /api/domains/:name, signed. Read live from Domainbox. */
export interface DomainDetails {
  domain: string;
  /** OK, HOLD, EXPIRED, VERIFIED, UNVERIFIED. */
  status: string[];
  created: string | null;
  expiry: string | null;
  locked: boolean;
  privacy: boolean;
  nameservers: string[];
  registrant: { name: string; organisation: string; email: string } | null;
}

export interface ApiError {
  error: string;
  code?: 'invalid' | 'taken' | 'closed' | 'auth' | 'clock' | 'busy' | 'missing' | 'upstream';
  fields?: FieldError[];
  /** Server time, sent with code 'clock'. */
  now?: number;
}
