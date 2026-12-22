import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { sameBank } from '../src/stores/fold.ts'
import { createApp } from '../src/server/app.ts'
import { Db } from '../src/server/db.ts'
import type { State } from '../src/shared/types.ts'

const TODAY = '2026-03-10', A = 'DE12500105170000000001', B = 'DE12500105170000000002'
const start = () => {
  const app = createApp({ db: new Db(':memory:'), today: () => TODAY, prices: { history: async () => { throw new Error() }, find: async () => { throw new Error() } } })
  const send = async (path: string, body: unknown = {}) => {
    const form = body instanceof FormData
    const res = await app.request(`http://app.test/api${path}`, { method: 'POST', headers: { 'x-kassensturz': '1', ...(form ? {} : { 'content-type': 'application/json' }) }, body: form ? body : JSON.stringify(body) })
    const data = (await res.json()) as { state: State; message: string; error: string }
    assert.ok(data.state || data.error)
    return data
  }
  return {
    send, edit: (name: string, body: unknown) => send(`/edit/${name}`, body),
    add: async (iban: string, bank: string, rows: string[]) => {
      const form = new FormData()
      form.append('file', new File([`IBAN;${iban}\nBank;${bank}\nKunde;Erika Muster\n\nBuchung;Name;Buchungstext;Verwendungszweck;Betrag;Saldo\n${rows.join('\n')}\n`], `${bank}${rows[0]}.csv`))
      return (await send('/statements', form)).state
    },
  }
}
const on = (s: State, d: string) => { const h = s.wealth.history.find((x) => x.date === d)!; return [h.accounts, h.savings] }
const GIRO = ['02.02.2026;ALDI;Lastschrift;x;-10,00;990,00', '10.02.2026;Erika Muster;Überweisung;Sparen;-200,00;790,00', '28.02.2026;ALDI;Lastschrift;x;-10,00;780,00', '05.03.2026;Erika Muster;Überweisung;Sparen;-100,00;680,00']
const EXTRA = ['03.02.2026;ING;Zinsen;Habenzinsen;5,00;5.005,00', '11.02.2026;Erika Muster;Gutschrift;Sparen;200,00;5.205,00', '28.02.2026;ING;Zinsen;Habenzinsen;4,00;5.209,00']

test('a Tagesgeld account leaves the bank balance and counts as Tagesgeld, from its opening balance on', async () => {
  const { add, edit, send } = start()
  await add(A, 'DKB', GIRO)
  let s = await add(B, 'ING', EXTRA)
  const total = s.wealth.history.map((h) => h.accounts + h.savings), change = s.wealth.year
  assert.deepEqual(on(s, TODAY), [68000 + 520900, 0])
  s = (await edit('account.kind', { account: B, kind: 'savings' })).state
  s = (await edit('transfer.route', { account: A, name: 'Sparen', target: 'savings' })).state
  assert.deepEqual([on(s, '2026-02-02'), on(s, '2026-02-10'), on(s, '2026-02-11'), on(s, TODAY)], [[99000, 500000], [99000, 500500], [79000, 520500], [68000, 530900]])
  assert.deepEqual(s.wealth.history.slice(0, -6).map((h) => h.accounts + h.savings), total.slice(0, -6), 'moving an account changes no total')
  assert.equal(s.wealth.year - change, 10000, 'only the transfer that has now a destination is no longer missing')
  assert.deepEqual([s.savings.balance, s.savings.balance, s.savings.interestTotal], [530900, 530900, 900])
  assert.deepEqual(s.savings.log.map((l) => [l.date, l.cents, l.note]), [['2026-03-05', 10000, 'Sparen'], ['2026-02-28', 400, 'Interest, ING'], ['2026-02-11', 20000, 'Erika Muster'], ['2026-02-03', 500, 'Interest, ING']])
  s = (await send('/undo')).state
  s = (await edit('account.kind', { account: B, kind: 'bank' })).state
  assert.deepEqual(on(s, TODAY)[1], 0)
  assert.match((await edit('account.kind', { account: 'nobody', kind: 'savings' })).error, /no longer exists/)
  assert.match((await edit('account.kind', { account: B, kind: 'x' })).error, /cannot be/)
})

