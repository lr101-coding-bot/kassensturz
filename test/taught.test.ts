import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openFile, readFile } from '../src/parsers/index.ts'
import { chunksOf, learn, suggest, tryOut, type Chunk } from '../src/parsers/taught.ts'
import type { Teaching } from '../src/shared/types.ts'
import { columnsLayout, makePdf, signedLayout, typewriterLayout, type Sample } from './pdf.ts'

const readStatement = async (...args: Parameters<typeof readFile>) => (await readFile(...args)).statement!
const TODAY = '2026-03-10'
const JAN: Sample[] = [
  ['02.01', 'Lastschrift', 'ALDI SUED', ['KARLSRUHE KAUFUMSATZ 30.12', 'ARN12345'], -3050],
  ['03.01', 'Gehalt/Rente', 'Beispiel Software GmbH', ['Gehalt Januar'], 245000],
  ['03.01', 'Ueberweisung', 'Erika Muster', ['Tagesgeld'], -20000],
  ['12.01', 'Gutschrift', 'Max Beispiel', ['Rechnung vom 05.01.2026 ueber 12,50'], 1250],
  ['15.01', 'Dauerauftrag/Terminueberw.', 'Wohnbau Sued GmbH', ['Miete', 'Januar', 'Whg 14'], -123456],
]
const FEB: Sample[] = [['02.02', 'Lastschrift', 'REWE Markt', ['KARLSRUHE'], -1099], ['20.02', 'Lastschrift', 'LIDL', ['x'], -100001]]

const chunks = async (pdf: Uint8Array) => chunksOf((await openFile('x.pdf', pdf)).pages)
/** Marks what a user would click: the nth place where a text is found. */
const teach = (all: Chunk[], bank: string, rows: [string, string, string, boolean][], more: Partial<Teaching> = {}): Teaching => {
  const nth = (text: string) => { const [t, n = '0'] = text.split('#'); const i = all.flatMap((c, k) => (c.text === t ? [k] : []))[+n]; assert.ok(i != null, `"${text}" is not one piece of: ${all.map((c) => c.text).join(' | ')}`); return i }
  return { bank, bookings: rows.map(([date, name, amount, out]) => ({ date: nth(date), name: nth(name), amount: nth(amount), out })), from: null, to: null, skip: [], nameAlone: null, ...suggest(all), ...more }
}
const brief = (s: { entries: { date: string; name: string; cents: number }[] }) => s.entries.map((e) => [e.date, e.name, e.cents])
const expected = (rows: Sample[]) => rows.map((r) => [`2026-${r[0].split('.').reverse().join('-')}`, r[2], r[4]])

test('taught layout with signs: two marked bookings are enough for all pages and the next month', async () => {
  const pdf = signedLayout(JAN, 100000), all = await chunks(pdf)
  await assert.rejects(readStatement('jan.pdf', pdf), /does not know this layout/)
  const f = learn(all, teach(all, 'Musterbank', [['02.01.2026', 'Lastschrift ALDI SUED', '-30,50', true], ['03.01.2026', 'Gehalt/Rente Beispiel Software GmbH', '2.450,00', false]]), TODAY)
  const s = await readStatement('jan.pdf', pdf, [f], TODAY)
  assert.deepEqual(brief(s), expected(JAN))
  assert.deepEqual([s.bank, s.iban, s.checked, s.closingCents, s.to], ['Musterbank', 'DE12500105175400000001', true, 199744, '2026-01-28'])
  assert.deepEqual([s.entries[0].kind, s.entries[0].text, s.entries[4].text], ['Lastschrift', 'KARLSRUHE KAUFUMSATZ 30.12 ARN12345', 'Miete Januar Whg 14'], 'page footer and value dates stay out')
  assert.deepEqual(brief(await readStatement('feb.pdf', signedLayout(FEB, 199744, { month: '02' }), [f], TODAY)), expected(FEB))
  await assert.rejects(readStatement('feb.pdf', signedLayout(FEB, 199744, { month: '02', closing: 100 }), [f], TODAY), /Does not add up/)
  await assert.rejects(readStatement('other.pdf', makePdf([[{ x: 50, y: 700, text: 'Andere Bank' }]]), [f], TODAY), /does not know this layout/)
})

