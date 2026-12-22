import { StrictMode, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { Reply, State } from '../shared/types.ts'
import { AccountsView } from './accounts.tsx'
import { Confirm } from './controls.tsx'
import { nice } from './format.ts'
import { AppContext, type App as AppApi } from './hooks.ts'
import type { When } from './period.tsx'
import { PortfolioView } from './portfolio.tsx'
import { SavingsView } from './savings.tsx'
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
type Tab = (typeof TABS)[number]
interface Place { tab: Tab; store: string | null; teach: number | null }
function placeFromUrl(): Place {
  const teach = placeTeach()
  return { tab: teach != null ? 'Statements' : TABS.find((t) => t.toLowerCase() === location.hash.slice(1)) ?? 'Overview', store: placeStore(), teach }
}

const systemDark = matchMedia('(prefers-color-scheme: dark)')
function useTheme() {
  const [chosen, setChosen] = useState(() => localStorage.getItem('theme'))
  const [system, setSystem] = useState(systemDark.matches)
  useEffect(() => { const f = () => setSystem(systemDark.matches); systemDark.addEventListener('change', f); return () => systemDark.removeEventListener('change', f) }, [])
  const dark = chosen ? chosen === 'dark' : system
  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light' }, [dark])
  return [dark, () => { const next = dark ? 'light' : 'dark'; localStorage.setItem('theme', next); setChosen(next) }] as const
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

const Sun = <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4" /></svg>
const Moon = <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" /></svg>

function App() {
  const [dark, switchTheme] = useTheme()
  const [state, setState] = useState<State | null>(null)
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
          <div className="sync">
            {state.spending.upTo && <p>Statements up to {nice(state.spending.upTo)}</p>}
            <button type="button" className="icon" onClick={switchTheme} aria-label={dark ? 'Light mode' : 'Dark mode'}>{dark ? Sun : Moon}<span>{dark ? 'Light mode' : 'Dark mode'}</span></button>
            <button type="button" className={refreshing ? 'btn busy' : 'btn'} disabled={refreshing} onClick={() => void refresh()}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6" /></svg><span>{refreshing ? 'Reading…' : 'Refresh'}</span></button>
          </div>
          <nav className="tabs" aria-label="Main">{TABS.map((t) => <a key={t} href={`#${t.toLowerCase()}`} aria-current={t === tab ? 'page' : undefined}>{t === 'Accounts' ? <><span className="full">Bank accounts</span><span className="brief">Accounts</span></> : t}</a>)}</nav>
        </div>
        <main>
          {state.demo && <div className="demo"><span>You are looking at made-up data.</span><Confirm sure="Remove all demo data, also what I changed" onConfirm={() => void act('DELETE', '/demo')}>Start with my own</Confirm></div>}
          {store != null && <StorePage key={store} name={store} back={() => { location.hash = 'overview' }} />}
          {tab === 'Overview' && store == null && <StoresView view={stores} setView={setStores} dark={dark} goToStatements={() => { location.hash = 'statements' }} />}
          {tab === 'Accounts' && <AccountsView />}
          {tab === 'Portfolio' && <PortfolioView />}
          {tab === 'Tagesgeld' && <SavingsView />}
          {teach != null && <TeachPage key={teach} id={teach} />}
          {tab === 'Statements' && teach == null && <StatementsView signOut={() => void signOut()} refresh={refresh} />}
        </main>
      </div>
      <div className="toasts" role="status">{toast && <div className="toast"><span>{toast.text}</span>{toast.undo && state.canUndo && <button type="button" className="link" onClick={() => void act('POST', '/undo')}>Undo</button>}<button type="button" className="link" onClick={() => setToast(null)}>Close</button></div>}</div>
      <Tooltip />
    </AppContext.Provider>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
