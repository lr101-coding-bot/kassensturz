import { addDays, daysBetween } from '../shared/dates.ts'
import type { Portfolio, Savings, Transfer, Wealth, WealthPoint } from '../shared/types.ts'
import type { Held } from './accounts.ts'
import type { ValueAt } from './portfolio.ts'

const POINTS = 360

export function loadWealth(today: string, held: Held[], portfolio: Portfolio, savings: Savings, valueAt: ValueAt, savedOn: (date: string) => number, transfers: Transfer[]): Wealth {
  const own = held.filter((a) => a.kind === 'bank' && a.valueOn)
  // On its way between two accounts, money is still there.
  const inTotal = new Set(held.filter((a) => a.kind !== 'none' && a.valueOn).map((a) => `account:${a.id}`))
  const onTheWay = transfers.flatMap((t) => (t.arrived && t.arrived !== t.date && inTotal.has(t.from!) && inTotal.has(t.to!)
    ? [t.arrived > t.date ? { from: t.date, until: t.arrived, cents: t.cents } : { from: t.arrived, until: t.date, cents: -t.cents }] : []))
  const at = (date: string): WealthPoint => ({ date, accounts: own.reduce((s, a) => s + a.valueOn!(date), 0) + onTheWay.reduce((s, w) => s + (w.from <= date && date < w.until ? w.cents : 0), 0), savings: savedOn(date), portfolio: valueAt(date).value })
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
