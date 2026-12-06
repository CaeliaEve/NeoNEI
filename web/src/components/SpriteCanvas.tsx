import { useEffect, useLayoutEffect, useRef } from 'react'
import { atlasUrl } from '../api/client'
import type { ItemSummary } from '../api/types'
import { frameAtTime, spriteTimeline, type SpriteTimeline } from './spriteAnimation'

const TILE = 64
const ICON_SIZE = 32
const GLINT_PERIOD_MS = 2600
const GLINT_TILE = 96
const MAX_ATLAS_CACHE = 64
const MAX_ANIM_SHEET_SIDE = 2048
const ANIM_CADENCE_MS = 50
const useBrowserLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect

type DecodedAtlas = ImageBitmap | HTMLImageElement

const atlasDecoded = new Map<string, DecodedAtlas>()
const atlasLoading = new Set<string>()
const atlasListeners = new Map<string, Set<(src: string) => void>>()
const atlasPins = new Map<string, number>()

function pinAtlasSet(prev: Set<string>, next: Set<string>) {
  for (const src of next) {
    if (!prev.has(src)) atlasPins.set(src, (atlasPins.get(src) ?? 0) + 1)
  }
  for (const src of prev) {
    if (!next.has(src)) {
      const count = (atlasPins.get(src) ?? 0) - 1
      if (count <= 0) atlasPins.delete(src)
      else atlasPins.set(src, count)
    }
  }
}

function putDecodedAtlas(src: string, source: DecodedAtlas) {
  const existing = atlasDecoded.get(src)
  if (existing && existing !== source && typeof ImageBitmap !== 'undefined' && existing instanceof ImageBitmap) {
    existing.close()
  }
  atlasDecoded.delete(src)
  atlasDecoded.set(src, source)
  if (atlasDecoded.size > MAX_ATLAS_CACHE) {
    for (const [key, value] of atlasDecoded.entries()) {
      if (atlasDecoded.size <= MAX_ATLAS_CACHE) break
      if (key === src || (atlasPins.get(key) ?? 0) > 0) continue
      atlasDecoded.delete(key)
      if (typeof ImageBitmap !== 'undefined' && value instanceof ImageBitmap) value.close()
    }
  }
}

function touchDecodedAtlas(src: string): DecodedAtlas | null {
  const hit = atlasDecoded.get(src)
  if (!hit) return null
  atlasDecoded.delete(src)
  atlasDecoded.set(src, hit)
  return hit
}

function notifyAtlasReady(src: string) {
  const callbacks = atlasListeners.get(src)
  if (!callbacks) return
  atlasListeners.delete(src)
  for (const cb of callbacks) cb(src)
}

export function warmAtlasImage(src: string, prefetch = false) {
  if (!src || typeof Image === 'undefined' || atlasDecoded.has(src) || atlasLoading.has(src)) return
  if (prefetch && atlasDecoded.size + atlasLoading.size >= MAX_ATLAS_CACHE - 6) return
  atlasLoading.add(src)
  const img = new Image()
  img.decoding = 'async'
  const finish = (source: DecodedAtlas) => {
    atlasLoading.delete(src)
    putDecodedAtlas(src, source)
    notifyAtlasReady(src)
  }
  const fail = () => {
    atlasLoading.delete(src)
    atlasListeners.delete(src)
  }
  img.addEventListener('load', () => {
    // Decode 2048x2048 PNG off the main thread so canvas drawImage never stalls page flips.
    if (typeof createImageBitmap === 'function') {
      void createImageBitmap(img).then(finish, () => finish(img))
    } else if (typeof img.decode === 'function') {
      void img.decode().then(() => finish(img), () => finish(img))
    } else {
      finish(img)
    }
  }, { once: true })
  img.addEventListener('error', fail, { once: true })
  img.src = src
}

export function getAtlasImage(src: string, onLoad: (loadedSrc: string) => void): DecodedAtlas | null {
  const hit = touchDecodedAtlas(src)
  if (hit) return hit
  let set = atlasListeners.get(src)
  if (!set) {
    set = new Set()
    atlasListeners.set(src, set)
  }
  set.add(onLoad)
  warmAtlasImage(src)
  return null
}

