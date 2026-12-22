import { serve } from '@hono/node-server'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { today } from '../shared/dates.ts'
import { createApp } from './app.ts'
import { Db } from './db.ts'
import { seedDemo } from './demo.ts'
import { refreshPrices, yahoo } from './prices.ts'

/** Reads NAME, or the file named by NAME_FILE (Docker secrets). */
function env(name: string) {
  const file = process.env[`${name}_FILE`]
  return (file ? readFileSync(file, 'utf8').trim() : process.env[name]) || undefined
}
function stop(message: string): never {
  console.error(message)
  process.exit(1)
}

const password = env('APP_PASSWORD')
if (!password && process.env.AUTH !== 'proxy') stop('Set APP_PASSWORD, or AUTH=proxy if a reverse proxy in front already signs people in.')
if (password && password.length < 12) stop('APP_PASSWORD must have at least 12 characters.')

const cloud = { url: env('NEXTCLOUD_URL'), user: env('NEXTCLOUD_USER'), password: env('NEXTCLOUD_PASSWORD'), folder: env('NEXTCLOUD_FOLDER') }
const { url, user, password: cloudPassword, folder } = cloud
if (url && !(user && cloudPassword)) stop('NEXTCLOUD_URL also needs NEXTCLOUD_USER and NEXTCLOUD_PASSWORD.')

const db = Db.open(process.env.DATA_DIR ?? 'data')
if (process.env.DEMO === '1' && db.setting('demo') == null && !db.get('SELECT 1 FROM files')) seedDemo(db, today())

const web = join(import.meta.dirname, '../../dist')
const app = createApp({
  db, prices: yahoo, password, web: existsSync(web) ? web : undefined,
  nextcloud: url ? { url, user: user!, password: cloudPassword!, folder: folder ?? '' } : undefined,
})
const updatePrices = () => refreshPrices(db, yahoo).then((failed) => { if (failed.length) console.warn(`No new price for ${failed.length} ETF(s).`) }, console.error)
void updatePrices()
const timer = setInterval(updatePrices, 3 * 3600_000)

const server = serve({ fetch: app.fetch, port: Number(process.env.PORT ?? 3000), hostname: process.env.HOST ?? '0.0.0.0' }, ({ port }) => console.log(`Kassensturz listens on port ${port}`))
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(timer)
    server.close(() => { db.sql.close(); process.exit(0) })
    setTimeout(() => process.exit(0), 5000).unref()
  })
}
