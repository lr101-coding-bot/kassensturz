export const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
export const LONG_MONTHS = 'January February March April May June July August September October November December'.split(' ')

export const dec = (n: number, digits = 2, most = digits) => n.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: most })
export const eur = (cents: number, digits = 2) => {
  const s = dec(Math.abs(cents) / 100, digits)
  return `${cents < 0 && /[1-9]/.test(s) ? '−' : ''}${s}\u00a0€`
}
export const signed = (cents: number, digits = 2) => (cents > 0 ? '+' : '') + eur(cents, digits)
export const percent = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${dec(Math.abs(n), 0)}\u00a0%`
export const nice = (d: string) => `${+d.slice(8)}\u00a0${MONTHS[+d.slice(5, 7) - 1]}\u00a0${d.slice(0, 4)}`
export const sum = <T,>(list: T[], f: (x: T) => number) => list.reduce((t, x) => t + f(x), 0)
/** "ING", or "ING …0001" when there are several accounts at that bank */
export function accountName(a: { bank: string; iban: string | null }, all: { bank: string }[]) {
  return `${a.bank ?? 'Bank account'}${a.iban && all.filter((x) => x.bank === a.bank).length > 1 ? ` …${a.iban.slice(-4)}` : ''}`
}
export const iban = (s: string) => (s.length > 12 ? `${s.slice(0, 4)} … ${s.slice(-4)}` : s)
// In an order in which neighbours stay apart, also for the colour-blind
export const COLORS = [7, 6, 5, 4, 3, 2, 1].map((n) => `var(--c${n})`)
export const plural = (n: number, one: string, more = one + 's') => `${n} ${n === 1 ? one : more}`

/** Reads what people type here: "1.234,56", "5.000" (five thousand), "3,5", "3.5", "12 €". NaN if it is no number. */
export function parseNumber(input: string) {
  const s = input.replace(/[\s\u00a0€%]/g, '').replace('−', '-')
  if (!/^[+-]?[\d.,]*\d[\d.,]*$/.test(s)) return NaN
  if (s.includes(',')) return /^[^,]*,\d*$/.test(s) ? Number(s.replaceAll('.', '').replace(',', '.')) : NaN
  return Number(/^[+-]?\d{1,3}(\.\d{3})+$/.test(s) ? s.replaceAll('.', '') : s)
}
