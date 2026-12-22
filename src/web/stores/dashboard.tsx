import { daysIn, iso } from '../../shared/dates.ts'
import type { Payment, Spending } from '../../shared/types.ts'
import { Pace, type PaceLine } from '../charts.tsx'
import { eur, LONG_MONTHS, MONTHS, dec, sum } from '../format.ts'
import { useNarrow, useSize } from '../hooks.ts'
import { monthIndex, monthKey, range, type Period, type Row } from './period.ts'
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

export function TilesPanel({ rows, grouped, bills, compared, onPick, onBills, setGrouped }: { rows: Row[]; grouped: boolean; bills: number; compared: boolean; onPick: (name: string) => void; onBills: () => void; setGrouped: (grouped: boolean) => void }) {
  const narrow = useNarrow()
  const [ref, { width: W }] = useSize<HTMLDivElement>()
  const H = narrow ? 360 : 290
  const list = rows.filter((r) => r.cents > 0).sort((a, b) => b.cents - a.cents)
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
          {W > 0 && squarify(list, W, H).map(({ row, x, y, w, h }) => {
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
      {bills > 0 && <button type="button" className="billbar" onClick={onBills}><b>Regular bills</b><span>{eur(bills)}</span></button>}
    </section>
  )
}

/** Yellow gets stronger with the amount. In dark mode the middle tones are skipped: no text colour is readable on them. */
function heat(cents: number, max: number, dark: boolean) {
  if (cents <= 0) return {}
  let p = Math.round(12 + 88 * Math.sqrt(Math.min(1, cents / max)))
  if (dark && p > 42 && p < 60) p = p < 51 ? 42 : 60
  return { background: `color-mix(in srgb, var(--brand) ${p}%, var(--panel))`, color: dark && p >= 60 ? 'var(--on-brand)' : undefined }
}

export function CalendarPanel({ when, shops, spending, dark, open }: { when: When; shops: Payment[]; spending: Spending; dark: boolean; open: (y: number, m: number) => void }) {
  const narrow = useNarrow()
  const { mode, y, m } = when, { first, last } = range(spending)
  let body
  if (mode === 'month') {
    const n = daysIn(y, m), offset = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7
    const days = Array.from({ length: n }, (_, i) => { const date = iso(y, m, i + 1), list = shops.filter((p) => p.date === date); return { date, list, cents: sum(list, (p) => p.cents) } })
    const max = Math.max(...days.map((d) => d.cents), 1)
    body = (
      <div className="cal month">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="wd">{d}</div>)}
        {days.map((d, i) => {
          const off = d.date > last
          return (
            <div key={d.date} className={off ? 'day off' : 'day'} style={{ gridColumn: i ? undefined : offset + 1, ...heat(d.cents, max, dark) }}
              data-tip={[off ? 'No statement yet' : eur(d.cents), `${i + 1} ${LONG_MONTHS[m - 1]}`, ...d.list.map((p) => `${p.store} ${eur(p.cents)}`)].join('\n')}>
              <span>{i + 1}</span><b>{d.cents ? dec(d.cents / 100, 0) + (narrow ? '' : '\u00a0€') : ''}</b>
            </div>
          )
        })}
      </div>
    )
  } else {
    const years = mode === 'year' ? [y] : Array.from({ length: +last.slice(0, 4) - +first.slice(0, 4) + 1 }, (_, i) => +first.slice(0, 4) + i)
    const byMonth = new Map<string, number>()
    for (const p of shops) byMonth.set(p.date.slice(0, 7), (byMonth.get(p.date.slice(0, 7)) ?? 0) + p.cents)
    const max = Math.max(...years.flatMap((yy) => MONTHS.map((_, i) => byMonth.get(monthKey(yy, i + 1)) ?? 0)), 1)
    const cell = (yy: number, i: number) => {
      const cents = byMonth.get(monthKey(yy, i + 1)) ?? 0, index = yy * 12 + i
      return (
        <button key={i} type="button" className="day" disabled={index < monthIndex(first) || index > monthIndex(last)} onClick={() => open(yy, i + 1)} style={heat(cents, max, dark)}
          aria-label={`${LONG_MONTHS[i]} ${yy}, ${eur(cents)}`} data-tip={`${eur(cents)}\n${LONG_MONTHS[i]} ${yy}`}>
          {mode === 'year' && <span>{MONTHS[i]}</span>}<b>{cents ? dec(cents / 100, 0) + (mode === 'life' || narrow ? '' : '\u00a0€') : ''}</b>
        </button>
      )
    }
    body = mode === 'year' ? <div className="cal year">{MONTHS.map((_, i) => cell(y, i))}</div> : (
      <div className="cal life">
        <div />{MONTHS.map((x) => <div key={x} className="wd">{x[0]}</div>)}
        {years.flatMap((yy) => [<div key={yy} className="yr">{`’${String(yy % 100).padStart(2, '0')}`}</div>, <div key={`${yy}m`} className="months">{MONTHS.map((_, i) => cell(yy, i))}</div>])}
      </div>
    )
  }
  return (
    <section className="panel when-spent">
      <header><h2>Calendar</h2><p className="small soft">{mode === 'month' ? 'What you spent each day' : `Click a month to open it${mode === 'life' ? '; amounts in €' : ''}`}</p></header>
      {body}
    </section>
  )
}

/** "812,40 € in stores, 95 € less than 1–22 Nov" */
export function Total({ rows, period }: { rows: Row[]; period: Period }) {
  const now = sum(rows, (r) => r.cents), before = sum(rows, (r) => r.before), d = now - before
  return (
    <p className="total">
      <b>{eur(now)}</b> in stores{period.before && before > 0 && `, ${Math.abs(d) < 50 ? 'the same as' : `${eur(Math.abs(d), 0)} ${d > 0 ? 'more' : 'less'} than`} ${period.beforeName}`}
    </p>
  )
}
