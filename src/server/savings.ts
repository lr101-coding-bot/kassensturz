import { addDays, daysBetween, nextDay } from '../shared/dates.ts'
import type { Phase, Savings, SavingsLine, Spending, Track } from '../shared/types.ts'
import { sameBank } from '../stores/fold.ts'
import { gone, loadAccounts, trackPlace, type Arrival, type Held } from './accounts.ts'
import type { Db } from './db.ts'
import { changedTransfers, type Changed, type Linked } from './lines.ts'
import { ACCOUNT, loadSpending } from './spending.ts'

export interface Move { id: number; date: string; kind: 'in' | 'out' | 'set'; cents: number; note: string; linked?: Changed }
export interface Plan { from: string; cents: number; day: number }

const INTEREST = /zins|interest/i

interface Replay {
  track: number
  phases: Phase[]
  /** Entered by hand */
  moves: Move[]
  plans: Plan[]
  today: string
  /** Deposits and withdrawals seen in the statements of other accounts */
  transfers: Move[]
  /** The track's accounts, whose statements show the real balance */
  joined: Held[]
  /** For which days statements show the real deposits, so none has to be assumed */
  known: (date: string) => boolean
}

interface Run extends Omit<Track, 'place' | 'accounts'> {
  log: SavingsLine[]
  /** Days worth a point in the chart */
  days: string[]
  tooOld: number
  replaced: number
  savedOn: (date: string) => number
}

/**
 * Replays one track day by day: Sparplan, movements, then that day's interest (rate / 365, before tax). Interest is
 * credited at the end of each month and when the bank changes. On days that statements of the Tagesgeld account itself
 * cover, their balance and bookings count instead, and the calculation goes on from there.
 */
