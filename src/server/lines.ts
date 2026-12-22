import type { Transfer } from '../shared/types.ts'
import { keyOf } from '../stores/fold.ts'
import type { Db } from './db.ts'
import type { Booking } from './spending.ts'

/** What the user changed about a line read from a statement, for Tagesgeld only. The statement itself stays as it is. */
export interface Changed {
  /** Names the line, also after its file was read again */
  line: string
  edited: boolean
  /** Not counted: the user said so, or that account did not have the money */
  skipped: 'you' | 'missing' | null
  /** The user wants it counted in any case */
  sure: boolean
}

/** Applies the user's changes to lines in the order they come. Equal lines of one day are told apart by their number. */
function changer(db: Db) {
  const saved = new Map(db.all('SELECT * FROM line_edits').map((r) => [r.line as string, r])), seen = new Map<string, number>()
  return (kind: 'booking' | 'transfer', account: string, date: string, cents: number, name: string) => {
    const base = [kind, account, date, cents, keyOf(name)].join('|'), n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    const line = `${base}|${n}`, e = saved.get(line)
    return {
      date: (e?.date ?? date) as string, cents: (e?.cents ?? Math.abs(cents)) as number,
      line, edited: e?.date != null || e?.cents != null, skipped: e?.skip ? 'you' : null, sure: e?.skip === 0,
    } satisfies Changed & { date: string; cents: number }
  }
}

/** `seen` is the day in the statement, which decides what other statements would have to show. */
export type Linked = Transfer & Changed & { seen: string }
export function changedTransfers(db: Db, transfers: Transfer[]): Linked[] {
  const change = changer(db)
  return transfers.map((t) => ({ ...t, seen: t.date, ...change('transfer', t.account, t.date, t.from === `account:${t.account}` ? -t.cents : t.cents, t.name) }))
}

export type Line = Booking & Changed
export function changedBookings(db: Db, bookings: Booking[]): Line[] {
  const change = changer(db)
  return bookings.map((b) => { const c = change('booking', b.account, b.date, b.cents, b.name); return { ...b, ...c, cents: b.cents < 0 ? -c.cents : c.cents } })
}
