import { addDays, daysIn } from '../shared/dates.ts'
import type { State } from '../shared/types.ts'
import { LONG_MONTHS, MONTHS } from './format.ts'
import { useApp, useNarrow } from './hooks.ts'

export type Mode = 'month' | 'year' | 'life'
export interface When { mode: Mode; y: number; m: number }

const pad = (n: number) => String(n).padStart(2, '0')

/** The one period that all pages show, together with what there is to choose from */
export function usePeriod() {
  const { state, when: chosen, setWhen } = useApp()
  const { first, last } = reach(state)
  // At first the newest year with statements. Removing a statement can leave a chosen period outside of what is there.
  const newest = state.spending.upTo ?? last, latest = { y: +newest.slice(0, 4), m: +newest.slice(5, 7) }
  const wanted: When = chosen ?? { mode: 'year', ...latest }
  const { start, end } = spanOf(wanted)
  const when = start <= last && end >= first ? wanted : { ...wanted, ...latest }
  const span = spanOf(when)
  return { when, setWhen, first, last, ...span, has: (date: string) => span.start <= date && date <= span.end }
}

function spanOf({ mode, y, m }: When) {
  if (mode === 'life') return { title: 'All years', start: '0000-01-01', end: '9999-12-31' }
  if (mode === 'year') return { title: String(y), start: `${y}-01-01`, end: `${y}-12-31` }
  return { title: `${LONG_MONTHS[m - 1]} ${y}`, start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${daysIn(y, m)}` }
}

/** From the first day anything is known about until today, or until the last statement */
function reach({ spending, wealth, savings, portfolio, today }: State) {
  const dates = [spending.from, spending.upTo, wealth.history[0]?.date, savings.history[0]?.date, portfolio.trades.at(-1)?.date, today].filter((d) => d != null).sort()
  return { first: dates[0], last: dates.at(-1)! }
}

/** Month, year or everything, for the whole page and all pages. It stays in sight while scrolling. */
export function PeriodBar() {
  const { state: { today } } = useApp()
  const narrow = useNarrow()
  const { when, setWhen, first, last, title } = usePeriod()
  const current = { y: +today.slice(0, 4), m: +today.slice(5, 7) }
  const { mode, y, m } = when, isCurrent = mode === 'life' || (y === current.y && (mode === 'year' || m === current.m)), now = mode === 'month' ? y * 12 + m - 1 : y
  const of = (n: number): When => (mode === 'month' ? { mode, y: Math.floor(n / 12), m: (n % 12) + 1 } : { mode, y: n, m })
  const open = (w: When) => { const s = spanOf(w); return s.start <= last && s.end >= first }
  const arrow = (d: number, label: string, path: string) => (
    <button type="button" className="step" disabled={!open(of(now + d))} aria-label={`${label} ${mode}`} onClick={() => setWhen(of(now + d))}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={path} /></svg></button>
  )
  // The month last looked at may not have come yet in this year, or be from before the first entry.
  const setMode = (to: Mode) => {
    const month = `${y}-${pad(m)}`, near = month > last.slice(0, 7) ? last : month < first.slice(0, 7) ? first : null
    setWhen(to === 'month' && near ? { mode: to, y: +near.slice(0, 4), m: +near.slice(5, 7) } : { ...when, mode: to })
  }
  return (
    <div className="period-bar">
      {mode !== 'life' && arrow(-1, 'Previous', 'M15 5l-7 7 7 7')}
      <b className={mode} aria-live="polite">{mode === 'month' && narrow ? `${MONTHS[m - 1]} ${y}` : title}</b>
      {mode !== 'life' && arrow(1, 'Next', 'M9 5l7 7-7 7')}
      {!isCurrent && <button type="button" className="today" aria-label={`Go to the current ${mode}`} onClick={() => setWhen({ mode, ...current })}>Today</button>}
      <div className="mini" role="group" aria-label="Period">
        {([['month', 'Month'], ['year', 'Year'], ['life', 'All']] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)}>{l}</button>)}
      </div>
    </div>
  )
}

/** The part of a history inside a period. It begins and ends at the edges, with the values that held there. */
export function within<T extends { date: string }>(history: T[], { start, end }: { start: string; end: string }): T[] {
  const inside = history.filter((h) => start <= h.date && h.date <= end)
  const before = history.findLast((h) => h.date < start), later = history.some((h) => h.date > end)
  if (before && inside[0]?.date !== start) inside.unshift({ ...before, date: start })
  if (later && inside.length && inside.at(-1)!.date !== end) inside.push({ ...inside.at(-1)!, date: end })
  return inside
}
/** The value on the last day before a period, from which its change is counted */
export const beforeStart = <T extends { date: string }>(history: T[], start: string) => history.findLast((h) => h.date <= (start > '0001' ? addDays(start, -1) : start))

export const NoData = ({ title, soon }: { title: string; soon: boolean }) => <p className="soft">{soon ? 'The chart starts tomorrow, when there is a second day to show.' : `Nothing to show for ${title}.`}</p>

/** What a list leaves out because of the period */
export function Outside({ count, what }: { count: number; what: string }) {
  const { when, setWhen, title } = usePeriod()
  if (!count) return null
  return <p className="small soft hint">{count} {what}{count > 1 && 's'} outside {title}. <button type="button" className="link" onClick={() => setWhen({ ...when, mode: 'life' })}>Show all years</button></p>
}
