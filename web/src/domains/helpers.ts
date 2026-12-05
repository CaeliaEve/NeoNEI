import type { Entities, ItemSummary } from '../api/types'

type DataObject = Record<string, unknown>
export const object = (value: unknown): DataObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as DataObject : {}
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : []
export const string = (value: unknown): string => typeof value === 'string' ? value : ''
export const strings = (value: unknown): string[] => array(value).filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
export const numeric = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined
export const colorHex = (value: unknown): string => /^#[\da-f]{6}$/i.test(string(value)) ? string(value) : ''

const entityIndexes = new WeakMap<Entities, { ids: Map<string, ItemSummary>; keys: Map<string, ItemSummary>; fluids: Map<string, ItemSummary> }>()
export function resolveEntity(entities: Entities, ref: string | null | undefined): ItemSummary | undefined {
  if (!ref) return undefined
  let index = entityIndexes.get(entities)
  if (!index) {
    index = { ids: new Map(), keys: new Map(), fluids: new Map() }
    for (const item of Object.values(entities)) {
      index.ids.set(item.id, item)
      if (item.key) index.keys.set(item.key, item)
      if (item.kind === 'fluid' && item.key) index.fluids.set(item.key.replace(/^fluid:/, ''), item)
    }
    entityIndexes.set(entities, index)
  }
  return index.ids.get(ref) ?? index.keys.get(ref) ?? (Object.hasOwn(entities, ref) ? entities[ref] : undefined)
    ?? index.fluids.get(ref.replace(/^fluid:/, ''))
}

export type Point = [x: number, y: number, z: number]
export type Voxel = { x: number; y: number; z: number; paletteIndex: number }
export type LayerMode = 'all' | 'stack' | 'single'
type QuadVertex = [x: number, y: number, z: number, u: number, v: number]
export type StructureQuad = {
  a?: [atlas: number, x: number, y: number]
  af?: [x: number, y: number][]
  at?: number[]
  p: 0 | 1
  q: [...QuadVertex, ...QuadVertex, ...QuadVertex, ...QuadVertex]
  c?: number
  vc?: [number, number, number, number]
}
export type StructureVariant = {
  tier: number
  dimensions: Point
  totalBlocks: number
  controllerPos: Point | null
  blockCounts: { item: string; count: number }[]
  voxels: Voxel[]
}
export type StructureLayout = {
  dimensions: Point
  controllerPos: Point | null
  controllerFacing: 'NORTH' | 'SOUTH' | 'EAST' | 'WEST' | null
  maxTier: number
  channels: { name: string; min: number; max: number }[]
  variants: StructureVariant[]
  palette: (string | null)[]
  models?: (StructureQuad[] | null)[]
  voxels: Voxel[]
  voxelsTruncated: boolean
}

const MAX_VOXELS = 16_384
const ATLAS_SIDE = 2048
export const STRUCTURE_TILE_SIDE = 64
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const positive = (value: unknown): value is number => whole(value) && value > 0
const tileCoord = (value: unknown): value is number => whole(value) && value <= ATLAS_SIDE - STRUCTURE_TILE_SIDE
const packedColor = (value: unknown): value is number => whole(value) && value <= 0xffffffff
function point(value: unknown): Point | null {
  const [x, y, z, ...rest] = array(value)
  return !rest.length && whole(x) && whole(y) && whole(z) ? [x, y, z] : null
}

function parseStructureQuad(value: unknown): StructureQuad | null {
  const { a, af, at, p, q, c, vc } = object(value)
  if (p !== 0 && p !== 1) return null
  const rawVertices = array(q)
  if (rawVertices.length !== 20) return null
  const vertices = Array.from(rawVertices)
  if (!vertices.every(vertex => numeric(vertex) !== undefined)) return null
  const quad: StructureQuad = { p, q: vertices as StructureQuad['q'] }
  const atlasRef = array(a)
  const [atlas, x, y] = atlasRef
  if (atlasRef.length === 3 && whole(atlas) && tileCoord(x) && tileCoord(y)) {
    quad.a = [atlas, x, y]
    const frames = Array.from(array(af)), times = Array.from(array(at))
    if (frames.length >= 2 && frames.length === times.length
      && frames.every((frame): frame is [number, number] => Array.isArray(frame) && frame.length === 2 && tileCoord(frame[0]) && tileCoord(frame[1]))
      && times.every((ms): ms is number => typeof ms === 'number' && Number.isFinite(ms) && ms > 0)) {
      quad.af = frames
      quad.at = times
    }
  }
  if (packedColor(c)) quad.c = c
  const vertexColors = array(vc)
  const [c0, c1, c2, c3] = vertexColors
  if (vertexColors.length === 4 && packedColor(c0) && packedColor(c1) && packedColor(c2) && packedColor(c3)) quad.vc = [c0, c1, c2, c3]
  return quad
}

function parseLayout(data: DataObject, dimensions: Point, palette: StructureLayout['palette']) {
  const rawController = point(data.controllerPos)
  const within = (pos: Point) => pos.every((coordinate, axis) => coordinate < dimensions[axis])
  const controllerPos = rawController && within(rawController) ? rawController : null
  const packed = array(data.voxels)
  const voxelsTruncated = data.voxelsTruncated === true || packed.length > MAX_VOXELS * 4
  const voxels: Voxel[] = []
  if (!voxelsTruncated) {
    for (let i = 0; i + 3 < packed.length; i += 4) {
      const [x, y, z, paletteIndex] = [packed[i], packed[i + 1], packed[i + 2], packed[i + 3]]
      if (whole(x) && whole(y) && whole(z) && whole(paletteIndex) && palette[paletteIndex] && within([x, y, z])) {
        voxels.push({ x, y, z, paletteIndex })
      }
    }
  }
  return { controllerPos, voxels, voxelsTruncated }
}

