import type { DepotDocument } from '../parsers/depot.ts'
import { isIsin } from '../parsers/depot.ts'
import { sameBank } from '../stores/fold.ts'
import type { Db } from './db.ts'
import { savePrices, type PriceSource } from './prices.ts'

/**
 * Adds the securities of new documents to the portfolio, with their market prices. One without a market price keeps the
 * prices from its documents; its ISIN then stands in for the ticker, and the next refresh looks for it again.
 */
export async function addSecurities(db: Db, prices: PriceSource, docs: DepotDocument[], today: string): Promise<string[]> {
  const added: string[] = []
  for (const [isin, entries] of Map.groupBy(docs.flatMap((d) => d.entries), (e) => e.isin)) {
    if (!db.get('SELECT 1 FROM etfs WHERE isin = ?', isin)) {
      // The files are saved already, so no problem with the price service may lose what is in them.
      const quote = await prices.find(isin).catch(() => null)
      // Added earlier by its ticker, so it is the same one.
      const known = quote && db.all('SELECT id, isin FROM etfs WHERE symbol = ?', quote.symbol).find((e) => !isIsin(e.isin))
      if (quote) savePrices(db, quote)
      if (known) db.run('UPDATE etfs SET isin = ? WHERE id = ?', isin, known.id)
      else {
        const name = quote?.name || entries.find((e) => e.name)?.name || isin
        db.run('INSERT INTO etfs (isin, name, symbol, plan_cents, plan_day, plan_next) VALUES (?, ?, ?, 0, 1, ?)', isin, name, quote?.symbol ?? isin, today)
        added.push(name)
      }
    }
    if (db.get('SELECT 1 FROM etfs WHERE isin = ? AND symbol = isin', isin)) {
      for (const e of entries) if (e.price) db.run('INSERT OR IGNORE INTO prices VALUES (?, ?, ?, 1)', isin, e.date, e.price)
    }
  }
  // Depots at two banks are one portfolio here, so both are named.
  for (const bank of new Set(docs.filter((d) => d.entries.length && d.bank !== 'Depot').map((d) => d.bank))) {
    const old = db.get('SELECT bank FROM depot')?.bank as string | undefined
    if (old?.split(' + ').some((b) => sameBank(b, bank))) continue
    const both = old ? `${old} + ${bank}` : bank
    if (both.length > 40) continue
    db.run('DELETE FROM depot')
    db.run('INSERT INTO depot VALUES (?)', both)
  }
  return added
}
