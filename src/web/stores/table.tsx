import { useState } from 'react'
import type { Spending } from '../../shared/types.ts'
import { inBothModes } from '../colors.ts'
import { eur, plural } from '../format.ts'
import { useApp, useNarrow, useSize } from '../hooks.ts'
import { storeUrl } from './page.tsx'
import type { Period, Row } from './period.ts'

type SortKey = 'name' | 'cents' | 'count' | 'change'
const value = { name: (r: Row) => r.name.toLowerCase(), cents: (r: Row) => r.cents, count: (r: Row) => r.count, change: (r: Row) => r.cents - r.before }
const Chevron = () => <svg className="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
export const BILLS = '\u0000bills'
export const groupId = (category: string) => `\u0000cat ${category}`

interface Props {
  period: Period
  /** Stores, or categories holding stores */
  rows: Row[]
  bills: Row | null
  grouped: boolean
  open: Set<string>
  toggle: (id: string) => void
}

export function StoreTable({ period, rows, bills, grouped, open, toggle }: Props) {
  const { state: { spending } } = useApp()
  const narrow = useNarrow()
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<[SortKey, 1 | -1]>(['cents', -1])
  const [ref, { width }] = useSize<HTMLDivElement>()
  const by = (a: Row, b: Row) => { const f = value[sort[0]], [x, y] = [f(a), f(b)]; return (x < y ? -1 : x > y ? 1 : 0) * sort[1] }
  const wanted = search.trim().toLowerCase()
  const hits = (r: Row) => !wanted || r.name.toLowerCase().includes(wanted)

  // Dots may touch their neighbours but not bury them, so the largest one follows the column width.
  const cell = (width - (narrow ? 200 : 414)) / period.columns.length
  const largest = Math.max(12, Math.min(32, period.columns.length > 26 ? 32 : cell * 1.1))
  const scaled = grouped ? rows.flatMap((r) => r.stores) : rows
  const top = Math.max(1, ...(scaled.length ? scaled : bills?.stores ?? []).flatMap((r) => Object.values(r.cells).map((c) => c.cents))) / 100
  const magnitude = 10 ** Math.floor(Math.log10(top)) / 2, max = Math.ceil(top / magnitude) * magnitude * 100
  const dot = (cents: number) => Math.max(4, largest * Math.sqrt(Math.min(1, cents / max)))
  const shown = [...rows, ...(bills ? [bills] : [])]
  const larger = shown.some((r) => Object.values(r.cells).some((c) => c.cents > max))
  const columns = { gridTemplateColumns: `repeat(${period.columns.length}, minmax(0, 1fr))` }
  const last = spending.upTo!, today = period.unfinished && period.columns.length > 26 ? +last.slice(8) - 1 : -9
  const compared = period.before && shown.some((r) => r.before)

  const plot = (r: Row) => (
    <div className="plot" style={columns}>
      {period.shaded.map((i) => <b key={i} style={{ gridColumn: i + 1 }} />)}
      {Object.entries(r.cells).filter(([, c]) => c.cents > 0).sort((a, b) => b[1].cents - a[1].cents).map(([i, c]) => (
        <i key={`d${i}`} style={{ gridColumn: +i + 1, width: dot(c.cents), height: dot(c.cents), background: r.color }}
          data-tip={`${eur(c.cents)}\n${r.name}, ${period.columnName(+i)}${c.count > 1 ? `\n${plural(c.count, 'payment')}` : ''}`} />
      ))}
    </div>
  )
  const change = (r: Row) => {
    if (!period.before) return eur(r.cents / period.months, 0)
    if (!compared) return '–'
    const d = r.cents - r.before
    return !r.before ? 'new' : Math.abs(d) < 50 ? 'same' : (d > 0 ? '+' : '') + eur(d, 0)
  }
  const line = (r: Row, id: string, kind: 'store' | 'sub' | 'group') => {
    const isGroup = kind === 'group', activate = () => { if (isGroup) toggle(id); else location.hash = storeUrl(r.name) }
    const label = <>{isGroup ? <Chevron /> : null}{id !== BILLS && <i style={{ background: r.color }} />}<span>{r.name}</span></>
    return (
      <tr key={id} data-row={id} className={`row ${kind}`} onClick={(e) => { if (!(e.target as Element).closest('button, a')) activate() }}>
        <td>{isGroup ? <button type="button" className="name" aria-expanded={open.has(id) || !!wanted} onClick={activate}>{label}</button> : <a className="name" href={storeUrl(r.name)}>{label}</a>}</td>
        <td>{plot(r)}</td>
        <td className="num">{eur(r.cents)}</td>
        <td className="num x-n">{r.count}</td>
        <td className="num x-ch soft">{change(r)}</td>
      </tr>
    )
  }
  const group = (r: Row, id: string) => {
    const inside = r.stores.filter((s) => hits(s) || hits(r)).sort(by)
    if (!inside.length) return []
    return [line(r, id, 'group'), ...(open.has(id) || wanted ? inside.map((s) => line(s, s.name, 'sub')) : [])]
  }
  const body = [
    ...(grouped ? [...rows].sort(by).flatMap((r) => group(r, groupId(r.name))) : [...rows].filter(hits).sort(by).map((r) => line(r, r.name, 'store'))),
    ...(bills ? group(bills, BILLS) : []),
  ]
  const heading = (key: SortKey, label: string, className = '') => (
    <th className={className} aria-sort={sort[0] === key ? (sort[1] > 0 ? 'ascending' : 'descending') : undefined}>
      <button type="button" onClick={() => setSort(([k, d]) => (k === key ? [k, d === 1 ? -1 : 1] : [key, key === 'name' ? 1 : -1]))}>{label}</button>
    </th>
  )
  const legend = [...new Set([max / 10, max / 3, max].map((v, i) => (i === 2 ? v : Math.max(100, v >= 2000 ? Math.round(v / 1000) * 1000 : Math.round(v / 100) * 100))))]
  const used = new Set(shown.flatMap((r) => (r.stores.length ? r.stores : [r])).map((r) => spending.stores[r.name]?.category))
  return (
    <div ref={ref}>
      <header className="table-head"><h2>{grouped ? 'Categories' : 'Stores'}</h2><input className="find" type="search" placeholder="Find a store" aria-label="Find a store" value={search} onChange={(e) => setSearch(e.target.value)} /></header>
      <table className="prog">
        <colgroup><col className="c-name" /><col /><col className="c-sum" /><col className="c-n" /><col className="c-ch" /></colgroup>
        <thead><tr>
          {heading('name', grouped ? 'Category' : 'Store')}
          <th><div className="plot heads" style={columns}>{period.columns.map((c, i) => (period.showLabel(i) || i === today) && Math.abs(i - today) !== 1 ? <span key={i} className={i === today ? 'now' : ''} style={{ gridColumn: i + 1 }}>{c}</span> : null)}</div></th>
          {heading('cents', 'Spent', 'num')}{heading('count', 'Times', 'num x-n')}{period.before ? heading('change', 'Change', 'num x-ch') : <th className="num x-ch">Per month</th>}
        </tr></thead>
        <tbody>{body}</tbody>
      </table>
      {!body.length && <p className="soft pad">{wanted ? `No store called “${search.trim()}” in this period.` : 'No payments in this period.'}</p>}
      <div className="size small soft">{legend.map((v, i) => <span key={v}><i style={{ width: dot(v), height: dot(v) }} />{eur(v, 0)}{i === legend.length - 1 && larger ? ' or more' : ''}</span>)}</div>
      <div className="key small soft">{spending.categories.map((c) => used.has(c) && <span key={c}><i style={{ background: categoryColor(spending, c) }} />{c}</span>)}</div>
    </div>
  )
}

export function categoryColor({ categories, colors }: Spending, name: string | null) {
  if (name && colors[name]) return inBothModes(colors[name])
  const index = categories.indexOf(name ?? '')
  return index >= 0 && index < 7 ? `var(--c${index + 1})` : 'var(--c0)'
}
