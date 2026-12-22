import { addDays, isDate, nextDay } from '../shared/dates.ts'
import { keyOf, sameBank } from '../stores/fold.ts'
import { trackPlace } from './accounts.ts'
import type { Db } from './db.ts'
import { UserError } from './errors.ts'
import { keepLater, loadPortfolio, ownAt, runPlans } from './portfolio.ts'
import type { Quote } from './prices.ts'
import { loadSavings, newTrack } from './savings.ts'
import { ACCOUNT, loadSpending } from './spending.ts'

export type Body = Record<string, unknown>
interface Context { db: Db; body: Body; today: string }

function text(body: Body, key: string, label: string, max = 60) {
  const v = typeof body[key] === 'string' ? body[key].trim() : ''
  if (!v) throw new UserError(`${label} is missing.`)
  if (v.length > max) throw new UserError(`${label} is too long (at most ${max} characters).`)
  return v
}
function number(body: Body, key: string, label: string, min: number, max: number) {
  const v = body[key]
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new UserError(`${label} must be a number.`)
  if (v < min || v > max) throw new UserError(`${label} must be between ${min.toLocaleString('de-DE')} and ${max.toLocaleString('de-DE')}.`)
  return v
}
const MOST = 100_000_000
/** Whole cents from an amount in euros */
const cents = (body: Body, key: string, label: string, min = 0) => Math.round(number(body, key, label, min, MOST) * 100)
const sparplanDay = (body: Body, key: string) => {
  const day = number(body, key, 'The Sparplan day', 1, 28)
  if (!Number.isInteger(day)) throw new UserError('The Sparplan day must be a whole number.')
  return day
}
/** A colour, or null to go back to the app's own */
function hex(body: Body) {
  const v = body.value
  if (v === null) return null
  if (typeof v !== 'string' || !/^#[\da-f]{6}$/i.test(v)) throw new UserError('This is not a colour.')
  return v.toLowerCase()
}
function date(body: Body, key: string, label: string, latest?: string) {
  const v = body[key]
  if (!isDate(v) || v < '1990-01-01' || v > '2100-01-01') throw new UserError(`${label} is not a valid date.`)
  if (latest && v > latest) throw new UserError(`${label} cannot be in the future.`)
  return v
}
const TRACKED = ['phases', 'moves', 'savings_plans', 'savings_accounts'] as const
const isTrack = (db: Db, track: number) => TRACKED.some((t) => db.get(`SELECT 1 FROM ${t} WHERE track = ?`, track))
/** The track an edit is about. Without one it is the first, which need not exist yet. */
function trackOf(db: Db, body: Body): number {
  const track = body.track == null ? 1 : Number(body.track)
  if (body.track != null && !isTrack(db, track)) throw new UserError('This Tagesgeld account no longer exists. Reload the page.')
  return track
}

function row(db: Db, table: 'etfs' | 'trades' | 'phases' | 'moves', body: Body, key = 'id') {
  const found = Number.isInteger(body[key]) ? db.get(`SELECT * FROM ${table} WHERE id = ?`, body[key] as number) : undefined
  if (!found) throw new UserError('This entry no longer exists. Reload the page.')
  return found
}

const shares = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 4 })
const german = (d: string) => d.split('-').reverse().join('.')
const euro = (c: number) => `${(c / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 })}\u00a0€`
const info = (db: Db, store: string) => loadSpending(db).stores[store] ?? { category: null, regular: false }
const saveStore = (db: Db, store: string, category: string | null, regular: boolean) =>
  db.run('INSERT INTO stores VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET category = excluded.category, regular = excluded.regular', store, category, regular ? 1 : 0)

/** No sale may take more shares than were there on that day. */
function checkShares(db: Db, etf: number, today: string) {
  let have = 0
  for (const t of loadPortfolio(db, today).trades.toReversed().filter((t) => t.etf === etf)) {
    have += t.shares
    if (have < -1e-6) throw new UserError(`That would leave fewer than 0 shares on ${t.date.split('-').reverse().join('.')}.`)
  }
}

