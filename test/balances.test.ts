import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/server/app.ts'
import { Db } from '../src/server/db.ts'
import type { State } from '../src/shared/types.ts'

const TODAY = '2026-03-10', A = 'DE12500105170000000001', B = 'DE12500105170000000002'
const start = () => {
  const app = createApp({ db: new Db(':memory:'), today: () => TODAY, prices: { history: async () => { throw new Error() }, find: async () => { throw new Error() } } })
  const send = async (method: string, path: string, body?: unknown) => {
    const form = body instanceof FormData
    const res = await app.request(`http://a/api${path}`, { method, headers: { 'x-kassensturz': '1', ...(form ? {} : { 'content-type': 'application/json' }) }, body: form ? body : JSON.stringify(body ?? {}) })
    return (await res.json()) as { state: State; error: string }
  }
  return {
    send, edit: (name: string, body: unknown) => send('POST', `/edit/${name}`, body),
    add: async (iban: string, bank: string, rows: string[]) => {
      const form = new FormData(), saldo = rows[0].split(';').length > 5
      form.append('file', new File([`IBAN;${iban}\nBank;${bank}\nKunde;Erika Muster\n\nBuchung;Name;Buchungstext;Verwendungszweck;Betrag${saldo ? ';Saldo' : ''}\n${rows.join('\n')}\n`], `${bank}${rows[0]}.csv`))
      const r = await send('POST', '/statements', form)
      assert.ok(r.state, r.error)
      return r.state
    },
  }
}
const FEB = ['02.02.2026;ALDI;Lastschrift;x;-10,00;990,00', '20.02.2026;ALDI;Lastschrift;x;-10,00;980,00']
const on = (s: State, d: string) => s.wealth.history.find((h) => h.date === d)!
const all = (s: State, ...days: string[]) => days.map((d) => { const h = on(s, d); assert.equal(h.accounts, h.parts.reduce((n, p) => n + p, 0)); return h.accounts })

test('a balance entered for a bank account holds from its day until the next statement', async () => {
  const { add, edit, send } = start()
  await add(A, 'DKB', FEB)
  let s = (await edit('account.balance', { account: A, value: -50.5, date: '2026-03-01' })).state
  assert.deepEqual(all(s, '2026-02-28', '2026-03-01', TODAY), [98000, -5050, -5050], 'an account may be overdrawn')
  assert.deepEqual([s.wealth.accounts[0].balance, s.wealth.accounts[0].corrections], [-5050, [{ date: '2026-03-01', cents: -5050, used: true }]])
  s = (await edit('account.balance', { account: A, value: 700 })).state
  assert.deepEqual(all(s, '2026-03-09', TODAY), [-5050, 70000])
  assert.deepEqual(all((await send('POST', '/undo')).state, TODAY), [-5050])

  assert.match((await edit('account.balance', { account: A, value: 1, date: '2026-02-10' })).error, /covers 10\.02\.2026.*after 20\.02\.2026/)
  assert.match((await edit('account.balance', { account: A, value: 1, date: '2026-01-10' })).error, /begin on 02\.02\.2026/)
  assert.match((await edit('account.balance', { account: A, value: 1, date: '2026-03-11' })).error, /future/)
  assert.match((await edit('account.balance', { account: 'nobody', value: 1 })).error, /no longer exists/)

  s = await add(A, 'DKB', ['04.03.2026;ALDI;Lastschrift;x;-10,00;970,00', '06.03.2026;ALDI;Lastschrift;x;-10,00;960,00'])
  assert.deepEqual(all(s, '2026-03-01', '2026-03-03', '2026-03-04', TODAY), [-5050, -5050, 97000, 96000], 'a statement that begins later takes over')
  await edit('account.uncorrect', { account: A, date: '2026-03-01' })
  s = await add(A, 'DKB', ['20.02.2026;ALDI;Lastschrift;x;-10,00;980,00', '04.03.2026;ALDI;Lastschrift;x;-10,00;970,00'])
  assert.deepEqual([all(s, '2026-03-01', TODAY), s.wealth.accounts[0].corrections], [[98000, 96000], []])
})

test('an account without a printed balance gets one, also for the days before', async () => {
  const { add, edit, send } = start()
  let s = await add(A, 'DKB', ['02.02.2026;ALDI;Lastschrift;x;-10,00', '20.02.2026;ALDI;Lastschrift;x;-20,00'])
  assert.deepEqual([s.wealth.accounts[0].balance, s.wealth.history], [null, []])
  s = (await edit('account.balance', { account: A, value: 500, date: '2026-02-10' })).state
  assert.deepEqual([all(s, '2026-02-02', '2026-02-19', '2026-02-20', TODAY), s.wealth.accounts[0].balance], [[50000, 50000, 48000, 48000], 48000])
  s = await add(A, 'DKB', ['01.03.2026;ALDI;Lastschrift;x;-5,00'])
  assert.deepEqual(all(s, TODAY), [47500], 'later bookings are added')
  assert.equal((await send('DELETE', `/accounts/${A}`)).state.wealth.accounts.length, 0)
  assert.equal((await add(A, 'DKB', ['02.02.2026;ALDI;Lastschrift;x;-10,00'])).wealth.accounts[0].balance, null, 'removed with its account')
})

test('money sent after the last statement is not added on top of a balance entered later', async () => {
  const { add, edit } = start()
  await add(A, 'DKB', ['02.02.2026;Erika Muster;Überweisung;x;-10,00;990,00', '05.03.2026;Erika Muster;Überweisung;Umbuchung;-100,00;890,00'])
  await add(B, 'ING', FEB)
  let s = (await edit('transfer.route', { account: A, name: 'Umbuchung', target: `account:${B}` })).state
  const ing = () => { const a = s.wealth.accounts.find((x) => x.id === B)!; return [a.balance, a.since] }
  assert.deepEqual([ing(), on(s, TODAY).parts.reduce((n, p) => n + p, 0)], [[98000, 10000], 197000])
  s = (await edit('account.balance', { account: B, value: 1200, date: '2026-03-06' })).state
  assert.deepEqual([ing(), on(s, TODAY).accounts], [[120000, 0], 209000])
  await edit('account.uncorrect', { account: B, date: '2026-03-06' })
  s = (await edit('account.balance', { account: B, value: 1000, date: '2026-03-01' })).state
  assert.deepEqual(ing(), [100000, 10000], 'money sent after that day still comes on top')
  s = (await edit('account.kind', { account: B, kind: 'savings' })).state
  assert.equal(s.savings.balance, 108000, 'Tagesgeld keeps its own corrections')
  assert.match((await edit('account.balance', { account: B, value: 1 })).error, /Tagesgeld/)
})
