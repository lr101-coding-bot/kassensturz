import { createHash } from 'node:crypto'
import { openFile } from '../parsers/index.ts'
import { chunksOf, learn, suggest, tryOut, type Chunk, type Format } from '../parsers/taught.ts'
import { StatementError, type PageSize } from '../parsers/types.ts'
import { isDate } from '../shared/dates.ts'
import type { Mark, Teaching, TeachFile, TeachResult } from '../shared/types.ts'
import type { Body } from './edits.ts'
import { UserError } from './errors.ts'

interface Pdf { id: number; name: string; content: Uint8Array }
const MAX_PAGES = 60

/** While marking, the same file is asked for after every click. */
let latest: { content: string; chunks: Chunk[]; sizes: PageSize[] } | null = null
async function open(pdf: Pdf) {
  const content = createHash('sha256').update(pdf.content).digest('hex')
  if (latest?.content === content) return latest
  const file = await asked(() => openFile(pdf.name, pdf.content))
  const chunks = chunksOf(file.pages.slice(0, MAX_PAGES))
  if (!chunks.length) throw new UserError('This PDF contains no text that could be marked.')
  return (latest = { content, chunks, sizes: (file.sizes ?? []).slice(0, MAX_PAGES) })
}

async function asked<T>(work: () => T | Promise<T>): Promise<T> {
  try { return await work() } catch (e) { throw e instanceof StatementError ? new UserError(e.message) : e }
}

export async function openTeach(pdf: Pdf): Promise<TeachFile> {
  const { chunks, sizes } = await open(pdf)
  return {
    name: pdf.name, suggested: suggest(chunks),
    pages: sizes.map((s, page) => ({
      width: s.width, height: s.height,
      texts: chunks.flatMap((c, id) => (c.page === page ? [{ id, x: c.x - s.left, y: s.bottom + s.height - c.y, width: c.width, size: c.size, text: c.text }] : [])),
    })),
  }
}

function teaching(body: Body, count: number): Teaching {
  const mark = (v: unknown): Mark | null => {
    if (v == null) return null
    if (!Number.isInteger(v) || (v as number) < 0 || (v as number) >= count) throw new UserError('A mark does not fit this file. Reload the page.')
    return v as number
  }
  const day = (v: unknown) => {
    if (v == null || v === '') return null
    if (!isDate(v)) throw new UserError('Pick a valid date.')
    return v
  }
  const bank = typeof body.bank === 'string' ? body.bank.trim() : ''
  if (bank.length > 40) throw new UserError('The bank’s name is too long (at most 40 characters).')
  const rows = Array.isArray(body.bookings) ? body.bookings : []
  if (rows.length !== 2 || rows.some((r) => !r || typeof r !== 'object')) throw new UserError('Mark two bookings.')
  return {
    bank, bookings: rows.map((r: Body) => ({ date: mark(r.date), name: mark(r.name), amount: mark(r.amount), out: typeof r.out === 'boolean' ? r.out : null })),
    opening: mark(body.opening), closing: mark(body.closing), account: mark(body.account), from: day(body.from), to: day(body.to), known: mark(body.known),
    skip: (Array.isArray(body.skip) ? body.skip.slice(0, 50) : []).map(mark).filter((m) => m != null), nameAlone: typeof body.nameAlone === 'boolean' ? body.nameAlone : null,
  }
}

export async function tryTeach(pdf: Pdf, body: Body, today: string): Promise<TeachResult> {
  const { chunks } = await open(pdf)
  const t = teaching(body, chunks.length)
  return asked(() => tryOut(chunks, learn(chunks, t, today, pdf.name), today, t.bookings.map((b) => b.amount), t, pdf.name))
}

/** The finished layout, or the reason why it cannot be used yet */
export async function learnFrom(pdf: Pdf, body: Body, today: string): Promise<{ format: Format; from: string; to: string }> {
  const { chunks } = await open(pdf)
  const t = teaching(body, chunks.length)
  if (!t.bank) throw new UserError('Enter the bank’s name.')
  return asked(() => {
    const format = learn(chunks, t, today, pdf.name)
    const { off, from, to } = tryOut(chunks, format, today, [], t, pdf.name)
    if (off) throw new UserError('The bookings do not add up to the closing balance yet.')
    return { format, from, to }
  })
}
