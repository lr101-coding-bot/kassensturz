import { daysBetween } from '../shared/dates.ts'
import type { Trade } from '../shared/types.ts'
import type { Db } from './db.ts'

export interface Document { id: number; file: number; type: 'trade' | 'moved' | 'holding'; date: string; isin: string; name: string; shares: number; cents: number | null; price: number | null; ref: string; plan: number; source: string; bank: string }
/** What the entries by hand add up to without documents. A corrected number is saved as the difference to it. */
export interface Own { shares: number; cents: number }
type PriceOn = (date: string) => number

/** Rounding of printed shares */
const TINY = 0.0006

/** Equal entries of two banks are two entries. A file that does not name its bank may be about either. */
function perBank(same: Document[]): Document[][] {
  const banks = [...new Set(same.map((r) => r.bank).filter((b) => b !== 'Depot'))]
  return banks.length < 2 ? [same] : banks.map((b, i) => same.filter((r) => r.bank === b || (!i && r.bank === 'Depot')))
}

/** Entries of all depot documents, each counted once: the same order number, or as many equal ones as the fullest file has. */
export function documents(db: Db): Map<string, Document[]> {
  const rows = db.all<Document>(`SELECT d.*, f.name AS source, f.bank FROM depot_entries d JOIN files f ON f.id = d.file WHERE f.error IS NULL ORDER BY d.date, d.type = 'holding', d.id`)
  const kept = [...Map.groupBy(rows, (r) => `${r.isin}|${r.date}|${r.type}|${r.type === 'holding' ? r.bank : r.shares.toFixed(3)}`).values()].flatMap(perBank).flatMap((same) => {
    if (same[0].type === 'holding') return [same.at(-1)!]
    const numbered = [...new Map(same.filter((r) => r.ref).map((r) => [r.ref, r])).values()]
    const plain = [...Map.groupBy(same.filter((r) => !r.ref), (r) => r.file).values()].sort((a, b) => b.length - a.length)[0] ?? []
    return numbered.length >= plain.length ? numbered : plain
  })
  const order = new Map(rows.map((r, i) => [r.id, i]))
  return Map.groupBy(kept.sort((a, b) => order.get(a.id)! - order.get(b.id)!), (r) => r.isin)
}

/**
 * Joins what the user entered with what documents say, for one security.
 *
 * Documents win over estimates and over the same purchase typed in. A number of shares the user entered ("I have 21,5")
 * keeps holding on its day: documents from before it explain a part of it and add nothing. A Depotauszug works the same
 * way on its own day.
 */
