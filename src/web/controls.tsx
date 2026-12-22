import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { dec, eur, nice, parseNumber } from './format.ts'

type Kind = 'euro' | 'number' | 'percent' | 'day' | 'date' | 'text'
type Value = number | string | null

interface EditProps {
  kind: Kind
  value: Value
  /** What the number is, for screen readers and error messages: "Shares of World ETF" */
  label: string
  /** Decimals shown for kind "number" */
  digits?: number
  /** Shown when there is no value yet */
  empty?: string
  /** Allows clearing the value */
  optional?: boolean
  /** Offered while typing a text */
  suggest?: string[]
  /** Today, for a value that can also be corrected for an earlier day */
  dated?: string
  save: (value: Value, date?: string) => Promise<string | null>
}

const shown = (kind: Kind, value: Value, digits: number) =>
  kind === 'euro' ? eur(value as number) : kind === 'number' ? dec(value as number, digits, 4) : kind === 'percent' ? `${dec(value as number)}\u00a0%`
    : kind === 'day' ? `${value}.` : kind === 'date' ? nice(value as string) : String(value)
const draftOf = (kind: Kind, value: Value, digits: number) =>
  value == null ? '' : kind === 'euro' ? dec((value as number) / 100) : kind === 'number' ? dec(value as number, digits, 6) : kind === 'percent' ? dec(value as number) : String(value)

/** A value that turns into a field when clicked. Enter or leaving the field saves, Escape does not. */
export function Edit({ kind, value, label, digits = 2, empty = 'Add', optional, suggest, dated, save }: EditProps) {
  const [day, setDay] = useState(dated ?? '')
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState('')
  const busy = useRef(false)
  const button = useRef<HTMLButtonElement>(null)
  const refocus = useRef(false)
  const list = useId()
  useEffect(() => { if (draft === null && refocus.current) { refocus.current = false; button.current?.focus() } }, [draft])

  const close = (focus: boolean) => { refocus.current = focus; setDraft(null); setError(''); setDay(dated ?? '') }
  const commit = async (focus: boolean) => {
    if (busy.current || draft === null) return
    if (draft === draftOf(kind, value, digits) && day === (dated ?? '')) return close(focus)
    let next: Value = draft.trim()
    if (!next) {
      if (!optional) return setError('Enter a value, or press Escape to keep the old one.')
      next = null
    } else if (kind !== 'text' && kind !== 'date') {
      next = parseNumber(draft)
      if (Number.isNaN(next)) return setError(`Enter a number, for example ${kind === 'day' ? '15' : kind === 'percent' ? '2,75' : '1.250,50'}.`)
    }
    if (dated && !day) return setError('Choose the day this was true.')
    busy.current = true
    const problem = await save(next, day || undefined)
    busy.current = false
    if (problem) setError(problem)
    else close(focus)
  }

  if (draft === null) {
    return (
      <button ref={button} type="button" className="edit" aria-label={`${label}: ${value == null ? 'not set' : shown(kind, value, digits)}. Change`} onClick={() => setDraft(draftOf(kind, value, digits))}>
        {value == null ? empty : shown(kind, value, digits)}
      </button>
    )
  }
  return (
    <span className="editing" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) void commit(false) }}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void commit(true) } else if (e.key === 'Escape') { e.stopPropagation(); close(true) } }}>
      <input
        autoFocus list={suggest?.length ? list : undefined} aria-label={label} aria-invalid={!!error} value={draft}
        type={kind === 'date' ? 'date' : 'text'} inputMode={kind === 'text' || kind === 'date' ? undefined : kind === 'day' ? 'numeric' : 'decimal'}
        style={kind === 'date' ? undefined : { width: `${Math.max(kind === 'text' ? 16 : 6, draft.length + 3)}ch` }}
        onFocus={(e) => { if (kind !== 'date') e.target.select() }}
        onChange={(e) => { setDraft(e.target.value); setError('') }}
      />
      {dated && <label className="on-day small soft">on <input type="date" aria-label={`Day for ${label}`} value={day} max={dated} onChange={(e) => { setDay(e.target.value); setError('') }} /></label>}
      {!!suggest?.length && <datalist id={list}>{suggest.map((s) => <option key={s} value={s} />)}</datalist>}
      {error && <span className="err" role="alert">{error}</span>}
    </span>
  )
}

/** Asks once more in place, because this cannot be undone or removes a lot. */
export function Confirm({ children, sure, onConfirm, className = 'link', label }: { children: ReactNode; sure: string; onConfirm: () => void; className?: string; label?: string }) {
  const [asking, setAsking] = useState(false)
  if (!asking) return <button type="button" className={className} aria-label={label} onClick={() => setAsking(true)}>{children}</button>
  return (
    <span className="confirm">
      <button type="button" className="link danger" autoFocus onClick={() => { setAsking(false); onConfirm() }}>{sure}</button>
      <button type="button" className="link" onClick={() => setAsking(false)}>Keep</button>
    </span>
  )
}

export const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="field">{label}{children}</label>

type Read = {
  text: (name: string) => string
  /** Throws the message to show when it is no number */
  number: (name: string, label: string) => number
  optional: (name: string, label: string) => number | null
}

/** A form in one line that shows what is wrong and stays open until it was accepted. */
export function LineForm({ submit, action, children, hint }: { submit: (read: Read) => Promise<string | null>; action: string; children: ReactNode; hint?: ReactNode }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    const text = (name: string) => String(data.get(name) ?? '').trim()
    const number = (name: string, label: string) => {
      const n = parseNumber(text(name))
      if (Number.isNaN(n)) throw new Error(`${label} must be a number, for example 250 or 12,50.`)
      return n
    }
    setBusy(true)
    try {
      setError((await submit({ text, number, optional: (name, label) => (text(name) ? number(name, label) : null) })) ?? '')
    } catch (problem) {
      setError((problem as Error).message)
    }
    setBusy(false)
  }
  return (
    <form className="line" onSubmit={onSubmit}>
      {children}
      <button className="btn" disabled={busy}>{busy ? 'Saving…' : action}</button>
      {hint && <p className="small soft wide">{hint}</p>}
      {error && <p className="err" role="alert">{error}</p>}
    </form>
  )
}
