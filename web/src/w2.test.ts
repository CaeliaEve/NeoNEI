import { describe, expect, test } from 'vitest'
import type { ItemSummary, RecipeSummary } from './api/types'
import {
  isLayerVisible, parseStructureVoxels, resolveEntity, structureAtlasUv, structureQuads, triangulateStructureQuad,
  unpackStructureColor, type StructureQuad,
} from './domains/helpers'
import { domainKeys, domainName, t } from './i18n'
import { defaultPlanOptions, emptyPlanChoices, fitsVoltage, hasPositiveYield, makePlanRequest, setRecipeOverride, toggleBaseItem } from './views/planner'

const summary = (id: string, key: string, name: string, kind: ItemSummary['kind'] = 'item'): ItemSummary => ({
  id, key, name, plainName: name, kind, registry: key, modId: 'fixture', locale: 'zh_CN',
  iconAtlas: 0, iconX: 64, iconY: 128, groupKey: null,
})

describe('domain entities', () => {
  test('resolves stable IDs and raw export keys independently of the response map keys', () => {
    const steel = summary('i_steel', 'fixture:steel@0', '钢')
    const water = summary('f_water', 'fluid:water', '水', 'fluid')
    const lava = summary('f_lava', 'lava', '岩浆', 'fluid')
    const entities = { alias: steel, f_water: water, f_lava: lava }
    for (const ref of ['alias', 'i_steel', 'fixture:steel@0']) expect(resolveEntity(entities, ref)).toBe(steel)
    for (const ref of ['f_water', 'fluid:water', 'water']) expect(resolveEntity(entities, ref)).toBe(water)
    expect(resolveEntity(entities, 'fluid:lava')).toBe(lava)
    expect(resolveEntity(entities, undefined)).toBeUndefined()
    expect(resolveEntity(entities, 'constructor')).toBeUndefined()
    expect(resolveEntity(entities, 'missing')).toBeUndefined()
  })

  test('prefers exact raw item keys over the fluid fallback', () => {
    const item = summary('i_water', 'water', '水桶')
    const fluid = summary('f_water', 'fluid:water', '水', 'fluid')
    expect(resolveEntity({ i_water: item, f_water: fluid }, 'water')).toBe(item)
  })
})

