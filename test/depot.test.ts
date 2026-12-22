import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isIsin } from '../src/parsers/depot.ts'
import { readFile } from '../src/parsers/index.ts'
import { createApp } from '../src/server/app.ts'
import { Db } from '../src/server/db.ts'
import type { State } from '../src/shared/types.ts'
import { APPLE, bond, cancelled, dividend, dkb, EUROPE, halfYear, ing, list, WORLD } from './depot-files.ts'

const TODAY = '2026-03-10', text = (s: string) => new TextEncoder().encode(s)
const start = (listed = [WORLD, APPLE]) => {
  const found = new Set(listed)
  const quote = (symbol: string) => ({ symbol, name: symbol === 'VWCE.DE' ? 'Vanguard All-World' : 'Apple Inc.', prices: [...['2025-01-02', '2026-01-02', '2026-02-02', '2026-03-02'].map((date) => ({ date, price: 100 })), { date: '2026-03-10', price: 120 }] })
  const prices = { history: async (s: string) => quote(s), find: async (q: string) => { if (!found.has(q)) throw new SyntaxError('not JSON'); return quote(q === WORLD ? 'VWCE.DE' : 'APC.DE') } }
  const db = new Db(':memory:'), app = createApp({ db, today: () => TODAY, prices })
  const send = async (method: string, path: string, body?: unknown) => {
    const form = body instanceof FormData
    const res = await app.request(`http://a/api${path}`, { method, headers: { 'x-kassensturz': '1', ...(form ? {} : { 'content-type': 'application/json' }) }, body: form ? body : body ? JSON.stringify(body) : undefined })
    return (await res.json()) as { state: State; message: string; error: string }
  }
  const upload = (...files: [string, Uint8Array][]) => { const form = new FormData(); for (const [n, b] of files) form.append('file', new File([b as Uint8Array<ArrayBuffer>], n)); return send('POST', '/statements', form) }
  return { db, found, send, upload, edit: (name: string, body: unknown) => send('POST', `/edit/${name}`, body) }
}
const etf = (s: State, isin = WORLD) => { const e = s.portfolio.etfs.find((x) => x.isin === isin)!; return [+e.shares.toFixed(4), e.paidCents] }
const kinds = (s: State) => s.portfolio.trades.map((t) => [t.date, t.kind, +t.shares.toFixed(4), t.cents])

test('ISIN check digit', () => {
  assert.ok([WORLD, APPLE, EUROPE, 'BMG7945E1057'].every(isIsin))
  assert.ok(!isIsin('US0378331006') && !isIsin('DE1250010517') && !isIsin('ADRESSZEILE1'))
})

test('depot documents: purchase, sale, Sparplan list, dividend, and clear reasons for the rest', async () => {
  const read = async (b: Uint8Array) => (await readFile('x.pdf', b)).depot!
  const buy = await read(ing({ shares: 1.53346, price: 32.606318, fee: 0.87, value: 50, day: '15.01.2026', plan: true }))
  assert.deepEqual(buy, { bank: 'ING', title: 'Purchase', from: '2026-01-15', to: '2026-01-15', checked: true, entries: [{ type: 'trade', date: '2026-01-15', isin: WORLD, name: 'Vang.FTSE A.-Wo.U.ETF', shares: 1.53346, cents: 5087, price: 32.606318, ref: '10000001.001', plan: true }] })
  const sale = (await read(ing({ shares: 1200, price: 1.5, fee: 4.9, day: '16.01.2026', sale: true }))).entries[0]
  assert.deepEqual([sale.shares, sale.cents], [-1200, 179510])
  assert.deepEqual((await read(halfYear())).entries.map((e) => [e.date, e.shares, e.cents, e.plan]), [['2026-01-05', 2.2394, 9000, true], ['2026-02-05', 2.1692, 9000, true]])
  const none = await read(dividend())
  assert.deepEqual([none.title, none.entries, none.from], ['Dividend', [], '2026-01-15'])
  await assert.rejects(readFile('x.pdf', ing({ shares: 2, price: 50, value: 120, day: '15.01.2026' })), /shares times price/)
  await assert.rejects(readFile('x.pdf', bond()), /bond/)
  await assert.rejects(readFile('x.pdf', cancelled()), /cancels an earlier one/)
})

