import type { PointerEvent } from 'react'
import type { Spending } from '../../shared/types.ts'
import { scale } from '../charts.tsx'
import { dec, eur, LONG_MONTHS, MONTHS, nice, sum } from '../format.ts'
import { useNarrow, useSize } from '../hooks.ts'
import { tip } from '../tooltip.tsx'
import { monthIndex, monthKey, range, type Row } from './period.ts'
import type { When } from '../period.tsx'

const R = 100
const point = (turn: number) => `${(R * Math.sin(turn * 2 * Math.PI)).toFixed(2)} ${(-R * Math.cos(turn * 2 * Math.PI)).toFixed(2)}`

/** How the period's spending splits into categories. A category with more refunds than purchases has no slice. */
export function CategoryPanel({ groups, bills, withBills, setWithBills, onPick }: { groups: Row[]; bills: number; withBills: boolean; setWithBills: (on: boolean) => void; onPick: (name: string) => void }) {
  const list = groups.filter((g) => g.cents > 0).sort((a, b) => b.cents - a.cents), all = sum(list, (g) => g.cents)
  const share = (g: Row) => { const p = (g.cents / all) * 100; return `${p < 1 ? '<\u00a01' : dec(p, 0)}\u00a0%` }
  let turn = 0
  const slices = list.map((g) => { const from = turn; turn += g.cents / all; return { g, from, to: turn } })
  return (
    <section className="panel by-category">
      <header><h2>By category</h2>{bills > 0 && <label className="check small"><input type="checkbox" checked={withBills} onChange={(e) => setWithBills(e.target.checked)} />Regular bills</label>}</header>
      {list.length ? (
        <div className="pie">
          <svg viewBox="-102 -102 204 204" aria-hidden="true">
            {slices.map(({ g, from, to }) => {
              const shared = { fill: g.color, 'data-tip': `${eur(g.cents)}\n${g.name}, ${share(g)}`, onClick: () => onPick(g.name) }
              return to - from > 0.9999 ? <circle key={g.name} r={R} {...shared} /> : <path key={g.name} d={`M0 0L${point(from)}A${R} ${R} 0 ${to - from > 0.5 ? 1 : 0} 1 ${point(to)}Z`} {...shared} />
            })}
          </svg>
          <ul>{list.map((g) => (
            <li key={g.name}><button type="button" onClick={() => onPick(g.name)}><i style={{ background: g.color }} /><span>{g.name}</span><em>{share(g)}</em><b>{eur(g.cents, 0)}</b></button></li>
          ))}</ul>
        </div>
      ) : <p className="soft">Nothing spent in stores.</p>}
      {bills > 0 && <p className="small soft foot">{withBills ? 'With' : 'Without'} your regular bills ({eur(bills, 0)}).</p>}
    </section>
  )
}

interface Bar { key: string; label: string; name: string; income: number; spent: number; now: boolean; month: [number, number] | null }

