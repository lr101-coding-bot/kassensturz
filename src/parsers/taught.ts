import type { Mark, Teaching, TeachResult } from '../shared/types.ts'
import { daysIn, iso } from '../shared/dates.ts'
import { fold } from '../stores/fold.ts'
import { StatementError, toCents, type Entry, type Statement, type StatementFile, type TextPiece } from './types.ts'

/*
 * PDF layouts the user showed the app. From two marked bookings `learn` works out where columns are and how signs and
 * dates are written; `read` applies that to every statement with the same layout.
 */

export interface Chunk { page: number; x: number; y: number; width: number; size: number; text: string }

/** Where a single value is found: next to (or below) a label that is the same in every statement, or without one at a fixed place. */
type Spot = { label: string; where: 'line' | 'above'; pick: 'first' | 'last' } | { where: 'place'; lastPage: boolean; x: number; right: number; y: number }
type Labelled = Exclude<Spot, { where: 'place' }>
interface AmountColumn { side: 'left' | 'right'; at: number; sign?: 1 | -1 }

export interface Format {
  bank: string
  /** Text without numbers that every statement of this layout has on its first or last page */
  known: string
  date: { left: number; right: number }
  /** Several bookings share the date printed above them */
  grouped: boolean
  text: { left: number; right: number | null }
  /** The marked name's line, counted from the booking's first; `rise` when it is printed above the date */
  nameLine: number
  rise: number
  /** False when name and purpose run on as one text */
  nameAlone: boolean
  amounts: AmountColumn[]
  /** How far the amount is above the date; null when that differs, as with an amount on the booking's last line */
  amountRise: number | null
  /** What an amount without a sign means, and whether signs are printed the other way round */
  unsigned: 1 | -1
  flip: boolean
  opening: Spot | null
  closing: Spot | null
  /** Credit cards print what is owed as a positive balance. */
  flipBalance: boolean
  account: Spot | null
  /** Statements always cover a calendar month, whatever date they carry */
  wholeMonth?: boolean
  skip: string[]
}

const MONTHS = ['jan', 'feb', 'mae', 'apr', 'mai', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dez']
const MONTH = '(?:Jan|Feb|Mär|Mrz|Apr|Mai|Jun|Jul|Aug|Sep|Okt|Nov|Dez)[a-zä]*\\.?'
const DATE = `(?:\\d{1,2}\\.\\s?\\d{1,2}\\.(?:\\s?\\d{4}|\\d{2})?|\\d{1,2}/\\d{1,2}/\\d{4}|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\.?\\s${MONTH}(?:\\s\\d{4})?)`
const AMOUNT = '(?:EUR\\s?)?[-−–+]?\\s?(?:\\d{1,3}(?:\\.\\d{3})+|\\d+),\\d{2}(?:\\s?(?:€|EUR))?(?:\\s?(?:[-−–+]|[SH]|Soll|Haben))?(?:\\s?(?:€|EUR))?'
const IS_DATE = new RegExp(`^${DATE}$`, 'i'), IS_AMOUNT = new RegExp(`^${AMOUNT}$`)
const LEADING_DATE = new RegExp(`^${DATE}(?=\\s)`, 'i'), TRAILING_AMOUNT = new RegExp(`(?<=\\s)${AMOUNT}$`)
const FULL_DATE = /\b(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2}(?!\d|[.,]\d))/g
const NAMED_DATE = new RegExp(`\\b\\d{1,2}\\.\\s?${MONTH}\\s\\d{4}\\b`, 'gi')
const IBAN = /\b[A-Z]{2}\d{2}(?:\s?\d{4}){4}\s?\d{2}\b/
const ACCOUNT_NUMBER = /\d[\d ]{4,}\d/

export const isAmount = (s: string) => IS_AMOUNT.test(s)
const right = (c: Chunk) => c.x + c.width
const sameLine = (a: Chunk, b: Chunk) => a.page === b.page && Math.abs(a.y - b.y) <= 3
/** Reading order: page by page, top to bottom, left to right */
const order = (a: Chunk, b: Chunk) => a.page - b.page || (Math.abs(a.y - b.y) <= 3 ? a.x - b.x : b.y - a.y)
/** What stays the same from one statement to the next */
const label = (s: string) => fold(s).replace(new RegExp(DATE, 'gi'), ' ').split(/[\s:]+/).filter((w) => w && !/\d/.test(w) && !/^(?:eur|€|[sh+-])$/.test(w)).join(' ')

/**
 * A PDF may hold a line as one text, as single letters or anything in between. This joins what belongs together and
 * cuts dates and amounts off, so that the result is what a person would point at.
 */