test('Depotauszug as PDF and CSV; a PDF whose numbers do not fit together is refused', async () => {
  const pdf = (await readFile('x.pdf', list([[WORLD, 'Vanguard', 72.6867, 169.22], [APPLE, 'Apple', 1, 210.5], [EUROPE, 'iShares', 1200, 41.355]]))).depot!
  assert.deepEqual(pdf.entries.map((e) => [e.type, e.date, e.shares, e.price]), [['holding', '2025-12-31', 72.6867, 169.22], ['holding', '2025-12-31', 1, 210.5], ['holding', '2025-12-31', 1200, 41.355]])
  await assert.rejects(readFile('x.pdf', list([[WORLD, 'Vanguard', 72.6867, 169.22]], '31.12.2025', 90)), /could not be matched/)
  const csv = (await readFile('ING_Depot.csv', text(`Depotbewertung vom 31.01.2026\n\nISIN;Wertpapiername;Stück/Nominale;Kurs;Währung;Kurswert;Einstandswert\n${WORLD};Vanguard;12,5;120,00;EUR;1.500,00;1.250,40\n`))).depot!
  assert.deepEqual([csv.bank, csv.entries[0].date, csv.entries[0].shares, csv.entries[0].cents], ['ING', '2026-01-31', 12.5, 125040])
  const trades = (await readFile('t.csv', text(`Datum;Typ;ISIN;Bezeichnung;Stück;Kurs;Betrag\n02.01.2026;Kauf;${WORLD};V;2;100,00;-201,00\n03.01.2026;Verkauf;${WORLD};V;1;101,00;100,00\n04.01.2026;Dividende;${WORLD};V;1;;5,00\n`))).depot!
  assert.deepEqual(trades.entries.map((e) => [e.shares, e.cents]), [[2, 20100], [-1, 10000]])
})

test('new securities are added with market prices, and the same order counts once', async () => {
  const { upload, send } = start()
  const a = ing({ shares: 2, price: 100, fee: 5, day: '15.01.2026' }), again = ing({ shares: 2, price: 100, fee: 5, day: '15.01.2026', name: 'Printed again' })
  const r = await upload(['a.pdf', a], ['again.pdf', again], ['same day.pdf', ing({ shares: 2, price: 100, fee: 5, day: '15.01.2026', order: '10000002.001' })], ['div.pdf', dividend()], ['apple.pdf', ing({ isin: APPLE, name: 'Apple', shares: 3, price: 200, day: '16.01.2026' })])
  assert.equal(r.message, '5 depot documents read, with 4 entries for your portfolio.')
  assert.deepEqual([etf(r.state), etf(r.state, APPLE), r.state.portfolio.bank], [[4, 41000], [3, 60000], 'ING'])
  assert.equal(r.state.portfolio.etfs[0].name, 'Vanguard All-World')
  assert.deepEqual([r.state.wealth.accounts, r.state.spending.upTo, r.state.files.every((f) => f.depot)], [[], null, true], 'a depot is no bank account')
  const sold = await upload(['s.pdf', ing({ shares: 1, price: 130, day: '01.02.2026', sale: true, order: '10000003.001' })])
  assert.deepEqual(etf(sold.state), [3, 30750], 'a sale takes out the average price paid')
  const gone = await send('DELETE', `/statements/${sold.state.files.find((f) => f.name === 's.pdf')!.id}`)
  assert.deepEqual(etf(gone.state), [4, 41000])
})

