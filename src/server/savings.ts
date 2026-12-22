import { addDays, daysBetween, nextDay } from '../shared/dates.ts'
import type { Phase, Savings, SavingsLine, Spending } from '../shared/types.ts'
import { loadAccounts, movedOn, type Held } from './accounts.ts'
import type { Db } from './db.ts'
import { ACCOUNT, loadSpending } from './spending.ts'

export interface Move { id: number; date: string; kind: 'in' | 'out' | 'set'; cents: number; note: string; linked?: boolean }
export interface Plan { from: string; cents: number; day: number }

const INTEREST = /zins|interest/i

interface Replay {
  phases: Phase[]
  /** Entered by hand */
  moves: Move[]
  plans: Plan[]
  today: string
  /** Deposits and withdrawals seen in the statements of other accounts */
  transfers: Move[]
  /** Accounts whose statements show the real balance */
  joined: Held[]
  /** For which days statements show the real deposits, so none has to be assumed */
  known: (date: string) => boolean
}

/**
 * Replays the account day by day: Sparplan, movements, then that day's interest (rate / 365, before tax). Interest is
 * credited at the end of each month and when the bank changes. On days that statements of the Tagesgeld account itself
 * cover, their balance and bookings count instead, and the calculation goes on from there.
 */
function runSavings({ phases, moves, plans, today, transfers, joined, known }: Replay): Savings & { savedOn: (date: string) => number } {
  const lastPlan = plans.at(-1) ?? { cents: 0, day: 1 }
  const plan = { cents: lastPlan.cents, day: lastPlan.day, next: nextDay(lastPlan.day, addDays(today, 1)) }
  const real = (date: string) => joined.reduce((s, a) => s + (movedOn(a, phases, date) ? 0 : a.valueOn!(date)), 0)
  const covered = (date: string) => joined.some((a) => a.first <= date && date <= a.end)

  const firstReal = joined.map((a) => a.first).sort()[0]
  // With nothing entered for the time before, the account had its opening balance all along.
  const assumed = firstReal != null && !moves.some((m) => m.date < firstReal) && !plans.some((p) => p.cents && p.from < firstReal)
  const start = assumed ? firstReal : [phases[0]?.from, moves[0]?.date, firstReal].filter((d) => d != null).sort()[0]
  const opening = assumed ? real(addDays(firstReal, -1)) : 0
  const byDay = new Map<string, number>()
  const result = { phases, current: phases.findLast((p) => p.from <= today) ?? null, balance: 0, total: 0, accrued: 0, interestThisYear: 0, interestTotal: 0, plan, log: [], history: [], linked: transfers.length > 0, tooOld: 0, replaced: 0, savedOn: (d: string) => byDay.get(d) ?? (start && d < start ? opening : 0) } as ReturnType<typeof runSavings>
  if (!start) return result
  // Before the first entry here the balance is unknown, so earlier transfers have nothing to be added to.
  result.tooOld = transfers.filter((m) => m.date < start).length
  result.replaced = moves.filter((m) => covered(m.date)).length
  const all = [...transfers, ...joined.flatMap((a) => a.arrivals.map((m) => asMove(m))), ...moves]
  const late = new Set(all.slice(transfers.length, all.length - moves.length))
  // `counted` is the part of the accrued interest that the sums already have.
  let balance = opening, accrued = 0, counted = 0, total = 0, year = 0
  const earn = (cents: number, d: string) => { total += cents; if (d.slice(0, 4) === today.slice(0, 4)) year += cents }
  const log: SavingsLine[] = []
  for (let d = start; d <= today; d = addDays(d, 1)) {
    const phase = phases.findLast((p) => p.from <= d)
    const isReal = covered(d)
    let booked = false
    if (isReal) {
      for (const a of joined) for (const b of a.bookings) if (b.date === d) {
        const interest = b.cents > 0 && INTEREST.test(`${b.kind} ${b.name} ${b.text}`)
        if (interest) { earn(b.cents - counted, d); accrued = counted = 0 }
        booked = true
        log.push({ date: d, cents: b.cents, note: interest ? `Interest, ${a.bank}` : b.name || b.kind || 'Booking', kind: 'transfer' })
      }
      balance = real(d)
    } else {
      const due = plans.findLast((p) => p.from <= d)
      if (due?.cents && +d.slice(8) === due.day && !known(d)) {
        balance += due.cents
        log.push({ date: d, cents: due.cents, note: 'Sparplan', kind: 'plan' })
      }
    }
    for (const m of all) if (m.date === d && (!isReal || late.has(m))) {
      const change = m.kind === 'set' ? m.cents - balance : m.kind === 'in' ? m.cents : -m.cents
      // On covered days the balance above has it already.
      if (!isReal) balance += change
      log.push(m.linked ? { date: d, cents: change, note: m.note, kind: 'transfer' } : { id: m.id, date: d, cents: change, note: m.note, kind: m.kind === 'set' ? 'set' : 'move' })
    }
    byDay.set(d, balance)
    accrued += (balance * (phase?.rate ?? 0)) / 100 / 365
    // On covered days interest counts when the bank pays it.
    if (!isReal || d === today) { earn(accrued - counted, d); counted = accrued }
    const next = addDays(d, 1)
    const creditDay = !isReal && (next.endsWith('-01') || phases.some((p) => p !== phases[0] && p.from === next))
    if (creditDay) {
      const cents = Math.round(accrued)
      balance += cents
      accrued = counted = 0
      if (cents) log.push({ date: d, cents, note: `Interest, ${phase!.bank}`, kind: 'interest' })
    }
    if (creditDay || booked || d === start || d === today) result.history.push({ date: d, balance })
  }
  return { ...result, balance, accrued: Math.round(accrued), interestThisYear: Math.round(year), interestTotal: Math.round(total), log: log.reverse() }
}

