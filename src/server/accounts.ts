import { addDays } from '../shared/dates.ts'
import type { Account, Phase, Place } from '../shared/types.ts'
import { sameBank } from '../stores/fold.ts'
import type { Db } from './db.ts'
import { UserError } from './errors.ts'
import { homePath } from './nextcloud.ts'
import { changedBookings, type Changed, type Line, type Linked } from './lines.ts'
import { ACCOUNT, bookings } from './spending.ts'

export type Arrival = Changed & { date: string; cents: number; name: string }

/** An account together with what is needed to follow it day by day */
export interface Held extends Account {
  /** Its statements cover the days from `first` to `end` */
  end: string
  /** The day its money went on to another bank of the same track, and the rate entry that says so */
  leaves: { date: string; phase: Phase | null } | null
  bookings: Line[]
  /** Money sent here (or away, then negative) that its own statements do not show yet */
  arrivals: Arrival[]
  valueOn: ((date: string) => number) | null
}

/**
 * An account's balance on any day, worked out from the nearest statement that ends on or after it. A missing statement
 * in between therefore shifts nothing. Before the first booking the opening balance is assumed, after the last
 * statement its closing balance.
 */
function balanceOf(closings: { to: string; cents: number }[], days: { date: string; cents: number }[]) {
  return (date: string) => {
    const anchor = closings.find((c) => c.to >= date) ?? closings.at(-1)!
    let cents = anchor.cents
    for (const b of days) {
      if (b.date > date && b.date <= anchor.to) cents -= b.cents
      else if (b.date <= date && b.date > anchor.to) cents += b.cents
    }
    return cents
  }
}

