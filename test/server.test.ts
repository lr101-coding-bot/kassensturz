import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { createApp, type Options } from '../src/server/app.ts'
import { Db } from '../src/server/db.ts'
import { UserError } from '../src/server/errors.ts'
import type { PriceSource } from '../src/server/prices.ts'
import type { State } from '../src/shared/types.ts'

const TODAY = '2026-03-10'
const prices: PriceSource = {
  async history(symbol) {
    if (symbol === 'BAD') throw new UserError('No prices found for BAD.')
    return { symbol, name: 'World ETF', prices: [{ date: '2026-01-02', price: 100 }, { date: '2026-02-03', price: 125 }, { date: '2026-03-02', price: 200 }, { date: '2026-03-10', price: 210 }] }
  },
  find: (q) => prices.history(q === 'IE00BK5BQT80' ? 'VWCE.DE' : q, '10y'),
}

const start = (more: Partial<Options> = {}) => {
  const db = new Db(':memory:')
  const app = createApp({ db, prices, today: () => TODAY, ...more })
  const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const form = body instanceof FormData
    const res = await app.request(`http://app.test/api${path}`, {
      method, headers: { 'x-kassensturz': '1', host: 'app.test', ...(form ? {} : { 'content-type': 'application/json' }), ...headers },
      body: form ? body : body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, headers: res.headers, ...((await res.json()) as { message: string; error: string; state: State }) }
  }
  const edit = (name: string, body: unknown) => send('POST', `/edit/${name}`, body)
  const upload = (...files: [string, string][]) => {
    const form = new FormData()
    for (const [name, content] of files) form.append('file', new File([content], name))
    return send('POST', '/statements', form)
  }
  return { db, app, send, edit, upload }
}

const csv = (rows: string, iban = 'DE12500105170000000001') => `IBAN;${iban}\nKunde;Erika Muster\n\nBuchung;Valuta;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Betrag\n${rows}`
const FEB = csv('05.02.2026;05.02.2026;ALDI SUED;Kartenzahlung;KARLSRUHE;-10,00\n06.02.2026;06.02.2026;ALDI NORD;Kartenzahlung;BERLIN;-5,00\n07.02.2026;07.02.2026;Erika Muster;Überweisung;Tagesgeld;-200,00\n08.02.2026;08.02.2026;Max Beispiel;Gutschrift;Essen;20,00\n')

test('upload: stores are merged, own transfers and income kept apart, the same file is read once', async () => {
  const { upload } = start()
  const first = await upload(['feb.csv', FEB])
  assert.equal(first.message, '1 new statement read, 4 bookings added.')
  const { spending } = first.state
  assert.deepEqual(spending.payments.map((p) => [p.store, p.cents]), [['Aldi', 1000], ['Aldi', 500]])
  assert.deepEqual(spending.stores.Aldi, { category: 'Groceries', regular: false })
  assert.deepEqual(spending.own.map((o) => o.cents), [-20000])
  assert.deepEqual(spending.income.map((o) => [o.name, o.cents]), [['Max Beispiel', 2000]])
  assert.match((await upload(['again.csv', FEB])).message, /already read/)
})

test('overlapping files of one account count each booking once, two equal purchases stay two', async () => {
  const { upload } = start()
  const line = '05.02.2026;05.02.2026;ALDI SUED;Kartenzahlung;x;-10,00\n'
  await upload(['a.csv', csv(line)])
  assert.equal((await upload(['b.csv', csv(line + line)])).state.spending.payments.length, 2)
  assert.equal((await upload(['c.csv', csv(line, 'DE12500105170000000002')])).state.spending.payments.length, 3)
})

test('a bad file does not stop the good ones and can be removed', async () => {
  const { upload, send } = start()
  const r = await upload(['bad.csv', 'nothing'], ['feb.csv', FEB])
  assert.match(r.message, /1 new statement read.*1 file could not be read: No bookings table/)
  const gone = await send('DELETE', `/statements/${r.state.files.find((f) => f.bookings)!.id}`)
  assert.equal(gone.state.spending.payments.length, 0)
})

