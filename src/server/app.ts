import { serveStatic } from '@hono/node-server/serve-static'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { compress } from 'hono/compress'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { secureHeaders } from 'hono/secure-headers'
import { today as now } from '../shared/dates.ts'
import type { State } from '../shared/types.ts'
import { plain } from '../stores/fold.ts'
import { Auth, SESSION_SECONDS } from './auth.ts'
import { clearDemo } from './demo.ts'
import { addEtf, edits, type Body } from './edits.ts'
import type { Db } from './db.ts'
import { UserError } from './errors.ts'
import { addFile, loadFiles, type Outcome } from './files.ts'
import { MAX_BYTES, Nextcloud, type Connection } from './nextcloud.ts'
import { loadPortfolio, runPlans } from './portfolio.ts'
import { refreshPrices, savePrices, type PriceSource } from './prices.ts'
import { loadSavings } from './savings.ts'
import { loadWealth } from './wealth.ts'
import { holderNames, loadSpending } from './spending.ts'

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
    const byDay = new Map<string, number>()
    const savings = loadSavings(db, today(), (date, balance) => byDay.set(date, balance))
    const { valueAt, ...portfolio } = loadPortfolio(db, today())
    return {
      today: today(), demo: db.setting('demo') === '1', canUndo: db.canUndo, passwordLogin: !!auth,
      spending: loadSpending(db), portfolio, savings, wealth: loadWealth(db, today(), portfolio, savings, valueAt, byDay), files: loadFiles(db),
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
  const summary = (outcomes: Outcome[]) => {
    const added = outcomes.filter((o) => o.result === 'added'), failed = outcomes.filter((o) => o.result === 'failed')
    const parts: string[] = []
    if (added.length) parts.push(`${many(added.length, 'new statement')} read, ${many(added.reduce((s, o) => s + o.bookings, 0), 'booking')} added.`)
    if (failed.length === 1) parts.push(`1 file could not be read: ${failed[0].error}`)
    else if (failed.length) parts.push(`${failed.length} files could not be read. See Statements.`)
    return parts.join(' ')
  }

  api.post('/refresh', (c) => alone(async () => {
    const cloud = connection()
    const outcomes: Outcome[] = []
    let problem = '', found = 0
    if (cloud) {
      try {
        const nc = new Nextcloud(cloud)
        const files = await nc.list()
        found = files.length
        for (const f of files) {
          if (f.etag && db.get('SELECT 1 FROM files WHERE path = ? AND etag = ? AND error IS NULL', f.path, f.etag)) continue
          const bytes = await nc.download(f.path)
          outcomes.push(bytes ? await addFile(db, { name: f.name, path: f.path, etag: f.etag, source: 'nextcloud', bytes }, today()) : { result: 'failed', error: `${f.name} is larger than 20 MB.` })
        }
      } catch (e) {
        if (!(e instanceof UserError)) throw e
        problem = e.message
      }
    }
    const failed = await refreshPrices(db, prices)
    if (outcomes.length) db.forgetUndo()
    const read = summary(outcomes) || (problem ? '' : cloud ? (found ? 'No new statements in Nextcloud.' : NO_FILES) : 'Nextcloud is not connected yet; set it up under Statements.')
    const priced = failed.length ? `No new price for ${failed.join(', ')}.` : db.get('SELECT 1 FROM etfs') ? 'Prices are up to date.' : ''
    return reply(c, [read, problem, priced].filter(Boolean).join(' '))
  }))
  api.post('/statements', bodyLimit({ maxSize: 5 * MAX_BYTES }), (c) => alone(async () => {
    const files = [(await c.req.parseBody({ all: true })).file].flat().filter((f) => f instanceof File)
    if (!files.length) throw new UserError('No file was sent.')
    const outcomes: Outcome[] = []
    for (const f of files) {
      if (f.size > MAX_BYTES) outcomes.push({ result: 'failed', error: 'The file is larger than 20 MB.' })
      else outcomes.push(await addFile(db, { name: f.name.slice(0, 200), source: 'upload', bytes: new Uint8Array(await f.arrayBuffer()) }, today()))
    }
    return reply(c, summary(outcomes) || 'These statements were already read.')
  }))
  api.delete('/statements/:id', (c) => {
    const file = db.get('SELECT id, name FROM files WHERE id = ?', Number(c.req.param('id')))
    if (!file) throw new UserError('This file is no longer listed.')
    db.run('DELETE FROM files WHERE id = ?', file.id)
    return reply(c, `${file.name} and its bookings removed.`)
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
