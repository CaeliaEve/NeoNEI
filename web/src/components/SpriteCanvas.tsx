import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { atlasUrl } from '../api/client'
import type { ItemSummary } from '../api/types'
import { frameAtTime, spriteTimeline, type SpriteTimeline } from './spriteAnimation'

const TILE = 64
const ICON_SIZE = 32
const GLINT_PERIOD_MS = 2600
const GLINT_TILE = 96
const useBrowserLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect

const atlasImages = new Map<string, HTMLImageElement>()
const atlasListeners = new Map<string, Set<() => void>>()

export function warmAtlasImage(src: string): HTMLImageElement | null {
  if (!src || typeof Image === 'undefined') return null
  const cached = atlasImages.get(src)
  if (cached) return cached
  const img = new Image()
  img.decoding = 'async'
  img.addEventListener('load', () => {
    const callbacks = atlasListeners.get(src)
    if (!callbacks) return
    atlasListeners.delete(src)
    for (const cb of callbacks) cb()
  }, { once: true })
  img.addEventListener('error', () => { atlasListeners.delete(src) }, { once: true })
  atlasImages.set(src, img)
  img.src = src
  return img
}

export function getAtlasImage(src: string, onLoad: () => void): HTMLImageElement | null {
  const img = warmAtlasImage(src)
  if (!img) return null
  if (img.complete && img.naturalWidth > 0) return img
  let set = atlasListeners.get(src)
  if (!set) {
    set = new Set()
    atlasListeners.set(src, set)
  }
  set.add(onLoad)
  return null
}

export function clearAtlasImageCache() {
  atlasImages.clear()
  atlasListeners.clear()
}