export function combine(manual: Trade[], docs: Document[], etf: number, priceOn: PriceOn): { trades: Trade[]; own: Own } {
  if (!docs.length) return { trades: manual.filter((t) => t.shares || t.cents), own: manual.reduce((s, t) => ({ shares: s.shares + t.shares, cents: s.cents + t.cents }), { shares: 0, cents: 0 }) }
  const replaced = new Map<Trade, Document>(), used = new Set<Document>()
  const take = (rows: Trade[], fits: (t: Trade, d: Document) => boolean) => {
    for (const t of rows) if (!replaced.has(t)) {
      const d = docs.filter((x) => x.type === 'trade' && !used.has(x) && fits(t, x)).sort((a, b) => Math.abs(daysBetween(a.date, t.date)) - Math.abs(daysBetween(b.date, t.date)))[0]
      if (d) { replaced.set(t, d); used.add(d) }
    }
  }
  const apart = (t: Trade, d: Document) => Math.abs(daysBetween(t.date, d.date))
  const plans = manual.filter((t) => t.kind === 'plan'), typed = manual.filter((t) => t.kind === 'buy' || t.kind === 'sell')
  const alike = (a: number, b: number, part: number) => Math.abs(a - b) <= Math.abs(b) * part
  take(typed, (t, d) => apart(t, d) <= 5 && alike(d.shares, t.shares, 0.01))
  take(plans, (t, d) => d.shares > 0 && apart(t, d) <= 6 && alike(d.cents ?? 0, t.cents, 0.5))
  // The day set for the Sparplan may be wrong; its amount rarely is.
  take(plans, (t, d) => d.shares > 0 && apart(t, d) <= 16 && alike(d.cents ?? 0, t.cents, 0.05))

  const steps = [...docs.map((d) => ({ date: d.date, rank: d.type === 'holding' ? 1 : 0, d, t: null })), ...manual.map((t) => ({ date: t.date, rank: 2, d: null, t }))]
    .map((s, i) => ({ ...s, i })).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.rank - b.rank || a.i - b.i))
  const out: Trade[] = []
  /** What is there now, and what it would be from the entries by hand alone */
  let have = 0, paid = 0, own = 0, ownPaid = 0
  const add = (t: Omit<Trade, 'etf' | 'estimated'> & { estimated?: boolean }) => { out.push({ etf, estimated: false, ...t }); have += t.shares; paid += t.cents }
  // With depots at several banks, a document speaks only for its own. `loose` are shares entered by hand, which name no bank.
  // A file that does not name its bank is taken for the first one.
  const banks = [...new Set(docs.map((d) => d.bank).filter((b) => b !== 'Depot'))], several = banks.length > 1, at = new Map<string, number>()
  let loose = 0
  const bankOf = (d: Document) => (d.bank === 'Depot' ? banks[0] : d.bank)
  const there = (d: Document) => at.get(bankOf(d)) ?? 0
  const change = (d: Document, shares: number) => at.set(bankOf(d), there(d) + shares)
  const average = (shares: number) => (have > TINY ? Math.round((paid * shares) / have) : 0)

  for (const { d, t } of steps) {
    if (d?.type === 'holding') {
      let diff = d.shares - (several ? there(d) : have)
      if (several) {
        change(d, diff)
        const known = Math.max(0, Math.min(loose, diff))
        loose -= known
        diff -= known
      }
      if (Math.abs(diff) > TINY) {
        const price = d.cents != null && have <= TINY ? d.cents / d.shares / 100 : d.price || priceOn(d.date)
        add({ id: -d.id, date: d.date, shares: diff, cents: diff > 0 ? Math.round(diff * price * 100) : average(diff), kind: diff > 0 ? 'opening' : 'correction', source: d.source })
      }
    } else if (d) {
      const cost = d.cents ?? Math.round(Math.abs(d.shares) * priceOn(d.date) * 100)
      // More was sold than any document shows: the rest must have been there before.
      const missing = -d.shares - (several ? there(d) + Math.max(0, loose) : have)
      if (several) {
        const fromLoose = d.shares < 0 ? Math.max(0, Math.min(loose, -d.shares - there(d))) : 0
        loose -= fromLoose
        change(d, d.shares + fromLoose + (d.shares < 0 ? Math.max(0, missing) : 0))
      }
      if (d.shares < 0 && missing > TINY) add({ id: -d.id - 0.5, date: d.date, shares: missing, cents: Math.round((cost * missing) / -d.shares), kind: 'opening', source: d.source })
      // Selling takes out the average price paid, so the gain on the remaining shares stays right.
      add({ id: -d.id, date: d.date, shares: d.shares, cents: d.shares < 0 ? average(d.shares) : cost, kind: d.type === 'moved' ? 'moved' : d.shares < 0 ? 'sell' : d.plan ? 'plan' : 'buy', source: d.source })
    } else if (t) {
      const doc = replaced.get(t)
      // An estimate was never known to be right, so what follows it moves along with the real number.
      if (doc) { own += t.estimated ? doc.shares : t.shares; ownPaid += t.estimated ? doc.cents ?? t.cents : t.cents; continue }
      own += t.shares
      ownPaid += t.cents
      if (t.kind !== 'opening' && t.kind !== 'correction') { add(t); loose += t.shares; continue }
      if (t.total === 'paid' || (!t.total && t.shares === 0)) {
        // Only the amount paid was corrected.
        if (ownPaid !== paid) add({ ...t, cents: ownPaid - paid, adjusted: ownPaid - paid !== t.cents })
        continue
      }
      const diff = Math.max(own, 0) - have
      if (Math.abs(diff) <= TINY) continue
      const same = Math.abs(diff - t.shares) <= TINY
      loose += diff
      add({ ...t, shares: same ? t.shares : diff, cents: same || t.kind === 'correction' ? t.cents : diff < 0 ? average(diff) : Math.max(0, ownPaid - paid), adjusted: !same })
    }
  }
  return { trades: out, own: { shares: own, cents: ownPaid } }
}
