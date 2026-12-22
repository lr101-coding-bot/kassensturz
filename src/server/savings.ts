import { addDays, daysBetween, nextDay } from '../shared/dates.ts'
import type { Spending, Phase, Savings, SavingsLine } from '../shared/types.ts'
import type { Db } from './db.ts'
import { ACCOUNT, loadSpending } from './spending.ts'

export interface Move { id: number; date: string; kind: 'in' | 'out' | 'set'; cents: number; note: string; linked?: boolean }
export interface Plan { from: string; cents: number; day: number }

/**
 * Replays the account day by day: Sparplan, movements, then that day's interest (rate / 365, before tax). Interest is
 * credited at the end of each month and when the bank changes. `known` says for which days statements show the real
 * deposits, so none has to be assumed.
 */
export function runSavings(phases: Phase[], moves: Move[], plans: Plan[], today: string, onDay?: (date: string, balance: number) => void, transfers: Move[] = [], known: (date: string) => boolean = () => false): Savings {
  const lastPlan = plans.at(-1) ?? { cents: 0, day: 1 }
  const plan = { cents: lastPlan.cents, day: lastPlan.day, next: nextDay(lastPlan.day, addDays(today, 1)) }
  const start = [phases[0]?.from, moves[0]?.date].filter((d) => d != null).sort()[0]
  const result: Savings = { phases, current: null, balance: 0, accrued: 0, interestThisYear: 0, interestTotal: 0, plan, log: [], history: [], linked: transfers.length > 0, tooOld: 0 }
  if (!start) return result
  // Before the first entry here the balance is unknown, so earlier transfers have nothing to be added to.
  result.tooOld = transfers.filter((m) => m.date < start).length
  const all = [...transfers, ...moves]
  let balance = 0, accrued = 0, total = 0, year = 0
  const log: SavingsLine[] = []
  for (let d = start; d <= today; d = addDays(d, 1)) {
    const phase = phases.findLast((p) => p.from <= d)
    const due = plans.findLast((p) => p.from <= d)
    if (due?.cents && +d.slice(8) === due.day && !known(d)) {
      balance += due.cents
      log.push({ date: d, cents: due.cents, note: 'Sparplan', kind: 'plan' })
    }
    for (const m of all) if (m.date === d) {
      const change = m.kind === 'set' ? m.cents - balance : m.kind === 'in' ? m.cents : -m.cents
      balance += change
      log.push(m.linked ? { date: d, cents: change, note: m.note, kind: 'transfer' } : { id: m.id, date: d, cents: change, note: m.note, kind: m.kind === 'set' ? 'set' : 'move' })
    }
    onDay?.(d, balance)
    const interest = (balance * (phase?.rate ?? 0)) / 100 / 365
    accrued += interest
    total += interest
    if (d.slice(0, 4) === today.slice(0, 4)) year += interest
    const next = addDays(d, 1)
    const creditDay = next.endsWith('-01') || phases.some((p) => p !== phases[0] && p.from === next)
    if (creditDay) {
      const cents = Math.round(accrued)
      balance += cents
      accrued = 0
      if (cents) log.push({ date: d, cents, note: `Interest, ${phase!.bank}`, kind: 'interest' })
    }
    if (creditDay || d === start || d === today) result.history.push({ date: d, balance })
  }
  return {
    ...result, current: phases.findLast((p) => p.from <= today) ?? null, balance,
    accrued: Math.round(accrued), interestThisYear: Math.round(year), interestTotal: Math.round(total), log: log.reverse(),
  }
}

export function loadSavings(db: Db, today: string, onDay?: (date: string, balance: number) => void, spending: Spending = loadSpending(db)) {
  const moves = db.all<Move>('SELECT * FROM moves ORDER BY date, id')
  const linked = spending.transfers.filter((t) => t.to === 'savings' || t.from === 'savings')
  const byHand = moves.filter((m) => m.kind !== 'set')
  const transfers = linked.flatMap((t): Move[] => {
    const kind = t.to === 'savings' ? 'in' : 'out'
    // Already entered by hand: once is enough.
    const same = byHand.findIndex((m) => m.kind === kind && m.cents === t.cents && Math.abs(daysBetween(m.date, t.date)) <= 5)
    if (same >= 0) { byHand.splice(same, 1); return [] }
    return [{ id: 0, date: t.date, kind, cents: t.cents, note: t.name, linked: true }]
  })
  const givers = new Set(linked.map((t) => t.account)), months = new Set(linked.filter((t) => t.to === 'savings').map((t) => t.date.slice(0, 7)))
  const periods = db.all(`SELECT ${ACCOUNT} AS account, f.from_date, f.to_date FROM files f WHERE f.error IS NULL`).filter((f) => givers.has(f.account))
  // Periods read from a list of bookings start with the first of them, which may be a few days late.
  const known = (d: string) => months.has(d.slice(0, 7)) || periods.some((p) => addDays(p.from_date, -4) <= d && d <= p.to_date)
  return runSavings(
    db.all<Phase>('SELECT id, bank, rate, from_date AS "from", until_date AS until FROM phases ORDER BY from_date'),
    moves,
    db.all<Plan>('SELECT from_date AS "from", cents, day FROM savings_plans ORDER BY from_date'),
    today, onDay, transfers, known,
  )
}
