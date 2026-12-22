/** Lower case without umlauts or accents, so "ALDI SÜD", "Aldi Sued" and "aldi sud" can be compared. */
export const fold = (s: string) =>
  s.normalize('NFC').toLowerCase()
    .replaceAll('ä', 'ae').replaceAll('ö', 'oe').replaceAll('ü', 'ue').replaceAll('ß', 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f\ufffd]/g, '')

/** Folded words separated by single spaces; "&" and "+" stay because names such as "H&M" need them. */
export const plain = (s: string) => fold(s).replace(/[^a-z0-9&+]+/g, ' ').trim()

/** Two names with the same key are the same store: "CAFE BLEU" and "Café Bleu". */
export const keyOf = (name: string) => plain(name).replaceAll(' ', '') || name

/** Words that say nothing about which bank it is */
const COMMON = /^(?:bank|die|kontoauszug|kontoauszuege|tagesgeld|tagesgeldkonto|konto)$/
/** "ING" and "ING-DiBa" are one bank, "Bank Eins" and "Bank Zwei" are not. */
export function sameBank(a: string, b: string) {
  const word = (s: string) => plain(s).split(' ').find((w) => !COMMON.test(w)) ?? plain(s)
  return word(a) === word(b)
}
