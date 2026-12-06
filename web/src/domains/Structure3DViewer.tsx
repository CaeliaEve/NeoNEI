import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { atlasUrl } from '../api/client'
import type { Entities, ItemSummary } from '../api/types'
import { McText } from '../components/McText'
import type { Translate } from '../i18n'
import { itemPath } from '../routes'
import { useCatalog, useText } from '../state'
import {
  isLayerVisible, relativeToController, resolveEntity, STRUCTURE_TILE_SIDE, structureAtlasUv, structureQuads, triangulateStructureQuad,
  unpackStructureColor, type StructureLayout, type StructureQuad, type Voxel,
} from './helpers'
import type { PreviewProps } from './StructureView'

type Display = PreviewProps['display'] & { wireframe: boolean }
type Hover = { name: string; item?: ItemSummary; voxel: Voxel; left: number; top: number }
type BlockMesh = THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshLambertMaterial>
type MaterialFlags = Pick<THREE.Material, 'opacity' | 'transparent' | 'depthWrite' | 'alphaTest'>
type Bucket = {
  key: string; name: string; item?: ItemSummary; voxels: Voxel[]; shown: Voxel[]
  meshes: BlockMesh[]
  fallbackLines?: THREE.LineSegments[]
  fallbackSprites?: THREE.Sprite[]
  fallbackTint?: string
}
type Preview = { update: (display: Display) => void; setAnimations: (on: boolean) => void; reset: () => void; dispose: () => void }
type AnimatedQuad = {
  vertexOffset: number
  localUvs: [number, number, number, number, number, number, number, number]
  frames: [number, number][]
  cum: number[]
  total: number
  currentFrame: number
}
type AnimatedGroup = { uvAttr: THREE.BufferAttribute; quads: AnimatedQuad[] }

function fallbackColor(key: string) {
  let hash = 2166136261
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619)
  return `hsl(${(hash >>> 0) % 360}, 32%, ${45 + (hash >>> 16) % 16}%)`
}

function loadAtlas(url: string) {
  return new Promise<HTMLImageElement | null>(resolve => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.onload = () => resolve(image)
    image.onerror = () => resolve(null)
    image.src = url
  })
}

function quadGeometry(quads: StructureQuad[]) {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], colors: number[] = [], indices: number[] = []
  const animatedQuads: AnimatedQuad[] = []
  let minAlpha = 1, maxAlpha = 0
  // Nudge coplanar GT overlay layers outward along their face normal so screens and hatches never Z-fight.
  const layerCounts = new Map<string, number>()
  for (const { q, a, af, at, c, vc } of quads) {
    const { indices: triangles, normal } = triangulateStructureQuad(q)
    const cx = Math.round((q[0] + q[5] + q[10] + q[15]) * 250)
    const cy = Math.round((q[1] + q[6] + q[11] + q[16]) * 250)
    const cz = Math.round((q[2] + q[7] + q[12] + q[17]) * 250)
    const nx = Math.round(normal[0] * 100), ny = Math.round(normal[1] * 100), nz = Math.round(normal[2] * 100)
    const planeKey = `${cx},${cy},${cz}:${nx},${ny},${nz}`
    const layer = layerCounts.get(planeKey) ?? 0
    layerCounts.set(planeKey, layer + 1)
    const nudge = layer * 0.0015
    const first = positions.length / 3
    const [x, y] = af?.[0] ?? [a?.[1] ?? 0, a?.[2] ?? 0]
    if (af && at) {
      let total = 0
      const cum = at.map(ms => total += ms)
      animatedQuads.push({ vertexOffset: first, localUvs: [q[3], q[4], q[8], q[9], q[13], q[14], q[18], q[19]],
        frames: af, cum, total, currentFrame: 0 })
    }
    const baseColor = unpackStructureColor(c ?? 0xffffffff)
    for (let vertex = 0; vertex < 4; vertex++) {
      const offset = vertex * 5
      positions.push(
        q[offset] - 0.5 + normal[0] * nudge,
        q[offset + 1] - 0.5 + normal[1] * nudge,
        q[offset + 2] - 0.5 + normal[2] * nudge,
      )
      normals.push(...normal)
      const u = q[offset + 3], v = q[offset + 4]
      uvs.push(...(a ? structureAtlasUv(x, y, u, v) : [u, v]))
      const color = vc ? unpackStructureColor(vc[vertex]) : baseColor
      colors.push(...color)
      minAlpha = Math.min(minAlpha, color[3])
      maxAlpha = Math.max(maxAlpha, color[3])
    }
    for (const vertex of triangles) indices.push(first + vertex)
  }
  // Three multiplies vertex alpha by material opacity. Apply a shared alpha once,
  // or keep it per vertex if quads in this batch have different opacities.
  const opacity = quads[0].p === 1 && minAlpha === maxAlpha ? minAlpha : 1
  if (opacity !== 1) for (let i = 3; i < colors.length; i += 4) colors[i] = 1
  const geometry = new THREE.BufferGeometry()
  geometry.setIndex(indices)
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4))
  return { geometry, opacity, animatedQuads }
}

