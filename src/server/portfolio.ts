import { addDays, daysBetween, nextMonth } from '../shared/dates.ts'
import type { Etf, Portfolio, Trade } from '../shared/types.ts'
import type { Db } from './db.ts'
import { combine, documents, type Own } from './holdings.ts'

interface Price { date: string; price: number; manual: number }

const pricesOf = (db: Db, symbol: string) => db.all<Price>('SELECT date, price, manual FROM prices WHERE symbol = ? ORDER BY date', symbol)
const lastUpTo = (prices: Price[], date: string) => prices.findLast((p) => p.date <= date)

/** Adds every Sparplan purchase that is due, at the price of its day or the next trading day, marked as estimated. */
export function runPlans(db: Db, today: string) {
  const etfs = db.all('SELECT * FROM etfs WHERE plan_next <= ?', today)
  if (etfs.length) db.transaction(() => etfs.forEach((etf) => runPlan(db, etf, today)))
}

function runPlan(db: Db, etf: Record<string, any>, today: string) {
  const prices = pricesOf(db, etf.symbol)
  let due: string = etf.plan_next
  while (due <= today) {
    if (etf.plan_cents > 0) {
      const price = prices.find((p) => p.date >= due && p.date <= today)
      if (!price) break
      // Weekends and holidays are short. A longer gap means the ETF has no price history there, and any estimate would be wrong.
      if (daysBetween(due, price.date) <= 10) db.run(`INSERT INTO trades (etf, date, shares, cents, kind, estimated) VALUES (?, ?, ?, ?, 'plan', 1)`, etf.id, price.date, etf.plan_cents / 100 / price.price, etf.plan_cents)
    }
    due = nextMonth(due)
  }
  if (due !== etf.plan_next) db.run('UPDATE etfs SET plan_next = ? WHERE id = ?', due, etf.id)
}

export type ValueAt = (date: string) => { value: number; paid: number }

export function loadPortfolio(db: Db, today: string): Portfolio & { valueAt: ValueAt; own: Map<number, Own> } {
  const byHand = Map.groupBy(db.all('SELECT * FROM trades ORDER BY date, id').map((t) => ({ ...t, estimated: !!t.estimated }) as Trade), (t) => t.etf)
  const docs = documents(db), prices = new Map<string, Price[]>()
  for (const e of db.all('SELECT DISTINCT symbol FROM etfs')) prices.set(e.symbol, pricesOf(db, e.symbol))
  const own = new Map<number, Own>()
  const trades = db.all('SELECT id, isin, symbol FROM etfs').flatMap((e) => {
    const list = prices.get(e.symbol)!
    const both = combine(byHand.get(e.id) ?? [], docs.get(e.isin) ?? [], e.id, (date) => (lastUpTo(list, date) ?? list[0])?.price ?? 0)
    own.set(e.id, both.own)
    return both.trades
  }).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  const etfs = db.all('SELECT * FROM etfs ORDER BY id').map((e): Etf => {
    const mine = trades.filter((t) => t.etf === e.id)
    const history = prices.get(e.symbol)!
    const last = lastUpTo(history, today)
    return {
      id: e.id, isin: e.isin, name: e.name, symbol: e.symbol,
      shares: mine.reduce((s, t) => s + t.shares, 0), estimated: mine.reduce((s, t) => s + (t.estimated ? t.shares : 0), 0),
      price: last?.price ?? null, priceDate: last?.date ?? null, manualPrice: !!last?.manual,
      paidCents: mine.reduce((s, t) => s + t.cents, 0), planCents: e.plan_cents, planDay: e.plan_day, planNext: e.plan_next,
    }
  })
  const valueAt: ValueAt = (date) => {
    const done = trades.filter((t) => t.date <= date)
    let value = 0
    for (const e of etfs) {
      const shares = done.reduce((s, t) => s + (t.etf === e.id ? t.shares : 0), 0)
      const list = prices.get(e.symbol)!
      if (shares) value += shares * ((lastUpTo(list, date) ?? list[0])?.price ?? 0)
    }
    return { value: Math.round(value * 100), paid: done.reduce((s, t) => s + t.cents, 0) }
  }
  const history: Portfolio['history'] = []
  if (trades.length) {
    const start = trades[0].date
    const step = Math.max(1, Math.ceil(daysBetween(start, today) / 160))
    const dates: string[] = []
    for (let d = today; d >= start; d = addDays(d, -step)) dates.unshift(d)
    for (const date of dates) history.push({ date, ...valueAt(date) })
  }
  return { bank: db.get('SELECT bank FROM depot')?.bank ?? null, etfs, trades: trades.toReversed(), history, valueAt, own }
}
