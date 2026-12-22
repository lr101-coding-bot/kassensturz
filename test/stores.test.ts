import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Entry } from '../src/parsers/types.ts'
import { identify } from '../src/stores/identify.ts'
import { plain } from '../src/stores/fold.ts'

const me = { names: ['Erika Muster'], ibans: new Set(['DE00OWN']) }
const entry = (e: Partial<Entry>): Entry => ({ date: '2026-01-05', purchasedOn: '2026-01-05', cents: -1000, kind: 'Kartenzahlung', name: '', text: '', iban: '', feeCents: 0, ...e })
const store = (text: string, more: Partial<Entry> = {}) => identify(entry({ text, ...more }), me).name

const SAME: Record<string, string[]> = {
  Aldi: [
    'ALDI SUED SAGT DANKE//KARLSRUHE/DE 2026-01-03T18:07 Debitk.12 2099-12', 'ALDI SÜD', 'Aldi Süd', 'ALDI SUD 4711//Ettlingen/DE', 'ALDI NORD SAGT DANKE',
    'ALDI GMBH + CO. KG//Berlin/DE', 'ALDI SE U. CO. KG', 'Aldi S\ufffdd Karlsruhe', 'ALDI SUED, KARLSRUHE OSTSTADT/KAISERALLEE 12/76133 Karlsruhe/DE', 'ALDI.SUED.FIL.123/KARLSRUHE',
  ],
  Rewe: ['REWE Markt GmbH-Zw//Karlsruhe/DE', 'REWE SAGT DANKE. 44030029//Koeln/DE', 'Rewe Karlsruhe Suedstadt', 'REWE Peter Meier oHG', 'REWE TO GO 0815'],
  Edeka: ['EDEKA SUEDWEST//RASTATT/DE', 'EDEKA Scheck Karlsruhe', 'E-Center Durlach', 'EDEKA MUELLER SAGT DANKE//ULM/DE'],
  Lidl: ['LIDL DIENSTLEISTUNG//KARLSRUHE/DE', 'Lidl sagt Danke', 'LIDL VERTRIEBS-GMBH 1234'],
  dm: ['DM DROGERIEMARKT//KARLSRUHE/DE', 'dm-drogerie markt sagt Danke', 'DM FIL.1234 H:55'],
  Netto: ['NETTO MARKEN-DISCOU//KARLSRUHE/DE', 'Netto Marken-Discount AG & Co. KG'],
  Kaufland: ['KAUFLAND KARLSRUHE//KARLSRUHE/DE', 'KAUFL AND 4400 KARLSRUHE'],
  Amazon: ['AMZN.Mktp.DE.AB12C3DE4/800.279.6620/../LU 2026-03-04T10:15', 'AMAZON EU S.A R.L.', 'Amazon.de*2K3LM', 'AMAZON PAYMENTS EUROPE S.C.A. 302-1234 AMZN Mktp DE'],
  'Prime Video': ['Prime.Video..X12A345B6/442.000000000/../LU', 'AMZNPrime Video DE*12'],
  'Aldi Talk': ['E-Plus Service GmbH Gebuehr fuer Kombi-Paket S fuer Ihr Prepaid-Konto 49123. Aldi Talk sagt DANKE 1338'],
  'Deutsche Bahn': ['DB VERTRIEB GMBH//FRANKFURT/DE', 'DB Fernverkehr AG', 'DEUTSCHE BAHN AG BERLIN'],
  "McDonald's": ['MCDONALDS 1234//KARLSRUHE/DE', "McDonald's Karlsruhe", 'MC DONALDS RESTAURANT'],
  Lieferando: ['LIEFERANDO.DE//BERLIN/DE', 'PAYPAL *LIEFERANDO', 'takeaway.com//Berlin/DE'],
  Hochschulsport: ['Karlsruher Institut fuer Technologi Angebot 1234-001, Hochschulsport Ka rlsruhe ID001'],
}
test('every spelling, branch and place of a chain is one store', () => {
  for (const [want, texts] of Object.entries(SAME)) for (const t of texts) assert.equal(store(t), want, t)
})

test('unknown card merchants lose branch numbers, places, company forms and thanks', () => {
  const bleu = ['CAFE BLEU//KARLSRUHE/DE', 'Café Bleu Karlsruhe', 'SumUp  *Cafe Bleu', 'CAFE BLEU GMBH 0042/Kaiserallee 11/76133 Karlsruhe/DE', 'ZETTLE_*CAFE BLEU', 'CAFE BLEU KAISERSTR 12 KARLSRUHE', 'CAFE BLEU SAGT DANKE']
  assert.deepEqual([...new Set(bleu.map((t) => plain(store(t))))], ['cafe bleu'])
  assert.equal(store('BAECKEREI NEFF FIL. 12//ETTLINGEN/DE'), 'Baeckerei Neff')
  assert.equal(store('CAFE KARLSRUHE//KARLSRUHE/DE'), 'Cafe Karlsruhe')
  assert.equal(store('5 SENSES//BONN/DE'), '5 Senses')
  assert.equal(store('KVV AUTOMAT//KARLSRUHE/DE'), 'KVV')
  assert.equal(store('12345678//KARLSRUHE/DE'), 'Karlsruhe')
})

