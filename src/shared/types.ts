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

export interface StoreInfo {
  category: string | null
  regular: boolean
}

export interface Spending {
  payments: Payment[]
  income: Flow[]
  own: Flow[]
  /** Names the user marked as an own account */
  markedOwn: string[]
  stores: Record<string, StoreInfo>
  categories: string[]
  from: string | null
  upTo: string | null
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
  kind: 'opening' | 'buy' | 'sell' | 'plan' | 'correction'
  estimated: boolean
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
  kind: 'move' | 'set' | 'plan' | 'interest'
}

export interface Savings {
  phases: Phase[]
  current: Phase | null
  balance: number
  accrued: number
  interestThisYear: number
  interestTotal: number
  plan: { cents: number; day: number; next: string }
  log: SavingsLine[]
  history: { date: string; balance: number }[]
}

export interface Account {
  id: string
  bank: string
  iban: string | null
  /** Null when no file of this account has a balance */
  balance: number | null
  asOf: string
  counted: boolean
}

export interface WealthPoint { date: string; accounts: number; savings: number; portfolio: number }

export interface Wealth {
  accounts: Account[]
  history: WealthPoint[]
  /** Change since the first of this month and year, without money that was only entered for the first time */
  month: number
  year: number
}

export interface FileInfo {
  id: number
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
}

export interface State {
  today: string
  demo: boolean
  canUndo: boolean
  passwordLogin: boolean
  spending: Spending
  portfolio: Portfolio
  savings: Savings
  wealth: Wealth
  files: FileInfo[]
  names: string[]
  nextcloud: { url: string; user: string; folder: string; fromEnv: boolean } | null
}

export interface Reply {
  message: string
  state: State
}
