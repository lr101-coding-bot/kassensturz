import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { TextPiece } from './types.ts'

export async function readPdf(bytes: Uint8Array): Promise<TextPiece[][]> {
  // pdf.js takes ownership of the buffer it is given, so hand it a copy.
  const task = getDocument({ data: bytes.slice(), verbosity: 0 })
  const pdf = await task.promise
  const pages: TextPiece[][] = []
  for (let n = 1; n <= pdf.numPages; n++) {
    const { items } = await (await pdf.getPage(n)).getTextContent()
    pages.push(
      items.flatMap((i) =>
        'str' in i && i.str.trim() ? [{ x: i.transform[4], y: i.transform[5], width: i.width, text: i.str.trim() }] : [],
      ),
    )
  }
  await task.destroy()
  return pages
}