describe('multiblock layout', () => {
  const fixture = {
    dimensions: [5, 3, 6], controllerPos: [2, 2, 3],
    palette: ['fixture:casing@0', 'fixture:hatch@0', 'fixture:controller@0'],
    voxels: [1, 0, 2, 0, 4, 1, 2, 1, 3, 1, 4, 0, 2, 2, 3, 2],
    voxelsTruncated: false,
  }
  const q: StructureQuad['q'] = [
    0, 0, 0, 0, 0,
    1, 0, 0, 1, 0,
    1, 1, 1, 1, 1,
    0, 1, 1, 0, 1,
  ]

  test('decodes the exporter layout in x, y, z, palette order', () => {
    expect(parseStructureVoxels(fixture)).toEqual({
      dimensions: [5, 3, 6], controllerPos: [2, 2, 3], palette: fixture.palette, voxelsTruncated: false,
      voxels: [
        { x: 1, y: 0, z: 2, paletteIndex: 0 }, { x: 4, y: 1, z: 2, paletteIndex: 1 },
        { x: 3, y: 1, z: 4, paletteIndex: 0 }, { x: 2, y: 2, z: 3, paletteIndex: 2 },
      ],
    })
  })

  test('slices all layers, zero through Y inclusive, and only Y', () => {
    const { voxels } = parseStructureVoxels(fixture)
    const slice = (mode: 'all' | 'stack' | 'single', layer: number) =>
      voxels.filter(voxel => isLayerVisible(voxel.y, mode, layer)).map(voxel => voxel.y)
    expect(slice('all', 0)).toEqual([0, 1, 1, 2])
    expect(slice('stack', 1)).toEqual([0, 1, 1])
    expect(slice('single', 1)).toEqual([1, 1])
    expect(slice('single', 0)).toEqual([0])
  })

  test('keeps dimensions and controller for BOM fallback and never returns partial truncated layouts', () => {
    expect(parseStructureVoxels({ ...fixture, voxelsTruncated: true })).toMatchObject({
      dimensions: [5, 3, 6], controllerPos: [2, 2, 3], voxelsTruncated: true, voxels: [],
    })
    expect(parseStructureVoxels({ ...fixture, voxels: new Array(16_385 * 4).fill(0) })).toMatchObject({
      voxelsTruncated: true, voxels: [],
    })
    expect(parseStructureVoxels({ dimensions: [0, 0, 0], previewOk: false })).toMatchObject({
      voxelsTruncated: false, controllerPos: null, voxels: [],
    })
  })

  test('skips malformed records without shifting subsequent palette indices', () => {
    const result = parseStructureVoxels({ ...fixture, controllerPos: [9, 0, 0], palette: [null, 'fixture:valid@0'],
      voxels: [0, 0, 0, 0, 0, 0, 0, 1, 5, 0, 0, 1, 0, -1, 0, 1, 0, 1, 0.5, 1, 2, 2, 3] })
    expect(result.controllerPos).toBeNull()
    expect(result.voxels).toEqual([{ x: 0, y: 0, z: 0, paletteIndex: 1 }])
  })

  test('parses each palette model in place, including both passes and optional colors and atlas references', () => {
    const opaque: StructureQuad = { a: [0, 128, 0], p: 0, q, c: 0xff8040ff }
    const translucent: StructureQuad = { p: 1, q, vc: [0xff000080, 0x00ff0040, 0x0000ff20, 0xffffffff] }
    const layout = parseStructureVoxels({ ...fixture, models: [[opaque, { p: 2, q }, { p: 0, q: q.slice(1) }],
      null, [translucent], [opaque]] })
    expect(layout.models).toEqual([[opaque], null, [translucent]])
    expect(structureQuads(layout, 2)).toEqual([translucent])
    expect(parseStructureVoxels({ ...fixture, models: [[opaque]] }).models).toEqual([[opaque], null, null])
  })

  test('falls back to cubes for missing, null, empty and unusable models', () => {
    const legacy = parseStructureVoxels(fixture)
    const nullModels = parseStructureVoxels({ ...fixture, models: null })
    const partial = parseStructureVoxels({ ...fixture, models: [null, [], [{ p: 0, q: [...q.slice(1), NaN] }]] })
    expect(nullModels).toEqual(legacy)
    expect(partial.models).toEqual([null, [], []])
    for (const layout of [legacy, nullModels, partial]) {
      expect(layout.voxels).toEqual(legacy.voxels)
      for (const { paletteIndex } of layout.voxels) expect(structureQuads(layout, paletteIndex)).toBeNull()
    }
  })

  test('decodes unsigned RGBA into linear RGB and leaves alpha in byte order and uncorrected', () => {
    expect(unpackStructureColor(0)).toEqual([0, 0, 0, 0])
    expect(unpackStructureColor(0xffffffff)).toEqual([1, 1, 1, 1])
    const [r, g, b, alpha] = unpackStructureColor(0xff800a40)
    expect(r).toBe(1)
    expect(g).toBeCloseTo(0.2158605001, 9)
    expect(b).toBeCloseTo(0.0030352698, 9)
    expect(alpha).toBe(64 / 255)
  })

  test('maps sprite UVs from the top left to the centers of atlas edge texels', () => {
    const min = structureAtlasUv(64, 128, 0, 0)
    const max = structureAtlasUv(64, 128, 1, 1)
    expect(min).toEqual([64.5 / 2048, 128.5 / 2048])
    expect(max).toEqual([127.5 / 2048, 191.5 / 2048])
    expect(structureAtlasUv(64, 128, 0.25, 0.75)).toEqual([80.25 / 2048, 175.75 / 2048])
    const adjacent = structureAtlasUv(128, 192, 0, 0)
    expect(adjacent[0] - max[0]).toBe(1 / 2048)
    expect(adjacent[1] - max[1]).toBe(1 / 2048)
    expect(structureAtlasUv(0, 1984, -0.1, 1.1)).toEqual([0.5 / 2048, 2047.5 / 2048])
  })

  test('triangulates with a shared unit normal that follows the quad winding', () => {
    const result = triangulateStructureQuad(q)
    expect(result.indices).toEqual([0, 1, 2, 0, 2, 3])
    expect(result.normal[0]).toBe(0)
    expect(result.normal[1]).toBeCloseTo(-Math.SQRT1_2)
    expect(result.normal[2]).toBeCloseTo(Math.SQRT1_2)
    const reversed: StructureQuad['q'] = [0, 1, 1, 0, 1, 1, 1, 1, 1, 1, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]
    const { normal } = triangulateStructureQuad(reversed)
    expect(normal[1]).toBeCloseTo(Math.SQRT1_2)
    expect(normal[2]).toBeCloseTo(-Math.SQRT1_2)
    const degenerate: StructureQuad['q'] = [...q]
    degenerate.fill(0)
    expect(triangulateStructureQuad(degenerate).normal).toEqual([0, 0, 0])
  })
})