test('direct debits keep the company and drop the reference', () => {
  const debit = { kind: 'Basislastschrift' }
  assert.equal(store('Stadtwerke Karlsruhe GmbH Abschlag Strom 4711', debit), 'Stadtwerke Karlsruhe')
  assert.equal(store('Muster Verlag Rechnung 12', debit), 'Muster Verlag')
  assert.equal(store('Studierendenwerk Karlsruhe AöR 123456 Abr 01.26', debit), 'Studierendenwerk')
})

test('PayPal purchases belong to the store behind PayPal', () => {
  const pp = { kind: 'Lastschrift', name: 'PayPal Europe S.a.r.l. et Cie S.C.A' }
  assert.equal(store('1034567890123/PP.1234.PP/. Spotify AB, Ihr Einkauf bei Spotify AB', pp), 'Spotify')
  assert.equal(store('1034567890123/. Kleiner Laden GmbH, Ihr Einkau f bei Kleiner Laden GmbH', pp), 'Kleiner Laden')
  assert.equal(store('Abbuchung vom PayPal-Konto', pp), 'PayPal')
})

test('ING card lines, where the merchant follows "VISA"', () => {
  const ing = { kind: 'Lastschrift', name: 'VISA ALDI SUED', text: 'NR XXXX 1234 KARLSRUHE DE KAUFUMSATZ 27.12 175830 ARN7' }
  assert.equal(identify(entry(ing), me).name, 'Aldi')
  assert.equal(identify(entry({ ...ing, name: 'VISA DM DROGERIEMARKT' }), me).name, 'dm')
  assert.equal(identify(entry({ ...ing, name: 'VISA CAFE BLEU' }), me).name, 'Cafe Bleu')
})

test('people, refunds, salary and own accounts', () => {
  const inn = { kind: 'Zahlungseingang', cents: 5000 }
  assert.deepEqual(identify(entry({ ...inn, text: 'Max Beispiel Aldi, Essen, Reisen' }), me), { type: 'income', name: 'Max Beispiel' })
  assert.equal(store('Max Beispiel Aldi Einkauf', { kind: 'Überweisung' }), 'Max Beispiel')
  const refund = identify(entry({ ...inn, text: 'AMAZON EU SARL Erstattung' }), me)
  assert.deepEqual([refund.type, refund.name], ['store', 'Amazon'])
  assert.deepEqual(identify(entry({ kind: 'Lohn, Gehalt, Rente', cents: 9000, text: 'dm-drogerie markt GmbH LOHN / GEHALT 01/26' }), me).type, 'income')
  assert.deepEqual(identify(entry({ kind: 'Lohn, Gehalt, Rente', cents: 9000, text: 'code werk GmbH & Co. KG LOHN / GEHALT 01/26' }), me), { type: 'income', name: 'code werk' })
  assert.deepEqual(identify(entry({ kind: 'Überweisung', text: 'ERIKA MUSTER VW Bank Tagesgeld DATUM 05.01.2026, 10.30 UHR' }), me), { type: 'own', name: 'VW Bank Tagesgeld' })
  assert.equal(identify(entry({ kind: 'Gutschrift', cents: 5, name: 'Muster, Erika', text: 'x' }), me).type, 'own')
  assert.equal(identify(entry({ kind: 'Überweisung', name: 'Irgendwer', iban: 'DE00OWN' }), me).type, 'own')
  assert.equal(store('11112222/Bahnhofstrasse 1 12345 Karlsruhe/DE', { kind: 'Verfügung Geldautomat' }), 'Cash')
})

test('look-alikes stay apart', () => {
  assert.equal(store('REALSCHULE KASSE//BONN/DE'), 'Realschule')
  assert.equal(store('Normalo Bar//BONN/DE'), 'Normalo Bar')
  assert.notEqual(store('BAECKEREI OTTO MEYER//BONN/DE'), 'Otto')
  assert.equal(store('GLOBUS BAUMARKT//BONN/DE'), 'Globus Baumarkt')
  assert.equal(store('ALDINGER WEINGUT//FELLBACH/DE'), 'Aldinger Weingut')
})

test('the full name, or one with "An" before it, is still the user', () => {
  const type = (name: string, names = ['Erika Muster']) => identify({ date: '2026-01-01', purchasedOn: '2026-01-01', cents: -100, kind: 'Überweisung', name, text: 'x', iban: '', feeCents: 0 }, { names, ibans: new Set() }).type
  for (const n of ['An Erika Luise Muster', 'Von Erika Muster', 'Erika Luise Muster', 'Muster, Erika Luise']) assert.equal(type(n), 'own', n)
  assert.equal(type('Erika Muster', ['Erika Luise Muster']), 'own')
  for (const n of ['Max Muster', 'An Max Muster', 'Erika Beispiel', 'Muster GmbH']) assert.equal(type(n), 'store', n)
})