function runTrack({ track, phases, moves, plans, today, transfers, joined, known }: Replay): Run {
  const lastPlan = plans.at(-1) ?? { cents: 0, day: 1 }
  const plan = { cents: lastPlan.cents, day: lastPlan.day, next: nextDay(lastPlan.day, addDays(today, 1)) }
  const has = (bank: string) => joined.some((a) => sameBank(a.bank, bank))
  /** Where the money is on a day. An account without a rate entry of its own takes over from an older entry. */
  const at = (date: string) => {
    const phase = phases.findLast((p) => p.from <= date) ?? null
    const own = joined.filter((a) => a.first <= date && !gone(a, date) && (!phase || (a.first > phase.from && !phases.some((p) => sameBank(p.bank, a.bank))))).at(-1)
    return own ? { bank: own.bank, phase: null } : { bank: phase?.bank ?? null, phase }
  }
  // Money that went on to a bank without statements, while another account's statements still say what is real
  const beyond = (date: string) => {
    const phase = phases.findLast((p) => p.from <= date)
    return phase && !has(phase.bank) ? joined.reduce((s, a) => s + (gone(a, date) && a.leaves!.phase && !has(a.leaves!.phase.bank) ? a.valueOn!(addDays(a.leaves!.date, -1)) : 0), 0) : 0
  }
  const real = (date: string) => joined.reduce((s, a) => s + (gone(a, date) ? 0 : a.valueOn!(date)), beyond(date))
  const covered = (date: string) => joined.some((a) => a.first <= date && date <= a.end)

  const firstReal = joined.map((a) => a.first).sort()[0]
  // With nothing entered for the time before, the account had its opening balance all along.
  const assumed = firstReal != null && !moves.some((m) => m.date < firstReal) && !plans.some((p) => p.cents && p.from < firstReal)
  const start = assumed ? firstReal : [phases[0]?.from, moves[0]?.date, firstReal].filter((d) => d != null).sort()[0]
  const opening = assumed ? real(addDays(firstReal, -1)) : 0
  const byDay = new Map<string, number>()
  const now = at(today)
  const result: Run = { id: track, bank: now.bank ?? phases[0]?.bank ?? null, followed: now.bank != null && has(now.bank), phases, current: now.phase, balance: 0, accrued: 0, interestThisYear: 0, interestTotal: 0, credited: 0, plan, log: [], days: [], tooOld: 0, replaced: 0, savedOn: (d: string) => byDay.get(d) ?? (start && d < start ? opening : 0) }
  if (!start) return result
  // Before the first entry here the balance is unknown, so earlier transfers have nothing to be added to.
  result.tooOld = transfers.filter((m) => m.date < start).length
  result.replaced = moves.filter((m) => covered(m.date)).length
  const all = [...transfers, ...joined.flatMap((a) => a.arrivals.map((m) => asMove(m))), ...moves]
  const late = new Set(all.slice(transfers.length, all.length - moves.length))
  // `counted` is the part of the accrued interest that the sums already have.
  let balance = opening, accrued = 0, counted = 0, total = 0, year = 0, credited = 0
  const earn = (cents: number, d: string) => { total += cents; if (d.slice(0, 4) === today.slice(0, 4)) year += cents }
  const bookedOn = joined.map((a) => Map.groupBy(a.bookings, (b) => b.date))
  const log: SavingsLine[] = [], push = (l: Omit<SavingsLine, 'track'>) => log.push({ ...l, track })
  for (let d = start; d <= today; d = addDays(d, 1)) {
    const { bank, phase } = at(d)
    const isReal = covered(d)
    const before = log.length
    if (isReal) {
      for (const [i, a] of joined.entries()) for (const b of bookedOn[i].get(d) ?? []) {
        const interest = b.cents > 0 && INTEREST.test(`${b.kind} ${b.name} ${b.text}`)
        if (interest && !b.skipped) { credited += b.cents; earn(b.cents - counted, d); accrued = counted = 0 }
        push({ date: d, cents: b.cents, note: interest ? `Interest, ${a.bank}` : b.name || b.kind || 'Booking', kind: 'transfer', ...marks(b) })
      }
      balance = real(d)
    } else {
      const due = plans.findLast((p) => p.from <= d)
      if (due?.cents && +d.slice(8) === due.day && !known(d)) {
        balance += due.cents
        push({ date: d, cents: due.cents, note: 'Sparplan', kind: 'plan' })
      }
    }
    for (const m of all) if (m.date === d && (!isReal || late.has(m))) {
      const change = m.kind === 'set' ? m.cents - balance : m.kind === 'in' ? m.cents : -m.cents
      // On covered days the balance above has it already.
      if (!isReal && !m.linked?.skipped) balance += change
      push(m.linked ? { date: d, cents: change, note: m.note, kind: 'transfer', ...marks(m.linked) } : { id: m.id, date: d, cents: change, note: m.note, ...(m.kind === 'set' ? { kind: 'set', total: m.cents } : { kind: 'move' }) })
    }
    byDay.set(d, balance)
    // With the day before it, a deposit is a step in the chart and no slope.
    if (log.length > before) result.days.push(...(d > start ? [addDays(d, -1)] : []), d)
    accrued += (balance * (phase?.rate ?? 0)) / 100 / 365
    // On covered days interest counts when the bank pays it.
    if (!isReal || d === today) { earn(accrued - counted, d); counted = accrued }
    const next = addDays(d, 1)
    const creditDay = !isReal && (next.endsWith('-01') || phases.some((p) => p !== phases[0] && p.from === next))
    if (creditDay) {
      const cents = Math.round(accrued)
      balance += cents
      credited += cents
      accrued = counted = 0
      if (cents) push({ date: d, cents, note: bank ? `Interest, ${bank}` : 'Interest', kind: 'interest' })
    }
    if (creditDay || d === start || d === today) result.days.push(d)
  }
  return { ...result, balance, accrued: Math.round(accrued), interestThisYear: Math.round(year), interestTotal: Math.round(total), credited, log: log.reverse() }
}

const marks = ({ line, edited, skipped }: Changed) => ({ line, edited, skipped })
const asMove = (m: Arrival): Move => ({ id: 0, date: m.date, kind: m.cents > 0 ? 'in' : 'out', cents: Math.abs(m.cents), note: m.name, linked: m })

/** The next free number for a track */
export const newTrack = (db: Db): number => 1 + (db.get(`SELECT MAX(track) AS n FROM (SELECT track FROM phases UNION SELECT track FROM moves UNION SELECT track FROM savings_plans UNION SELECT track FROM savings_accounts)`)!.n ?? 0)

/**
 * One name often covers transfers in both directions and with several accounts. So a withdrawal may be booked to an
 * account that never had the money. It then comes from another one that had it, or is not counted until the user says so.
 */
