import { useState } from 'react'
import type { Etf, Trade } from '../shared/types.ts'
import { LineChart } from './charts.tsx'
import { Confirm, Edit, Field, LineForm } from './controls.tsx'
import { dec, eur, nice, percent, signed, sum } from './format.ts'
import { useApp, useNarrow } from './hooks.ts'
import { beforeStart, NoData, Outside, PeriodBar, usePeriod, within } from './period.tsx'

const KIND: Record<Trade['kind'], string> = { opening: 'Shares you had', buy: 'Bought', sell: 'Sold', plan: 'Sparplan', correction: 'Correction', moved: 'Moved' }
const worth = (e: Etf) => Math.round(e.shares * (e.price ?? 0) * 100)
const Gain = ({ value, paid }: { value: number; paid: number }) => <>{signed(value - paid)}{paid > 0 && <span className="small soft block">{percent((value / paid - 1) * 100)}</span>}</>

export function PortfolioView() {
  const { state: { portfolio, wealth, savings, today }, send, edit } = useApp()
  const period = usePeriod()
  const { trades, history } = portfolio, listed = trades.filter((t) => period.has(t.date)), shown = within(history, period)
  const then = beforeStart(history, period.start) ?? { value: 0, paid: 0 }, last = shown.at(-1)
  const paidIn = last ? last.paid - then.paid : 0, gained = last ? last.value - then.value - paidIn : 0
  const there = (e: Etf) => e.shares > 0.0005 || e.planCents > 0 || !trades.some((t) => t.etf === e.id)
  const etfs = portfolio.etfs.filter(there), sold = portfolio.etfs.filter((e) => !there(e))
  const narrow = useNarrow()
  const [form, setForm] = useState<'etf' | 'trade' | null>(null)
  const [all, setAll] = useState(false)
  const value = sum(etfs, worth), paid = sum(etfs, (e) => e.paidCents), plan = sum(etfs, (e) => e.planCents)
  const set = (e: Etf, field: string) => (v: unknown, date?: string) => edit('etf.set', { id: e.id, field, value: v, date })
  const close = async (work: Promise<string | null>) => { const problem = await work; if (!problem) setForm(null); return problem }

  const addForm = (
    <LineForm action="Add" hint="If the Sparplan date is in the past, every purchase since then is estimated from that day’s price. Then leave out the shares it bought."
      submit={(f) => close(send('POST', '/etf', { isin: f.text('isin'), shares: f.optional('shares', 'Shares') ?? 0, paid: f.optional('paid', 'Paid for them') ?? undefined, plan: f.optional('plan', 'The Sparplan') ?? 0, since: f.text('since') }))}>
      <Field label="ISIN or ticker"><input name="isin" placeholder="IE00BK5BQT80" required autoFocus={etfs.length > 0} autoCapitalize="characters" /></Field>
      <Field label="Shares you own"><input name="shares" inputMode="decimal" placeholder="12,5" /></Field>
      <Field label="Paid for them (€)"><input name="paid" inputMode="decimal" placeholder="1.500" /></Field>
      <Field label="Sparplan a month (€)"><input name="plan" inputMode="decimal" placeholder="200" /></Field>
      <Field label="Sparplan since"><input name="since" type="date" defaultValue={today} required /></Field>
    </LineForm>
  )
  if (!portfolio.etfs.length) {
    return (
      <>
        <h1>Portfolio</h1>
        <section className="panel empty">
          <h2>Add your first ETF or share</h2>
          <p>Enter it once. Its value then follows the market price, and your Sparplan buys shares by itself every month. Or add your bank’s depot documents (Wertpapierabrechnung, Depotauszug) under <a className="link" href="#statements">Statements</a>, and the app fills this in.</p>
          {addForm}
        </section>
      </>
    )
  }

  const banks = [...new Set([...wealth.accounts.map((a) => a.bank), ...savings.tracks.flatMap((t) => t.phases.map((p) => p.bank))])]
  const cells = (e: Etf) => ({
    shares: <><Edit kind="number" digits={3} value={e.shares} label={`Shares of ${e.name}`} dated={today} save={set(e, 'shares')} />{e.estimated > 0.00005 && <span className="est block">{dec(e.estimated, 3)} estimated</span>}</>,
    price: <><Edit kind="euro" value={e.price == null ? null : Math.round(e.price * 100)} label={`Price of ${e.name}`} save={set(e, 'price')} />{e.priceDate && <span className="small soft block">{e.manualPrice ? 'entered by you' : e.priceDate === today ? 'today' : nice(e.priceDate)}</span>}</>,
    value: <b>{e.price == null ? '–' : eur(worth(e))}</b>,
    paid: <Edit kind="euro" value={e.paidCents} label={`Paid in for ${e.name}`} dated={today} save={set(e, 'paid')} />,
    gain: e.price == null ? '–' : <Gain value={worth(e)} paid={e.paidCents} />,
    plan: <Edit kind="euro" value={e.planCents} label={`Sparplan for ${e.name}`} save={set(e, 'plan')} />,
    day: <><Edit kind="day" value={e.planDay} label={`Sparplan day for ${e.name}`} save={set(e, 'day')} />{e.planCents > 0 && <span className="small soft block">next {nice(e.planNext)}</span>}</>,
  })
  const labels = { shares: 'Shares', price: 'Price', value: 'Value', paid: 'Paid in', gain: 'Gain', plan: 'Sparplan', day: 'On day' } as const
  const keys = Object.keys(labels) as (keyof typeof labels)[]
  const title = (e: Etf) => <><b className="block"><Edit kind="text" value={e.name} label="Name" save={set(e, 'name')} /></b><span className="small soft">{e.isin}{e.isin !== e.symbol && `, ${e.symbol}`}</span></>
  const remove = (e: Etf) => <Confirm sure="Remove it with all purchases" label={`Remove ${e.name}`} onConfirm={() => void edit('etf.remove', { id: e.id })}>Remove</Confirm>

  return (
    <>
      <h1>Portfolio</h1>
      <p className="held">Held at <Edit kind="text" value={portfolio.bank} optional empty="Add the bank" label="Bank of your portfolio" suggest={banks} save={(value) => edit('portfolio.bank', { value })} /></p>
      <dl className="sum">
        <div><dd>{eur(value)}</dd><dt>Value today</dt></div>
        <div><dd>{eur(paid)}</dd><dt>Paid in</dt></div>
        <div><dd>{signed(value - paid)}</dd><dt>{value >= paid ? 'Gain' : 'Loss'}{paid > 0 && ` (${percent((value / paid - 1) * 100)})`}</dt></div>
        <div><dd>{eur(plan, 0)}</dd><dt>Sparplan a month</dt></div>
      </dl>
      <PeriodBar />
      <section className="panel">
        <header><h2>Balance</h2><div className="legend"><span><i style={{ background: 'var(--ink)' }} />Value</span><span><i style={{ background: 'var(--c4)' }} />Paid in</span></div></header>
        {shown.length > 1 ? <>
          <LineChart dates={shown.map((h) => h.date)} series={[{ name: 'Value', color: 'var(--ink)', values: shown.map((h) => h.value), filled: true }, { name: 'Paid in', color: 'var(--c4)', values: shown.map((h) => h.paid) }]} />
          <p className="small soft foot">{period.title}: {signed(paidIn)} paid in, {signed(gained)} from prices.</p>
        </> : history.length > 1 ? <NoData title={period.title} soon={false} />
          : <p className="soft">{trades.length ? 'So far everything here is from today, so the chart starts tomorrow. To see earlier days, click the date under Purchases and enter when you bought.' : 'The chart starts with your first purchase.'}</p>}
      </section>
      <section className="panel">
        <header><h2>What you own</h2><button type="button" className="btn alt" aria-expanded={form === 'etf'} onClick={() => setForm(form === 'etf' ? null : 'etf')}>Add an ETF or share</button></header>
        {form === 'etf' && addForm}
        <p className="small soft tip-line">Click any underlined number to change it. Shares and paid in can also be corrected for an earlier day.</p>
        {narrow ? etfs.map((e) => {
          const c = cells(e)
          return <div key={e.id} className="holding">{title(e)}<dl>{keys.map((k) => <div key={k}><dt>{labels[k]}</dt><dd>{c[k]}</dd></div>)}</dl>{remove(e)}</div>
        }) : (
          <div className="scroll"><table className="list"><thead><tr><th>Name</th>{keys.map((k) => <th key={k} className="num">{labels[k]}</th>)}<th /></tr></thead>
            <tbody>{etfs.map((e) => { const c = cells(e); return <tr key={e.id}><td className="wrap etf">{title(e)}</td>{keys.map((k) => <td key={k} className="num">{c[k]}</td>)}<td className="num">{remove(e)}</td></tr> })}</tbody></table></div>
        )}
        {!etfs.length && <p className="soft">You have sold everything you had.</p>}
        {sold.length > 0 && <details className="sold"><summary className="link">{sold.length} sold completely</summary><table className="list"><tbody>{sold.map((e) => <tr key={e.id}><td className="wrap etf">{title(e)}</td><td className="num">{remove(e)}</td></tr>)}</tbody></table></details>}
      </section>
      <section className="panel">
        <header><h2>Purchases</h2><button type="button" className="btn alt" aria-expanded={form === 'trade'} onClick={() => setForm(form === 'trade' ? null : 'trade')}>Add a purchase or sale</button></header>
        {form === 'trade' && (
          <LineForm action="Add" hint="Without an amount, the price of that day is used. A sale takes out the average price you paid."
            submit={(f) => close(edit('trade.add', { kind: f.text('kind'), etf: Number(f.text('etf')), date: f.text('date'), shares: f.number('shares', 'Shares'), amount: f.optional('amount', 'The amount') }))}>
            <Field label="Type"><select name="kind"><option value="buy">Purchase</option><option value="sell">Sale</option></select></Field>
            <Field label="ETF or share"><select name="etf">{portfolio.etfs.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field>
            <Field label="Date"><input name="date" type="date" defaultValue={today} max={today} required /></Field>
            <Field label="Shares"><input name="shares" inputMode="decimal" placeholder="2,5" required /></Field>
            <Field label="Amount paid (€)"><input name="amount" inputMode="decimal" placeholder="optional" /></Field>
          </LineForm>
        )}
        <div className="scroll"><table className="list stacked"><thead><tr><th>Date</th><th>What</th><th className="num">Shares</th><th className="num">Amount</th><th /></tr></thead><tbody>
          {(all ? listed : listed.slice(0, 8)).map((t) => {
            const name = portfolio.etfs.find((e) => e.id === t.etf)?.name, change = (field: string) => (v: unknown) => edit('trade.set', { id: t.id, field, value: v }), read = t.source != null, fixed = t.kind === 'correction' || read || !!t.adjusted
            return (
              <tr key={t.id}>
                <td>{read ? nice(t.date) : <Edit kind="date" value={t.date} label="Date" save={change('date')} />}</td>
                <td className="wrap">{KIND[t.kind]}{read && <span className="small soft"> from {t.source}</span>}{t.adjusted && <span className="small soft"> not explained by your documents</span>}<span className="small soft block">{name}</span></td>
                <td className="num">{fixed ? dec(t.shares, 3, 4) : <Edit kind="number" digits={3} value={Math.abs(t.shares)} label="Shares" save={change('shares')} />}{t.estimated && <span className="est block">estimated</span>}</td>
                <td className="num">{fixed ? eur(t.cents) : <Edit kind="euro" value={Math.abs(t.cents)} label="Amount" save={change('cents')} />}</td>
                <td className="num">{!read && <button type="button" className="link" aria-label={`Remove entry of ${nice(t.date)}`} onClick={() => void edit('trade.remove', { id: t.id })}>Remove</button>}</td>
              </tr>
            )
          })}
        </tbody></table></div>
        {!listed.length && <p className="soft">No purchases in {period.title}.</p>}
        {listed.length > 8 && <button type="button" className="link more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${listed.length}`}</button>}
        <Outside count={trades.length - listed.length} what="purchase" />
        <p className="small soft hint">Estimated shares come from the Sparplan amount and that day’s price. Click the number and enter what your bank shows to settle it. Or add the Wertpapierabrechnung under Statements: it replaces the estimate.</p>
      </section>
    </>
  )
}