describe('production plan requests', () => {
  test('keeps recipe overrides and base material IDs independent and can undo either', () => {
    const initial = setRecipeOverride(emptyPlanChoices, 'i_steel', 'r_first')
    const chosen = setRecipeOverride(toggleBaseItem(initial, 'i_coal'), 'i_steel', 'r_second')
    const request = makePlanRequest('i_steel', 'zh_CN', { ...defaultPlanOptions, amount: 64, maxVoltageTier: 'HV' }, chosen)
    expect(request).toEqual({
      target: 'i_steel', lang: 'zh_CN', amount: 64, maxVoltageTier: 'HV', maxDepth: 6, maxNodes: 500,
      overrides: { i_steel: 'r_second' }, baseItems: ['i_coal'],
    })
    const toggled = toggleBaseItem(toggleBaseItem(chosen, 'i_steel'), 'i_coal')
    expect(setRecipeOverride(toggled, 'i_steel')).toEqual({ overrides: {}, baseItems: ['i_steel'] })
    expect(initial).toEqual({ overrides: { i_steel: 'r_first' }, baseItems: [] })
    expect(chosen.baseItems).toEqual(['i_coal'])
  })

  test('offers only in-tier recipes with a possible positive net yield', () => {
    const recipe: RecipeSummary = {
      id: 'r_mix', category: 'mixer', order: 0, adapter: 'gt5u', grid: null, properties: {}, notes: [],
      durationTicks: 20, euPerTick: 30, voltageTier: 'LV',
      inputs: [{ kind: 'item', slot: 0, choices: [{ key: 'i_steel', chance: 10000, amount: 1, consume: 'consume', match: 'exact' }] }],
      outputs: [{ key: 'i_steel', chance: 10000, amount: 1, min: 1, max: 1, slot: 0, role: 'result', kind: 'item' }],
    }
    expect(fitsVoltage(recipe, 'ULV')).toBe(false)
    expect(fitsVoltage(recipe, 'LV')).toBe(true)
    expect(fitsVoltage({ ...recipe, voltageTier: null }, 'ULV')).toBe(true)
    expect(hasPositiveYield(recipe, 'i_steel')).toBe(false)
    const alternate = { ...recipe.inputs![0].choices![0], key: 'i_other' }
    expect(hasPositiveYield({ ...recipe, inputs: [{ ...recipe.inputs![0], choices: [...recipe.inputs![0].choices!, alternate] }] }, 'i_steel')).toBe(true)
  })
})

describe('workbench language', () => {
  test('selects the requested chrome locale and interpolates variables without changing their contents', () => {
    expect(t('zh_CN', 'planner')).toBe('生产规划')
    expect(t('en_US', 'planner')).toBe('Production Planner')
    expect(t('xx_XX', 'switchRecipe', { count: 3 })).toBe('Switch Recipe (3)')
    expect(t('zh_CN', 'chooseRecipe', { name: '$& {count}' })).toBe('为 $& {count} 选择配方')
  })

  test('localizes all eleven known domains and leaves unknown IDs readable', () => {
    expect(domainKeys).toHaveLength(11)
    for (const domain of domainKeys) {
      expect(domainName(key => t('zh_CN', key), domain)).not.toBe(domainName(key => t('en_US', key), domain))
    }
    expect(domainName(key => t('zh_CN', key), 'future_domain')).toBe('future_domain')
  })
})
