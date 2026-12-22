import { berlinDate } from '../shared/dates.ts'
import type { Db } from './db.ts'
import { UserError } from './errors.ts'
import { loadPortfolio } from './portfolio.ts'

export interface Quote { symbol: string; name: string; prices: { date: string; price: number }[] }

/** Where prices come from. Only an ISIN or ticker is ever sent. */
export interface PriceSource {
  find(isinOrSymbol: string): Promise<Quote>
  history(symbol: string, range: '1mo' | '10y'): Promise<Quote>
}

const API = 'https://query1.finance.yahoo.com'

async function get(path: string): Promise<any> {
  let res: Response
  try {
    res = await fetch(API + path, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15_000) })
  } catch {
    throw new UserError('The price service cannot be reached right now.')
  }
  if (res.status === 404) return null
  if (!res.ok) throw new UserError(`The price service answered with an error (${res.status}). Try again later.`)
  return res.json()
}

export const yahoo: PriceSource = {
  async history(symbol, range) {
    const result = (await get(`/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`))?.chart?.result?.[0]
    if (!result) throw new UserError(`No prices found for ${symbol}.`)
    if (result.meta.currency !== 'EUR') throw new UserError(`${symbol} is traded in ${result.meta.currency}. Use its euro listing, for example the one ending in .DE.`)
    const day = (seconds: number) => berlinDate(new Date(seconds * 1000))
    const close: (number | null)[] = result.indicators.quote[0].close ?? []
    const prices = new Map<string, number>()
    for (const [i, t] of (result.timestamp ?? []).entries()) if (close[i] != null && close[i] > 0) prices.set(day(t), close[i])
    if (result.meta.regularMarketPrice > 0) prices.set(day(result.meta.regularMarketTime), result.meta.regularMarketPrice)
    return { symbol, name: result.meta.longName ?? result.meta.shortName ?? symbol, prices: [...prices].map(([date, price]) => ({ date, price })) }
  },
  async find(query) {
    const search = async (q: string): Promise<{ symbol: string; longname?: string }[]> =>
      (await get(`/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=20&newsCount=0`))?.quotes ?? []
    let candidates = [query]
    if (/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(query)) {
      const hits = await search(query)
      // An ISIN often finds only London or a listing without history. The same fund's other listings carry the same full name.
      const name = hits.find((h) => h.longname)?.longname
      const same = name ? (await search(name)).filter((h) => h.longname === name) : []
      const rank = (s: string) => { const i = ['.DE', '.AS', '.MI', '.PA', '.F', '.SG'].findIndex((x) => s.endsWith(x)); return i < 0 ? 9 : i }
      candidates = [...new Set([...same, ...hits].map((h) => h.symbol))].sort((a, b) => rank(a) - rank(b))
    }
    let problem: unknown = new UserError(`Nothing found for ${query}. Try the ticker with its exchange, for example VWCE.DE.`)
    let best: Quote | undefined
    for (const symbol of candidates.slice(0, 5)) {
      try {
        const quote = await yahoo.history(symbol, '10y')
        if (quote.prices.length > (best?.prices.length ?? 0)) best = quote
        if (quote.prices.length > 20) break
      } catch (e) { problem = e }
    }
    if (!best) throw problem
    return best
  },
}

export function savePrices(db: Db, quote: Quote) {
  db.transaction(() => {
    for (const p of quote.prices) {
      db.run('INSERT INTO prices VALUES (?, ?, ?, 0) ON CONFLICT DO UPDATE SET price = excluded.price, manual = 0', quote.symbol, p.date, p.price)
    }
  })
}

/** ISINs without a listing, and when they were last looked for. Looking takes several requests. */
const missing = new WeakMap<PriceSource, Map<string, number>>()
const LOOK_AGAIN = 2 * 3600_000

/** Returns the names of ETFs whose price could not be read; the others are up to date. */
export async function refreshPrices(db: Db, source: PriceSource): Promise<string[]> {
  const failed: string[] = []
  const { etfs, trades } = loadPortfolio(db, berlinDate(new Date()))
  // What was sold completely needs no new prices.
  const wanted = etfs.filter((e) => e.shares > 0.0005 || e.planCents || !trades.some((t) => t.etf === e.id))
  const nowhere = missing.get(source) ?? missing.set(source, new Map()).get(source)!
  await Promise.all([...new Map(wanted.map((e) => [e.symbol, e])).values()].map(async ({ symbol, name, isin }) => {
    const last = db.get('SELECT MAX(date) AS d FROM prices WHERE symbol = ? AND manual = 0', symbol)?.d
    const recent = last && Date.now() - Date.parse(last) < 20 * 864e5
    try {
      if (symbol === isin && isin.length === 12) {
        if (Date.now() - (nowhere.get(isin) ?? 0) < LOOK_AGAIN) { failed.push(name); return }
        nowhere.set(isin, Date.now())
        const quote = await source.find(isin)
        nowhere.delete(isin)
        savePrices(db, quote)
        db.run('UPDATE etfs SET symbol = ? WHERE isin = ?', quote.symbol, isin)
      } else savePrices(db, await source.history(symbol, recent ? '1mo' : '10y'))
    } catch { failed.push(name) }
  }))
  return failed.sort()
}
