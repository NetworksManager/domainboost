/**
 * The only way out of the browser: requests to our own server. Domain questions
 * go to Domainbox from there, chain questions to Ordpool. Requests about the
 * owner's domains are signed by the caller (see state/actions.ts).
 */
import type { ApiError, CheckReply, DomainDetails, NewOrder, OrderView, OwnedDomain, ShopConfig, SuggestReply, TransferReply } from '../core/api';
import type { FieldError } from '../core/contact';

export class ShopError extends Error {
  constructor(
    message: string,
    /** 0: nothing answered. */
    public status: number,
    public code?: ApiError['code'],
    public fields: FieldError[] = [],
    public now?: number,
  ) {
    super(message);
  }
}

/** Makes the Authorization header for a request. */
export type Sign = (method: string, path: string, body: string) => Promise<string>;

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT';
  body?: unknown;
  sign?: Sign;
  signal?: AbortSignal;
  timeout?: number;
}

export async function request<T>(path: string, o: RequestOptions = {}): Promise<T> {
  const method = o.method ?? 'GET';
  const body = o.body === undefined ? '' : JSON.stringify(o.body);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (o.sign) headers.Authorization = await o.sign(method, path, body);
  const patience = AbortSignal.timeout(o.timeout ?? 35_000);
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: body || undefined, signal: !o.signal ? patience : 'any' in AbortSignal ? AbortSignal.any([o.signal, patience]) : o.signal, credentials: 'omit', cache: 'no-store' });
  } catch (e) {
    if (o.signal?.aborted) throw e;
    throw new ShopError((e as Error).name === 'TimeoutError' ? 'The server took too long to answer.' : 'Could not reach DomainBoost. Check your connection.', 0);
  }
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    if (res.ok) return text as T; // a raw transaction is plain text
  }
  if (!res.ok) {
    const e = data as ApiError | null;
    throw new ShopError(e && typeof e === 'object' && typeof e.error === 'string' ? e.error : `Server error ${res.status}`, res.status, e?.code, e?.fields, e?.now);
  }
  return data as T;
}

const q = encodeURIComponent;

export const shop = {
  config: () => request<ShopConfig>('/api/config'),
  check: (name: string, signal?: AbortSignal) => request<CheckReply>(`/api/check?name=${q(name)}`, { signal }),
  suggest: (label: string, similar: boolean, signal?: AbortSignal) => request<SuggestReply>(`/api/suggest?label=${q(label)}${similar ? '&similar=1' : ''}`, { signal }),
  transfer: (name: string) => request<TransferReply>(`/api/transfer?name=${q(name)}`),
  order: (id: string) => request<OrderView>(`/api/orders/${id}`),
  testPayment: (id: string) => request<OrderView>(`/api/orders/${id}/test-payment`, { method: 'POST' }),
  place: (o: NewOrder, sign: Sign) => request<OrderView>('/api/orders', { method: 'POST', body: o, sign, timeout: 90_000 }),
  domains: (sign: Sign) => request<OwnedDomain[]>('/api/domains', { sign }),
  domain: (name: string, sign: Sign) => request<DomainDetails>(`/api/domains/${name}`, { sign }),
  setNameservers: (name: string, nameservers: string[], sign: Sign) => request<{ nameservers: string[] }>(`/api/domains/${name}/nameservers`, { method: 'PUT', body: { nameservers }, sign, timeout: 60_000 }),
};
