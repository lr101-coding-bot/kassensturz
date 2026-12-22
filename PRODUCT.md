# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack
Runs as one Docker container on the user's own server (confirmed). TypeScript on Node (Hono, built-in SQLite), React frontend built with Vite.

## Users
One person in Germany with accounts at several banks, checking their own money every now and then on laptop or phone. (Single user is inferred, not confirmed.)

## Product Purpose
Answer "where did my money go, by store?" and "what do I own right now?" without keeping numbers up to date by hand. Bank statements arrive in a Nextcloud folder; Refresh reads the new ones.

## Positioning
Spending is organised by store (Aldi, Amazon), not by category. Categories are groups of stores the user makes afterwards.

## Capabilities and Constraints
- One parser per bank and format (PDF, Excel, CSV); adding a bank means adding one parser. First: DKB. Next: Sparda, ING (two bank accounts plus depot).
- Source: one Nextcloud folder. A Refresh button imports only files not seen before.
- Views by month, year and lifetime.
- Portfolio: number of shares per ETF plus Sparplan; value calculated from market prices.
- Tagesgeld: interest rate, Sparplan and deposits; balance calculated from the rate. The bank can be switched every few months, keeping history. Several accounts run at the same time (confirmed).
- Manual one-off corrections for portfolio and Tagesgeld, for today or a day in the past. Lines read from statements can be changed or left out (confirmed).
- Money received from other people counts as income (confirmed).
- PayPal is an account with its own balance. Its payments replace the bank's “PayPal” bookings, which become transfers (confirmed).
- Transfers between own accounts are neither spending nor income.
- ETF Sparplan: estimate fractional shares at the day price, mark as estimated, replace when an ING statement arrives (confirmed).
- Cash withdrawals count as spending under a store called Cash; ATM fees are listed separately as bank fees (confirmed).
- English UI, German bank terms kept, amounts formatted 1.234,56 € (confirmed).
- Overview: key figures first, then all money together as a stacked chart (bank accounts, Tagesgeld, portfolio), then spending (confirmed).
- A store opens its own page; only categories and regular bills unfold in the table (confirmed).
- Bank accounts is the second page: all accounts in one chart, then income over time, then the current balance of each, which can be changed (confirmed).
- Bank accounts, Portfolio and Tagesgeld begin with four figures of the same kind: value today, what was paid in, what it earned, and the amount per month (confirmed). The portfolio names no bank, because it is at several (confirmed).
- Stores too small for a readable tile are summed up as “Others” (confirmed), in a line below the tiles like the regular bills.
- One period filter (Month, Year, All; Year by default) for Overview, Bank accounts, Portfolio and Tagesgeld together. Its arrows stay in place whatever the month is called, and “Today” jumps back to the current month or year (confirmed). It sits below the numbers that are always as of now, and above everything it changes (confirmed).
- Grouping and search are small and sit beside what they change (confirmed).
- Overview has three rows of charts and no more: all money together, Pace next to a pie by category, then the tiles. No calendar, no income and spending chart, no line with the total (confirmed). On phones they are under each other. "By category" turns the tiles into categories and folds the table (confirmed).
- Every number in Portfolio and Tagesgeld that is not calculated is changed by clicking it (confirmed).
- Branches, places and spellings of a store are one store (confirmed).
- A menu in the side bar holds the last refresh, Refresh and Settings. Settings holds colours, light or dark, categories, the Nextcloud folder and the user's name (confirmed).
- Login by the Traefik single sign-on, no password in the app (confirmed).
- Prices from Yahoo Finance: chosen by default, not confirmed.

## Brand Commitments
- No blue (the user rejected it). Yellow is the main colour until the user picks another one (confirmed).
- The user can change the primary colour, the backgrounds and the category colours in Settings (confirmed). Text stays readable whatever is chosen.
- Light and dark mode; follows the system until switched by hand.

## Evidence on Hand
One real DKB statement, kept outside the repo. All demo figures are synthetic; ETF prices are real.

## Product Principles
1. The store comes first; categories follow.
2. Calculate instead of asking; let the user correct the result.
3. Every number can be traced to a statement or a stated assumption.
4. A statement that does not add up is reported, never silently imported.
