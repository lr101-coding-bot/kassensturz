import { useEffect, useMemo, useState } from 'react'
import type { Flow, Place, Transfer } from '../../shared/types.ts'
import { accountName, eur, plural, sum } from '../format.ts'
import { useApp, useNarrow } from '../hooks.ts'
import { Wealth } from '../wealth.tsx'
import { CalendarPanel, PacePanel, TilesPanel, Total } from './dashboard.tsx'
import { storeUrl } from './page.tsx'
import { combine, monthIndex, monthKey, periodOf, storeRows, type Mode, type Row, type When } from './period.ts'
import { CategoryPanel, InOutPanel } from './summary.tsx'
import { BILLS, categoryColor, groupId, StoreTable } from './table.tsx'

export const UNSORTED = 'Not sorted yet'
export interface StoresState { when: When | null; grouped: boolean; pieBills: boolean; open: Set<string> }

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
    const row = [...document.querySelectorAll<HTMLElement>('tr[data-row]')].find((r) => r.dataset.row === target)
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
  const groupsOf = (list: Row[]) => [...categories, UNSORTED]
    .map((c, i) => combine(c, categoryColor(i < categories.length ? i : -1), list.filter((r) => (stores[r.name].category ?? UNSORTED) === c))).filter((g) => g.count)
  const groups = groupsOf(shopRows)
  const shown = grouped ? groups : shopRows
  const unsorted = rows.filter((r) => !stores[r.name].category).sort((a, b) => b.cents - a.cents)

  const go = (w: When) => setView({ ...view, when: w, open: new Set() })
  const openMonth = (y: number, m: number) => go({ mode: 'month', y, m })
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
        <CalendarPanel when={when} shops={shops} spending={spending} dark={dark} open={openMonth} />
        <CategoryPanel groups={view.pieBills ? groupsOf(rows) : groups} bills={bills?.cents ?? 0} withBills={view.pieBills} setWithBills={(on) => setView({ ...view, pieBills: on })}
          onPick={(n) => { const id = groups.some((g) => g.name === n) ? groupId(n) : BILLS; setView({ ...view, grouped: true, open: new Set([id]) }); setTarget(id) }} />
        <InOutPanel when={when} spending={spending} open={openMonth} />
      </div>
      <section className="panel">
        {unsorted.length > 0 && (
          <div className="info"><b>{unsorted.slice(0, 3).map((r) => r.name).join(', ')}</b>{unsorted.length > 3 && ` and ${unsorted.length - 3} more`} {unsorted.length > 1 ? 'have' : 'has'} no category. Open the store to pick one.</div>
        )}
        <StoreTable period={period} rows={shown} bills={bills} grouped={grouped} open={open} toggle={toggle} />
      </section>
      <NotSpent income={spending.income.filter((f) => period.has(f.date))} transfers={spending.transfers.filter((f) => period.has(f.date))} />
    </>
  )
}

/** Money that came in, and money that only moved between the user's accounts. */
function NotSpent({ income, transfers }: { income: Flow[]; transfers: Transfer[] }) {
  const { edit } = useApp()
  if (!income.length && !transfers.length) return null
  const names = new Map<string, { cents: number; count: number }>()
  for (const f of income) { const n = names.get(f.name) ?? names.set(f.name, { cents: 0, count: 0 }).get(f.name)!; n.cents += f.cents; n.count++ }
  return (
    <section className="panel folds">
      {income.length > 0 && (
        <details>
          <summary>{Chevron}<b>Income</b><span className="soft small">from work and other people</span><b className="num">{eur(sum(income, (f) => f.cents))}</b></summary>
          <table className="list"><tbody>{[...names].sort((a, b) => b[1].cents - a[1].cents).map(([name, v]) => (
            <tr key={name}><td className="wrap">{name}{v.count > 1 && <span className="soft small"> {plural(v.count, 'time')}</span>}</td><td className="act"><button type="button" className="link" onClick={() => void edit('store.own', { name, on: true })}>This is my own account</button></td><td className="num">{eur(v.cents)}</td></tr>
          ))}</tbody></table>
        </details>
      )}
      {transfers.length > 0 && <Transfers list={transfers} />}
    </section>
  )
}

