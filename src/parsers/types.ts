export interface Entry {
  /** Booking date, ISO yyyy-mm-dd */
  date: string
  /** When the purchase really happened, if the statement says so */
  purchasedOn: string
  /** Signed cents; negative = money out */
  cents: number
  /** The bank's booking type, e.g. "Kartenzahlung onl" */
  kind: string
  /** The other party, or '' when the bank prints name and purpose as one text */
  name: string
  text: string
  /** The other party's IBAN, if given */
  iban: string
  /** ATM or foreign-use fee contained in `cents`, as positive cents */
  feeCents: number
}

export interface Statement {
  bank: string
  iban: string
  /** Account holder as printed, or '' */
  holder: string
  from: string
  to: string
  /** False when the file has no balances to check the bookings against */
  checked: boolean
  /** Balance at the end of `to`, or null when the file does not say */
  closingCents: number | null
  entries: Entry[]
}

export interface StatementFile {
  name: string
  /** Text pieces per page with positions; empty for files that are not PDFs */
  pages: TextPiece[][]
  sizes?: PageSize[]
  /** Cells per row; empty for files that are not CSV or Excel */
  rows: string[][]
}

export interface TextPiece {
  x: number
  y: number
  width: number
  text: string
  /** Height of the letters */
  size?: number
  /** Written up or down the page's edge */
  turned?: boolean
}

export interface PageSize { left: number; bottom: number; width: number; height: number }

/** Add a bank or format by implementing this and listing it in parsers/index.ts. */
export interface StatementParser {
  id: string
  label: string
  matches(file: StatementFile): boolean
  /** Must call assertBalanced, or return checked: false when the file has no balances. */
  parse(file: StatementFile): Statement
}

/** Something is wrong with the file; the message is shown to the user. */
export class StatementError extends Error {}

export const toCents = (german: string) => Math.round(Number(german.replaceAll('.', '').replace(',', '.')) * 100)

export function assertBalanced(openingCents: number, closingCents: number, entries: Entry[]) {
  const off = closingCents - entries.reduce((sum, e) => sum + e.cents, openingCents)
  if (off) {
    const euros = (off / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 })
    throw new StatementError(`Does not add up: opening balance plus bookings differs from the closing balance by ${euros} €.`)
  }
}
