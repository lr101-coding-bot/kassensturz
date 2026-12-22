import { daysBetween } from '../shared/dates.ts'
import type { Flow, Payment, Place, Spending, StoreInfo, Transfer } from '../shared/types.ts'
import { isTopUp, PAYPAL } from '../parsers/paypal.ts'
import type { Entry } from '../parsers/types.ts'
import { guess } from '../stores/brands.ts'
import { CASH, FEES, identify, TRANSFER, type Me } from '../stores/identify.ts'
import { fold, keyOf } from '../stores/fold.ts'
import type { Db } from './db.ts'
import { documents } from './holdings.ts'

export const holderNames = (db: Db): string[] => JSON.parse(db.setting('names') ?? '[]')

/** Files of one account share this; without an IBAN the bank's name has to do. */
export const ACCOUNT = `COALESCE(NULLIF(f.iban, ''), NULLIF(f.bank, 'Other bank'), 'file ' || f.id)`

export interface Booking extends Entry { file: number; account: string }

/**
 * Bookings of all files, each counted once. Files of one account may overlap (a PDF for June, a CSV for the year), so
 * per account, day and amount only the file with the most such bookings counts. When one statement ends and the next
 * one begins on the same day, they share the day but no booking, so there both count.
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
  const next = followers(db)
  return [...groups.values()].flatMap((files) => {
    let best: Booking[] = []
    for (const [file, list] of files) {
      const after = files.get(next.get(file) ?? -1) ?? []
      if (list.length + after.length > best.length) best = [...list, ...after]
    }
    return best
  })
}

interface Moved { date: string; name: string; cents: number; account: string }
/** Something that arrived or left and may turn out to be the other half of a transfer */
interface Maybe { date: string; cents: number; account: string; drop: () => void }

/** Transfers may take a weekend and a holiday. */
const DAYS = 5

/** Joins both halves of a transfer where both statements are there, and sends the others where the user said. */
function pair(own: Moved[], maybe: Maybe[], routes: Map<string, Place>, savings: Set<string>): Transfer[] {
  const byCents = Map.groupBy(own, (m) => m.cents), others = Map.groupBy(maybe, (m) => m.cents)
  const used = new Set<object>()
  const nearest = <T extends { date: string; account: string }>(list: T[] | undefined, m: Moved, days: number) => {
    const target = routes.get(`${m.account}|${keyOf(m.name)}`)
    return list?.filter((o) => !used.has(o) && o.account !== m.account && Math.abs(daysBetween(m.date, o.date)) <= days && (!target || target === `account:${o.account}` || (target.startsWith('savings') && savings.has(o.account))))
      .sort((a, b) => Math.abs(daysBetween(m.date, a.date)) - Math.abs(daysBetween(m.date, b.date)))[0]
  }
  const joined: Transfer[] = []
  const join = (m: Moved, o: { date: string; account: string }) => {
    used.add(m).add(o)
    const [from, to] = m.cents < 0 ? [m, o] : [o, m]
    joined.push({ date: from.date, arrived: to.date, name: m.name, cents: Math.abs(m.cents), from: `account:${from.account}`, to: `account:${to.account}`, account: m.account })
  }
  // The same reference on both sides is the surest sign, so those are joined before any others.
  for (const same of [true, false]) for (const m of own) if (!used.has(m) && m.cents < 0) {
    const o = nearest(byCents.get(-m.cents)?.filter((x) => !same || keyOf(x.name) === keyOf(m.name)), m, DAYS)
    if (o) join(m, o)
  }
  // The other bank may print the name differently, so its half looks like income or a payment to a person.
  for (const m of own) if (!used.has(m)) { const o = nearest(others.get(-m.cents), m, 3); if (o) { o.drop(); join(m, o) } }
  const single = own.filter((m) => !used.has(m)).map((m): Transfer => {
    const here: Place = `account:${m.account}`, there = routes.get(`${m.account}|${keyOf(m.name)}`) ?? null
    return { date: m.date, arrived: null, name: m.name, cents: Math.abs(m.cents), from: m.cents < 0 ? here : there, to: m.cents < 0 ? there : here, account: m.account }
  })
  return [...joined, ...single]
}

/** The bank takes the money some days after the purchase. */
const PAYPAL_DAYS = 10

/**
 * PayPal shows what was bought and that the bank paid for it; the bank only shows PayPal. So the bank's booking becomes a
 * transfer to PayPal, and what PayPal's own statement says counts as the purchase. Returns the bookings this explains.
 */