test('documents replace Sparplan estimates and explain shares entered by hand', async () => {
  const { upload, send, edit } = start()
  await send('POST', '/etf', { isin: WORLD, shares: 10, paid: 900, plan: 50, since: '2026-01-02' })
  let s = (await send('GET', '/state')) as unknown as State
  assert.deepEqual([s.portfolio.trades.filter((t) => t.kind === 'plan').length, etf(s)], [3, [11.5, 105000]])
  const before = etf(s)[0]
  // The January purchase was really on the 15th, and one from 2025 is part of the 10 shares.
  s = (await upload(['jan.pdf', ing({ shares: 0.48, price: 104.166667, value: 50, day: '15.01.2026', plan: true })], ['old.pdf', ing({ shares: 4, price: 80, day: '10.06.2025', order: '20000001.001' })])).state
  const jan = s.portfolio.trades.find((t) => t.date === '2026-01-15')!
  assert.deepEqual([jan.shares, jan.estimated, jan.source, s.portfolio.trades.filter((t) => t.kind === 'plan').length], [0.48, false, 'jan.pdf', 3])
  const rest = s.portfolio.trades.find((t) => t.kind === 'opening')!
  assert.deepEqual([+rest.shares.toFixed(4), rest.cents, rest.adjusted], [6, 58000, true])
  assert.ok(Math.abs(etf(s)[0] - before) < 0.05, 'the ten shares are not counted again')
  // A number the user sets holds, also when a document for an earlier day comes later.
  s = (await edit('etf.set', { id: s.portfolio.etfs[0].id, field: 'shares', value: 11.5 })).state
  s = (await upload(['feb.pdf', ing({ shares: 0.47, price: 106.382979, value: 50, day: '02.02.2026', plan: true, order: '20000002.001' })], ['more.pdf', ing({ shares: 1, price: 90, day: '10.07.2025', order: '20000003.001' })])).state
  assert.equal(etf(s)[0], 11.5)
  s = (await edit('etf.set', { id: s.portfolio.etfs[0].id, field: 'paid', value: 1000 })).state
  assert.deepEqual(etf(s), [11.5, 100000])
  // Typed in and read: one purchase.
  s = (await edit('trade.add', { etf: s.portfolio.etfs[0].id, kind: 'buy', date: '2026-03-09', shares: 2, amount: 240 })).state
  assert.equal(etf(s)[0], 13.5)
  s = (await upload(['mar.pdf', ing({ shares: 2, price: 120, fee: 1, day: '09.03.2026', order: '20000004.001' })])).state
  assert.equal(etf(s)[0], 13.5)
})

test('a Depotauszug sets the shares of its day, later purchases add to it', async () => {
  const { upload } = start()
  let s = (await upload(['l.pdf', list([[WORLD, 'Vanguard', 10, 100]])], ['feb.pdf', ing({ shares: 1, price: 110, day: '02.02.2026' })], ['nov.pdf', ing({ shares: 4, price: 90, day: '03.11.2025', order: '30000001.001' })])).state
  assert.deepEqual([etf(s), kinds(s)], [[11, 36000 + 60000 + 11000], [['2026-02-02', 'buy', 1, 11000], ['2025-12-31', 'opening', 6, 60000], ['2025-11-03', 'buy', 4, 36000]]])
  assert.equal(s.wealth.year, Math.round((11 * 120 - 10 * 100) * 100), 'only what changed this year')
  s = (await upload(['sold.pdf', ing({ isin: APPLE, name: 'Apple', shares: 2, price: 150, day: '05.01.2026', sale: true, order: '40000001.001' })])).state
  assert.deepEqual(etf(s, APPLE)[0], 0, 'a sale without its purchase leaves no negative shares')
})

test('the same ETF at two banks: each depot keeps its own shares', async () => {
  const { upload, edit } = start()
  let s = (await upload(['ing.pdf', ing({ shares: 5, price: 100, day: '02.02.2025' })], ['dkb.pdf', dkb({ shares: 5, price: 100, day: '02.02.2025' })])).state
  assert.deepEqual([etf(s), s.portfolio.bank], [[10, 100000], 'ING + DKB'], 'equal purchases on one day at two banks are two')
  // This list is about the other bank only.
  s = (await upload(['Depotauszug_ING.csv', text(`ING Depotbestand vom 31.12.2025\n\nISIN;Bezeichnung;Stück;Kurs;Kurswert EUR\n${WORLD};V;7;100,00;700,00\n`)])).state
  assert.deepEqual(etf(s), [12, 120000])
  s = (await upload(['v.pdf', dkb({ shares: 6, price: 120, day: '05.01.2026', sale: true, order: '223456/78.00' })])).state
  assert.equal(etf(s)[0], 7, 'the sixth share must have been at DKB before, not at ING')
  s = (await edit('trade.add', { etf: s.portfolio.etfs[0].id, kind: 'buy', date: '2026-02-20', shares: 2, amount: 200 })).state
  s = (await edit('etf.set', { id: s.portfolio.etfs[0].id, field: 'shares', value: 8 })).state
  assert.equal(etf(s)[0], 8)
})

test('a corrected number holds when it equals what was entered by hand', async () => {
  const { upload, edit } = start()
  let s = (await upload(['feb.pdf', ing({ shares: 3, price: 100, day: '02.02.2026' })])).state
  const id = s.portfolio.etfs[0].id
  s = (await edit('trade.add', { etf: id, kind: 'buy', date: '2026-01-05', shares: 10, amount: 900 })).state
  assert.deepEqual(etf(s), [13, 120000])
  await edit('etf.set', { id, field: 'shares', value: 10 })
  s = (await edit('etf.set', { id, field: 'paid', value: 900 })).state
  assert.deepEqual(etf(s), [10, 90000])
})

