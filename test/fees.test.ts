import assert from 'node:assert/strict'
import { test } from 'node:test'
import { machineFee } from '../src/parsers/dkb-pdf.ts'

test('fees of cash machines abroad are converted with the printed rate', () => {
  assert.equal(machineFee('BANK.ONE/BEISPIELSTADT/../TH Original 1000,00 THB 1 Euro=35,00000000 THB Fremdentgelt 210,00 THB Zahl.System VISA Debit'), 600)
  assert.equal(machineFee('BANK.TWO/BEISPIELDORF/../KR Original 10000,00 KRW 1 Euro=1500,00000000 KRW Fremdentgelt 3000,00 KRW Zahl.System VISA Debit'), 200)
  assert.equal(machineFee('Original 1000000,00 VND 1 Euro=25.0 00,00000000 VND Fremdent gelt 50.000,00 VND Zahl.System'), 200)
  assert.equal(machineFee('Bahnhofstrasse 1 12345 Karlsruhe/DE Fremdentgelt 4,95 EUR'), 495)
  assert.equal(machineFee('Fremdentgelt 210,00 THB'), 0, 'never taken for euros when no rate is printed')
  assert.equal(machineFee('Original 10,00 USD 1 Euro=1,10000000 USD'), 0)
})