function paypalTransfers(all: Booking[], routes: Map<string, Place>): { transfers: Transfer[]; used: Set<Booking> } {
  const topUps = all.filter((b) => b.account === PAYPAL && isTopUp(b.kind)), used = new Set<Booking>(topUps), transfers: Transfer[] = []
  if (!topUps.length) return { transfers, used }
  const byCents = Map.groupBy(all.filter((b) => b.account !== PAYPAL && fold(`${b.name} ${b.text}`).includes('paypal')), (b) => b.cents)
  const here: Place = `account:${PAYPAL}`, open: Booking[] = [], count = new Map<Place, number>()
  for (const p of topUps) {
    const bank = byCents.get(-p.cents)?.find((b) => { const days = daysBetween(p.date, b.date); return !used.has(b) && days >= -1 && days <= PAYPAL_DAYS })
    if (!bank) { open.push(p); continue }
    used.add(bank)
    const there: Place = `account:${bank.account}`
    count.set(there, (count.get(there) ?? 0) + 1)
    transfers.push({ ...(p.cents > 0 ? { date: bank.date, arrived: p.date, from: there, to: here } : { date: p.date, arrived: bank.date, from: here, to: there }), name: PAYPAL, cents: Math.abs(p.cents), account: bank.account })
  }
  // The bank's next statement will show the others. Until then they are taken to be from the account that usually pays.
  const usual = routes.get(`${PAYPAL}|${keyOf(PAYPAL)}`) ?? [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  for (const p of open) transfers.push({ date: p.date, arrived: null, name: PAYPAL, cents: Math.abs(p.cents), from: p.cents > 0 ? usual : here, to: p.cents > 0 ? here : usual, account: PAYPAL })
  return { transfers, used }
}

/** The statement that continues where another one ends: same day, and it opens with the other's closing balance */
function followers(db: Db): Map<number, number> {
  const files = db.all(`SELECT f.id, ${ACCOUNT} AS account, f.closing, MIN(b.date) AS first, MAX(b.date) AS last, f.closing - SUM(b.cents) AS opening
    FROM files f JOIN bookings b ON b.file = f.id WHERE f.closing IS NOT NULL GROUP BY f.id`)
  const starts = Map.groupBy(files, (f) => `${f.account}|${f.first}|${f.opening}`)
  return new Map(files.flatMap((f) => {
    const n = starts.get(`${f.account}|${f.last}|${f.closing}`)?.find((g) => g.id !== f.id && g.last > f.first)
    return n ? [[f.id as number, n.id as number] as const] : []
  }))
}

const BOUGHT = /wertpapier(?:kauf|verkauf|abrechnung)|wertp\.? ?abrechn/
const MAYBE_BOUGHT = /wertpapier|\bdepot|sparplan|\bisin\b|\bwkn\b|\border/

export function loadSpending(db: Db): Spending {
  const me: Me = { names: holderNames(db), ibans: new Set(db.all('SELECT DISTINCT iban FROM files WHERE iban <> \'\'').map((r) => r.iban)) }
  const alias = new Map(db.all('SELECT * FROM aliases').map((r) => [r.recognised, r.store]))
  const marked = db.all<{ name: string }>('SELECT name FROM own_accounts ORDER BY name').map((r) => r.name)
  const markedKeys = new Set(marked.map(keyOf))
  const known = new Map<string, StoreInfo>(db.all('SELECT * FROM stores').map((r) => [keyOf(r.name), { category: r.category, regular: !!r.regular }]))
  // "CAFE BLEU" and "Café Bleu" are one store; the first spelling seen names it.
  const spelling = new Map<string, string>()
  let payments: Payment[] = [], income: Flow[] = []
  const own: Moved[] = [], maybe: Maybe[] = [], dropped = new Set<object>()
  const accounts = new Set(db.all(`SELECT DISTINCT ${ACCOUNT} AS account FROM files f WHERE f.depot IS NULL`).map((r) => r.account as string))
  const routes = new Map(db.all('SELECT * FROM routes').map((r) => [`${r.account}|${r.name}`, r.target as Place]))
  // An account whose statements were removed is no longer a destination.
  for (const [key, target] of routes) if (target.startsWith('account:') && !accounts.has(target.slice(8))) routes.delete(key)
  const stores: Record<string, StoreInfo> = {}
  const all = bookings(db)

  const trades = [...documents(db).values()].flat().filter((d) => d.type === 'trade')
  /** Money that went into shares or came back from them, by the bank's words or the matching depot document */
  const shares = (b: Booking): Transfer | null => {
    const words = fold(`${b.kind} ${b.name} ${b.text}`), sure = BOUGHT.test(words)
    if (!sure && !MAYBE_BOUGHT.test(words)) return null
    const doc = trades.findIndex((d) => d.cents === Math.abs(b.cents) && d.shares > 0 === b.cents < 0 && daysBetween(d.date, b.date) >= 0 && daysBetween(d.date, b.date) <= 7)
    if (doc < 0 && !sure) return null
    if (doc >= 0) trades.splice(doc, 1)
    const here: Place = `account:${b.account}`, there = routes.get(`${b.account}|shares`) ?? 'portfolio'
    return { date: b.date, arrived: doc >= 0 && there === 'portfolio' ? b.date : null, name: 'Shares', cents: Math.abs(b.cents), from: b.cents < 0 ? here : there, to: b.cents < 0 ? there : here, account: b.account }
  }
  const invested: Transfer[] = []

  const viaPaypal = paypalTransfers(all, routes)
  for (const b of all) {
    if (viaPaypal.used.has(b)) continue
    const bought = shares(b)
    if (bought) { invested.push(bought); continue }
    const found = identify(b, me)
    const key = keyOf(found.name)
    const name = alias.get(key) ?? spelling.get(key) ?? spelling.set(key, found.name).get(key)!
    if (found.type === 'own' || markedKeys.has(keyOf(name))) { own.push({ date: b.date, name, cents: b.cents, account: b.account }); continue }
    const half = (part: object) => { if (accounts.size > 1 && b.account !== PAYPAL) maybe.push({ date: b.date, cents: b.cents, account: b.account, drop: () => dropped.add(part) }) }
    if (found.type === 'income') { const flow = { date: b.purchasedOn, name, cents: b.cents }; income.push(flow); half(flow); continue }

    const add = (store: string, cents: number, first: StoreInfo) => {
      payments.push({ date: b.purchasedOn, store, cents, text: `${b.name} ${b.text}`.trim() })
      stores[store] ??= known.get(keyOf(store)) ?? first
    }
    add(name, -b.cents - b.feeCents, {
      category: found.brand ? found.brand.category : found.name === CASH ? 'Cash and fees' : guess(found.name).category,
      // A standing order for an unknown payee is nearly always rent or something like it.
      regular: found.brand?.regular ?? (/dauerauftrag/i.test(b.kind) || guess(found.name).regular),
    })
    if (found.type === 'store' && !found.brand && name !== CASH && !b.feeCents && TRANSFER.test(fold(b.kind))) half(payments.at(-1)!)
    if (b.feeCents) add(FEES, b.feeCents, { category: 'Cash and fees', regular: false })
  }
  const savings = new Set(db.all('SELECT account FROM savings_accounts').map((r) => r.account as string))
  const transfers = [...pair(own, maybe, routes, savings), ...invested, ...viaPaypal.transfers]
  if (dropped.size) {
    payments = payments.filter((p) => !dropped.has(p))
    income = income.filter((p) => !dropped.has(p))
    const left = new Set(payments.map((p) => p.store))
    for (const store of Object.keys(stores)) if (!left.has(store)) delete stores[store]
  }
  const listed = db.all('SELECT name, color FROM categories ORDER BY position'), categories = listed.map((r) => r.name as string)
  const colors: Record<string, string> = Object.fromEntries(listed.filter((r) => r.color).map((r) => [r.name, r.color]))
  // A suggested category may have been removed or renamed by the user.
  for (const s of Object.values(stores)) if (s.category && !categories.includes(s.category)) s.category = null
  const byDate = (a: { date: string }, b: { date: string }) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)
  payments.sort(byDate); income.sort(byDate); transfers.sort(byDate)
  const ends = db.all(`SELECT ${ACCOUNT} AS account, MAX(f.to_date) AS d FROM files f WHERE f.error IS NULL AND f.depot IS NULL GROUP BY 1`)
  const range = (keep: (account: string) => boolean) => {
    const dates = all.filter((b) => keep(b.account)).map((b) => b.purchasedOn).sort()
    const upTo: string | null = ends.filter((e) => keep(e.account)).map((e) => e.d as string).sort().at(-1) ?? null
    return { from: dates[0] ?? null, upTo: upTo && dates.length && upTo < dates.at(-1)! ? dates.at(-1)! : upTo }
  }
  const whole = range(() => true), everyday = range((a) => !savings.has(a) && a !== PAYPAL)
  return { payments, income, transfers, markedOwn: marked, stores, categories, colors, ...whole, everyday: everyday.from ? everyday : whole }
}