test('stores: merge also applies to later statements, undo brings everything back', async () => {
  const { upload, edit, send } = start()
  await upload(['a.csv', csv('05.02.2026;05.02.2026;Studio Sonne;Kartenzahlung;x;-10,00\n06.02.2026;06.02.2026;Sonnenhof;Kartenzahlung;x;-7,00\n')])
  const merged = await edit('store.merge', { store: 'Studio Sonne', into: 'Sonnenhof' })
  assert.deepEqual(Object.keys(merged.state.spending.stores), ['Sonnenhof'])
  const later = await upload(['b.csv', csv('05.03.2026;05.03.2026;STUDIO SONNE GmbH;Kartenzahlung;x;-3,00\n')])
  assert.deepEqual(Object.keys(later.state.spending.stores), ['Sonnenhof'])
  await edit('store.category', { store: 'Sonnenhof', category: 'Farm' })
  const undone = await send('POST', '/undo')
  assert.equal(undone.state.spending.stores.Sonnenhof.category, null)
  assert.ok(!undone.state.spending.categories.includes('Farm'))
})

test('a first category is guessed from what the name says', async () => {
  const { upload } = start()
  const { state } = await upload(['a.csv', csv('05.02.2026;05.02.2026;CAFE BLEU;Kartenzahlung;x;-4,00\n06.02.2026;06.02.2026;Stadtwerke Ulm GmbH;Lastschrift;x;-60,00\n07.02.2026;07.02.2026;Barbara Barth;Überweisung;x;-6,00\n')])
  assert.deepEqual(state.spending.stores, { 'Cafe Bleu': { category: 'Eating out', regular: false }, 'Stadtwerke Ulm': { category: 'Home', regular: true }, 'Barbara Barth': { category: null, regular: false } })
})

test('stores: rename, category rename and own account', async () => {
  const { upload, edit } = start()
  await upload(['feb.csv', FEB])
  assert.deepEqual((await edit('store.merge', { store: 'Aldi', into: 'Aldi Süd' })).state.spending.stores, { 'Aldi Süd': { category: 'Groceries', regular: false } })
  const back = await edit('store.merge', { store: 'Aldi Süd', into: 'Aldi' })
  assert.deepEqual(Object.keys(back.state.spending.stores), ['Aldi'])
  assert.equal((await edit('category.rename', { name: 'Groceries', to: 'Food' })).state.spending.stores.Aldi.category, 'Food')
  assert.equal((await edit('store.own', { name: 'Aldi', on: true })).state.spending.payments.length, 0)
  assert.equal((await edit('store.own', { name: 'Aldi', on: false })).state.spending.payments.length, 2)
})

test('portfolio: Sparplan runs are estimated at the next trading day, corrections settle them', async () => {
  const { send, edit } = start()
  const { state } = await send('POST', '/etf', { isin: 'IE00BK5BQT80', shares: 10, paid: 900, plan: 100, since: '2026-02-01' })
  let [e] = state.portfolio.etfs
  // 1 Feb is bought on 3 Feb at 125, 1 Mar on 2 Mar at 200.
  assert.equal(e.shares.toFixed(4), (10 + 0.8 + 0.5).toFixed(4))
  assert.deepEqual([e.estimated.toFixed(1), e.paidCents, e.price, e.planNext], ['1.3', 110000, 210, '2026-04-01'])
  ;[e] = (await edit('etf.set', { id: e.id, field: 'shares', value: 11.25 })).state.portfolio.etfs
  assert.deepEqual([e.shares, e.estimated, e.paidCents], [11.25, 0, 110000])
  ;[e] = (await edit('etf.set', { id: e.id, field: 'paid', value: 1050.5 })).state.portfolio.etfs
  assert.equal(e.paidCents, 105050)
  ;[e] = (await edit('etf.set', { id: e.id, field: 'plan', value: 0 })).state.portfolio.etfs
  assert.equal(e.planCents, 0)
  assert.match((await edit('trade.add', { etf: e.id, kind: 'sell', shares: 500, date: TODAY })).error, /You had 11,25 shares/)
  const sold = await edit('trade.add', { etf: e.id, kind: 'sell', shares: 11.25, date: TODAY })
  assert.deepEqual([Math.round(sold.state.portfolio.etfs[0].shares * 1e6), sold.state.portfolio.etfs[0].paidCents], [0, 0])
  assert.match((await send('POST', '/etf', { isin: 'IE00BK5BQT80', shares: 1, plan: 0, since: TODAY })).error, /already/)
})

