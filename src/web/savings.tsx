import { Fragment, useState, type ReactNode } from 'react'
import { daysBetween } from '../shared/dates.ts'
import type { Track } from '../shared/types.ts'
import { sameBank } from '../stores/fold.ts'
import { LineChart, StackChart } from './charts.tsx'
import { Confirm, Edit, Field, LineForm } from './controls.tsx'
import { dec, eur, nice, plural, signed } from './format.ts'
import { useApp } from './hooks.ts'

// In an order in which neighbours stay apart, also for the colour-blind
const COLORS = [7, 6, 5, 4, 3, 2, 1].map((n) => `var(--c${n})`)
export const trackName = (t: Track) => t.bank ?? 'Tagesgeld'

export function SavingsView() {
  const { state: { savings: s, wealth, today }, edit } = useApp()
  const [form, setForm] = useState<'bank' | 'move' | number | null>(null)
  const [all, setAll] = useState(false)
  const { tracks } = s, one = tracks.length === 1 ? tracks[0] : null
  const close = async (work: Promise<string | null>) => { const problem = await work; if (!problem) setForm(null); return problem }
  const toggle = (f: 'bank' | 'move' | number) => setForm(form === f ? null : f)
  const nameOf = (id: number) => { const t = tracks.find((x) => x.id === id); return t ? trackName(t) : '' }

  /** For the next bank of a track, or for one more account next to the others */
  const bankForm = (track: Track | null) => (
    <LineForm action="Save" hint={track ? `The money goes on from ${trackName(track)} on that day. Interest earned until then stays.` : tracks.length ? 'It runs next to the accounts you have. Then click its balance to enter what is on it.' : undefined}
      submit={(f) => close(edit('phase.add', { track: track?.id ?? (tracks.length ? 'new' : null), bank: f.text('bank'), rate: f.number('rate', 'The rate'), from: f.text('from'), until: f.text('until') || null }))}>
      <Field label="Bank"><input name="bank" defaultValue={track?.bank ?? undefined} placeholder="VW Bank" maxLength={40} required autoFocus={tracks.length > 0} /></Field>
      <Field label="Rate (% a year)"><input name="rate" inputMode="decimal" placeholder="2,75" required /></Field>
      <Field label="From"><input name="from" type="date" defaultValue={today} required /></Field>
      <Field label="Rate ends (optional)"><input name="until" type="date" /></Field>
    </LineForm>
  )
  if (!tracks.length) {
    return (
      <>
        <h1>Tagesgeld</h1>
        <section className="panel empty">
          <h2>Where is your Tagesgeld now?</h2>
          <p>Enter the bank and its rate. Next you add your balance, and from then on interest and Sparplan are calculated for you.</p>
          {bankForm(null)}
          {wealth.accounts.length > 0 && <p className="small soft hint">Are its statements here already? Then choose Tagesgeld for that account under <a className="link" href="#statements">Statements</a>.</p>}
        </section>
      </>
    )
  }
  const color = (t: Track) => COLORS[tracks.indexOf(t) % COLORS.length]
  const sorted = [...tracks].sort((a, b) => b.balance - a.balance || a.id - b.id)
  return (
    <>
      <h1>Tagesgeld</h1>
      <dl className="sum">
        <div><dd>{one ? <Edit kind="euro" value={one.balance} label="Balance" save={(value) => edit('savings.balance', { track: one.id, value })} /> : eur(s.balance)}</dd><dt>{one ? `Balance, ${trackName(one)}` : 'All Tagesgeld'}</dt></div>
        {one?.current && <div><dd><Edit kind="percent" value={one.current.rate} label="Interest rate" save={(value) => edit('phase.set', { id: one.current!.id, field: 'rate', value })} /></dd><dt>Interest a year</dt></div>}
        <div><dd>{eur(s.interestThisYear)}</dd><dt>Interest in {today.slice(0, 4)}</dt></div>
        {tracks.some((t) => t.current) && <div><dd>{eur(s.accrued)}</dd><dt>Earned, not paid out yet</dt></div>}
      </dl>
      {tracks.map((t) => <Notice key={t.id} track={t} />)}
      <section className="panel">
        <header><h2>Balance</h2>{one ? <span className="small soft">Calculated interest is before tax, credited monthly</span>
          : <div className="legend">{tracks.map((t) => <span key={t.id}><i className="block-key" style={{ background: color(t) }} />{trackName(t)}</span>)}</div>}</header>
        {s.history.length > 1 ? one ? <LineChart dates={s.history.map((h) => h.date)} series={[{ name: 'Balance', color: 'var(--ink)', values: s.history.map((h) => h.balance), filled: true }]}
          marks={one.phases.filter((p) => p.from <= today).map((p) => ({ date: p.from, label: `${p.bank} ${dec(p.rate)} %` }))} />
          : <StackChart dates={s.history.map((h) => h.date)} layers={tracks.map((t, i) => ({ name: trackName(t), color: color(t), values: s.history.map((h) => h.parts[i]) }))} />
          : <p className="soft">The chart starts tomorrow, when there is a second day to show.</p>}
        {!one && <p className="small soft foot">Calculated interest is before tax, credited monthly.</p>}
      </section>
      <section className="panel">
        <header><h2>Banks and rates</h2><button type="button" className="btn alt" aria-expanded={form === 'bank'} onClick={() => toggle('bank')}>Add another account</button></header>
        {form === 'bank' && bankForm(null)}
        {sorted.map((t) => <TrackBlock key={t.id} track={t} color={one ? null : color(t)} open={form === t.id} toggle={() => toggle(t.id)}>{bankForm(t)}</TrackBlock>)}
      </section>
      <section className="panel">
        <header><h2>Movements</h2><button type="button" className="btn alt" aria-expanded={form === 'move'} onClick={() => toggle('move')}>Add a movement</button></header>
        {form === 'move' && (
          <LineForm action="Add" submit={(f) => close(edit('move.add', { track: one ? one.id : Number(f.text('track')), kind: f.text('kind'), amount: f.number('amount', 'The amount'), date: f.text('date'), note: f.text('note') }))}>
            {!one && <Field label="Account"><select name="track">{sorted.map((t) => <option key={t.id} value={t.id}>{trackName(t)}</option>)}</select></Field>}
            <Field label="Type"><select name="kind"><option value="in">Deposit</option><option value="out">Withdrawal</option></select></Field>
            <Field label="Amount (€)"><input name="amount" inputMode="decimal" placeholder="500,00" required autoFocus /></Field>
            <Field label="Date"><input name="date" type="date" defaultValue={today} max={today} required /></Field>
            <Field label="Note (optional)"><input name="note" maxLength={60} /></Field>
          </LineForm>
        )}
        <p className="small soft tip-line">{s.linked ? `Deposits marked “from your statement” are real transfers. The Sparplan is only assumed for days your statements do not cover yet.${s.tooOld ? ` ${plural(s.tooOld, 'transfer')} from before the first entry here ${s.tooOld > 1 ? 'are' : 'is'} left out.` : ''}` : <>Your statements can fill this in: on the overview, open <a className="link" href="#overview">Between your accounts</a> and choose the Tagesgeld account.</>}</p>
        {s.replaced > 0 && <p className="small soft tip-line">{plural(s.replaced, 'entry', 'entries')} by hand {s.replaced > 1 ? 'are' : 'is'} not shown, because your statements cover {s.replaced > 1 ? 'those days' : 'that day'}.</p>}
        <div className="scroll"><table className="list stacked"><tbody>
          {(all ? s.log : s.log.slice(0, 10)).map((l, i) => (
            <tr key={l.id ? `m${l.id}` : `${l.date}${l.kind}${i}`}>
              <td>{l.kind === 'move' ? <Edit kind="date" value={l.date} label="Date" save={(value) => edit('move.set', { id: l.id, field: 'date', value })} /> : nice(l.date)}</td>
              <td className="wrap">{l.note}{l.kind === 'interest' && <span className="est"> calculated</span>}{l.kind === 'transfer' && <span className="soft small"> from your statement</span>}{!one && !l.note.endsWith(nameOf(l.track)) && <span className="small soft block">{nameOf(l.track)}</span>}</td>
              <td className="num">{l.kind === 'move' ? <>{l.cents < 0 ? '−' : '+'}<Edit kind="euro" value={Math.abs(l.cents)} label={l.note} save={(value) => edit('move.set', { id: l.id, field: 'cents', value })} /></> : signed(l.cents)}</td>
              <td className="num">{l.id != null && <button type="button" className="link" aria-label={`Remove ${l.note} of ${nice(l.date)}`} onClick={() => void edit('move.remove', { id: l.id })}>Remove</button>}</td>
            </tr>
          ))}
        </tbody></table></div>
        {s.log.length > 10 && <button type="button" className="link more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${s.log.length}`}</button>}
      </section>
    </>
  )
}

/** A rate that ends soon, or a bank that comes next */
function Notice({ track: t }: { track: Track }) {
  const { state: { today } } = useApp()
  const next = t.phases.find((p) => p.from > today), now = t.current, left = now?.until ? daysBetween(today, now.until) : null
  if (next) return <div className="info">{trackName(t)} moves to <b>{next.bank}</b> at {dec(next.rate)} % on {nice(next.from)}.</div>
  if (left == null || left >= 60 || !t.balance) return null
  return left < 0 ? <div className="info">Your rate at {now!.bank} ended on <b>{nice(now!.until!)}</b>. Enter the new rate, or switch the bank.</div>
    : <div className="info">Your {dec(now!.rate)} % at {now!.bank} ends on <b>{nice(now!.until!)}</b>, {left === 0 ? 'today' : `in ${plural(left, 'day')}`}.</div>
}

/** One account, or the banks one after the other that the same money was at */
function TrackBlock({ track: t, color, open, toggle, children }: { track: Track; color: string | null; open: boolean; toggle: () => void; children: ReactNode }) {
  const { state: { savings: { tracks }, wealth }, edit } = useApp()
  const accounts = wealth.accounts.filter((a) => a.track === t.id), others = tracks.filter((x) => x !== t)
  const set = (id: number, field: string) => (value: unknown) => edit('phase.set', { id, field, value })
  // An imported bank is listed by itself; only its rate is not in the statements.
  const rows = [
    ...t.phases.map((p) => ({ from: p.from, phase: p, account: null })),
    ...accounts.filter((a, i) => !t.phases.some((p) => sameBank(p.bank, a.bank)) && accounts.findIndex((b) => sameBank(b.bank, a.bank)) === i).map((a) => ({ from: a.first, phase: null, account: a })),
  ].sort((a, b) => (a.from < b.from ? 1 : -1))
  return (
    <div className="track">
      <header>
        <h3>{color && <i style={{ background: color }} />}{trackName(t)}</h3>
        <b className="num"><Edit kind="euro" value={t.balance} label={`Balance at ${trackName(t)}`} save={(value) => edit('savings.balance', { track: t.id, value })} /></b>
      </header>
      {accounts.map((a) => (
        <p key={a.id} className="small soft">{accounts.length > 1 || a.bank !== t.bank ? `${a.bank}: s` : 'S'}tatements up to {nice(a.asOf)}{a.balance == null && ', without a balance'}{a.since !== 0 && `, then ${signed(a.since)} moved ${a.since > 0 ? 'here' : 'away'}`}
          {(accounts.length > 1 || t.phases.some((p) => !sameBank(p.bank, a.bank))) && <> <button type="button" className="link" aria-label={`Count ${a.bank} on its own`} onClick={() => void edit('track.split', { account: a.id })}>Count on its own</button></>}</p>
      ))}
      {rows.length > 0 && <div className="scroll"><table className="list phases"><thead><tr><th>Bank</th><th className="num">Rate</th><th>From</th><th>Rate ends</th><th /></tr></thead><tbody>
        {rows.map(({ phase: p, account: a }) => <Fragment key={p?.id ?? a!.id}>{p ? (
          <tr>
            <td><Edit kind="text" value={p.bank} label="Bank" save={set(p.id, 'bank')} /></td>
            <td className="num"><Edit kind="percent" value={p.rate} label={`Rate at ${p.bank}`} save={set(p.id, 'rate')} /></td>
            <td><Edit kind="date" value={p.from} label={`Start at ${p.bank}`} save={set(p.id, 'from')} /></td>
            <td><Edit kind="date" value={p.until} optional empty="Add date" label={`End of the rate at ${p.bank}`} save={set(p.id, 'until')} /></td>
            <td className="num"><button type="button" className="link" aria-label={`Remove ${p.bank}`} onClick={() => void edit('phase.remove', { id: p.id })}>Remove</button></td>
          </tr>
        ) : (
          <tr>
            <td className="wrap">{a!.bank}</td>
            <td className="num"><Edit kind="percent" value={null} empty="Add rate" label={`Rate at ${a!.bank}`} save={(rate) => edit('phase.add', { track: t.id, bank: a!.bank.slice(0, 40), rate, from: a!.first })} /></td>
            <td>{nice(a!.first)}</td><td className="soft">–</td><td />
          </tr>
        )}</Fragment>)}
      </tbody></table></div>}
      <div className="track-acts">
        <span><b>Sparplan</b> <Edit kind="euro" value={t.plan.cents} label={`Sparplan a month at ${trackName(t)}`} save={(amount) => edit('savings.plan', { track: t.id, amount })} />{t.plan.cents > 0 && <> on day <Edit kind="day" value={t.plan.day} label="Sparplan day" save={(day) => edit('savings.plan', { track: t.id, day })} /><span className="soft">, next on {nice(t.plan.next)}</span></>}</span>
        {others.length > 0 && <select className="small-select" aria-label={`Where is the money of ${trackName(t)} now?`} value="" onChange={(e) => void edit('track.join', { track: t.id, into: Number(e.target.value) })}>
          <option value="">Money is still here</option>{others.map((o) => <option key={o.id} value={o.id}>Moved on to {trackName(o)}</option>)}
        </select>}
        <button type="button" className="btn alt" aria-expanded={open} aria-label={`Switch bank or rate of ${trackName(t)}`} onClick={toggle}>Switch bank or rate</button>
        {!accounts.length && others.length > 0 && <Confirm sure="Remove with its movements" label={`Remove ${trackName(t)}`} onConfirm={() => void edit('track.remove', { track: t.id })}>Remove account</Confirm>}
      </div>
      {open && children}
    </div>
  )
}
