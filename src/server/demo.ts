import type { Entry } from '../parsers/types.ts'
import { addDays, daysIn, iso } from '../shared/dates.ts'
import type { Db } from './db.ts'
import { store } from './files.ts'

/** Same numbers on every run */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const CARD = 'Kartenzahlung', DEBIT = 'Basislastschrift', ORDER = 'Dauerauftrag'
/** kind, times a month, lowest and highest euros, day of the month if fixed, spellings as banks print them */
const SHOPS: [string, number, number, number, number, string[]][] = [
  [ORDER, 1, 780, 780, 1, ['Wohnbau Sued GmbH Miete Whg 14']],
  [DEBIT, 1, 64, 64, 5, ['Stadtwerke Karlsruhe GmbH Abschlag Strom 4711']],
  [CARD, 5.5, 11, 48, 0, ['ALDI SUED SAGT DANKE//KARLSRUHE/DE', 'ALDI SÜD//ETTLINGEN/DE', 'ALDI NORD FIL. 0815//BERLIN/DE', 'ALDI SUED 4711/Kaiserallee 12/76133 Karlsruhe/DE']],
  [CARD, 3.6, 7, 39, 0, ['REWE Markt GmbH-Zw//Karlsruhe/DE', 'REWE SAGT DANKE 44030029//Karlsruhe/DE', 'REWE TO GO//STUTTGART/DE']],
  [CARD, 1.4, 9, 34, 0, ['LIDL DIENSTLEISTUNG//KARLSRUHE/DE', 'LIDL SAGT DANKE 1234']],
  [CARD, 1.7, 6, 31, 0, ['DM DROGERIEMARKT//KARLSRUHE/DE', 'DM FIL.1234//ETTLINGEN/DE']],
  [CARD, 2.6, 8, 95, 0, ['AMZN.Mktp.DE.AB12XXXX/800.279.6620/../LU', 'AMAZON EU S.A R.L.', 'Amazon.de*2K3LM/../LU']],
  [CARD, 0.25, 28, 210, 0, ['IKEA DEUTSCHLAND//KARLSRUHE/DE']],
  [CARD, 0.35, 15, 90, 0, ['DECATHLON 1187//KARLSRUHE/DE']],
  [CARD, 1.3, 18, 89, 0, ['DB VERTRIEB GMBH//FRANKFURT/DE', 'DB FERNVERKEHR AG']],
  [DEBIT, 1, 58, 58, 3, ['KVV GmbH Deutschlandticket']],
  [DEBIT, 1.8, 16, 37, 0, ['PayPal Europe S.a.r.l. et Cie S.C.A 1034567/PP.1234.PP/. Lieferando, Ihr Einkauf bei Lieferando', 'LIEFERANDO.DE//BERLIN/DE']],
  [CARD, 2.2, 4, 19, 0, ['CAFE BLEU//KARLSRUHE/DE', 'SumUp *Cafe Bleu', 'CAFÉ BLEU GMBH 0042//KARLSRUHE/DE']],
  [CARD, 1, 13.99, 13.99, 14, ['NETFLIX.COM//AMSTERDAM/NL']],
  [CARD, 1, 10.99, 10.99, 8, ['SPOTIFY P2XXXX//STOCKHOLM/SE']],
  [DEBIT, 1, 8.99, 8.99, 28, ['E-Plus Service GmbH Gebuehr fuer Kombi-Paket S. Aldi Talk sagt DANKE']],
  ['Verfügung Geldautomat', 0.9, 30, 100, 0, ['11112222/Bahnhofstrasse 1 12345 Karlsruhe/DE Fremdentgelt 4,95 EUR']],
]

