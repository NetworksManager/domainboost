<p align="center">
  <img src="public/brand/globalboost-icon.png" width="96" height="96" alt="GlobalBoost">
</p>

<h1 align="center">DomainBoost</h1>

<p align="center">
  Find a name. Hold to pay in BSTY. It is yours.<br>
  No account, no password. The key your names belong to stays in your browser.
</p>

<p align="center">
  <img src="docs/screens.webp" width="930" alt="Searching for a name, paying 467 BSTY for it, the payment settling, and the finished name">
</p>

Type a name and see at once whether it is free, under which endings, and what it costs in BSTY. Look over the summary, press and
hold, and the payment goes out the way it does in [GlobalBoost Burner](https://github.com/NetworksManager/globalboost-burner-wallet),
which this app is built from. When the payment is in a block, the name is registered through
[Domainbox](https://www.domainbox.com).

> **Status.** The whole flow runs and is tested against a stand-in that speaks Domainbox's SOAP. It has **not** talked to the real
> Domainbox yet, in the sandbox or live. `npm run domainbox:check` is the first thing to run once you have credentials. See
> [What was tested, and what was not](#what-was-tested-and-what-was-not).

## Try it in a minute

```sh
npm install
npm run dev:demo      # http://localhost:5173
```

The demo needs no accounts. The coins and the registry are made up; the key, the signatures, the SOAP client and the order
handling are the real code. Node.js 20.12 or newer.

Some names steer the demo: one ending in `taken` is taken, `premium` costs extra, `slow` gets no answer, `refused` passes the check
and is then turned down (to see a refund), `locked` cannot be moved.

## Sandbox setup

1. Copy `.env.example` to `.env` and fill in the three values of your **sandbox** reseller account:

   ```sh
   DOMAINBOX_MODE=sandbox
   DOMAINBOX_RESELLER=...
   DOMAINBOX_USERNAME=...
   DOMAINBOX_PASSWORD=...
   ```

2. Ask Domainbox whether it works. This reads the service description, logs in and checks a name:

   ```sh
   npm run domainbox:check
   npm run domainbox:check -- --register some-test-name.com   # registers it in the sandbox, changes its nameservers
   ```

3. Start the shop:

   ```sh
   npm run dev                          # http://localhost:5173, restarts on changes
   npm run build && npm start           # or the finished thing, http://127.0.0.1:8787
   ```

In the sandbox an order can be marked as paid with one hold, so nothing has to be spent. To try a **real** payment with small change,
set `BSTY_XPUB` and `SANDBOX_AMOUNT_BSTY=0.01`.

## Settings

All of them live in `.env`. What is missing is listed when the server starts.

| Variable | What it is | Default |
|---|---|---|
| `DOMAINBOX_MODE` | `sandbox` or `live` | `sandbox` |
| `DOMAINBOX_RESELLER`, `DOMAINBOX_USERNAME`, `DOMAINBOX_PASSWORD` | The Domainbox login. Sandbox and live are separate accounts | required |
| `BSTY_XPUB` | Public account key or descriptor. Every order gets an address of its own | |
| `BSTY_ADDRESS` | Or one address for all orders, told apart by the last digits of the amount | |
| `BSTY_USD` | Dollars one BSTY counts for | required in live mode |
| `BSTY_USD_URL`, `BSTY_USD_PATH`, `BSTY_USD_MIN`, `BSTY_USD_MAX` | Or read it from a JSON address, within limits | |
| `BSTY_CONFIRMATIONS` | Blocks on a payment before the name is registered | 1, live 2 |
| `HOLD_MINUTES` | How long a price holds | 30 |
| `SANDBOX_AMOUNT_BSTY` | Sandbox only: every order costs this | |
| `DEFAULT_NAMESERVERS` | Where new names point until their owner changes it | Domainbox DNS |
| `PRICES_FILE` | Dollars per name and year | `config/prices.json` |
| `ORDPOOL_URL`, `BURNER_URL` | The chain server, and the wallet that payment links open | globalboost.ai |
| `HOST`, `PORT`, `TRUST_PROXY`, `DATA_DIR` | Where it listens, and where orders are kept | `127.0.0.1:8787`, `data` |
| `ADMIN_TOKEN` | Turns on `npm run orders` | off |

### Prices

`config/prices.json` holds dollars per year for each ending. **The numbers in it are examples, not what Domainbox charges you.** Its API
has no price list for ordinary names, so yours have to be put in by hand, above what your account is billed. Live mode refuses to
start until the file says `"reviewed": true`.

To sell another ending, add a line. Endings whose registries want more than a name and an address (`.us`, `.uk`, `.de`, `.nyc` and
others, see `src/core/tlds.ts`) are refused even with a price. Premium names are recognized and not sold, because their price is not known.

**About the rate.** BSTY is traded in small amounts and price sites disagree by a factor of several. Whoever can move the price you
read can buy names at a discount. A rate you set yourself is the safe choice; one from the web is only believed between `BSTY_USD_MIN`
and `BSTY_USD_MAX`, and sales stop when it is missing for an hour.

## How payment works

```
 browser                      DomainBoost server                 GlobalBoost        Domainbox
    │  order, signed              │                                   │                 │
    ├────────────────────────────►│  is it free? is everything right? │                 │
    │                             ├──────────────────────────────────────────────────►│
    │  address, amount, 30 min    │                                   │                 │
    │◄────────────────────────────┤                                   │                 │
    │  hold: signed transaction   │                                   │                 │
    ├────────────────────────────►├──────────────────────────────────►│                 │
    │                             │  every 8 s: has it arrived?       │                 │
    │                             ├──────────────────────────────────►│                 │
    │                             │  enough blocks: RegisterDomain    │                 │
    │                             ├──────────────────────────────────────────────────►│
    │  yours until ...            │                                   │                 │
    │◄────────────────────────────┤                                   │                 │
```

- **Before anybody pays**, the name is checked live, the details are checked field by field, and where Domainbox offers it the whole
  registration is run as a dry run.
- **From this burner:** the transaction is built and signed first, then shown in full. Holding the button sends exactly that one.
  **From another wallet:** QR code, address and amount, or one tap to open GlobalBoost Burner with everything filled in.
- **The payment counts** once it has the number of blocks in `BSTY_CONFIRMATIONS`. Several payments add up. A payment that comes after
  the price ran out still works while it covers the price of that moment.
- **The name is registered once.** The order is on disk as "registering" before the command goes out. If the answer is lost, or the
  server restarts in the middle, Domainbox is asked whether the name is in the account before anything is tried again.
- **When it cannot be done** (somebody was faster, the registry said no, too little arrived), the order says so and a refund is due to
  the burner that placed it.

The server never has a key that can spend: not the buyer's, and not yours. That is also why **refunds are sent by hand**:

```sh
npm run orders                            # refunds to send (with the command for GlobalBoost Core), orders that are stuck
npm run orders -- refunded <id> <txid>    # tell the buyer it was sent
npm run orders -- retry <id>              # for example after topping up the Domainbox account
npm run orders -- stop <id>               # give an order up; what was paid becomes a refund
```

With `BSTY_ADDRESS` instead of `BSTY_XPUB`, only a payment of the exact amount is recognized. Anything else has to be matched by hand.

## Who owns a name

The key in the buyer's browser. There are no accounts: every request about a name is signed with that key, and only the key that paid
for a name can see or change it. The key is made on the first visit, encrypted at rest the way GlobalBoost Burner does it, and can be
locked with a PIN.

So the app keeps asking for a backup until there is one. The file is encrypted with a passphrase, and GlobalBoost Burner opens it too.

The registries' own rules still apply: they hold the owner's name and address, send an email that has to be confirmed, and the
reseller account is what Domainbox sees.

## Going live

- [ ] `npm run domainbox:check` passes with the **live** login.
- [ ] Your prices are in `config/prices.json`, with `"reviewed": true`. If your account is billed for WHOIS privacy, they cover it.
- [ ] `BSTY_XPUB` is from a wallet whose keys are not on the server. The first address shown matches the wallet's first.
- [ ] `BSTY_USD` is set, and somebody keeps an eye on it.
- [ ] The Domainbox account has money on it. Orders wait when it runs out, and the log says so.
- [ ] `ADMIN_TOKEN` is set, and somebody runs `npm run orders` every day.
- [ ] **`data/live` is backed up.** It is the only record of which key owns which name. Without it buyers cannot manage their names.
- [ ] One name was bought with real BSTY, by you.
- [ ] Then set `DOMAINBOX_MODE=live` and restart. Test payments are gone, in the interface and on the server.

### Hosting

`npm run build` makes `dist/` (the app) and `dist-server/` (the server, one file, no `node_modules` needed). `npm start` serves both.

- It has to **keep running**, because it watches for payments. A small VPS is right. GitHub Pages cannot run it, and shared hosting that
  puts idle Node apps to sleep will miss payments until somebody visits.
- Put it behind HTTPS with a proxy such as Caddy (`domainboost.example { reverse_proxy 127.0.0.1:8787 }`) or nginx, and set
  `TRUST_PROXY=1`. Without HTTPS browsers do not allow the key storage.
- Give it a **domain of its own**. Browser storage belongs to the address, so another app on the same address could read the keys, and
  keys do not follow when the address changes.
- Run one copy. Orders are files in one folder.

## What it does not do yet

| | |
|---|---|
| **Renewing** | A name runs out after the years that were paid. The app shows the date. Renewing means doing it in the Domainbox portal for now, so build this before the first names come due. |
| **Leaving** | Names are locked against transfer. Unlocking one and handing out its transfer code is done in the portal. ICANN expects owners to get this on request. |
| **Changing who it is registered to** | On generic endings a new name, organization or email needs `TradeDomain`, with both sides agreeing by email. `ModifyDomainContacts` is refused for that. |
| **DNS records** | Only nameservers can be set. |
| **Letters outside a to z** | Names like `münchen.com` are not taken. |

When a transfer is turned down, Domainbox gives its fee back only after `CancelTransfer`, which is left to the portal.

## How it is built

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the parts, the decisions behind them, and what was learned about Domainbox's API.

```
src/ui       React screens and components          server/app.ts        HTTP routes, who is asking
src/state    app state, the only code with keys     server/orders        the life of an order
src/core     pure logic, shared with the server     server/domainbox     SOAP client, WSDL reader
src/chain    requests to our server                 server/demo          stand-ins for the registry and the chain
```

```sh
npm test                                          # 114 tests, no network
DOMAINBOX_WSDL=saved.wsdl npm test                # also holds every request against a saved copy of Domainbox's WSDL
npm run typecheck
```

### What was tested, and what was not

**Tested:** the SOAP client against a stand-in that keeps Domainbox's envelopes, codes and habits; every request against an older saved
copy of the live WSDL (2020 or before); lost answers, restarts, two buyers for one name, short, late and double payments; signatures and replay; Taproot
addresses against the vectors of BIP86. The whole purchase, a transfer, backup and restore were run in Chrome on phone and desktop sizes.

**Not tested:** the real Domainbox, sandbox or live. A payment on the real GlobalBoost chain. Safari and Firefox. Nobody outside has
reviewed the code.

## License

MIT. Keys, vault, payments, interface parts and styles come from GlobalBoost Burner, also MIT.
