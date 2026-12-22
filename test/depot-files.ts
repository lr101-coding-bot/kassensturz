import { makePdf } from './pdf.ts'

/** Made-up depot documents, laid out as banks print them: a label on the left, its value further right. */
const page = (lines: string[][]) => makePdf([lines.map((cells, i) => cells.map((text, k) => ({ x: [60, 200, 330, 430, 500][k], y: 800 - i * 14, text }))).flat()])
const de = (n: number, digits = 2) => n.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: 6 })

export const WORLD = 'IE00BK5BQT80', APPLE = 'US0378331005', EUROPE = 'DE0002635307'
interface Trade { isin?: string; name?: string; shares: number; price: number; fee?: number; day: string; order?: string; sale?: boolean; plan?: boolean; value?: number }

export const ing = ({ isin = WORLD, name = 'Vang.FTSE A.-Wo.U.ETF', shares, price, fee = 0, day, order = '10000001.001', sale, plan, value = shares * price }: Trade) => page([
  ['ING-DiBa AG · 60628 Frankfurt am Main'], ['Depotinhaber:', 'Erika Muster'], ['Direkt-Depot Nr.:', '1234567890'], ['Datum:', day],
  [`Wertpapierabrechnung ${sale ? 'Verkauf' : plan ? 'Kauf aus Sparplan' : 'Kauf'}`], ['Ordernummer', order], ['ISIN (WKN)', `${isin} (A1B2C3)`], ['Wertpapierbezeichnung', name], ['', 'Registered Shares'].slice(1),
  ['Nominale', 'Stück', de(shares)], ['Kurs', 'EUR', de(price)], ['Handelsplatz', 'Direkthandel'], ['Ausführungstag / -zeit', `${day} um 09:04:10 Uhr`], ['Kurswert', 'EUR', de(value)],
  ...(fee ? [['Provision', 'EUR', de(fee)]] : []), [`Endbetrag zu Ihren ${sale ? 'Gunsten' : 'Lasten'}`, 'EUR', de(value + (sale ? -fee : fee))], ['Abrechnungs-IBAN', 'DE12 5001 0517 5400 0000 01'], ['Valuta', '31.12.2025'],
])
export const dkb = ({ isin = WORLD, name = 'VANGUARD FTSE ALL-WORLD', shares, price, day, order = '123456/78.00', sale, value = shares * price }: Trade) => page([
  ['10919 Berlin'], ['Depotnummer 500000000'], ['Auftragsnummer', order], ['Datum', day], ['Wertpapier Abrechnung ' + (sale ? 'Verkauf' : 'Kauf')], ['Nominale Wertpapierbezeichnung ISIN (WKN)'],
  [`Stück ${de(shares, 0)} ${name} ${isin} (A2PKXG)`], ['REGISTERED SHARES O.N.'], [`Schlusstag ${day}`], [`Ausführungskurs ${de(price)} EUR`], [`Kurswert ${de(value)}${sale ? '' : '-'} EUR`], [`Ausmachender Betrag ${de(value)}${sale ? '' : '-'} EUR`],
  ['BLZ 12030000 (BIC BYLADEM1001)'],
])
export const dividend = () => page([['ING-DiBa AG'], ['Dividendengutschrift'], ['ISIN (WKN)', `${APPLE} (865985)`], ['Nominale', '5,00 Stück'], ['Zahltag', '15.01.2026'], ['Gesamtbetrag zu Ihren Gunsten', 'EUR', '1,20']])
export const cancelled = () => page([['Deutsche Kreditbank AG'], ['Storno zur Wertpapier Abrechnung vom 05.01.2026'], ['Wertpapier Abrechnung Kauf'], ['Stück 2', 'X', APPLE]])
export const bond = () => page([['ING-DiBa AG'], ['Wertpapierabrechnung Kauf'], ['ISIN (WKN)', `${EUROPE} (263530)`], ['Nominale', 'EUR 2.000,00'], ['Kurs', '97,50 %']])
export const list = (rows: [isin: string, name: string, shares: number, price: number][], day = '31.12.2025', off = 0) => page([
  ['Musterbank AG'], ['Depotauszug', `per ${day}`], ['ISIN', 'Bezeichnung', 'Stück', 'Kurs', 'Kurswert EUR'],
  ...rows.map(([isin, name, shares, price]) => [isin, name, de(shares), de(price), de(Math.round(shares * price * 100) / 100 + off)]),
])
export const halfYear = () => page([
  ['10919 Berlin, BYLADEM1001'], ['Halbjahresabrechnung Sparplan'], ['Wertpapierbezeichnung', 'ISIN (WKN)'], ['VANGUARD FTSE ALL-WORLD', `${WORLD} (A2PKXG)`],
  ['Kauf 90,00 531781/77.00 40,1900 1,0000 2,2394 05.01.2026 07.01.2026 0,00 0,00'], ['Kauf 90,00 548714/63.00 41,4900 1,0000 2,1692 05.02.2026 07.02.2026 0,00 0,00'], ['Im Abrechnungszeitraum erworbene Anteile Stück 4,4086'],
])