/** Three years of made-up statements that run through the same recognition as real ones. */
export function seedDemo(db: Db, today: string) {
  const r = random(42), [thisYear] = today.split('-').map(Number), me = 'Erika Muster'
  let balance = 240_000
  const entry = (date: string, euros: number, kind: string, text: string, fee = 0): Entry =>
    ({ date, purchasedOn: date, cents: Math.round(euros * 100), kind, name: '', text, iban: '', feeCents: fee })
  db.transaction(() => {
    for (let y = thisYear - 2; y <= thisYear; y++) for (let m = 1; m <= 12; m++) {
      const last = iso(y, m, daysIn(y, m)), end = last < today ? last : addDays(today, -1)
      if (iso(y, m, 1) > end) break
      const entries: Entry[] = [entry(iso(y, m, 1), 2450, 'Lohn, Gehalt, Rente', `Beispiel Software GmbH LOHN / GEHALT ${m}/${y}`)]
      for (const [kind, times, low, high, day, texts] of SHOPS) {
        const count = day ? 1 : Math.floor(times) + (r() < times % 1 ? 1 : 0)
        for (let i = 0; i < count; i++) {
          const cash = kind.startsWith('Verf')
          const euros = day ? low : cash ? Math.ceil((low + r() * (high - low)) / 10) * 10 : low + (high - low) * r() ** 1.6
          entries.push(entry(iso(y, m, day || 1 + Math.floor(r() * daysIn(y, m))), -(euros + (cash ? 5.49 : 0)), kind, texts[Math.floor(r() * texts.length)], cash ? 549 : 0))
        }
      }
      if (m % 3 === 1) entries.push(entry(iso(y, m, 10), 120, 'Zahlungseingang', 'Jonas Beispiel Urlaub, Essen'))
      entries.push(entry(iso(y, m, 2), -250, ORDER, `${me} Aktien`), entry(iso(y, m, 3), -200, ORDER, `${me} Tagesgeld`))
      if (y === thisYear && m === +today.slice(5, 7)) entries.push(entry(end, -41.27, CARD, 'NAEHSTUDIO SONNENSCHEIN//BRETTEN/DE'))
      const known = entries.filter((e) => e.date <= end).sort((a, b) => (a.date < b.date ? -1 : 1))
      balance += known.reduce((sum, e) => sum + e.cents, 0)
      const file = { name: `Demo_Kontoauszug_${y}_${String(m).padStart(2, '0')}.pdf`, source: 'demo' as const }
      store(db, file, `demo-${y}-${m}`, today, { bank: 'Demo bank', iban: 'DEMO', holder: '', from: iso(y, m, 1), to: end, checked: true, closingCents: balance, entries: known }, null)
    }
    db.set('names', JSON.stringify([me]))
    const start = iso(thisYear - 2, 2, 2)
    const etf = db.run('INSERT INTO etfs (isin, name, symbol, plan_cents, plan_day, plan_next) VALUES (?, ?, ?, 20000, 2, ?)', 'IE00BK5BQT80', 'Vanguard FTSE All-World', 'VWCE.DE', start)
    db.run(`INSERT INTO trades (etf, date, shares, cents, kind) VALUES (?, ?, 21.5, 225000, 'opening')`, etf.lastInsertRowid, iso(thisYear - 2, 1, 1))
    db.run('INSERT INTO etfs (isin, name, symbol, plan_cents, plan_day, plan_next) VALUES (?, ?, ?, 5000, 2, ?)', 'IE00B4L5Y983', 'iShares Core MSCI World', 'EUNL.DE', start)
    db.run('INSERT INTO phases (bank, rate, from_date, until_date) VALUES (?, ?, ?, ?)', 'VW Bank', 3.3, iso(thisYear - 2, 1, 1), iso(thisYear - 1, 8, 31))
    db.run('INSERT INTO phases (bank, rate, from_date, until_date) VALUES (?, ?, ?, ?)', 'Bank Zwei', 2.75, iso(thisYear - 1, 9, 1), addDays(today, 40))
    db.run(`INSERT INTO moves (date, kind, cents, note) VALUES (?, 'in', 350000, 'First deposit')`, iso(thisYear - 2, 1, 1))
    db.run('INSERT INTO savings_plans (from_date, cents, day) VALUES (?, 20000, 3)', iso(thisYear - 2, 2, 1))
    db.run(`INSERT INTO routes VALUES ('DEMO', 'tagesgeld', 'savings'), ('DEMO', 'aktien', 'portfolio')`)
    db.set('demo', '1')
  })
}

export function clearDemo(db: Db) {
  db.transaction(() => {
    db.run(`DELETE FROM files WHERE source = 'demo'`)
    for (const t of ['etfs', 'phases', 'moves', 'savings_plans', 'aliases', 'own_accounts', 'stores', 'routes', 'savings_accounts', 'uncounted_accounts', 'balances', 'depot']) db.run(`DELETE FROM ${t}`)
    const names: string[] = JSON.parse(db.setting('names') ?? '[]')
    db.set('names', JSON.stringify(names.filter((n) => n !== 'Erika Muster')))
    db.set('demo', '0')
  })
  db.forgetUndo()
}
