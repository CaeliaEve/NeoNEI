import { describe, expect, test, vi } from 'vitest'
import { api } from './api/client'
import { adapters, type RecipeSummary } from './api/types'
import { anchorPage, computeBrowserLimit, consumeWheelStep, matchModSuggestions, parseBrowserQuery, parseModQuery, removeBrowserToken, stepNeiPage } from './components/ItemBrowser'
import { atlasStyle, formatAmount, formatChance } from './components/ItemSprite'
import { parseMcText } from './components/McText'
import { isWideRecipe, recipeLayout } from './recipes/RecipeCard'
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
    ['ingot @gregtech', { mod: 'gregtech', q: 'ingot' }],
    ['@  ingot', { q: '@ ingot' }],
    ['  ', { q: '' }],
  ]
  test.each(cases)('parses %j', (input, result) => expect(parseModQuery(input)).toEqual(result))
})

describe('item browser capacity and suggestions', () => {
  test.each([
    [0, 700, 60], [360, -1, 60], [356, 602, 135], [1300, 1300, 200],
    [90, 70, 2], [240, 142, 18], [333, 148, 24],
    [312, 388, 80], [311, 387, 63],
  ])('fits a %d × %d slot well to %d items', (width, height, limit) => {
    expect(computeBrowserLimit(width, height)).toBe(limit)
  })

  test('wraps NEI browser pages across both ends including Shift ±10 jumps', () => {
    expect(stepNeiPage(1, 50, -1)).toBe(50)
    expect(stepNeiPage(50, 50, 1)).toBe(1)
    expect(stepNeiPage(1, 50, -10)).toBe(41)
    expect(stepNeiPage(45, 50, 10)).toBe(5)
    expect(stepNeiPage(2, 3, -10)).toBe(1)
    expect(stepNeiPage(1, 1, 1)).toBe(1)
    expect(stepNeiPage(99, 10, 1)).toBe(1)
  })

  test('preserves the first visible item offset when viewport resize changes page capacity', () => {
    expect(anchorPage(1, 120, 60)).toBe(1)
    expect(anchorPage(2, 120, 60)).toBe(3)
    expect(anchorPage(3, 60, 120)).toBe(2)
    expect(anchorPage(4, 120, 96)).toBe(4)
    expect(anchorPage(3, 0, 120)).toBe(1)
  })

  test('maps rapid discrete mouse notches 1:1 with zero cooldown, handles Windows Shift+deltaX, and smooths touchpad deltas', () => {
    const wheel = { accum: 0, lastAt: -Infinity, lastTouchAt: -Infinity }
    // 5 rapid physical mouse notches arriving 15ms apart: zero dropped ticks.
    expect([0, 15, 30, 45, 60].map(t => consumeWheelStep({ deltaY: 100 }, wheel, t))).toEqual([1, 1, 1, 1, 1])
    // Windows browsers convert Shift+vertical-wheel into deltaX with deltaY=0.
    expect(consumeWheelStep({ deltaY: 0, deltaX: 100, shiftKey: true }, wheel, 75)).toBe(10)
    expect(consumeWheelStep({ deltaY: 0, deltaX: -120, shiftKey: true }, wheel, 90)).toBe(-10)
    // Line-mode wheel (Firefox) triggers immediately.
    expect(consumeWheelStep({ deltaY: -3, deltaMode: 1 }, wheel, 100)).toBe(-1)
    // Precision touchpad micro-pixels accumulate to 60px and reset on idle or direction flip.
    expect(consumeWheelStep({ deltaY: 25 }, wheel, 200)).toBe(0)
    expect(consumeWheelStep({ deltaY: 25 }, wheel, 210)).toBe(0)
    expect(consumeWheelStep({ deltaY: 20 }, wheel, 220)).toBe(1)
    // Idle gap resets leftover accumulator.
    expect(consumeWheelStep({ deltaY: 40 }, wheel, 300)).toBe(0)
    expect(consumeWheelStep({ deltaY: 30 }, wheel, 550)).toBe(0)
    expect(consumeWheelStep({ deltaY: 35 }, wheel, 560)).toBe(1)
  })

  const mods = [
    { modId: 'GTTools', items: 10, fluids: 0 }, { modId: 'BetterGT', items: 90, fluids: 50 },
    { modId: 'GregTech', items: 80, fluids: 30 }, { modId: 'GTFoods', items: 5, fluids: 10 },
  ]
  const suggest = (input: string, limit?: number) => matchModSuggestions(input, mods, limit).map(mod => mod.modId)

  test('lists popular mods on a bare trailing @ and limits the defaults to eight', () => {
    expect(suggest('steel\t@', 3)).toEqual(['BetterGT', 'GregTech', 'GTFoods'])
    expect(matchModSuggestions('@', Array.from({ length: 10 }, (_, index) => ({ modId: `mod${index}`, items: index, fluids: 0 }))))
      .toHaveLength(8)
  })

  test('prioritizes case insensitive prefixes, then ranks by combined item and fluid count', () => {
    expect(suggest('ingot @gT')).toEqual(['GTFoods', 'GTTools', 'BetterGT', 'GregTech'])
    expect(suggest('@gt', 2)).toEqual(['GTFoods', 'GTTools'])
    expect(suggest('@unlisted')).toEqual([])
    expect(mods[0].modId).toBe('GTTools')
  })

  test.each(['', ' ', '@GT ingot', '@GT ', 'word@GT'])('ignores input without a trailing @ token: %j', input => {
    expect(suggest(input)).toEqual([])
  })
})

