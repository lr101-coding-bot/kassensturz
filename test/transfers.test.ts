import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/server/app.ts'
import { Db } from '../src/server/db.ts'
import type { State } from '../src/shared/types.ts'

const TODAY = '2026-03-10', A = 'DE12500105170000000001', B = 'DE12500105170000000002'
const start = () => {
  const app = createApp({ db: new Db(':memory:'), today: () => TODAY, prices: { history: async () => { throw new Error() }, find: async () => { throw new Error() } } })
  const send = async (path: string, body: unknown) => {
    const form = body instanceof FormData
    const res = await app.request(`http://app.test/api${path}`, { method: 'POST', headers: { 'x-kassensturz': '1', ...(form ? {} : { 'content-type': 'application/json' }) }, body: form ? body : JSON.stringify(body) })
    return (await res.json()) as { state: State; message: string; error: string }
  }
  return {
    edit: (name: string, body: unknown) => send(`/edit/${name}`, body),
    /** Rows are date, name, type, purpose, amount, balance */
    add: async (iban: string, bank: string, rows: string[]) => {
      const form = new FormData()
      form.append('file', new File([`IBAN;${iban}\nBank;${bank}\nKunde;Erika Muster\n\nBuchung;Name;Buchungstext;Verwendungszweck;Betrag;Saldo\n${rows.join('\n')}\n`], `${bank}${rows[0]}.csv`))
      return (await send('/statements', form)).state
    },
  }
}
const on = (s: State, d: string) => s.wealth.history.find((h) => h.date === d)!

test('both sides of a transfer become one, and the total does not dip while it is on its way', async () => {
  const { add } = start()
  await add(A, 'ING', ['02.02.2026;Laden Eins;Lastschrift;x;-10,00;990,00', '06.02.2026;Erika Muster;Überweisung;Haushalt;-500,00;490,00', '20.02.2026;Laden Eins;Lastschrift;x;-10,00;480,00'])
  const s = await add(B, 'Sparda', ['02.02.2026;Laden Zwei;Lastschrift;x;-10,00;90,00', '09.02.2026;E. Muster;Gutschrift;Haushalt;500,00;590,00', '20.02.2026;Laden Zwei;Lastschrift;x;-10,00;580,00'])
  assert.deepEqual(s.spending.transfers, [{ date: '2026-02-06', arrived: '2026-02-09', name: 'Haushalt', cents: 50000, from: `account:${A}`, to: `account:${B}`, account: A }])
  assert.equal(s.spending.income.length, 0, 'the other half is not income, though the name is spelled differently')
  assert.deepEqual(['2026-02-05', '2026-02-06', '2026-02-08', '2026-02-09'].map((d) => on(s, d).accounts), [108000, 108000, 108000, 108000])
})

test('two equal transfers are paired one to one, a purchase of the same amount stays a purchase', async () => {
  const { add } = start()
  await add(A, 'ING', ['02.02.2026;Erika Muster;Überweisung;Eins;-50,00;950,00', '03.02.2026;Erika Muster;Überweisung;Zwei;-50,00;900,00', '04.02.2026;ALDI SUED;Lastschrift;x;-50,00;850,00'])
  const s = await add(B, 'Sparda', ['01.02.2026;x;Lastschrift;x;-1,00;100,00', '02.02.2026;Erika Muster;Gutschrift;Zwei;50,00;150,00'])
  assert.deepEqual(s.spending.transfers.map((t) => [t.name, t.to]), [['Eins', null], ['Zwei', `account:${B}`]])
  assert.equal(s.spending.payments.filter((p) => p.store === 'Aldi').length, 1)
})

test('transfers to Tagesgeld become its deposits and replace the assumed Sparplan', async () => {
  const { add, edit } = start()
  await edit('phase.add', { bank: 'VW', rate: 0, from: '2026-01-01' })
  await edit('savings.plan', { amount: 100, day: 3, from: '2026-01-01' })
  await edit('move.add', { kind: 'in', amount: 40, date: '2026-01-20' })
  // The Sparplan was skipped in February, and 40 € were entered by hand already.
  let s = await add(A, 'DKB', ['30.12.2025;Erika Muster;Überweisung;Tagesgeld;-70,00;1.000,00', '05.01.2026;Erika Muster;Dauerauftrag;Tagesgeld;-120,00;880,00', '21.01.2026;Erika Muster;Überweisung;Tagesgeld;-40,00;840,00', '28.02.2026;ALDI;Lastschrift;x;-10,00;830,00'])
  assert.deepEqual([s.savings.balance, s.savings.linked, s.spending.transfers[0].to], [34000, false, null], 'nothing changes before the destination is chosen')
  s = (await edit('transfer.route', { account: A, name: 'Tagesgeld', target: 'savings' })).state
  assert.deepEqual(s.savings.log.map((l) => [l.date, l.kind, l.cents]), [['2026-03-03', 'plan', 10000], ['2026-01-20', 'move', 4000], ['2026-01-05', 'transfer', 12000]])
  assert.deepEqual([s.savings.balance, s.savings.tooOld], [26000, 1])
  const total = (d: string) => on(s, d).accounts + on(s, d).savings
  assert.equal(total('2026-01-05'), total('2026-01-04'), 'moving money changes nothing in total')
  s = (await edit('transfer.route', { account: A, name: 'Tagesgeld', target: '' })).state
  assert.equal(s.savings.balance, 34000)
  assert.match((await edit('transfer.route', { account: A, name: 'Tagesgeld', target: `account:${A}` })).error, /cannot be chosen/)
})

test('money sent to an account whose newest statement is missing is not lost', async () => {
  const { add, edit } = start()
  await add(B, 'Sparda', ['01.01.2026;x;Lastschrift;x;-1,00;101,00', '31.01.2026;x;Lastschrift;x;-1,00;100,00'])
  await add(A, 'ING', ['01.02.2026;x;Lastschrift;x;-1,00;1.000,00', '10.02.2026;Erika Muster;Überweisung;Haushalt;-300,00;700,00'])
  let s = (await edit('transfer.route', { account: A, name: 'Haushalt', target: `account:${B}` })).state
  assert.deepEqual([on(s, '2026-02-09').accounts, on(s, '2026-02-10').accounts, s.wealth.accounts.find((a) => a.id === B)!.since], [110000, 110000, 30000])
  s = await add(B, 'Sparda', ['11.02.2026;Erika Muster;Gutschrift;Haushalt;300,00;400,00', '12.02.2026;x;Lastschrift;x;-1,00;399,00'])
  assert.deepEqual([on(s, '2026-02-10').accounts, on(s, '2026-02-12').accounts, s.wealth.accounts.find((a) => a.id === B)!.since], [110000, 109900, 0])
})
