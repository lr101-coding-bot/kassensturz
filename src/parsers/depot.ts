import { bankIn } from './table.ts'
import { StatementError, type StatementFile, type TextPiece } from './types.ts'
import { fold } from '../stores/fold.ts'

export interface DepotEntry {
  /** A holding is what was there on that day; a trade changes it. Moved shares were neither bought nor sold. */
  type: 'trade' | 'moved' | 'holding'
  date: string
  isin: string
  name: string
  /** Negative when sold or moved away */
  shares: number
  /** Paid or received with all fees, always positive; for holdings what was paid for them, if printed */
  cents: number | null
  /** Euros for one share */
  price: number | null
  /** The bank's order number, to tell two equal purchases from one printed twice */
  ref: string
  /** Bought by a Sparplan */
  plan: boolean
}

export interface DepotDocument {
  bank: string
  title: string
  from: string
  to: string
  /** Whether shares times price gave the printed amount */
  checked: boolean
  /** Empty for documents that change no shares, such as a dividend */
  entries: DepotEntry[]
}

const N = String.raw`(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?)`
const DATE = String.raw`(\d{2}\.\d{2}\.\d{4})`
const num = (s: string) => Number(s.replaceAll('.', '').replace(',', '.'))
const iso = (s: string) => s.split('.').reverse().join('-')
const cents = (s: string) => Math.round(num(s) * 100)

/** The last digit of an ISIN is a checksum, which tells it from order numbers and parts of an IBAN. */
export function isIsin(s: string) {
  if (!/^(?!ADRESS)[A-Z]{2}[A-Z0-9]{9}\d$/.test(s)) return false
  const digits = [...s].map((c) => parseInt(c, 36)).join('')
  const sum = [...digits].reverse().reduce((t, d, i) => { const n = +d * (i % 2 ? 2 : 1); return t + (n > 9 ? n - 9 : n) }, 0)
  return sum % 10 === 0
}
const isinsIn = (s: string) => (s.match(/\b[A-Z]{2}[A-Z0-9]{9}\d\b/g) ?? []).filter(isIsin)

/** Texts of one height are one line, as a person reads it. */
function linesOf(pages: TextPiece[][]): string[] {
  return pages.flatMap((page) => {
    const lines: TextPiece[][] = []
    for (const p of page.filter((p) => !p.turned).sort((a, b) => b.y - a.y)) {
      const line = lines.at(-1)
      if (line && Math.abs(line[0].y - p.y) <= 2.5) line.push(p)
      else lines.push([p])
    }
    return lines.map((l) => l.sort((a, b) => a.x - b.x).map((p) => p.text).join(' ').replace(/\s+/g, ' ').trim())
  })
}

const NOT_ONE = /^(?:Kontoauszug|Girokonto\b|Alter Saldo|Neuer Saldo|Kontostand)\b/
const TRADE = /^(?:Wertpapier\s?-?\s?abrechnung|Wertpapier(?:ver)?kauf|Abrechnung: (?:Kauf|Verkauf) von Wertpapieren|(?:Einlösung|Rückzahlung)$)/i
const MOVED = /^(?:Umtausch|Übertrag|Depotübertrag|Einbuchung|Ausbuchung) (?:Eingang|Ausgang)\b|^Depotbuchung - (?:Belastung|Gutschrift)/
const SAVED = /^(?:Halb)?(?:jahres|quartals)?abrechnung Sparplan/i
const HOLDINGS = /^(?:(?:Jahres|Quartals)?-?Depotauszug|Depot(?:übersicht|bestand|bewertung|aufstellung)|Bestandsübersicht|Vermögensübersicht|Wertpapierbestand)\b/i
const NOTHING = /^(?:Dividendengutschrift|Dividendenabrechnung|Ertragsgutschrift|Ertragsabrechnung|Ausschüttung|Zinsgutschrift|Vorabpauschale|Gutschrift von Investmenterträgen|Thesaurierung)/i

