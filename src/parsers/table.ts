import { fold } from '../stores/fold.ts'
import { StatementError, type Entry, type Statement, type StatementFile, type StatementParser } from './types.ts'

/**
 * Reads any bank's CSV or Excel export by its column titles, so ING, Sparda, DKB, VW Bank and others share one parser.
 * A bank with a new title only needs that title added here.
 */
const COLUMNS = {
  date: ['buchung', 'buchungstag', 'buchungsdatum', 'datum', 'date', 'booking date'],
  valuta: ['valuta', 'valutadatum', 'wertstellung', 'wertstellungsdatum', 'wertstellungstag', 'wert'],
  name: ['auftraggeber empfaenger', 'name zahlungsbeteiligter', 'beguenstigter zahlungspflichtiger', 'empfaenger auftraggeber', 'name', 'empfaenger', 'payee'],
  payer: ['zahlungspflichtige r', 'zahlungspflichtiger'],
  payee: ['zahlungsempfaenger in', 'zahlungsempfaenger'],
  purpose: ['verwendungszweck', 'beschreibung', 'umsatztext', 'description'],
  kind: ['buchungstext', 'umsatztyp', 'umsatzart', 'buchungsart', 'vorgang'],
  amount: ['betrag', 'betrag eur', 'betrag in eur', 'umsatz', 'umsatz in eur', 'amount', 'amount eur'],
  debit: ['soll', 'belastung', 'ausgang'],
  credit: ['haben', 'gutschrift', 'eingang'],
  balance: ['saldo', 'saldo nach buchung', 'saldo eur', 'kontostand'],
  own: ['iban auftragskonto', 'auftragskonto'],
  iban: ['iban zahlungsbeteiligter', 'kontonummer iban', 'iban'],
  bank: ['bankname auftragskonto'],
  status: ['status', 'info'],
  currency: ['waehrung', 'currency'],
} as const
type Column = keyof typeof COLUMNS

export const words = (s: string) => fold(s).replace(/[^a-z0-9]+/g, ' ').trim()

function header(row: string[]): Partial<Record<Column, number>> | null {
  const titles = row.map(words)
  const found: Partial<Record<Column, number>> = {}
  for (const [column, names] of Object.entries(COLUMNS) as [Column, readonly string[]][]) {
    for (const name of names) {
      const at = titles.indexOf(name)
      if (at >= 0) { found[column] = at; break }
    }
  }
  const hasAmount = found.amount != null || (found.debit != null && found.credit != null)
  return found.date != null && hasAmount && row.filter((c) => c.trim()).length >= 3 ? found : null
}

export function date(cell: string) {
  const german = cell.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})\b/)
  if (german) return `${german[3].padStart(4, '20')}-${german[2].padStart(2, '0')}-${german[1].padStart(2, '0')}`
  return cell.match(/^\d{4}-\d{2}-\d{2}/)?.[0]
}

/** "-1.234,56 €", "1,234.56" and Excel's plain "-12.5" all become cents. */
export function cents(cell: string) {
  let s = cell.replace(/[−–]/g, '-').replace(/[^\d.,+-]/g, '')
  if (!/\d/.test(s)) return null
  const sign = s.includes('-') ? -1 : 1
  s = s.replace(/[+-]/g, '')
  const decimal = Math.max(s.lastIndexOf(','), s.lastIndexOf('.'))
  const isGroup = decimal >= 0 && s.length - decimal === 4 && !(s.includes(',') && s.includes('.'))
  const value = decimal < 0 || isGroup ? Number(s.replace(/[.,]/g, '')) : Number(`${s.slice(0, decimal).replace(/[.,]/g, '')}.${s.slice(decimal + 1)}`)
  return Number.isFinite(value) ? sign * Math.round(value * 100) : null
}

const BANKS: [RegExp, string][] = [
  [/\bsparda/, 'Sparda'], [/\bing(?: diba)?\b/, 'ING'], [/\bdkb\b|deutsche kreditbank/, 'DKB'], [/volkswagen bank|\bvw bank/, 'VW Bank'],
  [/comdirect/, 'comdirect'], [/consorsbank/, 'Consorsbank'], [/commerzbank/, 'Commerzbank'], [/sparkasse/, 'Sparkasse'],
  [/volksbank|raiffeisen/, 'Volksbank'], [/\bn26\b/, 'N26'], [/trade republic/, 'Trade Republic'], [/postbank/, 'Postbank'], [/scalable capital/, 'Scalable Capital'], [/onvista/, 'onvista'], [/s broker/, 'S Broker'], [/deutsche bank/, 'Deutsche Bank'],
]