function updateAnimatedQuads(groups: AnimatedGroup[], now: number) {
  let changed = false
  for (const { uvAttr, quads } of groups) {
    let dirty = false
    for (const quad of quads) {
      const phase = Number.isFinite(now) ? ((now % quad.total) + quad.total) % quad.total : 0
      let nextFrame = 0
      while (nextFrame + 1 < quad.cum.length && phase >= quad.cum[nextFrame]) nextFrame++
      if (nextFrame === quad.currentFrame) continue
      const [x, y] = quad.frames[nextFrame]
      for (let i = 0; i < 4; i++) {
        const [u, v] = structureAtlasUv(x, y, quad.localUvs[i * 2], quad.localUvs[i * 2 + 1])
        uvAttr.setXY(quad.vertexOffset + i, u, v)
      }
      quad.currentFrame = nextFrame
      dirty = true
    }
    if (dirty) {
      uvAttr.needsUpdate = true
      changed = true
    }
  }
  return changed
}

function makePreview(host: HTMLDivElement, layout: StructureLayout, entities: Entities, catalogId: string,
  onHover: (hover: Hover | null) => void, onSelect: (ref: string) => void,
  onOpen: (item: ItemSummary) => void, onFailure: () => void): Preview {
  const cleanups: (() => void)[] = []
  let disposed = false, frame: number | null = null
  const cancelFrame = () => {
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
  }
  function dispose() {
    if (disposed) return
    disposed = true
    cancelFrame()
    for (const release of cleanups.reverse()) release()
  }

  try {
    const surface = document.createElement('canvas')
    const context = surface.getContext('webgl2', { alpha: false, antialias: true })
    if (!context) throw new Error('WebGL2 unavailable')
    const loseContext = context.getExtension('WEBGL_lose_context')
    cleanups.push(() => { loseContext?.loseContext(); surface.remove() })
    const renderer = new THREE.WebGLRenderer({ canvas: surface, context, alpha: false, antialias: true })
    const canvas = renderer.domElement
    canvas.setAttribute('aria-hidden', 'true')
    cleanups.push(() => renderer.dispose())
    host.appendChild(canvas)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#26242d')
    const maxSize = Math.max(...layout.dimensions)
    const camera = new THREE.PerspectiveCamera(43, 1, 0.05, Math.max(120, maxSize * 10))
    const controls = new OrbitControls(camera, canvas)
    controls.minDistance = 0.25
    controls.maxDistance = Math.max(20, maxSize * 5)
    cleanups.push(() => controls.dispose())
    const center = new THREE.Vector3(...layout.dimensions).addScalar(-1).multiplyScalar(0.5)
    const radius = new THREE.Vector3(...layout.dimensions).length() / 2
    const sun = new THREE.DirectionalLight(0xffeddb, 1.5)
    sun.position.set(4, 8, 5)
    scene.add(sun, new THREE.HemisphereLight(0xf4efff, 0x9b8d85, 1.7))

    const animatedGroups: AnimatedGroup[] = []
    let animations = false, needsRender = false
    const syncFrame = () => {
      if (!disposed && document.visibilityState === 'visible' && (needsRender || animations)) frame ??= requestAnimationFrame(draw)
      else cancelFrame()
    }
    function draw() {
      frame = null
      if (document.visibilityState !== 'visible') return
      const changed = animations && updateAnimatedQuads(animatedGroups, performance.now())
      if (needsRender || changed) {
        needsRender = false
        try { renderer.render(scene, camera) } catch { onFailure(); return }
      }
      syncFrame()
    }
    const renderSoon = () => { needsRender = true; syncFrame() }
    const setAnimations = (on: boolean) => {
      if (!animatedGroups.length || animations === on) return
      animations = on
      if (on) syncFrame()
      else {
        cancelFrame()
        updateAnimatedQuads(animatedGroups, 0)
        renderSoon()
      }
    }
    document.addEventListener('visibilitychange', syncFrame)
    cleanups.push(() => document.removeEventListener('visibilitychange', syncFrame))
    const reset = () => {
      const halfAngle = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.min(camera.aspect, 1))
      const distance = Math.max(3, radius * 1.14 / Math.sin(halfAngle))
      const direction = new THREE.Vector3(1, 0.78, 1.25).normalize().multiplyScalar(distance)
      controls.maxDistance = Math.max(maxSize * 7, distance * 2.5)
      camera.far = controls.maxDistance + radius * 2 + 10
      camera.updateProjectionMatrix()
      camera.position.copy(center).add(direction)
      controls.target.copy(center)
      controls.update()
      renderSoon()
    }
    const resize = () => {
      const width = Math.max(1, host.clientWidth), height = Math.max(1, host.clientHeight)
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      renderSoon()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    cleanups.push(() => observer.disconnect())
    controls.addEventListener('change', renderSoon)
    cleanups.push(() => controls.removeEventListener('change', renderSoon))
    resize()
    reset()

    const cube = new THREE.BoxGeometry(1, 1, 1)
    const fallbackBox = new THREE.BoxGeometry(0.92, 0.92, 0.92)
    const fallbackEdges = new THREE.EdgesGeometry(fallbackBox)
    cleanups.push(() => { cube.dispose(); fallbackBox.dispose(); fallbackEdges.dispose() })
    const buckets: Bucket[] = []
    const byMesh = new Map<THREE.Object3D, Bucket>()
    const baseline = new Map<BlockMesh, MaterialFlags>()
    const atlasImages = new Map<number, Promise<HTMLImageElement | null>>()
    const atlasTextures = new Map<number, Promise<THREE.Texture | null>>()
    const getAtlasImage = (index: number) => {
      let pending = atlasImages.get(index)
      if (!pending) {
        pending = loadAtlas(atlasUrl(index, catalogId))
        atlasImages.set(index, pending)
      }
      return pending
    }
    const getAtlasTexture = (index: number) => {
      let pending = atlasTextures.get(index)
      if (!pending) {
        pending = getAtlasImage(index).then(image => {
          if (!image || disposed) return null
          const texture = new THREE.Texture(image)
          cleanups.push(() => texture.dispose())
          texture.flipY = false
          texture.magFilter = texture.minFilter = THREE.NearestFilter
          texture.generateMipmaps = false
          texture.colorSpace = THREE.SRGBColorSpace
          texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping
          texture.needsUpdate = true
          return texture
        }).catch(() => null)
        atlasTextures.set(index, pending)
      }
      return pending
    }
    const setMap = (material: THREE.MeshLambertMaterial, texture: THREE.Texture) => {
      material.map = texture
      material.needsUpdate = true
      renderSoon()
    }
    const addMesh = (bucket: Bucket, geometry: THREE.BufferGeometry, material: THREE.MeshLambertMaterial, renderOrder = 0) => {
      cleanups.push(() => material.dispose())
      const mesh = new THREE.InstancedMesh(geometry, material, bucket.voxels.length)
      cleanups.push(() => mesh.dispose())
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      mesh.renderOrder = renderOrder
      const { opacity, transparent, depthWrite, alphaTest } = material
      baseline.set(mesh, { opacity, transparent, depthWrite, alphaTest })
      scene.add(mesh)
      bucket.meshes.push(mesh)
      byMesh.set(mesh, bucket)
    }

    const byPalette = new Map<number, Voxel[]>()
    for (const voxel of layout.voxels) {
      const group = byPalette.get(voxel.paletteIndex)
      if (group) group.push(voxel)
      else byPalette.set(voxel.paletteIndex, [voxel])
    }
    for (const [index, voxels] of byPalette) {
      const ref = layout.palette[index]!
      const item = resolveEntity(entities, ref)
      const bucket: Bucket = { key: item?.id ?? ref, name: item?.name ?? ref, item, voxels, shown: [], meshes: [] }
      buckets.push(bucket)
      const quads = structureQuads(layout, index)
      if (quads) {
        const batches = new Map<string, StructureQuad[]>()
        for (const quad of quads) {
          const key = `${quad.p}:${quad.a?.[0] ?? ''}`
          const batch = batches.get(key)
          if (batch) batch.push(quad)
          else batches.set(key, [quad])
        }
        for (const batch of batches.values()) {
          const [{ p, a }] = batch
          const { geometry, opacity, animatedQuads } = quadGeometry(batch)
          cleanups.push(() => geometry.dispose())
          if (animatedQuads.length) {
            const uvAttr = geometry.getAttribute('uv') as THREE.BufferAttribute
            uvAttr.setUsage(THREE.DynamicDrawUsage)
            animatedGroups.push({ uvAttr, quads: animatedQuads })
          }
          const material = new THREE.MeshLambertMaterial({
            vertexColors: true,
            side: THREE.DoubleSide,
            ...(p === 1 ? { transparent: true, depthWrite: false, opacity } : { alphaTest: 0.1 }),
          })
          addMesh(bucket, geometry, material, p)
          if (a) void getAtlasTexture(a[0]).then(texture => {
            if (texture && !disposed) setMap(material, texture)
          })
        }
        continue
      }

      const tint = fallbackColor(ref)
      bucket.fallbackTint = tint
      const material = new THREE.MeshLambertMaterial({
        color: tint, transparent: true, opacity: 0.14, depthWrite: false,
      })
      addMesh(bucket, fallbackBox, material, 1)
      const lineMaterial = new THREE.LineBasicMaterial({ color: tint, transparent: true, opacity: 0.65 })
      cleanups.push(() => lineMaterial.dispose())
      bucket.fallbackLines = voxels.map(voxel => {
        const wire = new THREE.LineSegments(fallbackEdges, lineMaterial)
        wire.position.set(voxel.x, voxel.y, voxel.z)
        wire.renderOrder = 1
        scene.add(wire)
        return wire
      })
      if (item?.iconAtlas == null || item.iconX == null || item.iconY == null || item.iconX < 0 || item.iconY < 0) continue
      const { iconAtlas, iconX, iconY } = item
      const spriteMaterial = new THREE.SpriteMaterial({
        color: 0xffffff, transparent: true, opacity: 0, alphaTest: 0.08, depthWrite: false,
      })
      cleanups.push(() => spriteMaterial.dispose())
      bucket.fallbackSprites = voxels.map(voxel => {
        const sprite = new THREE.Sprite(spriteMaterial)
        sprite.position.set(voxel.x, voxel.y, voxel.z)
        sprite.scale.set(0.84, 0.84, 1)
        sprite.renderOrder = 2
        scene.add(sprite)
        return sprite
      })
      void getAtlasImage(iconAtlas).then(image => {
        const tile = STRUCTURE_TILE_SIDE
        if (!image || disposed || iconX + tile > image.naturalWidth || iconY + tile > image.naturalHeight) return
        const face = document.createElement('canvas')
        face.width = face.height = tile
        const crop = face.getContext('2d')
        if (!crop) return
        crop.imageSmoothingEnabled = false
        crop.clearRect(0, 0, tile, tile)
        crop.drawImage(image, iconX, iconY, tile, tile, 0, 0, tile, tile)
        const texture = new THREE.CanvasTexture(face)
        cleanups.push(() => texture.dispose())
        texture.magFilter = texture.minFilter = THREE.NearestFilter
        texture.generateMipmaps = false
        texture.colorSpace = THREE.SRGBColorSpace
        spriteMaterial.map = texture
        const selected = lastDisplay?.selected === bucket.key
        const dimmed = !!lastDisplay?.selected && !!lastDisplay.focusDim && !selected
        spriteMaterial.opacity = dimmed ? 0.2 : 1
        spriteMaterial.needsUpdate = true
        renderSoon()
      }).catch(() => { /* An unusable tile leaves the translucent wireframe box in place. */ })
    }

    const controller = layout.controllerPos && new THREE.LineSegments(
      new THREE.EdgesGeometry(cube),
      new THREE.LineBasicMaterial({ color: '#ffdf78', transparent: true, depthTest: false, depthWrite: false }),
    )
    if (controller && layout.controllerPos) {
      controller.position.set(...layout.controllerPos)
      controller.scale.setScalar(1.05)
      controller.renderOrder = 2
      scene.add(controller)
      cleanups.push(() => { controller.geometry.dispose(); controller.material.dispose() })
    }

    const matrix = new THREE.Matrix4()
    let lastDisplay: Display | undefined
    const update = (display: Display) => {
      const sliced = !lastDisplay || lastDisplay.mode !== display.mode || lastDisplay.layer !== display.layer
      for (const bucket of buckets) {
        const selected = bucket.key === display.selected
        const dimmed = !!display.selected && display.focusDim && !selected
        if (sliced) {
          const shown = bucket.shown = bucket.voxels.filter(voxel => isLayerVisible(voxel.y, display.mode, display.layer))
          shown.forEach((voxel, i) => {
            matrix.makeTranslation(voxel.x, voxel.y, voxel.z)
            for (const mesh of bucket.meshes) mesh.setMatrixAt(i, matrix)
          })
        }
        for (const mesh of bucket.meshes) {
          if (sliced) {
            mesh.count = bucket.shown.length
            mesh.visible = mesh.count > 0
            if (mesh.visible) {
              mesh.instanceMatrix.needsUpdate = true
              mesh.computeBoundingSphere()
            }
          }
          const material = mesh.material
          const original = baseline.get(mesh)!
          const transparent = dimmed || original.transparent
          if (material.transparent !== transparent) material.needsUpdate = true
          material.opacity = dimmed ? 0.14 : original.opacity
          material.transparent = transparent
          material.depthWrite = !dimmed && original.depthWrite
          // The cutout test also sees opacity; scale it so dim textures keep their cutout edges.
          material.alphaTest = dimmed ? original.alphaTest * 0.14 : original.alphaTest
          material.emissive.set(selected ? '#ebad40' : '#000000')
          material.emissiveIntensity = 0.65
          material.wireframe = display.wireframe
        }
        if (bucket.fallbackLines) {
          const lineMat = bucket.fallbackLines[0]?.material as THREE.LineBasicMaterial | undefined
          if (lineMat) {
            lineMat.color.set(selected ? '#ffdf78' : (bucket.fallbackTint ?? '#b8a8d0'))
            lineMat.opacity = dimmed ? 0.14 : (selected ? 0.95 : 0.65)
          }
          if (sliced) {
            bucket.fallbackLines.forEach((wire, idx) => {
              wire.visible = isLayerVisible(bucket.voxels[idx].y, display.mode, display.layer)
            })
          }
        }
        if (bucket.fallbackSprites) {
          const spriteMat = bucket.fallbackSprites[0]?.material
          if (spriteMat && spriteMat.map) {
            spriteMat.opacity = dimmed ? 0.2 : 1
          }
          if (sliced) {
            bucket.fallbackSprites.forEach((sprite, idx) => {
              sprite.visible = isLayerVisible(bucket.voxels[idx].y, display.mode, display.layer)
            })
          }
        }
      }
      lastDisplay = display
      if (controller && layout.controllerPos) controller.visible = isLayerVisible(layout.controllerPos[1], display.mode, display.layer)
      if (sliced) onHover(null)
      renderSoon()
    }

    const raycaster = new THREE.Raycaster()
    const pointer = new THREE.Vector2()
    const pick = (event: MouseEvent): Hover | null => {
      const bounds = canvas.getBoundingClientRect()
      if (!bounds.width || !bounds.height) return null
      const left = event.clientX - bounds.left, top = event.clientY - bounds.top
      if (left < 0 || top < 0 || left > bounds.width || top > bounds.height) return null
      pointer.set(left / bounds.width * 2 - 1, 1 - top / bounds.height * 2)
      camera.updateMatrixWorld()
      raycaster.setFromCamera(pointer, camera)
      const hit = raycaster.intersectObjects(buckets.flatMap(bucket => bucket.shown.length ? bucket.meshes : []), false)[0]
      if (!hit || hit.instanceId === undefined) return null
      const bucket = byMesh.get(hit.object)
      const voxel = bucket?.shown[hit.instanceId]
      return bucket && voxel ? { name: bucket.name, item: bucket.item, voxel, left, top } : null
    }
    let pressed: { id: number; x: number; y: number; moved: boolean } | undefined
    const down = (event: PointerEvent) => {
      if (event.isPrimary && event.button === 0) pressed = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
    }
    const move = (event: PointerEvent) => {
      if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 5) pressed.moved = true
      onHover(event.buttons ? null : pick(event))
    }
    const up = (event: PointerEvent) => {
      if (pressed?.id !== event.pointerId) return
      const clicked = !pressed.moved && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) <= 5
      pressed = undefined
      const hit = clicked ? pick(event) : null
      const ref = hit && layout.palette[hit.voxel.paletteIndex]
      onHover(hit)
      if (ref) onSelect(ref)
    }
    const open = (event: MouseEvent) => {
      const item = pick(event)?.item
      if (item && item.id !== item.key) onOpen(item)
    }
    const leave = () => onHover(null)
    const cancel = () => { pressed = undefined; leave() }
    const lost = (event: Event) => { event.preventDefault(); onFailure() }
    canvas.addEventListener('pointerdown', down)
    canvas.addEventListener('pointermove', move)
    canvas.addEventListener('pointerup', up)
    canvas.addEventListener('pointercancel', cancel)
    canvas.addEventListener('pointerleave', leave)
    canvas.addEventListener('dblclick', open)
    canvas.addEventListener('webglcontextlost', lost)
    cleanups.push(() => {
      canvas.removeEventListener('pointerdown', down)
      canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerup', up)
      canvas.removeEventListener('pointercancel', cancel)
      canvas.removeEventListener('pointerleave', leave)
      canvas.removeEventListener('dblclick', open)
      canvas.removeEventListener('webglcontextlost', lost)
    })
    return { update, setAnimations, reset, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}

