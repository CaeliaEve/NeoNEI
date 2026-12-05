import { describe, expect, test } from 'vitest'
import { adapters, type RecipeSummary } from './api/types'
import { parseModQuery } from './components/ItemBrowser'
import { atlasStyle, formatAmount, formatChance } from './components/ItemSprite'
import { parseMcText } from './components/McText'
import { recipeLayout } from './recipes/RecipeCard'
import { categoryPath, domainPath, itemPath, pageNumber, parseLocation, parseRoute, withQuery, type Route } from './routes'

describe('Minecraft text', () => {
  test('supports all sixteen legacy colors', () => {
    const text = [...'0123456789abcdef'].map(code => `§${code}${code}`).join('')
    expect(parseMcText(text).map(run => run.color)).toEqual([
      '#000000', '#0000AA', '#00AA00', '#00AAAA', '#AA0000', '#AA00AA', '#FFAA00', '#AAAAAA',
      '#555555', '#5555FF', '#55FF55', '#55FFFF', '#FF5555', '#FF55FF', '#FFFF55', '#FFFFFF',
    ])
  })
  test('combines styles and clears them on a new color or reset', () => {
    expect(parseMcText('§l§o源§n§m A§B B§r C')).toEqual([
      { text: '源', bold: true, italic: true },
      { text: ' A', bold: true, italic: true, underline: true, strike: true },
      { text: ' B', color: '#55FFFF' }, { text: ' C' },
    ])
  })
  test('preserves unknown codes and a trailing section sign', () => {
    expect(parseMcText('§kSecret§r §x §')).toEqual([{ text: 'Secret', obfuscated: true }, { text: ' §x §' }])
  })
})

describe('atlas sprites', () => {
  test('scales the 2048px sheet and pixel offsets to the displayed tile size', () => {
    const style = atlasStyle({ iconAtlas: 7, iconX: 64, iconY: 1984 }, 'test/id #2', 32)
    expect(style?.backgroundImage).toMatch(/\/assets\/atlases\/atlas-007\.png\?catalog=test%2Fid%20%232"\)$/)
    expect(style).toMatchObject({ backgroundSize: '1024px 1024px', backgroundPosition: '-32px -992px' })
    expect(atlasStyle({ iconAtlas: 0, iconX: 0, iconY: 0 }, 'new', 20)).toMatchObject({
      backgroundSize: '640px 640px', backgroundPosition: '0px 0px',
    })
  })
  test('requires both coordinates and the current snapshot', () => {
    expect(atlasStyle({ iconAtlas: 0, iconX: null, iconY: 0 }, 'old', 32)).toBeUndefined()
    expect(atlasStyle({ iconAtlas: 0, iconX: 0, iconY: 0 }, '', 32)).toBeUndefined()
  })
  test('formats fluid buckets, stack counts, and basis points', () => {
    expect(formatAmount(999, 'fluid')).toBe('999 mB')
    expect(formatAmount(1251, 'fluid')).toBe('1.251 B')
    expect(formatAmount(64, 'item')).toBe('64')
    expect(formatChance(3375)).toBe('33.75%')
    expect(formatChance(0)).toBe('0%')
  })
})

describe('@mod item queries', () => {
  const cases: [string, ReturnType<typeof parseModQuery>][] = [
    ['  @IC2\t  量子  ', { mod: 'IC2', q: '量子' }],
    ['@gregtech', { mod: 'gregtech', q: '' }],
    ['ingot @gregtech', { q: 'ingot @gregtech' }],
    ['@  ingot', { q: '@  ingot' }],
    ['  ', { q: '' }],
  ]
  test.each(cases)('parses %j', (input, result) => expect(parseModQuery(input)).toEqual(result))
})

describe('History API paths', () => {
  const cases: [string, Route][] = [
    ['/', { name: 'home' }], ['/categories', { name: 'categories' }],
    ['/ores', { name: 'ores' }], ['/ores/ore%20%C3%97', { name: 'ore', ore: 'ore ×' }],
    ['/groups', { name: 'groups' }], ['/groups/gt%3Aingot', { name: 'group', groupKey: 'gt:ingot' }],
    ['/domains', { name: 'domains' }], ['/domains/gt_materials', { name: 'domain', domain: 'gt_materials' }],
    ['/plan/', { name: 'plan' }], ['/item/%xx', { name: 'missing' }], ['/domains//id', { name: 'missing' }],
    ['/groups/a/b', { name: 'missing' }], ['/unmapped', { name: 'missing' }],
  ]
  test.each(cases)('parses %s', (path, route) => expect(parseRoute(path)).toEqual(route))

  test('encodes route segments independently of recipe filters and pagination', () => {
    expect(parseRoute(categoryPath('gt.thermal?mode'))).toEqual({ name: 'category', id: 'gt.thermal?mode' })
    expect(parseRoute(domainPath('mobs/drops', 'a/b'))).toEqual({ name: 'domainRecord', domain: 'mobs/drops', id: 'a/b' })
    const target = withQuery(itemPath('i_1', 'use'), { page: 2, voltageTier: 'LuV' })
    const { route, query } = parseLocation(new URL(target, 'https://neonei.test'))
    expect(route).toEqual({ name: 'item', id: 'i_1' })
    expect(Object.fromEntries(query)).toEqual({ direction: 'use', page: '2', voltageTier: 'LuV' })
    expect(withQuery(target, { page: null })).toBe('/item/i_1?direction=use&voltageTier=LuV')
    expect(pageNumber(query.get('page'))).toBe(2)
    expect(pageNumber('2e2')).toBe(1)
  })
})

describe('recipe layout dispatch', () => {
  const grid = { width: 3, height: 3, cells: [0, null, 1], shaped: true }
  const layout = (adapter: string, fields: Partial<Pick<RecipeSummary, 'category' | 'grid' | 'properties'>> = {}, handler?: string) =>
    recipeLayout({ adapter, category: 'handler', grid: null, properties: {}, ...fields }, handler)

  test('uses a compact grid for Avaritia, a grid for crafting and TC4 arcane, and a machine for fuel', () => {
    expect(layout('avaritia', { grid: { ...grid, width: 9, height: 9, cells: Array(81).fill(null) } })).toBe('grid')
    expect(layout('vanilla_crafting', { grid })).toBe('grid')
    expect(layout('tc4', { properties: { type: 'arcane_shapeless', aspects: { aer: 10 } } })).toBe('grid')
    expect(layout('vanilla_crafting', { properties: { type: 'fuel', burnTimeTicks: 1600 } })).toBe('machine')
  })
  test('selects altars from TC4 type, Botania mana, or a Botania handler name', () => {
    expect(layout('tc4', { properties: { type: 'infusion' } })).toBe('altar')
    expect(layout('botania', { properties: { mana: 3000 } })).toBe('altar')
    expect(layout('botania', {}, 'vazkii.botania.client.integration.nei.recipe.RecipeHandlerPetalApothecary')).toBe('altar')
    expect(layout('tc4', { properties: { type: 'crucible' } })).toBe('machine')
  })
  test('supports the remaining adapters as machines, including a Forestry machine with a grid', () => {
    for (const adapter of adapters.filter(id => !['avaritia', 'vanilla_crafting', 'tc4', 'botania'].includes(id))) {
      expect(layout(adapter, adapter === 'forestry' ? { grid } : {}), adapter).toBe('machine')
    }
    expect(layout('modded_unknown', { properties: null })).toBe('machine')
  })
})