/** The bank a text is from. Its own BIC is a surer sign than names, as shares of a bank carry its name too. */
export const bankIn = (text: string): string | null =>
  /BYLADEM1001|DE137178746/.test(text) ? 'DKB' : /INGDDEFF/.test(text) ? 'ING' : BANKS.find(([p]) => p.test(words(text)))?.[1] ?? null

/** Every balance must follow from its neighbour, whichever way round the bank sorts. Returns the newest balance. */
function checkBalances(rows: { cents: number; balance: number; line: number }[]): number {
  const breaks = (step: (i: number) => number) => rows.findIndex((r, i) => i > 0 && r.balance !== step(i))
  const oldestFirst = breaks((i) => rows[i - 1].balance + rows[i].cents)
  if (oldestFirst < 0) return rows.at(-1)!.balance
  const newestFirst = breaks((i) => rows[i - 1].balance - rows[i - 1].cents)
  if (newestFirst < 0) return rows[0].balance
  const line = rows[Math.max(oldestFirst, newestFirst)].line
  throw new StatementError(`Does not add up: the balance in line ${line} does not match the booking.`)
}

function parse(file: StatementFile): Statement {
  const top = file.rows.findIndex(header)
  const col = header(file.rows[top])!
  const preamble = file.rows.slice(0, top)
  const cell = (row: string[], c: Column) => (col[c] == null ? '' : (row[col[c]] ?? '').trim())
  const entries: Entry[] = []
  const balances: { cents: number; balance: number; line: number }[] = []
  let own = '', bankName = ''

  for (const [i, row] of file.rows.entries()) {
    if (i <= top || !row.some((c) => c.trim())) continue
    const line = i + 1
    const booked = date(cell(row, 'date'))
    let amount = cents(cell(row, 'amount'))
    if (col.debit != null && col.credit != null && amount == null) {
      const [out, into] = [cents(cell(row, 'debit')), cents(cell(row, 'credit'))]
      if (out != null || into != null) amount = (into ?? 0) - Math.abs(out ?? 0)
    }
    // Summary lines below the table have no date or no amount; a booking always has both.
    if (!booked && amount == null) continue
    if (/vorgemerkt|pending/i.test(cell(row, 'status'))) continue
    if (!booked || amount == null) {
      if (entries.length && row.filter((c) => c.trim()).length <= 3) continue
      throw new StatementError(`Line ${line} has no readable ${booked ? 'amount' : 'date'}.`)
    }
    const currency = cell(row, 'currency')
    if (/^[A-Z]{3}$/.test(currency) && currency !== 'EUR') throw new StatementError(`Line ${line} is in ${currency}. Only euro accounts can be read.`)
    own ||= cell(row, 'own')
    bankName ||= cell(row, 'bank')
    const name = cell(row, 'name') || cell(row, amount < 0 ? 'payee' : 'payer')
    const text = cell(row, 'purpose')
    entries.push({
      date: booked, purchasedOn: date(cell(row, 'valuta')) ?? booked, cents: amount, kind: cell(row, 'kind'), name, text,
      iban: cell(row, 'iban').replaceAll(' ', ''), feeCents: 0,
    })
    const balance = cents(cell(row, 'balance'))
    if (balance != null) balances.push({ cents: amount, balance, line })
  }
  if (!entries.length) throw new StatementError('The file has a bookings table, but no bookings in it.')
  const complete = balances.length === entries.length
  const checked = complete && entries.length > 1
  // Some banks print only the current balance above the table: "Kontostand vom 31.01.2026:".
  const printed = preamble.find((r) => /^(kontostand|saldo)\b/.test(words(r[0] ?? '')) && cents(r[1] ?? '') != null)
  const closingCents = complete ? checkBalances(balances) : printed ? cents(printed[1]) : null

  const above = preamble.flat().join(' ')
  const known = BANKS.find(([p]) => p.test(words(`${bankName} ${above}`))) ?? BANKS.find(([p]) => p.test(words(file.name)))
  const iban = (own || above.match(/DE\d{2}[ \d]{18,24}/)?.[0] || '').replaceAll(' ', '')
  const holder = preamble.find((r) => /^(kunde|kontoinhaber(in)?|name)$/.test(words(r[0] ?? '')))?.[1]?.trim() ?? ''
  const dates = entries.map((e) => e.date).sort()
  return { bank: known?.[1] ?? 'Other bank', iban, holder, from: dates[0], to: dates.at(-1)!, checked, closingCents, entries }
}

export const table: StatementParser = {
  id: 'table',
  label: 'CSV or Excel export of any bank',
  matches: (file) => file.rows.some((r) => header(r)),
  parse,
}
