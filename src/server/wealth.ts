import { addDays, daysBetween } from '../shared/dates.ts'
import type { Portfolio, Savings, Wealth, WealthPoint } from '../shared/types.ts'
import type { Held } from './accounts.ts'
import type { Linked } from './lines.ts'
import type { ValueAt } from './portfolio.ts'

/** Every day for about four years, so that a single month has a proper line too */
const POINTS = 1500

interface OnTheWay { from: string; until: string; cents: number }
/** How long money may be gone from the statements and still count as on its way, and how much of it may stay behind */
const DAYS = 14, PART = 0.02

/**
 * Money that leaves one account and turns up in another one days later, with no statement that shows where it was in
 * between: at a bank without statements, or one whose statement has no balance. Until then it is still the user's.
 */
function between(held: Held[], savings: Savings, transfers: Linked[], inTotal: Set<string>): OnTheWay[] {
  // Added to or taken from an account whose statements do not show it yet, so nothing is missing.
  const booked = new Set([...held.filter((a) => inTotal.has(`account:${a.id}`)).flatMap((a) => a.arrivals), ...savings.log].filter((l) => l.line && !l.skipped).map((l) => l.line))
  const loose = transfers.filter((t) => t.from !== 'portfolio' && t.to !== 'portfolio' && (t.arrived ? inTotal.has(t.from!) !== inTotal.has(t.to!) : inTotal.has(`account:${t.account}`) && !booked.has(t.line)))
  const left = loose.filter((t) => (t.arrived ? inTotal.has(t.from!) : t.from === `account:${t.account}`))
  const back = new Set(loose.filter((t) => !left.includes(t)).map((t) => ({ date: t.arrived ?? t.seen, cents: t.cents })))
  return left.flatMap((t) => {
    const off = (b: { cents: number }) => Math.abs(b.cents - t.cents)
    const found = [...back].filter((b) => b.date >= t.seen && daysBetween(t.seen, b.date) <= DAYS && off(b) <= t.cents * PART).sort((a, b) => off(a) - off(b) || (a.date < b.date ? -1 : 1))[0]
    if (!found) return []
    back.delete(found)
    return [{ from: t.seen, until: found.date, cents: Math.min(t.cents, found.cents) }]
  })
}

export function loadWealth(today: string, held: Held[], portfolio: Portfolio, savings: Savings, valueAt: ValueAt, savedOn: (date: string) => number, transfers: Linked[]): Wealth {
  const own = held.filter((a) => a.kind === 'bank' && a.valueOn)
  // On its way between two accounts, money is still there.
  const inTotal = new Set(held.filter((a) => a.kind !== 'none' && a.valueOn).map((a) => `account:${a.id}`))
  const onTheWay: OnTheWay[] = [...between(held, savings, transfers, inTotal), ...transfers.flatMap((t) => (t.arrived && t.arrived !== t.date && inTotal.has(t.from!) && inTotal.has(t.to!)
    ? [t.arrived > t.date ? { from: t.date, until: t.arrived, cents: t.cents } : { from: t.arrived, until: t.date, cents: -t.cents }] : []))]
  const at = (date: string): WealthPoint => {
    const parts = own.map((a) => a.valueOn!(date))
    return { date, parts, accounts: parts.reduce((s, p) => s + p, 0) + onTheWay.reduce((s, w) => s + (w.from <= date && date < w.until ? w.cents : 0), 0), savings: savedOn(date), portfolio: valueAt(date).value }
  }
  const total = (p: WealthPoint) => p.accounts + p.savings + p.portfolio

  const accounts = held.map(({ end, leaves, bookings, arrivals, valueOn, ...account }) => account)
  const start = [...held.filter((a) => a.kind !== 'none' && a.valueOn).map((a) => a.first), portfolio.trades.at(-1)?.date, savings.history[0]?.date].filter((d) => d != null).sort()[0]
  if (!start || start > today) return { accounts, history: [], month: 0, year: 0 }
  const step = Math.max(1, Math.ceil(daysBetween(start, today) / POINTS))
  const history: WealthPoint[] = []
  for (let d = today; d >= start; d = addDays(d, -step)) history.unshift(at(d))

  /** Shares and balances typed in for the first time are new to the app, not new money. */
  const since = (first: string) => {
    const from = addDays(first, -1) < start ? start : addDays(first, -1)
    const entered = [...portfolio.trades.filter((t) => t.kind === 'opening'), ...savings.log.filter((l) => l.kind === 'set')]
      .reduce((s, e) => s + (e.date > from ? e.cents : 0), 0)
    return total(at(today)) - total(at(from)) - entered
  }
  return { accounts, history, month: since(`${today.slice(0, 7)}-01`), year: since(`${today.slice(0, 4)}-01-01`) }
}
