import { describe, expect, test } from 'vitest'
import type { ItemSummary, RecipeSummary } from './api/types'
import { isLayerVisible, parseStructureVoxels, resolveEntity } from './domains/helpers'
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