/** Null when it is no document about shares. */
export function readDepot(file: StatementFile): DepotDocument | null {
  return file.pages.length ? fromLines(linesOf(file.pages), file.name) : fromRows(file)
}

export function fromLines(lines: string[], fileName = ''): DepotDocument | null {
  const head = lines.slice(0, 60)
  if (head.some((l) => NOT_ONE.test(l))) return null
  const isTitle = (kind: RegExp) => head.find((l) => kind.test(l))
  const text = lines.join('\n'), isins = [...new Set(isinsIn(text))]
  const bank = bankIn(text) ?? bankIn(fileName) ?? 'Depot'
  const single = isTitle(TRADE), moved = isTitle(MOVED), saved = isTitle(SAVED), holdings = isTitle(HOLDINGS), nothing = isTitle(NOTHING)
  if (!isins.length) return null
  const fail = (what: string) => new StatementError(`This looks like a depot document, but ${what}.`)
  const about = (entries: DepotEntry[], title: string, checked: boolean): DepotDocument => {
    const dates = entries.map((e) => e.date).sort()
    return { bank, title, entries, checked, from: dates[0], to: dates.at(-1)! }
  }

  if (saved) return about(savedUp(lines, isins, fail), 'Sparplan', true)
  if (nothing && !single) {
    const date = text.match(new RegExp(`(?:Zahltag|Zahlbarkeitstag|Valuta|Datum)\\D{0,20}${DATE}`))?.[1] ?? text.match(new RegExp(DATE))?.[1]
    if (!date) return null
    return { bank, title: /vorab/i.test(nothing) ? 'Tax' : 'Dividend', entries: [], checked: false, from: iso(date), to: iso(date) }
  }
  if (single || moved) {
    if (head.some((l) => /^Storno|\bStorno(?:rechnung|abrechnung)? (?:zur|der|von)\b|Stornierung/i.test(l))) throw new StatementError('This depot document cancels an earlier one. Remove the cancelled one, and ignore this file.')
    if (isins.length !== 1) throw fail('it names more than one security')
    const entry = moved && !single ? movedOne(text, isins[0], /Ausgang|Belastung/.test(moved), fail) : trade(lines, text, isins[0], fail)
    return about([entry.entry], entry.entry.type === 'moved' ? 'Moved shares' : entry.entry.shares < 0 ? 'Sale' : 'Purchase', entry.checked)
  }
  if (holdings) return about(held(lines, holdings, fail), 'Depotauszug', true)
  return null
}

const SHARES = [`^Nominale (?:St\\S{1,3}ck )?${N}(?: St\\S{1,3}ck)?$`, `^St(?:ü|\\S{1,2})ck ${N}\\b`, `\\b${N} (?:Stück|Stk\\b)`, `^STK? ${N}\\b`, `\\bNominal ST ${N}\\b`, `\\bSt\\. ${N}\\b`].map((s) => new RegExp(s, 'm'))
const sharesIn = (text: string) => { for (const p of SHARES) { const m = text.match(p); if (m) return num(m[1]) } return null }

const DAY = new RegExp(`(?:Ausf\\S{1,3}hrungstag|Schlusstag|Handelstag|Handelsdatum|Gesch\\S{1,3}ftstag|Ausf\\S{1,3}hrung|Sparplanausf\\S{1,3}hrung|\\bKauf|\\bVerkauf)(?: ?/ ?-?Zeit)?(?: MEZ)?(?: am| vom)?[ :]*${DATE}`, 'i')
const SIGNED = `(?:EUR )?-?${N}-?(?: EUR| €)?`
const TOTAL = [`^Endbetrag(?: zu Ihren (?:Lasten|Gunsten))? ${SIGNED}`, `^Ausmachender Betrag ${SIGNED}`, `^(?:Gesamtbetrag|Total|Belastung|Gutschrift)(?: zu Ihren (?:Lasten|Gunsten))? ${SIGNED}$`,
  `^Buchung auf Kontonummer .* ${SIGNED}$`, `^Wert ${DATE.replace('(', '(?:')} ${SIGNED}$`, `zu Ihren (?:Lasten|Gunsten).*\\n.* ${SIGNED}$`].map((s) => new RegExp(s, 'im'))

