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

## Settings

“Menu” in the side bar shows when the app last refreshed, and leads to Refresh and Settings. Settings holds the primary colour, the backgrounds, the categories with their colours, the Nextcloud folder and your name. Colours are kept in the database and are the same on all devices; light or dark is chosen per device. A colour that would make text hard to read is adjusted (`src/web/colors.ts`).

## Statements

| File | Status |
| --- | --- |
| DKB, PDF | Tested with a real statement |
| Any bank, CSV or Excel (.xlsx) with column titles | Tested with made-up files in the layouts of ING, Sparda/Volksbank and DKB, not yet with real exports |
| PayPal, CSV | Tested with made-up files in the layouts of public examples (activity and statement export), not yet with real ones. See below |
| Any other bank, PDF | Taught in the app, see below. Tested with made-up statements in three layouts and with the DKB one |
| Depot documents, PDF, CSV or Excel | Tested with made-up files and with anonymised examples from several banks, not yet with real ones. See below |

If a file has balances, opening balance plus all bookings must give the closing balance, or nothing from it is used. Files of one account (same IBAN) may overlap: each booking counts once, and the Files list says how many are also in another file. Where one statement ends and the next begins on the same day, both count.

**Teach a PDF:** a PDF of unknown layout gets a “Teach this format” button under Statements. Mark date, name and amount of two bookings, confirm or mark both balances and the IBAN, check the result, save. Which way the money went follows from the balances. The app stores the rule (`src/parsers/taught.ts`) and reads all PDFs of that layout with it, including those that failed before. A PDF that cannot be read is kept in the database until it can, so that it can be taught; scans cannot.

**Your folders** shows every file as it lies in Nextcloud, with what was read and what was not. Once a layout is taught, every file it fits is read. “Exclude folder” leaves out a folder with all its subfolders, “Ignore” a single file; both can be taken back under “Excluded”. Statements already read stay. Removing a statement that came from Nextcloud also excludes it, or the next refresh would bring it back.

**Remove a bank** under Bank accounts. All its statements and bookings go. Its folder in Nextcloud is excluded if nothing else is in it, otherwise its single files; “Read again” brings them back. A layout you taught and its entry under “Banks and rates” stay and have their own Remove.

**Add a bank in code:** write a `StatementParser` (`src/parsers/types.ts`), list it in `src/parsers/index.ts` before the general one, and add a test like those in `test/parsers.test.ts`. For CSV or Excel it is usually enough to add a column title in `src/parsers/table.ts`.

## Depot documents

Put them in the same folder or upload them. The app reads Wertpapierabrechnungen (purchase, sale, Sparplan), DKB's half-yearly Sparplan list, transfers in and out, and Depotauszüge. A security that is not in the portfolio yet is added by its ISIN. Dividend notes are accepted but add nothing.

- Shares times price must give the printed amount, or the file is refused.
- A purchase replaces the Sparplan estimate for it, and the same purchase typed in. The same order in two files counts once.
- A number of shares you entered, or one from a Depotauszug, holds on its day. Older purchases explain a part of it and add nothing.
- Depots at several banks are one portfolio, also with the same ETF at two of them. A Depotauszug only sets the shares at its own bank.
- A sale takes out the average price paid, not what you received for it. Gains already made are not shown.
- The matching payment on the bank account is a transfer to the portfolio, not spending.

Not read: bonds, crypto, cancellations (Storno), and some layouts, among them several from Commerzbank, Consorsbank, comdirect and Deutsche Bank. These files are listed under “Your folders” with the reason, if they are recognised as depot documents.

## PayPal

Download the activity as CSV. PayPal then is an account of its own with its balance, and its payments count at the store they went to. The bank's booking for the same amount, up to ten days after PayPal's, becomes a transfer to PayPal, so nothing counts twice. A PayPal booking on a bank statement that no line in the file explains keeps counting as before. Refunds take away from the store; money from friends is income.

Payments in another currency count with the euros PayPal took. One paid from a balance in that currency is left out. PayPal's PDF statements are not read.

## Foreign currencies

Amounts are in euros as the bank booked them. The fee of a cash machine abroad is printed in the local currency; it is converted with the rate in the same booking, and left out if there is none. CSV and Excel files with bookings in another currency are refused.

## All money together

The overview adds up bank accounts, Tagesgeld and portfolio for each day. Money that leaves one of your accounts and turns up in another within two weeks counts under bank accounts in between, also when no statement shows where it was. Bank accounts stay at the last known balance until the next statement. Under Bank accounts, each account is a bank account, Tagesgeld or not in the total. The averages use the last twelve months that statements cover completely.

## Bank accounts

All bank accounts in one chart, income over time below it, and the current balance of each account. A balance can be entered for today or for an earlier day that no statement with a balance covers. Later bookings are added to it, and the next statement with a balance takes over. For an account whose files print no balance, the days before are worked out backwards from its bookings.

## Tagesgeld

Each Tagesgeld account has its own balance, rates and Sparplan, and several can run at the same time. An imported account marked as Tagesgeld is listed under “Banks and rates” by itself; only its rate has to be added. On days its statements cover, their balance, bookings and interest count. After the last statement the calculation goes on with the rate you entered. A balance can be corrected for today or for any earlier day that no statement covers.

Lines from statements can be changed or left out under “Movements”, for Tagesgeld only; the statement stays as it is, and a changed line can be reset. A transfer out of a Tagesgeld account does not count if that account’s own statement covers the day and does not show it. If the chosen account never had the money, another one that had it is used, or the line is shown as not counted.

If the money of one account went on to another, choose “Moved on to …” there. Both are then the same money at one bank after the other: it leaves the first after its last statement, when the next one begins. “Count on its own” takes that back. “Switch bank or rate” does the same for a bank without statements.

Accounts are told apart by IBAN; without one in the file, all files of a bank are one account.

## Transfers between own accounts

Transfers in your own name are neither spending nor income. If the statements of both accounts are there, both halves are joined, up to five days apart. For the others, choose the other account once under “Between your accounts” on the overview. Transfers to a Tagesgeld account then become its deposits and replace the assumed Sparplan for the days your statements cover. A transfer to the portfolio is only shown, because the bank does not say what was bought; the depot documents do.

## Stores

`src/stores/brands.ts` lists about 200 known stores with the patterns that identify them. For all others, `src/stores/identify.ts` removes branch numbers, streets, places, company forms and thanks, so `CAFE BLEU GMBH 0042//KARLSRUHE/DE` and `SumUp *Cafe Bleu` become one store. What is still split can be merged in the app: open the store and enter the other one's name. That also applies to later statements.

## Outside services

- **Yahoo Finance** for prices of ETFs and shares, every three hours. It gets only the ISIN, ticker or fund name. This is not an official interface and may change; another source needs only the two functions of `PriceSource` in `src/server/prices.ts`.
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
