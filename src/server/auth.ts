import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Db } from './db.ts'

const DAYS = 30
export const SESSION_SECONDS = DAYS * 86_400
const sha = (s: string) => createHash('sha256').update(s).digest()

export class Auth {
  readonly #db: Db
  readonly #password: Buffer
  readonly #failed = new Map<string, { count: number; until: number }>()

  constructor(db: Db, password: string) {
    this.#db = db
    this.#password = sha(password)
    // Changing the password signs every device out.
    const mark = createHash('sha256').update('mark:' + password).digest('hex')
    if (db.setting('password_mark') !== mark) {
      db.run('DELETE FROM sessions')
      db.set('password_mark', mark)
    }
  }

  /** Returns a session token, null for a wrong password, or the seconds to wait after too many attempts. */
  signIn(password: string, address: string): string | null | number {
    const now = Date.now()
    for (const [a, f] of this.#failed) if (f.until < now) this.#failed.delete(a)
    const tries = this.#failed.get(address)
    if (tries && tries.count >= 8) return Math.ceil((tries.until - now) / 1000)
    if (!timingSafeEqual(sha(password), this.#password)) {
      this.#failed.set(address, { count: (tries?.count ?? 0) + 1, until: now + 15 * 60_000 })
      return null
    }
    this.#failed.delete(address)
    const token = randomBytes(32).toString('base64url')
    this.#db.run('DELETE FROM sessions WHERE expires < ?', now)
    this.#db.run('INSERT INTO sessions VALUES (?, ?)', sha(token).toString('hex'), now + SESSION_SECONDS * 1000)
    return token
  }

  isValid = (token: string | undefined) => !!token && !!this.#db.get('SELECT 1 FROM sessions WHERE hash = ? AND expires > ?', sha(token).toString('hex'), Date.now())
  signOut(token: string | undefined) { if (token) this.#db.run('DELETE FROM sessions WHERE hash = ?', sha(token).toString('hex')) }
}
