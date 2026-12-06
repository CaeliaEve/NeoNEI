import type { IconAnim } from '../api/types'

export type SpriteTimeline = {
  frames: IconAnim['frames']
  ends: number[]
  duration: number
}

const timelines = new WeakMap<IconAnim, SpriteTimeline | null>()

export function spriteTimeline(anim: IconAnim): SpriteTimeline | null {
  const cached = timelines.get(anim)
  if (cached !== undefined) return cached

  let duration = 0
  const ends = anim.frameTimesMs.map(ms => duration += Math.max(16, ms))
  const valid = anim.frames.length >= 2 && anim.frames.length === ends.length
    && Number.isFinite(duration) && anim.frameTimesMs.every(ms => ms > 0)
    && anim.frames.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
  const timeline = valid ? { frames: anim.frames, ends, duration } : null
  timelines.set(anim, timeline)
  return timeline
}

function phaseAt(timeline: SpriteTimeline, now: number) {
  const phase = Number.isFinite(now) ? now % timeline.duration : 0
  return phase < 0 ? phase + timeline.duration : phase
}

function frameIndex(timeline: SpriteTimeline, phase: number) {
  let left = 0, right = timeline.ends.length - 1
  while (left < right) {
    const mid = (left + right) >>> 1
    if (phase < timeline.ends[mid]) right = mid
    else left = mid + 1
  }
  return left
}

export function animFrameIndexAt(anim: IconAnim, now: number): number {
  const timeline = spriteTimeline(anim)
  return timeline ? frameIndex(timeline, phaseAt(timeline, now)) : -1
}

export function frameAtTime(timeline: SpriteTimeline, now: number) {
  const phase = phaseAt(timeline, now)
  const index = frameIndex(timeline, phase)
  const [x, y] = timeline.frames[index]
  return { index, x, y, next: now + (timeline.ends[index] - phase) }
}

export function animFrameAt(anim: IconAnim, now: number) {
  const timeline = spriteTimeline(anim)
  return timeline && timeline.frames[frameIndex(timeline, phaseAt(timeline, now))]
}

type Playback = {
  element: HTMLElement
  timeline: SpriteTimeline
  scale: number
  next: number
  position?: string
}

const sprites = new Map<Element, Playback>()
const visible = new Set<Playback>()
let observer: IntersectionObserver | undefined
let frame: number | undefined
let nextChange = Infinity
let lastDensePaint = -Infinity
const DENSE_DOM_THRESHOLD = 20
const DENSE_DOM_CADENCE_MS = 50

function paint(sprite: Playback, now: number) {
  const { element, timeline, scale } = sprite
  const { x, y, next } = frameAtTime(timeline, now)
  const position = `${-x * scale}px ${-y * scale}px`
  if (position !== sprite.position) {
    element.style.setProperty('--sprite-frame', position)
    sprite.position = position
  }
  sprite.next = next
}

function syncClock() {
  if (visible.size && document.visibilityState === 'visible') {
    frame ??= requestAnimationFrame(tick)
  } else if (frame !== undefined) {
    cancelAnimationFrame(frame)
    frame = undefined
  }
}

function tick(now: number) {
  frame = undefined
  if (document.visibilityState !== 'visible') return
  const throttled = visible.size > DENSE_DOM_THRESHOLD && now - lastDensePaint < DENSE_DOM_CADENCE_MS
  if (!throttled && now >= nextChange) {
    if (visible.size > DENSE_DOM_THRESHOLD) lastDensePaint = now
    nextChange = Infinity
    for (const sprite of visible) {
      if (now >= sprite.next) paint(sprite, now)
      nextChange = Math.min(nextChange, sprite.next)
    }
  }
  syncClock()
}

function visibilityChanged() {
  if (document.visibilityState === 'visible') {
    nextChange = -Infinity
    lastDensePaint = -Infinity
    for (const sprite of visible) sprite.next = -Infinity
  }
  syncClock()
}

function intersectionsChanged(entries: IntersectionObserverEntry[]) {
  for (const { target, isIntersecting } of entries) {
    const sprite = sprites.get(target)
    if (!sprite) continue
    if (isIntersecting) {
      if (visible.has(sprite)) continue
      visible.add(sprite)
      sprite.next = -Infinity
      nextChange = -Infinity
    } else visible.delete(sprite)
  }
  syncClock()
}

export function playSprite(element: HTMLElement, timeline: SpriteTimeline, scale: number) {
  if (!sprites.size) {
    document.addEventListener('visibilitychange', visibilityChanged)
    if (typeof IntersectionObserver !== 'undefined') observer = new IntersectionObserver(intersectionsChanged)
  }
  const sprite: Playback = { element, timeline, scale, next: -Infinity }
  sprites.set(element, sprite)
  if (document.visibilityState === 'visible') paint(sprite, performance.now())
  if (observer) observer.observe(element)
  else {
    visible.add(sprite)
    nextChange = Math.min(nextChange, sprite.next)
    syncClock()
  }

  return () => {
    sprites.delete(element)
    visible.delete(sprite)
    if (observer) {
      // Drop queued entries for this node before a recycled slot registers again.
      observer.unobserve(element)
      intersectionsChanged(observer.takeRecords().filter(entry => entry.target !== element))
    }
    element.style.removeProperty('--sprite-frame')
    if (!sprites.size) {
      observer?.disconnect()
      observer = undefined
      nextChange = Infinity
      document.removeEventListener('visibilitychange', visibilityChanged)
    }
    syncClock()
  }
}
