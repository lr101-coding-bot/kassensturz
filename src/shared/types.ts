/** What the server sends to the browser. Money is in whole cents, dates are yyyy-mm-dd. */

export interface Payment {
  date: string
  store: string
  /** Positive = spent, negative = refunded */
  cents: number
  /** The statement's own words */
  text: string
}

export interface Flow {
  date: string
  name: string
  cents: number
}

/** One of the user's own places for money: a bank account (`account:` and its id), Tagesgeld or the portfolio. */
export type Place = `account:${string}` | 'savings' | `savings:${number}` | 'portfolio' | 'none'

/** Money moved between the user's own accounts */
export interface Transfer {
  /** Booking date where it left, or where it was seen */
  date: string
  /** Set when the statements of both accounts have it: the day it arrived */
  arrived: string | null
  name: string
  /** Always positive */
  cents: number
  /** Null while the user has not said which account it is */
  from: Place | null
  to: Place | null
  /** The account whose statement it was found in */
  account: string
}

export interface StoreInfo {
  category: string | null
  regular: boolean
}

export interface Spending {
  payments: Payment[]
  income: Flow[]
  transfers: Transfer[]
  /** Names the user marked as an own account */
  markedOwn: string[]
  stores: Record<string, StoreInfo>
  categories: string[]
  /** Colours the user gave to categories, as #rrggbb */
  colors: Record<string, string>
  from: string | null
  upTo: string | null
  /** The same without Tagesgeld accounts and PayPal, whose files often cover years that no bank statement does */
  everyday: { from: string | null; upTo: string | null }
}

export interface Etf {
  id: number
  isin: string
  name: string
  symbol: string
  shares: number
  estimated: number
  price: number | null
  priceDate: string | null
  manualPrice: boolean
  paidCents: number
  planCents: number
  planDay: number
  planNext: string
}

export interface Trade {
  id: number
  etf: number
  date: string
  shares: number
  cents: number
  /** Moved: from or to another depot, or exchanged */
  kind: 'opening' | 'buy' | 'sell' | 'plan' | 'correction' | 'moved'
  estimated: boolean
  /** The file it was read from; such entries change only with the file */
  source?: string
  /** The number a correction sets */
  total?: 'shares' | 'paid' | null
  /** Entered by hand, but documents explain a part of it, so the number shown is what remains */
  adjusted?: boolean
}

export interface Portfolio {
  etfs: Etf[]
  trades: Trade[]
  history: { date: string; value: number; paid: number }[]
}

export interface Phase {
  id: number
  bank: string
  rate: number
  from: string
  until: string | null
}

export interface SavingsLine {
  /** Set for lines the user entered; calculated lines have none */
  id?: number
  date: string
  cents: number
  note: string
  track: number
  kind: 'move' | 'set' | 'plan' | 'interest' | 'transfer'
  /** Lines from statements: how to name them in an edit */
  line?: string
  /** The user changed its date or amount */
  edited?: boolean
  /** Shown but not counted: the user said so, or the account did not have that much */
  skipped?: 'you' | 'missing' | null
  /** The balance that a correction sets */
  total?: number
}

/**
 * Tagesgeld that is kept apart from other Tagesgeld. It may move from bank to bank; several tracks run at the same time.
 * Its balance is calculated, and corrected by the statements of its accounts.
 */
export interface Track {
  id: number
  /** How transfers name it */
  place: Place
  /** Where the money is now */
  bank: string | null
  phases: Phase[]
  /** The rate at that bank, if it was entered */
  current: Phase | null
  balance: number
  accrued: number
  interestThisYear: number
  interestTotal: number
  /** Interest that is part of the balance; the rest of it was paid in */
  credited: number
  plan: { cents: number; day: number; next: string }
  /** Ids of its accounts with statements */
  accounts: string[]
  /** Whether one of these is at the bank where the money is now */
  followed: boolean
}

export interface Savings {
  tracks: Track[]
  /** Sums over all tracks */
  balance: number
  accrued: number
  interestThisYear: number
  interestTotal: number
  /** Interest that is part of the balance; the rest of it was paid in */
  credited: number
  log: SavingsLine[]
  /** `parts` are the balances of the tracks, in their order */
  history: { date: string; balance: number; parts: number[] }[]
  /** Whether deposits come from bank statements, and how many are too old for the first balance here */
  linked: boolean
  tooOld: number
  /** Entries by hand that statements have replaced */
  replaced: number
}

