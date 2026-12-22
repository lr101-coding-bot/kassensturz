import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { PageSize, TextPiece } from './types.ts'

export async function readPdf(bytes: Uint8Array): Promise<{ pages: TextPiece[][]; sizes: PageSize[] }> {
  // pdf.js takes ownership of the buffer it is given, so hand it a copy.
  const task = getDocument({ data: bytes.slice(), verbosity: 0 })
  try {
    const pdf = await task.promise
    const pages: TextPiece[][] = [], sizes: PageSize[] = []
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      const [left, bottom, right, top] = page.view
      sizes.push({ left, bottom, width: right - left, height: top - bottom })
      pages.push((await page.getTextContent()).items.flatMap((i) => {
        if (!('str' in i) || !i.str.trim()) return []
        const [a, b, , d, x, y] = i.transform as number[]
        const char = i.width / i.str.length, text = i.str.trim()
        return [{ x: x + (i.str.length - i.str.trimStart().length) * char, y, width: text.length * char, size: Math.abs(d) || i.height || 9, text, ...(Math.abs(b) > Math.abs(a) && { turned: true }) }]
      }))
    }
    return { pages, sizes }
  } finally {
    await task.destroy()
  }
}
