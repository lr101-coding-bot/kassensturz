import { createHash } from 'node:crypto'
import type { DepotDocument } from '../parsers/depot.ts'
import { isPdf, readFile } from '../parsers/index.ts'
import type { Format } from '../parsers/taught.ts'
import { StatementError, type Statement } from '../parsers/types.ts'
import { plain } from '../stores/fold.ts'
import type { FileInfo, FormatInfo } from '../shared/types.ts'
import type { Db } from './db.ts'
import { homePath } from './nextcloud.ts'
import { bookings, holderNames } from './spending.ts'

export interface NewFile { name: string; bytes: Uint8Array; source: FileInfo['source']; path?: string; etag?: string }
export type Outcome = { result: 'added'; bookings: number; depot?: DepotDocument } | { result: 'known'; hash: string } | { result: 'failed'; error: string }

/** Kept only while a PDF cannot be read, so that its layout can be taught */
const KEEP_BYTES = 5 * 1024 * 1024
/** Marking places does not help with these. */
const HOPELESS = /\(a scan\)|password|damaged/
/** These neither, but a later version may read them, so they are kept. */
const NOT_AN_ACCOUNT = /depot (?:document|list)/

interface SavedFormat extends Format { id: number }
const loadFormats = (db: Db): SavedFormat[] => db.all('SELECT id, rule FROM formats ORDER BY id DESC').map((r) => ({ ...JSON.parse(r.rule), id: r.id }))

export const addFile = async (db: Db, file: NewFile, now: string): Promise<Outcome> => (await openNew(db, file, now))()

/**
 * Reads a file, and returns how to save it, so that many can be saved in one go. `there` are the paths that exist in
 * Nextcloud: a copy in a second folder does not take the place of the first one.
 */
export async function openNew(db: Db, file: NewFile, now: string, there?: Set<string>): Promise<() => Outcome> {
  const hash = createHash('sha256').update(file.bytes).digest('hex')
  const find = () => db.get('SELECT id, path, closing, depot FROM files WHERE hash = ? AND error IS NULL', hash)
  const keep = (known: Record<string, any>, closing?: number | null): Outcome => {
    if (file.path && !(known.path && there?.has(known.path))) db.run('UPDATE files SET path = ?, etag = ? WHERE id = ?', file.path, file.etag ?? null, known.id)
    if (closing != null) db.run('UPDATE files SET closing = ? WHERE id = ?', closing, known.id)
    return { result: 'known', hash }
  }
  const known = find()
  if (known) {
    // Files read before balances were kept: add the balance now.
    const again = known.closing == null && !known.depot ? (await readFile(file.name, file.bytes).catch(() => null))?.statement : null
    return () => keep(known, again?.closingCents)
  }
  let statement: (Statement & { format?: Format }) | undefined, depot: DepotDocument | undefined, error: string | null = null
  try {
    ({ statement, depot } = await readFile(file.name, file.bytes, loadFormats(db), now))
  } catch (e) {
    if (!(e instanceof StatementError)) console.error(`Could not read a ${file.name.split('.').at(-1)} file:`, e)
    error = e instanceof StatementError ? e.message : 'The file could not be read.'
  }
  return () => db.transaction(() => {
    // The same file may have been saved in the meantime.
    const same = find()
    if (same) return keep(same)
    // A failed file is tried again after an update may have brought its parser. A changed file replaces its old version.
    db.run('DELETE FROM files WHERE hash = ? OR (path IS NOT NULL AND path = ? AND (error IS NOT NULL OR ? IS NOT NULL))', hash, file.path ?? null, error ? null : 'ok')
    const id = store(db, file, hash, now, statement ?? null, error)
    if (depot) storeDepot(db, Number(id), depot)
    if (error && isPdf(file.bytes) && file.bytes.length <= KEEP_BYTES && !HOPELESS.test(error)) db.run('UPDATE files SET content = ? WHERE id = ?', file.bytes, id)
    const format = (statement?.format as SavedFormat | undefined)?.id
    if (format) db.run('UPDATE files SET format = ? WHERE id = ?', format, id)
    return depot ? { result: 'added', bookings: 0, depot } : statement ? { result: 'added', bookings: statement.entries.length } : { result: 'failed', error: error! }
  })
}