test('statements of the same bank replace the calculation, which goes on after them', async () => {
  const { add, edit } = start()
  await edit('phase.add', { bank: 'ING-DiBa', rate: 3.65, from: '2026-01-01' })
  await edit('move.add', { kind: 'in', amount: 4000, date: '2026-01-01' })
  await edit('move.add', { kind: 'in', amount: 77, date: '2026-02-20' })
  await edit('savings.plan', { amount: 50, day: 1, from: '2026-02-01' })
  await add(B, 'ING', EXTRA)
  const s = (await edit('account.kind', { account: B, kind: 'savings' })).state
  assert.equal(s.wealth.accounts[0].track, 1)
  // 5.209,00 on 28.02., then the Sparplan of March and no interest credited yet
  assert.deepEqual([s.savings.balance, s.savings.balance, s.savings.replaced, s.savings.accrued], [525900, 525900, 1, Math.round(520900 * 0.0001 + 525900 * 0.0001 * 10)])
  assert.equal(on(s, '2026-01-01')[1], 400000, 'the time before the statements stays as entered')
  assert.equal(s.savings.interestTotal, 1240 + 900 + s.savings.accrued - 1240 % 1, 'January calculated, February from the statement')
})

test('another bank runs next to the first one, unless the user says it is the same money', async () => {
  const { add, edit } = start()
  await edit('phase.add', { bank: 'VW Bank', rate: 0, from: '2026-01-01' })
  await edit('savings.balance', { value: 1000 })
  await add(B, 'ING', EXTRA)
  let r = await edit('account.kind', { account: B, kind: 'savings' })
  assert.match(r.message, /next to what you have/)
  assert.deepEqual([r.state.savings.tracks.map((t) => [t.bank, t.balance]), r.state.savings.balance, on(r.state, TODAY)], [[['VW Bank', 100000], ['ING', 520900]], 620900, [0, 620900]])
  r = await edit('track.join', { track: 2, into: 1 })
  // The balance typed in today is newer than the statement.
  assert.deepEqual([r.state.savings.tracks.length, r.state.savings.balance, on(r.state, '2026-03-01')[1]], [1, 100000, 520900])
  r = await edit('track.split', { account: B })
  assert.deepEqual(r.state.savings.tracks.map((t) => t.balance), [100000, 520900])
  assert.match((await edit('track.split', { account: A })).error, /not Tagesgeld/)
  assert.match((await edit('track.join', { track: 9, into: 1 })).error, /no longer exists/)
})

const row = (date: string, name: string, amount: string, balance: string) => `${date};${name};Buchung;x;${amount};${balance}`
test('imported banks keep their own balance and rate, also while a new bank begins', async () => {
  const { add, edit, send } = start(), C = 'DE12500105170000000003'
  await add(A, 'Sparda', [row('01.09.2025', 'Einzahlung', '1000,00', '1.000,00')])
  await add(B, 'VW Bank', [row('10.01.2026', 'Einzahlung', '7000,00', '7.000,00')])
  await add(C, 'DKB', [row('01.02.2026', 'Einzahlung', '5000,00', '5.000,00'), row('06.03.2026', 'Auszahlung', '-5000,00', '0,00')])
  for (const account of [A, B, C]) await edit('account.kind', { account, kind: 'savings' })
  let s = (await edit('phase.add', { track: 'new', bank: 'Bank Neu', rate: 4, from: '2026-03-02' })).state
  assert.deepEqual(s.savings.tracks.map((t) => [t.bank, t.balance]), [['Sparda', 100000], ['VW Bank', 700000], ['DKB', 0], ['Bank Neu', 0]])
  assert.deepEqual([on(s, '2026-03-01')[1], on(s, '2026-03-03')[1], on(s, TODAY)[1]], [1300000, 1300000, 800000], 'nothing vanishes when Bank Neu begins')
  // Each has its own rate, balance and Sparplan.
  s = (await edit('phase.add', { track: 2, bank: 'VW Bank', rate: 3.65, from: '2026-01-10' })).state
  await edit('savings.balance', { track: 4, value: 5000 })
  s = (await edit('savings.plan', { track: 4, amount: 100, day: 15 })).state
  const vw = s.savings.tracks[1]
  assert.deepEqual([vw.current!.rate, vw.balance > 700000, vw.plan.cents, s.savings.tracks[3].balance, s.savings.tracks[3].plan.cents], [3.65, true, 0, 500000, 10000])
  assert.deepEqual([s.savings.balance, s.savings.history.at(-1)!.parts], [s.savings.tracks.reduce((n, t) => n + t.balance, 0), s.savings.tracks.map((t) => t.balance)])
  assert.equal(on(s, TODAY)[1], s.savings.balance)
  await send('/undo'); await edit('track.remove', { track: 4 })
  assert.match((await edit('track.remove', { track: 1 })).error, /statements first/)
  // Two banks whose money went on to a third without statements, while a third account is still covered
  await edit('phase.add', { track: 'new', bank: 'Bank Neu', rate: 0, from: '2026-03-02' })
  await edit('phase.set', { id: (await send('/refresh')).state.savings.tracks[1].phases[0].id, field: 'rate', value: 0 })
  for (const track of [2, 3]) s = (await edit('track.join', { track, into: 4 })).state
  assert.deepEqual([s.savings.tracks.map((t) => [t.bank, t.accounts.length]), on(s, '2026-02-10')[1]], [[['Sparda', 1], ['Bank Neu', 2]], 100000 + 500000], 'one after the other: DKB follows VW Bank')
})