export function chunksOf(pages: TextPiece[][]): Chunk[] {
  return pages.flatMap((pieces, page) => {
    const parts: Chunk[] = []
    for (const p of pieces) {
      if (p.turned) continue
      // Printed with a typewriter font, columns are only spaces apart.
      const char = p.width / p.text.length
      for (const m of p.text.matchAll(/\S+(?:\s{1,2}\S+)*/g)) parts.push({ page, x: p.x + m.index * char, y: p.y, width: m[0].length * char, size: p.size ?? 9, text: m[0] })
    }
    const lines: Chunk[][] = []
    for (const p of parts.sort((a, b) => b.y - a.y)) {
      const line = lines.at(-1)
      if (line && line[0].y - p.y <= 2.5) line.push(p)
      else lines.push([p])
    }
    return lines.flatMap((line) => {
      const runs: Chunk[] = []
      for (const p of line.sort((a, b) => a.x - b.x)) {
        const last = runs.at(-1), gap = last ? p.x - right(last) : 0
        // Some banks print bold text by writing it twice.
        if (last && last.text.endsWith(p.text) && Math.abs(right(last) - right(p)) < 1.5) continue
        const sign = last && ((/^[-−–+]$/.test(last.text) && /^\d/.test(p.text)) || (isAmount(last.text) && /^(?:[-−–+]|S|H|€|EUR|Soll|Haben)$/.test(p.text)))
        const apart = last && (IS_DATE.test(last.text) || isAmount(last.text) || isAmount(p.text) || IS_DATE.test(p.text)) ? 0.6 : 0.9
        if (last && gap < p.size * (sign ? 2.5 : apart)) {
          last.text += (gap < p.size * 0.12 ? '' : ' ') + p.text
          last.width = right(p) - last.x
        } else runs.push({ ...p })
      }
      return runs.flatMap((run) => {
        const char = run.width / run.text.length
        const cut = (from: number, to: number): Chunk => {
          const raw = run.text.slice(from, to), text = raw.trim()
          return { ...run, x: run.x + (from + raw.length - raw.trimStart().length) * char, width: text.length * char, text }
        }
        const before: Chunk[] = [], after: Chunk[] = []
        let from = 0, to = run.text.length
        for (let m; !IS_DATE.test(run.text.slice(from, to)) && (m = run.text.slice(from, to).match(LEADING_DATE)); ) { before.push(cut(from, from + m[0].length)); from += m[0].length + (run.text.slice(from + m[0].length).match(/^\s+/)?.[0].length ?? 0) }
        for (let m; (m = run.text.slice(from, to).match(TRAILING_AMOUNT)); ) { after.unshift(cut(from + m.index!, to)); to = from + run.text.slice(from, from + m.index!).trimEnd().length }
        return [...before, ...(to > from ? [cut(from, to)] : []), ...after]
      })
    })
  })
}

/** -1 or 1 when the amount carries a sign, otherwise 0 */
const signOf = (amount: string) => (/[-−–]|S(?:oll)?\b/.test(amount) ? -1 : /\+|H(?:aben)?\b/.test(amount) ? 1 : 0)
const sizeOf = (amount: string) => toCents(amount.match(/[\d.]+,\d{2}/)![0])

/** ISO date; without a year in the text, the latest one that is not after `last`. */
function toDate(text: string, last: string | null): string | null {
  const real = (y: number, m: number, d: number) => {
    const date = new Date(Date.UTC(y, m - 1, d))
    return date.getUTCMonth() === m - 1 ? date.toISOString().slice(0, 10) : null
  }
  if (/^\d{4}-/.test(text)) return real(+text.slice(0, 4), +text.slice(5, 7), +text.slice(8, 10))
  const named = fold(text).match(/^(\d{1,2})\.?\s([a-z]{3})[a-z]*\.?(?:\s(\d{4}))?$/)
  const m = named ? [text, named[1], String(MONTHS.indexOf(named[2] === 'mrz' ? 'mae' : named[2]) + 1), named[3]] : text.match(/^(\d{1,2})[./]\s?(\d{1,2})[./]?\s?(\d{4}|\d{2})?$/)
  if (!m || !+m[2]) return null
  if (m[3]) return real(+m[3].padStart(4, '20'), +m[2], +m[1])
  if (!last) return null
  // A few days after the statement's date can happen with bookings dated ahead.
  const limit = new Date(Date.parse(last) + 10 * 864e5).toISOString().slice(0, 10)
  for (let y = +limit.slice(0, 4); y > +limit.slice(0, 4) - 5; y--) { const d = real(y, +m[2], +m[1]); if (d && d <= limit) return d }
  return null
}
const fullDates = (text: string) => [...text.matchAll(FULL_DATE), ...text.matchAll(NAMED_DATE)].map((m) => toDate(m[0].replace(/^(\d+\.)(?=\p{L})/u, '$1 '), null)).filter((d) => d != null)

