import { readSheet } from 'read-excel-file/node'

/** Banks export either UTF-8 or the old Windows encoding. */
function decode(bytes: Uint8Array) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

export function readCsv(bytes: Uint8Array): string[][] {
  return split(decode(bytes).replace(/^\uFEFF/, ''))
}

function split(text: string): string[][] {
  const count = (c: string) => text.split(c).length
  const separator = [';', '\t', ','].sort((a, b) => (b === ',' ? 0 : count(b)) - (a === ',' ? 0 : count(a)))[0]
  const sep = count(separator) > 1 ? separator : ','
  const rows: string[][] = [[]]
  let cell = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"') quoted = false
      else cell += c
    } else if (c === '"' && !cell) quoted = true
    else if (c === sep) { rows.at(-1)!.push(cell); cell = '' }
    else if (c === '\n') { rows.at(-1)!.push(cell); cell = ''; rows.push([]) }
    else if (c !== '\r') cell += c
  }
  rows.at(-1)!.push(cell)
  // Excel may save a CSV with every line as one quoted cell.
  if (rows.length > 1 && rows.every((r) => r.length === 1) && /[,;\t]"/.test(rows[0][0])) return split(rows.map((r) => r[0]).join('\n'))
  return rows
}

export async function readExcel(bytes: Uint8Array): Promise<string[][]> {
  const rows = await readSheet(Buffer.from(bytes))
  return rows.map((row) => row.map((c) => (c == null ? '' : c instanceof Date ? c.toISOString().slice(0, 10) : String(c))))
}
