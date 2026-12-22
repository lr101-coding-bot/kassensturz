import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { Mark, Teaching, TeachFile, TeachPage as Sheet, TeachResult } from '../shared/types.ts'
import { eur, nice, plural, signed } from './format.ts'
import { useApp } from './hooks.ts'

export const teachUrl = (file: number) => `#teach/${file}`
export const placeTeach = () => { const m = location.hash.match(/^#teach\/(\d+)$/); return m ? +m[1] : null }

type Single = 'day' | 'opening' | 'closing' | 'account' | 'known'
type Part = 'date' | 'name' | 'amount'
type Spot = `${0 | 1}.${Part}` | Single
const ORDER: Spot[] = ['0.date', '0.name', '0.amount', '1.date', '1.name', '1.amount', 'day', 'opening', 'closing', 'account', 'known']
const STATEMENT: Single[] = ['day', 'opening', 'closing', 'account']
const PROMPT: Record<Part, string> = { date: 'the booking date', name: 'the shop or person', amount: 'the amount' }
const SINGLE: Record<Single, [string, string]> = {
  day: ['Statement date', 'the date or period of the statement'],
  opening: ['Money before', 'the balance before the first booking'], closing: ['Money after', 'the balance after the last booking'],
  account: ['IBAN', 'your own IBAN or account number'], known: ['Recognised by', 'a text that is on every statement of this bank, such as its name'],
}

const isBooking = (s: Spot): s is `${0 | 1}.${Part}` => /^\d/.test(s)
const get = (t: Teaching, s: Spot): Mark | null => (isBooking(s) ? t.bookings[+s[0]][s.slice(2) as Part] : t[s])
function set(t: Teaching, s: Spot, mark: Mark | null): Teaching {
  if (!isBooking(s)) return { ...t, [s]: mark }
  return { ...t, bookings: t.bookings.map((b, i) => (i === +s[0] ? { ...b, [s.slice(2)]: mark } : b)) }
}

/** Scrolls only the PDF, not the page around it */
function scrollInPdf(mark: Mark) {
  const text = document.getElementById(`t${mark}`), pane = text?.closest('.sheets')
  if (!text || !pane) return
  const a = text.getBoundingClientRect(), b = pane.getBoundingClientRect()
  pane.scrollBy({ top: a.top - b.top - b.height / 2, left: a.left < b.left || a.right > b.right ? a.left - b.left - b.width / 3 : 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
}

const Page = memo(function Page({ sheet, kind, pick, number }: { sheet: Sheet; kind: Map<Mark, string>; pick: (id: Mark) => void; number: number }) {
  return (
    <svg viewBox={`0 0 ${sheet.width} ${sheet.height}`} role="group" aria-label={`Page ${number}`}>
      {sheet.texts.map((t) => (
        <g key={t.id} id={`t${t.id}`} className={kind.get(t.id)} role="button" tabIndex={0} aria-label={t.text} onClick={() => pick(t.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(t.id) } }}>
          <rect x={t.x - 2} y={t.y - t.size * 0.95} width={t.width + 4} height={t.size * 1.28} />
          <text x={t.x} y={t.y} fontSize={t.size} textLength={t.width} lengthAdjust="spacingAndGlyphs">{t.text}</text>
        </g>
      ))}
    </svg>
  )
})

/** The user points at two bookings and a few single values; the app reads the rest and shows what it found. */
export function TeachPage({ id }: { id: number }) {
  const { ask, send } = useApp()
  const [file, setFile] = useState<TeachFile | null>(null)
  const [t, setT] = useState<Teaching | null>(null)
  const [spot, setSpot] = useState<Spot | null>('0.date')
  /** Values the app found itself are shown for the user to keep or change. */
  const [confirmed, setConfirmed] = useState<ReadonlySet<Spot>>(new Set())
  const [slip, setSlip] = useState('')
  const [failure, setFailure] = useState('')
  const [result, setResult] = useState<TeachResult | null>(null)
  const [problem, setProblem] = useState('')
  const [saving, setSaving] = useState(false)
  const latest = useRef(0)
  /** Last period read, so that the pickers stay while something else does not fit */
  const period = useRef<{ from: string; to: string } | null>(null)

  const texts = useMemo(() => new Map(file?.pages.flatMap((p) => p.texts.map((x) => [x.id, x.text] as const))), [file])
  useEffect(() => {
    void ask<TeachFile>('GET', `/teach/${id}`).then(({ data, error }) => {
      if (error != null) return setFailure(error)
      const known = data!.pages.flatMap((p) => p.texts).find((x) => x.id === data!.suggested.known)?.text ?? ''
      setFile(data!)
      setT({ bank: known.length <= 40 ? known : '', bookings: [0, 1].map(() => ({ date: null, name: null, amount: null, out: null })), ...data!.suggested, from: null, to: null, skip: [], nameAlone: null })
    })
  }, [id, ask])

  const complete = !!t && t.bookings.every((b) => b.date != null && b.name != null && b.amount != null)
  const { bank: _, ...marks } = t ?? { bank: '' }
  const key = JSON.stringify(marks)
  useEffect(() => {
    const turn = ++latest.current
    if (!complete) { setResult(null); setProblem(''); return }
    const wait = setTimeout(async () => {
      const { data, error } = await ask<TeachResult>('POST', `/teach/${id}/try`, t)
      if (turn !== latest.current) return
      setResult(data ?? null)
      setProblem(error ?? '')
    }, 120)
    return () => clearTimeout(wait)
    // The bank's name does not change what is read.
  }, [key, complete, id, ask])

  /** The next thing to mark: first what the bookings still need, then the statement's own values, one after the other. */
  const advance = (next: Teaching, done: ReadonlySet<Spot>, at: Spot) => {
    const i = ORDER.indexOf(at)
    setConfirmed(done)
    setSpot([...ORDER.slice(i + 1, 6), ...ORDER.slice(0, 6)].find((s) => get(next, s) == null) ?? STATEMENT.find((s) => !done.has(s)) ?? (next.known == null ? 'known' : null))
  }
  const pick = (mark: Mark) => {
    if (!t || !spot) return
    const text = texts.get(mark)!, part = isBooking(spot) ? spot.slice(2) : spot
    const money = /\d,\d{2}(?!\d)/.test(text)
    if ((part === 'amount' || part === 'opening' || part === 'closing') && !(money && text.length < 24)) return setSlip(`“${text}” is not an amount.`)
    if (part === 'date' && (money || !/^\d/.test(text) || text.length > 20)) return setSlip(`“${text}” is not a date.`)
    if (part === 'day' && !/\d{1,2}\.\s?(?:\d{1,2}\.\s?\d{2}|\p{L}+\.?\s\d{4})/u.test(text)) return setSlip(`“${text}” is not a date with a year.`)
    if (part === 'account' && !/\d[\d ]{4,}\d/.test(text)) return setSlip(`“${text}” is not an IBAN or account number.`)
    setSlip('')
    let next = set(t, spot, mark)
    // Another amount may go the other way, so the app looks again.
    if (spot === '0.amount' || spot === '1.amount') next = { ...next, bookings: next.bookings.map((b, i) => (i === +spot[0] ? { ...b, out: null } : b)) }
    if (spot === 'known' && !t.bank && text.length <= 40) next = { ...next, bank: text }
    setT(next)
    advance(next, new Set(confirmed).add(spot), spot)
  }
  const asked = spot && !isBooking(spot) && t ? get(t, spot) : null
  // Bring the value that is asked about into view.
  useEffect(() => { if (asked != null) scrollInPdf(asked) }, [spot, asked])
  const pickNow = useRef(pick)
  pickNow.current = pick
  const stable = useRef((mark: Mark) => pickNow.current(mark)).current

  const kind = useMemo(() => {
    const map = new Map<Mark, string>()
    for (const b of result?.bookings ?? []) for (const m of [b.at.date, b.at.amount, ...b.at.text]) map.set(m, 'read')
    for (const m of result?.missed ?? []) map.set(m, 'missed')
    if (t) for (const s of ORDER) { const m = get(t, s); if (m != null) map.set(m, s === spot ? 'mark now' : 'mark') }
    return map
  }, [result, t, spot])

  const back = <a className="link back" href="#statements"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>Statements</a>
  if (failure) return <>{back}<h1>Teach a format</h1><section className="panel empty"><p>{failure}</p></section></>
  if (!file || !t) return <>{back}<h1>Teach a format</h1><p className="soft">Opening the file…</p></>

  const show = scrollInPdf
  const clear = (s: Spot) => { const next = set(t, s, null); setT(next); if (s === spot) advance(next, new Set(confirmed).add(s), s) }
  // While a value is asked for, the PDF shows where the app would take it from.
  const asks = spot && !isBooking(spot) ? spot : null, found = asks && get(t, asks)
  const row = (s: Spot, name: string, optional = false) => {
    const mark = get(t, s)
    return (
      <div className="spot" data-on={spot === s} key={s}>
        <button type="button" aria-pressed={spot === s} onClick={() => { setSpot(spot === s ? null : s); setSlip(''); if (mark != null) show(mark) }}><span>{name}</span>{mark != null ? <span>{texts.get(mark)}</span> : <span className="none">{spot === s ? 'Click it in the PDF' : 'Not marked'}</span>}</button>
        {optional && mark != null && <button type="button" className="link" aria-label={`Clear ${name}`} onClick={() => clear(s)}>Clear</button>}
      </div>
    )
  }
  const direction = (n: 0 | 1) => (
    <span className="mini">{([[true, 'Money out'], [false, 'Money in']] as const).map(([out, l]) => <button key={l} type="button" aria-pressed={(t.bookings[n].out ?? result?.out[n]) === out} onClick={() => setT({ ...t, bookings: t.bookings.map((b, i) => (i === n ? { ...b, out } : b)) })}>{l}</button>)}</span>
  )
  const save = async () => {
    setSaving(true)
    const refused = await send('POST', `/teach/${id}`, t)
    setSaving(false)
    if (refused) setProblem(refused)
    else location.hash = 'statements'
  }
  const good = result && !result.off
  if (result) period.current = { from: result.from, to: result.to }
  const picked = t.from != null || t.to != null
  const picker = (end: 'from' | 'to', label: string) => <label className="field">{label}<input type="date" value={t[end] ?? period.current?.[end] ?? ''} onChange={(e) => setT({ ...t, [end]: e.target.value || null })} /></label>
  return (
    <>
      {back}
      <h1>Teach a format</h1>
      <p className="soft">{file.name}. Mark any two bookings, best one with money out and one with money in. Then check the balances and your IBAN. The app finds the rest.</p>
      <div className="teach">
        <div className="sheets">{file.pages.map((p, i) => <Page key={i} sheet={p} kind={kind} pick={stable} number={i + 1} />)}</div>
        <div className="side">
          <div className="guide" role="status">
            {spot && isBooking(spot) ? <p>In the PDF, click <b>{PROMPT[spot.slice(2) as Part]}</b> of the {spot[0] === '0' ? 'first' : 'second'} booking.</p>
              : asks ? found != null ? <p>Is <b>{texts.get(found)}</b> {SINGLE[asks][1]}? If not, click the right one in the PDF{asks === 'day' && ', or pick start and end below'}.</p> : <p>In the PDF, click <b>{SINGLE[asks][1]}</b>{asks === 'day' && ', or pick start and end below'}.</p>
                : result ? <p><b>{plural(result.bookings.length, 'booking')}, {result.off ? `but ${eur(Math.abs(result.off))} off.` : result.off === 0 ? 'and they add up.' : 'not checked without both balances.'}</b> {result.off ? 'See below what to look for.' : 'Compare them below with the PDF, then save.'}</p> : <p>{problem ? 'Something does not fit yet, see below.' : 'Reading…'}</p>}
            {slip && <p className="err" role="alert">{slip}</p>}
            {asks && asks !== 'known' && <p className="acts">{found != null && <button type="button" className="btn" onClick={() => { setSlip(''); advance(t, new Set(confirmed).add(asks), asks) }}>Yes, keep it</button>}<button type="button" className="btn alt" onClick={() => { setSlip(''); clear(asks) }}>Not in this PDF</button></p>}
          </div>
          <section className="panel marks">
            {([0, 1] as const).map((n) => (
              <fieldset key={n} aria-label={n ? 'Second booking' : 'First booking'}>
                <div className="top"><h3>{n ? 'Second booking' : 'First booking'}</h3>{direction(n)}</div>
                {row(`${n}.date`, 'Date')}{row(`${n}.name`, 'Shop or person')}{row(`${n}.amount`, 'Amount')}
              </fieldset>
            ))}
            <fieldset aria-label="The statement">
              <div className="top"><h3>The statement</h3></div>
              {row('day', SINGLE.day[0], true)}
              {complete && period.current && <div className="period">{picker('from', 'Statement from')}{picker('to', 'to')}{picked && <button type="button" className="link" onClick={() => setT({ ...t, from: null, to: null })}>Use the PDF’s dates</button>}</div>}
              {STATEMENT.slice(1).map((s) => row(s, SINGLE[s][0], true))}{row('known', SINGLE.known[0])}
              {result && !result.account && <p className="small hint">No account number was found. Mark the IBAN if you have more than one account at this bank, or they are mixed.</p>}
            </fieldset>
          </section>
          {complete && (
            <section className="panel">
              {problem ? <p className="err" role="alert">{problem}</p> : result && <>
                <p className={result.off ? 'verdict bad' : 'verdict'}>{plural(result.bookings.length, 'booking')} found{result.off === 0 ? ', and they add up' : result.off ? `, but ${eur(Math.abs(result.off))} off` : ''}</p>
                <p className="small soft">{nice(result.from)} to {nice(result.to)}{result.opening != null && result.closing != null ? `, from ${eur(result.opening)} to ${eur(result.closing)}` : '. Without both balances the app cannot check that nothing is missing'}.</p>
                {result.off ? <p className="small">Look for a booking that is missing or too many in the list. If the PDF has a column each for money out and money in, mark one booking from each.</p> : null}
                {result.missed.length > 0 && <p className="small"><button type="button" className="link" onClick={() => show(result.missed[0])}>{plural(result.missed.length, 'amount')} in this column</button> not read, marked red.</p>}
                <div className="found-list"><table className="list"><tbody>{result.bookings.map((b) => (
                  <tr key={b.at.amount}><td className="small">{nice(b.date)}</td>
                    <td className="wrap"><button type="button" className="go" onClick={() => show(b.at.amount)}>{b.name.slice(0, 80)}</button><span className="small soft block">{b.kind && `${b.kind} · `}<button type="button" className="link" onClick={() => setT({ ...t, skip: [...t.skip, b.at.amount] })}>Not a booking</button></span></td>
                    <td className="num">{signed(b.cents)}</td></tr>
                ))}</tbody></table></div>
                {t.skip.length > 0 && <p className="small">{plural(t.skip.length, 'line')} left out. <button type="button" className="link" onClick={() => setT({ ...t, skip: [] })}>Take back</button></p>}
                <label className="check small"><input type="checkbox" checked={result.nameAlone} onChange={(e) => setT({ ...t, nameAlone: e.target.checked })} />The name has a line of its own</label>
              </>}
            </section>
          )}
          {complete && <section className="panel marks">
            <label className="field">Bank<input value={t.bank} maxLength={40} placeholder="ING" onChange={(e) => setT({ ...t, bank: e.target.value })} /></label>
            <div><button type="button" className="btn" disabled={!good || !t.bank.trim() || saving} style={good && t.bank.trim() ? undefined : { cursor: 'default' }} onClick={() => void save()}>{saving ? 'Reading…' : 'Save and read statements'}</button></div>
          </section>}
        </div>
      </div>
    </>
  )
}
