import { isRefund, isTopUp, PAYPAL } from '../parsers/paypal.ts'
import type { Entry } from '../parsers/types.ts'
import { brands, type Brand } from './brands.ts'
import { fold, plain } from './fold.ts'

export const CASH = 'Cash'
export const FEES = 'Bank fees'

export type Booking =
  | { type: 'store'; name: string; brand?: Brand }
  | { type: 'income'; name: string }
  | { type: 'own'; name: string }

export interface Me {
  /** The account holder's names, as printed on statements */
  names: string[]
  /** IBANs of accounts whose statements were read */
  ibans: Set<string>
}

/** Services that stand between the buyer and the store: "SumUp  *Cafe Bleu", "PAYPAL *STEAM". */
const GO_BETWEEN = /^(?:visa|sum ?up|i?zettle|sq|square|paypal|pp|klarna|stripe|mollie|adyen|payone|concardis|lsp|ls|sp|tst|nyx|bkg?|google|ec|gc|crv|www)\s*[*_.]+\s*/i
const LEGAL = new Set('gmbh mbh ag kg kgaa ohg se ek ug ev eg gbr sarl sarlet ltd limited inc llc bv aoer kdoer sa spa plc'.split(' '))
const TAIL = new Set(`filiale fil nr no store shop online kasse terminal pos sb markt de deu germany deutschland eu
  sued sud suedwest nord nordwest ost suedost west mitte innenstadt city zentrum hbf hauptbahnhof bahnhof bhf flughafen airport am an im in der die das und & - co`.split(/\s+/))
const REFERENCE = /^(?:rechnung|rechnungs?nr|re-?nr|kunden?-?(?:nr|nummer)?|vertrag\w*|mandat\w*|beitrag|beitraege|abschlag\w*|monat\w*|miete|entgelt|gebuehr|glaeubiger.*|abr|ref\w*|ihr|ihre|fuer|vielen|danke|sagt|datum|kd-?nr|vk|end-to-end.*|eref.*|mref.*|svwz.*|lohn|gehalt|bezuege)\W*$/
const CITIES = new Set(`berlin hamburg muenchen koeln frankfurt stuttgart duesseldorf leipzig dortmund essen bremen dresden hannover nuernberg
  duisburg bochum wuppertal bielefeld bonn muenster mannheim karlsruhe augsburg wiesbaden moenchengladbach gelsenkirchen aachen braunschweig kiel
  chemnitz magdeburg freiburg krefeld halle mainz erfurt oberhausen rostock kassel hagen potsdam saarbruecken hamm ludwigshafen oldenburg
  leverkusen osnabrueck solingen heidelberg darmstadt paderborn regensburg ingolstadt wuerzburg ulm heilbronn pforzheim wolfsburg goettingen
  reutlingen koblenz bremerhaven erlangen jena remscheid trier salzgitter siegen hildesheim cottbus kaiserslautern konstanz tuebingen
  baden-baden ettlingen bruchsal durlach rheinstetten stutensee rastatt landau speyer offenburg gaggenau bretten graben-neudorf eggenstein
  luxembourg amsterdam london dublin stockholm paris wien zuerich`.split(/\s+/))
/** Words that say what a place is but not which one, so its location has to stay: "Stadt Karlsruhe". */
const GENERIC = new Set(`stadt cafe kaffee baeckerei metzgerei hotel hostel restaurant ristorante pizzeria trattoria imbiss bistro bar kneipe kino zoo museum
  theater praxis kiosk tankstelle parkhaus friseur salon doener kebap kebab grill kantine schwimmbad hallenbad stadtwerke buergeramt landratsamt pizza asia sushi eis eiscafe`.split(/\s+/))

const SALARY = /\b(?:lohn|gehalt|bezuege|salary|payroll|rente|bafoeg|kindergeld)\b/
export const TRANSFER = /ueberweisung|dauerauftrag|zahlungseingang|gutschrift|lohn|gehalt|echtzeit|umbuchung/
const CARD_TEXT = /\d{4}-\d{2}-\d{2}t\d{2}:\d{2}|kaufumsatz|debitk|girocard|kartenzahlung|sagt danke|\/\/[^/]+\/[a-z]{2}\b/