/* --- single values: balances and account number --- */

/** The words that belong to a value: what stands before it on its line, otherwise just above it. */
function labelOf(chunks: Chunk[], c: Chunk, value: RegExp): Omit<Labelled, 'pick'> | null {
  const line = chunks.filter((o) => sameLine(o, c)).sort((a, b) => a.x - b.x)
  const words: string[] = [c.text.replace(value, ' ')]
  for (let i = line.indexOf(c) - 1; i >= 0 && !isAmount(line[i].text); i--) words.unshift(line[i].text)
  const beside = label(words.join(' '))
  if (/[a-z]{3}/.test(beside)) return { label: beside, where: 'line' }
  const above = chunks.filter((o) => o.page === c.page && o.y > c.y + 3 && o.y - c.y < 30 && o.x < right(c) + 8 && right(o) > c.x - 8 && /[a-z]{3}/.test(label(o.text))).sort((a, b) => a.y - b.y)[0]
  return above ? { label: label(above.text), where: 'above' } : null
}

function find(chunks: Chunk[], spot: Spot, value: RegExp): Chunk | null {
  if (spot.where === 'place') {
    const page = spot.lastPage ? (chunks.at(-1)?.page ?? 0) : 0
    return chunks.find((c) => c.page === page && value.test(c.text) && Math.abs(c.y - spot.y) <= 6 && (Math.abs(c.x - spot.x) <= 6 || Math.abs(right(c) - spot.right) <= 6)) ?? null
  }
  const found = chunks.filter((c) => {
    const by = value.test(c.text) ? labelOf(chunks, c, value) : null
    return by?.label === spot.label && by.where === spot.where
  })
  return (spot.pick === 'first' ? found[0] : found.at(-1)) ?? null
}

function spotOf(chunks: Chunk[], c: Chunk, value: RegExp, prefer: 'first' | 'last'): Spot {
  const by = labelOf(chunks, c, value)
  if (by) for (const pick of [prefer, prefer === 'first' ? 'last' : 'first'] as const) {
    if (find(chunks, { ...by, pick }, value)?.text === c.text) return { ...by, pick }
  }
  return { where: 'place', lastPage: c.page > 0, x: c.x, right: right(c), y: c.y }
}

/* --- bookings --- */

const KIND = /^(?:sepa-?)?(?:basis|firmen|echtzeit|kartenzahlung|online)?-?(?:lastschrift|last|ueberweisung|ueberw|gutschrift|dauerauftrag|dauergutschrift|terminueberw|kartenzahlung|kartenumsatz|kartenverfuegung|girocard|echtzeitueberweisung|bargeldauszahlung|barauszahlung|geldautomat|verfuegung|auszahlung|einzahlung|gehalt|lohn|rente|bezuege|entgelt|umbuchung|zahlungseingang|zahlungsausgang|onlinebanking|retoure|einzug|eingang|auftrag|belastung)[a-z]*$/
const LINK = new Set(['sepa', 'aus', 'an', 'von', 'fuer', 'am', 'per', 'online', 'basis'])
/** "Gutschrift aus Dauerauftrag Max Beispiel" is a booking type and a name. */
function splitKind(line: string): [string, string] {
  const words = line.split(/\s+/)
  let end = 0
  for (let i = 0; i < words.length; i++) {
    const parts = fold(words[i]).split(/[/,.()]+/).filter(Boolean)
    if (parts.length && parts.every((p) => KIND.test(p))) end = i + 1
    else if (!LINK.has(parts[0]) || i > end + 1) break
  }
  if (end && /^(?:an|von)$/i.test(words[end] ?? '')) end++
  return [words.slice(0, end).join(' '), words.slice(end).join(' ')]
}

const BALANCE_LINE = /^(?:(?:alter|neuer|letzter|aktueller|ihr) )?(?:konto)?(?:stand|saldo)\b(?! der abschluss)|^(?:zwischensaldo|zwischensumme|saldovortrag|anfangssaldo|endsaldo|schlusssaldo|summe)\b|^uebertrag(?:$| (?:auf|von|aus|blatt|seite)\b)/

interface Found { date: Chunk; amount: Chunk; lines: Chunk[][]; before: Chunk[]; entry: Entry }

