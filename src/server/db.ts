import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { machineFee } from '../parsers/dkb-pdf.ts'
import { sameBank } from '../stores/fold.ts'
import { CATEGORIES } from '../stores/brands.ts'

/** Each entry runs once, in order. Never change one that was released; add another. */
const MIGRATIONS: (string | ((db: Db) => void))[] = [
  `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
   CREATE TABLE files (
     id INTEGER PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL, path TEXT, etag TEXT, hash TEXT NOT NULL UNIQUE,
     added TEXT NOT NULL, error TEXT, bank TEXT, iban TEXT, from_date TEXT, to_date TEXT, checked INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX files_path ON files (path);
   CREATE TABLE bookings (
     id INTEGER PRIMARY KEY, file INTEGER NOT NULL REFERENCES files ON DELETE CASCADE, date TEXT NOT NULL, purchased TEXT NOT NULL,
     cents INTEGER NOT NULL, fee INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL, iban TEXT NOT NULL);
   CREATE INDEX bookings_file ON bookings (file);
   CREATE TABLE categories (name TEXT PRIMARY KEY, position INTEGER NOT NULL);
   CREATE TABLE stores (name TEXT PRIMARY KEY, category TEXT, regular INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE aliases (recognised TEXT PRIMARY KEY, store TEXT NOT NULL);
   CREATE TABLE own_accounts (name TEXT PRIMARY KEY);
   CREATE TABLE etfs (
     id INTEGER PRIMARY KEY, isin TEXT NOT NULL, name TEXT NOT NULL, symbol TEXT NOT NULL,
     plan_cents INTEGER NOT NULL, plan_day INTEGER NOT NULL, plan_next TEXT NOT NULL);
   CREATE TABLE trades (
     id INTEGER PRIMARY KEY, etf INTEGER NOT NULL REFERENCES etfs ON DELETE CASCADE, date TEXT NOT NULL,
     shares REAL NOT NULL, cents INTEGER NOT NULL, kind TEXT NOT NULL, estimated INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE prices (symbol TEXT NOT NULL, date TEXT NOT NULL, price REAL NOT NULL, manual INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (symbol, date)) WITHOUT ROWID;
   CREATE TABLE phases (id INTEGER PRIMARY KEY, bank TEXT NOT NULL, rate REAL NOT NULL, from_date TEXT NOT NULL UNIQUE, until_date TEXT);
   CREATE TABLE moves (id INTEGER PRIMARY KEY, date TEXT NOT NULL, kind TEXT NOT NULL, cents INTEGER NOT NULL, note TEXT NOT NULL);
   CREATE TABLE savings_plans (from_date TEXT PRIMARY KEY, cents INTEGER NOT NULL, day INTEGER NOT NULL);`,
  `ALTER TABLE files ADD COLUMN closing INTEGER;
   CREATE TABLE uncounted_accounts (account TEXT PRIMARY KEY);`,
  // content: only of PDFs that could not be read, so that their layout can be taught
  `CREATE TABLE formats (id INTEGER PRIMARY KEY, bank TEXT NOT NULL, added TEXT NOT NULL, rule TEXT NOT NULL);
   ALTER TABLE files ADD COLUMN content BLOB;
   ALTER TABLE files ADD COLUMN format INTEGER REFERENCES formats ON DELETE SET NULL;
   CREATE TABLE routes (account TEXT NOT NULL, name TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (account, name));`,
  // joined: whether it is the money whose interest is calculated; NULL goes by the bank's name
  `CREATE TABLE savings_accounts (account TEXT PRIMARY KEY, joined INTEGER);
   CREATE TABLE depot (bank TEXT NOT NULL);`,
  // Paths as in Nextcloud; a folder ends with a slash
  `CREATE TABLE excluded (path TEXT PRIMARY KEY);`,
  // depot: what kind of depot document a file is; NULL for statements of bank accounts
  // total: which number a correction sets, 'shares' or 'paid'
  `ALTER TABLE files ADD COLUMN depot TEXT;
   ALTER TABLE trades ADD COLUMN total TEXT;
   CREATE TABLE depot_entries (
     id INTEGER PRIMARY KEY, file INTEGER NOT NULL REFERENCES files ON DELETE CASCADE, type TEXT NOT NULL, date TEXT NOT NULL, isin TEXT NOT NULL,
     name TEXT NOT NULL, shares REAL NOT NULL, cents INTEGER, price REAL, ref TEXT NOT NULL, plan INTEGER NOT NULL);
   CREATE INDEX depot_entries_file ON depot_entries (file);`,
  // Fees of cash machines abroad were taken for euros.
  (db) => {
    for (const b of db.all(`SELECT id, text, fee FROM bookings WHERE fee > 0 AND text LIKE '%Fremdentgelt%'`)) {
      const fee = machineFee(b.text)
      if (fee !== b.fee) db.run('UPDATE bookings SET fee = ? WHERE id = ?', fee, b.id)
    }
  },
  // Several Tagesgeld accounts at the same time, each on a track of its own
  (db) => {
    db.sql.exec(`
      CREATE TABLE phases_new (id INTEGER PRIMARY KEY, track INTEGER NOT NULL DEFAULT 1, bank TEXT NOT NULL, rate REAL NOT NULL, from_date TEXT NOT NULL, until_date TEXT, UNIQUE (track, from_date));
      INSERT INTO phases_new SELECT id, 1, bank, rate, from_date, until_date FROM phases; DROP TABLE phases; ALTER TABLE phases_new RENAME TO phases;
      ALTER TABLE moves ADD COLUMN track INTEGER NOT NULL DEFAULT 1;
      CREATE TABLE plans_new (track INTEGER NOT NULL DEFAULT 1, from_date TEXT NOT NULL, cents INTEGER NOT NULL, day INTEGER NOT NULL, PRIMARY KEY (track, from_date));
      INSERT INTO plans_new SELECT 1, from_date, cents, day FROM savings_plans; DROP TABLE savings_plans; ALTER TABLE plans_new RENAME TO savings_plans;
      ALTER TABLE savings_accounts RENAME TO savings_old;
      CREATE TABLE savings_accounts (account TEXT PRIMARY KEY, track INTEGER NOT NULL)`)
    const phases = db.all('SELECT bank FROM phases')
    const begun = db.get(`SELECT MIN(d) AS d FROM (SELECT from_date AS d FROM phases UNION SELECT date FROM moves UNION SELECT from_date FROM savings_plans)`)!.d as string | null
    let next = 2, free = !begun
    for (const { account, joined } of db.all('SELECT * FROM savings_old')) {
      const f = db.get(`SELECT f.bank, (SELECT MIN(g.from_date) FROM files g WHERE COALESCE(NULLIF(g.iban, ''), NULLIF(g.bank, 'Other bank'), 'file ' || g.id) = ?1 AND g.depot IS NULL) AS first
        FROM files f WHERE COALESCE(NULLIF(f.iban, ''), NULLIF(f.bank, 'Other bank'), 'file ' || f.id) = ?1 AND f.error IS NULL AND f.depot IS NULL ORDER BY f.to_date DESC`, account)
      const named = f && phases.some((p) => sameBank(p.bank, f.bank))
      // An older account at a bank that is not listed was never part of the calculation. It only seemed to end when that began.
      const same = f && begun && (joined == null ? named : joined && (named || f.first >= begun))
      db.run('INSERT INTO savings_accounts VALUES (?, ?)', account, same || free ? 1 : next++)
      if (!same) free = false
    }
    db.run('DROP TABLE savings_old')
  },
  // Changes to Tagesgeld lines that come from statements. NULL leaves a value as it was read; skip 1 = not counted, 0 = counted in any case
  `CREATE TABLE line_edits (line TEXT PRIMARY KEY, account TEXT NOT NULL, date TEXT, cents INTEGER, skip INTEGER);`,
  // What was in a bank account at the end of a day, entered by the user
  `CREATE TABLE balances (account TEXT NOT NULL, date TEXT NOT NULL, cents INTEGER NOT NULL, PRIMARY KEY (account, date));`,
  // Colours the user chose
  `ALTER TABLE categories ADD COLUMN color TEXT; CREATE TABLE look (field TEXT PRIMARY KEY, color TEXT NOT NULL);`,
]