export function loadAccounts(db: Db, today: string, transfers: Linked[], phases: (Phase & { track: number })[]): Held[] {
  const files = db.all(`SELECT ${ACCOUNT} AS account, f.bank, f.iban, f.from_date, f.to_date, f.closing, (SELECT MAX(date) FROM bookings WHERE file = f.id) AS last
    FROM files f WHERE f.error IS NULL AND f.depot IS NULL ORDER BY f.to_date, f.id`)
  const uncounted = new Set(db.all('SELECT account FROM uncounted_accounts').map((r) => r.account))
  const savings = new Map(db.all('SELECT account, track FROM savings_accounts').map((r) => [r.account as string, r.track as number]))
  const entered = Map.groupBy(db.all('SELECT account, date, cents FROM balances ORDER BY date'), (r) => r.account as string)
  const byAccount = Map.groupBy(bookings(db), (b) => b.account)
  const accounts = [...Map.groupBy(files, (f) => f.account as string)].map(([id, own]): Held => {
    // The balance holds from the file's last booking on. Its period may reach into days that another file has bookings for.
    const closings = own.filter((f) => f.closing != null).map((f) => ({ to: (f.last ?? f.to_date) as string, cents: f.closing as number })).sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0))
    const mine = byAccount.get(id) ?? []
    // Several bookings a day become one, so that long histories stay quick.
    const perDay = new Map<string, number>()
    for (const b of mine) perDay.set(b.date, (perDay.get(b.date) ?? 0) + b.cents)
    const printed = closings.length ? balanceOf(closings, [...perDay].map(([date, cents]) => ({ date, cents }))) : null
    // What the user changed about a line changes the balance from that day on.
    const lines = savings.has(id) ? changedBookings(db, mine) : []
    const changes = lines.flatMap((l, i) => (l.edited || l.skipped ? [{ date: mine[i].date, cents: -mine[i].cents }, ...(l.skipped ? [] : [l])] : []))
    const valueOn = printed && changes.length ? (d: string) => changes.reduce((s, c) => s + (c.date <= d ? c.cents : 0), printed(d)) : printed
      // Without a printed balance only the bookings are known; what the user entered says where they start from.
      ?? (!savings.has(id) && entered.has(id) ? (d: string) => [...perDay].reduce((s, [date, cents]) => s + (date <= d ? cents : 0), 0) : null)
    const bank = own.at(-1)!.bank as string, asOf = own.at(-1)!.to_date as string
    const kind = savings.has(id) ? 'savings' : uncounted.has(id) ? 'none' : 'bank'
    return {
      id, bank, iban: own.at(-1)!.iban || null, asOf, files: own.length, since: 0, kind,
      balance: valueOn?.(asOf > today ? asOf : today) ?? null,
      track: savings.get(id) ?? null, corrections: [],
      first: own.map((f) => f.from_date as string).sort()[0], end: asOf, leaves: null, bookings: lines, arrivals: [], valueOn,
    }
  })
  for (const a of accounts) if (a.track != null && a.valueOn) a.leaves = leaving(a, phases.filter((p) => p.track === a.track), accounts.filter((b) => b.track === a.track && b.valueOn))
  // Transfers "to Tagesgeld" go to the account of that track with the newest statement.
  const main = new Set([...Map.groupBy(accounts.filter((a) => a.track != null && a.valueOn && !gone(a, today)), (a) => a.track!)].map(([, list]) => list.sort((a, b) => (a.end < b.end ? 1 : -1))[0]))
  for (const a of accounts) {
    const plainBalance = a.valueOn
    if (!plainBalance) continue
    const isHere = (p: string | null) => p === `account:${a.id}` || (main.has(a) && p === trackPlace(a.track!))
    // Money sent here after the last statement is already gone from the other account, so it must not be missing here.
    // Money that came from here left before it was seen there, so a statement up to that day would show it.
    a.arrivals = transfers.filter((t) => !t.arrived && t.account !== a.id && (isHere(t.to) ? t.seen > addDays(a.end, -5) : isHere(t.from) && t.seen >= a.end))
      .map(({ date, cents, name, line, edited, skipped, sure, to }) => ({ date, cents: isHere(to) ? cents : -cents, name, line, edited, skipped, sure }))
    const counted = a.arrivals.filter((m) => !m.skipped)
    a.since = counted.reduce((s, m) => s + m.cents, 0)
    if (counted.length) a.valueOn = (d) => counted.reduce((s, m) => s + (m.date <= d ? m.cents : 0), plainBalance(d))
    const printed = files.filter((f) => f.account === a.id && f.closing != null).map((f) => ({ from: f.from_date as string, to: f.to_date as string }))
    if (a.kind !== 'savings') correct(a, (entered.get(a.id) ?? []).map((r) => ({ date: r.date, cents: r.cents })), printed, today)
  }
  return accounts
}

/**
 * Applies the balances the user entered. Each holds from the end of its day, with later bookings on top, until a
 * statement that prints a balance covers the day or begins after it. If none does, the days before follow from it too.
 */
function correct(a: Held, entered: { date: string; cents: number }[], printed: { from: string; to: string }[], today: string) {
  if (!entered.length) return
  const before = a.valueOn!, known = entered.map((e) => ({ ...e, off: e.cents - before(e.date) }))
  const replaced = (e: { date: string }, day: string) => printed.some((p) => p.to >= e.date && p.from <= day)
  const last = (day: string) => known.findLast((e) => e.date <= day && !replaced(e, day)) ?? (printed.length ? undefined : known[0])
  a.valueOn = (day) => before(day) + (last(day)?.off ?? 0)
  a.corrections = entered.map((e) => ({ ...e, used: !replaced(e, e.date) }))
  // What came or went before that day is part of the balance entered.
  const from = last(today)?.date ?? ''
  a.since = a.arrivals.reduce((s, m) => s + (!m.skipped && m.date > from ? m.cents : 0), 0)
  a.balance = a.valueOn(today) - a.since
}

/** Track 1 keeps the plain name. */
export const trackPlace = (track: number): Place => (track === 1 ? 'savings' : `savings:${track}`)

