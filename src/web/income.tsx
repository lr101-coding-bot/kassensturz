import type { PointerEvent } from 'react'
import { scale } from './charts.tsx'
import { dec, eur, LONG_MONTHS, MONTHS, nice, plural, sum } from './format.ts'
import { useApp, useNarrow, useSize } from './hooks.ts'
import { NoData, usePeriod } from './period.tsx'
import { monthIndex, monthKey, range } from './stores/period.ts'
import { tip } from './tooltip.tsx'

interface Bar { key: string; label: string; name: string; now: boolean; month: [number, number] | null }

/** What came in from outside, month by month, or by year once there are more than two of them */
export function IncomePanel() {
  const { state: { spending } } = useApp()
  const narrow = useNarrow()
  const { when: { mode, y, m }, setWhen, title, has } = usePeriod()
  const [ref, { width, height }] = useSize<HTMLDivElement>()
  if (!spending.from || !spending.upTo) return null
  const { first, last } = range(spending), low = monthIndex(first), high = monthIndex(last), byYear = mode === 'life' && high - low >= 24
  const flows = Map.groupBy(spending.income, (f) => f.date.slice(0, byYear ? 4 : 7)), of = (key: string) => sum(flows.get(key) ?? [], (f) => f.cents)
  let bars: Bar[]
  if (byYear) bars = Array.from({ length: +last.slice(0, 4) - +first.slice(0, 4) + 1 }, (_, i) => { const n = +first.slice(0, 4) + i; return { key: String(n), label: narrow ? `’${String(n % 100).padStart(2, '0')}` : String(n), name: String(n), now: false, month: null } })
  else {
    // The chosen month with the eleven before it; early on, the first twelve there are.
    const chosen = y * 12 + m - 1, end = mode === 'year' ? y * 12 + 11 : mode === 'life' ? high : Math.min(high, Math.max(chosen, low + 11))
    const start = mode === 'year' ? y * 12 : mode === 'life' ? low : Math.max(low, end - 11)
    bars = Array.from({ length: end - start + 1 }, (_, i) => {
      const n = start + i, yy = Math.floor(n / 12), mm = (n % 12) + 1
      return { key: monthKey(yy, mm), label: narrow || end - start > 11 ? MONTHS[mm - 1][0] : MONTHS[mm - 1], name: `${LONG_MONTHS[mm - 1]} ${yy}`, now: mode === 'month' && n === chosen, month: n >= low && n <= high ? [yy, mm] : null }
    })
  }
  const total = sum(spending.income.filter((f) => has(f.date)), (f) => f.cents)
  const months = mode === 'life' ? high - low + 1 : mode === 'year' ? bars.filter((b) => b.month).length : 1
  const known = mode === 'month' ? bars.some((b) => b.now && b.month) : months > 0

  const left = 54, right = 8, top = 10, bottom = 24, slot = (width - left - right) / bars.length
  const { top: max, ticks } = scale(Math.max(0, ...bars.map((b) => of(b.key))))
  const y0 = height - bottom, tall = (v: number) => ((y0 - top) * Math.max(0, v)) / max
  const thick = Math.max(3, Math.min(36, slot * 0.6))
  const column = (x: number, v: number) => { const h = tall(v), r = Math.min(3, h, thick / 2); return `M${x} ${y0}v${-(h - r)}q0 ${-r} ${r} ${-r}h${thick - 2 * r}q${r} 0 ${r} ${r}v${h - r}z` }
  const move = (e: PointerEvent) => {
    const b = bars[Math.floor((e.clientX - ref.current!.getBoundingClientRect().left - left) / slot)]
    if (!b) return tip(null)
    const names = [...Map.groupBy(flows.get(b.key) ?? [], (f) => f.name)].map(([name, list]) => ({ name, cents: sum(list, (f) => f.cents) })).sort((p, q) => q.cents - p.cents)
    tip([`${eur(of(b.key))} income`, `${b.name}${last.startsWith(b.key) ? `, up to ${nice(last)}` : ''}`, ...names.slice(0, 4).map((n) => `${n.name} ${eur(n.cents)}`), ...(names.length > 4 ? [`and ${names.length - 4} more`] : [])].join('\n'), e)
  }
  return (
    <section className="panel">
      <header><h2>Income</h2><p className="small soft">From work and other people, without transfers between your accounts</p></header>
      {known ? <>
        <div className="chart" ref={ref} onPointerMove={move} onPointerLeave={() => tip(null)}>
          {width > 0 && (
            <svg role="img" aria-label={bars.map((b) => `${b.name}: ${eur(of(b.key), 0)}`).join('; ')}>
              {ticks.map((v) => <g key={v}><line x1={left} x2={width - right} y1={y0 - tall(v)} y2={y0 - tall(v)} className="grid" /><text x={left - 8} y={y0 - tall(v) + 4} textAnchor="end">{dec(v / 100, 0)}</text></g>)}
              {bars.map((b, i) => {
                const mid = left + (i + 0.5) * slot
                return (
                  <g key={b.key}>
                    {of(b.key) > 0 && <path d={column(mid - thick / 2, of(b.key))} fill={mode === 'month' && !b.now ? 'var(--reg-on)' : 'var(--brand)'} />}
                    <text x={mid} y={height - 5} textAnchor="middle" className={b.now ? 'now' : ''}>{b.label}</text>
                    <rect x={left + i * slot} y={0} width={slot} height={height} fill="transparent" style={b.month ? { cursor: 'pointer' } : undefined} onClick={() => b.month && setWhen({ mode: 'month', y: b.month[0], m: b.month[1] })} />
                  </g>
                )
              })}
            </svg>
          )}
        </div>
        <p className="small soft foot">{title}: {eur(total)}{months > 1 && `, on average ${eur(total / months, 0)} a month over ${plural(months, 'month')}`}.</p>
      </> : <NoData title={title} soon={false} />}
    </section>
  )
}
