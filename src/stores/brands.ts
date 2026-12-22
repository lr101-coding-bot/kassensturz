import { plain } from './fold.ts'

/** Categories every new installation starts with. The user can rename, remove and add. */
export const CATEGORIES = ['Groceries', 'Eating out', 'Home', 'Shopping', 'Subscriptions', 'Travel', 'Cash and fees']

export interface Brand {
  name: string
  category: string | null
  /** Shown under "Regular bills" from the start */
  regular: boolean
  pattern: RegExp
  /** Long names are also found when the bank broke them apart: "KAUFL AND" */
  squeezed: string[]
}

/**
 * Known stores: `Name = pattern | pattern`. Patterns are matched against folded words (see fold.ts), so they need
 * neither umlauts nor punctuation. A leading ^ means "only at the start". The first match wins: put "Aldi Talk" before
 * "Aldi". A name without "=" is its own pattern.
 */
const LIST: [category: string | null, regular: boolean, stores: string][] = [
  ['Subscriptions', true, `
    Aldi Talk = alditalk | aldi talk | e plus service | eplus service
    Lidl Connect
    Congstar
    Prime Video = prime ?video | primevideo | amazon video | amznprime ?video
    Amazon Prime = amazon prime | amzn ?prime | amznprime
    Audible
    Netflix
    Spotify
    Disney+ = disney ?plus | disney\\+
    YouTube = youtube ?premium | google youtube | youtube
    DAZN
    RTL+ = rtl ?interactive | rtl\\+
    WOW = wow tv | sky deutschland | sky ticket
    Crunchyroll
    Apple = apple com bill | itunes | apple services
    Microsoft
    OpenAI = openai | chatgpt
    Claude = anthropic | claude ai
    GitHub
    Adobe
    Dropbox
    Telekom = telekom | t mobile
    Vodafone
    O2 = telefonica | ^o2\\b
    1&1 = 1&1 | 1u1 | 1 und 1
    Freenet = freenet | mobilcom debitel
    simplytel = simplytel | drillisch | winsim | premiumsim | sim24
    Rundfunkbeitrag = rundfunk ard | rundfunkbeitrag | ard zdf | beitragsservice
    FitX
    McFit = mcfit | rsg group
    Fitness First
    Urban Sports Club = urban sports
    Techniker Krankenkasse = techniker krankenkasse | ^tk beitrag
    AOK = \\baok
    Barmer
    DAK = dak gesundheit
    HUK-Coburg = huk ?coburg | huk24
    Allianz
    ERGO = ergo versicherung | ergo direkt
    ADAC`],
  ['Home', true, `
    Studierendenwerk = studierendenwerk | studentenwerk
    Vonovia
    Vattenfall
    E.ON = ^e on\\b | eon energie
    EnBW = enbw(?! mobility| ladestation)
    Yello Strom = yello
    LichtBlick
    Octopus Energy`],
  ['Travel', true, `
    Deutschlandticket = deutschland ?ticket | d ticket
    KVV = kvv | karlsruher verkehrsverbund
    stadtmobil`],
  ['Groceries', false, `
    Aldi = aldi | aldisued | aldinord
    Rewe = rewe | rewe ?to ?go
    Lidl = lidl | lidl ?dienstl
    Edeka = edeka | e center | e neukauf | e aktiv markt | nah und gut
    Kaufland
    Penny
    Netto = netto | netto marken ?discount | nettomarken
    Norma
    Globus = globus(?! baumarkt)
    Real = real sb | real markt | real warenhaus
    Tegut
    Alnatura
    Denns = denn ?s biomarkt | denns | dennree
    Bio Company
    Basic Bio = basic bio | basic ag
    Marktkauf
    Hit = hit handelsgruppe | hit markt | hit verbrauchermarkt
    Famila
    Combi = combi verbrauchermarkt | combi markt
    Scheck-In = scheck ?in ?center | scheck in
    Mix Markt = mix ?markt
    Treff 3000
    Trinkgut
    Getränke Hoffmann = getraenke hoffmann
    Fristo
    Flink = flink se | flink lebensmittel | goflink
    Gorillas
    Getir
    Picnic
    Knuspr
    HelloFresh = hello ?fresh
    Too Good To Go = too ?good ?to ?go | toogoodtogo
    Metro = metro ag | metro cash | metro deutschland
    Selgros`],
  ['Eating out', false, `
    Lieferando = lieferando | takeaway com | yd yourdelivery
    Uber Eats = uber ?eats
    Wolt
    Deliveroo
    McDonald's = mc ?donald ?s | mcdonalds | mcdonald
    Burger King = burger ?king
    KFC = kfc | kentucky fried
    Subway
    Five Guys
    Domino's = domino ?s pizza | dominos
    Pizza Hut
    Starbucks
    Tchibo
    Dean&David = dean ?&? ?david
    L'Osteria = l ?osteria
    Vapiano
    Nordsee = nordsee gmbh | nordsee fil | ^nordsee
    BackWerk = back ?werk
    Kamps
    Ditsch = ditsch | brezelb
    Le Crobag
    Dunkin' = dunkin
    Haferkater
    Mensa = mensa`],
  ['Shopping', false, `
    Amazon = amazon | amzn | amz
    dm = ^dm\\b | dm drogerie ?markt | dm fil | dm sagt | visa dm
    Rossmann = rossmann | dirk rossmann
    Müller = mueller (?:ltd|gross|handels|drogerie|sagt|fil) | mueller holding | drogerie mueller
    Budni = budni
    Ikea
    Decathlon
    MediaMarkt = media ?markt
    Saturn = saturn (?:electro|sagt|online|markt|\\d) | ^saturn
    Conrad = conrad electronic
    Alternate
    Notebooksbilliger
    Cyberport
    Galaxus = galaxus | digitec
    eBay = ebay(?! ?kleinanzeigen)
    Kleinanzeigen
    Vinted
    Zalando
    About You = about ?you
    Otto = otto ?gmbh | otto payments | otto de | ^otto$
    Shein
    Temu = temu | whaleco
    AliExpress = ali ?express | alipay
    Etsy
    H&M = h ?& ?m | h m hennes | hennes
    C&A = c ?& ?a
    Zara
    Primark
    Uniqlo
    TK Maxx = tk ?maxx
    Peek & Cloppenburg = peek ?&? ?cloppenburg | p&c
    Galeria = galeria | karstadt | kaufhof
    New Yorker = new ?yorker
    Snipes
    Foot Locker = foot ?locker
    Deichmann
    Intersport
    Globetrotter
    Bergfreunde
    Action = action (?:deutschland|\\d) | ^action
    TEDi
    KiK = kik textil | kik fil | ^kik\\b
    Woolworth
    Depot = gries deco | depot (?:fil|sagt|\\d)
    Flying Tiger = flying ?tiger
    NKD
    Thalia
    Hugendubel
    Osiander
    Apotheke = \\w*apotheke
    DocMorris
    Shop Apotheke = shop ?apotheke
    Fielmann
    Apple Store = apple store | apple retail
    Steam = steam ?games | steampowered | valve corp
    PlayStation = playstation | sony interactive
    Nintendo
    Thomann
    Fressnapf`],
  ['Home', false, `
    Obi
    Bauhaus
    Hornbach
    Toom = toom baumarkt | ^toom
    Hagebau = hagebau
    Globus Baumarkt = globus baumarkt
    Jysk
    Poco = poco einrichtung | ^poco
    XXXLutz = xxxl | xxxlutz
    Mömax = moemax
    Höffner = hoeffner
    Roller = roller gmbh
    Westwing`],
  ['Travel', false, `
    Deutsche Bahn = db vertrieb | db fernverkehr | deutsche bahn | bahn de | db automat | db bahn | db regio
    FlixBus = flix ?bus | flix ?train | flix se | flixmobility
    Uber
    Bolt = bolt eu | bolt operations | bolt technology
    Free Now = free ?now
    Lime = lime ride | li ?me ?bike | ^lime\\b
    Tier = tier mobility
    Voi = voi technology | ^voi\\b
    Nextbike
    Miles = miles mobility
    Sixt
    Share Now = share ?now
    BlaBlaCar = bla ?bla ?car
    Ryanair
    easyJet = easy ?jet
    Eurowings
    Lufthansa
    Wizz Air = wizz
    Booking.com = booking com | hotel at booking
    Airbnb
    Hostelworld
    Check24
    Aral
    Shell = shell (?:deutschland|station|\\d) | ^shell
    Esso
    Jet = jet tankstelle | jet tankst | ^jet\\b
    TotalEnergies = totalenergies | total service ?station | total station
    Avia = avia (?:tank|station) | ^avia\\b
    Agip = agip | ^eni\\b
    Star Tankstelle = star tankstelle | orlen
    HEM = hem tankstelle | ^hem\\b
    EnBW Laden = enbw (?:mobility|ladestation)`],
  [null, false, `
    Hochschulsport
    Google = google
    PayPal = paypal`],
]