test('a withdrawal comes from the account that had the money, not from the new bank of the same name', async () => {
  const { add, edit } = start()
  // One name for both: money back from the old Tagesgeld, whose last statement does not show it yet, and on to the new one
  await add(A, 'DKB', [row('01.02.2026', 'Einzahlung', '100,00', '100,00'), row('04.03.2026', 'Erika Muster', '5000,00', '5.100,00'), row('06.03.2026', 'Erika Muster', '-4900,00', '200,00')])
  await add(B, 'VW Bank', [row('10.01.2026', 'Einzahlung', '5000,00', '5.000,00'), row('28.02.2026', 'Zinsen', '0,00', '5.000,00')])
  await edit('phase.add', { bank: 'Bank Neu', rate: 0, from: '2026-03-02' })
  await edit('account.kind', { account: B, kind: 'savings' })
  const s = (await edit('transfer.route', { account: A, name: 'x', target: 'savings' })).state
  assert.deepEqual(s.savings.tracks.map((t) => [t.bank, t.balance]), [['Bank Neu', 490000], ['VW Bank', 0]])
  assert.ok(s.savings.history.every((h) => h.parts.every((p) => p >= 0)))
})

test('a transfer that the Tagesgeld statement would have to show does not count on top of it', async () => {
  const { add, edit } = start()
  // The Tagesgeld left on 20.02.; what arrived on 02.03. came from elsewhere, and the statement goes on to 06.03.
  await add(B, 'VW Bank', [row('10.01.2026', 'Einzahlung', '5007,00', '5.007,00'), row('20.02.2026', 'An Erika', '-5007,00', '0,00'), row('06.03.2026', 'Zinsen', '3,00', '3,00')])
  await add(A, 'DKB', [row('01.02.2026', 'Einzahlung', '100,00', '100,00'), row('02.03.2026', 'Erika Muster', '5000,00', '5.100,00'), row('07.03.2026', 'Erika Muster', '-40,00', '5.060,00')])
  await edit('account.kind', { account: B, kind: 'savings' })
  const s = (await edit('transfer.route', { account: A, name: 'x', target: 'savings' })).state
  assert.deepEqual([s.savings.balance, s.savings.log.map((l) => l.cents)], [4300, [4000, 300, -500700, 500700]])
})

test('money that is nowhere for some days stays in the total until it turns up again', async () => {
  const { add, edit } = start()
  // It leaves the Tagesgeld on 10.02. for a bank without statements, and reaches the current account on 19.02.
  await add(B, 'VW Bank', [row('10.01.2026', 'Einzahlung', '5007,00', '5.007,00'), row('10.02.2026', 'An Erika Luise Muster', '-5007,00', '0,00'), row('06.03.2026', 'Zinsen', '3,00', '3,00')])
  await add(A, 'DKB', [row('01.02.2026', 'Einzahlung', '100,00', '100,00'), row('19.02.2026', 'Von Erika Muster', '5000,00', '5.100,00'), row('01.03.2026', 'Erika Muster', '-300,00', '4.800,00')])
  let s = (await edit('account.kind', { account: B, kind: 'savings' })).state
  assert.deepEqual(s.spending.payments, [], 'the full name is the same person')
  const days = () => ['2026-02-09', '2026-02-10', '2026-02-18', '2026-02-19', '2026-03-05'].map((d) => on(s, d))
  const want = [[10000, 500700], [510000, 0], [510000, 0], [510000, 0], [480000, 0]]
  assert.deepEqual(days(), want)
  s = (await edit('transfer.route', { account: A, name: 'x', target: 'savings' })).state
  assert.deepEqual(days(), want, 'also when the wrong account was chosen for it')
  // With the statements of the bank in between it is counted there, and only once.
  s = await add('DE12500105170000000003', 'Sparda', [row('11.02.2026', 'Erika Muster', '5007,00', '5.007,00'), row('19.02.2026', 'Erika Muster', '-5000,00', '7,00')])
  assert.deepEqual([on(s, '2026-02-10'), on(s, '2026-02-15'), on(s, '2026-02-19')], [[510700, 0], [510700, 0], [510700, 0]])
})

