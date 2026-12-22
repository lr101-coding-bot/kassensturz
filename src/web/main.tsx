import { StrictMode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { Look, Reply, State } from '../shared/types.ts'
import { AccountsView } from './accounts.tsx'
import { applyLook } from './colors.ts'
import { Confirm } from './controls.tsx'
import { nice } from './format.ts'
import { AppContext, type App as AppApi } from './hooks.ts'
import type { When } from './period.tsx'
import { PortfolioView } from './portfolio.tsx'
import { SavingsView } from './savings.tsx'
import { SettingsView, type Theme, type ThemeChoice } from './settings.tsx'
import { StatementsView } from './statements.tsx'
import { placeStore, StorePage } from './stores/page.tsx'
import { StoresView, type StoresState } from './stores/view.tsx'
import './styles.css'
import { placeTeach, TeachPage } from './teach.tsx'
import { Tooltip } from './tooltip.tsx'

const EXPIRED = 'Your sign-in has expired. Reload the page to sign in again. Nothing was changed.'
const OFFLINE = 'The server cannot be reached. Nothing was changed.'
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; data: any; signIn?: boolean }> {
  const form = body instanceof FormData
  try {
    const res = await fetch(`/api${path}`, {
      method, redirect: 'manual', headers: { 'x-kassensturz': '1', ...(form || body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: form ? body : body === undefined ? undefined : JSON.stringify(body),
    })
    // This server never redirects, and marks its own 401. Anything else comes from the single sign-on in front of it.
    if (res.type === 'opaqueredirect') return { status: 401, data: { error: EXPIRED } }
    if (res.status === 401) {
      const data = await res.json().catch(() => null)
      return data?.signIn ? { status: 401, data, signIn: true } : { status: 401, data: { error: path === '/login' && data?.error ? data.error : EXPIRED } }
    }
    return { status: res.status, data: await res.json().catch(() => ({ error: res.status === 413 ? 'The files are too large to send at once.' : 'The server did not answer properly.' })) }
  } catch {
    return { status: 0, data: { error: OFFLINE } }
  }
}

const TABS = ['Overview', 'Accounts', 'Portfolio', 'Tagesgeld', 'Statements'] as const
type Tab = (typeof TABS)[number] | 'Settings'
interface Place { tab: Tab; store: string | null; teach: number | null }
function placeFromUrl(): Place {
  const teach = placeTeach()
  return { tab: teach != null ? 'Statements' : ([...TABS, 'Settings'] as const).find((t) => t.toLowerCase() === location.hash.slice(1)) ?? 'Overview', store: placeStore(), teach }
}

const systemDark = matchMedia('(prefers-color-scheme: dark)')
const PLAIN: Look = { brand: null, ground: null, groundDark: null }
/** The colours as last seen here, so that the page does not start in others */
const lastLook = (): Look => { try { return { ...PLAIN, ...JSON.parse(localStorage.getItem('look') ?? '{}') } } catch { return PLAIN } }
function useTheme(look: Look | undefined): ThemeChoice {
  const [theme, setChosen] = useState(() => localStorage.getItem('theme') as Theme)
  const [system, setSystem] = useState(systemDark.matches)
  useEffect(() => { const f = () => setSystem(systemDark.matches); systemDark.addEventListener('change', f); return () => systemDark.removeEventListener('change', f) }, [])
  const dark = theme ? theme === 'dark' : system
  // Every answer of the server brings a new but mostly equal object.
  const text = look && JSON.stringify(look)
  useLayoutEffect(() => { applyLook(text ? JSON.parse(text) : lastLook(), dark); if (text) localStorage.setItem('look', text) }, [text, dark])
  return { theme, dark, setTheme: (next) => { if (next) localStorage.setItem('theme', next); else localStorage.removeItem('theme'); setChosen(next) } }
}

/** Last refresh, Refresh and Settings, folded away in the side bar */
function Menu({ state, refreshing, refresh }: { state: State; refreshing: boolean; refresh: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => { if (!box.current!.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); button.current!.focus() } }
    const gone = () => setOpen(false)
    addEventListener('pointerdown', outside); addEventListener('focusin', outside); addEventListener('keydown', key); addEventListener('hashchange', gone)
    return () => { removeEventListener('pointerdown', outside); removeEventListener('focusin', outside); removeEventListener('keydown', key); removeEventListener('hashchange', gone) }
  }, [open])
  const synced = state.synced && new Date(state.synced)
  return (
    <div className="menu" ref={box}>
      <button ref={button} type="button" className="menu-button" aria-expanded={open} aria-label="Menu" onClick={() => setOpen(!open)}>
        <span className={refreshing ? 'busy' : undefined}>{refreshing ? Turn : Sliders}</span><span className="full">{refreshing ? 'Reading…' : 'Menu'}</span><svg className="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7" /></svg>
      </button>
      {open && (
        <div className="menu-panel">
          <p><b className="block">{synced ? `${nice(new Date(+synced - synced.getTimezoneOffset() * 60_000).toISOString().slice(0, 10))}, ${synced.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : 'Not yet'}</b><span className="small soft">Last refresh</span></p>
          {state.spending.upTo && <p><b className="block">{nice(state.spending.upTo)}</b><span className="small soft">Newest statement</span></p>}
          <button type="button" className={refreshing ? 'btn busy' : 'btn'} disabled={refreshing} onClick={() => void refresh()}>{Turn}<span>{refreshing ? 'Reading…' : 'Refresh'}</span></button>
          <a className="btn alt" href="#settings" onClick={() => setOpen(false)}>{Sliders}<span>Settings</span></a>
        </div>
      )}
    </div>
  )
}

function SignIn({ done }: { done: () => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setBusy(true)
    const { status, data } = await call('POST', '/login', { password: new FormData(e.currentTarget).get('password') })
    setBusy(false)
    if (status === 200) done()
    else setError(data.error)
  }
  return (
    <main className="sign-in">
      <form onSubmit={submit}>
        <h1>Kassensturz</h1>
        <input type="text" name="username" autoComplete="username" value="kassensturz" readOnly hidden />
        <label className="field">Password<input name="password" type="password" autoComplete="current-password" required autoFocus aria-invalid={!!error} /></label>
        {error && <p className="err" role="alert">{error}</p>}
        <button className="btn" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  )
}

const Turn = <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6" /></svg>
const Sliders = <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h9M19 8h1M4 16h1M11 16h9" /><circle cx="16" cy="8" r="2.6" /><circle cx="8" cy="16" r="2.6" /></svg>

function App() {
  const [state, setState] = useState<State | null>(null)
  const look = useTheme(state?.look)
  const [signedOut, setSignedOut] = useState(false)
  const [failure, setFailure] = useState('')
  const [toast, setToast] = useState<{ text: string; undo: boolean } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [{ tab, store, teach }, setPlace] = useState(placeFromUrl)
  const [stores, setStores] = useState<StoresState>({ grouped: false, pieBills: false, open: new Set() })
  const [when, setPeriod] = useState<When | null>(null)
  // Rows opened in one period may not exist in the next.
  const setWhen = (w: When) => { setPeriod(w); setStores((s) => ({ ...s, open: new Set() })) }
  const overviewScroll = useRef(0)
  const place = useRef<Place>({ tab, store, teach })
  place.current = { tab, store, teach }

  const load = useCallback(async () => {
    const { status, data, signIn } = await call('GET', '/state')
    setSignedOut(!!signIn)
    setFailure(status === 200 || signIn ? '' : data.error)
    if (status === 200) setState(data)
  }, [])
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    const isOverview = (p: Place) => p.tab === 'Overview' && !p.store
    // Remembered while scrolling, because by the time the address changes the browser may have moved already.
    const scrolled = () => { if (isOverview(place.current) && isOverview(placeFromUrl())) overviewScroll.current = scrollY }
    const change = () => {
      const from = place.current, to = placeFromUrl()
      flushSync(() => setPlace(to))
      // Coming back from a store continues where you were.
      scrollTo(0, from.store && isOverview(to) ? overviewScroll.current : 0)
    }
    addEventListener('scroll', scrolled, { passive: true })
    addEventListener('hashchange', change)
    return () => { removeEventListener('hashchange', change); removeEventListener('scroll', scrolled) }
  }, [])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), toast.undo ? 12_000 : 8000)
    return () => clearTimeout(t)
  }, [toast])

  const api = useMemo<Omit<AppApi, 'state' | 'when' | 'setWhen'>>(() => {
    const send: AppApi['send'] = async (method, path, body) => {
      const { status, data, signIn } = await call(method, path, body)
      if (signIn) setSignedOut(true)
      if (status !== 200) return data.error ?? 'That did not work.'
      const reply = data as Reply
      setState(reply.state)
      setToast({ text: reply.message, undo: path.startsWith('/edit/') || path === '/etf' })
      return null
    }
    const ask: AppApi['ask'] = async (method, path, body) => {
      const { status, data, signIn } = await call(method, path, body)
      if (signIn) setSignedOut(true)
      return status === 200 ? { data } : { error: data.error ?? 'That did not work.' }
    }
    return { send, ask, edit: (name, body) => send('POST', `/edit/${name}`, body) }
  }, [])
  const act = async (method: string, path: string) => { const problem = await api.send(method, path); if (problem) setToast({ text: problem, undo: false }) }
  const refresh = async () => { setRefreshing(true); await act('POST', '/refresh'); setRefreshing(false) }
  const signOut = async () => { await call('POST', '/logout'); setState(null); setSignedOut(true) }

  if (signedOut) return <SignIn done={() => { setSignedOut(false); void load() }} />
  if (failure && !state) return <main className="sign-in"><div><h1>Kassensturz</h1><p>{failure}</p><button type="button" className="btn" onClick={() => location.reload()}>Try again</button></div></main>
  if (!state) return <main className="sign-in" aria-busy="true"><p className="soft">Loading…</p></main>

  return (
    <AppContext.Provider value={{ ...api, state, when, setWhen }}>
      <div className="app">
        <div className="rail">
          <div className="brand">Kassensturz</div>
          <Menu state={state} refreshing={refreshing} refresh={refresh} />
          <nav className="tabs" aria-label="Main">{TABS.map((t) => <a key={t} href={`#${t.toLowerCase()}`} aria-current={t === tab ? 'page' : undefined}>{t === 'Accounts' ? <><span className="full">Bank accounts</span><span className="brief">Accounts</span></> : t}</a>)}</nav>
        </div>
        <main>
          {state.demo && <div className="demo"><span>You are looking at made-up data.</span><Confirm sure="Remove all demo data, also what I changed" onConfirm={() => void act('DELETE', '/demo')}>Start with my own</Confirm></div>}
          {store != null && <StorePage key={store} name={store} back={() => { location.hash = 'overview' }} />}
          {tab === 'Overview' && store == null && <StoresView view={stores} setView={setStores} goToStatements={() => { location.hash = 'statements' }} />}
          {tab === 'Accounts' && <AccountsView />}
          {tab === 'Portfolio' && <PortfolioView />}
          {tab === 'Tagesgeld' && <SavingsView />}
          {teach != null && <TeachPage key={teach} id={teach} />}
          {tab === 'Statements' && teach == null && <StatementsView refresh={refresh} />}
          {tab === 'Settings' && <SettingsView look={look} signOut={() => void signOut()} refresh={refresh} />}
        </main>
      </div>
      <div className="toasts" role="status">{toast && <div className="toast"><span>{toast.text}</span>{toast.undo && state.canUndo && <button type="button" className="link" onClick={() => void act('POST', '/undo')}>Undo</button>}<button type="button" className="link" onClick={() => setToast(null)}>Close</button></div>}</div>
      <Tooltip />
    </AppContext.Provider>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
