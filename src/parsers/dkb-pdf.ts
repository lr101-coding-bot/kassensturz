import {
  assertBalanced, StatementError, toCents,
  type Entry, type Statement, type StatementFile, type StatementParser, type TextPiece,
} from './types.ts'

const DATE = /^\d{2}\.\d{2}\.\d{4}$/
const AMOUNT = /^-?\d{1,3}(\.\d{3})*,\d{2}$/
const TEXT_COLUMN_X = 120
const AMOUNT_COLUMN_X = 390
/** DKB cuts booking texts into chunks of this length and prints them joined by a space. */
const CHUNK = 35

const isoDate = (german: string) => german.split('.').reverse().join('-')

interface Row {
  date?: string
  amount?: string
  text: string[]
}

/** The booking table's rows. A row starts at a date or at a "Kontostand" line. */
function tableRows(pages: TextPiece[][]): Row[] {
  const rows: Row[] = []
  for (const page of pages) {
    const header = page.find((p) => p.text === 'Erläuterung')
    if (!header) continue
    const body = page
      .filter((p) => p.y < header.y - 2)
      // The amount sits about 1pt higher than the text of its own row.
      .sort((a, b) => (Math.abs(a.y - b.y) <= 3 ? a.x - b.x : b.y - a.y))

    for (const piece of body) {
      const isDate = piece.x < TEXT_COLUMN_X && DATE.test(piece.text)
      const isBalance = piece.text.startsWith('Kontostand am')
      if (isDate) rows.push({ date: isoDate(piece.text), text: [] })
      else if (isBalance) rows.push({ text: [piece.text] })
      else {
        const row = rows.at(-1)
        if (!row) continue
        if (piece.x >= AMOUNT_COLUMN_X && AMOUNT.test(piece.text)) row.amount ??= piece.text
        else if (piece.x >= TEXT_COLUMN_X && piece.x < AMOUNT_COLUMN_X) row.text.push(piece.text)
      }
      // Everything below the closing balance is legal small print.
      if (rows.length > 1 && rows.at(-1)!.text[0]?.startsWith('Kontostand am') && rows.at(-1)!.amount) return rows
    }
    // Drop the page footer that ended up in the page's last booking.
    const last = rows.at(-1)
    const footer = last?.text.findIndex((t) => /^Vorsitzender des Aufsichtsrats/.test(t)) ?? -1
    if (last && footer >= 0) last.text.length = footer
  }
  return rows
}

/**
 * The fee of another bank's cash machine in euro cents. Abroad it is printed in the local currency, for example
 * "1 Euro=35,00000000 THB Fremdentgelt 210,00 THB". Spaces are ignored, as DKB cuts texts anywhere.
 */
export function machineFee(text: string): number {
  const all = text.replace(/\s/g, '')
  const fee = all.match(/Fremdentgelt(\d[\d.]*,\d{2})([A-Z]{3})?/)
  if (!fee) return 0
  if (!fee[2] || fee[2] === 'EUR') return toCents(fee[1])
  const rate = all.match(new RegExp(`1Euro=(\\d[\\d.]*(?:,\\d+)?)${fee[2]}`))
  const perEuro = rate ? Number(rate[1].replaceAll('.', '').replace(',', '.')) : 0
  // Without a rate the fee stays part of the amount, which is always in euros.
  return perEuro ? Math.round(toCents(fee[1]) / perEuro) : 0
}

function toEntry(row: Row): Entry {
  const [title = '', ...details] = row.text
  if (!row.amount) throw new StatementError(`No amount found for the booking on ${row.date}: ${title}`)
  const [kind, valueDate] = title.split(' / Wert: ')
  let text = details.join(' ')
  // Card texts start with "merchant/city/country" in one run, so a space at the cut is never real: "Kar lsruhe".
  if (/Karte|Geldautomat/.test(kind) && text[CHUNK] === ' ') text = text.slice(0, CHUNK) + text.slice(CHUNK + 1)
  const cardTime = text.match(/(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}/)
  return {
    date: row.date!,
    purchasedOn: cardTime?.[1] ?? (valueDate ? isoDate(valueDate) : row.date!),
    cents: toCents(row.amount),
    kind,
    name: '',
    text,
    iban: '',
    feeCents: machineFee(text),
  }
}

function parse(file: StatementFile): Statement {
  const first = file.pages[0] ?? []
  const iban = file.pages.flat().map((p) => p.text).join('\n').match(/DE\d{2}(?: \d{4}){4} \d{2}/)?.[0].replaceAll(' ', '')
  const rows = tableRows(file.pages)
  const balances = rows.filter((r) => !r.date)
  if (!iban || balances.length !== 2 || balances.some((b) => !b.amount)) {
    throw new StatementError('This looks like a DKB statement, but its IBAN or balances could not be read.')
  }
  const [opening, closing] = balances
  const entries = rows.filter((r) => r.date).map(toEntry)
  assertBalanced(toCents(opening.amount!), toCents(closing.amount!), entries)
  const salutation = first.find((p) => /^(Herrn?|Frau)$/.test(p.text))
  const holder = salutation && first.filter((p) => p.y < salutation.y && Math.abs(p.x - salutation.x) < 3).sort((a, b) => b.y - a.y)[0]
  const balanceDate = (row: Row) => isoDate(row.text[0].match(/\d{2}\.\d{2}\.\d{4}/)![0])
  return { bank: 'DKB', iban, holder: holder?.text ?? '', from: balanceDate(opening), to: balanceDate(closing), checked: true, closingCents: toCents(closing.amount!), entries }
}

export const dkbPdf: StatementParser = {
  id: 'dkb-pdf',
  label: 'DKB Girokonto (PDF)',
  matches: (file) => {
    const text = file.pages.flat().map((p) => p.text)
    return text.some((t) => t.includes('Deutsche Kreditbank AG')) && text.some((t) => t.startsWith('Kontoauszug'))
  },
  parse,
}
