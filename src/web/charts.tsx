import { useState, type PointerEvent } from 'react'
import { dec, eur, MONTHS, nice } from './format.ts'
import { useNarrow, useSize } from './hooks.ts'
import { tip } from './tooltip.tsx'

/** Round steps for about five grid lines, in cents */
export function scale(max: number) {
  const magnitude = 10 ** Math.floor(Math.log10(Math.max(max, 100) / 5))
  const step = [1, 2, 2.5, 5, 10].map((f) => f * magnitude).find((s) => max / s <= 5)!
  const top = Math.max(1, Math.ceil(max / step)) * step
  return { top, ticks: Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step) }
}
const path = (points: [number, number][]) => points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('')

export interface PaceLine { name: string; short: string; values: number[]; now: boolean }

/** Spending added up over the period. values[0] is the first day or month. */
export function Pace({ lines, ticks, at }: { lines: PaceLine[]; ticks: [number, string][]; at: (i: number) => string }) {
  const [ref, { width, height }] = useSize<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const narrow = useNarrow()
  const left = 46, right = narrow ? 88 : 128, top = 12, bottom = 26
  const slots = Math.max(...ticks.map(([i]) => i + 1), ...lines.map((l) => l.values.length))
  const { top: max, ticks: grid } = scale(Math.max(...lines.flatMap((l) => l.values), 0))
  const x = (i: number) => left + ((width - left - right) * i) / Math.max(1, slots - 1)
  const y = (v: number) => height - bottom - ((height - top - bottom) * Math.max(0, v)) / max
  const points = (l: PaceLine) => l.values.map((v, i): [number, number] => [x(i), y(v)])

  const ends = lines.filter((l) => l.values.length).map((l) => ({ l, x: x(l.values.length - 1), y: y(l.values.at(-1)!), label: 0 })).sort((a, b) => a.y - b.y)
  let last = -99
  for (const e of ends) { e.label = Math.max(e.y + 4, last + 17); last = e.label }
  const over = last - (height - bottom)
  if (over > 0) for (const e of ends) e.label -= over

  const move = (e: PointerEvent) => {
    const i = Math.max(0, Math.min(slots - 1, Math.round(((e.clientX - ref.current!.getBoundingClientRect().left - left) / (width - left - right)) * (slots - 1))))
    setHover(i)
    tip([...lines].reverse().filter((l) => l.values[i] != null).map((l) => `${eur(l.values[i])} by ${at(i)} ${l.name}`).join('\n') || null, e)
  }
  return (
    <div className="chart tall" ref={ref} onPointerMove={move} onPointerLeave={() => { setHover(null); tip(null) }}>
      {width > 0 && (
        <svg role="img" aria-label={lines.map((l) => `${l.name}: ${eur(l.values.at(-1) ?? 0, 0)}`).join(', ')}>
          {grid.map((v) => <g key={v}><line x1={left} x2={width - right} y1={y(v)} y2={y(v)} className="grid" /><text x={left - 8} y={y(v) + 4} textAnchor="end">{dec(v / 100, 0)}</text></g>)}
          {ticks.map(([i, label]) => <text key={i} x={x(i)} y={height - 4} textAnchor="middle">{label}</text>)}
          {lines.filter((l) => l.now && l.values.length > 1).map((l) => <path key={l.name} d={`${path(points(l))}L${x(l.values.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z`} fill="var(--brand)" />)}
          {/* Dark dashes keep the comparison visible where it crosses the yellow area. */}
          {lines.filter((l) => !l.now).map((l) => <g key={l.name}><path d={path(points(l))} className="stroke" stroke="var(--bar)" /><path d={path(points(l))} className="stroke" stroke="var(--under)" strokeDasharray="5 4" /></g>)}
          {lines.filter((l) => l.now).map((l) => <path key={l.name} d={path(points(l))} className="stroke" stroke="var(--ink)" />)}
          {ends.map(({ l, ...e }) => (
            <g key={l.name}>
              <circle cx={e.x} cy={e.y} r="4.5" fill={l.now ? 'var(--ink)' : 'var(--bar)'} stroke="var(--panel)" strokeWidth="2" />
              <text x={width - right + 10} y={e.label} className={l.now ? 'now' : ''}>{narrow ? l.short : l.name} {eur(l.values.at(-1)!, 0)}</text>
            </g>
          ))}
          {hover != null && <line x1={x(hover)} x2={x(hover)} y1={top} y2={height - bottom} stroke="var(--ink)" />}
        </svg>
      )}
    </div>
  )
}

export interface Series { name: string; color: string; values: number[]; filled?: boolean }