function parseVariants(value: unknown, palette: StructureLayout['palette']): StructureVariant[] {
  const variants: StructureVariant[] = []
  const tiers = new Set<number>()
  for (const entry of array(value)) {
    const data = object(entry)
    const { tier, totalBlocks } = data
    const dimensions = point(data.dimensions)
    if (!positive(tier) || tiers.has(tier) || !dimensions || !whole(totalBlocks)
      || !Array.isArray(data.blockCounts) || !Array.isArray(data.voxels)) return []
    const { controllerPos, voxels, voxelsTruncated } = parseLayout(data, dimensions, palette)
    if (voxelsTruncated || voxels.length * 4 !== data.voxels.length) return []
    const blockCounts = []
    for (const row of data.blockCounts) {
      const { item, count } = object(row)
      if (typeof item !== 'string' || !item.trim() || !whole(count)) return []
      blockCounts.push({ item, count })
    }
    tiers.add(tier)
    variants.push({ tier, dimensions, totalBlocks, controllerPos, blockCounts, voxels })
  }
  return variants
}

export function parseStructureVoxels(value: unknown): StructureLayout {
  const data = object(value)
  const dimensions = point(data.dimensions) ?? [0, 0, 0]
  // Keep original palette indices even if an individual entry is malformed.
  const palette = Array.from(array(data.palette), ref => string(ref).trim() ? string(ref) : null)
  const rawModels = data.models
  const models = Array.isArray(rawModels) ? palette.map((_, index) => {
    const model = rawModels[index]
    return Array.isArray(model) ? model.map(parseStructureQuad).filter(quad => quad !== null) : null
  }) : undefined
  const facing = data.controllerFacing
  const controllerFacing = facing === 'NORTH' || facing === 'SOUTH' || facing === 'EAST' || facing === 'WEST' ? facing : null
  const channels = array(data.channels).flatMap(entry => {
    const { name, min, max } = object(entry)
    return typeof name === 'string' && name.trim() && whole(min) && whole(max) && max >= min ? [{ name, min, max }] : []
  })
  const maxTier = positive(data.maxTier) ? data.maxTier : 1
  return { dimensions, ...parseLayout(data, dimensions, palette), palette, ...(models && { models }),
    controllerFacing, maxTier, channels, variants: parseVariants(data.variants, palette) }
}

export function relativeToController(voxel: Point, controllerPos: Point | null, facing: StructureLayout['controllerFacing']) {
  const [cx, cy, cz] = controllerPos ?? [0, 0, 0]
  const dx = voxel[0] - cx, dy = voxel[1] - cy, dz = voxel[2] - cz
  let right = dx, back = dz
  // Directions are from the player's viewpoint in front of the controller.
  switch (facing) {
    case 'SOUTH': back = 0 - dz; break
    case 'NORTH': right = 0 - dx; break
    case 'EAST': right = 0 - dz; back = 0 - dx; break
    case 'WEST': right = dz; back = dx; break
  }
  return { dx, dy, dz, right, up: dy, back }
}

export function structureQuads(layout: StructureLayout, paletteIndex: number): StructureQuad[] | null {
  const quads = layout.models?.[paletteIndex]
  return quads?.length ? quads : null
}

function linearChannel(byte: number) {
  const srgb = byte / 255
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
}

export function unpackStructureColor(rgba: number): [r: number, g: number, b: number, alpha: number] {
  return [linearChannel(rgba >>> 24), linearChannel((rgba >>> 16) & 0xff), linearChannel((rgba >>> 8) & 0xff), (rgba & 0xff) / 255]
}

export function structureAtlasUv(x: number, y: number, u: number, v: number): [u: number, v: number] {
  // With flipY disabled, v = 0 is the top of both the sprite and the atlas.
  const inCell = (uv: number) => 0.5 + Math.min(1, Math.max(0, uv)) * (STRUCTURE_TILE_SIDE - 1)
  return [(x + inCell(u)) / ATLAS_SIDE, (y + inCell(v)) / ATLAS_SIDE]
}

const QUAD_TRIANGLES = [0, 1, 2, 0, 2, 3] as const
export function triangulateStructureQuad(q: StructureQuad['q']): { indices: typeof QUAD_TRIANGLES; normal: Point } {
  // The cross product of the diagonals sums the two triangle area normals.
  const ax = q[10] - q[0], ay = q[11] - q[1], az = q[12] - q[2]
  const bx = q[15] - q[5], by = q[16] - q[6], bz = q[17] - q[7]
  const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx
  const length = Math.hypot(x, y, z)
  return { indices: QUAD_TRIANGLES, normal: length ? [x / length, y / length, z / length] : [0, 0, 0] }
}

export function isLayerVisible(y: number, mode: LayerMode, layer: number) {
  return mode === 'all' || (mode === 'stack' ? y <= layer : y === layer)
}

export function countVisibleBlocks(voxels: Voxel[], palette: (string | null)[], mode: LayerMode, layer: number): Map<string, number> {
  const counts = new Map<string, number>()
  for (const { y, paletteIndex } of voxels) {
    const item = palette[paletteIndex]
    if (item && isLayerVisible(y, mode, layer)) counts.set(item, (counts.get(item) ?? 0) + 1)
  }
  return counts
}
