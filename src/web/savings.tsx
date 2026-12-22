import { Fragment, useState, type ReactNode } from 'react'
import { daysBetween } from '../shared/dates.ts'
import type { SavingsLine, Track } from '../shared/types.ts'
import { sameBank } from '../stores/fold.ts'
import { LineChart, StackChart } from './charts.tsx'
import { Confirm, Edit, Field, LineForm } from './controls.tsx'
import { COLORS, dec, eur, nice, plural, signed, sum } from './format.ts'
import { useApp } from './hooks.ts'
import { beforeStart, NoData, Outside, PeriodBar, usePeriod, within } from './period.tsx'

export const trackName = (t: Track) => t.bank ?? 'Tagesgeld'

export function SavingsView() {
  const { state: { savings: s, wealth, today }, edit } = useApp()
  const [form, setForm] = useState<'bank' | 'move' | number | null>(null)
  const [all, setAll] = useState(false)
  const period = usePeriod(), history = within(s.history, period), log = s.log.filter((l) => period.has(l.date))
  const change = history.length ? history.at(-1)!.balance - (beforeStart(s.history, period.start)?.balance ?? 0) : 0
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
          {wealth.accounts.length > 0 && <p className="small soft hint">Are its statements here already? Then choose Tagesgeld for that account under <a className="link" href="#accounts">Bank accounts</a>.</p>}
        </section>
      </>
    )
  }
  // What the bank has not paid out yet is in neither of them, so that they add up to the balance.
  const interest = s.credited, paid = s.balance - interest, plan = sum(tracks, (t) => t.plan.cents)
  const planned = tracks.filter((t) => t.plan.cents > 0), saver = one ?? (planned.length === 1 ? planned[0] : null)
  const color = (t: Track) => COLORS[tracks.indexOf(t) % COLORS.length]
  const sorted = [...tracks].sort((a, b) => b.balance - a.balance || a.id - b.id)
  return (
    <>
      <h1>Tagesgeld</h1>
      <dl className="sum">
        <div><dd>{one ? <Edit kind="euro" value={one.balance} label="Balance" dated={today} save={(value, date) => edit('savings.balance', { track: one.id, value, date })} /> : eur(s.balance)}</dd><dt>Value today</dt></div>
        <div><dd>{eur(paid)}</dd><dt>Paid in</dt></div>
        <div><dd>{signed(interest)}</dd><dt>Interest ({eur(s.interestThisYear)} in {today.slice(0, 4)})</dt></div>
        <div><dd>{saver ? <Edit kind="euro" value={saver.plan.cents} label={`Sparplan a month at ${trackName(saver)}`} save={(amount) => edit('savings.plan', { track: saver.id, amount })} /> : eur(plan, 0)}</dd>
          <dt>Sparplan a month{!saver && <> <button type="button" className="link" onClick={() => document.querySelector('.tracks')?.scrollIntoView({ block: 'start' })}>Change</button></>}</dt></div>
      </dl>
      {tracks.map((t) => <Notice key={t.id} track={t} />)}
      <PeriodBar />
      <section className="panel">
        <header><h2>Balance</h2>{one ? <span className="small soft">Calculated interest is before tax, credited monthly</span>
          : <div className="legend">{tracks.map((t) => <span key={t.id}><i className="block-key" style={{ background: color(t) }} />{trackName(t)}</span>)}</div>}</header>
        {history.length > 1 ? <>
          {one ? <LineChart dates={history.map((h) => h.date)} series={[{ name: 'Balance', color: 'var(--ink)', values: history.map((h) => h.balance), filled: true }]}
            marks={one.phases.filter((p, i, all) => p.from <= history.at(-1)!.date && !(all[i + 1] && all[i + 1].from <= history[0].date)).map((p) => ({ date: p.from, label: `${p.bank} ${dec(p.rate)} %` }))} />
            : <StackChart dates={history.map((h) => h.date)} layers={tracks.map((t, i) => ({ name: trackName(t), color: color(t), values: history.map((h) => h.parts[i]) }))} />}
          <p className="small soft foot">{period.title}: {signed(change)} with interest.{!one && ' Calculated interest is before tax, credited monthly.'}{s.accrued > 0 && ` Earned, but not paid out yet: ${eur(s.accrued)}.`}</p>
        </> : <NoData title={period.title} soon={s.history.length < 2} />}
      </section>
      <section className="panel tracks">
        <header><h2>Banks and rates</h2><button type="button" className="btn alt" aria-expanded={form === 'bank'} onClick={() => toggle('bank')}>Add another account</button></header>
        {form === 'bank' && bankForm(null)}
        {sorted.map((t) => <TrackBlock key={t.id} track={t} color={one ? null : color(t)} open={form === t.id} toggle={() => toggle(t.id)}>{bankForm(t)}</TrackBlock>)}
      </section>
      <section className="panel">
        <header><h2>Movements</h2><button type="button" className="btn alt" aria-expanded={form === 'move'} onClick={() => toggle('move')}>Add a movement</button></header>
        {form === 'move' && (
          <LineForm action="Add" submit={(f) => {
            const track = one ? one.id : Number(f.text('track')), amount = f.number('amount', 'The amount'), date = f.text('date'), kind = f.text('kind')
            return close(kind === 'set' ? edit('savings.balance', { track, value: amount, date }) : edit('move.add', { track, kind, amount, date, note: f.text('note') }))
          }}>
            {!one && <Field label="Account"><select name="track">{sorted.map((t) => <option key={t.id} value={t.id}>{trackName(t)}</option>)}</select></Field>}
            <Field label="Type"><select name="kind"><option value="in">Deposit</option><option value="out">Withdrawal</option><option value="set">Balance on that day</option></select></Field>
            <Field label="Amount (€)"><input name="amount" inputMode="decimal" placeholder="500,00" required autoFocus /></Field>
            <Field label="Date"><input name="date" type="date" defaultValue={today} max={today} required /></Field>
            <Field label="Note (optional)"><input name="note" maxLength={60} /></Field>
          </LineForm>
        )}
        <p className="small soft tip-line">{s.linked ? `Lines marked “from your statement” are real bookings. If one is wrong, change it or do not count it; your statement stays as it is. The Sparplan is only assumed for days your statements do not cover yet.${s.tooOld ? ` ${plural(s.tooOld, 'transfer')} from before the first entry here ${s.tooOld > 1 ? 'are' : 'is'} left out.` : ''}` : <>Your statements can fill this in: on the overview, open <a className="link" href="#overview">Between your accounts</a> and choose the Tagesgeld account.</>}</p>
        {s.replaced > 0 && <p className="small soft tip-line">{plural(s.replaced, 'entry', 'entries')} by hand {s.replaced > 1 ? 'are' : 'is'} not shown, because your statements cover {s.replaced > 1 ? 'those days' : 'that day'}.</p>}
        <div className="scroll"><table className="list stacked"><tbody>
          {(all ? log : log.slice(0, 10)).map((l, i) => <LogLine key={l.id ? `m${l.id}` : l.line ?? `${l.track}${l.date}${l.kind}${i}`} line={l} account={!one && !l.note.endsWith(nameOf(l.track)) ? nameOf(l.track) : null} />)}
        </tbody></table></div>
        {!log.length && <p className="soft">No movements in {period.title}.</p>}
        {log.length > 10 && <button type="button" className="link more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${log.length}`}</button>}
        <Outside count={s.log.length - log.length} what="movement" />
      </section>
    </>
  )
}

