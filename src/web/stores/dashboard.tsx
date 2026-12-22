import { daysIn } from '../../shared/dates.ts'
import type { Payment, Spending } from '../../shared/types.ts'
import { Pace, type PaceLine } from '../charts.tsx'
import { eur, LONG_MONTHS, MONTHS, sum } from '../format.ts'
import { useNarrow, useSize } from '../hooks.ts'
import { monthKey, range, type Row } from './period.ts'
import type { When } from '../period.tsx'

const running = (values: number[]) => { let t = 0; return values.map((v) => (t += v)) }
function perSlot(payments: Payment[], slots: number, slotOf: (date: string) => number) {
  const values = Array<number>(slots).fill(0)
  for (const p of payments) values[slotOf(p.date)] += p.cents
  return values
}

/** Is this period faster or slower than the one before? `shops` holds no regular bills. */
export function PacePanel({ when, shops, spending, bills }: { when: When; shops: Payment[]; spending: Spending; bills: number }) {
  const narrow = useNarrow()
  const { first, last } = range(spending), { mode, y, m } = when
  const lines: PaceLine[] = []
  let ticks: [number, string][], at: (i: number) => string
  if (mode === 'month') {
    const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1]
    const line = (yy: number, mm: number, now: boolean): PaceLine => {
      const key = monthKey(yy, mm), n = daysIn(yy, mm), days = last.startsWith(key) ? +last.slice(8) : n
      return { name: LONG_MONTHS[mm - 1], short: MONTHS[mm - 1], now, values: running(perSlot(shops.filter((p) => p.date.startsWith(key)), n, (d) => +d.slice(8) - 1)).slice(0, days) }
    }
    if (monthKey(py, pm) >= first.slice(0, 7)) lines.push(line(py, pm, false))
    lines.push(line(y, m, true))
    const n = daysIn(y, m)
    ticks = [1, 5, 10, 15, 20, 25, 30].filter((d) => d <= n).map((d) => [d - 1, String(d)])
    if (n < 30) ticks[ticks.length - 1] = [n - 1, String(n)]
    at = (i) => `${i + 1}.`
  } else {
    const newest = mode === 'year' ? y : +last.slice(0, 4)
    // More than five lines cannot be told apart.
    const oldest = Math.max(+first.slice(0, 4), newest - (mode === 'year' ? 1 : 4))
    for (let yy = oldest; yy <= newest; yy++) {
      const months = last.startsWith(String(yy)) ? +last.slice(5, 7) : 12
      lines.push({ name: String(yy), short: String(yy), now: yy === newest, values: running(perSlot(shops.filter((p) => p.date.startsWith(String(yy))), 12, (d) => +d.slice(5, 7) - 1)).slice(0, months) })
    }
    ticks = MONTHS.map((x, i) => [i, narrow ? x[0] : x])
    at = (i) => MONTHS[i]
  }
  return (
    <section className="panel pace">
      <header><h2>Pace</h2><p className="small soft">Spending added up as the {mode === 'month' ? 'month' : 'year'} goes on</p></header>
      <Pace lines={lines} ticks={ticks} at={at} />
      {bills > 0 && <p className="small soft foot">Without your regular bills ({eur(bills, 0)}).</p>}
    </section>
  )
}

interface Tile { x: number; y: number; w: number; h: number; row: Row }

/** Squarified treemap: fills the shorter side row by row, keeping tiles close to square. */
function squarify(rows: Row[], W: number, H: number): Tile[] {
  const all = sum(rows, (r) => r.cents), rest = rows.map((row) => ({ row, area: (row.cents / all) * W * H })), out: Tile[] = []
  let x = 0, y = 0, w = W, h = H
  const worst = (group: typeof rest, side: number) => {
    const t = sum(group, (g) => g.area)
    return Math.max(...group.map((g) => Math.max((side * side * g.area) / (t * t), (t * t) / (side * side * g.area))))
  }
  while (rest.length) {
    const side = Math.min(w, h), group = [rest.shift()!]
    while (rest.length && worst([...group, rest[0]], side) <= worst(group, side)) group.push(rest.shift()!)
    const thick = sum(group, (g) => g.area) / side
    let along = 0
    for (const g of group) {
      const len = g.area / thick
      out.push(w >= h ? { row: g.row, x, y: y + along, w: thick, h: len } : { row: g.row, x: x + along, y, w: len, h: thick })
      along += len
    }
    if (w >= h) { x += thick; w -= thick } else { y += thick; h -= thick }
  }
  return out
}