/** Allows the stray space banks put inside a word where they cut the line. */
const loose = (phrase: string) => phrase.split('').map((c) => (c === ' ' ? '\\s*' : c)).join('\\s?')
const PAYPAL_SHOP = new RegExp(`${loose('ihr einkauf bei')}\\s*([^,/]+)`, 'i')

/** Texts repeat every month, and all of them are looked up again after each change. */
const seen = new Map<string, Brand | undefined>()
function findBrand(text: string, atStart: boolean): Brand | undefined {
  const key = `${atStart}${text}`
  if (!seen.has(key)) {
    if (seen.size > 50_000) seen.clear()
    seen.set(key, searchBrand(text, atStart))
  }
  return seen.get(key)
}

function searchBrand(text: string, atStart: boolean): Brand | undefined {
  const folded = plain(text)
  const squeezed = folded.replaceAll(' ', '')
  return brands.find((b) => {
    const at = folded.search(b.pattern)
    if (at >= 0) return !atStart || at === 0
    return b.squeezed.some((s) => (atStart ? squeezed.startsWith(s) : squeezed.includes(s)))
  })
}

const tokensOf = (s: string) => s.split(/\s+/).filter(Boolean)
const legalKey = (token: string) => fold(token).replace(/[^a-z&]/g, '')

/** Everything before the first company form, booking reference or number is the name. */
function nameOf(text: string): string[] {
  const tokens = tokensOf(text)
  const end = tokens.findIndex((t, i) => i > 0 && (LEGAL.has(legalKey(t)) || /\d{2}/.test(t) || REFERENCE.test(fold(t))))
  const name = tokens.slice(0, end < 0 ? undefined : end)
  while (name.length > 1 && /^(?:&|co\.?|\+|-|\/|et|cie)$/i.test(name.at(-1)!)) name.pop()
  return name
}

