import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { State } from '../shared/types.ts'
import type { When } from './period.tsx'

export interface App {
  state: State
  /** Sends a change. Returns the reason when it was refused, otherwise null. */
  send: (method: string, path: string, body?: unknown) => Promise<string | null>
  /** Asks something without changing anything */
  ask: <T>(method: string, path: string, body?: unknown) => Promise<{ data: T; error?: undefined } | { data?: undefined; error: string }>
  /** The same as `send` for one of the edits in src/server/edits.ts */
  edit: (name: string, body: Record<string, unknown>) => Promise<string | null>
  /** The period chosen for all pages, null until then; read it with usePeriod */
  when: When | null
  setWhen: (when: When) => void
}
export const AppContext = createContext<App>(null!)
export const useApp = () => useContext(AppContext)

const query = matchMedia('(max-width: 699px)')
const subscribe = (f: () => void) => { query.addEventListener('change', f); return () => query.removeEventListener('change', f) }
export const useNarrow = () => useSyncExternalStore(subscribe, () => query.matches)

export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const el = ref.current!
    const read = () => setSize((old) => (old.width === el.clientWidth && old.height === el.clientHeight ? old : { width: el.clientWidth, height: el.clientHeight }))
    read()
    const observer = new ResizeObserver(read)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  return [ref, size] as const
}