/** Within a track the money is at one bank after the other: it leaves an account after its last statement, when the next bank begins. */
function leaving(a: Held, phases: Phase[], accounts: Held[]): Held['leaves'] {
  const next = [
    ...phases.filter((p) => p.from > a.end && !sameBank(p.bank, a.bank)).map((phase) => ({ date: phase.from, phase: phase as Phase | null })),
    ...accounts.filter((b) => b.end > a.end && !sameBank(b.bank, a.bank)).map((b) => ({ date: b.first > a.end ? b.first : addDays(a.end, 1), phase: null })),
  ]
  return next.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0))[0] ?? null
}
export const gone = (a: Held, date: string) => a.leaves != null && a.leaves.date <= date

const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1)

/**
 * What to exclude so that these files are not read again: whole folders where nothing else is in them, so that the
 * bank's next statement stays out too, otherwise the single files. Never `root`, the folder that is read.
 */
export function pathsToExclude(mine: string[], others: { path: string; read: boolean }[], root: string): string[] {
  const inside = (folder: string) => folder.startsWith(root) && folder.length > root.length
  // An unread file next to the statements belongs to them. One in a folder below may be anything.
  const free = (folder: string) => !others.some((o) => o.path.startsWith(folder) && (o.read || folderOf(o.path) !== folder))
  let folders = [...new Set(mine.map(folderOf))].filter((f) => inside(f) && free(f))
  const covered = (path: string) => folders.some((f) => path.startsWith(f))
  // One folder a year becomes the folder that holds the years.
  for (let changed = true; changed;) {
    changed = false
    for (const up of new Set(folders.map((f) => folderOf(f.slice(0, -1))))) {
      const below = folders.filter((f) => f.startsWith(up) && f !== up)
      if (!inside(up) || below.length < 2 || ![...mine, ...others.map((o) => o.path)].filter((p) => p.startsWith(up)).every(covered)) continue
      folders = [...folders.filter((f) => !f.startsWith(up)), up]
      changed = true
    }
  }
  return [...folders, ...mine.filter((p) => !covered(p))]
}

/** Removes an account with all its statements and settings. Its files in Nextcloud are not read again. */
export function removeAccount(db: Db, account: string, folder: string): string {
  const rows = db.all(`SELECT f.id, f.path, f.bank, f.error IS NULL AS read, f.error IS NULL AND f.depot IS NULL AND ${ACCOUNT} = ? AS mine, f.depot FROM files f ORDER BY f.to_date`, account)
  const mine = rows.filter((r) => r.mine), bank = mine.at(-1)?.bank
  if (!mine.length) throw new UserError('This account no longer exists. Reload the page.')
  const root = folder.split('/').filter(Boolean).map((p) => `${p}/`).join('').normalize()
  const stored = mine.filter((r) => r.path).map((r) => homePath(r.path))
  const out = pathsToExclude(stored, rows.filter((r) => !r.mine && r.path).map((r) => ({ path: homePath(r.path), read: !!r.read })), root)
  db.transaction(() => {
    for (const r of mine) db.run('DELETE FROM files WHERE id = ?', r.id)
    for (const path of out) db.run('INSERT OR IGNORE INTO excluded VALUES (?)', path)
    for (const t of ['uncounted_accounts', 'savings_accounts', 'routes', 'line_edits', 'balances']) db.run(`DELETE FROM ${t} WHERE account = ?`, account)
    db.run('DELETE FROM routes WHERE target = ?', `account:${account}`)
  })
  db.forgetUndo()
  const parts = [`${bank} removed, with ${mine.length} ${mine.length === 1 ? 'statement' : 'statements'}.`]
  if (stored.length) parts.push('The files stay in Nextcloud, but are not read again.')
  if (rows.some((r) => r.depot && r.bank === bank)) parts.push('Its depot documents stay in your portfolio.')
  return parts.join(' ')
}
