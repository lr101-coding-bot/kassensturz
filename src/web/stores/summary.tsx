import { dec, eur, sum } from '../format.ts'
import type { Row } from './period.ts'

const R = 100
const point = (turn: number) => `${(R * Math.sin(turn * 2 * Math.PI)).toFixed(2)} ${(-R * Math.cos(turn * 2 * Math.PI)).toFixed(2)}`

/** How the period's spending splits into categories. A category with more refunds than purchases has no slice. */
export function CategoryPanel({ groups, bills, withBills, setWithBills, onPick }: { groups: Row[]; bills: number; withBills: boolean; setWithBills: (on: boolean) => void; onPick: (name: string) => void }) {
  const list = groups.filter((g) => g.cents > 0).sort((a, b) => b.cents - a.cents), all = sum(list, (g) => g.cents)
  const share = (g: Row) => { const p = (g.cents / all) * 100; return `${p < 1 ? '<\u00a01' : dec(p, 0)}\u00a0%` }
  let turn = 0
  const slices = list.map((g) => { const from = turn; turn += g.cents / all; return { g, from, to: turn } })
  return (
    <section className="panel by-category">
      <header><h2>By category</h2>{bills > 0 && <label className="check small"><input type="checkbox" checked={withBills} onChange={(e) => setWithBills(e.target.checked)} />Regular bills</label>}</header>
      {list.length ? (
        <div className="pie">
          <svg viewBox="-102 -102 204 204" aria-hidden="true">
            {slices.map(({ g, from, to }) => {
              const shared = { fill: g.color, 'data-tip': `${eur(g.cents)}\n${g.name}, ${share(g)}`, onClick: () => onPick(g.name) }
              return to - from > 0.9999 ? <circle key={g.name} r={R} {...shared} /> : <path key={g.name} d={`M0 0L${point(from)}A${R} ${R} 0 ${to - from > 0.5 ? 1 : 0} 1 ${point(to)}Z`} {...shared} />
            })}
          </svg>
          <ul>{list.map((g) => (
            <li key={g.name}><button type="button" onClick={() => onPick(g.name)}><i style={{ background: g.color }} /><span>{g.name}</span><em>{share(g)}</em><b>{eur(g.cents, 0)}</b></button></li>
          ))}</ul>
        </div>
      ) : <p className="soft">Nothing spent in stores.</p>}
      {bills > 0 && <p className="small soft foot">{withBills ? 'With' : 'Without'} your regular bills ({eur(bills, 0)}).</p>}
    </section>
  )
}