const wentBelow = (db: Db, today: string) => loadSavings(db, today).history.some((h) => h.parts.some((p) => p < 0))
/** Refuses a change that puts a Tagesgeld balance below zero on any day. */
function staysAbove(db: Db, today: string, problem: string, change: () => void) {
  const below = wentBelow(db, today)
  change()
  if (!below && wentBelow(db, today)) throw new UserError(problem)
}
/** Where a statement says what the balance was, a balance by hand would have no effect. */
function notRead(db: Db, track: number, day: string, today: string) {
  const a = loadSavings(db, today).held.find((h) => h.track === track && h.valueOn && h.first <= day && day <= h.end)
  if (a) throw new UserError(`Statements of ${a.bank} cover ${german(day)}, so their balance counts. Correct the movement that is wrong in the list instead.`)
}

/** Everything the user can change by hand. Each returns the message shown afterwards. */
export const edits: Record<string, (c: Context) => string> = {
  /* stores and categories */
  'store.category': ({ db, body }) => {
    const store = text(body, 'store', 'The store', 120)
    const category = text(body, 'category', 'The category', 30)
    if (!db.get('SELECT 1 FROM categories WHERE name = ?', category)) {
      db.run('INSERT INTO categories (name, position) VALUES (?, (SELECT COALESCE(MAX(position), 0) + 1 FROM categories))', category)
    }
    saveStore(db, store, category, info(db, store).regular)
    return `${store} now counts as ${category}.`
  },
  'store.regular': ({ db, body }) => {
    const store = text(body, 'store', 'The store', 120)
    saveStore(db, store, info(db, store).category, body.on === true)
    return `${store} is ${body.on === true ? 'now' : 'no longer'} a regular bill.`
  },
  'store.merge': ({ db, body }) => {
    const from = text(body, 'store', 'The store', 120), into = text(body, 'into', 'The store name')
    if (from === into) throw new UserError('That is already its name.')
    const target = loadSpending(db).stores[into], source = info(db, from)
    db.run('UPDATE aliases SET store = ? WHERE store = ?', into, from)
    db.run('DELETE FROM aliases WHERE recognised = ?', keyOf(into))
    db.run('INSERT INTO aliases VALUES (?, ?) ON CONFLICT DO UPDATE SET store = excluded.store', keyOf(from), into)
    if (!target) saveStore(db, into, source.category, source.regular)
    return target ? `${from} now counts as ${into}, also in future statements.` : `${from} is now called ${into}.`
  },
  'store.own': ({ db, body }) => {
    const name = text(body, 'name', 'The name', 120)
    if (body.on === true) db.run('INSERT OR IGNORE INTO own_accounts VALUES (?)', name)
    else db.run('DELETE FROM own_accounts WHERE name = ?', name)
    return body.on === true ? `${name} is your own account and no longer counted.` : `${name} is counted again.`
  },
  'transfer.route': ({ db, body }) => {
    const account = text(body, 'account', 'The account', 60), name = text(body, 'name', 'The transfer', 120), target = typeof body.target === 'string' ? body.target : ''
    if (!target) {
      db.run('DELETE FROM routes WHERE account = ? AND name = ?', account, keyOf(name))
      return `“${name}” has no other account any more.`
    }
    const other = target.startsWith('account:') ? target.slice(8) : null
    if (other != null ? other === account || !db.get(`SELECT 1 FROM files f WHERE ${ACCOUNT} = ? AND f.depot IS NULL`, other) : !(['savings', 'portfolio', 'none'].includes(target) || /^savings:\d+$/.test(target) && isTrack(db, +target.slice(8)))) throw new UserError('This account cannot be chosen here.')
    db.run('INSERT INTO routes VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET target = excluded.target', account, keyOf(name), target)
    if (target === 'savings' && !db.get('SELECT 1 FROM phases') && !db.get('SELECT 1 FROM moves')) return 'Saved. Enter your bank and rate under Tagesgeld to see these transfers there.'
    return `Saved for all transfers called “${name}”, also future ones.`
  },
  'account.kind': ({ db, body, today }) => {
    const account = text(body, 'account', 'The account', 60), kind = body.kind
    const found = db.get(`SELECT f.bank FROM files f WHERE ${ACCOUNT} = ? AND f.error IS NULL AND f.depot IS NULL ORDER BY f.to_date DESC`, account)
    if (!found) throw new UserError('This account no longer exists. Reload the page.')
    if (kind !== 'bank' && kind !== 'savings' && kind !== 'none') throw new UserError('An account cannot be that.')
    db.run('DELETE FROM uncounted_accounts WHERE account = ?', account)
    db.run('DELETE FROM savings_accounts WHERE account = ?', account)
    if (kind === 'none') { db.run('INSERT INTO uncounted_accounts VALUES (?)', account); return `${found.bank} is no longer counted in your total.` }
    if (kind === 'bank') return `${found.bank} now counts as a bank account.`
    // Its bank may be listed already, with a rate or a balance by hand. Otherwise it is Tagesgeld of its own.
    const listed = db.all('SELECT track, bank FROM phases ORDER BY from_date DESC').find((p) => sameBank(p.bank, found.bank))
    db.run('INSERT INTO savings_accounts VALUES (?, ?)', account, listed?.track ?? newTrack(db))
    const a = loadSavings(db, today).held.find((h) => h.id === account)!
    if (!a.valueOn) return `${found.bank} is now Tagesgeld, but its files show no balance to add.`
    return `${found.bank} now counts as Tagesgeld${listed ? '. Its statements replace the calculated balance' : ', next to what you have there already'}.`
  },
  'account.balance': ({ db, body, today }) => {
    const account = text(body, 'account', 'The account', 60), day = body.date == null ? today : date(body, 'date', 'The date', today), want = cents(body, 'value', 'The balance', -MOST)
    const files = db.all(`SELECT f.bank, f.from_date, f.to_date, f.closing FROM files f WHERE ${ACCOUNT} = ? AND f.error IS NULL AND f.depot IS NULL ORDER BY f.to_date DESC`, account)
    if (!files.length) throw new UserError('This account no longer exists. Reload the page.')
    if (db.get('SELECT 1 FROM savings_accounts WHERE account = ?', account)) throw new UserError('This account is Tagesgeld. Change its balance there.')
    const first = files.map((f) => f.from_date as string).sort()[0]
    if (day < first) throw new UserError(`Its statements begin on ${german(first)}. Choose that day or a later one.`)
    const covering = files.find((f) => f.closing != null && f.from_date <= day && day <= f.to_date)
    if (covering) throw new UserError(`A statement of ${covering.bank} covers ${german(day)}, so its balance counts.${covering.to_date < today ? ` Choose a day after ${german(covering.to_date)}.` : ''}`)
    db.run('INSERT INTO balances VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET cents = excluded.cents', account, day, want)
    return `${files[0].bank}${day === today ? '' : ` on ${german(day)}`} set to ${euro(want)}.`
  },
  'account.uncorrect': ({ db, body }) => {
    if (!db.run('DELETE FROM balances WHERE account = ? AND date = ?', text(body, 'account', 'The account', 60), date(body, 'date', 'The date')).changes) throw new UserError('This balance is no longer listed. Reload the page.')
    return 'Removed. The balance follows from your statements again.'
  },
  'path.exclude': ({ db, body }) => {
    const path = text(body, 'path', 'The path', 2000), what = path.endsWith('/') ? 'Folder' : 'File', name = path.split('/').filter(Boolean).at(-1)
    if (body.on !== true) {
      db.run('DELETE FROM excluded WHERE path = ?', path)
      return `${what} ${name} is read again.`
    }
    db.run('INSERT OR IGNORE INTO excluded VALUES (?)', path)
    return `${what} ${name} excluded. Statements already read stay.`
  },
  'category.rename': ({ db, body }) => {
    const from = text(body, 'name', 'The category', 30), to = text(body, 'to', 'The category', 30)
    if (from === to) return 'Nothing changed.'
    if (db.get('SELECT 1 FROM categories WHERE name = ?', to)) throw new UserError(`There is already a category called ${to}.`)
    // Suggested categories are not saved with the store until something changes, so save them under the new name first.
    for (const [store, s] of Object.entries(loadSpending(db).stores)) if (s.category === from) saveStore(db, store, to, s.regular)
    db.run('UPDATE stores SET category = ? WHERE category = ?', to, from)
    db.run('UPDATE categories SET name = ? WHERE name = ?', to, from)
    return `${from} is now called ${to}.`
  },
  'category.color': ({ db, body }) => {
    const name = text(body, 'name', 'The category', 30), color = hex(body)
    if (!db.run('UPDATE categories SET color = ? WHERE name = ?', color, name).changes) throw new UserError('This category no longer exists. Reload the page.')
    return color ? `${name} has a new colour.` : `${name} has its first colour again.`
  },
  'look.set': ({ db, body }) => {
    const field = body.field, color = hex(body), what = field === 'brand' ? 'Primary colour' : field === 'ground' || field === 'groundDark' ? 'Background' : null
    if (!what) throw new UserError('This colour cannot be changed.')
    db.run('DELETE FROM look WHERE field = ?', field as string)
    if (color) db.run('INSERT INTO look VALUES (?, ?)', field as string, color)
    return `${what} ${color ? 'changed' : 'reset'}.`
  },
  'category.remove': ({ db, body }) => {
    const name = text(body, 'name', 'The category', 30)
    db.run('UPDATE stores SET category = NULL WHERE category = ?', name)
    db.run('DELETE FROM categories WHERE name = ?', name)
    return `${name} removed. Its stores are not sorted any more.`
  },

  /* portfolio */
  'etf.set': ({ db, body, today }) => {
    const e = row(db, 'etfs', body)
    const day = body.date == null ? today : date(body, 'date', 'The date', today), when = day === today ? '' : ` on ${german(day)}`
    const until = loadPortfolio(db, today).trades.filter((t) => t.etf === e.id && t.date <= day)
    const now = until.reduce((s, t) => ({ shares: s.shares + t.shares, cents: s.cents + t.cents }), { shares: 0, cents: 0 })
    // Saved as the difference to the other entries by hand; documents are joined with these afterwards.
    const correct = (total: 'shares' | 'paid', want: number) => keepLater(db, e.id, day, Infinity, () => {
      const own = ownAt(db, e.id, day)
      // The first number for a time before any entry is what was there, not a gain of that day.
      const kind = total === 'shares' && !until.length && day < today ? 'opening' : 'correction'
      db.run('INSERT INTO trades (etf, date, shares, cents, kind, total) VALUES (?, ?, ?, ?, ?, ?)', e.id, day, total === 'shares' ? want - own.shares : 0, total === 'paid' ? want - own.cents : 0, kind, total)
      checkShares(db, e.id, today)
    })
    switch (body.field) {
      case 'shares': {
        const want = number(body, 'value', 'Shares', 0, 10_000_000)
        // The number comes from the bank, so everything estimated before is settled.
        db.run('UPDATE trades SET estimated = 0 WHERE etf = ? AND date <= ?', e.id, day)
        if (Math.abs(want - now.shares) > 1e-9) correct('shares', want)
        return `${e.name}: ${shares(want)} shares${when}.`
      }
      case 'paid': {
        const want = cents(body, 'value', 'Paid in')
        if (want !== now.cents) correct('paid', want)
        return `${e.name}: ${euro(want)} paid in${when}.`
      }
      case 'price':
        db.run('INSERT INTO prices VALUES (?, ?, ?, 1) ON CONFLICT DO UPDATE SET price = excluded.price, manual = 1', e.symbol, today, number(body, 'value', 'The price', 0.0001, 10_000_000))
        return `Price of ${e.name} set until the next market price arrives.`
      case 'plan': {
        const plan = cents(body, 'value', 'The Sparplan')
        // A paused plan must not catch up on the months it was paused.
        const next = e.plan_cents === 0 && e.plan_next < today ? nextDay(e.plan_day, today) : e.plan_next
        db.run('UPDATE etfs SET plan_cents = ?, plan_next = ? WHERE id = ?', plan, next, e.id)
        return plan ? `Sparplan for ${e.name}: ${euro(plan)} from the next purchase on.` : `Sparplan for ${e.name} paused.`
      }
      case 'day': {
        const day = sparplanDay(body, 'value')
        db.run('UPDATE etfs SET plan_day = ?, plan_next = ? WHERE id = ?', day, nextDay(day, addDays(today, 1)), e.id)
        return `Sparplan for ${e.name} runs on day ${day} of the month.`
      }
      case 'name': {
        const name = text(body, 'value', 'The name', 80)
        db.run('UPDATE etfs SET name = ? WHERE id = ?', name, e.id)
        return `Renamed to ${name}.`
      }
    }
    throw new UserError('This value cannot be changed.')
  },
  'etf.remove': ({ db, body }) => {
    const e = row(db, 'etfs', body)
    db.run('DELETE FROM etfs WHERE id = ?', e.id)
    return `${e.name} and its purchases removed.`
  },
  'trade.add': ({ db, body, today }) => {
    const e = row(db, 'etfs', body, 'etf')
    const sell = body.kind === 'sell'
    const n = number(body, 'shares', 'Shares', 0.0001, 10_000_000), day = date(body, 'date', 'The date', today)
    const before = loadPortfolio(db, today).trades.filter((t) => t.etf === e.id && t.date <= day).reduce((s, t) => ({ shares: s.shares + t.shares, cents: s.cents + t.cents }), { shares: 0, cents: 0 })
    if (sell && n > before.shares + 1e-9) throw new UserError(`You had ${shares(before.shares)} shares of ${e.name} on that day, so ${shares(n)} cannot be sold.`)
    let cost: number
    // Selling takes out the average price paid, so the gain on the remaining shares stays right.
    if (sell) cost = -Math.round((before.cents * n) / before.shares)
    else if (body.amount != null) cost = cents(body, 'amount', 'The amount')
    else {
      const price = db.get('SELECT price FROM prices WHERE symbol = ? AND date <= ? ORDER BY date DESC LIMIT 1', e.symbol, day)?.price
      if (!price) throw new UserError('No market price for that day. Enter what you paid.')
      cost = Math.round(price * n * 100)
    }
    db.run('INSERT INTO trades (etf, date, shares, cents, kind) VALUES (?, ?, ?, ?, ?)', e.id, day, sell ? -n : n, cost, sell ? 'sell' : 'buy')
    checkShares(db, e.id, today)
    return `${sell ? 'Sale' : 'Purchase'} of ${shares(n)} shares of ${e.name} added.`
  },
  'trade.set': ({ db, body, today }) => {
    const t = row(db, 'trades', body)
    if (body.field === 'shares') {
      const n = number(body, 'value', 'Shares', 0, 10_000_000)
      db.run('UPDATE trades SET shares = ?, estimated = 0 WHERE id = ?', t.shares < 0 ? -n : n, t.id)
    } else if (body.field === 'cents') {
      const c = cents(body, 'value', 'The amount')
      db.run('UPDATE trades SET cents = ? WHERE id = ?', t.cents < 0 ? -c : c, t.id)
    } else if (body.field === 'date') db.run('UPDATE trades SET date = ? WHERE id = ?', date(body, 'value', 'The date', today), t.id)
    else throw new UserError('This value cannot be changed.')
    checkShares(db, t.etf, today)
    return 'Purchase corrected.'
  },
  'trade.remove': ({ db, body, today }) => {
    const t = row(db, 'trades', body)
    const remove = () => { db.run('DELETE FROM trades WHERE id = ?', t.id) }
    // Taking back a correction of the past leaves the numbers set for later days as they are.
    if (t.total) keepLater(db, t.etf, t.date, t.id, remove)
    else remove()
    checkShares(db, t.etf, today)
    return 'Entry removed.'
  },

  /* Tagesgeld */
  'track.join': ({ db, body }) => {
    const track = trackOf(db, body), into = trackOf(db, { track: body.into })
    if (track === into) throw new UserError('Choose another account.')
    // On a day that both begin with, the one that goes on counts.
    db.run('DELETE FROM phases WHERE track = ? AND from_date IN (SELECT from_date FROM phases WHERE track = ?)', track, into)
    db.run('DELETE FROM savings_plans WHERE track = ? AND from_date IN (SELECT from_date FROM savings_plans WHERE track = ?)', track, into)
    for (const t of TRACKED) db.run(`UPDATE ${t} SET track = ? WHERE track = ?`, into, track)
    db.run('UPDATE routes SET target = ? WHERE target = ?', trackPlace(into), trackPlace(track))
    return 'Saved. It is counted as the same money now, at one bank after the other.'
  },
  'track.split': ({ db, body, today }) => {
    const { held } = loadSavings(db, today), a = held.find((h) => h.id === body.account && h.track != null)
    if (!a) throw new UserError('This account is not Tagesgeld.')
    const next = newTrack(db), track = a.track!
    db.run('UPDATE savings_accounts SET track = ? WHERE account = ?', next, a.id)
    if (!held.some((h) => h !== a && h.track === track && sameBank(h.bank, a.bank))) {
      for (const p of db.all('SELECT id, bank FROM phases WHERE track = ?', track)) if (sameBank(p.bank, a.bank)) db.run('UPDATE phases SET track = ? WHERE id = ?', next, p.id)
    }
    return `${a.bank} is counted on its own again.`
  },
  'track.remove': ({ db, body }) => {
    const track = trackOf(db, body)
    if (db.get('SELECT 1 FROM savings_accounts WHERE track = ?', track)) throw new UserError('Remove its statements first, under Bank accounts.')
    for (const t of TRACKED) db.run(`DELETE FROM ${t} WHERE track = ?`, track)
    db.run('DELETE FROM routes WHERE target = ?', trackPlace(track))
    return 'Removed, with its rates and movements.'
  },
  'phase.add': ({ db, body }) => {
    const bank = text(body, 'bank', 'The bank', 40), rate = number(body, 'rate', 'The rate', 0, 25), from = date(body, 'from', 'The start')
    const until = body.until ? date(body, 'until', 'The end of the rate') : null
    if (until && until <= from) throw new UserError('The rate must end after it starts.')
    const track = body.track === 'new' ? newTrack(db) : trackOf(db, body)
    db.run('INSERT INTO phases (track, bank, rate, from_date, until_date) VALUES (?, ?, ?, ?, ?) ON CONFLICT (track, from_date) DO UPDATE SET bank = excluded.bank, rate = excluded.rate, until_date = excluded.until_date', track, bank, rate, from, until)
    return `${bank} at ${rate.toLocaleString('de-DE', { minimumFractionDigits: 2 })} % from ${from.split('-').reverse().join('.')}.`
  },
  'phase.set': ({ db, body }) => {
    const p = row(db, 'phases', body)
    switch (body.field) {
      case 'rate': db.run('UPDATE phases SET rate = ? WHERE id = ?', number(body, 'value', 'The rate', 0, 25), p.id); break
      case 'bank': db.run('UPDATE phases SET bank = ? WHERE id = ?', text(body, 'value', 'The bank', 40), p.id); break
      case 'from': {
        const from = date(body, 'value', 'The start')
        if (db.get('SELECT 1 FROM phases WHERE from_date = ? AND track = ? AND id <> ?', from, p.track, p.id)) throw new UserError('Another rate already starts on that day.')
        if (p.until_date && p.until_date <= from) throw new UserError('The rate must end after it starts.')
        db.run('UPDATE phases SET from_date = ? WHERE id = ?', from, p.id); break
      }
      case 'until': {
        const until = body.value ? date(body, 'value', 'The end of the rate') : null
        if (until && until <= p.from_date) throw new UserError('The rate must end after it starts.')
        db.run('UPDATE phases SET until_date = ? WHERE id = ?', until, p.id); break
      }
      default: throw new UserError('This value cannot be changed.')
    }
    return `${p.bank}: saved. Interest is recalculated from ${p.from_date.split('-').reverse().join('.')} on.`
  },
  'phase.remove': ({ db, body }) => {
    const p = row(db, 'phases', body)
    db.run('DELETE FROM phases WHERE id = ?', p.id)
    return `${p.bank} removed.`
  },
  'move.add': ({ db, body, today }) => {
    const kind = body.kind === 'out' ? 'out' : 'in', amount = cents(body, 'amount', 'The amount', 0.01), day = date(body, 'date', 'The date', today)
    const note = typeof body.note === 'string' && body.note.trim() ? text(body, 'note', 'The note') : kind === 'in' ? 'Deposit' : 'Withdrawal'
    const track = trackOf(db, body)
    staysAbove(db, today, 'That is more than the balance on that day.', () => db.run('INSERT INTO moves (track, date, kind, cents, note) VALUES (?, ?, ?, ?, ?)', track, day, kind, amount, note))
    return `${note} of ${euro(amount)} added.`
  },
  'move.set': ({ db, body, today }) => {
    const m = row(db, 'moves', body)
    if (body.field === 'date') {
      const day = date(body, 'value', 'The date', today)
      if (m.kind === 'set') {
        if (db.get(`SELECT 1 FROM moves WHERE kind = 'set' AND date = ? AND track = ? AND id <> ?`, day, m.track, m.id)) throw new UserError('Another correction is already on that day.')
        notRead(db, m.track, day, today)
      }
      db.run('UPDATE moves SET date = ? WHERE id = ?', day, m.id)
    }
    else {
      const c = cents(body, 'value', 'The amount')
      db.run('UPDATE moves SET cents = ? WHERE id = ?', c, m.id)
    }
    return `${m.note} corrected.`
  },
  'move.remove': ({ db, body }) => {
    const m = row(db, 'moves', body)
    db.run('DELETE FROM moves WHERE id = ?', m.id)
    return `${m.note} removed.`
  },
  'savings.balance': ({ db, body, today }) => {
    const want = cents(body, 'value', 'The balance'), track = trackOf(db, body), day = body.date == null ? today : date(body, 'date', 'The date', today)
    notRead(db, track, day, today)
    staysAbove(db, today, 'With that balance, a later withdrawal would be more than there was. Correct that one first.', () => {
      db.run(`DELETE FROM moves WHERE kind = 'set' AND date = ? AND track = ?`, day, track)
      db.run(`INSERT INTO moves (track, date, kind, cents, note) VALUES (?, ?, 'set', ?, 'Balance corrected')`, track, day, want)
    })
    return `Balance${day === today ? '' : ` on ${german(day)}`} set to ${euro(want)}. The difference is listed under movements.`
  },
  // A line from a statement: changed for Tagesgeld only, the statement stays as it is.
  'line.set': ({ db, body, today }) => {
    const line = text(body, 'line', 'The movement', 400), find = () => loadSavings(db, today).log.find((l) => l.line === line)
    if (!find()) throw new UserError('This movement no longer exists. Reload the page.')
    const change = (column: 'date' | 'cents' | 'skip', value: string | number) =>
      db.run(`INSERT INTO line_edits (line, account, ${column}) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET ${column} = excluded.${column}`, line, line.split('|')[1], value)
    switch (body.field) {
      case 'date':
        change('date', date(body, 'value', 'The date', today))
        if (!find()) throw new UserError('On that day it would not count, because a statement covers it or the account begins later.')
        return 'Date corrected. The statement itself stays as it is.'
      case 'cents':
        change('cents', cents(body, 'value', 'The amount'))
        return 'Amount corrected. The balance follows from that day on.'
      case 'skip':
        change('skip', body.value === true ? 1 : 0)
        return body.value === true ? 'No longer counted. It stays in the list, so you can count it again.' : 'Counted again.'
      case 'reset':
        db.run('DELETE FROM line_edits WHERE line = ?', line)
        return 'Back to what the statement says.'
    }
    throw new UserError('This value cannot be changed.')
  },
  'savings.plan': ({ db, body, today }) => {
    const track = trackOf(db, body), now = db.get('SELECT cents, day FROM savings_plans WHERE track = ? ORDER BY from_date DESC LIMIT 1', track) ?? { cents: 0, day: 1 }
    const c = body.amount == null ? now.cents : cents(body, 'amount', 'The Sparplan')
    const day = body.day == null ? now.day : sparplanDay(body, 'day')
    // Only future deposits change; the ones already made stay as they were.
    const from = isDate(body.from) ? date(body, 'from', 'The start') : addDays(today, 1)
    db.run('DELETE FROM savings_plans WHERE from_date >= ? AND track = ?', from, track)
    db.run('INSERT INTO savings_plans (track, from_date, cents, day) VALUES (?, ?, ?, ?)', track, from, c, day)
    return c ? `Sparplan: ${euro(c)} on day ${day} of each month.` : 'Sparplan paused.'
  },
}

