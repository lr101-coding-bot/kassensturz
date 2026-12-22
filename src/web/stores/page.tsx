import { useEffect, useState } from 'react'
import { dec, eur, MONTHS, nice, plural, sum } from '../format.ts'
import { useApp } from '../hooks.ts'
import { monthIndex, monthKey, range } from './period.ts'
import { categoryColor } from './table.tsx'

export const storeUrl = (name: string) => `#store/${encodeURIComponent(name)}`

/** The store the address names, if any */
export function placeStore(): string | null {
  if (!location.hash.startsWith('#store/')) return null
  try { return decodeURIComponent(location.hash.slice(7)) } catch { return null }
}

/** Everything about one store */
export function StorePage({ name, back }: { name: string; back: () => void }) {
  const { state: { spending }, edit } = useApp()
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState('')
  const [all, setAll] = useState(false)
  const store = spending.stores[name]
  // Undoing a new name, or removing a statement, can take the store away. After a rename the address already
  // names the new store, and must stay.
  useEffect(() => { if (!store && placeStore() === name) location.replace('#overview') }, [store, name])
  if (!store) return null

  const payments = spending.payments.filter((p) => p.store === name).reverse()
  const end = monthIndex(range(spending).last), color = categoryColor(spending.categories.indexOf(store.category ?? ''))
  const months = Array.from({ length: 12 }, (_, i) => {
    const k = end - 11 + i, y = Math.floor(k / 12), m = (k % 12) + 1, key = monthKey(y, m)
    return { key, label: MONTHS[m - 1], y, cents: sum(payments.filter((p) => p.date.startsWith(key)), (p) => p.cents) }
  })
  const max = Math.max(...months.map((m) => m.cents), 1)
  const total = sum(payments, (p) => p.cents), year = range(spending).last.slice(0, 4)
  const thisYear = sum(payments.filter((p) => p.date.startsWith(year)), (p) => p.cents)
  const texts = [...new Set(payments.map((p) => p.text))]
  const apply = async (what: string, body: Record<string, unknown>) => { const problem = await edit(what, body); setError(problem ?? ''); return !problem }
  const rename = async (into: string) => { if (into && into !== name && await apply('store.merge', { store: name, into })) location.replace(storeUrl(into)) }
  return (
    <>
      <button type="button" className="link back" onClick={back}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" /></svg>All stores</button>
      <h1>{name}</h1>
      <dl className="figures">
        <div><dt>{MONTHS[+months[11].key.slice(5) - 1]} {months[11].y}</dt><dd>{eur(months[11].cents)}</dd></div>
        <div><dt>{year}</dt><dd>{eur(thisYear)}</dd></div>
        <div><dt>Lifetime</dt><dd>{eur(total)}</dd></div>
        <div><dt>Each time</dt><dd>{eur(total / Math.max(1, payments.length))}</dd></div>
      </dl>
      <section className="panel">
        <header><h2>Last 12 months</h2><span className="small soft">in €</span></header>
        <div className="strip">{months.map((m) => <div key={m.key} data-tip={`${eur(m.cents)}\n${m.label} ${m.y}`}>{m.cents > 0 ? dec(m.cents / 100, 0) : ''}<i style={{ height: Math.round((Math.max(0, m.cents) / max) * 140), background: color }} />{m.label}</div>)}</div>
      </section>
      <div className="two">
        <section className="panel">
          <header><h2>{plural(payments.length, 'payment')}</h2></header>
          <table className="list"><tbody>{(all ? payments : payments.slice(0, 12)).map((p, i) => <tr key={i}><td>{nice(p.date)}</td><td className="wrap raw">{p.text}</td><td className="num">{p.cents < 0 ? `${eur(-p.cents)} back` : eur(p.cents)}</td></tr>)}</tbody></table>
          {payments.length > 12 && <button type="button" className="link more" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${payments.length}`}</button>}
        </section>
        <section className="panel">
          <header><h2>Settings</h2></header>
          <form className="line pair" onSubmit={(e) => { e.preventDefault(); const v = String(new FormData(e.currentTarget).get('category')).trim(); if (v) void apply('store.category', { store: name, category: v }).then((ok) => ok && setAdding(false)) }}>
            {adding ? (
              <><label className="field">Name of the new category<input name="category" maxLength={30} required autoFocus /></label><button className="btn">Create</button></>
            ) : (
              <label className="field wide">Category
                <select value={store.category ?? ''} onChange={(e) => (e.target.value === '+' ? setAdding(true) : void apply('store.category', { store: name, category: e.target.value }))}>
                  {!store.category && <option value="">Not sorted yet</option>}
                  {spending.categories.map((c) => <option key={c}>{c}</option>)}
                  <option value="+">New category…</option>
                </select>
              </label>
            )}
          </form>
          <form className="line pair" key={name} onSubmit={(e) => { e.preventDefault(); void rename(String(new FormData(e.currentTarget).get('into')).trim()) }}>
            <label className="field">Store name<input name="into" defaultValue={name} maxLength={60} list="store-names" /></label>
            <button className="btn alt">Rename</button>
            <p className="small soft wide">Use the name of another store to put both together.</p>
            <datalist id="store-names">{Object.keys(spending.stores).filter((s) => s !== name).sort().map((s) => <option key={s} value={s} />)}</datalist>
          </form>
          {error && <p className="err" role="alert">{error}</p>}
          <p className="stack">
            <label className="check"><input type="checkbox" checked={store.regular} onChange={(e) => void apply('store.regular', { store: name, on: e.target.checked })} />Regular bill</label>
            <button type="button" className="link" onClick={() => void apply('store.own', { name, on: true })}>This is my own account</button>
          </p>
          <h3 className="gap">Recognised from</h3>
          <ul className="raw">{texts.slice(0, 6).map((t) => <li key={t}>{t}</li>)}</ul>
          {texts.length > 6 && <p className="small soft">and {plural(texts.length - 6, 'more text')}</p>}
        </section>
      </div>
    </>
  )
}
