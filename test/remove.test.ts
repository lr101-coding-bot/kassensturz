import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pathsToExclude } from '../src/server/accounts.ts'
import { createApp } from '../src/server/app.ts'
import { Db } from '../src/server/db.ts'
import type { State } from '../src/shared/types.ts'
import { fakeCloud } from './cloud.ts'

const csv = (iban: string, day: string, name: string) => new TextEncoder().encode(`IBAN;${iban}\nBuchung;Auftraggeber/Empfänger;Verwendungszweck;Betrag;Saldo\n${day};${name};x;-10,00;90,00\n`)

test('removing a bank excludes its folders, not those of others', () => {
  const read = (path: string) => ({ path, read: true }), failed = (path: string) => ({ path, read: false })
  assert.deepEqual(pathsToExclude(['B/ING/2024/a.pdf', 'B/ING/2025/b.pdf'], [read('B/DKB/c.pdf')], 'B/'), ['B/ING/'], 'the folder that holds the years')
  assert.deepEqual(pathsToExclude(['B/ING/2025/b.pdf'], [], 'B/'), ['B/ING/2025/'])
  assert.deepEqual(pathsToExclude(['B/ING/a.pdf', 'B/ING/b.pdf'], [read('B/ING/depot.pdf')], 'B/'), ['B/ING/a.pdf', 'B/ING/b.pdf'], 'something else was read there')
  assert.deepEqual(pathsToExclude(['B/ING/a.pdf'], [failed('B/ING/info.pdf')], 'B/'), ['B/ING/'])
  assert.deepEqual(pathsToExclude(['B/ING/a.pdf'], [failed('B/ING/Depot/x.pdf')], 'B/'), ['B/ING/a.pdf'], 'an unread folder below stays listed')
  assert.deepEqual(pathsToExclude(['B/a.pdf'], [], 'B/'), ['B/a.pdf'], 'never the folder that is read')
  assert.deepEqual(pathsToExclude(['a.pdf', 'X/b.pdf', 'Y/c.pdf'], [], ''), ['X/', 'Y/', 'a.pdf'])
})

test('a removed bank stays away after a refresh and can be brought back', async () => {
  const cloud = await fakeCloud(new Map([
    ['Bank/ING/2024.csv', csv('DE89370400440532013000', '02.01.2024', 'ALDI')], ['Bank/ING/2025.csv', csv('DE89370400440532013000', '02.01.2025', 'REWE')],
    ['Bank/Sparda/2025.csv', csv('DE02120300000000202051', '03.01.2025', 'LIDL')],
  ]))
  try {
    const none = async () => { throw Error() }
    const app = createApp({ db: new Db(':memory:'), today: () => '2026-03-10', nextcloud: { url: cloud.url, user: 'erika', password: 'x', folder: 'Bank' }, prices: { history: none, find: none } })
    const send = async (method: string, path: string, body?: unknown) => {
      const res = await app.request(`http://a/api${path}`, { method, headers: { 'x-kassensturz': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      return (await res.json()) as { state: State; message: string; error?: string }
    }
    let r = await send('POST', '/refresh')
    assert.deepEqual(r.state.wealth.accounts.map((a) => a.files).sort(), [1, 2], JSON.stringify(r.state.files.map((f) => f.error)))
    const ing = r.state.wealth.accounts.find((a) => a.files === 2)!
    r = await send('DELETE', `/accounts/${encodeURIComponent(ing.id)}`)
    assert.match(r.message, /removed, with 2 statements/)
    assert.deepEqual([r.state.wealth.accounts.length, r.state.excluded, r.state.spending.payments.map((p) => p.store)], [1, ['Bank/ING/'], ['Lidl']])
    r = await send('POST', '/refresh')
    assert.equal(r.state.files.length, 1)
    await send('POST', '/edit/path.exclude', { path: 'Bank/ING/', on: false })
    r = await send('POST', '/refresh')
    assert.equal(r.state.files.length, 3)
    assert.match((await send('DELETE', '/accounts/nothing')).error!, /no longer exists/)
  } finally { cloud.close() }
})