/** Bonds are counted in euros, not in pieces. */
function noBond(text: string) {
  if (/^Nominale (?:EUR|[\d.,]+ EUR)|^EUR [\d.,]+ [\d.,]+ ?%|^(?:Ausführungsk|K)urs(?: \([^)]*\))? [\d.,]+ ?%/m.test(text)) throw new StatementError('This depot document is about a bond. Only shares and funds can be read.')
}

function trade(lines: string[], text: string, isin: string, fail: (what: string) => Error) {
  noBond(text)
  const shares = sharesIn(text)
  if (!shares) throw fail('the number of shares was not found')
  const day = text.match(DAY)?.[1] ?? text.match(new RegExp(`(?:Fälligkeit|Datum)[: ]+${DATE}`))?.[1]
  if (!day) throw fail('the day of the trade was not found')
  const top = lines.slice(0, 60).join('\n')
  const sold = /\bVerkauf\b(?!s)|\bWertpapierverkauf|\bVerk\. |für Sie verkauft|\bRücknahme\b|\bVERKAUF AM\b|^(?:Einlösung|Rückzahlung)$/m.test(top)
  // Trade Republic prints two totals; the second one has the fees.
  const last = [...text.matchAll(new RegExp(`^GESAMT ${SIGNED}$`, 'gm'))].at(-1)?.[1]
  const amount = TOTAL.map((p) => text.match(p)?.[1]).find(Boolean) ?? last
  if (!amount) throw fail('the amount in euros was not found')
  const total = cents(amount)
  if (/zu Ihren Gunsten/.test(text) !== sold && /zu Ihren (?:Gunsten|Lasten)/.test(text) && !(/zu Ihren Gunsten/.test(text) && /zu Ihren Lasten/.test(text))) throw fail('it is unclear whether shares were bought or sold')

  const price = [`^(?:Ausf\\S{1,3}hrungsk|K)urs(?: \\([^)]*\\))? (?:EUR )?${N}(?: EUR)?(?= |$)(?! USD)`, `^Abrech\\.-Preis ${N} EUR`, `zum Kurs von ${N} EUR`, `^STK? ${N.replace('(', '(?:')} EUR ${N}`, `Kurs EUR ${N}`, `Stk\\. ${N} EUR`].map((s) => text.match(new RegExp(s, 'm'))?.[1]).find(Boolean)
  const isEuro = !new RegExp(`urs(?: \\([^)]*\\))? (?:[A-Z]{3} )?[\\d.,]+ ?(?!EUR)[A-Z]{3}|urs(?: \\([^)]*\\))? (?!EUR)[A-Z]{3} `).test(text)
  const value = text.match(new RegExp(`Kurswert ${SIGNED}`))?.[1] ?? text.match(new RegExp(`Stk\\. ${N.replace('(', '(?:')} EUR ${N} EUR`))?.[1]
  let checked = false
  if (price && isEuro) {
    const should = shares * num(price) * 100, is = value ? cents(value) : total
    const near = Math.abs(should - is) <= Math.max(2, is * 0.002)
    if (value && !near) throw fail('shares times price does not give the printed amount')
    checked = near
  }
  return { checked, entry: { type: 'trade', date: iso(day), isin, name: nameIn(lines, isin), shares: sold ? -shares : shares, cents: total, price: price && isEuro ? num(price) : null, ref: refIn(text), plan: /Sparplan/i.test(top) } as DepotEntry }
}

