import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dkbPdf } from '../src/parsers/dkb-pdf.ts'
import { readFile } from '../src/parsers/index.ts'
import type { TextPiece } from '../src/parsers/types.ts'

const at = (x: number, y: number, text: string): TextPiece => ({ x, y, width: 50, text })

/** Synthetic statement laid out like the real DKB PDF, including a page break and footer. */
const pages = (closing = '2.025,55') => [
  [
    at(43, 769, 'Deutsche Kreditbank AG'), at(69, 660, 'Frau'), at(69, 648, 'Erika Muster'), at(69, 635, 'Weg 1'),
    at(68, 544, 'Kontoauszug 1/2026'), at(68, 530, 'Girokonto 1234567890, DE00 1203 0000 1234 5678 90, DKB-Cash'),
    at(123, 511, 'Erläuterung'), at(123, 494, 'Kontostand am 02.01.2026, Auszug Nr.'), at(529, 495, '1.000,00'),
    at(70, 479, '05.01.2026'), at(123, 479, 'Kartenzahlung onl / Wert: 04.01.2026'), at(430, 480, '-20,00'),
    at(123, 467, 'AMZN.Mktp.DE.XYZ/800.279.6620 /../LU'), at(123, 457, '2026-01-03T10:15 Debitk.12'),
    at(70, 431, '07.01.2026'), at(123, 431, 'Verfügung Geldautomat'), at(430, 432, '-54,95'),
    at(123, 419, '11112222/Bahnhofstrasse 1 12345 Kar lsruhe/DE Fremdentgelt 4,95'),
    at(70, 80, 'Deutsche Kreditbank AG'), at(171, 80, 'Vorsitzender des Aufsichtsrats'), at(171, 70, 'Jemand'),
  ],
  [
    at(123, 711, 'Erläuterung'), at(70, 690, '08.01.2026'), at(123, 690, 'Überweisung'), at(430, 691, '-100,00'),
    at(123, 678, 'Erika Muster Tagesgeld DATUM 08.01.2026, 10.30 UHR'),
    at(70, 660, '09.01.2026'), at(123, 660, 'Zahlungseingang'), at(530, 661, '1.200,50'), at(123, 648, 'Max Beispiel Miete'),
    at(123, 630, 'Kontostand am 10.01.2026 um 18:02 Uhr'), at(529, 631, closing), at(394, 600, '-174,95'),
  ],
]

const readStatement = async (name: string, content: Uint8Array) => (await readFile(name, content)).statement!

test('DKB PDF: reads bookings across pages and checks the balance', () => {
  const file = { name: 'x.pdf', pages: pages(), rows: [] }
  assert.ok(dkbPdf.matches(file))
  const s = dkbPdf.parse(file)
  assert.deepEqual([s.holder, s.iban, s.from, s.to, s.checked], ['Erika Muster', 'DE00120300001234567890', '2026-01-02', '2026-01-10', true])
  assert.deepEqual(s.entries.map((e) => e.cents), [-2000, -5495, -10000, 120050])
  assert.equal(s.entries[0].purchasedOn, '2026-01-03')
  assert.equal(s.entries[1].feeCents, 495)
  assert.equal(s.closingCents, 202555)
  assert.match(s.entries[1].text, /Karlsruhe/)
  assert.throws(() => dkbPdf.parse({ ...file, pages: pages('2.030,55') }), /Does not add up.*5,00/)
})

const ing = `Umsatzanzeige;Datei erstellt am: 01.02.2026 10:00

IBAN;DE12 5001 0517 5400 0000 00
Kontoname;Girokonto
Bank;ING
Kunde;Erika Muster
Zeitraum;01.01.2026 - 31.01.2026
Saldo;1.170,00;EUR

Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Saldo;Währung;Betrag;Währung
05.01.2026;05.01.2026;VISA ALDI SUED;Lastschrift;NR XXXX 1234 KARLSRUHE DE KAUFUMSATZ 03.01;1.170,00;EUR;-30,00;EUR
02.01.2026;02.01.2026;Max Beispiel;Gutschrift;"Danke; bis bald";1.200,00;EUR;1.200,00;EUR
`
const bytes = (s: string) => new TextEncoder().encode(s)

