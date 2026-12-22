import { daysIn, iso } from '../../shared/dates.ts'
import type { Payment, Spending } from '../../shared/types.ts'
import { LONG_MONTHS, MONTHS } from '../format.ts'

export type Mode = 'month' | 'year' | 'life'
export interface When { mode: Mode; y: number; m: number }

/** One period cut into the columns of the store table. */
export interface Period {
  title: string
  has: (date: string) => boolean
  /** The stretch it is compared with: only as many days as the current period has had so far */
  before: ((date: string) => boolean) | null
  beforeName: string
  columns: string[]
  columnOf: (date: string) => number
  columnName: (i: number) => string
  showLabel: (i: number) => boolean
  shaded: number[]
  months: number
  unfinished: boolean
}

export const monthKey = (y: number, m: number) => iso(y, m, 1).slice(0, 7)
/** Months since year 0, for comparing and stepping */
export const monthIndex = (date: string) => +date.slice(0, 4) * 12 + +date.slice(5, 7) - 1
export const range = (s: Spending) => ({ first: s.from!, last: s.upTo! })

export function periodOf({ mode, y, m }: When, s: Spending, narrow: boolean): Period {
  const { first, last } = range(s)
  const letters = MONTHS.map((x) => x[0])
  if (mode === 'month') {
    const key = monthKey(y, m), n = daysIn(y, m), unfinished = last.startsWith(key) && +last.slice(8) < n
    const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1]
    const beforeKey = monthKey(py, pm), limit = unfinished ? beforeKey + last.slice(7) : beforeKey + '-31'
    const shared = {
      title: `${LONG_MONTHS[m - 1]} ${y}`, has: (d: string) => d.startsWith(key),
      before: beforeKey >= first.slice(0, 7) ? (d: string) => d.startsWith(beforeKey) && d <= limit : null,
      beforeName: unfinished ? `1–${+last.slice(8)} ${MONTHS[pm - 1]}` : LONG_MONTHS[pm - 1], months: 1, unfinished,
    }
    if (narrow) {
      const starts = Array.from({ length: Math.ceil(n / 7) }, (_, i) => i * 7 + 1)
      return { ...shared, columns: starts.map(String), columnOf: (d) => Math.floor((+d.slice(8) - 1) / 7), columnName: (i) => `${starts[i]}–${Math.min(n, starts[i] + 6)} ${MONTHS[m - 1]}`, showLabel: () => true, shaded: [] }
    }
    const days = Array.from({ length: n }, (_, i) => i)
    return {
      ...shared, columns: days.map((i) => String(i + 1)), columnOf: (d) => +d.slice(8) - 1, columnName: (i) => `${i + 1} ${MONTHS[m - 1]}`,
      showLabel: (i) => i === 0 || (i + 1) % 5 === 0, shaded: days.filter((i) => [0, 6].includes(new Date(Date.UTC(y, m - 1, i + 1)).getUTCDay())),
    }
  }
  if (mode === 'year') {
    const unfinished = last.startsWith(String(y)) && last.slice(5) < '12-31', limit = `${y - 1}${unfinished ? last.slice(4) : '-12-31'}`
    return {
      title: String(y), has: (d) => d.startsWith(String(y)), before: y - 1 >= +first.slice(0, 4) ? (d) => d.startsWith(String(y - 1)) && d <= limit : null,
      beforeName: unfinished ? `1 Jan–${+last.slice(8)} ${MONTHS[+last.slice(5, 7) - 1]} ${y - 1}` : String(y - 1),
      columns: narrow ? letters : MONTHS, columnOf: (d) => +d.slice(5, 7) - 1, columnName: (i) => `${MONTHS[i]} ${y}`, showLabel: () => true, shaded: [],
      months: (unfinished ? +last.slice(5, 7) : 12) - (first.startsWith(String(y)) ? +first.slice(5, 7) - 1 : 0), unfinished,
    }
  }
  const from = +first.slice(0, 4), years = +last.slice(0, 4) - from + 1
  const life = { title: 'Lifetime', has: () => true, before: null, beforeName: '', months: monthIndex(last) - monthIndex(first) + 1, unfinished: false }
  if (narrow || years > 5) {
    return { ...life, columns: Array.from({ length: years }, (_, i) => (years > 6 && narrow ? `’${(from + i) % 100}` : String(from + i))), columnOf: (d) => +d.slice(0, 4) - from, columnName: (i) => String(from + i), showLabel: (i) => years <= 6 || !narrow || i % 2 === 0, shaded: [] }
  }
  const quarters = Array.from({ length: years * 4 }, (_, i) => i)
  return {
    ...life, columns: quarters.map((i) => (i % 4 ? '' : String(from + i / 4))), columnOf: (d) => (+d.slice(0, 4) - from) * 4 + Math.floor((+d.slice(5, 7) - 1) / 3),
    columnName: (i) => `Q${(i % 4) + 1} ${from + Math.floor(i / 4)}`, showLabel: (i) => i % 4 === 0, shaded: quarters.filter((i) => Math.floor(i / 4) % 2 === 1),
  }
}

/** One store, category, or the regular bills together, within a period */
export interface Row {
  name: string
  color: string
  cells: Record<number, { cents: number; count: number }>
  cents: number
  count: number
  before: number
  stores: Row[]
}

export const emptyRow = (name: string, color: string): Row => ({ name, color, cells: {}, cents: 0, count: 0, before: 0, stores: [] })

/** Every store with payments in the period. */
export function storeRows(payments: Payment[], period: Period, colorOf: (store: string) => string): Row[] {
  const rows = new Map<string, Row>()
  for (const p of payments) {
    const now = period.has(p.date), before = period.before?.(p.date)
    if (!now && !before) continue
    const row = rows.get(p.store) ?? rows.set(p.store, emptyRow(p.store, colorOf(p.store))).get(p.store)!
    if (now) {
      const cell = (row.cells[period.columnOf(p.date)] ??= { cents: 0, count: 0 })
      cell.cents += p.cents; cell.count++
      row.cents += p.cents; row.count++
    }
    if (before) row.before += p.cents
  }
  return [...rows.values()].filter((r) => r.count)
}

export function combine(name: string, color: string, stores: Row[]): Row {
  const total = emptyRow(name, color)
  for (const s of stores) {
    total.cents += s.cents; total.count += s.count; total.before += s.before
    for (const [i, c] of Object.entries(s.cells)) {
      const cell = (total.cells[+i] ??= { cents: 0, count: 0 })
      cell.cents += c.cents; cell.count += c.count
    }
  }
  return { ...total, stores }
}