/** "CAFE BLEU" becomes "Cafe Bleu"; names already in mixed case and short ones such as "KVV" stay. */
const nicer = (words: string[]) =>
  words.map((w) => (w.length > 3 && w === w.toUpperCase() ? w.toLowerCase().replace(/(^|[-'/])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : w))
    .join(' ').replace(/[\s,;:./*_-]+$/, '')

/** A card payment reads "MERCHANT 1234 CITY//CITY/DE 2026-01-03T21:07 ...". Only the merchant is wanted. */
function merchant(text: string): string {
  const [run] = text.split(/\s\d{4}-\d{2}-\d{2}T/)
  const parts = run.split('/').map((p) => p.trim())
  const seg = parts.find((p) => /\p{L}{2}/u.test(p)) ?? run
  const places = parts.slice(parts.indexOf(seg) + 1).flatMap((p) => plain(p).split(' ')).filter((p) => p.length > 2)
  const isPlace = (w: string) => { const f = fold(w).replace(/[^a-z-]/g, ''); return CITIES.has(f) || places.includes(f) }

  const cleaned = seg.replace(/\.(?:de|com|net|eu|org|at|io|app|shop)\b/gi, ' ')
    .replace(/\b(?:sagt|sagen)\s+(?:vielen\s+)?dank\w*|\bvielen\s+dank\b|\bdankt?\b|\bdanke\b/gi, ' ').replace(/[_*,;:|"()]+/g, ' ').replace(/\.(?=\s|$|\p{L}{2})/gu, ' ')
  const all = tokensOf(cleaned)
  const numeric = (w: string, i: number) => /\d/.test(w) && !(i === 0 && (/^\d{1,2}$/.test(w) ? all.length > 1 : /^\d?\p{L}{2,}\d?$/u.test(w)))
  let words = all.filter((w, i) => !numeric(w, i) && !(i > 0 && LEGAL.has(legalKey(w))))
  if (!words.length) words = all
  const street = words.findIndex((w, i) => i > 0 && /^.{3,}(?:str|strasse|allee|platz|gasse)\.?$/.test(fold(w)))
  const full = street > 0 ? words.slice(0, street) : words
  let end = full.length
  while (end > 1 && (isPlace(full[end - 1]) || TAIL.has(fold(full[end - 1]).replace(/\.$/, '')) || full[end - 1].length === 1)) end--
  const short = full.slice(0, end)
  // "Cafe" alone would throw different cafés together.
  if (short.length === 1 && GENERIC.has(fold(short[0])) && words.length > 1) return nicer(words.slice(0, Math.max(2, end)))
  return nicer(short)
}

/** Without a company form, a transfer's name is taken to be a person's: first name, surname. */
function person(text: string): string {
  const name = nameOf(text)
  const company = tokensOf(text).slice(name.length, name.length + 3).some((t) => LEGAL.has(legalKey(t)))
  if (company || name.length <= 2) return nicer(name)
  return nicer(name.slice(0, /^(?:von|van|de|del|di|zu|zur|el|al|dr\.?|prof\.?)$/i.test(name[1]) || /^(?:dr|prof|herr|frau)\.?$/i.test(name[0]) ? 3 : 2))
}

const sameName = (text: string, name: string) => {
  const want = plain(name).split(' ').sort()
  return want.length > 1 && want.join(' ') === plain(text).split(' ').slice(0, want.length).sort().join(' ')
}

/** "An Erika Luise Muster": the same first name and surname, with other names between them or fewer than on the statement */
const fullName = (text: string, name: string) => {
  const want = plain(name).split(' '), words = plain(text).replace(/^(?:an|von|from|to) /, '').split(' ')
  return want.length > 1 && ((words[0] === want[0] && words.slice(1, 4).includes(want.at(-1)!)) || (words[0] === want.at(-1) && words[1] === want[0]))
}

export function identify(entry: Entry, me: Me): Booking {
  const kind = fold(entry.kind)
  const counterpart = entry.name || entry.text
  if ((entry.iban && me.ibans.has(entry.iban)) || me.names.some((n) => sameName(counterpart, n))) {
    const note = entry.name ? entry.text : tokensOf(entry.text).slice(plain(me.names.find((n) => sameName(counterpart, n)) ?? '').split(' ').length).join(' ')
    return { type: 'own', name: tokensOf(note.replace(/ DATUM .*/, '')).filter((w) => !/\d{2}/.test(w)).join(' ').slice(0, 60) || 'Transfer' }
  }
  if (isTopUp(entry.kind)) return { type: 'own', name: PAYPAL }
  if (entry.name && me.names.some((n) => fullName(entry.name, n))) return { type: 'own', name: nicer(nameOf(entry.name)) }
  if (/geldautomat|bargeldauszahlung|barauszahlung/.test(kind) || /\b(?:bargeldauszahlung|geldautomat)\b/.test(fold(entry.text))) return { type: 'store', name: CASH }

  const both = `${entry.name} ${entry.text}`.trim()
  const isCard = CARD_TEXT.test(fold(both)) || /karte|card/.test(kind) || /^visa\s/i.test(entry.name)
  const isTransfer = !isCard && TRANSFER.test(kind)
  if (entry.cents > 0 && SALARY.test(`${kind} ${plain(entry.text)}`)) return { type: 'income', name: person(counterpart) }

  // PayPal names the real store in the purpose.
  const shop = /paypal/i.test(both) ? both.match(PAYPAL_SHOP)?.[1] ?? both.match(/PP\.\d+\.PP\W*([^,]{3,}),/)?.[1] : undefined
  let who = (shop ?? counterpart).trim()
  while (GO_BETWEEN.test(who)) who = who.replace(GO_BETWEEN, '')
  who = who.replace(/^visa\s+/i, '')

  // A friend's transfer saying "Aldi" is not a purchase at Aldi, so transfers only count when the name itself matches.
  const brand = findBrand(who, isTransfer) ?? (isTransfer || shop || entry.name ? undefined : findBrand(both, false))
  if (brand) return { type: 'store', name: brand.name, brand }
  // A refund takes away from what was spent at the store.
  if (entry.cents > 0 && !isCard && !isRefund(entry.kind)) return { type: 'income', name: entry.name ? nicer(nameOf(entry.name)) : person(counterpart) }
  const name = isCard || shop ? merchant(who) : isTransfer && !entry.name ? person(who) : nicer(nameOf(who))
  return { type: 'store', name: name || 'Unknown' }
}