/** One movement. Everything but calculated interest and Sparplan can be changed. */
function LogLine({ line: l, account }: { line: SavingsLine; account: string | null }) {
  const { edit } = useApp()
  const read = l.line != null, own = l.id != null, what = `${l.note} of ${nice(l.date)}`
  const save = (field: string) => (value: unknown) => (read ? edit('line.set', { line: l.line, field, value }) : edit('move.set', { id: l.id, field, value }))
  const act = (field: string, value?: boolean) => () => void edit('line.set', { line: l.line, field, value })
  const fixed = (!read && !own) || !!l.skipped
  return (
    <tr className={l.skipped ? 'off' : undefined}>
      <td>{fixed ? nice(l.date) : <Edit kind="date" value={l.date} label={`Date of ${l.note}`} save={save('date')} />}</td>
      <td className="wrap">{l.note}{l.total != null && <> to <Edit kind="euro" value={l.total} label="Balance on that day" save={save('cents')} /></>}
        {l.kind === 'interest' && <span className="est"> calculated</span>}{read && <span className="soft small"> from your statement{l.edited && ', changed by you'}</span>}
        {l.skipped && <span className="small block why">{l.skipped === 'you' ? 'Not counted' : 'Not counted, because this account did not have that much. If another account sent it, choose that one under “Between your accounts” on the overview.'}</span>}
        {account && <span className="small soft block">{account}</span>}</td>
      <td className="num">{fixed || l.kind === 'set' ? <span className={l.skipped ? 'struck' : undefined}>{signed(l.cents)}</span> : <>{l.cents < 0 ? '−' : '+'}<Edit kind="euro" value={Math.abs(l.cents)} label={what} save={save('cents')} /></>}</td>
      <td className="num">{own && <button type="button" className="link" aria-label={`Remove ${what}`} onClick={() => void edit('move.remove', { id: l.id })}>Remove</button>}
        {read && <span className="line-acts">{l.edited && !l.skipped && <button type="button" className="link" aria-label={`Reset ${what}`} onClick={act('reset')}>Reset</button>}
          {l.skipped ? <button type="button" className="link" aria-label={`Count ${what}`} onClick={act('skip', false)}>Count it</button> : <button type="button" className="link" aria-label={`Do not count ${what}`} onClick={act('skip', true)}>Don’t count</button>}</span>}</td>
    </tr>
  )
}

/** A balance below zero, a rate that ends soon, or a bank that comes next */
function Notice({ track: t }: { track: Track }) {
  const { state: { today } } = useApp()
  const next = t.phases.find((p) => p.from > today), now = t.current, left = now?.until ? daysBetween(today, now.until) : null
  if (t.balance < 0) return <div className="info">{trackName(t)} is below zero. Look under Movements for one that is wrong or missing: you can change it, not count it, or enter the balance of any day.</div>
  if (next) return <div className="info">{trackName(t)} moves to <b>{next.bank}</b> at {dec(next.rate)} % on {nice(next.from)}.</div>
  if (left == null || left >= 60 || !t.balance) return null
  return left < 0 ? <div className="info">Your rate at {now!.bank} ended on <b>{nice(now!.until!)}</b>. Enter the new rate, or switch the bank.</div>
    : <div className="info">Your {dec(now!.rate)} % at {now!.bank} ends on <b>{nice(now!.until!)}</b>, {left === 0 ? 'today' : `in ${plural(left, 'day')}`}.</div>
}

/** One account, or the banks one after the other that the same money was at */
function TrackBlock({ track: t, color, open, toggle, children }: { track: Track; color: string | null; open: boolean; toggle: () => void; children: ReactNode }) {
  const { state: { savings: { tracks }, wealth, today }, edit } = useApp()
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
        <b className="num"><Edit kind="euro" value={t.balance} label={`Balance at ${trackName(t)}`} dated={today} save={(value, date) => edit('savings.balance', { track: t.id, value, date })} /></b>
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
