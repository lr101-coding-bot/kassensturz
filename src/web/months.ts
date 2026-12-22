import { daysIn } from '../shared/dates.ts'
import type { Spending } from '../shared/types.ts'

const monthAfter = (key: string) => { const [y, m] = key.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}` }

/** The last twelve months that statements cover from beginning to end. A half month would distort every average. */
export function fullMonths({ from, upTo }: Spending['everyday']): string[] {
  if (!from || !upTo) return []
  const months: string[] = []
  let key = +from.slice(8) <= 4 ? from.slice(0, 7) : monthAfter(from.slice(0, 7))
  const last = +upTo.slice(8) === daysIn(+upTo.slice(0, 4), +upTo.slice(5, 7)) ? upTo.slice(0, 7) : null
  for (; key < upTo.slice(0, 7) || key === last; key = monthAfter(key)) months.push(key)
  return months.slice(-12)
}
