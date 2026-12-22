/** Text at a position, in Helvetica or, with "mono", in Courier. `right` aligns it to the right of x. */
export interface Line { x: number; y: number; text: string; size?: number; mono?: boolean; right?: boolean }

const WIDE: Record<string, number> = { ' ': 278, '.': 278, ',': 278, '-': 333, '/': 278, ':': 278 }
/** Good enough for digits, which is all that gets aligned */
const width = (s: string, size: number) => ([...s].reduce((w, c) => w + (WIDE[c] ?? (/\d/.test(c) ? 556 : 600)), 0) * size) / 1000

/** A small but real PDF, so tests go through the same reader as bank statements. */
export function makePdf(pages: Line[][]): Uint8Array {
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}]>>`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>', '<</Type/Font/Subtype/Type1/BaseFont/Courier/Encoding/WinAnsiEncoding>>']
  for (const lines of pages) {
    const stream = lines.map((l) => {
      const size = l.size ?? 9, x = l.right ? l.x - width(l.text, size) : l.x
      return `BT /${l.mono ? 'C' : 'H'} ${size} Tf ${x.toFixed(2)} ${l.y} Td (${l.text.replace(/[\\()]/g, '\\$&').replace(/€/g, '\\200')}) Tj ET`
    }).join('\n')
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</H 3 0 R/C 4 0 R>>>>/Contents ${objects.length + 2} 0 R>>`, `<</Length ${stream.length}>>stream\n${stream}\nendstream`)
  }
  let out = '%PDF-1.4\n'
  const offsets = objects.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj${o}endobj\n`; return at })
  const start = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${start}\n%%EOF`
  return Uint8Array.from(out, (c) => c.charCodeAt(0))
}

const euro = (cents: number) => (Math.abs(cents) / 100).toLocaleString('de-DE', { minimumFractionDigits: 2 })
export type Sample = [date: string, kind: string, name: string, purpose: string[], cents: number]

/** Value date below the booking date, amounts with a minus, two pages */
export function signedLayout(rows: Sample[], opening: number, { month = '01', closing = opening + rows.reduce((s, r) => s + r[4], 0) } = {}) {
  const head = (n: number): Line[] => [
    { x: 60, y: 800, text: 'Musterbank Direkt AG', size: 14 }, { x: 60, y: 780, text: `Kontoauszug ${month}/2026, Seite ${n}` },
    { x: 60, y: 600, text: 'Buchung' }, { x: 60, y: 590, text: 'Valuta' }, { x: 130, y: 600, text: 'Buchung / Verwendungszweck' }, { x: 530, y: 600, text: 'Betrag (EUR)', right: true },
    { x: 60, y: 40, text: 'Musterbank Direkt AG, Vorstand: Jemand, UST-ID DE123456789', size: 7 },
  ]
  const top: Line[] = [
    { x: 350, y: 740, text: 'IBAN' }, { x: 420, y: 740, text: 'DE12 5001 0517 5400 0000 01' }, { x: 350, y: 725, text: 'Alter Saldo' }, { x: 530, y: 725, text: `${euro(opening)} Euro`.replace(' Euro', ''), right: true },
    { x: 350, y: 710, text: 'Neuer Saldo' }, { x: 530, y: 710, text: euro(closing), right: true }, { x: 350, y: 695, text: 'Datum' }, { x: 420, y: 695, text: `28.${month}.2026` },
  ]
  const pages: Line[][] = []
  const half = Math.ceil(rows.length / 2)
  for (const [i, part] of [rows.slice(0, half), rows.slice(half)].entries()) {
    const page = [...head(i + 1), ...(i ? [] : top)]
    let y = 570
    for (const [date, kind, name, purpose, cents] of part) {
      page.push({ x: 60, y, text: `${date}.2026` }, { x: 130, y, text: `${kind} ${name}` }, { x: 530, y, text: `${cents < 0 ? '-' : ''}${euro(cents)}`, right: true }, { x: 60, y: y - 11, text: `${date}.2026` })
      purpose.forEach((p, k) => page.push({ x: 130, y: y - 11 * (k + 1), text: p }))
      y -= 11 * Math.max(2, purpose.length + 1) + 8
    }
    pages.push(page)
  }
  return makePdf(pages)
}

/** Typewriter font, no year, S and H, every line one text */
export function typewriterLayout(rows: Sample[], opening: number, made = 'Kontoauszug Nr. 1/2026   erstellt am 31.01.2026', dated = true) {
  const line = (a: string, b: string, cents: number) => `${a.padEnd(14)}${b.padEnd(44)}${euro(cents).padStart(12)} ${cents < 0 ? 'S' : 'H'}`
  const texts = ['Beispiel-Bank Suedwest eG', '', made, 'Kontonummer: 1234567', '', 'Bu-Tag Wert   Vorgang', line('', `alter Kontostand${dated ? ' vom 31.12.2025' : ''}`, opening)]
  for (const [date, kind, name, purpose, cents] of rows) texts.push(line(`${date}. ${date}.`, kind, cents), ...[name, ...purpose].map((t) => ' '.repeat(14) + t))
  texts.push(line('', `neuer Kontostand${dated ? ' vom 31.01.2026' : ''}`, opening + rows.reduce((s, r) => s + r[4], 0)))
  return makePdf([texts.flatMap((text, i) => (text ? [{ x: 40, y: 790 - i * 12, text, mono: true }] : []))])
}

/** One column for money out and one for money in, the date only once a day */
export function columnsLayout(rows: Sample[], opening: number) {
  const page: Line[] = [
    { x: 50, y: 800, text: 'Zweispalten Bank', size: 13 }, { x: 50, y: 760, text: 'Anfangssaldo per 01.01.2026' }, { x: 530, y: 760, text: euro(opening), right: true },
    { x: 440, y: 735, text: 'Soll', right: true }, { x: 530, y: 735, text: 'Haben', right: true },
  ]
  let y = 715, last = ''
  for (const [date, kind, name, purpose, cents] of rows) {
    if (date !== last) page.push({ x: 50, y, text: `${+date.slice(0, 2)}. Januar 2026` })
    last = date
    page.push({ x: 130, y, text: name }, { x: cents < 0 ? 440 : 530, y, text: euro(cents), right: true })
    for (const p of [kind, ...purpose]) page.push({ x: 130, y: (y -= 11), text: p })
    y -= 20
  }
  page.push({ x: 50, y, text: 'Endsaldo per 31.01.2026' }, { x: 530, y, text: euro(opening + rows.reduce((s, r) => s + r[4], 0)), right: true })
  return makePdf([page])
}
