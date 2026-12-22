import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sameBank } from '../src/server/accounts.ts'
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
  assert.deepEqual([s.savings.balance, s.savings.total, s.savings.interestTotal], [530900, 530900, 900])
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
  assert.equal(s.wealth.accounts[0].joined, true)
  // 5.209,00 on 28.02., then the Sparplan of March and no interest credited yet
  assert.deepEqual([s.savings.balance, s.savings.total, s.savings.replaced, s.savings.accrued], [525900, 525900, 1, Math.round(520900 * 0.0001 + 525900 * 0.0001 * 10)])
  assert.equal(on(s, '2026-01-01')[1], 400000, 'the time before the statements stays as entered')
  assert.equal(s.savings.interestTotal, 1240 + 900 + s.savings.accrued - 1240 % 1, 'January calculated, February from the statement')
})

test('another bank is added as a separate account, unless the user says it is the same', async () => {
  const { add, edit } = start()
  await edit('phase.add', { bank: 'VW Bank', rate: 0, from: '2026-01-01' })
  await edit('savings.balance', { value: 1000 })
  await add(B, 'ING', EXTRA)
  let r = await edit('account.kind', { account: B, kind: 'savings' })
  assert.match(r.message, /in addition/)
  assert.deepEqual([r.state.savings.balance, r.state.savings.total, on(r.state, TODAY)], [100000, 620900, [0, 620900]])
  r = await edit('account.joined', { account: B, on: true })
  // The balance typed in today is newer than the statement.
  assert.deepEqual([r.state.savings.total, on(r.state, '2026-03-01')[1]], [100000, 520900])
  assert.match((await edit('account.joined', { account: A, on: true })).error, /not Tagesgeld/)
})

test('after switching to a bank without statements the money moves on once', async () => {
  const { add, edit } = start()
  await edit('phase.add', { bank: 'ING', rate: 0, from: '2026-01-01' })
  await add(B, 'ING', EXTRA)
  await edit('account.kind', { account: B, kind: 'savings' })
  const s = (await edit('phase.add', { bank: 'VW Bank', rate: 0, from: '2026-03-05' })).state
  assert.deepEqual([on(s, '2026-03-04')[1], on(s, TODAY)[1], s.savings.total], [520900, 520900, 520900])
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
  assert.ok(!sameBank('Bank Eins', 'Bank Zwei') && !sameBank('DKB', 'ING'))
})
