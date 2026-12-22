import type { Flow, Payment, Spending, StoreInfo } from '../shared/types.ts'
import type { Entry } from '../parsers/types.ts'
import { guess } from '../stores/brands.ts'
import { CASH, FEES, identify, type Me } from '../stores/identify.ts'
import { keyOf } from '../stores/fold.ts'
import type { Db } from './db.ts'

export const holderNames = (db: Db): string[] => JSON.parse(db.setting('names') ?? '[]')

/** Files of one account share this; without an IBAN the bank's name has to do. */
export const ACCOUNT = `COALESCE(NULLIF(f.iban, ''), NULLIF(f.bank, 'Other bank'), 'file ' || f.id)`

interface Booking extends Entry { file: number; account: string }

/**
 * Bookings of all files, each counted once. Files of one account may overlap (a PDF for June, a CSV for the year), so
 * per account, day and amount only the file with the most such bookings counts.
 */
export function bookings(db: Db): Booking[] {
  const rows = db.all<any>(`SELECT b.*, ${ACCOUNT} AS account FROM bookings b JOIN files f ON f.id = b.file ORDER BY b.date, b.id`)
  const groups = new Map<string, Map<number, Booking[]>>()
  for (const r of rows) {
    const key = `${r.account}|${r.date}|${r.cents}`
    const files = groups.get(key) ?? groups.set(key, new Map()).get(key)!
    const b: Booking = { file: r.file, account: r.account, date: r.date, purchasedOn: r.purchased, cents: r.cents, kind: r.kind, name: r.name, text: r.text, iban: r.iban, feeCents: r.fee }
    files.get(r.file)?.push(b) ?? files.set(r.file, [b])
  }
  return [...groups.values()].flatMap((files) => [...files.values()].reduce((a, b) => (b.length > a.length ? b : a)))
}

export function loadSpending(db: Db): Spending {
  const me: Me = { names: holderNames(db), ibans: new Set(db.all('SELECT DISTINCT iban FROM files WHERE iban <> \'\'').map((r) => r.iban)) }
  const alias = new Map(db.all('SELECT * FROM aliases').map((r) => [r.recognised, r.store]))
  const marked = db.all<{ name: string }>('SELECT name FROM own_accounts ORDER BY name').map((r) => r.name)
  const markedKeys = new Set(marked.map(keyOf))
  const known = new Map<string, StoreInfo>(db.all('SELECT * FROM stores').map((r) => [keyOf(r.name), { category: r.category, regular: !!r.regular }]))
  // "CAFE BLEU" and "Café Bleu" are one store; the first spelling seen names it.
  const spelling = new Map<string, string>()
  const payments: Payment[] = [], income: Flow[] = [], own: Flow[] = []
  const stores: Record<string, StoreInfo> = {}
  const all = bookings(db)

  for (const b of all) {
    const found = identify(b, me)
    const key = keyOf(found.name)
    const name = alias.get(key) ?? spelling.get(key) ?? spelling.set(key, found.name).get(key)!
    if (found.type === 'own' || markedKeys.has(keyOf(name))) { own.push({ date: b.purchasedOn, name, cents: b.cents }); continue }
    if (found.type === 'income') { income.push({ date: b.purchasedOn, name, cents: b.cents }); continue }

    const add = (store: string, cents: number, first: StoreInfo) => {
      payments.push({ date: b.purchasedOn, store, cents, text: `${b.name} ${b.text}`.trim() })
      stores[store] ??= known.get(keyOf(store)) ?? first
    }
    add(name, -b.cents - b.feeCents, {
      category: found.brand ? found.brand.category : found.name === CASH ? 'Cash and fees' : guess(found.name).category,
      // A standing order for an unknown payee is nearly always rent or something like it.
      regular: found.brand?.regular ?? (/dauerauftrag/i.test(b.kind) || guess(found.name).regular),
    })
    if (b.feeCents) add(FEES, b.feeCents, { category: 'Cash and fees', regular: false })
  }
  const categories = db.all('SELECT name FROM categories ORDER BY position').map((r) => r.name)
  // A suggested category may have been removed or renamed by the user.
  for (const s of Object.values(stores)) if (s.category && !categories.includes(s.category)) s.category = null
  const byDate = (a: { date: string }, b: { date: string }) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)
  payments.sort(byDate); income.sort(byDate); own.sort(byDate)
  const dates = all.map((b) => b.purchasedOn).sort()
  const upTo = db.get('SELECT MAX(to_date) AS d FROM files')?.d ?? null
  return { payments, income, own, markedOwn: marked, stores, categories, from: dates[0] ?? null, upTo: upTo && dates.length && upTo < dates.at(-1)! ? dates.at(-1)! : upTo }
}
