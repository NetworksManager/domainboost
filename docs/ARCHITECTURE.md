# Architecture

How DomainBoost works inside, and why. The user's side is in the [README](../README.md).

## The parts

```
                     your browser                                          the server
┌──────────────────────────────────────────────┐      ┌──────────────────────────────────────────────────┐
│ src/ui       Search, Get, Order, Domains,    │      │ server/app.ts       routes, limits, signatures   │
│              Bring, Burner, Backup, More     │      │      │                                           │
│    │                                         │      │ server/orders       engine.ts  states, payment,  │
│ src/state    store.ts    no secrets          │      │      │                         exactly once      │
│    │         actions.ts  the vault, signing  │      │      │              store.ts   one file an order │
│    │                                         │ HTTPS│      │                                           │
│ src/chain    shop.ts     our server     ─────┼──────┤ server/domainbox    client.ts, wsdl.ts, xml.ts ──┼──► Domainbox
│              wallet.ts   coins, broadcast    │      │ server/ordpool.ts   what arrived, tip ───────────┼──► Ordpool GlobalBoost
│                                              │      │ server/payto.ts     addresses from an xpub       │
│ src/core     pure logic ◄────────────────────┼──────┤ server/pricing.ts   dollars to boosts            │
└──────────────────────────────────────────────┘      └──────────────────────────────────────────────────┘
```

`src/core` has no React and no network code. The server imports it, so both sides read a domain name, check an address and work out a
price with the same functions.

**The browser talks to one address only.** Chain questions go through the server too, limited to the handful a wallet asks. The
Content-Security-Policy holds the app to that.

### What came from GlobalBoost Burner

| | |
|---|---|
| As it was | `crypto.ts`, `names.ts`, `router.ts`, `QR.tsx`, `PinPad.tsx`, `tokens.css` |
| Trimmed to one chain | `keys.ts`, `networks.ts`, `format.ts`, `uri.ts`, `ui.tsx`, `Coin.tsx`, `Backup.tsx`, `app.css` |
| Trimmed to payments | `tx.ts`: same rules, same preview, no inscription, sweep or swap builders |
| Extended | `vault.ts`: also keeps the registrant details, sealed. Backup files stay compatible |
| Same idea, new code | the store, the actions, hold to confirm, sign first and show that |

## Who is asking

An `Authorization` header with a BIP340 signature over the server's id, method, path, body hash, time and a number used once, under its
own tag (`src/core/auth.ts`). The server remembers used numbers for as long as a signature is valid (five minutes), and tells a browser
with a wrong clock what time it is.

A name belongs to the key of the **latest** order that got it. If it runs out and somebody else registers it, the earlier key has no say
any more.

An order can be looked at by whoever knows its id (128 random bits). It shows no personal details.

## The life of an order

```
 awaiting ──► seen ──► registering ──► done
    │                      │   └─────► moving ──► done      (transfers)
    └──► expired           └──► failed, with a refund to send
```

**Money.** Each order has its own address, derived from the account's public key. An address that ever received anything is stepped over,
and payments older than the order are ignored: if the data folder is lost and the count starts over, an old payment cannot pay a new
order. Unpaid orders are watched for a week, finished ones for a day.

**Exactly once.** `registering` is written to disk before `RegisterDomain` is sent. After a lost answer, a timeout or a restart:

1. `QueryDomain`: is the name in our account, made since this order, and not another order's? Then it is done.
2. `CheckDomainAvailability`: is it still free? Then try again, a little later each time.
3. Neither: it went to somebody else, and a refund is due.

Codes that will not change by asking again (invalid parameters, unsupported) end the order. Everything else (no funds, no connection,
system errors) waits and is tried again, while the buyer reads that their payment is safe.

**Personal details** are in the order file only until the name is registered, or for the week an unpaid order is watched. They are never logged.

## Domainbox

SOAP 1.2, written by hand in `client.ts` instead of generated from the WSDL: nine commands, whose shapes are documented and stable.
Things worth knowing, some of them not in the manual:

- **The address is `/DomainboxAPI.asmx`**, not the root of the site. It is read from the WSDL at start. An address on another host than the
  one asked is ignored, so that the sandbox can never point at live.
- **The namespace is `https://live.domainbox.net/`** in the manual's examples and in the live WSDL. It is read from the WSDL too, in case
  the sandbox has its own.
- **Unknown elements are skipped without a word.** That is how .NET's SOAP reader works. A misspelled field is simply not there. So every
  request is compared with the WSDL, and what it does not know is logged.
- **`validateOnly` is therefore dangerous.** It is documented for the JSON interface. The copy of the WSDL we have seen (2020 or before) does not list it. Sent
  to a service that does not know it, a dry run of `RegisterDomain` skips the option and **registers the name for real, on your bill**.
  DomainBoost only sends it when the WSDL lists it, and turns dry runs off for good if one ever comes back as anything but "validation
  successful" (130). Without it, orders rely on DomainBoost's own checks.
- **`AvailabilityStatus` has a value even when the question failed.** It counts only when `ResultCode` starts with 1, and only 0 is offered
  for sale. 7 and 9 are guesses from zone files.
- **`ErrorDetail`** is read wherever it is, item by item, and each path is turned into the form field it belongs to. When it is missing, the
  path in front of `ResultMsg` is used.
- **Contacts.** Most generic registries take only the registrant since 2025, some also a technical contact. If a dry run says another one is
  missing, it is added and tried again.
- **`AutoRenew` is always off.** Domainbox would renew on the reseller's account, and nobody has paid for that.
- **`ModifyDomainNameservers` has no dry run**, so its input is checked before it goes out.

## What this protects against, and what it does not

| Threat | What is done | What remains |
|---|---|---|
| Somebody else's request about your name | Signed requests, bound to server, path, body and time | A stolen or lost key. Hence the backup, and the PIN |
| A registration without a payment | Blocks are counted by the server. Test payments do not exist in live mode | A deep reorganization of the chain. Raise `BSTY_CONFIRMATIONS` for more certainty |
| Being billed twice | See "exactly once" | |
| A price source that is wrong or pushed | A rate set by hand, or limits around one from the web | Limits that are too wide |
| A break-in on the server | No spending key there | Domainbox credentials and open orders are there. An intruder could register and redirect names, or show buyers another address to pay to |
| Malicious code on the app's own address | Strict Content-Security-Policy, no third-party script | True of every browser wallet: keep pocket money in it |
