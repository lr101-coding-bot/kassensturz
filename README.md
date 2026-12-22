# Kassensturz

Where did my money go, store by store, and what do I own right now? Reads bank statements from a Nextcloud folder or by upload, follows ETF prices, and calculates Tagesgeld interest.

## Run it

The image is `ghcr.io/lr101-coding-bot/kassensturz:latest`, built from `main` by GitHub Actions.

```sh
cp .env.example .env      # set DOMAIN
mkdir data                # must belong to user id 1000
docker compose up -d
```

`compose.yaml` expects a Traefik that signs people in with a middleware (`SSO_MIDDLEWARE`). The app then has no password of its own (`AUTH=proxy`) and publishes no port, because whoever reaches it directly is let in. Everyone the middleware admits sees the same data, so limit it to the people who should.

Without such a proxy, set `APP_PASSWORD` (at least 12 characters) instead of `AUTH=proxy`, and the app asks for it.

Everything is in one SQLite file, `data/kassensturz.db`. Back up that folder. It holds your bookings and, if you connect Nextcloud in the app, its app password.

## Statements

| File | Status |
| --- | --- |
| DKB, PDF | Tested with a real statement |
| Any bank, CSV or Excel (.xlsx) with column titles | Tested with made-up files in the layouts of ING, Sparda/Volksbank and DKB, not yet with real exports |
| Any other bank, PDF | Taught in the app, see below. Tested with made-up statements in three layouts and with the DKB one |
| Depot statements | Not yet |

If a file has balances, opening balance plus all bookings must give the closing balance, or nothing from it is used. Files of one account (same IBAN) may overlap: each booking counts once, and the Files list says how many are also in another file. Where one statement ends and the next begins on the same day, both count.

**Teach a PDF:** a PDF of unknown layout gets a “Teach this format” button under Statements. Mark date, name and amount of two bookings, confirm or mark both balances and the IBAN, check the result, save. Which way the money went follows from the balances. The app stores the rule (`src/parsers/taught.ts`) and reads all PDFs of that layout with it, including those that failed before. A PDF that cannot be read is kept in the database until it can, so that it can be taught; scans cannot.

**Files that were not read** are listed by Nextcloud folder. Once a layout is taught, every file it fits moves to the statements that were read. “Exclude folder” leaves out a folder with all its subfolders, “Ignore” a single file; both can be taken back under “Excluded”. Statements already read stay. Removing a statement that came from Nextcloud also excludes it, or the next refresh would bring it back.

**Add a bank in code:** write a `StatementParser` (`src/parsers/types.ts`), list it in `src/parsers/index.ts` before the general one, and add a test like those in `test/parsers.test.ts`. For CSV or Excel it is usually enough to add a column title in `src/parsers/table.ts`.

## All money together

The overview adds up bank accounts, Tagesgeld and portfolio for each day. Bank accounts need a balance in the statement and stay at the last known one until the next statement. Under Statements, Accounts, each account is a bank account, Tagesgeld or not in the total. The averages use the last twelve months that statements cover completely.

## Tagesgeld accounts with statements

An account marked as Tagesgeld counts there and no longer as a bank account. If its bank is also entered under “Banks and rates”, it is taken for the same money: on days its statements cover, their balance, bookings and interest replace the calculation, which goes on after the last statement. Otherwise it is added as a separate account. The Tagesgeld page shows which one applies and lets you change it. Accounts are told apart by IBAN; without one in the file, all files of a bank are one account.

## Transfers between own accounts

Transfers in your own name are neither spending nor income. If the statements of both accounts are there, both halves are joined, up to five days apart. For the others, choose the other account once under “Between your accounts” on the overview. Transfers to Tagesgeld then become its deposits and replace the assumed Sparplan for the days your statements cover. A transfer to the portfolio is only shown, because the bank does not say what was bought.

## Stores

`src/stores/brands.ts` lists about 200 known stores with the patterns that identify them. For all others, `src/stores/identify.ts` removes branch numbers, streets, places, company forms and thanks, so `CAFE BLEU GMBH 0042//KARLSRUHE/DE` and `SumUp *Cafe Bleu` become one store. What is still split can be merged in the app: open the store and enter the other one's name. That also applies to later statements.

## Outside services

- **Yahoo Finance** for ETF prices, every three hours. It gets only the ISIN, ticker or fund name. This is not an official interface and may change; another source needs only the two functions of `PriceSource` in `src/server/prices.ts`.
- **Your Nextcloud**, read only.

## Develop

Node 24 or newer.

```sh
npm install
npm run dev      # http://127.0.0.1:5173 with made-up data
npm test
npm run check    # types
scripts/dev/preview.sh start --slug my-slug
```
