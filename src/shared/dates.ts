const pad = (n: number) => String(n).padStart(2, '0')
export const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`
export const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()
export const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10)
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5)
/** The last entry up to a day, in a list sorted by date */
export function upTo<T extends { date: string }>(list: T[], date: string): T | undefined {
  let low = 0, high = list.length
  while (low < high) { const mid = (low + high) >> 1; if (list[mid].date <= date) low = mid + 1; else high = mid }
  return list[low - 1]
}
/** Sums up amounts by day: what they come to until the end of any day */
export function running(days: { date: string; cents: number }[]): (date: string) => number {
  let sum = 0
  const sums = [...days].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((d) => ({ date: d.date, sum: (sum += d.cents) }))
  return (date) => upTo(sums, date)?.sum ?? 0
}
/** Same day next month. Sparplan days stop at 28, so every month has them. */
export const nextMonth = (d: string) => {
  const [y, m, day] = d.split('-').map(Number)
  return m === 12 ? iso(y + 1, 1, day) : iso(y, m + 1, day)
}
/** The first date from `from` on that falls on this day of the month. */
export const nextDay = (day: number, from: string) => {
  const [y, m] = from.split('-').map(Number)
  const d = iso(y, m, day)
  return d >= from ? d : nextMonth(d)
}
/** Banks and stock exchange are in Germany, so "today" is too, wherever the server runs. */
const berlin = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' })
export const berlinDate = (time: Date) => berlin.format(time)
export const today = () => berlinDate(new Date())
export const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s)