const refIn = (text: string) => text.match(/(?:Ordernummer|Auftragsnummer|Order-?Nr\.?|AUSFÜHRUNG|Geschäft|Belegnummer|Abrechnungs-Nr\.|\bNR\.)[ :]+([\w./-]*\d[\w./-]*)/)?.[1] ?.replace(/^(?=(?:\D*\d){0,4}\D*$).*/, '') ?? ''

function nameIn(lines: string[], isin: string) {
  const named = lines.find((l) => /^Wertpapierbezeichnung (?!ISIN)/.test(l))?.replace(/^Wertpapierbezeichnung /, '')
  if (named) return named.slice(0, 80)
  const at = lines.findIndex((l) => l.includes(isin)), clean = (s = '') => s.replace(/\b[A-Z]{2}[A-Z0-9]{9}\d\b.*/, '').replace(/^(?:ISIN|WKN)\b.*|^(?:Stück|STK?|Nominale) [\d.,]+|\([A-Z0-9]{6}\)|\bISIN\b.*/g, '').trim()
  // "Registered Shares o.N." says nothing; the name is a line above it.
  const KIND = /^(?:Registered|Reg\.|Inhaber|Namens|Actions|Vorzug)/
  const name = [lines[at], lines[at - 1], lines[at - 2]].map(clean).find((s) => s && !KIND.test(s)) ?? isin
  return name.replace(/^(?:Kauf|Verkauf) /, '').replace(/ [\d.,]+ (?:Stk|Stück)\b.*/, '').slice(0, 80)
}

function movedOne(text: string, isin: string, away: boolean, fail: (what: string) => Error) {
  noBond(text)
  const shares = sharesIn(text), day = text.match(DAY)?.[1] ?? text.match(new RegExp(`St\\S{1,3}ck .* ${DATE}`))?.[1] ?? text.match(new RegExp(`Datum:? ${DATE}`))?.[1]
  if (!shares || !day) throw fail(`the ${shares ? 'day' : 'number of shares'} was not found`)
  return { checked: false, entry: { type: 'moved', date: iso(day), isin, name: '', shares: away ? -shares : shares, cents: null, price: null, ref: '', plan: false } as DepotEntry }
}

/** DKB lists half a year of Sparplan purchases in one table: amount, order, price, exchange rate, shares, day. */
function savedUp(lines: string[], isins: string[], fail: (what: string) => Error): DepotEntry[] {
  if (isins.length !== 1) throw fail('it does not name exactly one security')
  const row = new RegExp(`^(Kauf|Verkauf) ${N} (\\S+) ${N} ${N} ${N} ${DATE}`)
  const entries = lines.flatMap((l): DepotEntry[] => {
    const m = l.match(row)
    if (!m) return []
    const shares = num(m[6]), sold = m[1] === 'Verkauf'
    if (Math.abs((shares * num(m[4])) / num(m[5]) - num(m[2])) > Math.max(0.05, num(m[2]) * 0.02)) throw fail(`shares times price does not give the amount on ${m[7]}`)
    return [{ type: 'trade', date: iso(m[7]), isin: isins[0], name: nameIn(lines, isins[0]), shares: sold ? -shares : shares, cents: cents(m[2]), price: num(m[4]) / num(m[5]), ref: m[3], plan: true }]
  })
  if (!entries.length) throw fail('no purchases were found in it')
  const sum = lines.join('\n').match(new RegExp(`erworbene Anteile Stück ${N}`))?.[1]
  if (sum && Math.abs(entries.reduce((s, e) => s + e.shares, 0) - num(sum)) > 0.001 * entries.length) throw fail('its purchases do not add up to the printed number of shares')
  return entries
}

/**
 * Finds each security's shares, price and value by arithmetic: the first number times the second gives the third.
 * That works whatever the columns are called, and a wrong reading cannot pass.
 */