test('portfolio: no purchase is estimated for months without a price', async () => {
  const { send } = start()
  const { state } = await send('POST', '/etf', { isin: 'IE00BK5BQT80', shares: 0, plan: 100, since: '2025-10-01' })
  assert.deepEqual(state.portfolio.trades.map((t) => t.date), ['2026-03-02', '2026-02-03', '2026-01-02'])
})

test('Tagesgeld: interest, bank switch, Sparplan and a corrected balance', async () => {
  const { edit } = start()
  await edit('phase.add', { bank: 'A', rate: 3.65, from: '2026-01-01' })
  let s = (await edit('move.add', { kind: 'in', amount: 10000, date: '2026-01-01' })).state.savings
  // 1 € a day: 31 in January, then 28 days on 10.031 €
  assert.deepEqual(s.log.filter((l) => l.kind === 'interest').map((l) => l.cents), [2809, 3100])
  s = (await edit('phase.add', { bank: 'B', rate: 0, from: '2026-02-11' })).state.savings
  assert.deepEqual([s.current!.bank, s.accrued, s.log.find((l) => l.note === 'Interest, A')!.date], ['B', 0, '2026-02-10'])
  s = (await edit('savings.plan', { amount: 50, day: 15, from: '2026-01-01' })).state.savings
  assert.equal(s.log.filter((l) => l.kind === 'plan').length, 2)
  s = (await edit('savings.plan', { amount: 80 })).state.savings
  assert.deepEqual([s.log.filter((l) => l.kind === 'plan').map((l) => l.cents), s.plan.cents, s.plan.next], [[5000, 5000], 8000, '2026-03-15'])
  s = (await edit('savings.balance', { value: 12345.67 })).state.savings
  assert.equal(s.balance, 1234567)
  s = (await edit('phase.set', { id: s.phases[0].id, field: 'rate', value: 4 })).state.savings
  assert.equal(s.balance, 1234567, 'what the bank showed wins over recalculated interest')
  assert.match((await edit('move.add', { kind: 'out', amount: 99999, date: TODAY })).error, /more than the balance/)
})

test('total money: accounts, Tagesgeld and portfolio on every day', async () => {
  const { upload, edit, send } = start()
  const giro = (rows: string) => `IBAN;DE12500105170000000001\n\nBuchung;Name;Verwendungszweck;Saldo;Betrag\n${rows}`
  // January is missing between the two files, so the second starts 500 € higher.
  await upload(['dec.csv', giro('30.12.2025;A;x;900,00;-100,00\n20.12.2025;B;x;1.000,00;50,00\n')], ['feb.csv', giro('20.02.2026;A;x;1.300,00;-100,00\n10.02.2026;B;x;1.400,00;0,01\n')])
  let w = (await send('GET', '/state') as unknown as State).wealth
  const on = (d: string) => w.history.find((p) => p.date === d)!.accounts
  assert.deepEqual([w.history[0].date, on('2025-12-20'), on('2025-12-29'), on('2025-12-30'), on('2026-02-10'), on('2026-02-20'), on(TODAY)], ['2025-12-20', 100000, 100000, 90000, 140000, 130000, 130000])
  assert.deepEqual([w.accounts[0].balance, w.accounts[0].asOf, w.month], [130000, '2026-02-20', 0])
  await edit('phase.add', { bank: 'A', rate: 0, from: '2026-03-01' })
  w = (await edit('savings.balance', { value: 5000 })).state.wealth
  assert.deepEqual([w.history.at(-1)!.savings, w.month], [500000, 0], 'a balance typed in is not a gain')
  w = (await send('POST', '/etf', { isin: 'IE00BK5BQT80', shares: 10, paid: 2100, plan: 0, since: TODAY })).state.wealth
  assert.deepEqual([w.history.at(-1)!.portfolio, w.month], [210000, 0])
  w = (await edit('account.count', { account: w.accounts[0].id, on: false })).state.wealth
  assert.deepEqual([w.history.at(-1)!.accounts, w.accounts[0].counted], [0, false])
})

test('wrong input is refused with a reason and changes nothing', async () => {
  const { edit, send } = start()
  assert.match((await edit('phase.add', { bank: 'A', rate: 'x', from: TODAY })).error, /must be a number/)
  assert.match((await edit('phase.add', { bank: 'A', rate: 3, from: '2026-02-31' })).error, /not a valid date/)
  assert.equal((await edit('constructor', {})).status, 404)
  assert.equal((await send('PUT', '/nextcloud', { url: 'http://x', user: 'a', password: 'b' })).status, 400)
})

