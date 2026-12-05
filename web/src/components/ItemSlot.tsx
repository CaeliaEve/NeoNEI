import { useEffect, useEffectEvent, useId, useState } from 'react'
import type { ItemSummary } from '../api/types'
import { itemPath } from '../routes'
import { useCatalog, useText } from '../state'
import { formatAmount, formatChance, ItemSprite } from './ItemSprite'

export interface SlotStack {
  item: ItemSummary
  amount?: number
  chance?: number
  keep?: boolean
  notes?: string[]
  lines?: string[] | null
  canOpen?: boolean
}

export function ItemSlot({ stacks = [], size = 32, selected = false, hideSprite = false }: {
  stacks?: SlotStack[]
  size?: number
  selected?: boolean
  hideSprite?: boolean
}) {
  const { catalogId, href, navigate, setSlot } = useCatalog()
  const t = useText()
  const owner = useId()
  const [index, setIndex] = useState(0)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const count = stacks.length
  const choice = count ? index % count : 0
  const stack = stacks[choice]
  useEffect(() => {
    if (hovered || focused || count < 2) return
    const timer = setInterval(() => setIndex(value => (value + 1) % count), 1_300)
    return () => clearInterval(timer)
  }, [count, hovered, focused])
  const hide = () => setSlot(active => active?.owner === owner ? null : active)
  useEffect(() => () => setSlot(active => active?.owner === owner ? null : active), [owner, setSlot])
  const item = stack?.item
  const amount = stack?.amount
  const chance = stack?.chance
  const keep = stack?.keep
  const notes = stack?.notes
  const lines = stack?.lines
  // The Go hydrator echoes the raw key as the ID for references outside the catalog.
  const canOpen = stack ? (stack.canOpen ?? item!.id !== item!.key) : false
  const quantity = !item || amount === undefined || (keep && amount <= 0) ? '' : formatAmount(amount, item.kind)
  const odds = chance !== undefined && chance !== 10000 ? formatChance(chance) : ''
  const slotNotes = item ? [
    ...(quantity && (amount !== 1 || item.kind === 'fluid') ? [t('amountNote', { amount: quantity })] : []),
    ...(odds ? [t('chanceNote', { chance: odds })] : []), ...(keep ? [t('notConsumed')] : []),
    ...(notes ?? []), ...(count > 1 ? [t('slotChoice', { index: choice + 1, count })] : []),
  ] : []
  const syncActiveTooltip = useEffectEvent(() => {
    if (!item || (!hovered && !focused)) return
    setSlot(active => active?.owner === owner ? { ...active, item, lines, canOpen, notes: slotNotes } : active)
  })
  useEffect(() => syncActiveTooltip(), [item, lines, canOpen, quantity, odds, keep, count, choice, hovered, focused])
  const style = { width: size + 4, height: size + 4 }
  if (!stack || !item) return <span className="item-slot" style={style} aria-hidden="true" />
  const label = [item.plainName, quantity, keep ? t('notConsumed') : '', odds].filter(Boolean).join(' · ')
  const show = (x: number, y: number, anchor: HTMLAnchorElement) => setSlot({
    owner, item, lines, x, y, canOpen, portal: anchor.closest<HTMLDialogElement>('dialog[open]') ?? undefined, notes: slotNotes,
  })
  const path = itemPath(item.id, 'produce')
  const hasAtlas = item.iconAtlas != null && item.iconX != null && item.iconY != null && !!catalogId
  return (
    <a className={`item-slot slot-filled${selected ? ' slot-selected' : ''}`} style={style} aria-label={label}
      href={canOpen ? href(path) : undefined} tabIndex={0}
      onClick={event => {
        if (!canOpen || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        event.preventDefault()
        hide()
        navigate(path)
      }}
      onContextMenu={event => {
        event.preventDefault()
        if (canOpen) { hide(); navigate(itemPath(item.id, 'use')) }
      }}
      onMouseEnter={event => { setHovered(true); show(event.clientX, event.clientY, event.currentTarget) }}
      onMouseLeave={() => { setHovered(false); hide() }}
      onFocus={event => {
        setFocused(true)
        const rect = event.currentTarget.getBoundingClientRect()
        show(rect.right, rect.bottom, event.currentTarget)
      }}
      onBlur={() => { setFocused(false); if (!hovered) hide() }}
    >
      {!(hideSprite && hasAtlas) && (
        <ItemSprite icon={item} catalogId={catalogId} size={size} kind={item.kind} amount={amount} chance={chance} keep={keep} keepLabel={t('consumedAbbr')} />
      )}
      {count > 1 && !(keep && odds) && <span className="sprite-choice" aria-hidden="true">↻</span>}
    </a>
  )
}