/** A first guess for stores that are not listed above, from what their name says they are. */
const GUESSES: [RegExp, string, boolean][] = [
  [/stadtwerke|wohnbau|wohnungs|hausverwaltung|immobilien|vermietung|energie/, 'Home', true],
  [/versicherung|fitness|verein|e v$/, 'Subscriptions', true],
  [/\b(?:cafe|kaffee|restaurant|ristorante|pizzeria|trattoria|imbiss|bistro|baeckerei|konditorei|kebap|kebab|doener|sushi|eiscafe|gasthaus|brauhaus|biergarten|kantine|bar)\b/, 'Eating out', false],
  [/\b(?:supermarkt|hofladen|biomarkt|metzgerei|wochenmarkt|getraenkemarkt)\b/, 'Groceries', false],
  [/\b(?:tankstelle|hotel|hostel|parkhaus|taxi|airlines?|verkehrsbetriebe|verkehrsverbund)\b/, 'Travel', false],
]
export const guess = (name: string) => {
  const hit = GUESSES.find(([p]) => p.test(plain(name)))
  return { category: hit?.[1] ?? null, regular: hit?.[2] ?? false }
}

const isLiteral = (p: string) => /^[a-z0-9 ]+$/.test(p)

export const brands: Brand[] = LIST.flatMap(([category, regular, stores]) =>
  stores.trim().split('\n').map((line): Brand => {
    const [name, patterns = ''] = line.trim().split(' = ')
    const list = patterns ? patterns.split(' | ') : [name.toLowerCase().replace(/[^a-z0-9 ]/g, '')]
    return {
      name, category, regular,
      pattern: new RegExp(list.map((p) => (p.startsWith('^') ? `^(?:${p.slice(1)})(?![a-z])` : `(?<![a-z0-9])(?:${p})(?![a-z])`)).join('|')),
      squeezed: list.filter(isLiteral).map((p) => p.replaceAll(' ', '')).filter((p) => p.length >= 8),
    }
  }),
)
