import { addDays } from '../shared/dates.ts'
import type { Account, Phase, Transfer } from '../shared/types.ts'
import { plain } from '../stores/fold.ts'
import type { Db } from './db.ts'
import { ACCOUNT, bookings, type Booking } from './spending.ts'

/** An account together with what is needed to follow it day by day */
export interface Held extends Account {
  /** Its statements cover these days */
  first: string
  end: string
  bookings: Booking[]
  /** Money sent here (or away, then negative) that its own statements do not show yet */
  arrivals: { date: string; cents: number; name: string }[]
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

/** "ING" and "ING-DiBa" are one bank, "Bank Eins" and "Bank Zwei" are not. */
export function sameBank(a: string, b: string) {
  const word = (s: string) => plain(s).split(' ').find((w) => w !== 'bank' && w !== 'die') ?? plain(s)
  return word(a) === word(b)
}

export function loadAccounts(db: Db, today: string, transfers: Transfer[], phases: Phase[]): Held[] {
  const files = db.all(`SELECT ${ACCOUNT} AS account, f.bank, f.iban, f.from_date, f.to_date, f.closing, (SELECT MAX(date) FROM bookings WHERE file = f.id) AS last
    FROM files f WHERE f.error IS NULL ORDER BY f.to_date, f.id`)
  const uncounted = new Set(db.all('SELECT account FROM uncounted_accounts').map((r) => r.account))
  const savings = new Map(db.all('SELECT account, joined FROM savings_accounts').map((r) => [r.account as string, r.joined as number | null]))
  const byAccount = Map.groupBy(bookings(db), (b) => b.account)
  const accounts = [...Map.groupBy(files, (f) => f.account as string)].map(([id, own]): Held => {
    // The balance holds from the file's last booking on. Its period may reach into days that another file has bookings for.
    const closings = own.filter((f) => f.closing != null).map((f) => ({ to: (f.last ?? f.to_date) as string, cents: f.closing as number })).sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0))
    const mine = byAccount.get(id) ?? []
    // Several bookings a day become one, so that long histories stay quick.
    const perDay = new Map<string, number>()
    for (const b of mine) perDay.set(b.date, (perDay.get(b.date) ?? 0) + b.cents)
    const valueOn = closings.length ? balanceOf(closings, [...perDay].map(([date, cents]) => ({ date, cents }))) : null
    const bank = own.at(-1)!.bank as string, asOf = own.at(-1)!.to_date as string
    const kind = savings.has(id) ? 'savings' : uncounted.has(id) ? 'none' : 'bank'
    return {
      id, bank, iban: own.at(-1)!.iban || null, asOf, since: 0, kind,
      balance: valueOn?.(asOf > today ? asOf : today) ?? null,
      // Unless the user said so: is this the money whose interest is calculated under Tagesgeld?
      joined: kind === 'savings' && valueOn !== null && (savings.get(id) != null ? !!savings.get(id) : !phases.length || phases.some((p) => sameBank(p.bank, bank))),
      first: own.map((f) => f.from_date as string).sort()[0], end: asOf, bookings: mine, arrivals: [], valueOn,
    }
  })
  // Transfers "to Tagesgeld" go to the joined account with the newest statement.
  const main = accounts.filter((a) => a.joined && !movedOn(a, phases, today)).sort((a, b) => (a.end < b.end ? 1 : -1))[0]
  for (const a of accounts) {
    const plainBalance = a.valueOn
    if (!plainBalance) continue
    const isHere = (p: string | null) => p === `account:${a.id}` || (a === main && p === 'savings')
    // Money sent here after the last statement is already gone from the other account, so it must not be missing here.
    a.arrivals = transfers.filter((t) => !t.arrived && t.account !== a.id && (isHere(t.to) || isHere(t.from)) && t.date > addDays(a.end, -5))
      .map((t) => ({ date: t.date, cents: isHere(t.to) ? t.cents : -t.cents, name: t.name }))
    a.since = a.arrivals.reduce((s, m) => s + m.cents, 0)
    if (a.arrivals.length) a.valueOn = (d) => a.arrivals.reduce((s, m) => s + (m.date <= d ? m.cents : 0), plainBalance(d))
  }
  return accounts
}

/** After the last statement of a joined account the money went to another bank. */
export const movedOn = (a: Held, phases: Phase[], date: string) => phases.some((p) => p.from > a.end && p.from <= date && !sameBank(p.bank, a.bank))
