import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from '../src/parsers/index.ts'
import { createApp } from '../src/server/app.ts'
import { Db } from '../src/server/db.ts'
import type { State } from '../src/shared/types.ts'

const TODAY = '2026-03-10', A = 'DE12500105170000000001', text = (s: string) => new TextEncoder().encode(s)
const quoted = (rows: string[][]) => '\uFEFF' + rows.map((r) => r.map((c) => `"${c}"`).join(',')).join('\r\n')
type Line = [date: string, name: string, type: string, net: string, balance: string, more?: { currency?: string; id?: string; ref?: string; impact?: string; status?: string; item?: string }]
/** The activity export, newest first as PayPal writes it */
const activity = (lines: Line[]) => quoted([['Datum', 'Uhrzeit', 'Zeitzone', 'Name', 'Typ', 'Status', 'Währung', 'Brutto', 'Gebühr', 'Netto', 'Transaktionscode', 'Artikelbezeichnung', 'Zugehöriger Transaktionscode', 'Guthaben', 'Auswirkung auf Guthaben'],
  ...lines.map(([d, name, type, net, balance, m = {}], i) => [d, '10:00:00', 'CET', name, type, m.status ?? 'Abgeschlossen', m.currency ?? 'EUR', net, '0,00', net, m.id ?? `T${i}`, m.item ?? '', m.ref ?? '', balance, m.impact ?? (net.startsWith('-') ? 'Soll' : 'Haben')]).reverse()])
const PP = activity([
  ['02.02.2026', 'Gartenmarkt Beispiel GmbH', 'Bestellung', '', '', { impact: 'Memo' }],
  ['02.02.2026', 'Gartenmarkt Beispiel GmbH', 'Allgemeine Autorisierung', '-40,00', '0,00', { impact: 'Memo' }],
  ['02.02.2026', 'Gartenmarkt Beispiel GmbH', 'PayPal Express-Zahlung', '-40,00', '-40,00', { id: 'G', item: 'Gießkanne' }],
  ['02.02.2026', '', 'Bankgutschrift auf PayPal-Konto ', '40,00', '0,00', { ref: 'G', status: 'Ausstehend' }],
  ['05.02.2026', 'Max Beispiel', 'Handyzahlung', '30,00', '30,00'],
  ['06.02.2026', 'Spotify AB', 'Zahlung im Einzugsverfahren mit Zahlungsrechnung', '-10,00', '20,00'],
  ['10.02.2026', 'Bookshop Example Ltd', 'PayPal Express-Zahlung', '-15,00', '-15,00', { currency: 'USD', id: 'U' }],
  ['10.02.2026', '', 'Allgemeine Währungsumrechnung', '15,00', '0,00', { currency: 'USD', ref: 'U' }],
  ['10.02.2026', '', 'Allgemeine Währungsumrechnung', '-13,50', '6,50', { ref: 'U' }],
  ['12.02.2026', 'Gartenmarkt Beispiel GmbH', 'Rückzahlung', '12,50', '19,00', { ref: 'G' }],
  ['15.02.2026', '', 'Von Nutzer eingeleitete Abbuchung', '-12,50', '6,50'],
  ['08.03.2026', 'Spotify AB', 'Zahlung im Einzugsverfahren mit Zahlungsrechnung', '-16,50', '-10,00'],
  ['08.03.2026', '', 'Bankgutschrift auf PayPal-Konto', '10,00', '0,00'],
])
const GIRO = ['01.02.2026;Laden;Lastschrift;x;-1,00;999,00', '04.02.2026;PayPal Europe S.a.r.l. et Cie S.C.A;Lastschrift;1034/PP.1234.PP/. Gartenmarkt, Ihr Einkauf bei Gartenmarkt;-40,00;959,00', '17.02.2026;PayPal Europe S.a.r.l. et Cie S.C.A;Gutschrift;Abbuchung vom PayPal-Konto;12,50;971,50', '20.02.2026;PayPal Europe S.a.r.l. et Cie S.C.A;Lastschrift;PP.1234.PP/. Kinokarte, Ihr Einkauf bei Kinokarte;-9,00;962,50', '01.03.2026;Laden;Lastschrift;x;-1,00;961,50']
const start = () => {
  const app = createApp({ db: new Db(':memory:'), today: () => TODAY, prices: { history: async () => { throw new Error() }, find: async () => { throw new Error() } } })
  const add = async (name: string, content: string) => {
    const form = new FormData()
    form.append('file', new File([content], name))
    const r = (await (await app.request('http://a/api/statements', { method: 'POST', headers: { 'x-kassensturz': '1' }, body: form })).json()) as { state: State; error: string }
    assert.ok(r.state, r.error)
    return r.state
  }
  return { paypal: () => add('Download.CSV', PP), giro: () => add('giro.csv', `IBAN;${A}\nBank;DKB\nKunde;Erika Muster\n\nBuchung;Name;Buchungstext;Verwendungszweck;Betrag;Saldo\n${GIRO.join('\n')}\n`) }
}
const spent = (s: State) => Object.fromEntries([...Map.groupBy(s.spending.payments, (p) => p.store)].map(([k, l]) => [k, l.reduce((n, p) => n + p.cents, 0)]))
const on = (s: State, d: string) => s.wealth.history.find((h) => h.date === d)!.accounts