test('taught typewriter layout: spaces as columns, S and H, no year, December in a January statement', async () => {
  const rows: Sample[] = [['30.12', 'Basislastschrift', 'Stadtwerke Musterstadt', ['Strom'], -6400], ...JAN]
  const pdf = typewriterLayout(rows, -5000), all = await chunks(pdf)
  const t = teach(all, 'Beispiel-Bank', [['30.12.', 'Stadtwerke Musterstadt', '64,00 S', true], ['02.01.', 'ALDI SUED', '30,50 S', true]])
  t.account = all.findIndex((c) => c.text.startsWith('Kontonummer'))
  const s = await readStatement('x.pdf', pdf, [learn(all, t, TODAY)], TODAY)
  assert.deepEqual(brief(s), [['2025-12-30', 'Stadtwerke Musterstadt', -6400], ...expected(JAN)], 'money in is read, though only money out was marked')
  assert.deepEqual([s.checked, s.closingCents, s.iban, s.entries[1].kind], [true, 88344, '1234567', 'Lastschrift'])
})

test('taught layout with a column each for money out and in, and the date only once a day', async () => {
  const pdf = columnsLayout(JAN, 100000), all = await chunks(pdf)
  const t = teach(all, 'Zweispalten Bank', [['3. Januar 2026', 'Beispiel Software GmbH', '2.450,00', false], ['3. Januar 2026', 'Erika Muster', '200,00', true]])
  assert.deepEqual(brief(await readStatement('x.pdf', pdf, [learn(all, t, TODAY)], TODAY)), expected(JAN))
  for (const out of [[null, null], [false, null], [false, false]]) {
    t.bookings.forEach((b, i) => { b.out = out[i] })
    const tried = tryOut(all, learn(all, t, TODAY), TODAY, t.bookings.map((b) => b.amount))
    assert.deepEqual([tried.off, tried.out], [0, [false, true]], 'the balances tell which way the money went')
  }
})

test('teaching explains what is wrong with a mark, and leaves out lines that are no bookings', async () => {
  const pdf = signedLayout([...JAN, ['16.01', 'Hinweis', 'Werbung', [], 777]], 100000, { closing: 199744 }), all = await chunks(pdf)
  const t = teach(all, 'M', [['02.01.2026', 'Lastschrift ALDI SUED', '-30,50', true], ['03.01.2026', 'Gehalt/Rente Beispiel Software GmbH', '2.450,00', false]])
  assert.equal(tryOut(all, learn(all, t, TODAY), TODAY).off, -777)
  const right = learn(all, { ...t, skip: [all.findIndex((c) => c.text === '7,77')] }, TODAY)
  assert.deepEqual([tryOut(all, right, TODAY).off, tryOut(all, right, TODAY).bookings.length], [0, 5])
  const swapped = structuredClone(t); swapped.bookings[0].amount = t.bookings[0].name
  assert.throws(() => learn(all, swapped, TODAY), /is not an amount like/)
  assert.throws(() => learn(all, { ...t, known: null }, TODAY), /on every statement/)
  const none = tryOut(all, learn(all, { ...t, opening: null, closing: null }, TODAY), TODAY)
  assert.deepEqual([none.off, none.closing], [null, null])
})

test('directions are found in any order of marking, with a minus or without', async () => {
  const pdf = signedLayout(JAN, 100000), all = await chunks(pdf)
  const out: [string, string, string] = ['02.01.2026', 'Lastschrift ALDI SUED', '-30,50'], into: [string, string, string] = ['03.01.2026', 'Gehalt/Rente Beispiel Software GmbH', '2.450,00'], small: [string, string, string] = ['12.01.2026', 'Gutschrift Max Beispiel', '12,50']
  for (const [a, b] of [[out, into], [into, out], [into, small], [small, out]]) for (const set of [null, true]) {
    const t = teach(all, 'M', [[...a, true], [...b, true]])
    t.bookings.forEach((x) => { x.out = set })
    assert.equal(tryOut(all, learn(all, t, TODAY), TODAY).off, 0, `${a[1]} then ${b[1]}, ${set}`)
  }
  // Without balances nothing can be checked, so the printed signs count.
  const t = teach(all, 'M', [[...into, true], [...out, true]], { opening: null, closing: null })
  t.bookings.forEach((x) => { x.out = null })
  assert.deepEqual(brief(await readStatement('x.pdf', pdf, [learn(all, t, TODAY)], TODAY)), expected(JAN))
})

