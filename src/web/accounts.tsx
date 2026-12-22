import { useState } from 'react'
import type { Account, AccountKind } from '../shared/types.ts'
import { LineChart, StackChart, type Layer } from './charts.tsx'
import { Confirm, Edit } from './controls.tsx'
import { accountName, COLORS, eur, iban, nice, plural, signed, sum } from './format.ts'
import { useApp } from './hooks.ts'
import { IncomePanel } from './income.tsx'
import { fullMonths } from './months.ts'
import { beforeStart, NoData, Outside, PeriodBar, usePeriod, within } from './period.tsx'

const KINDS: [AccountKind, string][] = [['bank', 'Bank account'], ['savings', 'Tagesgeld'], ['none', 'Not in total']]
const now = (a: Account) => (a.balance == null ? null : a.balance + a.since)
/** The last day that a statement or the user says what is on it */
export const knownOn = (a: Account) => [a.asOf, ...a.corrections.filter((c) => c.used).map((c) => c.date)].sort().at(-1)!

export function AccountsView() {
  const { state: { wealth, spending, today }, send, edit } = useApp()
  const period = usePeriod()
  const [all, setAll] = useState(false)
  const { accounts, history } = wealth
  if (!accounts.length) {
    return (
      <>
        <h1>Bank accounts</h1>
        <section className="panel empty">
          <h2>Add your first bank statement</h2>
          <p>Every account found in your statements is listed here with its balance. Add them under <a className="link" href="#statements">Statements</a>.</p>
        </section>
      </>
    )
  }
  // The parts of the history are in this order.
  const counted = accounts.filter((a) => a.kind === 'bank' && a.balance != null), total = sum(counted, (a) => now(a)!)
  const color = (a: Account) => COLORS[counted.indexOf(a) % COLORS.length]
  const rank = (a: Account) => (counted.includes(a) ? 0 : a.kind === 'bank' ? 1 : a.kind === 'savings' ? 2 : 3)
  const sorted = [...accounts].sort((a, b) => rank(a) - rank(b) || (now(b) ?? 0) - (now(a) ?? 0))

  const months = new Set(fullMonths(spending.everyday))
  const shown = counted.length ? within(history, period) : []
  const since = (start: string) => (history.at(-1)?.accounts ?? 0) - (beforeStart(history, start) ?? history[0])?.accounts
  const change = shown.length ? shown.at(-1)!.accounts - (beforeStart(history, period.start) ?? shown[0]).accounts : 0
  const layers: Layer[] = counted.map((a, i) => ({ name: accountName(a, accounts), color: color(a), values: shown.map((h) => h.parts[i]) }))
  const moving = shown.map((h) => h.accounts - sum(h.parts, (p) => p))
  if (moving.some((v) => v > 0)) layers.push({ name: 'On its way', color: 'var(--c0)', values: moving })

  const corrections = accounts.filter((a) => a.kind !== 'savings').flatMap((a) => a.corrections.map((c) => ({ ...c, account: a }))).sort((a, b) => (a.date < b.date ? 1 : -1))
  const listed = corrections.filter((c) => period.has(c.date))
  const save = (a: Account, day?: string) => (value: unknown, date?: string) => edit('account.balance', { account: a.id, value, date: day ?? date })

  return (
    <>
      <h1>Bank accounts</h1>
      <dl className="sum">
        <div><dd>{eur(total)}</dd><dt>Value today</dt></div>
        {counted.length > 0 && <>
          <div><dd>{signed(since(`${today.slice(0, 7)}-01`), 0)}</dd><dt>This month</dt></div>
          <div><dd>{signed(since(`${today.slice(0, 4)}-01-01`), 0)}</dd><dt>This year</dt></div>
        </>}
        {months.size > 0 && <div><dd>{eur(sum(spending.income.filter((f) => months.has(f.date.slice(0, 7))), (f) => f.cents) / months.size, 0)}</dd><dt>Income a month ({months.size === 1 ? 'last full month' : `last ${months.size} months`})</dt></div>}
      </dl>
      <PeriodBar />
      <section className="panel">
        <header><h2>Balance</h2>{layers.length > 1 && <div className="legend">{layers.map((l) => <span key={l.name}><i className="block-key" style={{ background: l.color }} />{l.name}</span>)}</div>}</header>
        {shown.length > 1 ? <>
          {layers.length > 1 ? <StackChart dates={shown.map((h) => h.date)} layers={layers} />
            : <LineChart dates={shown.map((h) => h.date)} series={[{ ...layers[0], color: 'var(--ink)', filled: true }]} />}
          <p className="small soft foot">{period.title}: {signed(change)}.</p>
        </> : counted.length ? <NoData title={period.title} soon={history.length < 2} />
          : <p className="soft">None of your bank accounts has a balance yet. Enter one below, and the chart is worked out from its bookings.</p>}
      </section>
      <IncomePanel />
      <section className="panel">
        <header><h2>Your accounts</h2></header>
        <p className="small soft tip-line">Click a balance to change it, for today or an earlier day. Later bookings are added to it, and the next statement with a balance takes over.</p>
        <table className="list accounts"><tbody>{sorted.map((a) => {
          const name = `${a.bank}${a.iban ? ` ${iban(a.iban)}` : ''}`, known = knownOn(a)
          return (
            <tr key={a.id}>
              <td className="wrap"><b>{counted.includes(a) && counted.length > 1 && <i className="dot" style={{ background: color(a) }} />}{a.bank}</b>
                <span className="small soft block">{a.iban && a.iban !== 'DEMO' ? `${iban(a.iban)}. ` : ''}{a.kind !== 'savings' && known > a.asOf ? `Entered by you on ${nice(known)}` : `Statements up to ${nice(a.asOf)}`}{a.since !== 0 && `, then ${signed(a.since)} moved ${a.since > 0 ? 'here' : 'away'}`}</span></td>
              <td><select className="small-select" aria-label={`What is ${name}?`} value={a.kind} onChange={(e) => void edit('account.kind', { account: a.id, kind: e.target.value })}>
                {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select></td>
              <td className="num">{a.kind === 'savings' ? <a className="link" href="#tagesgeld">See Tagesgeld</a> : <b><Edit kind="euro" value={now(a)} empty="Add balance" label={`Balance of ${name}`} dated={today} save={save(a)} /></b>}</td>
              <td className="num"><Confirm sure={`Remove with ${plural(a.files, 'statement')}`} label={`Remove ${name}`} onConfirm={() => void send('DELETE', `/accounts/${encodeURIComponent(a.id)}`)}>Remove</Confirm></td>
            </tr>
          )
        })}</tbody></table>
        <p className="small soft hint">Removing an account takes out all its statements and bookings. Its files stay in Nextcloud and are listed under “Excluded” in <a className="link" href="#statements">Statements</a>, where you can bring them back.</p>
      </section>
      {corrections.length > 0 && (
        <section className="panel">
          <header><h2>Balances you entered</h2></header>
          <table className="list stacked"><tbody>{(all ? listed : listed.slice(0, 8)).map((c) => {
            const name = accountName(c.account, accounts), what = `Balance of ${name} on ${nice(c.date)}`
            return (
              <tr key={`${c.account.id}${c.date}`} className={c.used ? undefined : 'off'}>
                <td>{nice(c.date)}</td>
                <td className="wrap">{name}{!c.used && <span className="small block why">Not used, because a statement covers this day.</span>}</td>
                <td className="num">{c.used ? <Edit kind="euro" value={c.cents} label={what} save={save(c.account, c.date)} /> : <span className="struck">{eur(c.cents)}</span>}</td>
                <td className="num"><button type="button" className="link" aria-label={`Remove ${what}`} onClick={() => void edit('account.uncorrect', { account: c.account.id, date: c.date })}>Remove</button></td>
              </tr>
            )
          })}</tbody></table>
          {listed.length > 8 && <button type="button" className="link more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${listed.length}`}</button>}
          <Outside count={corrections.length - listed.length} what="balance" />
        </section>
      )}
    </>
  )
}
