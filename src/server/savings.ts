import { addDays, nextDay } from '../shared/dates.ts'
import type { Phase, Savings, SavingsLine } from '../shared/types.ts'
import type { Db } from './db.ts'

export interface Move { id: number; date: string; kind: 'in' | 'out' | 'set'; cents: number; note: string }
export interface Plan { from: string; cents: number; day: number }

/**
 * Replays the account day by day: Sparplan, movements, then that day's interest (rate / 365, before tax). Interest is
 * credited at the end of each month and when the bank changes.
 */
export function runSavings(phases: Phase[], moves: Move[], plans: Plan[], today: string, onDay?: (date: string, balance: number) => void): Savings {
  const lastPlan = plans.at(-1) ?? { cents: 0, day: 1 }
  const plan = { cents: lastPlan.cents, day: lastPlan.day, next: nextDay(lastPlan.day, addDays(today, 1)) }
  const start = [phases[0]?.from, moves[0]?.date].filter((d) => d != null).sort()[0]
  const result: Savings = { phases, current: null, balance: 0, accrued: 0, interestThisYear: 0, interestTotal: 0, plan, log: [], history: [] }
  if (!start) return result
  let balance = 0, accrued = 0, total = 0, year = 0
  const log: SavingsLine[] = []
  for (let d = start; d <= today; d = addDays(d, 1)) {
    const phase = phases.findLast((p) => p.from <= d)
    const due = plans.findLast((p) => p.from <= d)
    if (due?.cents && +d.slice(8) === due.day) {
      balance += due.cents
      log.push({ date: d, cents: due.cents, note: 'Sparplan', kind: 'plan' })
    }
    for (const m of moves) if (m.date === d) {
      const change = m.kind === 'set' ? m.cents - balance : m.kind === 'in' ? m.cents : -m.cents
      balance += change
      log.push({ id: m.id, date: d, cents: change, note: m.note, kind: m.kind === 'set' ? 'set' : 'move' })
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

export const loadSavings = (db: Db, today: string, onDay?: (date: string, balance: number) => void) =>
  runSavings(
    db.all<Phase>('SELECT id, bank, rate, from_date AS "from", until_date AS until FROM phases ORDER BY from_date'),
    db.all<Move>('SELECT * FROM moves ORDER BY date, id'),
    db.all<Plan>('SELECT from_date AS "from", cents, day FROM savings_plans ORDER BY from_date'),
    today,
    onDay,
  )