/** What the user edits by hand, and so what "Undo" brings back. Parents come before children. */
const EDITABLE = ['categories', 'stores', 'aliases', 'own_accounts', 'etfs', 'trades', 'phases', 'moves', 'savings_plans', 'uncounted_accounts', 'routes', 'savings_accounts', 'excluded', 'line_edits', 'balances', 'look']

type Row = Record<string, any>

export class Db {
  readonly sql: DatabaseSync
  #undo: Record<string, Row[]> | null = null

  constructor(path: string) {
    this.sql = new DatabaseSync(path)
    this.sql.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000')
    const { user_version: version } = this.get('PRAGMA user_version')!
    if (version > MIGRATIONS.length) throw new Error('The database was written by a newer version of Kassensturz.')
    for (let v = version; v < MIGRATIONS.length; v++) {
      this.transaction(() => {
        const step = MIGRATIONS[v]
        if (typeof step === 'string') this.sql.exec(step)
        else step(this)
        if (v === 0) CATEGORIES.forEach((c, i) => this.run('INSERT INTO categories VALUES (?, ?)', c, i))
        this.sql.exec(`PRAGMA user_version = ${v + 1}`)
      })
    }
  }

  static open(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return new Db(join(dir, 'kassensturz.db'))
  }

  all<T = Row>(sql: string, ...args: SQLInputValue[]) { return this.sql.prepare(sql).all(...args) as T[] }
  get<T = Row>(sql: string, ...args: SQLInputValue[]) { return this.sql.prepare(sql).get(...args) as T | undefined }
  run(sql: string, ...args: SQLInputValue[]) { return this.sql.prepare(sql).run(...args) }

  transaction<T>(work: () => T): T {
    if (this.sql.isTransaction) return work()
    this.sql.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.sql.exec('COMMIT')
      return result
    } catch (e) {
      this.sql.exec('ROLLBACK')
      throw e
    }
  }

  setting(key: string) { return this.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key)?.value }
  set(key: string, value: string | null) {
    if (value == null) this.run('DELETE FROM settings WHERE key = ?', key)
    else this.run('INSERT INTO settings VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value', key, value)
  }

  get canUndo() { return this.#undo !== null }
  forgetUndo() { this.#undo = null }

  /** Runs one edit completely or not at all, and remembers how things were before. */
  edit<T>(work: () => T): T {
    const before = Object.fromEntries(EDITABLE.map((t) => [t, this.all(`SELECT * FROM ${t}`)]))
    const result = this.transaction(work)
    this.#undo = before
    return result
  }

  undo() {
    const before = this.#undo
    if (!before) return false
    this.transaction(() => {
      for (const t of [...EDITABLE].reverse()) this.run(`DELETE FROM ${t}`)
      for (const t of EDITABLE) for (const row of before[t]) {
        const columns = Object.keys(row)
        this.run(`INSERT INTO ${t} (${columns}) VALUES (${columns.map(() => '?')})`, ...(Object.values(row) as SQLInputValue[]))
      }
    })
    this.#undo = null
    return true
  }
}
