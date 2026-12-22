import { addDays, daysBetween } from '../shared/dates.ts'
import type { Account, Portfolio, Savings, Transfer, Wealth, WealthPoint } from '../shared/types.ts'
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

export function loadWealth(db: Db, today: string, portfolio: Portfolio, savings: Savings, valueAt: ValueAt, savedOn: Map<string, number>, transfers: Transfer[]): Wealth {
  const files = db.all(`SELECT ${ACCOUNT} AS account, f.bank, f.iban, f.from_date, f.to_date, f.closing, (SELECT MAX(date) FROM bookings WHERE file = f.id) AS last
    FROM files f WHERE f.error IS NULL ORDER BY f.to_date, f.id`)
  const uncounted = new Set(db.all('SELECT account FROM uncounted_accounts').map((r) => r.account))
  const byAccount = Map.groupBy(bookings(db), (b) => b.account)
  const accounts: Account[] = []
  const counted: ((date: string) => number)[] = []
  const starts: string[] = []
  for (const [id, own] of Map.groupBy(files, (f) => f.account as string)) {
    // The balance holds from the file's last booking on. Its period may reach into days that another file has bookings for.
    const closings = own.filter((f) => f.closing != null).map((f) => ({ to: (f.last ?? f.to_date) as string, cents: f.closing as number })).sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0))
    // Several bookings a day become one, so that long histories stay quick.
    const perDay = new Map<string, number>()
    for (const b of byAccount.get(id) ?? []) perDay.set(b.date, (perDay.get(b.date) ?? 0) + b.cents)
    const balance = closings.length ? balanceOf(closings, [...perDay].map(([date, cents]) => ({ date, cents }))) : null
    const asOf = own.at(-1)!.to_date as string
    // Money sent here after the last statement is already gone from the other account, so it must not be missing here.
    const here = `account:${id}`
    const arrivals = balance ? transfers.filter((t) => !t.arrived && t.account !== id && (t.to === here || t.from === here) && t.date > addDays(asOf, -5)).map((t) => ({ date: t.date, cents: t.to === here ? t.cents : -t.cents })) : []
    const since = arrivals.reduce((s, a) => s + a.cents, 0)
    accounts.push({ id, since, bank: own.at(-1)!.bank, iban: own.at(-1)!.iban || null, balance: balance?.(asOf > today ? asOf : today) ?? null, asOf, counted: !uncounted.has(id) })
    if (balance && !uncounted.has(id)) { counted.push(arrivals.length ? (d) => arrivals.reduce((s, a) => s + (a.date <= d ? a.cents : 0), balance(d)) : balance); starts.push(own.map((f) => f.from_date).sort()[0]) }
  }
  // On its way between two accounts, money is still there.
  const inTotal = new Set(accounts.filter((a) => a.counted && a.balance != null).map((a) => `account:${a.id}`))
  const onTheWay = transfers.flatMap((t) => (t.arrived && t.arrived !== t.date && inTotal.has(t.from!) && inTotal.has(t.to!)
    ? [t.arrived > t.date ? { from: t.date, until: t.arrived, cents: t.cents } : { from: t.arrived, until: t.date, cents: -t.cents }] : []))
  const at = (date: string): WealthPoint => ({ date, accounts: counted.reduce((s, f) => s + f(date), 0) + onTheWay.reduce((s, w) => s + (w.from <= date && date < w.until ? w.cents : 0), 0), savings: savedOn.get(date) ?? 0, portfolio: valueAt(date).value })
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
