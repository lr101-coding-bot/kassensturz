import { useEffect, useRef, useState } from 'react'
import type { Look } from '../shared/types.ts'
import { applyLook, DEFAULTS, readable } from './colors.ts'
import { Confirm, Edit, Field, LineForm } from './controls.tsx'
import { plural } from './format.ts'
import { useApp } from './hooks.ts'
import { categoryColor } from './stores/table.tsx'

export type Theme = 'light' | 'dark' | null
export interface ThemeChoice { theme: Theme; dark: boolean; setTheme: (theme: Theme) => void }

/** The browser's colour picker. It saves when the picker is closed, not at every movement. */
function ColorField({ value, label, preview, save }: { value: string; label: string; preview?: (hex: string) => void; save: (hex: string) => void }) {
  const ref = useRef<HTMLInputElement>(null), done = useRef(save)
  done.current = save
  useEffect(() => {
    const el = ref.current!, change = () => done.current(el.value)
    el.addEventListener('change', change)
    return () => el.removeEventListener('change', change)
  }, [])
  useEffect(() => { ref.current!.value = value }, [value])
  return <input ref={ref} type="color" defaultValue={value} aria-label={label} onInput={preview && ((e) => preview(e.currentTarget.value))} />
}

export function SettingsView({ look: { theme, dark, setTheme }, signOut, refresh }: { look: ThemeChoice; signOut: () => void; refresh: () => Promise<void> }) {
  const { state: { look, passwordLogin }, edit } = useApp()
  const colors: { field: keyof Look; name: string; note: string }[] = [
    { field: 'brand', name: 'Primary colour', note: 'Side bar, buttons and charts' },
    { field: 'ground', name: 'Background, light mode', note: 'Behind the panels' },
    { field: 'groundDark', name: 'Background, dark mode', note: 'Panels are a little lighter' },
  ]
  const fit = (field: keyof Look, hex: string) => (field === 'brand' ? hex : readable(hex, field === 'groundDark'))
  return (
    <>
      <h1>Settings</h1>
      <section className="panel">
        <header><h2>Appearance</h2></header>
        <table className="list settings"><tbody>
          <tr>
            <td className="wrap">Light or dark<span className="small soft block">Only for this device</span></td>
            <td className="num"><div className="mini" role="group" aria-label="Light or dark">{([[null, 'Like the device'], ['light', 'Light'], ['dark', 'Dark']] as const).map(([k, l]) => <button key={l} type="button" aria-pressed={theme === k} onClick={() => setTheme(k)}>{l}</button>)}</div></td>
          </tr>
          {colors.map(({ field, name, note }) => (
            <tr key={field}>
              <td className="wrap">{name}<span className="small soft block">{note}</span></td>
              <td className="num"><span className="pick">
                {look[field] && <button type="button" className="link" aria-label={`Reset ${name}`} onClick={() => void edit('look.set', { field, value: null })}>Reset</button>}
                <ColorField value={look[field] ?? DEFAULTS[field]} label={name} preview={(hex) => applyLook({ ...look, [field]: fit(field, hex) }, dark)} save={(hex) => void edit('look.set', { field, value: fit(field, hex) })} />
              </span></td>
            </tr>
          ))}
        </tbody></table>
        <p className="small soft hint">Colours are the same on all your devices. A colour that would make text hard to read is made lighter or darker until it can be read.</p>
      </section>
      <Categories dark={dark} />
      <NextcloudPanel refresh={refresh} />
      <Names />
      {passwordLogin && <button type="button" className="btn alt" onClick={signOut}>Sign out</button>}
    </>
  )
}

/** What a colour of styles.css is at the moment, as the picker needs it */
const hexOf = (color: string) => { const name = color.match(/^var\((--[\w-]+)\)$/)?.[1]; return name ? getComputedStyle(document.documentElement).getPropertyValue(name).trim() : color }

