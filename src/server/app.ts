import { serveStatic } from '@hono/node-server/serve-static'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { compress } from 'hono/compress'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { secureHeaders } from 'hono/secure-headers'
import { periodOf } from '../parsers/taught.ts'
import { StatementError, type Entry } from '../parsers/types.ts'
import { isDate, today as now } from '../shared/dates.ts'
import type { State } from '../shared/types.ts'
import { plain } from '../stores/fold.ts'
import { removeAccount } from './accounts.ts'
import { Auth, SESSION_SECONDS } from './auth.ts'
import { clearDemo } from './demo.ts'
import { addEtf, edits, type Body } from './edits.ts'
import type { Db } from './db.ts'
import { UserError } from './errors.ts'
import { addFile, openNew, excludedPaths, excluder, formatList, loadFiles, readAgain, type Outcome } from './files.ts'
import { AT_ONCE, homePath, MAX_BYTES, Nextcloud, type Connection } from './nextcloud.ts'
import { learnFrom, openTeach, tryTeach } from './teach.ts'
import { loadPortfolio, runPlans } from './portfolio.ts'
import { addSecurities } from './securities.ts'
import { refreshPrices, savePrices, type PriceSource } from './prices.ts'
import { loadSavings } from './savings.ts'
import { loadWealth } from './wealth.ts'
import { bookings, holderNames, loadSpending } from './spending.ts'

export interface Options {
  db: Db
  prices: PriceSource
  /** Without one, whoever reaches the server is let in; only for use behind a proxy that signs people in. */
  password?: string
  nextcloud?: Connection
  /** Folder with the built web app */
  web?: string
  today?: () => string
}

const COOKIE = 'kassensturz'
const many = (n: number, one: string, more = one + 's') => `${n} ${n === 1 ? one : more}`

const NO_FILES = 'There are no PDF, CSV or Excel files in your Nextcloud folder.'