/** As many of the largest as get a tile with room for a name. The others are left for one line below. */
function tilesFor(rows: Row[], W: number, H: number): Tile[] {
  for (let n = Math.min(rows.length, 60); n > 1; n--) {
    // A single one is better shown small than called "others".
    if (n === rows.length - 1) continue
    const tiles = squarify(rows.slice(0, n), W, H)
    if (tiles.every((t) => t.w >= 48 && t.h >= 28)) return tiles
  }
  return squarify(rows.slice(0, 1), W, H)
}

export function TilesPanel({ rows, grouped, bills, compared, onPick, onOthers, onBills, setGrouped }: { rows: Row[]; grouped: boolean; bills: number; compared: boolean; onPick: (name: string) => void; onOthers: () => void; onBills: () => void; setGrouped: (grouped: boolean) => void }) {
  const narrow = useNarrow()
  const [ref, { width: W }] = useSize<HTMLDivElement>()
  const H = narrow ? 360 : 290
  const list = rows.filter((r) => r.cents > 0).sort((a, b) => b.cents - a.cents)
  const tiles = W > 0 && list.length ? tilesFor(list, W, H) : [], others = tiles.length ? list.slice(tiles.length) : []
  const change = (r: Row) => {
    const d = r.cents - r.before
    return !compared ? '' : !r.before ? 'new' : Math.abs(d) < 50 ? 'same as before' : `${eur(Math.abs(d), 0)} ${d > 0 ? 'more' : 'less'}`
  }
  return (
    <section className="panel where">
      <header>
        <h2>Where it went</h2>
        <div className="mini" role="group" aria-label="Group by">{([[false, 'Stores'], [true, 'Categories']] as const).map(([k, l]) => <button key={l} type="button" aria-pressed={grouped === k} onClick={() => setGrouped(k)}>{l}</button>)}</div>
      </header>
      {list.length ? (
        <div className="tiles" ref={ref} style={{ height: H }}>
          {tiles.map(({ row, x, y, w, h }) => {
            const words = row.name.split(' '), longest = Math.max(...words.map((s) => s.length))
            const size = w < 92 || h < 60 || w < longest * 8.4 + 24 ? 12 : 15, pad = size === 12 ? 14 : 24
            const lines = w >= row.name.length * size * 0.56 + pad + (grouped ? 16 : 0) ? 1 : words.length
            const name = w >= longest * size * 0.56 + pad && h >= lines * size * 1.3 + 8, amount = name ? h >= (lines + 1) * size * 1.3 + 10 && w >= 46 : w >= 48 && h >= 44
            // Rather a shortened name than an empty tile
            const cut = !name && w >= 48 && h >= 26
            const note = change(row), roomy = amount && h >= 92 && w >= 124
            const inside = grouped ? [...row.stores].sort((a, b) => b.cents - a.cents).slice(0, 4).map((s) => s.name).join(', ') : ''
            return (
              <button key={row.name} type="button" className={size === 12 || cut ? 'small-t' : ''} style={{ left: x, top: y, width: w, height: h }} onClick={() => onPick(row.name)}
                aria-label={`${row.name}, ${eur(row.cents)}${note ? `, ${note}` : ''}`} data-tip={[eur(row.cents), row.name, note, inside].filter(Boolean).join('\n')}>
                <span>
                  {name && <b>{grouped && <i style={{ background: row.color }} />}{row.name}</b>}
                  {cut && <b className="cut">{row.name}</b>}
                  {amount && <em>{eur(row.cents, w > 110 ? 2 : 0)}</em>}
                  {roomy && inside && h >= 120 && <small className="inside">{inside}</small>}
                  {roomy && note && <small className="end">{note}</small>}
                </span>
              </button>
            )
          })}
        </div>
      ) : <p className="soft" ref={ref}>Nothing spent in stores.</p>}
      {others.length > 0 && <button type="button" className="billbar rest" onClick={onOthers} data-tip={[...others.slice(0, 6).map((r) => `${r.name} ${eur(r.cents)}`), ...(others.length > 6 ? [`and ${others.length - 6} more`] : [])].join('\n')}><span><b>Others</b> <span className="soft">{others.length} smaller {grouped ? 'categories' : 'stores'}</span></span><span>{eur(sum(others, (r) => r.cents))}</span></button>}
      {bills > 0 && <button type="button" className="billbar" onClick={onBills}><b>Regular bills</b><span>{eur(bills)}</span></button>}
    </section>
  )
}
