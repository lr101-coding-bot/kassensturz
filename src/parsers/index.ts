import { dkbPdf } from './dkb-pdf.ts'
import { readPdf } from './pdf.ts'
import { readCsv, readExcel } from './sheet.ts'
import { table } from './table.ts'
import { readTaught, type Format } from './taught.ts'
import { StatementError, type Statement, type StatementFile, type StatementParser } from './types.ts'

/** The first parser that recognises a file reads it, so specific banks come before the general one. */
export const parsers: StatementParser[] = [dkbPdf, table]

const startsWith = (bytes: Uint8Array, ...magic: number[]) => magic.every((b, i) => bytes[i] === b)

export async function openFile(name: string, bytes: Uint8Array): Promise<StatementFile> {
  const file: StatementFile = { name, pages: [], rows: [] }
  try {
    if (isPdf(bytes)) Object.assign(file, await readPdf(bytes))
    else if (startsWith(bytes, 0x50, 0x4b)) file.rows = await readExcel(bytes)
    else if (startsWith(bytes, 0xd0, 0xcf)) throw new StatementError('Old .xls files cannot be read. Save it as .xlsx or CSV.')
    else file.rows = readCsv(bytes)
  } catch (e) {
    if (e instanceof StatementError) throw e
    throw new StatementError(/password/i.test(String(e)) ? 'The PDF is protected with a password.' : 'The file is damaged or not a PDF, Excel or CSV file.')
  }
  return file
}

export const isPdf = (bytes: Uint8Array) => startsWith(bytes, 0x25, 0x50, 0x44, 0x46)

/** `formats` are the PDF layouts the user taught, newest first. They also get a try when a built-in parser fails. */
export async function readStatement(name: string, bytes: Uint8Array, formats: Format[] = [], today = new Date().toISOString().slice(0, 10)): Promise<Statement & { format?: Format }> {
  const file = await openFile(name, bytes)
  if (isPdf(bytes) && !file.pages.flat().length) throw new StatementError('The PDF contains only pictures of text (a scan).')
  const parser = parsers.find((p) => p.matches(file))
  let problem: unknown
  if (parser) {
    try { return parser.parse(file) } catch (e) { problem = e }
  }
  try {
    const taught = readTaught(file, formats, today)
    if (taught) return taught
  } catch (e) { problem ??= e }
  throw problem ?? new StatementError(file.pages.length ? 'The app does not know this layout yet.' : 'No bookings table found in this file.')
}