test('PayPal activity as CSV: stores, top-ups, foreign currency and balance', async () => {
  const s = (await readFile('Download.CSV', text(PP))).statement!
  assert.deepEqual([s.bank, s.from, s.to, s.checked, s.closingCents, s.entries.length], ['PayPal', '2026-02-02', '2026-03-08', true, 0, 9])
  assert.deepEqual(s.entries.find((e) => e.name.startsWith('Bookshop')), { date: '2026-02-10', purchasedOn: '2026-02-10', cents: -1350, kind: 'PayPal: PayPal Express-Zahlung', name: 'Bookshop Example Ltd', text: '15,00 USD', iban: '', feeCents: 0 })
})

test('the other export, with a fee, and one in English', async () => {
  const statement = quoted([['Datum', 'Uhrzeit', 'Zeitzone', 'Beschreibung', 'Währung', 'Brutto', 'Entgelt', 'Netto', 'Guthaben', 'Transaktionscode', 'Name', 'Zugehöriger Transaktionscode'],
    ['05.02.2026', '19:24:46', 'Europe/Berlin', 'Allgemeine Zahlung', 'EUR', '120,00', '-2,15', '117,85', '120,85', 'E', 'Verein e.V.', ''], ['05.02.2026', '19:26:51', 'Europe/Berlin', 'Von Nutzer eingeleitete Abbuchung', 'EUR', '-120,85', '0,00', '-120,85', '0,00', 'F', '', '']])
  const s = (await readFile('a.csv', text(statement))).statement!
  assert.deepEqual([s.closingCents, s.checked, s.entries.map((e) => e.cents)], [0, true, [11785, -12085]])
  const resaved = statement.slice(1).split('\r\n').map((l) => `"${l.replace(/^"([^"]*)"/, '$1').replaceAll('"', '""')}"`).join('\r\n')
  assert.deepEqual((await readFile('a.csv', text(resaved))).statement, s, 'opened and saved in Excel')
  const english = quoted([['Date', 'Time', 'TimeZone', 'Name', 'Type', 'Status', 'Currency', 'Gross', 'Fee', 'Net', 'Transaction ID', 'Balance'], ['02/13/2026', '10:00:00', 'CET', 'Shop', 'Express Checkout Payment', 'Completed', 'EUR', '-1,040.00', '0.00', '-1,040.00', 'A', '-1,040.00'], ['03/02/2026', '10:00:00', 'CET', 'Shop', 'Express Checkout Payment', 'Denied', 'EUR', '-5.00', '0.00', '-5.00', 'B', '0.00']])
  assert.deepEqual((await readFile('b.csv', text(english))).statement!.entries.map((e) => [e.date, e.cents]), [['2026-02-13', -104000]])
})

test('the store replaces PayPal, whichever file comes first, and nothing counts twice', async () => {
  for (const order of [['paypal', 'giro'], ['giro', 'paypal']] as const) {
    const app = start()
    await app[order[0]]()
    const s = await app[order[1]]()
    assert.deepEqual(spent(s), { Laden: 200, 'Gartenmarkt Beispiel': 2750, Spotify: 2650, 'Bookshop Example': 1350, Kinokarte: 900 })
    assert.deepEqual(s.spending.income.map((i) => [i.name, i.cents]), [['Max Beispiel', 3000]])
    assert.deepEqual(s.spending.transfers.map((t) => [t.date, t.arrived, t.cents, t.from, t.to]), [
      ['2026-02-04', '2026-02-02', 4000, `account:${A}`, 'account:PayPal'], ['2026-02-15', '2026-02-17', 1250, 'account:PayPal', `account:${A}`],
      ['2026-03-08', null, 1000, `account:${A}`, 'account:PayPal'],
    ])
    // The purchase counts on its day, and the bank's debit two days later changes nothing.
    assert.deepEqual(['2026-02-01', '2026-02-02', '2026-02-03', '2026-02-04', '2026-02-15', '2026-02-16', '2026-02-17'].map((d) => on(s, d)), [99900, 95900, 95900, 95900, 97800, 97800, 97800])
    assert.equal(on(s, TODAY), 96150 - 1000, 'the last top-up is on its way from the bank')
    assert.deepEqual(s.spending.everyday, { from: '2026-02-01', upTo: '2026-03-01' })
  }
})