export type AccountKind = 'bank' | 'savings' | 'none'

export interface Account {
  id: string
  bank: string
  iban: string | null
  /** Null when no file of this account has a balance */
  balance: number | null
  asOf: string
  /** How many statements it was read from */
  files: number
  /** Moved here (or away) after its last statement, as seen in another account's statement */
  since: number
  kind: AccountKind
  /** First day of its statements */
  first: string
  /** Tagesgeld only */
  track: number | null
  /** Balances the user entered, oldest first. One is not used when a statement covers its day. */
  corrections: { date: string; cents: number; used: boolean }[]
}

/** `parts` are the bank accounts that have a balance, in their order; `accounts` is their sum with what is on its way */
export interface WealthPoint { date: string; accounts: number; parts: number[]; savings: number; portfolio: number }

export interface Wealth {
  accounts: Account[]
  history: WealthPoint[]
  /** Change since the first of this month and year, without money that was only entered for the first time */
  month: number
  year: number
}

export interface FileInfo {
  id: number
  /** Where it is in the user's Nextcloud, for example "Banken/ING/2025.pdf" */
  path: string | null
  name: string
  source: 'upload' | 'nextcloud' | 'demo'
  added: string
  error: string | null
  bank: string | null
  iban: string | null
  from: string | null
  to: string | null
  checked: boolean
  bookings: number
  /** Kind of depot document, for example "Purchase"; null for statements of bank accounts */
  depot: string | null
  /** Of these, how many are counted from another file, because the periods overlap */
  elsewhere: number
  /** A PDF of unknown layout that the user can show the app how to read */
  teachable: boolean
}

/** Colours the user chose, as #rrggbb; null keeps the app's own */
export interface Look { brand: string | null; ground: string | null; groundDark: string | null }

export interface State {
  today: string
  /** When Refresh last went through, as an ISO time */
  synced: string | null
  look: Look
  demo: boolean
  canUndo: boolean
  passwordLogin: boolean
  spending: Spending
  portfolio: Portfolio
  savings: Savings
  wealth: Wealth
  /** Without unread ones the user excluded */
  files: FileInfo[]
  /** Nextcloud paths that are not read; a folder ends with a slash */
  excluded: string[]
  formats: FormatInfo[]
  names: string[]
  nextcloud: { url: string; user: string; folder: string; fromEnv: boolean } | null
}

export interface Reply {
  message: string
  state: State
}

/* --- teaching a PDF layout --- */

/** Position of a text in TeachPage order, counted over all pages */
export type Mark = number

export interface Teaching {
  bank: string
  /** Two examples; `out` = money out, null lets the app find out */
  bookings: { date: Mark | null; name: Mark | null; amount: Mark | null; out: boolean | null }[]
  opening: Mark | null
  closing: Mark | null
  account: Mark | null
  /** This statement's period where the user picked it; null leaves it to what is printed */
  from: string | null
  to: string | null
  /** A text that every statement of this bank has */
  known: Mark | null
  /** Amounts of lines that look like bookings but are none */
  skip: Mark[]
  /** Whether the name has a line of its own; null lets the app decide */
  nameAlone: boolean | null
}

export interface TeachPage { width: number; height: number; texts: { id: Mark; x: number; y: number; width: number; size: number; text: string }[] }

export interface TeachFile {
  name: string
  pages: TeachPage[]
  suggested: Pick<Teaching, 'opening' | 'closing' | 'account' | 'known'>
}

export interface TeachResult {
  bookings: { date: string; name: string; kind: string; cents: number; at: { date: Mark; amount: Mark; text: Mark[] } }[]
  /** Amounts in the same column that belong to no booking */
  missed: Mark[]
  spots: Mark[]
  opening: number | null
  closing: number | null
  /** Difference between the closing balance and what the bookings give; null without both balances */
  off: number | null
  account: string
  /** Whether the two marked bookings are money out */
  out: boolean[]
  from: string
  to: string
  nameAlone: boolean
}

export interface FormatInfo { id: number; bank: string; added: string; files: number }
