import { dkbPdf } from './dkb-pdf.ts'
import { readPdf } from './pdf.ts'
import { readCsv, readExcel } from './sheet.ts'
import { table } from './table.ts'
import { StatementError, type Statement, type StatementFile, type StatementParser } from './types.ts'

/** The first parser that recognises a file reads it, so specific banks come before the general one. */
export const parsers: StatementParser[] = [dkbPdf, table]

const startsWith = (bytes: Uint8Array, ...magic: number[]) => magic.every((b, i) => bytes[i] === b)

async function open(name: string, bytes: Uint8Array): Promise<StatementFile> {
  const file: StatementFile = { name, pages: [], rows: [] }
  try {
    if (startsWith(bytes, 0x25, 0x50, 0x44, 0x46)) file.pages = await readPdf(bytes)
    else if (startsWith(bytes, 0x50, 0x4b)) file.rows = await readExcel(bytes)
    else if (startsWith(bytes, 0xd0, 0xcf)) throw new StatementError('Old .xls files cannot be read. Save it as .xlsx or CSV.')
    else file.rows = readCsv(bytes)
  } catch (e) {
    if (e instanceof StatementError) throw e
    throw new StatementError(/password/i.test(String(e)) ? 'The PDF is protected with a password.' : 'The file is damaged or not a PDF, Excel or CSV file.')
  }
  return file
}

export async function readStatement(name: string, bytes: Uint8Array): Promise<Statement> {
  const file = await open(name, bytes)
  if (bytes[0] === 0x25 && !file.pages.flat().length) throw new StatementError('The PDF contains only pictures of text (a scan).')
  const parser = parsers.find((p) => p.matches(file))
  if (!parser) throw new StatementError(file.pages.length ? 'No parser for this bank’s PDF yet. Its CSV or Excel export can be read.' : 'No bookings table found in this file.')
  return parser.parse(file)
}
