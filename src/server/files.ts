import { createHash } from 'node:crypto'
import { readStatement } from '../parsers/index.ts'
import { StatementError, type Statement } from '../parsers/types.ts'
import { plain } from '../stores/fold.ts'
import type { FileInfo } from '../shared/types.ts'
import type { Db } from './db.ts'
import { holderNames } from './spending.ts'

export interface NewFile { name: string; bytes: Uint8Array; source: FileInfo['source']; path?: string; etag?: string }
export type Outcome = { result: 'added'; bookings: number } | { result: 'known' } | { result: 'failed'; error: string }

export async function addFile(db: Db, file: NewFile, now: string): Promise<Outcome> {
  const hash = createHash('sha256').update(file.bytes).digest('hex')
  const known = db.get('SELECT id, error, closing FROM files WHERE hash = ?', hash)
  if (known && !known.error) {
    if (file.path) db.run('UPDATE files SET path = ?, etag = ? WHERE id = ?', file.path, file.etag ?? null, known.id)
    // Files read before balances were kept: add the balance now.
    if (known.closing == null) {
      const again = await readStatement(file.name, file.bytes).catch(() => null)
      if (again?.closingCents != null) db.run('UPDATE files SET closing = ? WHERE id = ?', again.closingCents, known.id)
    }
    return { result: 'known' }
  }
  let statement: Statement | null = null, error: string | null = null
  try {
    statement = await readStatement(file.name, file.bytes)
  } catch (e) {
    if (!(e instanceof StatementError)) console.error(`Could not read a ${file.name.split('.').at(-1)} file:`, e)
    error = e instanceof StatementError ? e.message : 'The file could not be read.'
  }
  db.transaction(() => {
    // A failed file is tried again after an update may have brought its parser. A changed file replaces its old version.
    db.run('DELETE FROM files WHERE hash = ? OR (path IS NOT NULL AND path = ? AND (error IS NOT NULL OR ? IS NOT NULL))', hash, file.path ?? null, statement && 'ok')
    store(db, file, hash, now, statement, error)
  })
  return statement ? { result: 'added', bookings: statement.entries.length } : { result: 'failed', error: error! }
}

export function store(db: Db, file: Omit<NewFile, 'bytes'>, hash: string, now: string, s: Statement | null, error: string | null) {
  const { lastInsertRowid: id } = db.run(
    'INSERT INTO files (name, source, path, etag, hash, added, error, bank, iban, from_date, to_date, checked, closing) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    file.name, file.source, file.path ?? null, file.etag ?? null, hash, now, error, s?.bank ?? null, s?.iban ?? null, s?.from ?? null, s?.to ?? null, s?.checked ? 1 : 0, s?.closingCents ?? null)
  if (!s) return
  for (const e of s.entries) {
    db.run('INSERT INTO bookings (file, date, purchased, cents, fee, kind, name, text, iban) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, e.date, e.purchasedOn, e.cents, e.feeCents, e.kind, e.name, e.text, e.iban)
  }
  const names = holderNames(db)
  if (s.holder && !names.some((n) => plain(n) === plain(s.holder))) db.set('names', JSON.stringify([...names, s.holder]))
}

export const loadFiles = (db: Db): FileInfo[] =>
  db.all(`SELECT f.*, (SELECT COUNT(*) FROM bookings b WHERE b.file = f.id) AS bookings FROM files f ORDER BY f.error IS NULL, COALESCE(f.to_date, f.added) DESC, f.id DESC`)
    .map((f) => ({ id: f.id, name: f.name, source: f.source, added: f.added, error: f.error, bank: f.bank, iban: f.iban, from: f.from_date, to: f.to_date, checked: !!f.checked, bookings: f.bookings }))