const asMove = (m: { date: string; cents: number; name: string }): Move => ({ id: 0, date: m.date, kind: m.cents > 0 ? 'in' : 'out', cents: Math.abs(m.cents), note: m.name, linked: true })

export function loadSavings(db: Db, today: string, spending: Spending = loadSpending(db)) {
  const phases = db.all<Phase>('SELECT id, bank, rate, from_date AS "from", until_date AS until FROM phases ORDER BY from_date')
  const moves = db.all<Move>('SELECT * FROM moves ORDER BY date, id')
  const held = loadAccounts(db, today, spending.transfers, phases)
  const joined = held.filter((a) => a.joined), separate = held.filter((a) => a.kind === 'savings' && !a.joined && a.valueOn)
  const byHand = moves.filter((m) => m.kind !== 'set' && !joined.some((a) => a.first <= m.date && m.date <= a.end))
  // Already entered by hand: once is enough.
  const isNew = (m: Move) => {
    const same = byHand.findIndex((h) => h.kind === m.kind && h.cents === m.cents && Math.abs(daysBetween(h.date, m.date)) <= 5)
    if (same >= 0) byHand.splice(same, 1)
    return same < 0
  }
  for (const a of joined) {
    const before = a.valueOn!, dropped = a.arrivals.filter((m) => m.date > a.end && !isNew(asMove(m)))
    if (!dropped.length) continue
    a.arrivals = a.arrivals.filter((m) => !dropped.includes(m))
    a.since -= dropped.reduce((s, m) => s + m.cents, 0)
    a.valueOn = (d) => before(d) - dropped.reduce((s, m) => s + (m.date <= d ? m.cents : 0), 0)
  }
  // Transfers around and after the last statement of a joined account are among its arrivals.
  const main = joined.filter((a) => !movedOn(a, phases, today)).map((a) => a.end).sort().at(-1)
  const transfers = spending.transfers.filter((t) => (t.to === 'savings' || t.from === 'savings') && !(main && t.date > addDays(main, -5)))
    .map((t) => asMove({ date: t.date, cents: t.to === 'savings' ? t.cents : -t.cents, name: t.name })).filter(isNew)

  const isHere = (p: string | null) => p === 'savings' || joined.some((a) => p === `account:${a.id}`)
  const linked = spending.transfers.filter((t) => isHere(t.to) !== isHere(t.from) && !joined.some((a) => a.id === t.account))
  const givers = new Set(linked.map((t) => t.account)), months = new Set(linked.filter((t) => isHere(t.to)).map((t) => t.date.slice(0, 7)))
  const periods = db.all(`SELECT ${ACCOUNT} AS account, f.from_date, f.to_date FROM files f WHERE f.error IS NULL`).filter((f) => givers.has(f.account))
  // Periods read from a list of bookings start with the first of them, which may be a few days late.
  const known = (d: string) => months.has(d.slice(0, 7)) || periods.some((p) => addDays(p.from_date, -4) <= d && d <= p.to_date)
  const plans = db.all<Plan>('SELECT from_date AS "from", cents, day FROM savings_plans ORDER BY from_date')
  const run = runSavings({ phases, moves, plans, today, transfers, joined, known })
  const savedOn = (d: string) => separate.reduce((s, a) => s + a.valueOn!(d), run.savedOn(d))
  return { ...run, linked: linked.length > 0, savedOn, total: separate.reduce((s, a) => s + a.valueOn!(today), run.balance), held }
}