export function clearAtlasImageCache() {
  for (const source of atlasDecoded.values()) {
    if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) source.close()
  }
  atlasDecoded.clear()
  atlasLoading.clear()
  atlasListeners.clear()
  atlasPins.clear()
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

type SlotCoord = { x: number; y: number }
type BakeTask = { sx: number; sy: number; dx: number; dy: number }
type SlotEntry = {
  slotIndex: number
  x: number
  y: number
  src: string
  sx: number
  sy: number
  timeline: SpriteTimeline | null
  bakedFrames: [number, number][] | null
  baked: boolean
  hasEffect: boolean
  lastFrame: number
  next: number
  drawn: boolean
}

type CanvasSurface = {
  width: number
  height: number
  dpr: number
  coords: SlotCoord[]
  mainCtx: CanvasRenderingContext2D | null
  base: HTMLCanvasElement | null
  mask: HTMLCanvasElement | null
  glint: HTMLCanvasElement | null
  baseCtx: CanvasRenderingContext2D | null
  maskCtx: CanvasRenderingContext2D | null
  glintCtx: CanvasRenderingContext2D | null
  glintPattern: CanvasPattern | null
  animSheet: HTMLCanvasElement | null
  animSheetCtx: CanvasRenderingContext2D | null
  animCellPx: number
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

export function SpriteCanvas({ items, catalogId, animations, onUnavailable }: {
  items: ItemSummary[]
  catalogId: string
  animations: boolean
  onUnavailable?: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const surfaceRef = useRef<CanvasSurface>({
    width: 0, height: 0, dpr: 1, coords: [], mainCtx: null,
    base: null, mask: null, glint: null, baseCtx: null, maskCtx: null, glintCtx: null, glintPattern: null,
    animSheet: null, animSheetCtx: null, animCellPx: ICON_SIZE,
  })
  const runtimeRef = useRef<{
    slots: SlotEntry[]
    animated: SlotEntry[]
    pinnedSrcs: Set<string>
    bakeBySrc: Map<string, BakeTask[]>
    bakedSlotsBySrc: Map<string, SlotEntry[]>
    bakedSrcs: Set<string>
    hasGlint: boolean
    animations: boolean
    nextAnimChange: number
    lastAnimPaint: number
    rafId: number | null
    prepareAnimSheet: () => void
    redraw: (now: number, full: boolean) => void
    onResize: () => void
    syncLoop: () => void
  }>({
    slots: [], animated: [], pinnedSrcs: new Set(), bakeBySrc: new Map(), bakedSlotsBySrc: new Map(), bakedSrcs: new Set(),
    hasGlint: false, animations, nextAnimChange: Infinity, lastAnimPaint: -Infinity, rafId: null,
    prepareAnimSheet: () => {}, redraw: () => {}, onResize: () => {}, syncLoop: () => {},
  })

  // Measure layout and bind ResizeObserver + visibilitychange ONCE per mount (never on page flips!).
  useBrowserLayoutEffect(() => {
    const canvas = canvasRef.current
    const grid = canvas?.parentElement as HTMLDivElement | null
    if (!grid || !canvas) return
    const s = surfaceRef.current
    const rt = runtimeRef.current

    const ensureGlintBuffers = () => {
      if (!rt.hasGlint || s.width <= 0 || s.height <= 0) return
      s.base ??= document.createElement('canvas')
      s.mask ??= document.createElement('canvas')
      s.glint ??= document.createElement('canvas')
      const bw = Math.max(1, Math.round(s.width * s.dpr))
      const bh = Math.max(1, Math.round(s.height * s.dpr))
      if (!s.baseCtx || s.base.width !== bw || s.base.height !== bh) {
        s.baseCtx = sizeCanvas(s.base, s.width, s.height, s.dpr)
        s.maskCtx = sizeCanvas(s.mask, s.width, s.height, s.dpr)
        s.glintCtx = sizeCanvas(s.glint, s.width, s.height, s.dpr)
        const tile = getGlintTile()
        s.glintPattern = s.glintCtx && tile ? s.glintCtx.createPattern(tile, 'repeat') : null
      }
    }

    const paintGlintPass = (now: number) => {
      if (!s.mainCtx || !s.base || !s.mask || !s.glint || !s.glintCtx || !s.glintPattern) return
      const phase = rt.animations
        ? (((now % GLINT_PERIOD_MS) + GLINT_PERIOD_MS) % GLINT_PERIOD_MS) / GLINT_PERIOD_MS
        : 0.5
      const offset = phase * GLINT_TILE
      s.glintCtx.globalCompositeOperation = 'source-over'
      s.glintCtx.globalAlpha = rt.animations ? 0.78 : 0.42
      s.glintCtx.clearRect(0, 0, s.width, s.height)
      s.glintCtx.save()
      s.glintCtx.translate(-offset, -offset)
      s.glintCtx.fillStyle = s.glintPattern
      s.glintCtx.fillRect(offset, offset, s.width + GLINT_TILE, s.height + GLINT_TILE)
      s.glintCtx.restore()
      s.glintCtx.globalAlpha = 1
      s.glintCtx.globalCompositeOperation = 'destination-in'
      s.glintCtx.drawImage(s.mask, 0, 0, s.width, s.height)
      s.glintCtx.globalCompositeOperation = 'source-over'

      s.mainCtx.clearRect(0, 0, s.width, s.height)
      s.mainCtx.drawImage(s.base, 0, 0, s.width, s.height)
      s.mainCtx.drawImage(s.glint, 0, 0, s.width, s.height)
    }

    const bakeAtlasIntoSheet = (src: string, img: DecodedAtlas) => {
      if (!s.animSheetCtx || rt.bakedSrcs.has(src)) return
      const tasks = rt.bakeBySrc.get(src)
      if (!tasks || !tasks.length) return
      const cell = s.animCellPx
      for (const task of tasks) {
        s.animSheetCtx.clearRect(task.dx, task.dy, cell, cell)
        s.animSheetCtx.drawImage(img, task.sx, task.sy, TILE, TILE, task.dx, task.dy, cell, cell)
      }
      rt.bakedSrcs.add(src)
      const group = rt.bakedSlotsBySrc.get(src)
      if (group) {
        for (const slot of group) slot.baked = true
      }
    }

    rt.prepareAnimSheet = () => {
      rt.bakeBySrc.clear()
      rt.bakedSlotsBySrc.clear()
      rt.bakedSrcs.clear()
      for (const slot of rt.animated) {
        slot.bakedFrames = null
        slot.baked = false
      }
      if (!rt.animations || !rt.animated.length || typeof document === 'undefined') {
        if (s.animSheet) {
          s.animSheet.width = 1
          s.animSheet.height = 1
        }
        return
      }
      // Deduplicate all unique animated frames on this page into one compact GPU sheet
      // so animation playback binds a single small texture instead of 20+ 2048x2048 atlases.
      const frameIndex = new Map<string, number>()
      const uniqueFrames: { src: string; sx: number; sy: number }[] = []
      const slotFrameIds: number[][] = []
      for (const slot of rt.animated) {
        const frames = slot.timeline?.frames
        if (!frames) { slotFrameIds.push([]); continue }
        const ids: number[] = new Array(frames.length)
        for (let i = 0; i < frames.length; i++) {
          const [fx, fy] = frames[i]
          const key = `${slot.src}|${fx},${fy}`
          let id = frameIndex.get(key)
          if (id === undefined) {
            id = uniqueFrames.length
            frameIndex.set(key, id)
            uniqueFrames.push({ src: slot.src, sx: fx, sy: fy })
          }
          ids[i] = id
        }
        slotFrameIds.push(ids)
      }
      const total = uniqueFrames.length
      if (!total) return
      let cellPx = Math.min(TILE, Math.max(ICON_SIZE, Math.round(ICON_SIZE * s.dpr)))
      let maxPerSide = Math.floor(MAX_ANIM_SHEET_SIDE / cellPx)
      if (total > maxPerSide * maxPerSide) {
        cellPx = ICON_SIZE
        maxPerSide = Math.floor(MAX_ANIM_SHEET_SIDE / cellPx)
      }
      if (total > maxPerSide * maxPerSide) return
      const cols = Math.min(maxPerSide, Math.ceil(Math.sqrt(total)))
      const rows = Math.ceil(total / cols)
      s.animSheet ??= document.createElement('canvas')
      const sw = Math.max(1, cols * cellPx)
      const sh = Math.max(1, rows * cellPx)
      if (s.animSheet.width !== sw || s.animSheet.height !== sh) {
        s.animSheet.width = sw
        s.animSheet.height = sh
      }
      const ctx = s.animSheet.getContext('2d')
      if (!ctx) return
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.imageSmoothingEnabled = false
      s.animSheetCtx = ctx
      s.animCellPx = cellPx

      const coordsById: [number, number][] = new Array(total)
      for (let id = 0; id < total; id++) {
        const dx = (id % cols) * cellPx
        const dy = Math.floor(id / cols) * cellPx
        coordsById[id] = [dx, dy]
        const f = uniqueFrames[id]
        let list = rt.bakeBySrc.get(f.src)
        if (!list) {
          list = []
          rt.bakeBySrc.set(f.src, list)
        }
        list.push({ sx: f.sx, sy: f.sy, dx, dy })
      }
      for (let i = 0; i < rt.animated.length; i++) {
        const slot = rt.animated[i]
        const ids = slotFrameIds[i]
        if (!ids.length) continue
        slot.bakedFrames = ids.map(id => coordsById[id])
        let group = rt.bakedSlotsBySrc.get(slot.src)
        if (!group) {
          group = []
          rt.bakedSlotsBySrc.set(slot.src, group)
        }
        group.push(slot)
      }
      for (const src of rt.bakeBySrc.keys()) {
        const cached = touchDecodedAtlas(src)
        if (cached) bakeAtlasIntoSheet(src, cached)
      }
    }

    const drawSlot = (ctx: CanvasRenderingContext2D, slot: SlotEntry, frameIdx: number, sx: number, sy: number) => {
      if (slot.baked && slot.bakedFrames && s.animSheet && frameIdx >= 0 && frameIdx < slot.bakedFrames.length) {
        const [bx, by] = slot.bakedFrames[frameIdx]
        ctx.clearRect(slot.x, slot.y, ICON_SIZE, ICON_SIZE)
        ctx.drawImage(s.animSheet, bx, by, s.animCellPx, s.animCellPx, slot.x, slot.y, ICON_SIZE, ICON_SIZE)
        return true
      }
      const img = getAtlasImage(slot.src, onImageLoad)
      if (!img) return false
      if (slot.bakedFrames && !rt.bakedSrcs.has(slot.src)) bakeAtlasIntoSheet(slot.src, img)
      if (slot.baked && slot.bakedFrames && s.animSheet && frameIdx >= 0 && frameIdx < slot.bakedFrames.length) {
        const [bx, by] = slot.bakedFrames[frameIdx]
        ctx.clearRect(slot.x, slot.y, ICON_SIZE, ICON_SIZE)
        ctx.drawImage(s.animSheet, bx, by, s.animCellPx, s.animCellPx, slot.x, slot.y, ICON_SIZE, ICON_SIZE)
        return true
      }
      ctx.clearRect(slot.x, slot.y, ICON_SIZE, ICON_SIZE)
      ctx.drawImage(img, sx, sy, TILE, TILE, slot.x, slot.y, ICON_SIZE, ICON_SIZE)
      return true
    }

    const onImageLoad = (loadedSrc: string) => {
      if (!s.mainCtx || s.width <= 0 || s.height <= 0) return
      ensureGlintBuffers()
      const targetCtx = rt.hasGlint ? s.baseCtx : s.mainCtx
      if (!targetCtx) return
      const img = touchDecodedAtlas(loadedSrc)
      if (!img) return
      bakeAtlasIntoSheet(loadedSrc, img)
      const now = performance.now()
      let touched = false
      for (const slot of rt.slots) {
        if (slot.src !== loadedSrc) continue
        let sx = slot.sx, sy = slot.sy, frameIdx = -1
        if (rt.animations && slot.timeline) {
          const sample = frameAtTime(slot.timeline, now)
          sx = sample.x
          sy = sample.y
          frameIdx = sample.index
          slot.lastFrame = sample.index
          slot.next = sample.next
          rt.nextAnimChange = Math.min(rt.nextAnimChange, sample.next)
        }
        drawSlot(targetCtx, slot, frameIdx, sx, sy)
        if (rt.hasGlint && slot.hasEffect && s.maskCtx) {
          drawSlot(s.maskCtx, slot, frameIdx, sx, sy)
        }
        slot.drawn = true
        touched = true
      }
      if (touched && rt.hasGlint) paintGlintPass(now)
      rt.syncLoop()
    }

    rt.redraw = (now: number, full: boolean) => {
      if (!s.mainCtx || s.width <= 0 || s.height <= 0) return
      ensureGlintBuffers()
      const targetCtx = rt.hasGlint ? s.baseCtx : s.mainCtx
      if (!targetCtx) return

      if (full) {
        targetCtx.clearRect(0, 0, s.width, s.height)
        if (rt.hasGlint && s.maskCtx) s.maskCtx.clearRect(0, 0, s.width, s.height)
        rt.nextAnimChange = Infinity
        rt.lastAnimPaint = now
        for (const slot of rt.slots) {
          let sx = slot.sx, sy = slot.sy, frameIdx = -1
          if (rt.animations && slot.timeline) {
            const sample = frameAtTime(slot.timeline, now)
            sx = sample.x
            sy = sample.y
            frameIdx = sample.index
            slot.lastFrame = sample.index
            slot.next = sample.next
            rt.nextAnimChange = Math.min(rt.nextAnimChange, sample.next)
          } else {
            slot.lastFrame = 0
            slot.next = Infinity
          }
          slot.drawn = drawSlot(targetCtx, slot, frameIdx, sx, sy)
          if (slot.drawn && rt.hasGlint && slot.hasEffect && s.maskCtx) {
            drawSlot(s.maskCtx, slot, frameIdx, sx, sy)
          }
        }
        if (rt.hasGlint) paintGlintPass(now)
        return
      }

      if (now - rt.lastAnimPaint < ANIM_CADENCE_MS) return
      const animDue = rt.animations && rt.animated.length > 0 && now >= rt.nextAnimChange
      if (!animDue && !rt.hasGlint) return
      rt.lastAnimPaint = now

      if (animDue) {
        rt.nextAnimChange = Infinity
        for (const slot of rt.animated) {
          if (now >= slot.next && slot.timeline) {
            const sample = frameAtTime(slot.timeline, now)
            if (sample.index !== slot.lastFrame || !slot.drawn) {
              const drawn = drawSlot(targetCtx, slot, sample.index, sample.x, sample.y)
              if (drawn) {
                slot.drawn = true
                slot.lastFrame = sample.index
                if (rt.hasGlint && slot.hasEffect && s.maskCtx) drawSlot(s.maskCtx, slot, sample.index, sample.x, sample.y)
              }
            }
            slot.next = sample.next
          }
          rt.nextAnimChange = Math.min(rt.nextAnimChange, slot.next)
        }
      }

      if (rt.hasGlint) paintGlintPass(now)
    }

    const tick = (now: number) => {
      rt.rafId = null
      if (document.visibilityState !== 'visible') return
      rt.redraw(now, false)
      rt.syncLoop()
    }

    rt.syncLoop = () => {
      const shouldRun = rt.animations && document.visibilityState === 'visible'
        && (rt.animated.length > 0 || rt.hasGlint) && s.width > 0 && s.height > 0
      if (shouldRun) {
        rt.rafId ??= requestAnimationFrame(tick)
      } else if (rt.rafId !== null) {
        cancelAnimationFrame(rt.rafId)
        rt.rafId = null
      }
    }

    const measureCoords = () => {
      const nodes = grid.querySelectorAll<HTMLElement>('.item-slot')
      const next: SlotCoord[] = new Array(nodes.length)
      for (let i = 0; i < nodes.length; i++) {
        next[i] = { x: nodes[i].offsetLeft + 2, y: nodes[i].offsetTop + 2 }
      }
      s.coords = next
    }

    rt.onResize = () => {
      const w = grid.clientWidth
      const h = grid.clientHeight
      if (w <= 0 || h <= 0) return
      const dpr = Math.max(1, window.devicePixelRatio || 1)
      const dprChanged = dpr !== s.dpr
      const resized = w !== s.width || h !== s.height || dprChanged || !s.mainCtx
      if (resized) {
        s.width = w
        s.height = h
        s.dpr = dpr
        canvas.style.width = `${w}px`
        canvas.style.height = `${h}px`
        s.mainCtx = sizeCanvas(canvas, w, h, dpr)
        if (!s.mainCtx) { onUnavailable?.(); return }
      }
      measureCoords()
      for (const slot of rt.slots) {
        const coord = s.coords[slot.slotIndex]
        if (coord) { slot.x = coord.x; slot.y = coord.y }
      }
      if (dprChanged) rt.prepareAnimSheet()
      rt.redraw(performance.now(), true)
      rt.syncLoop()
    }

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        rt.nextAnimChange = -Infinity
        rt.lastAnimPaint = -Infinity
        for (const slot of rt.animated) slot.next = -Infinity
      }
      rt.syncLoop()
    }

    rt.onResize()
    document.addEventListener('visibilitychange', onVisibility)
    let resizeObserver: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        const w = grid.clientWidth, h = grid.clientHeight, dpr = Math.max(1, window.devicePixelRatio || 1)
        if (w !== s.width || h !== s.height || dpr !== s.dpr) rt.onResize()
      })
      resizeObserver.observe(grid)
    }

    return () => {
      if (rt.rafId !== null) { cancelAnimationFrame(rt.rafId); rt.rafId = null }
      document.removeEventListener('visibilitychange', onVisibility)
      resizeObserver?.disconnect()
      for (const callbacks of atlasListeners.values()) callbacks.delete(onImageLoad)
      pinAtlasSet(rt.pinnedSrcs, new Set())
      rt.pinnedSrcs = new Set()
      if (s.animSheet) { s.animSheet.width = 0; s.animSheet.height = 0 }
    }
  }, [onUnavailable])

  // Fast page-flip path: zero ResizeObserver teardown, zero DOM layout reads when slot count matches!
  useBrowserLayoutEffect(() => {
    const grid = canvasRef.current?.parentElement as HTMLDivElement | null
    const s = surfaceRef.current
    const rt = runtimeRef.current
    rt.animations = animations

    if (!grid || !catalogId || !items.length) {
      pinAtlasSet(rt.pinnedSrcs, new Set())
      rt.pinnedSrcs = new Set()
      rt.slots = []
      rt.animated = []
      rt.hasGlint = false
      rt.prepareAnimSheet()
      if (s.mainCtx && s.width > 0 && s.height > 0) s.mainCtx.clearRect(0, 0, s.width, s.height)
      rt.syncLoop()
      return
    }

    // Only re-measure slot coordinates if grid size or slot count changed (e.g. last partial page or resize).
    if (!s.mainCtx || s.coords.length < items.length) {
      rt.onResize()
    }
    const coords = s.coords
    const slots: SlotEntry[] = []
    const animated: SlotEntry[] = []
    const nextPinned = new Set<string>()
    let hasGlint = false
    const count = Math.min(items.length, coords.length)
    for (let i = 0; i < count; i++) {
      const item = items[i]
      if (item.iconAtlas == null || item.iconX == null || item.iconY == null) continue
      const timeline = item.iconAnim ? spriteTimeline(item.iconAnim) : null
      const src = atlasUrl(item.iconAtlas, catalogId)
      nextPinned.add(src)
      const entry: SlotEntry = {
        slotIndex: i,
        x: coords[i].x,
        y: coords[i].y,
        src,
        sx: timeline ? timeline.frames[0][0] : item.iconX,
        sy: timeline ? timeline.frames[0][1] : item.iconY,
        timeline,
        bakedFrames: null,
        baked: false,
        hasEffect: !!item.hasEffect,
        lastFrame: -1,
        next: -Infinity,
        drawn: false,
      }
      slots.push(entry)
      if (timeline) animated.push(entry)
      if (entry.hasEffect) hasGlint = true
    }

    pinAtlasSet(rt.pinnedSrcs, nextPinned)
    rt.pinnedSrcs = nextPinned
    rt.slots = slots
    rt.animated = animated
    rt.hasGlint = hasGlint
    rt.prepareAnimSheet()
    rt.redraw(performance.now(), true)
    rt.syncLoop()
  }, [items, catalogId, animations])

  return <canvas ref={canvasRef} className="slot-grid-canvas" aria-hidden="true" />
}