const inColumn = (c: Chunk, columns: AmountColumn[]) =>
  columns.filter((k) => Math.abs((k.side === 'right' ? right(c) : c.x) - k.at) <= 9).sort((a, b) => Math.abs(right(c) - a.at) - Math.abs(right(c) - b.at))[0]

function bookings(chunks: Chunk[], f: Format, stops: Chunk[], reference: string | null): { found: Found[]; missed: Chunk[] } {
  const amounts = chunks.filter((c) => isAmount(c.text) && inColumn(c, f.amounts))
  const dates = chunks.filter((c) => IS_DATE.test(c.text) && (Math.abs(c.x - f.date.left) <= 4 || Math.abs(right(c) - f.date.right) <= 4)).sort(order)
  const starts: { date: Chunk; amount: Chunk; top: number; page: number }[] = []
  if (f.grouped) {
    for (const amount of amounts) {
      const date = dates.findLast((d) => d.page < amount.page || (d.page === amount.page && d.y >= amount.y - 3))
      if (date) starts.push({ date, amount, top: amount.y, page: amount.page })
    }
  } else {
    dates.forEach((date, i) => {
      const next = dates[i + 1]
      const amount = f.amountRise != null ? amounts.find((a) => a.page === date.page && Math.abs(a.y - date.y - f.amountRise!) <= 3)
        : amounts.find((a) => order(a, date) >= 0 && (!next || (a.page < next.page || (a.page === next.page && a.y > next.y + 3))))
      if (amount) starts.push({ date, amount, top: date.y + f.rise, page: date.page })
    })
  }
  starts.sort((a, b) => a.page - b.page || b.top - a.top)
  const used = new Set(starts.map((s) => s.amount)), found: Found[] = []
  const dropped = new Set<Chunk>()
  starts.forEach((s, i) => {
    const next = starts[i + 1]
    const bottom = next?.page === s.page ? next.top : -Infinity
    const block = chunks.filter((c) => c.page === s.page && c.y <= s.top + 3 && c.y > bottom + 3 && c !== s.date && !used.has(c))
    const inText = (c: Chunk) => c.x >= f.text.left - 3 && (f.text.right == null || c.x < f.text.right) && !(Math.abs(c.y - s.date.y) <= 3 && IS_DATE.test(c.text))
    const lines: Chunk[][] = []
    for (const c of block.filter(inText).sort(order)) {
      if (stops.some((stop) => sameLine(stop, c))) break
      const line = lines.at(-1)
      if (line && sameLine(line[0], c)) { line.push(c); continue }
      // Text further down belongs to the page, not to the booking.
      if ((line?.[0].y ?? s.top) - c.y > Math.max(15, 2.2 * c.size)) break
      lines.push([c])
    }
    const text = lines.map((l) => l.map((c) => c.text).join(' '))
    const first = label(text[0] ?? '')
    if (stops.some((stop) => sameLine(stop, s.amount)) || BALANCE_LINE.test(first) || f.skip.includes(first)) { dropped.add(s.amount); return }

    const date = toDate(s.date.text, reference)
    if (!date) throw new StatementError(`The date “${s.date.text}” on page ${s.page + 1} could not be read${/\d{4}/.test(s.date.text) ? '' : ': no year is printed anywhere. Pick when the statement ends'}.`)
    const before = block.filter((c) => Math.abs(c.y - s.top) <= 3 && c.x > s.date.x && c.x < f.text.left - 3 && !IS_DATE.test(c.text))
    const at = Math.min(f.nameLine, Math.max(0, text.length - 1))
    let [kind, name] = splitKind(text[at] ?? ''), rest = text.slice(at + 1)
    if (!name && rest.length) [name, ...rest] = rest
    kind = [...before.map((c) => c.text), ...text.slice(0, at), kind].filter(Boolean).join(' ')
    if (!name) name = kind || 'Unknown'
    const column = inColumn(s.amount, f.amounts)!, sign = signOf(s.amount.text)
    const cents = sizeOf(s.amount.text) * (column.sign ?? (sign ? (f.flip ? -sign : sign) : f.unsigned))
    const all = [name, ...rest].join(' ')
    found.push({
      date: s.date, amount: s.amount, lines, before,
      entry: { date, purchasedOn: all.match(/(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}/)?.[1] ?? date, cents, kind, name: f.nameAlone ? name : '', text: f.nameAlone ? rest.join(' ') : all, iban: '', feeCents: 0 },
    })
  })
  const missed = amounts.filter((a) => !used.has(a) && !dropped.has(a) && !stops.some((s) => sameLine(s, a)) && found.some((b) => b.amount.page === a.page && b.amount.y > a.y) && found.some((b) => b.amount.page === a.page && b.amount.y < a.y))
  return { found, missed }
}

