import { fold } from '../stores/fold.ts'
import { cents, date, words } from './table.ts'
import { StatementError, type Entry, type Statement, type StatementFile, type StatementParser } from './types.ts'

/** Name of the bank, and as PayPal has no IBAN also of the account */
export const PAYPAL = 'PayPal'

const COLUMNS = {
  date: ['datum', 'date'], time: ['uhrzeit', 'time'], name: ['name'], type: ['typ', 'type', 'beschreibung', 'description'], status: ['status'], currency: ['waehrung', 'currency'],
  gross: ['brutto', 'gross'], net: ['netto', 'net'], balance: ['guthaben', 'balance'], id: ['transaktionscode', 'transaction id'], ref: ['zugehoeriger transaktionscode', 'reference txn id'],
  impact: ['auswirkung auf guthaben', 'balance impact'], item: ['artikelbezeichnung', 'item title'], subject: ['betreff', 'subject'], note: ['hinweis', 'note'],
} as const
type Column = keyof typeof COLUMNS

function header(row: string[]): Partial<Record<Column, number>> | null {
  const titles = row.map(words), found: Partial<Record<Column, number>> = {}
  for (const [column, names] of Object.entries(COLUMNS) as [Column, readonly string[]][]) {
    const at = titles.findIndex((t) => names.includes(t))
    if (at >= 0) found[column] = at
  }
  return found.date != null && found.type != null && found.net != null && found.id != null && found.currency != null ? found : null
}

/** Money that comes from or goes to the user's bank or card, by PayPal's name for it. Everything else is a payment. */
const MOVED = /^paypal: (?:bankgutschrift|bank deposit|(?:allgemeine )?(?:kredit)?karteneinzahlung|allgemeine einzahlung|general (?:credit )?card deposit|.*\babbuchung\b|.*\bwithdrawal\b|rueckbuchung von ach|reversal of ach)/
export const isTopUp = (kind: string) => MOVED.test(fold(kind))
const REFUND = /^paypal: .*(?:rueckzahlung|rueckerstattung|erstattung|refund|storn|rueckbuchung|reversal)/
export const isRefund = (kind: string) => REFUND.test(fold(kind))

const CONVERSION = /waehrungsumrechnung|currency conversion/
/** Only set money aside; the payment itself is a line of its own. */
const SET_ASIDE = /autorisierung|authori[sz]ation|einbehaltung|\bhold\b/

interface Row { at: string; date: string; name: string; type: string; currency: string; net: number; balance: number | null; id: string; ref: string; text: string; counts: boolean; aside: boolean }

/** The balance after the last row, if every row leads to its printed balance. Rows of the same second come in any order. */
function follow(rows: Row[]): number | null {
  const seconds = [...Map.groupBy(rows, (r) => r.at).entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, list]) => list)
  const walk = (first: Row): number | null => {
    let now = first.balance! - first.net
    for (const list of seconds) {
      const left = [...list]
      if (list === seconds[0]) { left.splice(left.indexOf(first), 1); now = first.balance! }
      while (left.length) {
        const i = left.findIndex((r) => r.balance === now + r.net)
        if (i < 0) return null
        now = left.splice(i, 1)[0].balance!
      }
    }
    return now
  }
  if (!rows.length || rows.some((r) => r.balance == null)) return null
  for (const first of seconds[0]) { const end = walk(first); if (end != null) return end }
  return null
}

function parse(file: StatementFile): Statement {
  if (file.pages.length) throw new StatementError('PayPal’s PDF cannot be read. Download the same period from PayPal as CSV: Activity, Download, Custom.')
  const top = file.rows.findIndex(header), col = header(file.rows[top])!
  const lines = file.rows.slice(top + 1).map((r, i) => ({ r, line: top + i + 2 })).filter(({ r }) => r.filter((c) => c.trim()).length > 2)
  // An English export may have the month or the day first; one date after the 12th tells.
  const monthFirst = lines.some(({ r }) => /^\d{1,2}\/(?:1[3-9]|2\d|3[01])\//.test(r[col.date!].trim()))
  const day = (s: string) => {
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
    return m ? `${m[3]}-${m[monthFirst ? 1 : 2].padStart(2, '0')}-${m[monthFirst ? 2 : 1].padStart(2, '0')}` : date(s)
  }
  const rows = lines.map(({ r, line }): Row => {
    const cell = (c: Column) => (col[c] == null ? '' : (r[col[c]] ?? '').trim())
    const on = day(cell('date')), net = cents(cell('net'))
    const type = cell('type'), aside = SET_ASIDE.test(fold(type)), impact = fold(cell('impact')), status = fold(cell('status'))
    // Without the column on the balance, the status has to tell. Money from the bank counts while it is still on its way.
    const counts = impact ? impact !== 'memo' : !/abgelehnt|storniert|entfernt|fehlgeschlagen|denied|cancel|removed|failed|expired|abgelaufen/.test(status) && (!/ausstehend|pending/.test(status) || isTopUp(`PayPal: ${type}`))
    // An order that is only noted may come without an amount.
    if (!on || (net == null && counts)) throw new StatementError(`Line ${line} has no readable ${on ? 'amount' : 'date'}.`)
    return {
      at: `${on} ${cell('time').padStart(8, '0')}`, date: on, name: cell('name'), type, currency: cell('currency').toUpperCase(), net: net ?? 0, balance: cents(cell('balance')), id: cell('id'), ref: cell('ref'),
      text: [...new Set([cell('item'), cell('subject'), cell('note')].filter(Boolean))].join(' ').slice(0, 200), counts, aside,
    }
  })
  const real = rows.filter((r) => r.counts), euros = real.filter((r) => r.currency === 'EUR'), foreign = real.filter((r) => r.currency !== 'EUR' && !r.aside && !CONVERSION.test(fold(r.type)))
  const entries = euros.filter((r) => !r.aside && r.net).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).map((r): Entry => {
    // Paid in dollars: the euros are in the line of the conversion, the store in the line it belongs to.
    const main = CONVERSION.test(fold(r.type)) ? foreign.find((f) => f.id === r.ref) ?? foreign.find((f) => f.at === r.at) : undefined
    const amount = main && `${(Math.abs(main.net) / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 })} ${main.currency}`
    return { date: r.date, purchasedOn: r.date, cents: r.net, kind: `PayPal: ${(main ?? r).type}`, name: (main ?? r).name || PAYPAL, text: [(main ?? r).text, amount].filter(Boolean).join(', '), iban: '', feeCents: 0 }
  })
  if (!entries.length) throw new StatementError('The file has no PayPal payments in euros.')
  const closingCents = follow(euros.filter((r) => !r.aside)) ?? follow(euros), dates = rows.map((r) => r.date).sort()
  return { bank: PAYPAL, iban: '', holder: '', from: dates[0], to: dates.at(-1)!, checked: closingCents != null && entries.length > 1, closingCents, entries }
}

export const paypal: StatementParser = {
  id: 'paypal',
  label: 'PayPal, CSV',
  // Statements of a bank mention PayPal too, but not its transaction codes as a column.
  matches: (file) => file.rows.some((r) => header(r)) || (file.pages.length > 0 && /paypal/i.test(file.pages[0].map((t) => t.text).join(' ')) && file.pages.flat().some((t) => /^(?:Transaktionscode|Transaction ID)\b/i.test(t.text.trim()))),
  parse,
}