export function loadSavings(db: Db, today: string, spending: Spending = loadSpending(db)) {
  const transfers = changedTransfers(db, spending.transfers)
  let result = follow(db, today, transfers)
  for (let left = 20; left > 0; left--) {
    const { runs, held } = result
    const isIn = (place: string | null, run: (typeof runs)[number]) => place === run.place || run.accounts.some((id) => place === `account:${id}`)
    const wrong = transfers.find((t) => !t.arrived && !t.skipped && !t.sure && runs.some((r) => isIn(t.from, r) && r.savedOn(t.date) < -t.cents / 2 && r.log.some((l) => l.line === t.line)))
    if (!wrong) break
    const settled = (track: number) => held.some((a) => a.track === track && a.valueOn && a.first <= wrong.seen && wrong.seen < a.end)
    const giver = runs.filter((r) => !isIn(wrong.from, r) && !isIn(wrong.to, r) && r.savedOn(wrong.date) >= wrong.cents && !settled(r.id)).sort((a, b) => a.savedOn(wrong.date) - b.savedOn(wrong.date))[0]
    if (giver) wrong.from = giver.place
    else wrong.skipped = 'missing'
    result = follow(db, today, transfers)
  }
  const { runs, ...rest } = result
  return { ...rest, transfers }
}

function follow(db: Db, today: string, all: Linked[]) {
  const phases = db.all<Phase & { track: number }>('SELECT id, track, bank, rate, from_date AS "from", until_date AS until FROM phases ORDER BY from_date')
  const moves = db.all<Move & { track: number }>('SELECT * FROM moves ORDER BY date, id')
  const plans = db.all<Plan & { track: number }>('SELECT track, from_date AS "from", cents, day FROM savings_plans ORDER BY from_date')
  const held = loadAccounts(db, today, all, phases)
  const periods = db.all(`SELECT ${ACCOUNT} AS account, f.from_date, f.to_date FROM files f WHERE f.error IS NULL AND f.depot IS NULL`)
  const ids = [...new Set([...phases, ...moves, ...plans.filter((p) => p.cents), ...held].map((x) => x.track).filter((t) => t != null))].sort((a, b) => a - b)
  let linked = false

  const runs = ids.map((track) => {
    const place = trackPlace(track), mine = held.filter((a) => a.track === track), joined = mine.filter((a) => a.valueOn), own = moves.filter((m) => m.track === track)
    const byHand = own.filter((m) => m.kind !== 'set' && !joined.some((a) => a.first <= m.date && m.date <= a.end))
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
      const counted = dropped.filter((m) => !m.skipped)
      a.since -= counted.reduce((s, m) => s + m.cents, 0)
      a.valueOn = (d) => before(d) - counted.reduce((s, m) => s + (m.date <= d ? m.cents : 0), 0)
    }
    // Transfers around and after the last statement of an account are among its arrivals.
    const main = joined.filter((a) => !gone(a, today)).map((a) => a.end).sort().at(-1)
    const transfers = all.filter((t) => (t.to === place || t.from === place) && !(main && t.seen > addDays(main, -5)))
      .map((t) => asMove({ ...t, cents: t.to === place ? t.cents : -t.cents })).filter(isNew)

    const isHere = (p: string | null) => p === place || joined.some((a) => p === `account:${a.id}`)
    const crossing = all.filter((t) => isHere(t.to) !== isHere(t.from) && !joined.some((a) => a.id === t.account))
    const givers = new Set(crossing.map((t) => t.account)), months = new Set(crossing.filter((t) => isHere(t.to)).map((t) => t.seen.slice(0, 7)))
    linked ||= crossing.length > 0
    const covers = periods.filter((f) => givers.has(f.account))
    // Periods read from a list of bookings start with the first of them, which may be a few days late.
    const known = (d: string) => months.has(d.slice(0, 7)) || covers.some((p) => addDays(p.from_date, -4) <= d && d <= p.to_date)
    const run = runTrack({ track, phases: phases.filter((p) => p.track === track), moves: own, plans: plans.filter((p) => p.track === track), today, transfers, joined, known })
    return { ...run, bank: run.bank ?? mine.at(-1)?.bank ?? null, place, accounts: mine.map((a) => a.id) }
  })
  const sum = (f: (t: (typeof runs)[number]) => number) => runs.reduce((s, t) => s + f(t), 0)
  const savedOn = (d: string) => sum((t) => t.savedOn(d))
  const savings: Savings = {
    tracks: runs.map(({ log, days, tooOld, replaced, savedOn, ...track }) => track),
    balance: sum((t) => t.balance), accrued: sum((t) => t.accrued), interestThisYear: sum((t) => t.interestThisYear), interestTotal: sum((t) => t.interestTotal), credited: sum((t) => t.credited),
    log: runs.flatMap((t) => t.log).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)),
    history: [...new Set(runs.flatMap((t) => t.days))].sort().map((date) => ({ date, balance: savedOn(date), parts: runs.map((t) => t.savedOn(date)) })),
    linked, tooOld: sum((t) => t.tooOld), replaced: sum((t) => t.replaced),
  }
  return { ...savings, savedOn, held, runs }
}