interface Reading { statement: Statement; found: Found[]; missed: Chunk[]; opening: number | null; closing: number | null; spots: Chunk[]; off: number | null }

/** What else may tell the year when bookings carry only day and month */
interface Hint { name?: string; to?: string | null }

/**
 * The day bookings without a year are counted back from. `exact` is false when only the year is certain, so that
 * December before January is then told by the bookings themselves.
 */
function dated(texts: string[], today: string): { day: string; exact: boolean } | null {
  const cap = (d: string) => (d < today ? d : today)
  const month = (y: number, m: number) => cap(iso(y, m, daysIn(y, m)))
  const found = texts.flatMap((t) => {
    const named = fold(t).match(/\b(jan|feb|mae|mrz|apr|mai|jun|jul|aug|sep|okt|nov|dez)[a-z]*\.?\s(20\d{2})\b/)
    return named ? [month(+named[2], MONTHS.indexOf(named[1] === 'mrz' ? 'mae' : named[1]) + 1)] : []
  }).sort().at(-1)
  if (found) return { day: found, exact: true }
  const year = texts.flatMap((t) => [...t.matchAll(/(?<![\d.,])(20\d{2})(?![\d,])/g)].map((m) => m[1])).filter((y) => y <= today.slice(0, 4)).sort().at(-1)
  return year ? { day: cap(`${year}-12-31`), exact: false } : null
}

function apply(chunks: Chunk[], f: Format, today: string, hint: Hint = {}): Reading {
  const opening = f.opening && find(chunks, f.opening, IS_AMOUNT), closing = f.closing && find(chunks, f.closing, IS_AMOUNT)
  if ((f.opening && !opening) || (f.closing && !closing)) throw new StatementError(`The ${opening ? 'closing' : 'opening'} balance was not found. The layout of this statement seems to be different.`)
  const near = (c: Chunk | null) => (c ? chunks.filter((o) => sameLine(o, c) || (o.page === c.page && o.y > c.y && o.y - c.y < 30 && o.x < right(c) + 8 && right(o) > c.x - 8)).flatMap((o) => fullDates(o.text)) : []).filter((d) => d <= today)
  const past = (list: Chunk[]) => list.flatMap((c) => fullDates(c.text)).filter((d) => d <= today).sort().at(-1) ?? null
  const firstRow = chunks.filter((c) => isAmount(c.text) && c !== opening && c !== closing && inColumn(c, f.amounts) && c.page === 0).sort(order)[0]
  const head = chunks.filter((c) => c.page === 0 && (!firstRow || c.y > firstRow.y + 3)), texts = head.map((c) => c.text)
  const printed = past(head), certain = near(closing).sort().at(-1) ?? printed ?? hint.to ?? null
  // From the head, then the file's name, then a date in some booking's text, which only tells the year.
  const other = past(chunks)
  const reference = certain ? { day: certain, exact: true } : dated(texts, today) ?? dated([hint.name?.replace(/_/g, ' ').replace(/(20\d{2})[ .-]?(0[1-9]|1[0-2])(?!\d)/, '$1') ?? ''], today) ?? (other ? dated([other.slice(0, 4)], today) : null)
  const stops = [opening, closing].filter((c) => c != null)
  const { found, missed } = bookings(chunks, f, stops, reference?.day ?? null)
  if (reference && !reference.exact) {
    // January and December in one statement: December was the year before.
    const months = found.map((b) => b.entry.date.slice(5, 7)).sort()
    if (months[0] <= '03' && months.at(-1)! >= '10') for (const { entry } of found) if (entry.date.slice(5, 7) >= '10') {
      const before = `${+found.map((b) => b.entry.date).filter((d) => d.slice(5, 7) <= '03').sort().at(-1)!.slice(0, 4) - 1}${entry.date.slice(4)}`
      if (entry.purchasedOn === entry.date) entry.purchasedOn = before
      entry.date = before
    }
  }
  if (!found.length) throw new StatementError('No bookings were found where this layout has them.')
  const balance = (c: Chunk | null) => (c ? sizeOf(c.text) * (signOf(c.text) || 1) * (f.flipBalance ? -1 : 1) : null)
  const from = balance(opening), to = balance(closing)
  const entries = found.map((b) => b.entry), days = entries.map((e) => e.date).sort()
  const sum = entries.reduce((s, e) => s + e.cents, 0)

  const account = f.account && (find(chunks, f.account, IBAN) ?? find(chunks, f.account, ACCOUNT_NUMBER))
  const number = (account?.text.match(IBAN) ?? account?.text.match(ACCOUNT_NUMBER) ?? ownIban(chunks)?.text.match(IBAN))?.[0].replaceAll(' ', '') ?? ''
  const last = days.at(-1)!
  const oneMonth = f.wholeMonth && days[0].slice(0, 7) === last.slice(0, 7)
  const start = oneMonth ? `${last.slice(0, 7)}-01` : near(opening).sort()[0]
  const monthEnd = iso(+last.slice(0, 4), +last.slice(5, 7), daysIn(+last.slice(0, 4), +last.slice(5, 7)))
  // A date in the head is the statement's own when it is in the month of the last booking.
  const end = oneMonth ? monthEnd : near(closing).sort().at(-1) ?? (printed?.slice(0, 7) === last.slice(0, 7) ? printed : null)
  return {
    found, missed, opening: from, closing: to, spots: [opening, closing, account ?? null].filter((c) => c != null), off: from != null && to != null ? to - from - sum : null,
    statement: {
      bank: f.bank, iban: number, holder: '', from: start && start < days[0] ? start : days[0], to: end && end > last ? end : last,
      checked: from != null && to != null, closingCents: to, entries,
    },
  }
}