test('lines from statements can be changed, left out and brought back', async () => {
  const { add, edit, send } = start()
  await add(B, 'VW Bank', [row('10.01.2026', 'Einzahlung', '5000,00', '5.000,00'), row('20.02.2026', 'Auszahlung', '-1000,00', '4.000,00'), row('20.02.2026', 'Auszahlung', '-1000,00', '3.000,00')])
  let s = (await edit('account.kind', { account: B, kind: 'savings' })).state
  assert.equal(s.savings.balance, 300000)
  const [second, first] = s.savings.log, set = async (line: string, field: string, value?: unknown) => (await edit('line.set', { line, field, value }))
  assert.notEqual(first.line, second.line, 'two equal bookings are two lines')
  s = (await set(second.line!, 'skip', true)).state
  assert.deepEqual([s.savings.balance, on(s, '2026-02-19')[1], s.savings.log[0].skipped, s.savings.log.length], [400000, 500000, 'you', 3])
  s = (await set(second.line!, 'skip', false)).state
  s = (await set(first.line!, 'cents', 900.5)).state
  assert.deepEqual([s.savings.balance, s.savings.log[1].cents, s.savings.log[1].edited], [309950, -90050, true])
  s = (await set(first.line!, 'date', '2026-02-10')).state
  assert.deepEqual([on(s, '2026-02-09')[1], on(s, '2026-02-10')[1], on(s, '2026-02-20')[1]], [500000, 409950, 309950])
  s = (await send('/undo')).state
  assert.equal(on(s, '2026-02-10')[1], 500000)
  s = (await set(first.line!, 'reset')).state
  assert.deepEqual([s.savings.balance, s.savings.log[1].edited], [300000, false])
  assert.match((await set('booking|x|1', 'skip', true)).error, /no longer exists/)
  assert.match((await set(first.line!, 'date', '2027-01-01')).error, /future/)
  assert.equal(s.wealth.accounts[0].files, 1)
})

test('a withdrawal that no account had the money for is shown, but not counted until the user says so', async () => {
  const { add, edit } = start()
  await edit('phase.add', { bank: 'Bank Neu', rate: 0, from: '2026-03-01' })
  await add(A, 'DKB', [row('01.02.2026', 'Einzahlung', '100,00', '100,00'), row('04.03.2026', 'Erika Muster', '5000,00', '5.100,00'), row('06.03.2026', 'Erika Muster', '-300,00', '4.800,00')])
  let s = (await edit('transfer.route', { account: A, name: 'x', target: 'savings' })).state
  assert.deepEqual([s.savings.balance, s.savings.log.map((l) => [l.cents, l.skipped])], [30000, [[30000, null], [-500000, 'missing']]])
  s = (await edit('line.set', { line: s.savings.log[1].line, field: 'skip', value: false })).state
  assert.equal(s.savings.balance, -470000)
})

test('a Tagesgeld balance can be corrected for a day in the past', async () => {
  const { add, edit } = start()
  await edit('phase.add', { bank: 'Bank Neu', rate: 0, from: '2026-01-01' })
  await edit('move.add', { kind: 'in', amount: 1000, date: '2026-01-01' })
  await edit('move.add', { kind: 'out', amount: 400, date: '2026-03-01' })
  let r = await edit('savings.balance', { value: 1500, date: '2026-02-01' })
  assert.match(r.message, /on 01\.02\.2026/)
  assert.deepEqual([on(r.state, '2026-01-31')[1], on(r.state, '2026-02-01')[1], r.state.savings.balance], [100000, 150000, 110000])
  const line = r.state.savings.log.find((l) => l.kind === 'set')!
  assert.deepEqual([line.cents, line.total], [50000, 150000])
  r = await edit('move.set', { id: line.id, field: 'cents', value: 1200 })
  assert.equal(r.state.savings.balance, 80000)
  assert.match((await edit('savings.balance', { value: 100, date: '2026-02-01' })).error, /later withdrawal/)
  assert.match((await edit('savings.balance', { value: 100, date: '2026-03-11' })).error, /future/)
  await add(B, 'ING', EXTRA)
  const track = (await edit('account.kind', { account: B, kind: 'savings' })).state.savings.tracks.at(-1)!.id
  assert.match((await edit('savings.balance', { track, value: 100, date: '2026-02-10' })).error, /Statements of ING cover 10\.02\.2026/)
  assert.equal((await edit('savings.balance', { track, value: 100, date: '2026-03-02' })).state.savings.tracks.at(-1)!.balance, 10000)
})