export function createApp({ db, prices, password, nextcloud: fromEnv, web, today = now }: Options) {
  const app = new Hono()
  const auth = password ? new Auth(db, password) : null
  const connection = (): Connection | null => fromEnv ?? JSON.parse(db.setting('nextcloud') ?? 'null')

  const state = (): State => {
    runPlans(db, today())
    const cloud = connection()
    const spending = loadSpending(db)
    const { savedOn, held, transfers, ...savings } = loadSavings(db, today(), spending)
    const { valueAt, ...portfolio } = loadPortfolio(db, today())
    return {
      today: today(), synced: db.setting('synced') ?? null, look: { brand: null, ground: null, groundDark: null, ...Object.fromEntries(db.all('SELECT * FROM look').map((r) => [r.field, r.color])) }, demo: db.setting('demo') === '1', canUndo: db.canUndo, passwordLogin: !!auth,
      spending, portfolio, savings, wealth: loadWealth(today(), held, portfolio, savings, valueAt, savedOn, transfers), files: loadFiles(db), excluded: excludedPaths(db), formats: formatList(db),
      names: holderNames(db), nextcloud: cloud && { url: cloud.url, user: cloud.user, folder: cloud.folder, fromEnv: !!fromEnv },
    }
  }
  const reply = (c: Context, message: string) => c.json({ message, state: state() })
  const json = async (c: Context): Promise<Body> => {
    const body = await c.req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new UserError('The request could not be read.')
    return body as Body
  }

  app.onError((e, c) => {
    if (e instanceof UserError) return c.json({ error: e.message }, 400)
    if ('getResponse' in e && typeof e.getResponse === 'function') return e.getResponse()
    console.error(e)
    return c.json({ error: 'Something went wrong on the server. Nothing was changed.' }, 500)
  })
  app.use(compress())
  app.use(secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'self'"], objectSrc: ["'none'"] },
    referrerPolicy: 'no-referrer', xFrameOptions: 'DENY',
  }))
  app.get('/health', (c) => { db.get('SELECT 1'); return c.json({ ok: true }) })

  const api = new Hono()
  api.use(async (c, next) => { await next(); c.header('Cache-Control', 'no-store') })
  api.use(async (c, next) => {
    // A browser cannot send this header to another site without asking first.
    if (c.req.method !== 'GET' && c.req.header('x-kassensturz') !== '1') return c.json({ error: 'Request refused.' }, 403)
    await next()
  })
  api.post('/login', bodyLimit({ maxSize: 4096 }), async (c) => {
    if (!auth) return c.json({ ok: true })
    const { password: given } = await json(c)
    const address = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() ?? 'direct'
    const result = auth.signIn(typeof given === 'string' ? given : '', address)
    if (result === null) return c.json({ error: 'That password is not right.' }, 401)
    if (typeof result === 'number') return c.json({ error: `Too many attempts. Try again in ${many(Math.ceil(result / 60), 'minute')}.` }, 429)
    const secure = (c.req.header('x-forwarded-proto') ?? new URL(c.req.url).protocol).startsWith('https')
    setCookie(c, COOKIE, result, { httpOnly: true, sameSite: 'Strict', secure, path: '/', maxAge: SESSION_SECONDS })
    return c.json({ ok: true })
  })
  api.use(async (c, next) => {
    if (auth && !auth.isValid(getCookie(c, COOKIE))) return c.json({ error: 'Please sign in.', signIn: true }, 401)
    await next()
  })
  api.post('/logout', (c) => { auth?.signOut(getCookie(c, COOKIE)); deleteCookie(c, COOKIE, { path: '/' }); return c.json({ ok: true }) })
  api.get('/state', (c) => c.json(state()))

  api.post('/edit/:name', bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    const edit = Object.hasOwn(edits, c.req.param('name')) ? edits[c.req.param('name')] : undefined
    if (!edit) return c.json({ error: 'Unknown change.' }, 404)
    const body = await json(c)
    return reply(c, db.edit(() => edit({ db, body, today: today() })))
  })
  api.post('/undo', (c) => reply(c, db.undo() ? 'Undone.' : 'There is nothing to undo.'))
  api.post('/etf', bodyLimit({ maxSize: 4096 }), async (c) => {
    const body = await json(c)
    const query = String(body.isin ?? '').trim().toUpperCase()
    if (!/^[A-Z0-9.^=-]{2,20}$/.test(query)) throw new UserError('Enter the ISIN, for example IE00BK5BQT80.')
    const quote = await prices.find(query)
    savePrices(db, quote)
    return reply(c, db.edit(() => addEtf(db, body, quote, today())))
  })

  /* One import at a time, or two could store the same file twice. */
  let queue: Promise<unknown> = Promise.resolve()
  const alone = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work, work)
    queue = run.catch(() => {})
    return run
  }
  /** `before` = how many bookings counted before the import */
  const summary = (outcomes: Outcome[], before: number) => {
    const good = outcomes.filter((o) => o.result === 'added'), added = good.filter((o) => !o.depot), depot = good.flatMap((o) => o.depot ?? []), failed = outcomes.filter((o) => o.result === 'failed')
    const read = added.reduce((s, o) => s + o.bookings, 0), fresh = Math.max(0, bookings(db).length - before)
    const parts: string[] = []
    if (added.length) parts.push(`${many(added.length, 'new statement')} read, ${many(fresh, 'booking')} added.`)
    if (added.length && read > fresh) parts.push(`${many(read - fresh, 'booking was', 'bookings were')} already there from another file.`)
    if (depot.length) {
      const trades = depot.reduce((s, d) => s + d.entries.length, 0)
      parts.push(`${many(depot.length, 'depot document')} read${trades ? `, with ${many(trades, 'entry', 'entries')} for your portfolio` : ''}.`)
    }
    if (failed.length === 1) parts.push(`1 file could not be read: ${failed[0].error}`)
    else if (failed.length) parts.push(`${failed.length} files could not be read. See Statements.`)
    return parts.join(' ')
  }

  const addToPortfolio = (outcomes: Outcome[]) => addSecurities(db, prices, outcomes.flatMap((o) => (o.result === 'added' && o.depot) || []), today())

  /** Failed files that need no other try until the file, the taught layouts or the app change */
  const tried = new Set<string>()
  /** Files with the same content as one that was read from another place, which its hash names */
  const copies = new Map<string, string>()
  /** Saving takes the disk about as long for one file as for many. */
  const TOGETHER = 25

  api.post('/refresh', (c) => alone(async () => {
    const cloud = connection()
    const outcomes: Outcome[] = [], before = bookings(db).length
    let problem = '', found = 0
    // Meanwhile the prices load.
    const priced = refreshPrices(db, prices).then((failed) => ({ failed }), (error: unknown) => ({ error }))
    if (cloud) {
      try {
        const nc = new Nextcloud(cloud)
        const files = await nc.list(excluder(db))
        found = files.length
        // Unread files that were deleted, moved or excluded are of no use any more.
        const there = new Set(files.map((f) => f.path))
        for (const f of db.all(`SELECT id, path FROM files WHERE source = 'nextcloud' AND error IS NOT NULL`)) if (!there.has(f.path)) db.run('DELETE FROM files WHERE id = ?', f.id)
        const layouts = db.all('SELECT id FROM formats ORDER BY id').map((r) => r.id).join()
        const wanted: { f: (typeof files)[number]; attempt: string; id?: number }[] = []
        for (const f of files) {
          const old = f.etag ? db.get('SELECT id, error, content IS NOT NULL AS kept FROM files WHERE path = ? AND etag = ?', f.path, f.etag) : undefined
          const attempt = `${f.path}|${f.etag}|${layouts}`
          if (old && (!old.error || tried.has(attempt))) continue
          const copy = copies.get(`${f.path}|${f.etag}`)
          if (f.etag && copy && db.get('SELECT 1 FROM files WHERE hash = ? AND error IS NULL', copy)) continue
          wanted.push({ f, attempt, id: old?.kept ? old.id : undefined })
        }
        const opened: (() => void)[] = []
        let size = 0
        const save = () => { size = 0; db.transaction(() => { for (const one of opened.splice(0)) one() }) }
        const load = async ({ f, id }: (typeof wanted)[number]) => (id != null && (db.get('SELECT content FROM files WHERE id = ?', id)?.content as Uint8Array | null | undefined)) || nc.download(f.path)
        // Only a few are on their way at a time, or hundreds of files would be in memory together.
        const loading: Promise<{ bytes: Uint8Array | null } | { error: unknown }>[] = []
        try {
          for (const [i, { f, attempt }] of wanted.entries()) {
            while (loading.length < Math.min(wanted.length, i + AT_ONCE)) loading.push(load(wanted[loading.length]).then((bytes) => ({ bytes }), (error: unknown) => ({ error })))
            const got = await loading[i]
            delete loading[i]
            if ('error' in got) throw got.error
            const bytes = got.bytes
            const finish = bytes ? await openNew(db, { name: f.name, path: f.path, etag: f.etag, source: 'nextcloud', bytes }, today(), there) : null
            opened.push(() => {
              const outcome: Outcome = finish?.() ?? { result: 'failed', error: `${f.name} is larger than 20 MB.` }
              if (outcome.result === 'known') copies.set(`${f.path}|${f.etag}`, outcome.hash)
              tried.add(attempt)
              outcomes.push(outcome)
            })
            size += bytes?.length ?? 0
            if (opened.length >= TOGETHER || size > MAX_BYTES) save()
          }
        } finally {
          // What was read before a problem stays.
          save()
        }
      } catch (e) {
        if (!(e instanceof UserError)) throw e
        problem = e.message
      }
    }
    await addToPortfolio(outcomes)
    const quotes = await priced
    if ('error' in quotes) throw quotes.error
    const { failed } = quotes
    if (outcomes.length) db.forgetUndo()
    if (!problem) db.set('synced', new Date().toISOString())
    const read = summary(outcomes, before) || (problem ? '' : cloud ? (found ? 'No new statements in Nextcloud.' : NO_FILES) : 'Nextcloud is not connected yet; set it up in Settings.')
    const news = failed.length ? `No new price for ${failed.join(', ')}.` : db.get('SELECT 1 FROM etfs') ? 'Prices are up to date.' : ''
    return reply(c, [read, problem, news].filter(Boolean).join(' '))
  }))
  api.post('/statements', bodyLimit({ maxSize: 5 * MAX_BYTES }), (c) => alone(async () => {
    const files = [(await c.req.parseBody({ all: true })).file].flat().filter((f) => f instanceof File)
    if (!files.length) throw new UserError('No file was sent.')
    const outcomes: Outcome[] = [], before = bookings(db).length
    for (const f of files) {
      if (f.size > MAX_BYTES) outcomes.push({ result: 'failed', error: 'The file is larger than 20 MB.' })
      else outcomes.push(await addFile(db, { name: f.name.slice(0, 200), source: 'upload', bytes: new Uint8Array(await f.arrayBuffer()) }, today()))
    }
    await addToPortfolio(outcomes)
    if (outcomes.some((o) => o.result === 'added' && o.depot)) db.forgetUndo()
    return reply(c, summary(outcomes, before) || 'These statements were already read.')
  }))
  api.put('/statements/:id', bodyLimit({ maxSize: 4096 }), async (c) => {
    const id = Number(c.req.param('id')), body = await json(c)
    const file = db.get('SELECT name, from_date, to_date FROM files WHERE id = ? AND error IS NULL AND depot IS NULL', id)
    if (!file) throw new UserError('This file is no longer listed.')
    if (![body.from, body.to].every((d) => d === undefined || isDate(d))) throw new UserError('Pick a valid date.')
    const entries = db.all<{ date: string }>('SELECT date FROM bookings WHERE file = ?', id) as Entry[]
    let period
    try { period = periodOf({ from: file.from_date, to: file.to_date, entries }, { from: (body.from as string) ?? null, to: (body.to as string) ?? null }, today()) }
    catch (e) { throw e instanceof StatementError ? new UserError(e.message) : e }
    db.run('UPDATE files SET from_date = ?, to_date = ? WHERE id = ?', period.from, period.to, id)
    return reply(c, `Period of ${file.name} saved.`)
  })
  api.delete('/statements/:id', (c) => {
    const file = db.get('SELECT id, name, path FROM files WHERE id = ?', Number(c.req.param('id')))
    if (!file) throw new UserError('This file is no longer listed.')
    db.transaction(() => {
      db.run('DELETE FROM files WHERE id = ?', file.id)
      // Or the next refresh would bring it back.
      if (file.path) db.run('INSERT OR IGNORE INTO excluded VALUES (?)', homePath(file.path))
    })
    db.forgetUndo()
    return reply(c, `${file.name} and its bookings removed.${file.path ? ' It stays in Nextcloud, but is not read again.' : ''}`)
  })
  // Not during a refresh, which could bring half of it back.
  api.delete('/accounts/:id', (c) => alone(async () => reply(c, removeAccount(db, c.req.param('id'), connection()?.folder ?? ''))))

  /* Teaching the app a PDF layout */
  const pdf = async (c: Context) => {
    const f = db.get('SELECT id, name, path, content FROM files WHERE id = ? AND error IS NOT NULL', Number(c.req.param('id')))
    if (!f) throw new UserError('This file is no longer listed, or was read by now.')
    if (!f.content) {
      const cloud = connection()
      const bytes = f.path && cloud ? await new Nextcloud(cloud).download(f.path) : null
      if (!bytes) throw new UserError('Add this file once more, then the app can show it.')
      db.run('UPDATE files SET content = ? WHERE id = ?', bytes, f.id)
      f.content = bytes
    }
    return f as { id: number; name: string; content: Uint8Array }
  }
  api.get('/teach/:id', async (c) => c.json(await openTeach(await pdf(c))))
  api.post('/teach/:id/try', bodyLimit({ maxSize: 16_384 }), async (c) => c.json(await tryTeach(await pdf(c), await json(c), today())))
  api.post('/teach/:id', bodyLimit({ maxSize: 16_384 }), async (c) => {
    const file = await pdf(c), hash = db.get('SELECT hash FROM files WHERE id = ?', file.id)?.hash
    const { format, from, to } = await learnFrom(file, await json(c), today())
    return alone(async () => {
      db.run('INSERT INTO formats (bank, added, rule) VALUES (?, ?, ?)', format.bank, today(), JSON.stringify(format))
      const before = bookings(db).length
      const read = (await readAgain(db, today())).filter((o) => o.result === 'added')
      await addToPortfolio(read)
      db.run('UPDATE files SET from_date = ?, to_date = ? WHERE hash = ? AND error IS NULL', from, to, hash)
      db.forgetUndo()
      return reply(c, `${format.bank} learned. ${summary(read, before)}`)
    })
  })
  api.delete('/formats/:id', (c) => {
    const format = db.get('SELECT id, bank FROM formats WHERE id = ?', Number(c.req.param('id')))
    if (!format) throw new UserError('This layout is no longer listed.')
    db.run('DELETE FROM formats WHERE id = ?', format.id)
    return reply(c, `Layout of ${format.bank} removed. Statements already read stay.`)
  })

  api.put('/nextcloud', bodyLimit({ maxSize: 4096 }), async (c) => {
    if (fromEnv) throw new UserError('Nextcloud is set in the server’s environment.')
    const body = await json(c)
    const field = (k: string) => (typeof body[k] === 'string' ? body[k].trim() : '')
    const url = field('url').includes('://') ? field('url') : `https://${field('url')}`
    if (!URL.canParse(url) || new URL(url).protocol !== 'https:') throw new UserError('Enter the address of your Nextcloud, starting with https://.')
    const old = connection()
    // The password is only reused for the server and user it was given for.
    const saved = old && old.url === url && old.user === field('user') ? old.password : ''
    const next: Connection = { url, user: field('user'), password: field('password') || saved, folder: field('folder') }
    if (!next.user || !next.password) throw new UserError('User name and app password are needed.')
    const files = await new Nextcloud(next).list()
    db.set('nextcloud', JSON.stringify(next))
    return reply(c, files.length ? `Connected. Reading ${many(files.length, 'statement file')}…` : `Connected. ${NO_FILES}`)
  })
  api.delete('/nextcloud', (c) => { db.set('nextcloud', null); return reply(c, 'Nextcloud disconnected. Statements already read stay.') })
  api.put('/names', bodyLimit({ maxSize: 4096 }), async (c) => {
    const { names } = await json(c)
    const list = Array.isArray(names) ? names.filter((n) => typeof n === 'string').map((n) => n.trim()).filter(Boolean).slice(0, 10) : []
    if (list.some((n) => plain(n).split(' ').length < 2)) throw new UserError('Enter first name and surname, as printed on your statements.')
    db.set('names', JSON.stringify(list))
    return reply(c, 'Saved. Transfers to and from this name are not counted.')
  })
  api.delete('/demo', (c) => { clearDemo(db); return reply(c, 'Demo data removed. Add your own statements to start.') })
  api.all('*', (c) => c.json({ error: 'Not found.' }, 404))
  app.route('/api', api)

  if (web) {
    app.use('/assets/*', async (c, next) => { await next(); if (c.res.ok) c.header('Cache-Control', 'public, max-age=31536000, immutable') })
    app.use(serveStatic({ root: web }))
    app.get('*', serveStatic({ root: web, path: 'index.html' }))
  }
  return app
}