/** The account's own number is printed at the top; IBANs further down belong to other people. */
const ownIban = (chunks: Chunk[]) => {
  const first = chunks.filter((c) => c.page === 0 && IS_DATE.test(c.text)).sort(order).find((d) => chunks.some((c) => sameLine(c, d) && isAmount(c.text)))
  return chunks.find((c) => c.page === 0 && (!first || c.y > first.y + 3) && IBAN.test(c.text)) ?? null
}

const ends = (chunks: Chunk[]) => { const last = chunks.at(-1)?.page ?? 0; return chunks.filter((c) => c.page === 0 || c.page === last) }

/** Reads a PDF with one of the taught layouts, or returns null when none of them is meant for it. */
export function readTaught(file: StatementFile, formats: Format[], today: string): (Statement & { format: Format }) | null {
  if (!formats.length || !file.pages.length) return null
  const chunks = chunksOf(file.pages)
  const texts = new Set(ends(chunks).map((c) => label(c.text)))
  let problem: unknown = null
  for (const f of formats) {
    if (!texts.has(f.known)) continue
    try {
      const { statement, off } = apply(chunks, f, today, { name: file.name })
      if (off) throw new StatementError(offBy(off))
      return { ...statement, format: f }
    } catch (e) {
      if (!(e instanceof StatementError)) throw e
      problem ??= e
    }
  }
  if (problem) throw problem
  return null
}
const offBy = (off: number) => `Does not add up: opening balance plus bookings differs from the closing balance by ${(Math.abs(off) / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 })} €.`

/* --- teaching --- */

/** What can be guessed before anything is marked, for the user to confirm or change */
export function suggest(chunks: Chunk[]): Pick<Teaching, 'opening' | 'closing' | 'account' | 'known'> {
  const mark = (c: Chunk | null | undefined): Mark | null => (c ? chunks.indexOf(c) : null)
  const balances = chunks.filter((c) => isAmount(c.text)).map((c) => ({ c, by: labelOf(chunks, c, IS_AMOUNT)?.label ?? '' })).filter((b) => /saldo|kontostand|guthaben/.test(b.by) && !/verfueg|zwischen/.test(b.by))
  const opening = balances.find((b) => /alt|anfang|vortrag|letzt|beginn/.test(b.by)) ?? (balances.length > 1 ? balances[0] : undefined)
  const closing = balances.findLast((b) => /neu|end|aktuell|schluss/.test(b.by) && b !== opening) ?? balances.findLast((b) => b !== opening)
  const bank = ends(chunks).filter((c) => /bank|sparkasse|\bing\b/i.test(c.text) && c.text.length < 60 && label(c.text).length > 2).sort((a, b) => a.page - b.page || b.y - a.y)[0]
  return { opening: mark(opening?.c), closing: mark(closing?.c), account: mark(ownIban(chunks)), known: mark(bank) }
}