function held(lines: string[], title: string, fail: (what: string) => Error): DepotEntry[] {
  const near = new RegExp(`(?:per|zum|vom|Stand|Stichtag|am)[ :]*${DATE}`, 'i')
  const day = title.match(near)?.[1] ?? lines.slice(0, 60).map((l) => l.match(near)?.[1]).find(Boolean)
  if (!day) throw fail('the day it was made for was not found')
  const starts = lines.flatMap((l, i) => isinsIn(l).slice(0, 1).map((isin) => ({ isin, i })))
  const decimals = (s: string) => s.split(',')[1]?.length ?? 0
  const read = (block: string[]) => {
    // Dates, percentages and the ISIN itself are no amounts.
    const numbers = block.join(' ').replace(/\b\d{2}\.\d{2}\.\d{2,4}\b|-?[\d.,]+ ?%|\b[A-Z]{2}[A-Z0-9]{9}\d\b|\([A-Z0-9]{6}\)/g, ' ').match(new RegExp(`(?<![\\w.,-])${N}(?![\\w.,])`, 'g')) ?? []
    const labelled = sharesIn(block.join('\n'))
    for (const [i, n] of numbers.entries()) {
      if (labelled != null && num(n) !== labelled) continue
      for (const [j, p] of numbers.entries()) for (const [k, v] of numbers.entries()) {
        if (i === j || j === k || i === k || (labelled == null && !(i < j && i < k)) || decimals(v) !== 2 || !num(n)) continue
        const off = Math.abs(num(n) * num(p) - num(v)), slack = 0.006 + num(n) * 0.5 * 10 ** -decimals(p) + num(p) * 0.5 * 10 ** -decimals(n)
        if (num(v) >= 0.01 && off <= Math.min(slack, 0.006 + num(v) * 0.01)) return { shares: num(n), price: num(p) }
      }
    }
    return null
  }
  const next = (k: number) => starts[k + 1]?.i ?? Math.min(lines.length, starts[k].i + 8)
  const blocks = [(k: number) => lines.slice(starts[k].i, starts[k].i + 1), (k: number) => lines.slice(starts[k].i, next(k)), (k: number) => lines.slice(Math.max(k ? starts[k - 1].i + 1 : 0, starts[k].i - 8), starts[k].i + 1)]
  for (const block of blocks) {
    const found = starts.map((_, k) => read(block(k)))
    if (found.every(Boolean)) return starts.map((s, k) => ({ type: 'holding', date: iso(day), isin: s.isin, name: nameIn(lines, s.isin), ...found[k]!, cents: null, ref: '', plan: false }))
  }
  throw fail('shares, price and value of its securities could not be matched')
}

/* --- CSV and Excel --- */

const COLUMNS = {
  isin: ['isin', 'isin wkn', 'wkn isin'], name: ['wertpapiername', 'wertpapierbezeichnung', 'bezeichnung', 'wertpapier', 'name'],
  shares: ['stueck nominale', 'stueck nominal', 'stueck', 'nominale', 'nominal', 'anzahl', 'anteile', 'bestand', 'stuecke', 'shares', 'quantity', 'menge'],
  price: ['kurs', 'kurs in eur', 'aktueller kurs', 'ausfuehrungskurs', 'kurs eur', 'price'], paid: ['einstandswert', 'einstandswert in eur', 'kaufwert', 'einstandswert eur'],
  amount: ['endbetrag', 'betrag', 'betrag in eur', 'betrag eur', 'kurswert in eur', 'kurswert', 'kurswert eur', 'amount'],
  date: ['datum', 'ausfuehrungstag', 'handelstag', 'schlusstag', 'buchungstag', 'buchungsdatum', 'date'], kind: ['typ', 'art', 'umsatzart', 'transaktionsart', 'geschaeftsart', 'type', 'auftragsart'],
  ref: ['ordernummer', 'auftragsnummer', 'referenz', 'reference'], currency: ['waehrung', 'kurswaehrung', 'currency'],
} as const
type Column = keyof typeof COLUMNS
const words = (s: string) => fold(s).replace(/[^a-z0-9]+/g, ' ').trim()