let cachedGlintTile: HTMLCanvasElement | null = null
function getGlintTile(): HTMLCanvasElement | null {
  if (cachedGlintTile) return cachedGlintTile
  if (typeof document === 'undefined') return null
  const tile = document.createElement('canvas')
  tile.width = GLINT_TILE
  tile.height = GLINT_TILE
  const ctx = tile.getContext('2d')
  if (!ctx) return null
  const grad = ctx.createLinearGradient(0, 0, GLINT_TILE, GLINT_TILE * 0.7)
  grad.addColorStop(0.0, 'rgba(182, 102, 255, 0)')
  grad.addColorStop(0.24, 'rgba(182, 102, 255, 0)')
  grad.addColorStop(0.42, 'rgba(186, 104, 255, 0.42)')
  grad.addColorStop(0.5, 'rgba(246, 212, 255, 0.72)')
  grad.addColorStop(0.58, 'rgba(186, 104, 255, 0.42)')
  grad.addColorStop(0.76, 'rgba(182, 102, 255, 0)')
  grad.addColorStop(1.0, 'rgba(182, 102, 255, 0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, GLINT_TILE, GLINT_TILE)
  cachedGlintTile = tile
  return tile
}

type SlotEntry = {
  x: number
  y: number
  src: string
  sx: number
  sy: number
  timeline: SpriteTimeline | null
  hasEffect: boolean
  lastFrame: number
  next: number
}

function sizeCanvas(canvas: HTMLCanvasElement, w: number, h: number, dpr: number) {
  const bw = Math.max(1, Math.round(w * dpr))
  const bh = Math.max(1, Math.round(h * dpr))
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw
    canvas.height = bh
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.imageSmoothingEnabled = false
  return ctx
}

export function SpriteCanvas({ gridRef, items, catalogId, animations }: {
  gridRef: RefObject<HTMLDivElement | null>
  items: ItemSummary[]
  catalogId: string
  animations: boolean
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const offscreenRef = useRef<{ base: HTMLCanvasElement; mask: HTMLCanvasElement; glint: HTMLCanvasElement } | null>(null)

  useBrowserLayoutEffect(() => {
    const grid = gridRef.current
    const canvas = canvasRef.current
    if (!grid || !canvas || !catalogId || !items.length) return

    let disposed = false
    let rafId: number | null = null
    let width = 0
    let height = 0
    let dpr = 1
    let mainCtx: CanvasRenderingContext2D | null = null
    let baseCtx: CanvasRenderingContext2D | null = null
    let maskCtx: CanvasRenderingContext2D | null = null
    let glintCtx: CanvasRenderingContext2D | null = null
    let glintPattern: CanvasPattern | null = null
    let slots: SlotEntry[] = []
    let animated: SlotEntry[] = []
    let hasGlint = false
    let nextAnimChange = Infinity
    let needsFullDraw = true

    const onImageLoad = () => {
      if (disposed) return
      needsFullDraw = true
      renderFrame(performance.now())
      syncLoop()
    }

    const drawSlot = (ctx: CanvasRenderingContext2D, slot: SlotEntry, sx: number, sy: number) => {
      const img = getAtlasImage(slot.src, onImageLoad)
      if (!img) return false
      ctx.clearRect(slot.x, slot.y, ICON_SIZE, ICON_SIZE)
      ctx.drawImage(img, sx, sy, TILE, TILE, slot.x, slot.y, ICON_SIZE, ICON_SIZE)
      return true
    }

    const paintGlintPass = (now: number) => {
      if (!mainCtx || !baseCtx || !maskCtx || !glintCtx || !offscreenRef.current) return
      const tile = getGlintTile()
      if (!tile) return
      glintPattern ??= glintCtx.createPattern(tile, 'repeat')
      if (!glintPattern) return
      const phase = animations ? (((now % GLINT_PERIOD_MS) + GLINT_PERIOD_MS) % GLINT_PERIOD_MS) / GLINT_PERIOD_MS : 0.5
      const offset = phase * GLINT_TILE
      glintCtx.globalCompositeOperation = 'source-over'
      glintCtx.globalAlpha = animations ? 0.78 : 0.42
      glintCtx.clearRect(0, 0, width, height)
      glintCtx.save()
      glintCtx.translate(-offset, -offset)
      glintCtx.fillStyle = glintPattern
      glintCtx.fillRect(offset, offset, width + GLINT_TILE, height + GLINT_TILE)
      glintCtx.restore()
      glintCtx.globalAlpha = 1
      glintCtx.globalCompositeOperation = 'destination-in'
      glintCtx.drawImage(offscreenRef.current.mask, 0, 0, width, height)
      glintCtx.globalCompositeOperation = 'source-over'

      mainCtx.clearRect(0, 0, width, height)
      mainCtx.drawImage(offscreenRef.current.base, 0, 0, width, height)
      mainCtx.drawImage(offscreenRef.current.glint, 0, 0, width, height)
    }

    const renderFrame = (now: number) => {
      if (!mainCtx || width <= 0 || height <= 0) return
      const targetCtx = hasGlint ? baseCtx : mainCtx
      if (!targetCtx) return

      if (needsFullDraw) {
        needsFullDraw = false
        targetCtx.clearRect(0, 0, width, height)
        if (hasGlint && maskCtx) maskCtx.clearRect(0, 0, width, height)
        nextAnimChange = Infinity
        for (const slot of slots) {
          let sx = slot.sx, sy = slot.sy
          if (animations && slot.timeline) {
            const sample = frameAtTime(slot.timeline, now)
            sx = sample.x
            sy = sample.y
            slot.lastFrame = sample.index
            slot.next = sample.next
            nextAnimChange = Math.min(nextAnimChange, sample.next)
          } else {
            slot.lastFrame = 0
            slot.next = Infinity
          }
          const drawn = drawSlot(targetCtx, slot, sx, sy)
          if (drawn && hasGlint && slot.hasEffect && maskCtx) {
            drawSlot(maskCtx, slot, sx, sy)
          }
        }
        if (hasGlint) paintGlintPass(now)
        return
      }

      if (animations && animated.length && now >= nextAnimChange) {
        nextAnimChange = Infinity
        for (const slot of animated) {
          if (now >= slot.next && slot.timeline) {
            const sample = frameAtTime(slot.timeline, now)
            if (sample.index !== slot.lastFrame) {
              const drawn = drawSlot(targetCtx, slot, sample.x, sample.y)
              if (drawn) {
                slot.lastFrame = sample.index
                if (hasGlint && slot.hasEffect && maskCtx) drawSlot(maskCtx, slot, sample.x, sample.y)
              }
            }
            slot.next = sample.next
          }
          nextAnimChange = Math.min(nextAnimChange, slot.next)
        }
      }

      if (hasGlint) paintGlintPass(now)
    }

    const tick = (now: number) => {
      rafId = null
      if (disposed || document.visibilityState !== 'visible') return
      renderFrame(now)
      syncLoop()
    }

    const syncLoop = () => {
      const shouldRun = !disposed && animations && document.visibilityState === 'visible'
        && (animated.length > 0 || hasGlint) && width > 0 && height > 0
      if (shouldRun) {
        rafId ??= requestAnimationFrame(tick)
      } else if (rafId !== null) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
    }

    const measure = () => {
      if (disposed) return
      const w = grid.clientWidth
      const h = grid.clientHeight
      if (w <= 0 || h <= 0) return
      width = w
      height = h
      dpr = Math.max(1, window.devicePixelRatio || 1)
      canvas.style.width = `${w}px`
      canvas.style.height = `${h}px`
      mainCtx = sizeCanvas(canvas, w, h, dpr)

      const nodes = grid.querySelectorAll<HTMLElement>('.item-slot')
      slots = []
      animated = []
      hasGlint = false
      const count = Math.min(items.length, nodes.length)
      for (let i = 0; i < count; i++) {
        const item = items[i]
        if (item.iconAtlas == null || item.iconX == null || item.iconY == null) continue
        const el = nodes[i]
        const timeline = item.iconAnim ? spriteTimeline(item.iconAnim) : null
        const entry: SlotEntry = {
          x: el.offsetLeft + 2,
          y: el.offsetTop + 2,
          src: atlasUrl(item.iconAtlas, catalogId),
          sx: timeline ? timeline.frames[0][0] : item.iconX,
          sy: timeline ? timeline.frames[0][1] : item.iconY,
          timeline,
          hasEffect: !!item.hasEffect,
          lastFrame: -1,
          next: -Infinity,
        }
        slots.push(entry)
        if (timeline) animated.push(entry)
        if (entry.hasEffect) hasGlint = true
      }

      if (hasGlint) {
        if (!offscreenRef.current) {
          offscreenRef.current = {
            base: document.createElement('canvas'),
            mask: document.createElement('canvas'),
            glint: document.createElement('canvas'),
          }
        }
        baseCtx = sizeCanvas(offscreenRef.current.base, w, h, dpr)
        maskCtx = sizeCanvas(offscreenRef.current.mask, w, h, dpr)
        glintCtx = sizeCanvas(offscreenRef.current.glint, w, h, dpr)
        glintPattern = null
      } else {
        baseCtx = null
        maskCtx = null
        glintCtx = null
      }

      needsFullDraw = true
      renderFrame(performance.now())
      syncLoop()
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        nextAnimChange = -Infinity
        for (const slot of animated) slot.next = -Infinity
      }
      syncLoop()
    }

    measure()
    document.addEventListener('visibilitychange', onVisibility)
    let resizeObserver: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => measure())
      resizeObserver.observe(grid)
    }

    return () => {
      disposed = true
      if (rafId !== null) cancelAnimationFrame(rafId)
      document.removeEventListener('visibilitychange', onVisibility)
      resizeObserver?.disconnect()
      for (const callbacks of atlasListeners.values()) callbacks.delete(onImageLoad)
    }
  }, [gridRef, items, catalogId, animations])

  return <canvas ref={canvasRef} className="slot-grid-canvas" aria-hidden="true" />
}