test('without a market price the prices of the documents are used, until one is found', async () => {
  const { upload, found, send } = start([])
  let s = (await upload(['a.pdf', ing({ shares: 2, price: 50, day: '15.01.2026' })])).state
  assert.deepEqual([s.portfolio.etfs[0].name, s.portfolio.etfs[0].price, s.wealth.history.at(-1)!.portfolio], ['Vang.FTSE A.-Wo.U.ETF', 50, 10000])
  found.add(WORLD)
  s = (await send('POST', '/refresh')).state
  assert.deepEqual([s.portfolio.etfs[0].symbol, s.portfolio.etfs[0].price], ['VWCE.DE', 120])
})

test('money for shares is no spending, and is linked to its document', async () => {
  const { upload } = start()
  const giro = `IBAN;DE12500105170000000001\nBank;ING\n\nBuchung;Name;Buchungstext;Verwendungszweck;Betrag;Saldo\n16.01.2026;ING;Lastschrift;ISIN ${WORLD} Sparplan;-205,00;795,00\n17.01.2026;ING;Wertpapierkauf;WP-Abrechnung 7;-99,00;696,00\n18.01.2026;ALDI;Lastschrift;Einkauf;-205,00;491,00\n`
  let s = (await upload(['g.csv', text(giro)])).state
  assert.deepEqual([s.spending.transfers.map((t) => [t.cents, t.to, t.arrived]), s.spending.payments.length], [[[9900, 'portfolio', null]], 2])
  s = (await upload(['a.pdf', ing({ shares: 2, price: 100, fee: 5, day: '15.01.2026' })])).state
  assert.deepEqual(s.spending.transfers.map((t) => [t.cents, t.arrived]), [[20500, '2026-01-16'], [9900, null]])
  assert.deepEqual(s.spending.payments.map((p) => p.store), ['Aldi'])
})

test('shares and paid in can be corrected for a past day, and numbers set for later days hold', async () => {
  const { send, edit } = start()
  let s = (await send('POST', '/etf', { isin: WORLD, shares: 10, paid: 900, plan: 0, since: TODAY })).state
  const id = s.portfolio.etfs[0].id, at = (d: string) => s.portfolio.trades.filter((t) => t.date <= d).reduce((n, t) => [+(n[0] + t.shares).toFixed(4), n[1] + t.cents], [0, 0])
  const set = async (field: string, value: number, date?: string) => { const r = await edit('etf.set', { id, field, value, date }); assert.ok(!r.error, r.error); s = r.state }
  await set('shares', 6, '2026-01-10'); await set('paid', 500, '2026-01-10')
  assert.deepEqual([at('2026-01-09'), at('2026-01-10'), etf(s)], [[0, 0], [6, 50000], [10, 90000]])
  await set('shares', 8, '2026-02-10')
  assert.deepEqual([at('2026-01-10')[0], at('2026-02-10')[0], etf(s)], [6, 8, [10, 90000]])
  await set('shares', 12, '2026-02-10')
  assert.deepEqual([at('2026-02-10')[0], etf(s)], [12, [10, 90000]], 'more than today is a correction downwards later')
  // Taking the earlier one back changes neither the later one nor today.
  s = (await edit('trade.remove', { id: s.portfolio.trades.findLast((t) => t.date === '2026-01-10' && t.shares)!.id })).state
  assert.deepEqual([at('2026-02-10')[0], etf(s)], [12, [10, 90000]])
  assert.match((await edit('etf.set', { id, field: 'shares', value: 1, date: '2026-03-11' })).error, /future/)
})

test('a past correction settles only the estimates before it', async () => {
  const { send, edit } = start()
  let s = (await send('POST', '/etf', { isin: WORLD, shares: 0, plan: 50, since: '2026-01-02' })).state
  const id = s.portfolio.etfs[0].id
  assert.deepEqual(etf(s), [1.5, 15000])
  s = (await edit('etf.set', { id, field: 'shares', value: 0.9, date: '2026-02-15' })).state
  assert.deepEqual([etf(s)[0], +s.portfolio.etfs[0].estimated.toFixed(4)], [1.4, 0.5])
})