export function LineChart({ dates, series, marks = [] }: { dates: string[]; series: Series[]; marks?: { date: string; label: string }[] }) {
  const [ref, { width, height }] = useSize<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const left = 54, right = 8, top = marks.length ? 26 : 10, bottom = 24
  const { top: max, ticks } = scale(Math.max(...series.flatMap((s) => s.values)))
  const start = Date.parse(dates[0]), span = Math.max(1, Date.parse(dates.at(-1)!) - start)
  const at = (d: string) => left + ((width - left - right) * (Date.parse(d) - start)) / span
  const y = (v: number) => height - bottom - ((height - top - bottom) * Math.max(0, v)) / max
  const count = Math.max(2, Math.floor(width / 110))
  const labels = Array.from({ length: count }, (_, i) => new Date(start + (span * i) / count).toISOString().slice(0, 10))
  const shortSpan = span < 120 * 864e5

  const move = (e: PointerEvent) => {
    const px = e.clientX - ref.current!.getBoundingClientRect().left
    const i = dates.reduce((best, d, i) => (Math.abs(at(d) - px) < Math.abs(at(dates[best]) - px) ? i : best), 0)
    setHover(i)
    tip(`${series.map((s) => `${eur(s.values[i])} ${s.name.toLowerCase()}`).join('\n')}\n${nice(dates[i])}`, e)
  }
  return (
    <div className="chart" ref={ref} onPointerMove={move} onPointerLeave={() => { setHover(null); tip(null) }}>
      {width > 0 && (
        <svg role="img" aria-label={series.map((s) => `${s.name}: ${eur(s.values.at(-1)!, 0)} today`).join(', ')}>
          {ticks.map((v) => <g key={v}><line x1={left} x2={width - right} y1={y(v)} y2={y(v)} className="grid" /><text x={left - 8} y={y(v) + 4} textAnchor="end">{dec(v / 100, 0)}</text></g>)}
          {labels.map((d, i) => <text key={d} x={at(d)} y={height - 4} textAnchor={i ? 'middle' : 'start'}>{shortSpan ? `${+d.slice(8)} ` : ''}{MONTHS[+d.slice(5, 7) - 1]}{shortSpan ? '' : ` ${d.slice(2, 4)}`}</text>)}
          {marks.map((m, i) => {
            const mx = Math.max(left, at(m.date)), end = mx > width - 130, next = marks[i + 1] ? at(marks[i + 1].date) : Infinity
            return <g key={m.date}><line x1={mx} x2={mx} y1={top - 6} y2={height - bottom} stroke="var(--soft)" />{(end || next - mx > 90) && <text x={mx + (end ? -5 : 5)} y={top - 10} textAnchor={end ? 'end' : 'start'}>{m.label}</text>}</g>
          })}
          {series.map((s) => {
            const line = path(s.values.map((v, i) => [at(dates[i]), y(v)]))
            return <g key={s.name}>{s.filled && <path d={`${line}L${at(dates.at(-1)!)} ${y(0)}L${left} ${y(0)}Z`} fill="var(--brand)" opacity=".28" />}<path d={line} className="stroke" stroke={s.color} /></g>
          })}
          {hover != null && dates[hover] && <line x1={at(dates[hover])} x2={at(dates[hover])} y1={top} y2={height - bottom} stroke="var(--ink)" />}
        </svg>
      )}
    </div>
  )
}

export interface Layer { name: string; color: string; values: number[] }

/** Layers on top of each other, the first at the bottom. The upper edge is the sum. */
export function StackChart({ dates, layers }: { dates: string[]; layers: Layer[] }) {
  const [ref, { width, height }] = useSize<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const left = 54, right = 8, top = 12, bottom = 24
  // An overdrawn account has no height; its layer lies flat until it is back above zero.
  const edges = layers.reduce<number[][]>((all, l) => [...all, l.values.map((v, i) => (all.at(-1)?.[i] ?? 0) + Math.max(0, v))], [])
  const { top: max, ticks } = scale(Math.max(...edges.at(-1)!))
  const start = Date.parse(dates[0]), span = Math.max(1, Date.parse(dates.at(-1)!) - start)
  const x = (d: string) => left + ((width - left - right) * (Date.parse(d) - start)) / span
  const y = (v: number) => height - bottom - ((height - top - bottom) * v) / max
  const count = Math.max(2, Math.floor(width / 110)), days = span < 120 * 864e5
  const labels = Array.from({ length: count }, (_, i) => new Date(start + (span * i) / count).toISOString().slice(0, 10))
  const line = (values: number[]): [number, number][] => values.map((v, i) => [x(dates[i]), y(v)])

  const move = (e: PointerEvent) => {
    const px = e.clientX - ref.current!.getBoundingClientRect().left
    const i = dates.reduce((best, d, i) => (Math.abs(x(d) - px) < Math.abs(x(dates[best]) - px) ? i : best), 0)
    setHover(i)
    tip([`${eur(layers.reduce((s, l) => s + l.values[i], 0))} together`, ...[...layers].reverse().map((l) => `${eur(l.values[i])} ${l.name}`), nice(dates[i])].join('\n'), e)
  }
  return (
    <div className="chart wealth-chart" ref={ref} onPointerMove={move} onPointerLeave={() => { setHover(null); tip(null) }}>
      {width > 0 && (
        <svg role="img" aria-label={`${layers.map((l) => `${l.name} ${eur(l.values.at(-1)!, 0)}`).join(', ')} on ${nice(dates.at(-1)!)}`}>
          {ticks.map((v) => <g key={v}><line x1={left} x2={width - right} y1={y(v)} y2={y(v)} className="grid" /><text x={left - 8} y={y(v) + 4} textAnchor="end">{dec(v / 100, 0)}</text></g>)}
          {labels.map((d, i) => <text key={d} x={x(d)} y={height - 4} textAnchor={i ? 'middle' : 'start'}>{days ? `${+d.slice(8)} ` : ''}{MONTHS[+d.slice(5, 7) - 1]}{days ? '' : ` ${d.slice(2, 4)}`}</text>)}
          {layers.map((l, k) => <path key={l.name} d={`${path(line(edges[k]))}${path(line(k ? edges[k - 1] : l.values.map(() => 0)).reverse()).replace('M', 'L')}Z`} fill={l.color} />)}
          {edges.slice(0, -1).map((e, k) => <path key={k} d={path(line(e))} fill="none" stroke="var(--panel)" strokeWidth="1.5" />)}
          <path d={path(line(edges.at(-1)!))} className="stroke" stroke="var(--ink)" />
          {hover != null && dates[hover] && <line x1={x(dates[hover])} x2={x(dates[hover])} y1={top} y2={height - bottom} stroke="var(--ink)" />}
        </svg>
      )}
    </div>
  )
}