/** Needs the market price first, so it is not one of the plain edits above. */
export function addEtf(db: Db, body: Body, quote: Quote, today: string) {
  const isin = text(body, 'isin', 'The ISIN', 20).toUpperCase()
  if (db.get('SELECT 1 FROM etfs WHERE symbol = ?', quote.symbol)) throw new UserError('This is already in your portfolio.')
  const have = number(body, 'shares', 'Shares', 0, 10_000_000)
  const plan = cents(body, 'plan', 'The Sparplan'), next = date(body, 'since', 'The Sparplan date')
  const day = Math.min(28, +next.slice(8))
  const price = quote.prices.at(-1)?.price ?? 0
  const paid = body.paid == null ? Math.round(have * price * 100) : cents(body, 'paid', 'Paid in')
  const { lastInsertRowid: id } = db.run('INSERT INTO etfs (isin, name, symbol, plan_cents, plan_day, plan_next) VALUES (?, ?, ?, ?, ?, ?)',
    isin, quote.name, quote.symbol, plan, day, next.slice(0, 8) + String(day).padStart(2, '0'))
  if (have) db.run(`INSERT INTO trades (etf, date, shares, cents, kind) VALUES (?, ?, ?, ?, 'opening')`, id, today, have, paid)
  runPlans(db, today)
  return `${quote.name} added.`
}
