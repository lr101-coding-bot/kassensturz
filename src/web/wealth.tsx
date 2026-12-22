import { useState } from 'react'
import { daysIn } from '../shared/dates.ts'
import type { Place, Spending } from '../shared/types.ts'
import { StackChart } from './charts.tsx'
import { dec, eur, LONG_MONTHS, nice, signed, sum } from './format.ts'
import { useApp } from './hooks.ts'

const monthAfter = (key: string) => { const [y, m] = key.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}` }

/** The last twelve months that statements cover from beginning to end. A half month would distort every average. */
function fullMonths({ from, upTo }: Spending['everyday']): string[] {
  if (!from || !upTo) return []
  const months: string[] = []
  let key = +from.slice(8) <= 4 ? from.slice(0, 7) : monthAfter(from.slice(0, 7))
  const last = +upTo.slice(8) === daysIn(+upTo.slice(0, 4), +upTo.slice(5, 7)) ? upTo.slice(0, 7) : null
  for (; key < upTo.slice(0, 7) || key === last; key = monthAfter(key)) months.push(key)
  return months.slice(-12)
}

/** What do I have, and am I doing fine? */
export function Wealth() {
  const { state: { wealth, spending, portfolio, savings } } = useApp()
  const [year, setYear] = useState(false)
  const now = wealth.history.at(-1)
  const total = now ? now.accounts + now.savings + now.portfolio : 0

  const { payments, income, stores } = spending, { upTo } = spending.everyday
  const months = new Set(fullMonths(spending.everyday)), n = months.size
  const spentIn = (keep: (date: string) => boolean) => sum(payments.filter((p) => keep(p.date)), (p) => p.cents)
  const earnedIn = (keep: (date: string) => boolean) => sum(income.filter((p) => keep(p.date)), (p) => p.cents)
  const full = (d: string) => months.has(d.slice(0, 7)), current = (d: string) => d.startsWith(upTo?.slice(0, 7) ?? 'none')
  const spent = spentIn(full), earned = earnedIn(full)
  const left = earnedIn(current) - spentIn(current)
  const bills = sum(payments.filter((p) => full(p.date) && stores[p.store].regular), (p) => p.cents)
  const cash = now ? now.accounts + now.savings : 0
  const period = n === 12 ? 'last 12 months' : n === 1 ? 'last full month' : `last ${n} months`
  const figures: [string, string, string][] = []
  if (upTo) figures.push([`Left in ${LONG_MONTHS[+upTo.slice(5, 7) - 1]}`, eur(left, 0), `of ${eur(earnedIn(current), 0)} income, up to ${nice(upTo).replace(/\s\d{4}$/, '')}`])
  if (n && earned > 0) figures.push(['Income you keep', `${dec(((earned - spent) / earned) * 100, 0)}\u00a0%`, `${eur((earned - spent) / n, 0)} a month, ${period}`])
  if (n && spent > 0 && cash > 0) figures.push(['Your cash would last', `${dec(cash / (spent / n), 1)} months`, `at ${eur(spent / n, 0)} spent a month`])
  if (n && bills > 0) figures.push(['Regular bills', `${eur(bills / n, 0)}`, earned > 0 ? `a month, ${dec((bills / earned) * 100, 0)}\u00a0% of income` : 'a month'])
  const saved = new Set<Place | null>(['savings', 'portfolio', ...wealth.accounts.filter((a) => a.kind === 'savings').map((a): Place => `account:${a.id}`)])
  const put = spending.transfers.filter((t) => full(t.date)).reduce((s, t) => s + (saved.has(t.to) ? t.cents : 0) - (saved.has(t.from) ? t.cents : 0), 0)
  if (n && put) figures.push(['Moved to savings', eur(put / n, 0), 'a month, to Tagesgeld and Portfolio'])
  if (!now && !figures.length) return null

  const long = wealth.history.length > 1 && +new Date(now!.date) - +new Date(wealth.history[0].date) > 400 * 864e5
  const cut = now ? `${+now.date.slice(0, 4) - 1}${now.date.slice(4)}` : ''
  const shown = year && long ? wealth.history.filter((h) => h.date >= cut) : wealth.history
  const layers = [
    { key: 'accounts', name: 'Bank accounts', color: 'var(--w1)', href: '#statements', there: wealth.accounts.some((a) => a.kind === 'bank' && a.balance != null) },
    { key: 'savings', name: 'Tagesgeld', color: 'var(--w2)', href: '#tagesgeld', there: savings.phases.length > 0 || savings.log.length > 0 || wealth.accounts.some((a) => a.kind === 'savings' && a.balance != null) },
    { key: 'portfolio', name: portfolio.bank ? `Portfolio, ${portfolio.bank}` : 'Portfolio', color: 'var(--w3)', href: '#portfolio', there: portfolio.etfs.length > 0 },
  ] as const
  const there = layers.filter((l) => l.there)
  const old = wealth.accounts.filter((a) => a.kind === 'bank' && a.balance != null).map((a) => a.asOf).sort()[0]
  return (
    <section className="wealth">
      {now && <>
        <h1 className="big">{eur(total)}</h1>
        <p className="soft">All your money together. <b>{signed(wealth.month, 0)}</b> this month, <b>{signed(wealth.year, 0)}</b> this year.</p>
      </>}
      {figures.length > 0 && <dl className="figures">{figures.map(([label, value, note]) => <div key={label}><dt>{label}</dt><dd>{value}</dd><dd className="note">{note}</dd></div>)}</dl>}
      {now && there.length > 0 && (
        <div className="panel">
          <header>
            <ul className="parts">{there.toReversed().map((l) => <li key={l.key}><a href={l.href}><i style={{ background: l.color }} />{l.name} <b>{eur(now[l.key], 0)}</b></a></li>)}</ul>
            {long && <div className="mini" role="group" aria-label="Time shown">{([[true, '1 year'], [false, 'All']] as const).map(([k, l]) => <button key={l} type="button" aria-pressed={year === k} onClick={() => setYear(k)}>{l}</button>)}</div>}
          </header>
          {shown.length > 1 ? <StackChart dates={shown.map((h) => h.date)} layers={there.map((l) => ({ name: l.name, color: l.color, values: shown.map((h) => h[l.key]) }))} />
            : <p className="soft">The chart starts tomorrow, when there is a second day to show.</p>}
          {(old && old < now.date || there.length < 3) && <p className="small soft foot">{old && old < now.date && `Bank accounts as of ${nice(old)}, your last statement. `}{there.length < 3 && `Still missing: ${layers.filter((l) => !l.there).map((l) => l.name).join(' and ')}.`}</p>}
        </div>
      )}
    </section>
  )
}