/** Which account sent how much to which. Where only one side is known, the user says once which the other one is. */
function Transfers({ list }: { list: Transfer[] }) {
  const { state: { spending, wealth, portfolio, savings }, edit } = useApp()
  const rows = [...Map.groupBy(list, (t) => JSON.stringify([t.from, t.to, t.account, t.name, !!t.arrived])).entries()]
    .map(([key, all]) => ({ key, ...all[0], cents: sum(all, (t) => t.cents), count: all.length }))
    .sort((a, b) => +!!(a.from && a.to) - +!!(b.from && b.to) || b.cents - a.cents)
  const open = rows.filter((r) => !r.from || !r.to).length
  const [startOpen] = useState(open > 0)
  const account = (id: string) => { const a = wealth.accounts.find((x) => x.id === id); return a ? `${accountName(a, wealth.accounts)}${a.kind === 'savings' ? ' (Tagesgeld)' : ''}` : 'Removed account' }
  const depot = portfolio.bank ? `Portfolio (${portfolio.bank})` : 'Portfolio'
  const tagesgeld = (p: Place) => { const t = savings.tracks.find((x) => x.place === p); return t?.bank ? `${t.bank} (Tagesgeld)` : 'Tagesgeld' }
  // Accounts with statements are in the list already.
  const byHand = savings.tracks.filter((t) => !t.followed).map((t) => t.place)
  const place = (p: Place | null) => (p == null ? '?' : p === 'savings' || p.startsWith('savings:') ? tagesgeld(p) : p === 'portfolio' ? depot : p === 'none' ? 'Account not tracked here' : account(p.slice(8)))
  return (
    <details open={startOpen}>
      <summary>{Chevron}<b>Between your accounts</b><span className="soft small">{open ? <span className="est">{open} to assign</span> : 'neither spending nor income'}</span><b className="num">{plural(sum(rows, (r) => r.count), 'transfer')}</b></summary>
      <table className="list transfers"><tbody>{rows.map((r) => {
        const here: Place = `account:${r.account}`, other = r.from === here ? r.to : r.from
        return (
          <tr key={r.key}>
            <td className="wrap">{place(r.from)} <span aria-label="to">→</span> {place(r.to)}<span className="small soft block">{r.name}{r.count > 1 && `, ${plural(r.count, 'time')}`}</span></td>
            <td className="act">{r.arrived ? <span className="small soft">in both statements</span> : (
              <select aria-label={`${r.from === here ? 'Where does' : 'Where did'} “${r.name}” ${r.from === here ? 'go' : 'come from'}?`} value={other ?? ''} onChange={(e) => void edit('transfer.route', { account: r.account, name: r.name, target: e.target.value })}>
                <option value="">{other ? 'Not set' : r.from === here ? 'Where to?' : 'Where from?'}</option>
                {wealth.accounts.filter((a) => a.id !== r.account).map((a) => <option key={a.id} value={`account:${a.id}`}>{account(a.id)}</option>)}
                {[...new Set<Place>([...(byHand.length ? byHand : ['savings' as const]), ...(other?.startsWith('savings') ? [other] : [])])].map((p) => <option key={p} value={p}>{tagesgeld(p)}</option>)}<option value="portfolio">{depot}</option><option value="none">Not tracked here</option>
              </select>
            )}{spending.markedOwn.includes(r.name) && <button type="button" className="link" onClick={() => void edit('store.own', { name: r.name, on: false })}>Count it again</button>}</td>
            <td className="num">{eur(r.cents)}</td>
          </tr>
        )
      })}</tbody></table>
      <p className="small soft hint">Your choice applies to all transfers of the same name, also in other months and future statements.</p>
    </details>
  )
}
const Chevron = <svg className="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