const german = (d: string) => d.split('-').reverse().join('.')
/** The period the user picked, as long as all bookings are inside; otherwise what the statement says */
export function periodOf(s: Pick<Statement, 'from' | 'to' | 'entries'>, picked: { from: string | null; to: string | null }, today: string) {
  const days = s.entries.map((e) => e.date).sort()
  if (picked.from && picked.from > days[0]) throw new StatementError(`The first booking is from ${german(days[0])}, so the statement cannot start on ${german(picked.from)}.`)
  if (picked.to && picked.to < days.at(-1)!) throw new StatementError(`The last booking is from ${german(days.at(-1)!)}, so the statement cannot end on ${german(picked.to)}.`)
  if (picked.to && picked.to > today) throw new StatementError('The statement cannot end in the future.')
  return { from: picked.from ?? s.from, to: picked.to ?? s.to }
}

type Sign = 1 | -1
export function learn(chunks: Chunk[], t: Teaching, today: string, name = ''): Format {
  const hint = { name, to: t.to }
  const at = (m: Mark | null | undefined) => (m == null ? null : (chunks[m] ?? null))
  const rows = t.bookings.map((b, i) => {
    const date = at(b.date), name = at(b.name), amount = at(b.amount), which = i ? 'second' : 'first'
    if (!date || !name || !amount) throw new StatementError(`Mark date, name and amount of the ${which} booking.`)
    if (!IS_DATE.test(date.text)) throw new StatementError(`“${date.text}” is not a date the app can read. Mark the date of the ${which} booking.`)
    if (!isAmount(amount.text)) throw new StatementError(`“${amount.text}” is not an amount like 1.234,56. Mark the amount of the ${which} booking.`)
    return { date, name, amount, chosen: b.out == null ? null : ((b.out ? -1 : 1) as Sign) }
  })
  const [a, b] = rows
  if (a.amount === b.amount) throw new StatementError('Both bookings have the same amount marked. Mark two different bookings.')
  const known = at(t.known)
  if (!known || label(known.text).length < 3) throw new StatementError('Mark a text that is on every statement of this bank, such as its name.')

  // Columns: aligned right, aligned left, or one column each for money out and money in.
  const near = (x: number, y: number, by = 6) => Math.abs(x - y) <= by
  const signs = rows.map((r) => signOf(r.amount.text))
  const oneColumn: AmountColumn | null = near(right(a.amount), right(b.amount)) ? { side: 'right', at: (right(a.amount) + right(b.amount)) / 2 } : near(a.amount.x, b.amount.x) ? { side: 'left', at: a.amount.x } : null
  /** How amounts are read when the two bookings go in these directions; null when that contradicts what is printed */
  const amountRule = (way: Sign[]): Pick<Format, 'amounts' | 'unsigned' | 'flip'> | null => {
    const own = !oneColumn && way[0] !== way[1] && !signs[0] && !signs[1]
    const amounts = oneColumn ? [oneColumn] : rows.map((r, i): AmountColumn => ({ side: 'right', at: right(r.amount), ...(own && { sign: way[i] }) }))
    const plain = way.filter((_, i) => !signs[i]), signed = way.flatMap((w, i) => (signs[i] ? [w === signs[i]] : []))
    if (!own && (new Set(plain).size > 1 || new Set(signed).size > 1)) return null
    const flip = signed[0] === false
    // Where only one direction carries a sign, no sign is the other direction.
    return { amounts, flip, unsigned: plain[0] ?? (flip ? -1 : 1) }
  }
  // Without a word from the user: a minus is money out, no sign beside a minus is money in, and Soll is left of Haben.
  const guess = rows.map((r, i): Sign => {
    const o = 1 - i
    if (r.chosen) return r.chosen
    if (signs[i]) return signs[i] as Sign
    if (signs[o]) return -signs[o] as Sign
    if (oneColumn) return rows[o].chosen ?? -1
    return rows[o].chosen ? (-rows[o].chosen! as Sign) : r.amount.x < rows[o].amount.x ? -1 : 1
  })

  const grouped = a.date === b.date
  const rises = rows.map((r) => r.amount.y - r.date.y)
  const textLeft = Math.min(a.name.x, b.name.x), amountLeft = Math.min(a.amount.x, b.amount.x)
  const top = (r: (typeof rows)[number]) => (grouped ? r.amount.y : r.date.y)
  const above = Math.max(0, ...rows.map((r) => r.name.y - top(r)))
  const lineOf = (r: (typeof rows)[number]) => new Set(chunks.filter((c) => c.page === r.name.page && c.y <= top(r) + (above > 3 ? above : 0) + 3 && c.y > r.name.y + 3 && c.x >= textLeft - 3 && c.x < amountLeft).map((c) => Math.round(c.y / 3))).size
  const format: Format = {
    bank: t.bank.trim(), known: label(known.text),
    date: { left: (a.date.x + b.date.x) / 2, right: (right(a.date) + right(b.date)) / 2 }, grouped,
    text: { left: textLeft, right: amountLeft > textLeft ? amountLeft - 2 : null },
    nameLine: Math.min(lineOf(a), lineOf(b)), rise: above > 3 ? above : 0, nameAlone: true,
    ...(amountRule(guess) ?? amountRule(guess.map(() => -1))!), amountRise: !grouped && near(rises[0], rises[1], 3) ? (rises[0] + rises[1]) / 2 : null,
    opening: null, closing: null, flipBalance: false, account: null, skip: [],
  }
  for (const [key, prefer, what] of [['opening', 'first', 'opening balance'], ['closing', 'last', 'closing balance']] as const) {
    const c = at(t[key])
    if (!c) continue
    if (!isAmount(c.text)) throw new StatementError(`“${c.text}” is not an amount. Mark the ${what}.`)
    format[key] = spotOf(chunks, c, IS_AMOUNT, prefer)
  }
  const account = at(t.account)
  if (account && account !== ownIban(chunks)) {
    const value = [IBAN, ACCOUNT_NUMBER].find((v) => v.test(account.text))
    if (!value) throw new StatementError(`“${account.text}” is not an account number or IBAN.`)
    format.account = spotOf(chunks, account, value, 'first')
  }
  format.skip = t.skip.map((m) => at(m)).filter((c) => c != null).map((c) => label(chunks.filter((o) => sameLine(o, c) && o.x >= textLeft - 3 && (format.text.right == null || o.x < format.text.right)).sort(order).map((o) => o.text).join(' ')))
  if (format.skip.includes('')) throw new StatementError('This line has no text to recognise it by, so it cannot be left out.')

  // The balances decide: only with the right directions do the bookings add up to them.
  const as = (way: Sign[], flipBalance = false) => { const rule = amountRule(way); return rule && { ...rule, flipBalance } }
  const others = ([[-1, 1], [1, -1], [-1, -1], [1, 1]] as Sign[][]).map((w) => as(w))
  // Turning everything round, balances too, adds up as well. So what the user chose goes first, otherwise what is printed.
  const tries = rows.some((x) => x.chosen) ? [as(guess), as(guess, true), ...others] : [as(guess), ...others, as(guess, true)]
  const fits = tries.find((x) => x && apply(chunks, { ...format, ...x }, today, hint).off === 0)
  if (fits) Object.assign(format, fits)
  else if (!amountRule(guess)) throw new StatementError('One booking is money out and one is money in, but their amounts look alike. Check “Money out” and “Money in”.')
  const reading = apply(chunks, format, today, hint)
  const { from, to } = periodOf(reading.statement, t, today)
  const [y, m] = to.split('-').map(Number)
  if ((t.from || t.to) && from === iso(y, m, 1) && to === iso(y, m, daysIn(y, m))) format.wholeMonth = true
  if (t.nameAlone != null) format.nameAlone = t.nameAlone
  else {
    // Lines that run to the edge of the column were broken there, and numbers or slashes belong to a purpose: then the
    // name does not end with its line.
    const width = (l: Chunk[]) => right(l.at(-1)!) - l[0].x
    const widest = Math.max(...reading.found.flatMap((r) => r.lines.map(width)))
    const running = reading.found.filter((r) => {
      const line = r.lines[format.nameLine]
      return line && ((r.lines.length > format.nameLine + 1 && width(line) > widest * 0.85) || /\/|\d{4}/.test(splitKind(line.map((c) => c.text).join(' '))[1]))
    })
    format.nameAlone = running.length <= reading.found.length / 4
  }
  return format
}

/** How the file reads with this format, for the user to check before saving */
export function tryOut(chunks: Chunk[], format: Format, today: string, marked: (Mark | null)[] = [], picked: { from: string | null; to: string | null } = { from: null, to: null }, name = ''): TeachResult {
  const { statement: s, found, missed, opening, closing, spots, off } = apply(chunks, format, today, { name, to: picked.to })
  const mark = (c: Chunk) => chunks.indexOf(c)
  return {
    bookings: found.map((b) => ({ date: b.entry.date, name: b.entry.name || b.entry.text, kind: b.entry.kind, cents: b.entry.cents, at: { date: mark(b.date), amount: mark(b.amount), text: [...b.before, ...b.lines.flat()].map(mark) } })),
    missed: missed.map(mark), spots: spots.map(mark), opening, closing, off, account: s.iban, out: marked.map((m) => (found.find((b) => mark(b.amount) === m)?.entry.cents ?? -1) < 0), ...periodOf(s, picked, today), nameAlone: format.nameAlone,
  }
}