function controllerOffset(voxel: Voxel, layout: StructureLayout, t: Translate) {
  if (!layout.controllerPos) return null
  const { dx, dy, dz, right, up, back } = relativeToController([voxel.x, voxel.y, voxel.z], layout.controllerPos, layout.controllerFacing)
  const directions = dx === 0 && dy === 0 && dz === 0 ? t('controller') : layout.controllerFacing && [
    right && t(right > 0 ? 'offsetRight' : 'offsetLeft', { count: Math.abs(right) }),
    up && t(up > 0 ? 'offsetUp' : 'offsetDown', { count: Math.abs(up) }),
    back && t(back > 0 ? 'offsetBack' : 'offsetFront', { count: Math.abs(back) }),
  ].filter(Boolean).join(' · ')
  return <><div>Δ({dx}, {dy}, {dz})</div>{directions && <div>{directions}</div>}</>
}

export default function Structure3DViewer({ layout, entities, display, tierControl, expanded, onMode, onLayer, onFocusDim,
  onExpand, onSelect, onFailure }: PreviewProps) {
  const { catalogId, lang, navigate, setHovered, animations } = useCatalog()
  const owner = useId()
  const t = useText()
  const host = useRef<HTMLDivElement>(null)
  const preview = useRef<Preview | null>(null)
  const { mode, layer, selected, focusDim } = display
  const [wireframe, setWireframe] = useState(false)
  const [hover, setHover] = useState<Hover | null>(null)
  const select = useEffectEvent(onSelect)
  const fail = useEffectEvent(onFailure)
  const open = useEffectEvent((item: ItemSummary) => navigate(itemPath(item.id)))
  useEffect(() => {
    if (!host.current) return
    const clear = () => setHovered(active => active?.owner === owner ? null : active)
    const show = (hit: Hover | null) => {
      setHover(hit)
      const item = hit?.item
      if (item && item.id !== item.key) {
        setHovered(active => active?.owner === owner && active.item === item ? active : { owner, item })
      } else clear()
    }
    try {
      const api = makePreview(host.current, layout, entities, catalogId, show, select, open, fail)
      preview.current = api
      return () => { preview.current = null; clear(); api.dispose() }
    } catch { fail() }
  }, [layout, entities, catalogId, owner, setHovered])
  useEffect(() => {
    try { preview.current?.update({ mode, layer, focusDim, wireframe, selected }) } catch { fail() }
  }, [layout, entities, catalogId, mode, layer, focusDim, wireframe, selected])
  useEffect(() => { preview.current?.setAnimations(animations) }, [layout, entities, catalogId, animations])

  const tooltip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!hover || !tooltip.current || !host.current) return
    const { offsetWidth, offsetHeight } = tooltip.current
    tooltip.current.style.left = `${Math.max(4, Math.min(hover.left + 13, host.current.clientWidth - offsetWidth - 4))}px`
    tooltip.current.style.top = `${Math.max(4, Math.min(hover.top + 13, host.current.clientHeight - offsetHeight - 4))}px`
  }, [hover, expanded, lang])
  return <>
    <div className="structure-controls">
      {tierControl}
      <label>{t('layers')} <select value={mode} onChange={event => onMode(event.target.value as Display['mode'])}>
        <option value="all">{t('allLayers')}</option><option value="stack">{t('stackLayers')}</option>
        <option value="single">{t('singleLayer')}</option>
      </select></label>
      <label>{t('yLayer')} <input type="range" min={0} max={layout.dimensions[1] - 1} step={1} value={layer}
        disabled={mode === 'all'} onChange={event => onLayer(Number(event.target.value))} /> <output>{layer}</output></label>
      <label><input type="checkbox" checked={wireframe} onChange={event => setWireframe(event.target.checked)} />{t('wireframe')}</label>
      <label><input type="checkbox" checked={focusDim} onChange={event => onFocusDim(event.target.checked)} />{t('focusDim')}</label>
      <button type="button" className="nei-button mini" onClick={() => preview.current?.reset()}>{t('resetCamera')}</button>
      <button type="button" className="nei-button mini" aria-expanded={expanded} onClick={onExpand}>
        {t(expanded ? 'exitFullscreen' : 'fullscreen')}
      </button>
    </div>
    <div className="structure-stage" role="region" aria-label={t('view3d')}>
      <div ref={host} className="structure-canvas" />
      {hover && <div ref={tooltip} className="structure-tooltip" role="tooltip">
        <strong><McText text={hover.name} /></strong><div>({hover.voxel.x}, {hover.voxel.y}, {hover.voxel.z})</div>
        {controllerOffset(hover.voxel, layout, t)}
      </div>}
    </div>
    <p className="structure-hint">{t('orbitHint')}</p>
  </>
}
