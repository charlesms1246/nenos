# Nenos

**One company account. A card for everyone.**

A company puts USDC in one account on Solana. Budgets branch out from it as a tree of seats. Everyone gets their own [Vibed](https://vibed.cards) virtual card, and a Solana program checks the seat's own limit and every limit above it before a dollar leaves the company account.

Small loads need nobody else. Larger ones go to the first person above who may sign for that much. Budgets belong to seats, so when people join, move or leave, the seat keeps its limit and the team below carries on.

**[Try it with test money](https://nenos.charlesms.dev)**: no wallet and no sign-up. You get a made-up company and play everyone in it. Sign up with a name and a password to come back to it later. In this public demo, a stand-in takes the place of Vibed.

> **Test money only.** The program runs on devnet and has not been audited. Do not put real money in it.

## How a load works

1. Sam asks for $50 on their virtual card.
2. The card service creates the payment at Vibed and builds the transaction.
3. Sam signs. If the amount is above Sam's signing limit, the nearest manager above signs instead.
4. The program checks Sam's limit and every limit above it, up to the whole company. If one is too low, nothing moves.
5. USDC goes from the company account to Vibed, and Vibed puts it on Sam's card.

A limit is given back only when USDC returns to the company account in the same instruction.

## What else it does

- Someone above an empty seat can send an invite link. It works once and gives no access: the person above still compares the wallet address and signs.
- A person's time in a seat can end on a date. The team below carries on.
- Purchases can have a note, a category and a receipt. Receipts are switched off in the public demo.
- Payments that repeat are listed, also when someone leaves. This is a guess from names, amounts and dates.
- [Check it yourself](https://nenos.charlesms.dev/proof): live figures from Solana, the hash of the program's code, and what was tested where.

## What it cannot do

- It cannot block a shop or a kind of purchase.
- It cannot pull money back off a card. Removing someone freezes their card.
- It cannot prove that a payment address belongs to Vibed. A separate alarm compares every payment with Vibed's records and reports a mismatch after the money has moved.

Not tried yet: a real card from Vibed or real money, a wallet app such as Phantom or Solflare (our tests sign with keys of their own), an audit by somebody outside, and messages or one-time codes that Vibed sends by itself, because its sandbox gave us neither.

## Parts

| Folder | What it is |
|---|---|
| `programs/nenos` | The Solana program: company account, seats, limits, loads |
| `packages/client` | TypeScript client for the program |
| `apps/card-service` | Holds the Vibed key and our Solana key. Creates payments, co-signs loads, freezes cards |
| `apps/web` | The website for owners, managers and members. Holds no key that moves money |
| `apps/owner-tool` | Command-line tool for the owner. Withdraws everything without any server of ours |
| `apps/alarm` | Watches the chain from a separate place |
| `apps/demo` | Makes a made-up company for each visitor of the public trial |
| `tests` | Attacks, a stand-in for Vibed, and tests of the whole system |

## Run it on your computer

You need Node 22, pnpm 9, Rust from [rustup](https://rustup.rs), Solana and Anchor. Tried with Node 22.24, Solana 4.5.2 and Anchor 1.2.2. If you also have Rust from Homebrew, put rustup's first: `export PATH="$HOME/.cargo/bin:$PATH"`.

```sh
pnpm install
anchor build -- --features test-mint
```

Anchor may say "Program ID mismatch", because the program's key file is not in this repository. Ignore it, and do not run `anchor keys sync`: that would change the program id in the source.

Start a local Solana node, the services and a made-up company. This keeps running:

```sh
cd apps/web
pnpm northwind
```

It prints a command that starts the site. Run that in a second terminal, also in `apps/web`. The site first shows its sign-in page. To look around as Priya, Sam or someone else without a wallet, open the browser's console on the site and set the test token that was printed for them, then reload:

```js
document.cookie = "nenos=<token>"
```

Run the tests from the main folder:

```sh
CHROMIUM="<a Chromium-based browser>" tests/all.sh   # everything but the two below
(cd tests/cpi-caller && cargo build-sbf) && (cd tests/program && npm install && npm test)
(cd tests/squads && npm install && npm test)   # needs the internet: reads the Squads program from devnet
```

In all of these, a stand-in takes the place of Vibed. `apps/demo/devnet.sh` runs the public demo on devnet, and with `--sandbox` on Vibed's own sandbox. The settings of the card service are listed in `apps/card-service/.env.example`. The website can also send browser notices when `PUSH_KEY` and `PUSH_CONTACT` are set (see `apps/web/lib/push.ts`). They are off in the public demo and have not been tried with a real push service.
