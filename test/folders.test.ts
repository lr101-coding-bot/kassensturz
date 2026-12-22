import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApp } from '../src/server/app.ts'
import { Db } from '../src/server/db.ts'
import type { State, TeachFile } from '../src/shared/types.ts'
import { fakeCloud } from './cloud.ts'
import { makePdf, signedLayout, type Sample } from './pdf.ts'

const letter = (text: string) => makePdf([[{ x: 60, y: 800, text }, { x: 60, y: 780, text: 'Vorvertragliche Informationen' }]])
const month = (m: string, opening: number) => signedLayout(([['02.01', 'Lastschrift', 'ALDI SUED', ['x'], -3050], ['03.01', 'Gehalt/Rente', 'Beispiel GmbH', ['x'], 245000], ['05.01', 'Lastschrift', 'REWE Markt', ['x'], -999]] as Sample[]).map(([d, ...r]) => [d.replace('.01', `.${m}`), ...r]), opening, { month: m })

test('unread files: kept by folder, gone once their layout is taught, and folders or files can be left out', async () => {
  const files = new Map([
    ['Bank/ING/Auszüge/01.pdf', month('01', 100000)], ['Bank/ING/Auszüge/02.pdf', month('02', 340951)],
    ['Bank/ING/Verträge/a.pdf', letter('A')], ['Bank/ING/Verträge/alt/b.pdf', letter('B')], ['Bank/ING/Verträge 2/c.pdf', letter('C')], ['Bank/info.pdf', letter('D')],
  ])
  const cloud = await fakeCloud(files)
  try {
    const db = new Db(':memory:')
    const app = createApp({ db, today: () => '2026-03-10', nextcloud: { url: cloud.url, user: 'erika', password: 'x', folder: '/Bank' }, prices: { history: async () => { throw new Error() }, find: async () => { throw new Error() } } })
    const send = async (method: string, path: string, body?: unknown) => (await (await app.request(`http://a/api${path}`, { method, headers: { 'x-kassensturz': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json()) as { state: State; message: string }
    const exclude = (path: string, on = true) => send('POST', '/edit/path.exclude', { path, on })
    const unread = (s: State) => s.files.filter((f) => f.error).map((f) => f.path).sort()

    let r = await send('POST', '/refresh')
    assert.deepEqual(unread(r.state), [...files.keys()].sort())
    assert.equal(cloud.seen.downloads, 6)
    r = await send('POST', '/refresh')
    assert.equal(cloud.seen.downloads, 6, 'unread files are not fetched again and again')
    assert.match(r.message, /No new statements/)

    r = await exclude('Bank/ING/Verträge/')
    assert.deepEqual(unread(r.state), ['Bank/ING/Auszüge/01.pdf', 'Bank/ING/Auszüge/02.pdf', 'Bank/ING/Verträge 2/c.pdf', 'Bank/info.pdf'], 'with subfolders, but not the one that only starts alike')
    assert.equal(unread((await send('POST', '/undo')).state).length, 6)
    await exclude('Bank/ING/Verträge/'); await exclude('Bank/info.pdf')
    cloud.seen.folders.length = 0
    r = await send('POST', '/refresh')
    assert.ok(!cloud.seen.folders.some((f) => f.startsWith('Bank/ING/Verträge/')), 'excluded folders are not opened')
    assert.equal(db.get('SELECT COUNT(*) AS n FROM files')!.n, 3, 'and their files are not kept')

    const id = r.state.files.find((f) => f.name === '01.pdf')!.id, open = (await send('GET', `/teach/${id}`)) as unknown as TeachFile
    const at = (t: string) => open.pages.flatMap((p) => p.texts).find((x) => x.text === t)!.id
    r = await send('POST', `/teach/${id}`, { bank: 'ING', ...open.suggested, bookings: [{ date: at('02.01.2026'), name: at('Lastschrift ALDI SUED'), amount: at('-30,50') }, { date: at('03.01.2026'), name: at('Gehalt/Rente Beispiel GmbH'), amount: at('2.450,00') }] })
    assert.deepEqual(unread(r.state), ['Bank/ING/Verträge 2/c.pdf'], 'both statements were read')

    // Excluding later leaves what was read; removing a statement keeps it away.
    r = await exclude('Bank/ING/')
    assert.deepEqual([unread(r.state), r.state.files.length], [[], 2])
    await exclude('Bank/ING/', false)
    r = await send('DELETE', `/statements/${r.state.files[0].id}`)
    assert.match(r.message, /not read again/)
    r = await send('POST', '/refresh')
    assert.deepEqual([r.state.files.filter((f) => !f.error).length, unread(r.state)], [1, ['Bank/ING/Verträge 2/c.pdf']])
    await exclude(r.state.excluded.find((p) => p.includes('Auszüge'))!, false)
    assert.equal((await send('POST', '/refresh')).state.files.filter((f) => !f.error).length, 2)

    files.delete('Bank/ING/Verträge 2/c.pdf')
    assert.deepEqual(unread((await send('POST', '/refresh')).state), [], 'files deleted in Nextcloud leave the list')
  } finally { cloud.close() }
})

test('a refresh asks for several things at once, survives a dropped connection and loads a copy only once', async () => {
  const csv = (day: number) => new TextEncoder().encode(`IBAN;DE12500105170000000001\nBank;DKB\n\nBuchung;Name;Buchungstext;Verwendungszweck;Betrag;Saldo\n${String(day).padStart(2, '0')}.02.2026;ALDI;Lastschrift;x;-${day},00;${100 - day},00\n`)
  const files = new Map<string, Uint8Array>(Array.from({ length: 28 }, (_, i) => [`Bank/${i % 9}/s${i}.csv`, csv(i + 1)] as const))
  files.set('Bank/Kopie/s0.csv', csv(1))
  const { url, seen, close } = await fakeCloud(files)
  try {
    const db = new Db(':memory:')
    const app = createApp({ db, today: () => '2026-03-10', prices: { history: async () => { throw new Error() }, find: async () => { throw new Error() } }, nextcloud: { url, user: 'erika', password: 'x', folder: 'Bank' } })
    const refresh = async () => (await (await app.request('http://a/api/refresh', { method: 'POST', headers: { 'x-kassensturz': '1' } })).json()) as { message: string; state: State }
    seen.drop = 1
    const first = await refresh()
    assert.ok(Date.now() - Date.parse(first.state.synced!) < 60_000, 'the time of the refresh is kept')
    assert.match(first.message, /^28 new statements read, 28 bookings added\.$/)
    assert.ok(seen.most > 1 && seen.most <= 6, `${seen.most} at once`)
    seen.downloads = 0
    assert.match((await refresh()).message, /No new statements/)
    assert.equal(seen.downloads, 0, 'neither the files nor the copy')
    const paths = () => db.all('SELECT path FROM files WHERE hash = (SELECT hash FROM files WHERE path LIKE ?)', '%s0.csv').map((r) => r.path)
    assert.match(paths().join(), /\/0\/s0\.csv$/, 'the first one keeps its place')
    files.delete('Bank/0/s0.csv')
    files.set('Bank/Neu/s0.csv', csv(1))
    await refresh()
    assert.match(paths().join(), /\/Neu\/s0\.csv$/, 'a moved file is followed')
    seen.drop = 9
    assert.match((await refresh()).message, /cannot be reached/)
  } finally { close() }
})