function Categories({ dark }: { dark: boolean }) {
  const { state: { spending }, edit } = useApp()
  const { colors, categories, stores } = spending
  return (
    <section className="panel" key={String(dark)}>
      <header><h2>Categories</h2></header>
      <table className="list settings"><tbody>{categories.map((c) => (
        <tr key={c}>
          <td className="wrap"><span className="pick"><ColorField value={colors[c] ?? hexOf(categoryColor(spending, c))} label={`Colour of ${c}`} save={(value) => void edit('category.color', { name: c, value })} />
            <span><Edit kind="text" value={c} label="Category" save={(to) => edit('category.rename', { name: c, to })} /><span className="small soft block">{plural(Object.values(stores).filter((s) => s.category === c).length, 'store')}</span></span></span></td>
          <td className="num"><span className="acts">{colors[c] && <button type="button" className="link" aria-label={`Reset the colour of ${c}`} onClick={() => void edit('category.color', { name: c, value: null })}>Reset colour</button>}
            <button type="button" className="link" aria-label={`Remove ${c}`} onClick={() => void edit('category.remove', { name: c })}>Remove</button></span></td>
        </tr>
      ))}</tbody></table>
      <p className="small soft hint">To add a category, open a store and choose “New category…”.</p>
    </section>
  )
}

function NextcloudPanel({ refresh }: { refresh: () => Promise<void> }) {
  const { state: { nextcloud }, send } = useApp()
  const [connecting, setConnecting] = useState(false)
  return (
    <section className="panel">
      <header><h2>Nextcloud folder</h2>{nextcloud && !nextcloud.fromEnv && !connecting && <span className="acts"><button type="button" className="link" onClick={() => setConnecting(true)}>Change</button><Confirm sure="Disconnect" onConfirm={() => void send('DELETE', '/nextcloud')}>Disconnect</Confirm></span>}</header>
      {nextcloud && !connecting ? <p><b>/{nextcloud.folder.replace(/^\/+/, '')}</b> on {nextcloud.url.replace(/^https?:\/\//, '')}, as {nextcloud.user}. Refresh reads files it has not seen before, also from subfolders.</p> : (
        <>
          <p>Connect the folder with your statements, and the app reads them. Refresh looks for new ones. Create an app password in Nextcloud under Settings, Security.</p>
          <LineForm action="Connect" submit={async (f) => { const problem = await send('PUT', '/nextcloud', { url: f.text('url'), user: f.text('user'), password: f.text('password'), folder: f.text('folder') }); if (!problem) { setConnecting(false); void refresh() } return problem }}>
            <Field label="Address"><input name="url" inputMode="url" placeholder="https://cloud.example.org" defaultValue={nextcloud?.url} required /></Field>
            <Field label="User name"><input name="user" autoComplete="off" defaultValue={nextcloud?.user} required /></Field>
            <Field label="App password"><input name="password" type="password" autoComplete="new-password" placeholder={nextcloud ? 'unchanged' : ''} required={!nextcloud} /></Field>
            <Field label="Folder"><input name="folder" placeholder="Finanzen/Kontoauszüge" defaultValue={nextcloud?.folder} /></Field>
          </LineForm>
        </>
      )}
    </section>
  )
}

function Names() {
  const { state: { names }, send } = useApp()
  return (
    <section className="panel">
      <header><h2>Your name</h2></header>
      <p>Transfers between accounts in this name are neither spending nor income. It is read from your statements.</p>
      <p className="plan">{names.map((n, i) => <span key={n}><Edit kind="text" value={n} optional label="Your name" save={(v) => send('PUT', '/names', { names: names.map((x, j) => (j === i ? v ?? '' : x)) })} /> </span>)}<Edit key={names.length} kind="text" value={null} optional empty={names.length ? 'Add another spelling' : 'Add your name'} label="Your name" save={(v) => send('PUT', '/names', { names: [...names, v ?? ''] })} /></p>
    </section>
  )
}
