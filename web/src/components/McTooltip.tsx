import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api/client'
import { useCatalog, useDebounced, useResource, useText } from '../state'
import { McText } from './McText'

export function McTooltip() {
  const { slot: activeSlot, hovered, lang, catalogId, searchOpen } = useCatalog()
  const slot = hovered ? null : activeSlot
  const t = useText()
  const id = slot?.canOpen && slot.lines === undefined ? slot.item.id : null
  const delayed = useDebounced(id, 160)
  const detail = useResource(delayed && delayed === id && !searchOpen ? [delayed, lang] : null,
    signal => api.item(delayed!, lang, signal), catalogId)
  const lines = slot?.lines ?? detail.data?.tooltip
  const ref = useRef<HTMLDivElement>(null)
  const point = useRef<{ x: number; y: number; slot: typeof slot }>(null)
  useLayoutEffect(() => {
    if (!slot || !ref.current) return
    const node = ref.current
    const { width, height } = node.getBoundingClientRect()
    function place(x: number, y: number) {
      node.style.left = `${Math.max(5, Math.min(innerWidth - width - 6, x + 14))}px`
      node.style.top = `${Math.max(5, y + height + 20 > innerHeight ? y - height - 13 : y + 15)}px`
    }
    const origin = point.current?.slot === slot ? point.current : slot
    place(origin.x, origin.y)
    function follow(event: MouseEvent) {
      point.current = { x: event.clientX, y: event.clientY, slot }
      place(event.clientX, event.clientY)
    }
    window.addEventListener('mousemove', follow, { passive: true })
    return () => window.removeEventListener('mousemove', follow)
  }, [slot, lines])
  if (!slot || searchOpen) return null
  return createPortal(
    <div className="mc-tooltip" ref={ref} role="tooltip">
      <strong><McText text={slot.item.name} /></strong>
      {lines?.map((line, i) => <div key={i}><McText text={line} /></div>)}
      {slot.notes.map((note, i) => <div className="tooltip-note" key={i}><McText text={note} /></div>)}
      {slot.item.modId && <div className="tooltip-mod">{slot.item.modId}</div>}
      <div className="tooltip-key">{slot.item.key}</div>
      {slot.canOpen && <div className="tooltip-hints">[R] {t('recipes')} · [U] {t('uses')} · [A] {t('bookmark')} · [P] {t('planner')}</div>}
    </div>, slot.portal ?? document.body,
  )
}
