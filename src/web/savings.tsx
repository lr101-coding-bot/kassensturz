import { useState } from 'react'
import { daysBetween } from '../shared/dates.ts'
import { LineChart } from './charts.tsx'
import { Edit, Field, LineForm } from './controls.tsx'
import { dec, eur, nice, plural, signed } from './format.ts'
import { useApp } from './hooks.ts'

export function SavingsView() {
  const { state: { savings: s, today }, edit } = useApp()
  const [form, setForm] = useState<'bank' | 'move' | null>(null)
  const [all, setAll] = useState(false)
  const now = s.current, next = s.phases.find((p) => p.from > today)
  const close = async (work: Promise<string | null>) => { const problem = await work; if (!problem) setForm(null); return problem }
  const toggle = (f: 'bank' | 'move') => setForm(form === f ? null : f)
  const setPhase = (id: number, field: string) => (value: unknown) => edit('phase.set', { id, field, value })

  const bankForm = (
    <LineForm action="Save" hint={now ? `Interest earned until then stays with ${now.bank}.` : undefined}
      submit={(f) => close(edit('phase.add', { bank: f.text('bank'), rate: f.number('rate', 'The rate'), from: f.text('from'), until: f.text('until') || null }))}>
      <Field label="Bank"><input name="bank" defaultValue={now?.bank} placeholder="VW Bank" maxLength={40} required autoFocus={!!now} /></Field>
      <Field label="Rate (% a year)"><input name="rate" inputMode="decimal" placeholder="2,75" required /></Field>
      <Field label="From"><input name="from" type="date" defaultValue={today} required /></Field>
      <Field label="Rate ends (optional)"><input name="until" type="date" /></Field>
    </LineForm>
  )
  if (!s.phases.length) {
    return (
      <>
        <h1>Tagesgeld</h1>
        <section className="panel empty">
          <h2>Where is your Tagesgeld now?</h2>
          <p>Enter the bank and its rate. Next you add your balance, and from then on interest and Sparplan are calculated for you.</p>
          {bankForm}
        </section>
      </>
    )
  }
  const left = now?.until ? daysBetween(today, now.until) : null
  return (
    <>
      <h1>Tagesgeld</h1>
      <dl className="sum">
        <div><dd><Edit kind="euro" value={s.balance} label="Balance" save={(value) => edit('savings.balance', { value })} /></dd><dt>Balance{now && `, ${now.bank}`}</dt></div>
        {now && <div><dd><Edit kind="percent" value={now.rate} label="Interest rate" save={setPhase(now.id, 'rate')} /></dd><dt>Interest a year</dt></div>}
        <div><dd>{eur(s.interestThisYear)}</dd><dt>Interest in {today.slice(0, 4)}</dt></div>
        <div><dd>{eur(s.accrued)}</dd><dt>Earned, not paid out yet</dt></div>
      </dl>
      {next ? <div className="info">Moves to <b>{next.bank}</b> at {dec(next.rate)} % on {nice(next.from)}.</div>
        : left != null && left < 0 ? <div className="info">Your rate at {now!.bank} ended on <b>{nice(now!.until!)}</b>. Enter the new rate, or switch the bank.</div>
          : left != null && left < 60 && <div className="info">Your {dec(now!.rate)} % at {now!.bank} ends on <b>{nice(now!.until!)}</b>, {left === 0 ? 'today' : `in ${plural(left, 'day')}`}.</div>}
      <section className="panel">
        <header><h2>Balance</h2><span className="small soft">Interest before tax, credited monthly</span></header>
        {s.history.length > 1 && <LineChart dates={s.history.map((h) => h.date)} series={[{ name: 'Balance', color: 'var(--ink)', values: s.history.map((h) => h.balance), filled: true }]}
          marks={s.phases.filter((p) => p.from <= today).map((p) => ({ date: p.from, label: `${p.bank} ${dec(p.rate)} %` }))} />}
      </section>
      <section className="panel">
        <header><h2>Banks and rates</h2><button type="button" className="btn alt" aria-expanded={form === 'bank'} onClick={() => toggle('bank')}>Switch bank or rate</button></header>
        {form === 'bank' && bankForm}
        <div className="scroll"><table className="list"><thead><tr><th>Bank</th><th className="num">Rate</th><th>From</th><th>Rate ends</th><th /></tr></thead><tbody>
          {[...s.phases].reverse().map((p) => (
            <tr key={p.id}>
              <td><Edit kind="text" value={p.bank} label="Bank" save={setPhase(p.id, 'bank')} />{p === now && <span className="small soft block">now</span>}</td>
              <td className="num"><Edit kind="percent" value={p.rate} label={`Rate at ${p.bank}`} save={setPhase(p.id, 'rate')} /></td>
              <td><Edit kind="date" value={p.from} label={`Start at ${p.bank}`} save={setPhase(p.id, 'from')} /></td>
              <td><Edit kind="date" value={p.until} optional empty="Add date" label={`End of the rate at ${p.bank}`} save={setPhase(p.id, 'until')} /></td>
              <td className="num"><button type="button" className="link" aria-label={`Remove ${p.bank}`} onClick={() => void edit('phase.remove', { id: p.id })}>Remove</button></td>
            </tr>
          ))}
        </tbody></table></div>
        <p className="small soft hint">Changing a number here corrects the past. For a new rate from today on, use “Switch bank or rate”.</p>
      </section>
      <section className="panel">
        <header><h2>Movements</h2><button type="button" className="btn alt" aria-expanded={form === 'move'} onClick={() => toggle('move')}>Add a movement</button></header>
        {form === 'move' && (
          <LineForm action="Add" submit={(f) => close(edit('move.add', { kind: f.text('kind'), amount: f.number('amount', 'The amount'), date: f.text('date'), note: f.text('note') }))}>
            <Field label="Type"><select name="kind"><option value="in">Deposit</option><option value="out">Withdrawal</option></select></Field>
            <Field label="Amount (€)"><input name="amount" inputMode="decimal" placeholder="500,00" required autoFocus /></Field>
            <Field label="Date"><input name="date" type="date" defaultValue={today} max={today} required /></Field>
            <Field label="Note (optional)"><input name="note" maxLength={60} /></Field>
          </LineForm>
        )}
        <p className="plan"><b>Sparplan</b> <Edit kind="euro" value={s.plan.cents} label="Sparplan a month" save={(amount) => edit('savings.plan', { amount })} /> on day <Edit kind="day" value={s.plan.day} label="Sparplan day" save={(day) => edit('savings.plan', { day })} /> of each month{s.plan.cents > 0 && <span className="soft">, next on {nice(s.plan.next)}</span>}</p>
        <p className="small soft tip-line">{s.linked ? `Deposits marked “from your statement” are real transfers. The Sparplan is only assumed for days your statements do not cover yet.${s.tooOld ? ` ${plural(s.tooOld, 'transfer')} from before the first entry here ${s.tooOld > 1 ? 'are' : 'is'} left out.` : ''}` : <>Your statements can fill this in: on the overview, open <a className="link" href="#overview">Between your accounts</a> and choose Tagesgeld.</>}</p>
        <div className="scroll"><table className="list stacked"><tbody>
          {(all ? s.log : s.log.slice(0, 10)).map((l, i) => (
            <tr key={l.id ?? `${l.date}${l.kind}${i}`}>
              <td>{l.kind === 'move' ? <Edit kind="date" value={l.date} label="Date" save={(value) => edit('move.set', { id: l.id, field: 'date', value })} /> : nice(l.date)}</td>
              <td className="wrap">{l.note}{l.kind === 'interest' && <span className="est"> calculated</span>}{l.kind === 'transfer' && <span className="soft small"> from your statement</span>}</td>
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
