import { useCallback, type CSSProperties } from 'react'
import { atlasUrl } from '../api/client'
import type { Icon, Kind } from '../api/types'
import { useCatalogOptional } from '../state'
import { playSprite, spriteTimeline } from './spriteAnimation'

const TILE = 64
const SIDE = 2048

export function atlasStyle(icon: Icon, catalogId: string, size: number, frame?: [number, number] | null): CSSProperties | undefined {
  const { iconAtlas } = icon
  const iconX = frame?.[0] ?? icon.iconX, iconY = frame?.[1] ?? icon.iconY
  if (iconAtlas == null || iconX == null || iconY == null || !catalogId) return undefined
  const scale = size / TILE
  return {
    backgroundImage: `url("${atlasUrl(iconAtlas, catalogId)}")`,
    backgroundSize: `${SIDE * scale}px ${SIDE * scale}px`,
    backgroundPosition: `${-iconX * scale}px ${-iconY * scale}px`,
  }
}

const numbers = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 3 })
export function formatAmount(amount: number, kind: Kind) {
  if (kind === 'item') return numbers.format(amount)
  if (Math.abs(amount) < 1000) return `${numbers.format(amount)} mB`
  return `${numbers.format(amount / 1000)} B`
}
export const formatChance = (chance: number) => `${numbers.format(chance / 100)}%`

export function ItemSprite({ icon, catalogId, size = 32, kind = 'item', amount, chance, keep, keepLabel = 'NC', category }: {
  icon: Icon
  catalogId: string
  size?: number
  kind?: Kind
  amount?: number
  chance?: number
  keep?: boolean
  keepLabel?: string
  category?: boolean
}) {
  const animations = useCatalogOptional()?.animations ?? true
  const timeline = animations && icon.iconAnim && icon.iconAtlas != null && catalogId ? spriteTimeline(icon.iconAnim) : null
  const bindSprite = useCallback((element: HTMLSpanElement | null) => {
    if (element && timeline) return playSprite(element, timeline, size / TILE)
  }, [timeline, size])
  const atlas = atlasStyle(icon, catalogId, size, timeline?.frames[0])
  const position = atlas && (timeline ? `var(--sprite-frame, ${atlas.backgroundPosition})` : atlas.backgroundPosition)
  const glint = icon.hasEffect && atlas && {
    maskImage: atlas.backgroundImage, WebkitMaskImage: atlas.backgroundImage,
    maskSize: atlas.backgroundSize, WebkitMaskSize: atlas.backgroundSize,
    maskPosition: position, WebkitMaskPosition: position,
    maskRepeat: 'no-repeat', WebkitMaskRepeat: 'no-repeat',
  }
  const showAmount = amount !== undefined && (kind === 'fluid' || (amount !== 1 && !(keep && amount <= 0)))
  return (
    <span ref={timeline ? bindSprite : undefined} className="item-sprite" aria-hidden="true" style={{ width: size, height: size }}>
      <span className={`sprite-pixels${atlas ? '' : ' sprite-missing'}`} style={atlas && { ...atlas, backgroundPosition: position }}>
        {!atlas && (category ? '▦' : kind === 'fluid' ? '♦' : '?')}
      </span>
      {glint && <span className="sprite-glint" style={glint} />}
      {keep && <span className="sprite-keep">{keepLabel}</span>}
      {chance !== undefined && chance !== 10000 && (
        <span className={`sprite-chance${showAmount ? ' sprite-chance-top' : ''}${keep ? ' sprite-chance-right' : ''}`}>{formatChance(chance)}</span>
      )}
      {showAmount && <span className="sprite-amount">{formatAmount(amount, kind).replace(' ', '')}</span>}
    </span>
  )
}
