import { addDays, daysBetween } from '../shared/dates.ts'
import type { Account, Portfolio, Savings, Wealth, WealthPoint } from '../shared/types.ts'
import type { Db } from './db.ts'
import type { ValueAt } from './portfolio.ts'
import { ACCOUNT, bookings } from './spending.ts'

const POINTS = 360

/**
 * An account's balance on any day, worked out from the nearest statement that ends on or after it. A missing statement
 * in between therefore shifts nothing. Before the first booking the opening balance is assumed, after the last
 * statement its closing balance.
 */
function balanceOf(closings: { to: string; cents: number }[], days: { date: string; cents: number }[]) {
  return (date: string) => {
    const anchor = closings.find((c) => c.to >= date) ?? closings.at(-1)!
    let cents = anchor.cents
    for (const b of days) {
      if (b.date > date && b.date <= anchor.to) cents -= b.cents
      else if (b.date <= date && b.date > anchor.to) cents += b.cents
    }
    return cents
  }
}

export function loadWealth(db: Db, today: string, portfolio: Portfolio, savings: Savings, valueAt: ValueAt, savedOn: Map<string, number>): Wealth {
  const files = db.all(`SELECT ${ACCOUNT} AS account, f.bank, f.iban, f.from_date, f.to_date, f.closing FROM files f WHERE f.error IS NULL ORDER BY f.to_date, f.id`)
  const uncounted = new Set(db.all('SELECT account FROM uncounted_accounts').map((r) => r.account))
  const byAccount = Map.groupBy(bookings(db), (b) => b.account)
  const accounts: Account[] = []
  const counted: ((date: string) => number)[] = []
  const starts: string[] = []
  for (const [id, own] of Map.groupBy(files, (f) => f.account as string)) {
    const closings = own.filter((f) => f.closing != null).map((f) => ({ to: f.to_date as string, cents: f.closing as number }))
    // Several bookings a day become one, so that long histories stay quick.
    const perDay = new Map<string, number>()
    for (const b of byAccount.get(id) ?? []) perDay.set(b.date, (perDay.get(b.date) ?? 0) + b.cents)
    const balance = closings.length ? balanceOf(closings, [...perDay].map(([date, cents]) => ({ date, cents }))) : null
    const asOf = own.at(-1)!.to_date as string
    accounts.push({ id, bank: own.at(-1)!.bank, iban: own.at(-1)!.iban || null, balance: balance?.(asOf > today ? asOf : today) ?? null, asOf, counted: !uncounted.has(id) })
    if (balance && !uncounted.has(id)) { counted.push(balance); starts.push(own.map((f) => f.from_date).sort()[0]) }
  }
  const at = (date: string): WealthPoint => ({ date, accounts: counted.reduce((s, f) => s + f(date), 0), savings: savedOn.get(date) ?? 0, portfolio: valueAt(date).value })
  const total = (p: WealthPoint) => p.accounts + p.savings + p.portfolio

  const start = [...starts, portfolio.trades.at(-1)?.date, savings.history[0]?.date].filter((d) => d != null).sort()[0]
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
