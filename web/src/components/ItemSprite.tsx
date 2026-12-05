import { useSyncExternalStore, type CSSProperties } from 'react'
import { atlasUrl } from '../api/client'
import type { Icon, IconAnim, Kind } from '../api/types'
import { useCatalogOptional } from '../state'

const TILE = 64
const SIDE = 2048

const timelines = new WeakMap<IconAnim, { cum: number[]; total: number }>()

export function animFrameAt(anim: IconAnim, nowMs: number): [number, number] | null {
  if (anim.frames.length < 2 || anim.frames.length !== anim.frameTimesMs.length) return null
  let timeline = timelines.get(anim)
  if (!timeline) {
    let total = 0
    const cum = anim.frameTimesMs.map(ms => total += Math.max(16, ms))
    timeline = { cum, total }
    timelines.set(anim, timeline)
  }
  const phase = Number.isFinite(nowMs) ? ((nowMs % timeline.total) + timeline.total) % timeline.total : 0
  for (let i = 0; i < timeline.cum.length; i++) if (phase < timeline.cum[i]) return anim.frames[i]
  return anim.frames[0]
}

const subscribers = new Set<() => void>()
let clockNow = 0
let clockFrame: number | null = null

function syncClock() {
  if (subscribers.size && document.visibilityState === 'visible') {
    clockFrame ??= requestAnimationFrame(tick)
  } else if (clockFrame !== null) {
    cancelAnimationFrame(clockFrame)
    clockFrame = null
  }
}

function tick(now: number) {
  clockFrame = null
  if (!subscribers.size || document.visibilityState !== 'visible') return
  if (now - clockNow >= 50) {
    clockNow = now
    for (const notify of subscribers) notify()
  }
  syncClock()
}

function subscribe(notify: () => void) {
  subscribers.add(notify)
  if (subscribers.size === 1) {
    clockNow = performance.now()
    document.addEventListener('visibilitychange', syncClock)
    syncClock()
  }
  return () => {
    subscribers.delete(notify)
    if (!subscribers.size) {
      document.removeEventListener('visibilitychange', syncClock)
      syncClock()
    }
  }
}

const idleSubscribe = () => () => {}
const frameZero = () => 0
const getClock = () => clockNow
function useAnimNow(active: boolean) {
  return useSyncExternalStore(active ? subscribe : idleSubscribe, active ? getClock : frameZero, frameZero)
}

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
  const anim = animations ? icon.iconAnim : null
  const now = useAnimNow(!!anim && anim.frames.length > 1 && icon.iconAtlas != null && !!catalogId)
  const atlas = atlasStyle(icon, catalogId, size, anim && animFrameAt(anim, now))
  const glint = icon.hasEffect && atlas && {
    maskImage: atlas.backgroundImage, WebkitMaskImage: atlas.backgroundImage,
    maskSize: atlas.backgroundSize, WebkitMaskSize: atlas.backgroundSize,
    maskPosition: atlas.backgroundPosition, WebkitMaskPosition: atlas.backgroundPosition,
    maskRepeat: 'no-repeat', WebkitMaskRepeat: 'no-repeat',
  }
  return (
    <span className="item-sprite" aria-hidden="true" style={{ width: size, height: size }}>
      <span className={`sprite-pixels${atlas ? '' : ' sprite-missing'}`} style={atlas}>
        {!atlas && (category ? '▦' : kind === 'fluid' ? '♦' : '?')}
      </span>
      {glint && <span className="sprite-glint" style={glint} />}
      {keep && <span className="sprite-keep">{keepLabel}</span>}
      {chance !== undefined && chance !== 10000 && <span className="sprite-chance">{formatChance(chance)}</span>}
      {amount !== undefined && (kind === 'fluid' || (amount !== 1 && !(keep && amount <= 0))) && (
        <span className="sprite-amount">{formatAmount(amount, kind).replace(' ', '')}</span>
      )}
    </span>
  )
}