/** "12,5", "1.234,56" and Excel's "12.5". More than three decimals after a dot are decimals as well. */
function amountIn(cell: string) {
  const s = cell.replace(/[−–]/g, '-').replace(/[^\d.,-]/g, '')
  if (!/\d/.test(s)) return null
  const value = s.includes(',') && s.lastIndexOf(',') > s.lastIndexOf('.') ? Number(s.replaceAll('.', '').replace(',', '.')) : /^-?\d{1,3}(?:\.\d{3}){2,}$/.test(s) ? Number(s.replaceAll('.', '')) : Number(s.replaceAll(',', ''))
  return Number.isFinite(value) ? value : null
}
const dayIn = (s: string) => { const m = s.match(/(\d{2})\.(\d{2})\.(\d{4}|\d{2})\b/); return m ? `${m[3].padStart(4, '20')}-${m[2]}-${m[1]}` : s.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null }

function fromRows(file: StatementFile): DepotDocument | null {
  const find = (row: string[]) => {
    const titles = row.map(words), at = {} as Partial<Record<Column, number>>
    for (const [c, names] of Object.entries(COLUMNS) as [Column, readonly string[]][]) for (const n of names) if (at[c] == null && titles.includes(n)) at[c] = titles.indexOf(n)
    return at.isin != null && at.shares != null ? at : null
  }
  const top = file.rows.findIndex(find)
  if (top < 0) return null
  const col = find(file.rows[top])!, above = file.rows.slice(0, top).flat().join(' ')
  const cell = (row: string[], c: Column) => (col[c] == null ? '' : (row[col[c]] ?? '').trim())
  const isTrades = col.date != null && col.kind != null
  const made = dayIn(above) ?? dayIn(file.name) ?? file.name.match(/(20\d{2})[-_]?(\d{2})[-_]?(\d{2})/)?.slice(1).join('-')
  const entries: DepotEntry[] = []
  for (const row of file.rows.slice(top + 1)) {
    const isin = isinsIn(cell(row, 'isin').toUpperCase())[0], shares = amountIn(cell(row, 'shares'))
    if (!isin || !shares) continue
    const kind = fold(cell(row, 'kind')), sold = /verk|sell|ausgang/.test(kind), bought = /kauf|buy|sparplan|eingang/.test(kind)
    // Dividends and taxes in a list of trades change no shares.
    if (isTrades && !sold && !bought) continue
    const date = isTrades ? dayIn(cell(row, 'date')) : made ?? dayIn(cell(row, 'date'))
    if (!date) throw new StatementError(isTrades ? `The trade of ${isin} has no readable date.` : 'This depot list has no date. Add it to the file’s name, for example Depot_2026-01-31.csv.')
    const amount = amountIn(cell(row, isTrades ? 'amount' : 'paid')), euro = !/^[A-Z]{3}$/.test(cell(row, 'currency')) || cell(row, 'currency') === 'EUR'
    if (isTrades && (amount == null || !euro)) throw new StatementError(`The trade of ${isin} on ${date} has no amount in euros.`)
    entries.push({ type: isTrades ? 'trade' : 'holding', date, isin, name: cell(row, 'name').slice(0, 80), shares: isTrades && sold ? -Math.abs(shares) : Math.abs(shares), cents: amount == null ? null : Math.round(Math.abs(amount) * 100), price: euro ? amountIn(cell(row, 'price')) : null, ref: cell(row, 'ref'), plan: /sparplan/.test(kind) })
  }
  if (!entries.length) throw new StatementError('This looks like a depot list, but no shares were found in it.')
  const dates = entries.map((e) => e.date).sort()
  return { bank: bankIn(`${above} ${file.name}`) ?? 'Depot', title: isTrades ? 'Trades' : 'Depotauszug', from: dates[0], to: dates.at(-1)!, checked: false, entries }
}