test('CSV with balances (ING layout): reads and checks, newest first', async () => {
  const s = await readStatement('ing.csv', bytes(ing))
  assert.deepEqual([s.bank, s.iban, s.holder, s.checked, s.from, s.to], ['ING', 'DE12500105175400000000', 'Erika Muster', true, '2026-01-02', '2026-01-05'])
  assert.deepEqual(s.entries.map((e) => [e.name, e.cents, e.text]), [
    ['VISA ALDI SUED', -3000, 'NR XXXX 1234 KARLSRUHE DE KAUFUMSATZ 03.01'], ['Max Beispiel', 120000, 'Danke; bis bald']])
  assert.equal(s.closingCents, 117000)
  await assert.rejects(readStatement('ing.csv', bytes(ing.replace('-30,00', '-31,00'))), /Does not add up/)
})

test('CSV in Windows encoding (ING still sends it)', async () => {
  const latin = Uint8Array.from(ing, (c) => c.charCodeAt(0))
  assert.equal((await readStatement('ing.csv', latin)).entries.length, 2)
})

test('CSV without balances (DKB layout): payee or payer, pending lines skipped, marked unchecked', async () => {
  const s = await readStatement('umsaetze.csv', bytes(`"Girokonto";"DE00120300001234567890"
"Kontostand vom 31.01.2026:";"1.234,56 €"
""
"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)"
"30.01.26";"";"Vorgemerkt";"Erika Muster";"REWE";"x";"Ausgang";"";"-9,99"
"29.01.26";"29.01.26";"Gebucht";"Erika Muster";"LIDL DIENSTLEISTUNG";"x";"Ausgang";"DE99";"-1.012,30"
"28.01.26";"28.01.26";"Gebucht";"Max Beispiel";"Erika Muster";"x";"Eingang";"DE98";"20"
`))
  assert.deepEqual(s.entries.map((e) => [e.date, e.name, e.cents]), [['2026-01-29', 'LIDL DIENSTLEISTUNG', -101230], ['2026-01-28', 'Max Beispiel', 2000]])
  assert.deepEqual([s.checked, s.closingCents], [false, 123456])
  assert.equal(s.iban, 'DE00120300001234567890')
})

test('Volksbank and Sparda layout: account details in every line', async () => {
  const s = await readStatement('a.csv', bytes(`Bezeichnung Auftragskonto;IBAN Auftragskonto;BIC Auftragskonto;Bankname Auftragskonto;Buchungstag;Valutadatum;Name Zahlungsbeteiligter;IBAN Zahlungsbeteiligter;BIC (SWIFT-Code) Zahlungsbeteiligter;Buchungstext;Verwendungszweck;Betrag;Waehrung;Saldo nach Buchung;Bemerkung
Giro;DE11;GENODEF1;Sparda-Bank Baden-Württemberg eG;03.01.2026;03.01.2026;REWE Markt;DE22;X;Basislastschrift;x;-10,00;EUR;90,00;
Giro;DE11;GENODEF1;Sparda-Bank Baden-Württemberg eG;02.01.2026;02.01.2026;Kino;DE22;X;Basislastschrift;x;-5,00;EUR;100,00;
`))
  assert.deepEqual([s.bank, s.iban, s.checked, s.entries[0].iban], ['Sparda', 'DE11', true, 'DE22'])
})

test('unreadable files say why', async () => {
  await assert.rejects(readStatement('a.csv', bytes('hello')), /No bookings table/)
  await assert.rejects(readStatement('a.pdf', bytes('%PDF-1.4 broken')), /damaged/)
  await assert.rejects(readStatement('a.xls', Uint8Array.from([0xd0, 0xcf, 0x11])), /\.xls/)
  await assert.rejects(readStatement('a.csv', bytes('Datum;Text;Betrag;Währung\n01.01.2026;x;-1,00;USD\n')), /USD/)
})