/** Did more come in than go out? Months side by side, or years once there are more than two of them. */
export function InOutPanel({ when, spending, open }: { when: When; spending: Spending; open: (y: number, m: number) => void }) {
  const narrow = useNarrow()
  const [ref, { width, height }] = useSize<HTMLDivElement>()
  const { first, last } = range(spending), { mode, y, m } = when
  const low = monthIndex(first), high = monthIndex(last), byYear = mode === 'life' && high - low >= 24
  const totals = new Map<string, { income: number; spent: number }>()
  const add = (date: string, what: 'income' | 'spent', cents: number) => {
    const key = date.slice(0, byYear ? 4 : 7), t = totals.get(key) ?? totals.set(key, { income: 0, spent: 0 }).get(key)!
    t[what] += cents
  }
  for (const f of spending.income) add(f.date, 'income', f.cents)
  for (const p of spending.payments) add(p.date, 'spent', p.cents)
  const bar = (key: string, rest: Omit<Bar, 'key' | 'income' | 'spent'>): Bar => ({ key, ...(totals.get(key) ?? { income: 0, spent: 0 }), ...rest })
  let bars: Bar[]
  if (byYear) bars = Array.from({ length: +last.slice(0, 4) - +first.slice(0, 4) + 1 }, (_, i) => { const n = +first.slice(0, 4) + i; return bar(String(n), { label: narrow ? `’${String(n % 100).padStart(2, '0')}` : String(n), name: String(n), now: false, month: null }) })
  else {
    // The chosen month with the eleven before it; early on, the first twelve there are.
    const chosen = y * 12 + m - 1, end = mode === 'year' ? y * 12 + 11 : mode === 'life' ? high : Math.min(high, Math.max(chosen, low + 11))
    const start = mode === 'year' ? y * 12 : mode === 'life' ? low : Math.max(low, end - 11)
    bars = Array.from({ length: end - start + 1 }, (_, i) => {
      const n = start + i, yy = Math.floor(n / 12), mm = (n % 12) + 1
      return bar(monthKey(yy, mm), { label: narrow || end - start > 11 ? MONTHS[mm - 1][0] : MONTHS[mm - 1], name: `${LONG_MONTHS[mm - 1]} ${yy}`, now: mode === 'month' && n === chosen, month: n >= low && n <= high ? [yy, mm] : null })
    })
  }
  const left = 46, top = 10, bottom = 24, slot = (width - left) / bars.length
  const { top: max, ticks } = scale(Math.max(0, ...bars.flatMap((b) => [b.income, b.spent])))
  const y0 = height - bottom, tall = (v: number) => ((y0 - top) * Math.max(0, v)) / max
  const thick = Math.max(2, Math.min(18, slot * 0.36))
  const column = (x: number, v: number) => { const h = tall(v), r = Math.min(3, h, thick / 2); return `M${x} ${y0}v${-(h - r)}q0 ${-r} ${r} ${-r}h${thick - 2 * r}q${r} 0 ${r} ${r}v${h - r}z` }
  const at = (e: PointerEvent) => bars[Math.floor((e.clientX - ref.current!.getBoundingClientRect().left - left) / slot)]
  const move = (e: PointerEvent) => {
    const b = at(e)
    tip(b ? `${eur(b.income)} income\n${eur(b.spent)} spent\n${eur(b.income - b.spent)} left\n${b.name}${last.startsWith(b.key) ? `, up to ${nice(last)}` : ''}` : null, e)
  }
  return (
    <section className="panel in-out">
      <header><h2>Income and spending</h2><div className="legend"><span><i className="block-key" style={{ background: 'var(--ink)' }} />Income</span><span><i className="block-key" style={{ background: 'var(--brand)' }} />Spent</span></div></header>
      <div className="chart tall" ref={ref} onPointerMove={move} onPointerLeave={() => tip(null)}>
        {width > 0 && (
          <svg role="img" aria-label={bars.map((b) => `${b.name}: ${eur(b.income, 0)} income, ${eur(b.spent, 0)} spent`).join('; ')}>
            {bars.map((b, i) => b.now && <rect key={b.key} x={left + i * slot} y={top} width={slot} height={height - top} rx="4" fill="var(--shade)" />)}
            {ticks.map((v) => <g key={v}><line x1={left} x2={width} y1={y0 - tall(v)} y2={y0 - tall(v)} className="grid" /><text x={left - 8} y={y0 - tall(v) + 4} textAnchor="end">{dec(v / 100, 0)}</text></g>)}
            {bars.map((b, i) => {
              const mid = left + (i + 0.5) * slot
              return (
                <g key={b.key}>
                  {b.income > 0 && <path d={column(mid - thick - 1, b.income)} fill="var(--ink)" />}
                  {b.spent > 0 && <path d={column(mid + 1, b.spent)} fill="var(--brand)" />}
                  <text x={mid} y={height - 7} textAnchor="middle" className={b.now ? 'now' : ''}>{b.label}</text>
                  <rect x={left + i * slot} y={0} width={slot} height={height} fill="transparent" style={b.month ? { cursor: 'pointer' } : undefined} onClick={() => b.month && open(...b.month)} />
                </g>
              )
            })}
          </svg>
        )}
      </div>
      <p className="small soft foot">With your regular bills, without transfers between your accounts.</p>
    </section>
  )
}