test('sign-in: needed for everything, wrong passwords are slowed down, other sites are refused', async () => {
  const { send } = start({ password: 'correct horse battery' })
  assert.equal((await send('GET', '/state')).status, 401)
  assert.equal((await send('POST', '/edit/store.own', {})).status, 401)
  assert.equal((await send('POST', '/login', { password: 'nope' })).status, 401)
  const ok = await send('POST', '/login', { password: 'correct horse battery' }, { 'x-forwarded-proto': 'https' })
  const cookie = ok.headers.get('set-cookie')!
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /Secure/); assert.match(cookie, /SameSite=Strict/)
  const signedIn = { cookie: cookie.split(';')[0] }
  assert.equal((await send('GET', '/state', undefined, signedIn)).status, 200)
  assert.equal((await send('POST', '/undo', undefined, { ...signedIn, 'x-kassensturz': '' })).status, 403)
  await send('POST', '/logout', undefined, signedIn)
  assert.equal((await send('GET', '/state', undefined, signedIn)).status, 401)
  for (let i = 0; i < 8; i++) await send('POST', '/login', { password: 'nope' })
  assert.equal((await send('POST', '/login', { password: 'correct horse battery' })).status, 429)
})

test('Nextcloud: reads new files from subfolders once, and changed ones again', async () => {
  let feb = FEB, etag = 'one', downloads = 0, empty = false
  const server = createServer((req, res) => {
    if (req.headers.authorization !== 'Basic ' + btoa('erika@example.org:app-pass')) return res.writeHead(401).end()
    // Nextcloud answers with lowercase escapes and a bare @, unlike what encodeURIComponent sends.
    const root = '/cloud/remote.php/dav/files/erika@example.org/Finanzen/Kontoausz%c3%bcge/', asked = decodeURIComponent(req.url!), at = (path: string) => asked === decodeURIComponent(path)
    const item = (href: string, extra: string) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${extra}</d:prop></d:propstat></d:response>`
    const dir = '<d:resourcetype><d:collection/></d:resourcetype>', file = (tag: string) => `<d:getetag>&quot;${tag}&quot;</d:getetag><d:resourcetype/>`
    if (req.method === 'PROPFIND' && at(root)) return res.writeHead(207).end(`<d:multistatus xmlns:d="DAV:">${item(root, dir)}${empty ? '' : item(root + '2026/', dir)}${item(root + 'photo.jpg', file('x'))}${item('/cloud/remote.php/dav/files/erika@example.org/secret.csv', file('y'))}</d:multistatus>`)
    if (req.method === 'PROPFIND' && at(root + '2026/')) return res.writeHead(207).end(`<d:multistatus xmlns:d="DAV:">${item(root + '2026/', dir)}${item(root + '2026/feb%20x.csv', file(etag))}</d:multistatus>`)
    if (req.method === 'GET' && at(root + '2026/feb%20x.csv')) { downloads++; return res.end(feb) }
    res.writeHead(404).end()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/cloud/`
    const { send } = start({ nextcloud: { url, user: 'erika@example.org', password: 'app-pass', folder: '/Finanzen/Kontoauszüge' } })
    const first = await send('POST', '/refresh')
    assert.match(first.message, /1 new statement read, 4 bookings/)
    assert.equal(first.state.files[0].name, 'feb x.csv')
    assert.ok(!JSON.stringify(first.state).includes('app-pass'))
    assert.match((await send('POST', '/refresh')).message, /No new statements/)
    assert.equal(downloads, 1)
    feb = feb.replace('-10,00', '-11,00'); etag = 'two'
    const changed = await send('POST', '/refresh')
    assert.deepEqual([changed.state.files.length, changed.state.spending.payments[0].cents], [1, 1100])
    empty = true
    assert.match((await send('POST', '/refresh')).message, /no PDF, CSV or Excel files/)
    const wrong = await start({ nextcloud: { url, user: 'erika', password: 'no', folder: '' } }).send('POST', '/refresh')
    assert.match(wrong.message, /refused the user name or app password/)
  } finally { server.close() }
})