export function store(db: Db, file: Omit<NewFile, 'bytes'>, hash: string, now: string, s: Statement | null, error: string | null) {
  const { lastInsertRowid: id } = db.run(
    'INSERT INTO files (name, source, path, etag, hash, added, error, bank, iban, from_date, to_date, checked, closing) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    file.name, file.source, file.path ?? null, file.etag ?? null, hash, now, error, s?.bank ?? null, s?.iban ?? null, s?.from ?? null, s?.to ?? null, s?.checked ? 1 : 0, s?.closingCents ?? null)
  if (!s) return id
  for (const e of s.entries) {
    db.run('INSERT INTO bookings (file, date, purchased, cents, fee, kind, name, text, iban) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, e.date, e.purchasedOn, e.cents, e.feeCents, e.kind, e.name, e.text, e.iban)
  }
  const names = holderNames(db)
  if (s.holder && !names.some((n) => plain(n) === plain(s.holder))) db.set('names', JSON.stringify([...names, s.holder]))
  return id
}

function storeDepot(db: Db, id: number, d: DepotDocument) {
  db.run('UPDATE files SET depot = ?, bank = ?, from_date = ?, to_date = ?, checked = ? WHERE id = ?', d.title, d.bank, d.from, d.to, d.checked ? 1 : 0, id)
  for (const e of d.entries) {
    db.run('INSERT INTO depot_entries (file, type, date, isin, name, shares, cents, price, ref, plan) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', id, e.type, e.date, e.isin, e.name, e.shares, e.cents, e.price, e.ref, e.plan ? 1 : 0)
  }
}

/** Tells whether the user excluded a file, or a folder it is in */
export function excluder(db: Db) {
  const paths = excludedPaths(db)
  return (path: string) => paths.some((e) => (e.endsWith('/') ? path.startsWith(e) : path === e))
}
export const excludedPaths = (db: Db) => db.all('SELECT path FROM excluded ORDER BY path').map((r) => r.path as string)

/** Tries the PDFs again that could not be read before, for example with a layout that was just taught. */
export async function readAgain(db: Db, now: string): Promise<Outcome[]> {
  const outcomes: Outcome[] = []
  const isExcluded = excluder(db)
  // One at a time: hundreds of PDFs would not fit into memory together.
  for (const { id, path } of db.all('SELECT id, path FROM files WHERE error IS NOT NULL AND content IS NOT NULL')) {
    if (path && isExcluded(homePath(path))) continue
    const f = db.get('SELECT name, source, path, etag, content FROM files WHERE id = ?', id)
    if (!f) continue
    outcomes.push(await addFile(db, { name: f.name, source: f.source, path: f.path ?? undefined, etag: f.etag ?? undefined, bytes: f.content }, now))
  }
  return outcomes
}

export function loadFiles(db: Db): FileInfo[] {
  const counted = new Map<number, number>()
  for (const b of bookings(db)) counted.set(b.file, (counted.get(b.file) ?? 0) + 1)
  const isExcluded = excluder(db)
  return db.all(`SELECT f.id, f.name, f.path, f.source, f.added, f.error, f.bank, f.iban, f.from_date, f.to_date, f.checked, f.depot, f.content IS NOT NULL OR f.path IS NOT NULL AS available,
      (SELECT COUNT(*) FROM bookings b WHERE b.file = f.id) + (SELECT COUNT(*) FROM depot_entries d WHERE d.file = f.id) AS bookings FROM files f ORDER BY f.error IS NULL, COALESCE(f.to_date, f.added) DESC, f.id DESC`)
    .map((f) => ({
      id: f.id, name: f.name, path: f.path && homePath(f.path), source: f.source, added: f.added, error: f.error, bank: f.bank, iban: f.iban, from: f.from_date, to: f.to_date, checked: !!f.checked, bookings: f.bookings, depot: f.depot, elsewhere: f.depot ? 0 : f.bookings - (counted.get(f.id) ?? 0),
      teachable: !!f.error && !!f.available && /\.pdf$/i.test(f.name) && !HOPELESS.test(f.error) && !NOT_AN_ACCOUNT.test(f.error),
    }))
    .filter((f) => !f.error || !f.path || !isExcluded(f.path))
}

export const formatList = (db: Db): FormatInfo[] =>
  db.all('SELECT id, bank, added, (SELECT COUNT(*) FROM files WHERE format = formats.id) AS files FROM formats ORDER BY bank, id') as unknown as FormatInfo[]