test('the update gives older accounts at other banks a track of their own', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kst-')), path = join(dir, 'k.db')
  try {
    const old = new Db(path)
    // Back to the tables of the released version
    old.sql.exec(`DROP TABLE balances; DROP TABLE line_edits; DROP TABLE phases; DROP TABLE moves; DROP TABLE savings_plans; DROP TABLE savings_accounts;
      CREATE TABLE phases (id INTEGER PRIMARY KEY, bank TEXT NOT NULL, rate REAL NOT NULL, from_date TEXT NOT NULL UNIQUE, until_date TEXT);
      CREATE TABLE moves (id INTEGER PRIMARY KEY, date TEXT NOT NULL, kind TEXT NOT NULL, cents INTEGER NOT NULL, note TEXT NOT NULL);
      CREATE TABLE savings_plans (from_date TEXT PRIMARY KEY, cents INTEGER NOT NULL, day INTEGER NOT NULL);
      CREATE TABLE savings_accounts (account TEXT PRIMARY KEY, joined INTEGER);
      INSERT INTO phases VALUES (7, 'ING', 3, '2026-01-01', NULL); INSERT INTO moves VALUES (3, '2026-01-01', 'in', 5, 'x'); INSERT INTO savings_plans VALUES ('2026-01-01', 100, 2)`)
    const file = (iban: string, bank: string, from: string, joined: number | null) => {
      old.run(`INSERT INTO files (name, source, hash, added, bank, iban, from_date, to_date, closing) VALUES ('x', 'upload', ?, '2026-01-01', ?, ?, ?, '2026-02-01', 1)`, iban, bank, iban, from)
      old.run('INSERT INTO savings_accounts VALUES (?, ?)', iban, joined)
    }
    file('old', 'VW Bank', '2025-01-01', 1); file('same', 'ING-DiBa', '2025-06-01', null); file('told', 'Sparda', '2026-01-15', 1); file('apart', 'DKB', '2026-01-15', 0)
    old.sql.exec('PRAGMA user_version = 7'); old.sql.close()
    const db = new Db(path)
    assert.deepEqual(db.all('SELECT account, track FROM savings_accounts ORDER BY account').map((r) => [r.account, r.track]), [['apart', 3], ['old', 2], ['same', 1], ['told', 1]])
    assert.deepEqual({ ...db.get('SELECT * FROM phases')! }, { id: 7, track: 1, bank: 'ING', rate: 3, from_date: '2026-01-01', until_date: null })
    assert.deepEqual([db.get('SELECT track FROM moves')!.track, db.get('SELECT track FROM savings_plans')!.track], [1, 1])
    db.sql.close()
  } finally { rmSync(dir, { recursive: true }) }
})

test('after switching to a bank without statements the money moves on once', async () => {
  const { add, edit } = start()
  await edit('phase.add', { bank: 'ING', rate: 0, from: '2026-01-01' })
  await add(B, 'ING', EXTRA)
  await edit('account.kind', { account: B, kind: 'savings' })
  const s = (await edit('phase.add', { bank: 'VW Bank', rate: 0, from: '2026-03-05' })).state
  assert.deepEqual([on(s, '2026-03-04')[1], on(s, TODAY)[1], s.savings.balance], [520900, 520900, 520900])
})

test('a yearly Tagesgeld statement does not stretch the months that spending is averaged over', async () => {
  const { add, edit } = start()
  await add(A, 'DKB', GIRO)
  await add(B, 'ING', ['01.03.2025;ING;Zinsen;x;1,00;101,00', '09.03.2026;ING;Zinsen;x;1,00;102,00'])
  const s = (await edit('account.kind', { account: B, kind: 'savings' })).state
  assert.deepEqual([s.spending.from, s.spending.everyday], ['2025-03-01', { from: '2026-02-02', upTo: '2026-03-05' }])
})

test('the portfolio has a bank, and undo brings the old one back', async () => {
  const { edit, send } = start()
  await edit('portfolio.bank', { value: 'ING' })
  assert.equal((await edit('portfolio.bank', { value: 'Sparda' })).state.portfolio.bank, 'Sparda')
  assert.equal((await send('/undo')).state.portfolio.bank, 'ING')
  assert.equal((await edit('portfolio.bank', { value: null })).state.portfolio.bank, null)
})

test('bank names are compared loosely', () => {
  assert.ok(sameBank('ING', 'ING-DiBa') && sameBank('VW Bank', 'vw bank') && sameBank('Sparda-Bank BW', 'Sparda'))
  assert.ok(sameBank('Kontoauszug – Beispiel Tagesgeld', 'Beispiel'))
  assert.ok(!sameBank('Bank Eins', 'Bank Zwei') && !sameBank('DKB', 'ING'))
})
