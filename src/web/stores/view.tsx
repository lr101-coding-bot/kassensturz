import { useEffect, useMemo, useState } from 'react'
import type { Flow } from '../../shared/types.ts'
import { eur, plural, sum } from '../format.ts'
import { useApp, useNarrow } from '../hooks.ts'
import { Wealth } from '../wealth.tsx'
import { CalendarPanel, PacePanel, TilesPanel, Total } from './dashboard.tsx'
import { storeUrl } from './page.tsx'
import { combine, monthIndex, monthKey, periodOf, range, storeRows, type Mode, type When } from './period.ts'
import { BILLS, categoryColor, groupId, StoreTable } from './table.tsx'

export const UNSORTED = 'Not sorted yet'
export interface StoresState { when: When | null; grouped: boolean; open: Set<string> }

function Stepper({ when, first, last, go }: { when: When; first: string; last: string; go: (w: When) => void }) {
  if (when.mode === 'life') return null
  const month = when.mode === 'month', now = month ? when.y * 12 + when.m - 1 : when.y
  const [low, high] = month ? [monthIndex(first), monthIndex(last)] : [+first.slice(0, 4), +last.slice(0, 4)]
  const step = (d: number) => { const n = now + d; go(month ? { ...when, y: Math.floor(n / 12), m: (n % 12) + 1 } : { ...when, y: n }) }
  const arrow = (d: number, label: string, path: string) => (
    <button type="button" className="step" disabled={now + d < low || now + d > high} aria-label={`${label} ${when.mode}`} onClick={() => step(d)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg></button>
  )
  return <>{arrow(-1, 'Previous', 'M15 5l-7 7 7 7')}{arrow(1, 'Next', 'M9 5l7 7-7 7')}</>
}

export function StoresView({ view, setView, dark, goToStatements }: { view: StoresState; setView: (v: StoresState) => void; dark: boolean; goToStatements: () => void }) {
  const { state: { spending } } = useApp()
  const narrow = useNarrow()
  const [target, setTarget] = useState<string | null>(null)
  const { payments, stores, categories, from, upTo } = spending
  // A removed statement can leave the chosen period outside of what is there; then the latest month shows again.
  const at = (w: When) => (w.mode === 'year' ? `${w.y}` : monthKey(w.y, w.m)), size = view.when?.mode === 'year' ? 4 : 7
  const valid = view.when && (view.when.mode === 'life' || (at(view.when) >= (from ?? '').slice(0, size) && at(view.when) <= (upTo ?? '').slice(0, size)))
  const when = (valid && view.when) || { mode: 'month' as Mode, y: +(upTo ?? '').slice(0, 4), m: +(upTo ?? '').slice(5, 7) }
  const { grouped, open } = view

  const shops = useMemo(() => payments.filter((p) => !stores[p.store].regular), [payments, stores])
  useEffect(() => {
    if (!target) return
    const row = document.querySelector(`tr[data-row="${CSS.escape(target)}"]`)
    row?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    row?.querySelector('button')?.focus({ preventScroll: true })
    setTarget(null)
  }, [target])

  if (!from || !upTo) {
    return (
      <>
        <Wealth />
        <section className="panel empty">
          <h2>No statements yet</h2>
          <p>Add your bank statements and this page shows what you spent at each store, by month, year and overall.</p>
          <button type="button" className="btn" onClick={goToStatements}>Add statements</button>
        </section>
      </>
    )
  }
  const period = periodOf(when, spending, narrow)
  const colorOf = (store: string) => categoryColor(categories.indexOf(stores[store].category ?? ''))
  const rows = storeRows(payments, period, colorOf)
  const shopRows = rows.filter((r) => !stores[r.name].regular), billRows = rows.filter((r) => stores[r.name].regular)
  const bills = billRows.length ? combine('Regular bills', 'var(--reg-on)', billRows) : null
  const groups = [...categories, UNSORTED]
    .map((c, i) => combine(c, categoryColor(i < categories.length ? i : -1), shopRows.filter((r) => (stores[r.name].category ?? UNSORTED) === c))).filter((g) => g.count)
  const shown = grouped ? groups : shopRows
  const unsorted = rows.filter((r) => !stores[r.name].category).sort((a, b) => b.cents - a.cents)

  const go = (w: When) => setView({ ...view, when: w, open: new Set() })
  const reveal = (id: string) => { setView({ ...view, open: new Set(open).add(id) }); setTarget(id) }
  const toggle = (id: string) => { const next = new Set(open); if (!next.delete(id)) next.add(id); setView({ ...view, open: next }) }
  const setMode = (mode: Mode) => go({ ...when, mode, ...(mode === 'month' && monthIndex(`${when.y}-${String(when.m).padStart(2, '0')}`) > monthIndex(upTo) ? { m: +upTo.slice(5, 7) } : {}) })

  return (
    <>
      <Wealth />
      <div className="when">
        <h2>Spending in {when.mode === 'life' ? 'your lifetime' : period.title}</h2><Stepper when={when} first={from} last={upTo} go={go} />
        <div className="mini" role="group" aria-label="Period">
          {([['month', 'Month'], ['year', 'Year'], ['life', 'All']] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={when.mode === k} onClick={() => setMode(k)}>{l}</button>)}
        </div>
      </div>
      <Total rows={shopRows} period={period} />
      <div className="dash">
        <PacePanel when={when} shops={shops} spending={spending} bills={bills?.cents ?? 0} />
        <TilesPanel rows={shown} grouped={grouped} bills={bills?.cents ?? 0} compared={shopRows.some((r) => r.before)} onPick={(n) => { if (grouped) reveal(groupId(n)); else location.hash = storeUrl(n) }} onBills={() => reveal(BILLS)}
          setGrouped={(g) => setView({ ...view, grouped: g, open: new Set() })} />
        <CalendarPanel when={when} shops={shops} spending={spending} dark={dark} open={(y, m) => go({ mode: 'month', y, m })} />
      </div>
      <section className="panel">
        {unsorted.length > 0 && (
          <div className="info"><b>{unsorted.slice(0, 3).map((r) => r.name).join(', ')}</b>{unsorted.length > 3 && ` and ${unsorted.length - 3} more`} {unsorted.length > 1 ? 'have' : 'has'} no category. Open the store to pick one.</div>
        )}
        <StoreTable period={period} rows={shown} bills={bills} grouped={grouped} open={open} toggle={toggle} />
      </section>
      <NotSpent income={spending.income.filter((f) => period.has(f.date))} own={spending.own.filter((f) => period.has(f.date))} />
    </>
  )
}

/** Money that came in, and money that only moved between the user's accounts. */
function NotSpent({ income, own }: { income: Flow[]; own: Flow[] }) {
  const { state: { spending }, edit } = useApp()
  const { first } = range(spending)
  if (!income.length && !own.length) return null
  const byName = (list: Flow[]) => {
    const names = new Map<string, { cents: number; count: number }>()
    for (const f of list) { const n = names.get(f.name) ?? names.set(f.name, { cents: 0, count: 0 }).get(f.name)!; n.cents += f.cents; n.count++ }
    return [...names].sort((a, b) => Math.abs(b[1].cents) - Math.abs(a[1].cents))
  }
  const block = (title: string, hint: string, list: Flow[], action: (name: string) => [string, boolean] | null) => list.length > 0 && (
    <details key={title + first}>
      <summary><svg className="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg><b>{title}</b><span className="soft small">{hint}</span><b className="num">{eur(sum(list, (f) => f.cents))}</b></summary>
      <table className="list"><tbody>{byName(list).map(([name, v]) => {
        const a = action(name)
        return <tr key={name}><td className="wrap">{name}{v.count > 1 && <span className="soft small"> {plural(v.count, 'time')}</span>}</td><td className="act">{a && <button type="button" className="link" onClick={() => void edit('store.own', { name, on: a[1] })}>{a[0]}</button>}</td><td className="num">{eur(v.cents)}</td></tr>
      })}</tbody></table>
    </details>
  )
  return (
    <section className="panel folds">
      {block('Income', 'from work and other people', income, () => ['This is my own account', true])}
      {block('Between your accounts', 'not counted as spending', own, (n) => (spending.markedOwn.includes(n) ? ['Count it again', false] : null))}
    </section>
  )
}