describe('NEI browser query syntax', () => {
  test('parses filters anywhere and preserves the order of positive words', () => {
    expect(parseBrowserQuery('  steel -hot\t$FLUIDS #*steel* @GregTech molten -稀释 -42  ')).toEqual({
      q: 'steel molten', mod: 'GregTech', ore: '*steel*', kind: 'fluid', exclude: ['hot', '稀释', '42'],
    })
    expect(parseBrowserQuery('#ingot* @IC2 -impure plate $item')).toMatchObject({
      q: 'plate', mod: 'IC2', ore: 'ingot*', kind: 'item', exclude: ['impure'],
    })
    expect(parseBrowserQuery('$fluid #ingotSteel steel $ItEmS')).toMatchObject({
      q: 'steel', ore: 'ingotSteel', kind: 'item',
    })
  })

  test('uses the first mod and ore and keeps standalone markers and hyphenated words', () => {
    expect(parseBrowserQuery('anti-matter @IC2 t-shirt #ingotSteel @other #dust $other - @ # --dense -?')).toEqual({
      q: 'anti-matter t-shirt @other #dust $other - @ # --dense -?', mod: 'IC2', ore: 'ingotSteel', kind: undefined, exclude: [],
    })
  })

  test('deduplicates exclusions case-insensitively and never forwards excess as positive terms', () => {
    expect(parseBrowserQuery('-Hot -hot -2 -灰 -four -five -six -seven -eight -nine -ten anti-matter')).toMatchObject({
      q: 'anti-matter', exclude: ['Hot', '2', '灰', 'four', 'five', 'six', 'seven', 'eight'],
    })
  })

  test('removes a whole chip token, including duplicate exclusions, without affecting other filters', () => {
    const input = '  -Hot \t @IC2   anti-matter #ingot* -hot -hotter #dust '
    const afterExclude = removeBrowserToken(input, '-Hot')
    expect(afterExclude).toBe('@IC2 anti-matter #ingot* -hotter #dust')
    expect(removeBrowserToken(afterExclude, '#ingot*')).toBe('@IC2 anti-matter -hotter #dust')
    expect(removeBrowserToken('#ingot* #ingot* -cold', '#ingot*')).toBe('#ingot* -cold')
    expect(removeBrowserToken(' -hot ', '-hot')).toBe('')
  })

  test('serializes exclusions as repeatable, encoded parameters and omits empty values', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'))
    try {
      await api.items({ q: 'anti-matter', exclude: ['hot', '', '稀释&盐'], ore: '#literal*', page: 1, mod: '' })
      await api.items({ q: '', exclude: [], page: 1 })
      const requests = fetcher.mock.calls.map(([path]) => new URL(String(path), 'http://neonei.test'))
      expect(requests[0].pathname).toBe('/api/v1/items')
      expect([...requests[0].searchParams]).toEqual([
        ['q', 'anti-matter'], ['exclude', 'hot'], ['exclude', '稀释&盐'], ['ore', '#literal*'], ['page', '1'],
      ])
      expect(requests[1].search).toBe('?page=1')
    } finally {
      fetcher.mockRestore()
    }
  })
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

  test('gives Avaritia, large grids, and recipes above 12 combined slots a full row', () => {
    const normal = { adapter: 'vanilla_crafting', grid, inputs: null, outputs: null }
    expect(isWideRecipe(normal)).toBe(false)
    expect(isWideRecipe({ ...normal, adapter: 'avaritia', grid: null })).toBe(true)
    expect(isWideRecipe({ ...normal, grid: { ...grid, width: 5, height: 5 } })).toBe(true)
    const machine = { adapter: 'gt5u', grid: null, inputs: Array(9).fill({}), outputs: Array(3).fill({}) }
    expect(isWideRecipe(machine)).toBe(false)
    expect(isWideRecipe({ ...machine, outputs: Array(4).fill({}) })).toBe(true)
  })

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
    expect(new Set(adapters).size).toBe(21)
    expect(adapters).toEqual(expect.arrayContaining(['gendustry', 'vendingmachine', 'lootbags', 'amunra', 'extrautils', 'binnie', 'ic2']))
    for (const adapter of adapters.filter(id => !['avaritia', 'vanilla_crafting', 'tc4', 'botania'].includes(id))) {
      expect(layout(adapter, adapter === 'forestry' ? { grid } : {}), adapter).toBe('machine')
    }
    expect(layout('modded_unknown', { properties: null })).toBe('machine')
  })
})
