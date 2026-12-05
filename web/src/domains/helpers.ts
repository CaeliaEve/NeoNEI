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
export type StructureLayout = {
  dimensions: Point
  controllerPos: Point | null
  palette: (string | null)[]
  voxels: Voxel[]
  voxelsTruncated: boolean
}

const MAX_VOXELS = 16_384
const whole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
function point(value: unknown): Point | null {
  const coords = array(value)
  return coords.length === 3 && coords.every(whole) ? [coords[0], coords[1], coords[2]] : null
}

export function parseStructureVoxels(value: unknown): StructureLayout {
  const data = object(value)
  const dimensions = point(data.dimensions) ?? [0, 0, 0]
  const rawController = point(data.controllerPos)
  const within = (pos: Point) => pos.every((coordinate, axis) => coordinate < dimensions[axis])
  const controllerPos = rawController && within(rawController) ? rawController : null
  const packed = array(data.voxels)
  const voxelsTruncated = data.voxelsTruncated === true || packed.length > MAX_VOXELS * 4
  // Keep original palette indices even if an individual entry is malformed.
  const palette = array(data.palette).map(ref => string(ref).trim() ? string(ref) : null)
  const voxels: Voxel[] = []
  if (!voxelsTruncated) {
    for (let i = 0; i + 3 < packed.length; i += 4) {
      const [x, y, z, paletteIndex] = [packed[i], packed[i + 1], packed[i + 2], packed[i + 3]]
      if (whole(x) && whole(y) && whole(z) && whole(paletteIndex) && palette[paletteIndex] && within([x, y, z])) {
        voxels.push({ x, y, z, paletteIndex })
      }
    }
  }
  return { dimensions, controllerPos, palette, voxels, voxelsTruncated }
}

export function isLayerVisible(y: number, mode: LayerMode, layer: number) {
  return mode === 'all' || (mode === 'stack' ? y <= layer : y === layer)
}
