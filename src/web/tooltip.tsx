import { useEffect, useRef } from 'react'

type Point = { clientX: number; clientY: number }
let show: (text: string | null, at?: Point) => void = () => {}
/** For charts, which work out their own text while the pointer moves */
export const tip = (text: string | null, at?: Point) => show(text, at)

/** One tooltip for the page. Any element with data-tip gets it on hover or touch. */
export function Tooltip() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    show = (text, at) => {
      const el = ref.current!
      if (!text || !at) { el.style.visibility = 'hidden'; return }
      el.textContent = text
      const box = el.getBoundingClientRect()
      el.style.left = `${Math.max(6, Math.min(innerWidth - box.width - 8, at.clientX + 14))}px`
      el.style.top = `${at.clientY - box.height - 12 < 6 ? at.clientY + 18 : at.clientY - box.height - 12}px`
      el.style.visibility = 'visible'
    }
    const move = (e: PointerEvent) => {
      const target = e.target as Element
      const text = target.closest?.<HTMLElement>('[data-tip]')?.dataset.tip
      if (text) show(text, e)
      else if (!target.closest?.('.chart')) show(null)
    }
    const hide = () => show(null)
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerdown', move)
    addEventListener('scroll', hide, { passive: true })
    return () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerdown', move); removeEventListener('scroll', hide) }
  }, [])
  return <div id="tip" ref={ref} aria-hidden="true" />
}