test('bookings without a year: the head, the file name or the bookings tell it, and nothing has to be marked', async () => {
  // Without the invoice date in the purpose, which would give the year away
  const rows: Sample[] = [['30.12', 'Basislastschrift', 'Stadtwerke Musterstadt', ['Strom'], -6400], ...JAN.map(([d, k, n, , c]): Sample => [d, k, n, ['x'], c])]
  const read = async (head: string, file: string, to: string | null = null, today = '2026-12-22') => {
    const pdf = typewriterLayout(rows, 5000, head, false), all = await chunks(pdf)
    const t = { ...teach(all, 'B', [['30.12.', 'Stadtwerke Musterstadt', '64,00 S', true], ['02.01.', 'ALDI SUED', '30,50 S', true]]), to }
    const r = tryOut(all, learn(all, t, today, file), today, [], t, file)
    return [r.off, r.bookings[0].date, r.bookings[1].date, r.bookings.at(-1)!.date]
  }
  const right = [0, '2025-12-30', '2026-01-02', '2026-01-15']
  assert.deepEqual(await read('Kontoauszug Januar 2026', 'x.pdf'), right)
  assert.deepEqual(await read('Kontoauszug Nr. 1/2026', 'x.pdf'), right)
  assert.deepEqual(await read('Kontoauszug', 'Auszug_2026_01.pdf'), right)
  assert.deepEqual(await read('Kontoauszug', 'x.pdf', '2026-01-31'), right)
  await assert.rejects(read('Kontoauszug', 'x.pdf'), /no year is printed anywhere/)
})

test('balances and IBAN without any text beside them are found again by their place', async () => {
  const page = (month: string, a: string, b: string, c: string): Uint8Array => makePdf([[
    { x: 50, y: 800, text: 'Stille Bank' }, { x: 530, y: 800, text: a, right: true }, { x: 530, y: 700, text: c, right: true }, { x: 300, y: 740, text: 'DE12500105175400000001' },
    ...['03', '04'].flatMap((d, i) => [{ x: 50, y: 600 - i * 40, text: `${d}.${month}.2026` }, { x: 130, y: 600 - i * 40, text: i ? 'LIDL' : 'ALDI' }, { x: 500, y: 600 - i * 40, text: b, right: true }]),
  ]])
  const pdf = page('01', '100,00', '-10,00', '80,00'), all = await chunks(pdf)
  const mark = (t: string) => all.findIndex((c) => c.text === t)
  const t = teach(all, 'Stille Bank', [['03.01.2026', 'ALDI', '-10,00', true], ['04.01.2026', 'LIDL', '-10,00#1', true]], { opening: mark('100,00'), closing: mark('80,00'), account: mark('DE12500105175400000001'), known: 0 })
  const s = await readStatement('feb.pdf', page('02', '1.080,00', '-25,00', '1.030,00'), [learn(all, t, TODAY)], TODAY)
  assert.deepEqual([s.checked, s.closingCents, s.iban, s.entries.length], [true, 103000, 'DE12500105175400000001', 2])
})

test('a picked period must hold all bookings; a whole month is remembered for the next statements', async () => {
  const pdf = signedLayout(JAN, 100000), all = await chunks(pdf)
  const t = teach(all, 'M', [['02.01.2026', 'Lastschrift ALDI SUED', '-30,50', true], ['03.01.2026', 'Gehalt/Rente Beispiel Software GmbH', '2.450,00', false]])
  const picked = { ...t, from: '2026-01-01', to: '2026-01-31' }, f = learn(all, picked, TODAY)
  const r = tryOut(all, f, TODAY, [], picked)
  assert.deepEqual([r.from, r.to, f.wholeMonth], ['2026-01-01', '2026-01-31', true])
  const feb = await readStatement('feb.pdf', signedLayout(FEB, 199744, { month: '02' }), [f], TODAY)
  assert.deepEqual([feb.from, feb.to], ['2026-02-01', '2026-02-28'])
  const both = await readStatement('x.pdf', signedLayout([JAN[4], FEB[0]], 500000, { month: '02' }), [f], TODAY)
  assert.deepEqual([both.from, both.to], ['2026-01-15', '2026-02-28'], 'not a month: the printed date counts')
  assert.throws(() => learn(all, { ...t, from: '2026-01-03' }, TODAY), /first booking is from 02.01.2026/)
  assert.throws(() => learn(all, { ...t, to: '2026-01-10' }, TODAY), /last booking is from 15.01.2026/)
  assert.throws(() => learn(all, { ...t, to: '2026-04-01' }, TODAY), /future/)
})
