import type { Look } from '../shared/types.ts'

type Rgb = [number, number, number]
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb
/** `part` of the first colour, the rest of the second one */
export const mix = (a: string, b: string, part: number) => { const x = rgb(a), y = rgb(b); return '#' + x.map((v, i) => Math.round(v * part + y[i] * (1 - part)).toString(16).padStart(2, '0')).join('') }
const light = (hex: string) => { const [r, g, b] = rgb(hex).map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
/** Between 1 (the same) and 21; text needs 4.5 */
export const contrast = (a: string, b: string) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
const until = (hex: string, towards: string, ok: (hex: string) => boolean) => { let now = hex; for (let i = 1; i <= 50 && !ok(now); i++) now = mix(hex, towards, 1 - i / 50); return now }

const INK = '#221d16', WHITE = '#ffffff', BLACK = '#000000', SOFT = '#675f54', DARK_INK = '#f3f0e8', DARK_SOFT = '#aaa397'
export const DEFAULTS = { brand: '#ffc72e', ground: '#f1f1ee', groundDark: '#191815' } satisfies Look
const darkPanel = (ground: string) => mix(WHITE, ground, 0.05)

/** A background on which all text can be read, as close to the chosen one as possible */
export const readable = (ground: string, dark: boolean) => (dark ? until(ground, BLACK, (g) => contrast(darkPanel(g), DARK_SOFT) >= 4.5) : until(ground, WHITE, (g) => contrast(g, SOFT) >= 4.5))
/** A colour that can be told from what is behind it */
const visible = (hex: string, behind: string, min: number) => until(hex, light(behind) > 0.4 ? BLACK : WHITE, (c) => contrast(c, behind) >= min)
/** For text on a coloured area */
const inkOn = (area: string) => [INK, WHITE].find((c) => contrast(c, area) >= 4.5) ?? (contrast(BLACK, area) >= contrast(WHITE, area) ? BLACK : WHITE)

/** A category's own colour, in the shade that fits light or dark mode */
export const inBothModes = (hex: string) => `light-dark(${visible(hex, WHITE, 1.5)}, ${visible(hex, darkPanel(DEFAULTS.groundDark), 2)})`

/** The variables of styles.css that follow from what the user chose. Those left out keep their values from there. */
export function palette(look: Look, dark: boolean): Record<string, string> {
  const chosen = dark ? look.groundDark : look.ground, ground = readable(chosen ?? DEFAULTS[dark ? 'groundDark' : 'ground'], dark), panel = dark ? (chosen ? darkPanel(ground) : '#23211d') : WHITE
  const out: Record<string, string> = {}
  if (chosen) {
    const tone = (part: number) => mix(dark ? DARK_INK : INK, ground, part)
    Object.assign(out, dark
      ? { ground, panel, sunk: mix(WHITE, ground, 0.025), line: tone(0.15), shade: tone(0.08), seg: tone(0.13), 'seg-h': tone(0.2), 'seg-on': tone(0.28), rail: panel, 'rail-h': tone(0.13) }
      : { ground, sunk: mix(ground, WHITE, 0.6), line: tone(0.1), shade: mix(ground, WHITE, 0.8), seg: tone(0.08), 'seg-h': tone(0.14) })
  }
  if (look.brand || (dark && chosen)) out.tint = mix(visible(look.brand ?? DEFAULTS.brand, panel, dark ? 2.5 : 1.5), panel, dark ? 0.15 : 0.22)
  if (look.brand) {
    const brand = visible(look.brand, panel, dark ? 2.5 : 1.5), on = inkOn(brand), hover = mix(brand, on === WHITE ? BLACK : WHITE, 0.86), deep = light(brand) < (dark ? 0.35 : 0.18)
    Object.assign(out, {
      brand, 'brand-h': hover, 'on-brand': on, under: mix(on, brand, 0.7), w3: brand,
      // The other two layers of the first chart, each a step away from the last
      w2: mix(brand, deep ? WHITE : BLACK, 0.7), w1: mix(brand, deep ? WHITE : BLACK, 0.42),
      ...(dark ? { 'on-act': on } : { 'on-rail': on }),
    })
  }
  return out
}

let set: string[] = []
export function applyLook(look: Look, dark: boolean) {
  const { style, dataset } = document.documentElement, next = palette(look, dark)
  dataset.theme = dark ? 'dark' : 'light'
  for (const name of set) if (!(name in next)) style.removeProperty(`--${name}`)
  for (const [name, value] of Object.entries(next)) style.setProperty(`--${name}`, value)
  set = Object.keys(next)
}
