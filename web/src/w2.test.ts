import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, test, vi } from 'vitest'
import App, { updateWorkbenchDrawer } from './App'
import { api } from './api/client'
import {
  adapters, recipeSpecials, voltageTiers, type CategorySummary, type DomainDetail, type FlowEdge, type FlowNodeResult,
  type FlowPort, type FlowRequest, type FlowResult, type IconAnim, type ItemDetail as Item, type ItemRecipesPage,
  type ItemSummary, type RecipeSummary,
} from './api/types'
import { clearBrowserCache, ItemBrowser } from './components/ItemBrowser'
import { ItemSlot } from './components/ItemSlot'
import { ItemSprite } from './components/ItemSprite'
import { SettingsDialog } from './components/SettingsDialog'
import { SidebarLeft } from './components/SidebarLeft'
import { animFrameAt, animFrameIndexAt, playSprite, spriteTimeline } from './components/spriteAnimation'
import { changeRecipeTier, clampPageInput, ItemGrid, Pager, parseRecipeFilters, RecipeFilters, resetRecipeFilters } from './components/Ui'
import { GtSmallOres } from './domains/GtDomains'
import { TConstructMaterials } from './domains/MagicBioDomains'
import {
  countVisibleBlocks, isLayerVisible, parseStructureVoxels, relativeToController, resolveEntity, structureAtlasUv, structureQuads,
  triangulateStructureQuad, unpackStructureColor, type StructureQuad,
} from './domains/helpers'
import { computeFitViewport, projectGraph } from './flow/flowLayout'
import {
  addProject, applyBaseBusPreset, closeProject, createCluster, createEmptyProject, dissolveCluster, exportProjectJson,
  loadStudioProjects, parseImportedProject, pushHistory, redoProject, removeNodes, removeTarget, renameCluster, renameProject,
  replaceNodeRecipe, replaceProject, saveStudioProjects, setInputCap, setNodeChoice, switchProject, toggleBaseBusEntity,
  toggleClusterCollapsed, undoProject, updateNodeLimits, updateNodeMachine, upsertTarget,
} from './flow/flowStore'
import type { FlowProject, StudioStorage } from './flow/types'
import { domainKeys, domainName, t } from './i18n'
import { isWideRecipe, RecipeCard, recipeDomainLink } from './recipes/RecipeCard'
import { PropertyList } from './recipes/parts'
import { withQuery } from './routes'
import * as state from './state'
import { CatalogProvider, parseImportedBookmarks, toItemSummary } from './state'
import { CategoryIndex, CategoryView, computeTileGridCapacity, filterCategories, formatCompactCount, groupCategoriesByAdapter } from './views/CategoryView'
import { DomainIndex, DomainList, sortDomainCounts } from './views/DomainsView'
import { ItemDetail, sortItemFacets, sortItemRecipes } from './views/ItemDetail'
import { isUuidGroupKey, OreGroupIndex, oreQuickPrefixes } from './views/OreGroupView'
import { PlannerView } from './views/PlannerView'

const summary = (id: string, key: string, name: string, kind: ItemSummary['kind'] = 'item'): ItemSummary => ({
  id, key, name, plainName: name, kind, registry: key, modId: 'fixture', locale: 'zh_CN',
  iconAtlas: 0, iconX: 64, iconY: 128, groupKey: null,
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function renderWorkbench(children: ReactNode, lang = 'en_US', path = '/') {
  const url = new URL(path, 'http://neonei.test')
  url.searchParams.set('lang', lang)
  vi.stubGlobal('location', url)
  vi.stubGlobal('history', { state: null })
  const meta = {
    catalogId: 'test', defaultLocale: 'en_US', locales: ['en_US', 'zh_CN'],
    mods: [{ modId: 'GregTech', items: 1, fluids: 1 }], diagnosticCount: 0,
    environment: { mcVersion: '', javaVersion: '', modCount: 0, worldName: '', modsFingerprint: '' },
    counts: { items: 0, fluids: 0, oreGroups: 0, groups: 0, categories: 0, recipes: 0, domains: 0, locales: 0, icons: 0, diagnostics: 0 },
  }
  return renderToStaticMarkup(createElement(CatalogProvider, { catalogId: 'test', meta, children }))
}

describe('atlas effects', () => {
  const anim: IconAnim = { frames: [[64, 128], [192, 128], [0, 256]], frameTimesMs: [40, 150, 10] }
  const icon = { iconAtlas: 0, iconX: 64, iconY: 128, iconAnim: anim, hasEffect: true }
  const sprite = () => createElement(ItemSprite, { icon, catalogId: 'test' })
  const reducedMotion = (matches: boolean) => vi.stubGlobal('window', { matchMedia: () => ({ matches }) })
  const storedAnimations = (value: string | null) => vi.stubGlobal('localStorage', {
    getItem: (key: string) => key === 'neonei.animations' ? value : null,
  })

  test('uses variable frame durations, clamps short frames and wraps the cycle', () => {
    for (const [ms, frame] of [[-1, 2], [0, 0], [39, 0], [40, 1], [189, 1], [190, 2], [205, 2], [206, 0], [246, 1]]) {
      expect(animFrameAt(anim, ms)).toBe(anim.frames[frame])
    }
    expect(animFrameAt({ frames: [], frameTimesMs: [] }, 0)).toBeNull()
    expect(animFrameAt({ frames: [[0, 0]], frameTimesMs: [50] }, 100)).toBeNull()
    expect(animFrameAt({ frames: [[0, 0], [64, 0]], frameTimesMs: [50] }, 100)).toBeNull()
  })

  test('paints only changed frames and runs one clock for visible sprites', () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    const pending = new Map<number, FrameRequestCallback>()
    const observed = new Set<Element>()
    const releases: (() => void)[] = []
    let intersect: (target: Element, isIntersecting: boolean) => void = () => {}
    let nextId = 0
    vi.stubGlobal('document', doc)
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: Pick<IntersectionObserverEntry, 'target' | 'isIntersecting'>[]) => void) {
        intersect = (target, isIntersecting) => callback([{ target, isIntersecting }])
      }
      observe(target: Element) { observed.add(target) }
      unobserve(target: Element) { observed.delete(target) }
      takeRecords() { return [] }
      disconnect() { observed.clear() }
    })
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      pending.set(++nextId, callback)
      return nextId
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => pending.delete(id))
    vi.spyOn(performance, 'now').mockReturnValue(0)
    const mount = (scale: number) => {
      const element = { style: { setProperty: vi.fn(), removeProperty: vi.fn() } }
      const target = element as unknown as HTMLElement
      releases.push(playSprite(target, spriteTimeline(anim)!, scale))
      return { target, ...element.style }
    }
    const advance = (now: number) => {
      expect(pending.size).toBe(1)
      const [id, callback] = [...pending][0]
      pending.delete(id)
      callback(now)
    }
    try {
      const a = mount(0.5), b = mount(0.25)
      expect(observed.size).toBe(2)
      expect(pending.size).toBe(0)
      intersect(a.target, true)
      intersect(b.target, true)
      advance(20)
      expect(a.setProperty).toHaveBeenCalledTimes(1)
      advance(40)
      expect(a.setProperty).toHaveBeenLastCalledWith('--sprite-frame', '-96px -64px')
      expect(b.setProperty).toHaveBeenLastCalledWith('--sprite-frame', '-48px -32px')
      intersect(a.target, false)
      advance(190)
      expect(a.setProperty).toHaveBeenCalledTimes(2)
      expect(b.setProperty).toHaveBeenLastCalledWith('--sprite-frame', '0px -64px')

      doc.visibilityState = 'hidden'
      doc.dispatchEvent(new Event('visibilitychange'))
      expect(pending.size).toBe(0)
      doc.visibilityState = 'visible'
      doc.dispatchEvent(new Event('visibilitychange'))
      expect(pending.size).toBe(1)
      advance(206)
      expect(b.setProperty).toHaveBeenLastCalledWith('--sprite-frame', '-16px -32px')
      intersect(a.target, true)
      advance(246)
      expect(b.setProperty).toHaveBeenLastCalledWith('--sprite-frame', '-48px -32px')
      expect(a.setProperty).toHaveBeenCalledTimes(2)
      releases.pop()?.()
      expect(b.removeProperty).toHaveBeenCalledWith('--sprite-frame')
      expect(observed.has(b.target)).toBe(false)
      intersect(a.target, false)
      expect(pending.size).toBe(0)
    } finally {
      for (const release of releases) release()
    }
  })

  test('uses the same frame position for the atlas and the glint mask', () => {
    const animated = renderToStaticMarkup(sprite())
    expect(animated).toContain('background-position:var(--sprite-frame, -32px -64px)')
    expect(animated).toMatch(/class="sprite-glint"[^>]+mask-position:var\(--sprite-frame, -32px -64px\)/)
    expect(animated).toContain('mask-size:1024px 1024px')

    storedAnimations('false')
    const still = renderWorkbench(sprite())
    expect(still).toContain('background-position:-32px -64px')
    expect(still).toMatch(/class="sprite-glint"[^>]+mask-position:-32px -64px/)
    expect(renderToStaticMarkup(createElement(ItemSprite, { icon: { ...icon, hasEffect: false }, catalogId: 'test' })))
      .not.toContain('sprite-glint')
  })

  test('defaults to reduced motion and honors a saved boolean override', () => {
    reducedMotion(true)
    storedAnimations('"true"')
    const offView = renderWorkbench(createElement(App))
    expect(offView).toContain('aria-pressed="false" title="Toggle texture animations">✦ On</button>')
    expect(offView).toContain('aria-pressed="true" title="Toggle texture animations">Off</button>')
    storedAnimations('true')
    const onView = renderWorkbench(createElement(App))
    expect(onView).toContain('aria-pressed="true" title="Toggle texture animations">✦ On</button>')
    expect(onView).toContain('aria-pressed="false" title="Toggle texture animations">Off</button>')
  })

  test('renders batched canvas grids without per-slot DOM sprites while keeping links and missing fallbacks', () => {
    expect(animFrameIndexAt(anim, 40)).toBe(1)
    expect(animFrameIndexAt({ frames: [[0, 0]], frameTimesMs: [50] }, 0)).toBe(-1)
    const atlasItem = { ...summary('i_water', 'fluid:water', 'Water', 'fluid'), iconAnim: anim, hasEffect: true }
    const missingItem = { ...summary('i_missing', 'fixture:missing@0', 'Missing'), iconAtlas: null, iconX: null, iconY: null }
    const batched = renderWorkbench(createElement(ItemGrid, { items: [atlasItem, missingItem], byPosition: true, canvasSprites: true }))
    expect(batched).toContain('class="slot-grid slot-grid-batched"')
    expect(batched).toContain('class="slot-grid-canvas"')
    expect(batched).toContain('href="/item/i_water?direction=produce&amp;lang=en_US"')
    expect(batched).toContain('aria-label="Water"')
    expect(batched).not.toContain('class="sprite-glint"')
    expect(batched).toContain('class="sprite-pixels sprite-missing">?')

    const badges = renderToStaticMarkup(createElement(ItemSprite, { icon, catalogId: 'test', amount: 4, chance: 2500, keep: true }))
    expect(badges).toContain('class="sprite-chance sprite-chance-top sprite-chance-right"')
  })
})

describe('advanced item browser controls', () => {
  test('shows removable ore and exclude chips and locks inline mod and kind overrides inside the unified filter popover', () => {
    clearBrowserCache()
    const view = renderWorkbench(createElement(ItemBrowser), 'en_US',
      withQuery('/', { bq: 'anti-matter @gregtech #ingot* -hot $fluid', mod: 'IC2', kind: 'item' }))
    expect(view).toContain('class="browser-search-field unified-search"')
    expect(view).toContain('aria-label="Item filters"')
    expect(view).toContain('class="u-badge">2</span>')
    expect(view).toMatch(/<select id="item-browser-mod-select" aria-label="Mod" disabled="">.*<option value="GregTech" selected="">GregTech<\/option>/)
    expect(view).toMatch(/aria-label="Item kind">.*aria-pressed="true" disabled="">Fluids<\/button>/)
    expect(view).toContain('aria-label="Remove filter #ingot*"')
    expect(view).toContain('aria-label="Remove filter -hot"')
    expect(view).toContain('aria-label="Search syntax"')
    expect(view).toMatch(/class="syntax-popover" id="item-browser-syntax" hidden="">.*@mod · #ore\* · -exclude · \$fluid/)
    expect(view).not.toContain('class="browser-syntax"')
    const unknown = renderWorkbench(createElement(ItemBrowser), 'en_US', withQuery('/', { bq: '@unlisted' }))
    expect(unknown).toContain('<option value="unlisted" selected="">unlisted</option>')
    const viaFilter = renderWorkbench(createElement(ItemBrowser), 'en_US', withQuery('/', { kind: 'fluid', mod: 'GregTech', sort: 'nei' }))
    expect(viaFilter).toContain('aria-label="Remove filter Fluids"')
    expect(viaFilter).toContain('aria-label="Remove filter @GregTech"')
    expect(viaFilter).toContain('aria-label="Remove filter NEI order"')
  })

  test('places the NEI three-part wrap pager above the slot grid without bottom legend clutter', () => {
    clearBrowserCache()
    const en = renderWorkbench(createElement(ItemBrowser), 'en_US', '/')
    expect(en.indexOf('class="nei-browser-pager"')).toBeGreaterThan(-1)
    expect(en.indexOf('class="nei-browser-pager"')).toBeLessThan(en.indexOf('class="browser-slots"'))
    expect(en).toContain('class="nei-page-display"')
    expect(en).toContain('title="Previous page (Shift+click: -10, wraps)"')
    expect(en).toContain('title="Next page (Shift+click: +10, wraps)"')
    expect(en).toContain('title="Click to jump to page"')
    expect(en).not.toContain('class="browser-legend"')
    expect(en).not.toContain('class="browser-paging"')
    const zh = renderWorkbench(createElement(ItemBrowser), 'zh_CN', '/')
    expect(zh).toContain('title="上一页（Shift+点击 -10 页，支持首尾循环）"')
    expect(zh).toContain('title="点击输入页码直达"')
  })
})

describe('editable paging', () => {
  test.each([['-4', 1], ['0', 1], ['4', 4], ['5.8', 5], ['90', 9], ['', 3], ['-', 3], ['Infinity', 3]])(
    'clamps the draft %j to page %d', (draft, next) => expect(clampPageInput(draft, 3, 9)).toBe(next),
  )

  test('renders the current page, bounds, and navigation buttons in both modes', () => {
    const props = { data: { page: 3, total: 31, limit: 10 }, onPage: vi.fn() }
    const compact = renderWorkbench(createElement(Pager, { ...props, compact: true }))
    const full = renderWorkbench(createElement(Pager, props))
    expect(compact).toContain('class="pager pager-compact"')
    expect(full).toContain('class="pager"')
    expect(full).toMatch(/type="number" class="pager-input" min="1" max="4" aria-label="Page number" value="3"/)
    expect(full).toContain('<span aria-live="polite">/ 4</span>')
    const last = renderWorkbench(createElement(Pager, { ...props, data: { ...props.data, page: 4 } }))
    expect(last).toMatch(/aria-label="Next page" disabled=""/)
    expect(last).toMatch(/aria-label="Page number" value="4"/)
  })
})

describe('saved item shelves', () => {
  test('opens a legacy bookmark with a real recipe link before hydration', () => {
    const old = { id: 'i_legacy', name: 'Legacy', plainName: 'Legacy' }
    const item = toItemSummary(old)
    expect(item).toEqual({ ...old, kind: 'item', key: '', registry: '', modId: '', locale: '', groupKey: null,
      iconAtlas: null, iconX: null, iconY: null, iconAnim: undefined, hasEffect: undefined })
    expect(item.id).not.toBe(item.key)
    const view = renderWorkbench(createElement(ItemSlot, { stacks: [{ item }] }))
    expect(view).toContain('href="/item/i_legacy?direction=produce&amp;lang=en_US"')
  })

  test('renders stored atlas, glint and recipe links in the collapsed shelf and expands them in the drawer', () => {
    const anim: IconAnim = { frames: [[64, 128], [192, 128]], frameTimesMs: [40, 150] }
    const rich = { ...summary('i_steel', 'fixture:steel@0', 'Steel'), iconAnim: anim, hasEffect: true, catalogId: 'test' }
    expect(toItemSummary(rich)).toMatchObject({
      modId: 'fixture', iconAtlas: 0, iconX: 64, iconY: 128, iconAnim: anim, hasEffect: true, key: 'fixture:steel@0',
    })
    expect(toItemSummary(rich, 'new-catalog')).toMatchObject({ id: rich.id, key: rich.key, iconAtlas: null, iconAnim: undefined })
    const storage: Record<string, unknown> = { 'neonei.bookmarks': [rich], 'neonei.leftCollapsed': true, 'neonei.recent': [rich] }
    vi.stubGlobal('localStorage', { getItem: (key: string) => Object.hasOwn(storage, key) ? JSON.stringify(storage[key]) : null })
    const collapsed = renderWorkbench(createElement(SidebarLeft))
    expect(collapsed).toContain('★1')
    expect(collapsed).toContain('width:24px;height:24px')
    expect(collapsed).toContain('sprite-glint')
    expect(collapsed).toContain('href="/item/i_steel?direction=produce&amp;lang=en_US"')
    expect(collapsed).not.toContain('Recent Items')
    const drawer = renderWorkbench(createElement(SidebarLeft, { drawerOpen: true }))
    expect(drawer.match(/class="nei-button nav-button"/g)).toHaveLength(5)
    expect(drawer).toContain('width:32px;height:32px')
    expect(drawer).toContain('class="browser-slots recent-grid"')
    expect(drawer).toContain('width:28px;height:28px')
  })
})

describe('recipe workbench views', () => {
  const category = (fields: Partial<CategorySummary> = {}): CategorySummary => ({
    id: 'alloy-smelter', name: '§6Alloy Smelter', plainName: 'Alloy Smelter', handler: 'fixture.FurnaceHandler',
    adapter: 'gt5u', order: 0, locale: 'en_US', iconAtlas: null, iconX: null, iconY: null, catalysts: [], recipeCount: 30, ...fields,
  })
  const fixtureResources = (resources: Record<string, unknown>) => {
    vi.spyOn(state, 'useResource').mockImplementation(parts => ({
      data: parts ? resources[String(parts[0])] : undefined, previousData: undefined, error: undefined, loading: false, retry: vi.fn(),
    }))
  }

  test('filters by formatted name, plain name, ID or handler, and combines text with adapter', () => {
    const furnace = category({ id: 'firebox', name: 'Furnace', plainName: 'Furnace', adapter: 'vanilla_crafting' })
    const smelter = category()
    const data = [smelter, furnace]
    expect(filterCategories(data, ' §6alloy ', '')).toEqual([smelter])
    expect(filterCategories(data, 'Alloy', '')).toEqual([smelter])
    expect(filterCategories(data, 'FIREBOX', '')).toEqual([furnace])
    expect(filterCategories(data, 'furnacehandler', 'gt5u')).toEqual([smelter])
    expect(filterCategories(data, 'alloy', 'vanilla_crafting')).toEqual([])
    expect(filterCategories(data, '', 'vanilla_crafting')).toEqual([furnace])
  })

  test('shows the localized category search, available adapters, matched count, and square tile wall', () => {
    fixtureResources({
      categories: {
        categories: [
          category({ id: 'gt-hot', recipeCount: 51502, iconAtlas: 0, iconX: 0, iconY: 0 }),
          category({ id: 'firebox', name: 'Furnace', plainName: 'Furnace', adapter: 'vanilla_crafting', recipeCount: 9676 }),
          category({ id: 'empty-cat', name: 'Empty', plainName: 'Empty', adapter: 'generic_nei', recipeCount: 0 }),
        ],
      },
    })
    expect(formatCompactCount(51502)).toBe('51.5k')
    expect(formatCompactCount(1000)).toBe('1k')
    expect(formatCompactCount(42)).toBe('42')
    const grouped = groupCategoriesByAdapter([
      category({ id: 'b', adapter: 'gt5u', recipeCount: 10, order: 1 }),
      category({ id: 'a', adapter: 'gt5u', recipeCount: 100, order: 2 }),
      category({ id: 'v', adapter: 'vanilla_crafting', recipeCount: 5, order: 0 }),
    ])
    expect(grouped.map(s => s.id)).toEqual(['gt5u', 'vanilla'])
    expect(grouped[0].items.map(c => c.id)).toEqual(['a', 'b'])

    expect(computeTileGridCapacity(920, 560)).toEqual({ cols: 8, rows: 5, pageSize: 40 })
    expect(computeTileGridCapacity(810, 640)).toEqual({ cols: 7, rows: 6, pageSize: 42 })
    expect(computeTileGridCapacity(420, 0)).toEqual({ cols: 4, rows: 5, pageSize: 20 })

    const view = renderWorkbench(createElement(CategoryIndex), 'zh_CN', '/categories')
    expect(view).toContain('placeholder="筛选配方分类…"')
    expect(view).toContain('<option>generic_nei</option><option>gt5u</option><option>vanilla_crafting</option>')
    expect(view).toContain('共 3 个，匹配 2 个')
    expect(view).toContain('class="cat-group-bar"')
    expect(view).toContain('class="tile-wall paged-wall"')
    expect(view).toContain('class="block-tile"')
    expect(view).toContain('class="paged-index-foot"')
    expect(view).toContain('51.5k')
    expect(view).toContain('9.7k')
    expect(view).not.toContain('Empty')
  })

  test('renders Ore Dictionary and NEI Groups as M1 master-detail split panes without raw UUID noise', () => {
    const steel = summary('i_steel', 'fixture:steel@0', 'Steel Ingot')
    const uuid = '2480f54e-8f27-3a04-a0b6-cf6a6af4c4cf'
    expect(isUuidGroupKey(uuid)).toBe(true)
    expect(isUuidGroupKey('stained-glass')).toBe(false)
    expect(oreQuickPrefixes).toContain('ingot')

    fixtureResources({
      ores: { page: 1, limit: 50, total: 2, ores: [{ ore: 'ingotSteel', count: 6 }, { ore: 'dustCoal', count: 3 }] },
      'ores-preview': { page: 1, limit: 60, total: 1, ore: 'ingotSteel', items: [steel] },
      groups: {
        page: 1, limit: 50, total: 1,
        groups: [{ key: uuid, memberCount: 16, representative: steel }],
      },
      'groups-preview': {
        page: 1, limit: 60, total: 1, group: { key: uuid, memberCount: 16, representative: steel }, items: [steel],
      },
    })

    const oresView = renderWorkbench(createElement(OreGroupIndex, { mode: 'ores' }), 'zh_CN', '/ores')
    expect(oresView).toContain('class="m1-split"')
    expect(oresView).toContain('ingotSteel')
    expect(oresView).toContain('物品栏筛选 #ingotSteel')
    expect(oresView).toContain('href="/item/i_steel?direction=produce&amp;lang=zh_CN"')

    const groupsView = renderWorkbench(createElement(OreGroupIndex, { mode: 'groups' }), 'zh_CN', '/groups')
    expect(groupsView).toContain('class="m1-split"')
    expect(groupsView).toContain('Steel Ingot')
    expect(groupsView).not.toContain(`>${uuid}<`)
  })

  test('renders Domain Index directly with top mini-dom-bar, square block tiles, and visual fallbacks', () => {
    const sorted = sortDomainCounts([
      { domain: 'mobs_drops', count: 402, iconAtlas: null, iconX: null, iconY: null },
      { domain: 'structures', count: 349, iconAtlas: 0, iconX: 0, iconY: 0 },
      { domain: 'gt_materials', count: 1317, iconAtlas: 0, iconX: 64, iconY: 0 },
    ])
    expect(sorted.map(d => d.domain)).toEqual(['structures', 'gt_materials', 'mobs_drops'])

    fixtureResources({
      domains: { domains: sorted },
      domain: {
        domain: 'structures', page: 1, limit: 60, total: 3,
        records: [
          { domain: 'structures', id: 'ebf', name: 'Electric Blast Furnace', plainName: 'Electric Blast Furnace', locale: 'zh_CN', iconAtlas: 0, iconX: 64, iconY: 64 },
          { domain: 'structures', id: 'tinted', name: 'Tinted Material', plainName: 'Tinted Material', locale: 'zh_CN', iconAtlas: null, iconX: null, iconY: null, color: '#ff5500' },
          { domain: 'structures', id: 'fallback', name: 'Fallback Entry', plainName: 'Fallback Entry', locale: 'zh_CN', iconAtlas: null, iconX: null, iconY: null },
        ],
      },
    })

    const indexView = renderWorkbench(createElement(DomainIndex), 'zh_CN', '/domains')
    expect(indexView).toContain('class="mini-dom-bar"')
    expect(indexView).toContain('class="mini-dom-tile selected"')
    expect(indexView).toContain('1.3k')
    expect(indexView).toContain('class="tile-wall paged-wall"')
    expect(indexView).toContain('class="paged-index-foot"')
    expect(indexView).toContain('Electric Blast Furnace')
    expect(indexView).toContain('background-color:#ff5500')
    expect(indexView).toContain('Fallback Entry')

    const explicitView = renderWorkbench(createElement(DomainList, { domain: 'gt_materials' }), 'zh_CN', '/domains/gt_materials')
    expect(explicitView).toContain('class="mini-dom-tile selected" aria-current="page" title="格雷科技材料 · 1,317" href="/domains/gt_materials?lang=zh_CN"')
  })

  const item: Item = {
    ...summary('i_steel', 'fixture:steel@0', 'Steel'), recipeSummary: { produceCount: 2, useCount: 17 },
    meta: 0, nbt: null, neiOrder: 0, stackLimit: 64, durability: 0, temperature: 0, isGas: false, viscosity: 0, luminosity: 0, density: 0,
    tooltip: ['Secret Lore'], ores: ['ingotSteel', 'steelAny', 'steelAlt', 'hiddenOre'], domains: [], groupKey: 'steel-group',
  }
  const catalystItems = Array.from({ length: 14 }, (_, index) => summary(`i_machine${index}`, `fixture:machine@${index}`, `Machine ${index + 1}`))
  const selected = category({ catalysts: catalystItems.map(catalyst => catalyst.id) })
  const list: ItemRecipesPage = {
    page: 1, limit: 12, total: 30, categories: [selected, ...Array.from({ length: 6 }, (_, index) => category({ id: `cat${index}` }))],
    entities: Object.fromEntries(catalystItems.map(catalyst => [catalyst.id, catalyst])),
    recipes: ['r_one', 'r_two'].map((id, order) => ({ id, order, category: selected.id, adapter: 'gt5u', grid: null, properties: {},
      notes: [], durationTicks: 20, euPerTick: 30, voltageTier: 'LV', inputs: null, outputs: null })),
  }

  test('starts metadata collapsed with three preview chips, a remainder, and the category jump', () => {
    fixtureResources({ item, 'item recipes': list })
    const view = renderWorkbench(createElement(ItemDetail, { id: item.id }), 'en_US', `/item/${item.id}`)
    expect(view).toMatch(/aria-expanded="false"[^>]*>▸ Expand details \(Lore: 1 · Ores: 4 · Domains: 0\)/)
    expect(view.match(/class="text-chip"/g)).toHaveLength(3)
    expect(view).toContain('class="entry-count">+2')
    expect(view).not.toMatch(/Secret Lore|hiddenOre/)
    expect(view).toContain('aria-label="All 7 categories…"')
    expect(view).toContain('Stack limit: 64')
  })

  test('shares one strip for a selected category and caps individual cards on the all-categories view', () => {
    fixtureResources({ item, 'item recipes': list, 'category recipes': { ...list, category: selected } })
    const all = renderWorkbench(createElement(ItemDetail, { id: item.id }), 'en_US', `/item/${item.id}`)
    expect(all.match(/class="recipe-catalysts catalyst-banner"/g)).toHaveLength(2)
    expect(all.match(/aria-label="Show 8 more catalysts"/g)).toHaveLength(2)
    expect(all).not.toContain('aria-label="Machine 7"')
    const filtered = renderWorkbench(createElement(ItemDetail, { id: item.id }), 'en_US', `/item/${item.id}?category=${selected.id}`)
    const detail = renderWorkbench(createElement(CategoryView, { id: selected.id }), 'en_US', `/category/${selected.id}`)
    for (const view of [filtered, detail]) {
      expect(view.match(/class="recipe-catalysts catalyst-banner"/g)).toHaveLength(1)
      expect(view).toContain('aria-label="Show 2 more catalysts"')
      expect(view).toContain('aria-label="Machine 12"')
      expect(view).not.toContain('aria-label="Machine 13"')
      expect(view.indexOf('recipe-catalysts catalyst-banner')).toBeLessThan(view.indexOf('class="recipe-list-wrap"'))
      expect(view).toContain('class="recipe-list two-col"')
      expect(view).toContain('class="pager pager-compact"')
    }
  })
})

describe('recipe filter URLs', () => {
  const filters = (query: string) => parseRecipeFilters(new URLSearchParams(query))

  test('preserves legacy exact tiers and prefers explicit modern bounds', () => {
    expect(filters('voltageTier=HV&minVoltageTier=&maxVoltageTier=')).toMatchObject({
      voltageTier: 'HV', minVoltageTier: '', maxVoltageTier: '',
    })
    expect(filters('voltageTier=HV&maxVoltageTier=LuV')).toMatchObject({
      voltageTier: '', minVoltageTier: '', maxVoltageTier: 'LuV',
    })
    expect(filters('minVoltageTier=LuV&maxVoltageTier=IV')).toMatchObject({ minVoltageTier: 'LuV', maxVoltageTier: 'LuV' })
    expect(filters('voltageTier=hv&minVoltageTier=nope&maxVoltageTier=LUV')).toMatchObject({
      voltageTier: '', minVoltageTier: '', maxVoltageTier: '',
    })
  })

  test('editing either tier clamps to the edited tier and clears the legacy key, category, and page', () => {
    const original = '/item/i_steel?direction=use&minVoltageTier=MV&maxVoltageTier=HV&voltageTier=EV&category=mixer&page=3'
    const range = parseRecipeFilters(new URL(original, 'http://neonei.test').searchParams)
    expect(withQuery(original, changeRecipeTier(range, 'minVoltageTier', 'LuV')))
      .toBe('/item/i_steel?direction=use&minVoltageTier=LuV&maxVoltageTier=LuV')
    expect(withQuery(original, changeRecipeTier(range, 'maxVoltageTier', 'LV')))
      .toBe('/item/i_steel?direction=use&minVoltageTier=LV&maxVoltageTier=LV')
    expect(withQuery('/category/mixer?voltageTier=HV', changeRecipeTier(filters('voltageTier=HV'), 'minVoltageTier', '')))
      .toBe('/category/mixer?maxVoltageTier=HV')
  })

  test.each(['0', '7', '024', '255'])('accepts integer circuit %s', circuit => {
    expect(filters(`circuit=${circuit}`).circuit).toBe(Number(circuit))
  })

  test.each(['', '256', '-1', '2.5', '1e2', '7x', ' 8', '0x10'])('ignores invalid circuit %j', circuit => {
    expect(filters(`circuit=${encodeURIComponent(circuit)}`).circuit).toBeUndefined()
  })

  test('accepts every special value and ignores unknown special values or malformed adapters', () => {
    for (const special of recipeSpecials) expect(filters(`special=${special}`).special).toBe(special)
    for (const adapter of adapters) expect(filters(`adapter=${adapter}`).adapter).toBe(adapter)
    expect(filters('special=unknown&adapter=not+an+id')).toMatchObject({ special: '', adapter: '' })
  })

  test('resets all recipe filters and pagination while keeping direction and item browser state', () => {
    const path = withQuery('/item/i_steel', {
      adapter: 'gt5u', voltageTier: 'HV', minVoltageTier: 'LV', maxVoltageTier: 'EV', circuit: 0, special: 'real',
      category: 'mixer', page: 3, direction: 'use', bq: '#ingot*', lang: 'zh_CN',
    })
    expect(withQuery(path, resetRecipeFilters)).toBe(withQuery('/item/i_steel', { direction: 'use', bq: '#ingot*', lang: 'zh_CN' }))
  })

  test('renders localized controls, the legacy tier in both selects, and reset only for filters', () => {
    const en = renderWorkbench(createElement(RecipeFilters), 'en_US', '/item/i_steel?voltageTier=HV&circuit=0&special=coil')
    for (const adapter of adapters) expect(en).toContain(`<option>${adapter}</option>`)
    for (const tier of voltageTiers.filter(tier => tier !== 'HV')) expect(en).toContain(`<option>${tier}</option>`)
    expect(en.match(/<option selected="">HV<\/option>/g)).toHaveLength(2)
    expect(en).toContain('type="number" min="0" max="255" step="1" placeholder="0–24" value="0"')
    expect(en).toContain('<option value="coil" selected="">Heating Coil</option>')
    for (const label of ['Cleanroom', 'Low Gravity', 'Fusion', 'Real Only', 'Display Only', 'Reset']) expect(en).toContain(label)
    const zh = renderWorkbench(createElement(RecipeFilters), 'zh_CN', '/item/i_steel?category=mixer')
    for (const label of ['最低电压', '最高电压', '洁净室', '低重力', '线圈温度', '聚变', '仅真实', '展示', '清空筛选']) {
      expect(zh).toContain(label)
    }
    expect(renderWorkbench(createElement(RecipeFilters), 'en_US', '/category/mixer?page=3')).not.toContain('Reset')
  })

  test('sends the validated filters to both recipe endpoints, including circuit zero', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}'))
    try {
      const active = filters('adapter=gt5u&minVoltageTier=LV&maxVoltageTier=HV&circuit=0&special=real')
      await api.itemRecipes('i_steel', { ...active, direction: 'use', category: 'mixer' })
      await api.categoryRecipes('mixer', active)
      await api.itemRecipes('i_steel', filters('voltageTier=HV&circuit=999&special=unknown'))
      const [item, category, legacy] = fetcher.mock.calls.map(([path]) => new URL(String(path), 'http://neonei.test'))
      const common = { adapter: 'gt5u', minVoltageTier: 'LV', maxVoltageTier: 'HV', circuit: '0', special: 'real' }
      expect(item.pathname).toBe('/api/v1/items/i_steel/recipes')
      expect(Object.fromEntries(item.searchParams)).toEqual({ ...common, direction: 'use', category: 'mixer' })
      expect(category.pathname).toBe('/api/v1/categories/mixer/recipes')
      expect(Object.fromEntries(category.searchParams)).toEqual(common)
      expect(Object.fromEntries(legacy.searchParams)).toEqual({ voltageTier: 'HV' })
    } finally {
      fetcher.mockRestore()
    }
  })
})

describe('narrow workbench drawers', () => {
  const home = { path: '/', narrow: true }

  test('toggles either drawer, keeps only one open, and closes at desktop widths', () => {
    const nav = updateWorkbenchDrawer(null, { ...home, toggle: 'navigation-drawer' })
    expect(nav?.id).toBe('navigation-drawer')
    expect(updateWorkbenchDrawer(nav, { ...home, toggle: 'navigation-drawer' })).toBeNull()
    const items = updateWorkbenchDrawer(nav, { ...home, toggle: 'items-drawer', focusSearch: true })
    expect(items).toMatchObject({ id: 'items-drawer', focusSearch: true })
    expect(updateWorkbenchDrawer(items, { ...home, narrow: false })).toBeNull()
    expect(updateWorkbenchDrawer(null, { ...home, narrow: false, toggle: 'items-drawer' })).toBeNull()
  })

  test('keeps the drawer open on the current view and closes when navigating to an item or sidebar route', () => {
    const items = updateWorkbenchDrawer(null, { ...home, toggle: 'items-drawer' })
    expect(updateWorkbenchDrawer(items, home)).toBe(items)
    expect(updateWorkbenchDrawer(items, { ...home, path: '/item/i_steel?produce' })).toBeNull()
    const nav = updateWorkbenchDrawer(null, { ...home, toggle: 'navigation-drawer' })
    expect(updateWorkbenchDrawer(nav, { ...home, path: '/plan' })).toBeNull()
  })

  test('connects mobile controls to the existing navigation and item browser panels', () => {
    const view = renderWorkbench(createElement(App))
    expect(view).not.toContain('class="topbar"')
    expect(view).toContain('class="creative-tab-bar"')
    expect(view).toContain('aria-controls="navigation-drawer" aria-expanded="false">☰ Menu</button>')
    expect(view).toContain('aria-controls="items-drawer" aria-expanded="false">▦ Items</button>')
    expect(view).toContain('id="navigation-drawer" class="nei-panel sidebar"')
    expect(view).toContain('id="items-drawer" class="nei-panel item-browser"')
    expect(view).toContain('id="nei-settings" class="nei-panel settings-dialog"')
    expect(view).not.toContain('drawer-backdrop')
  })
})

describe('creative tabs and NEI settings', () => {
  test('validates and deduplicates imported bookmark payloads in both array and object formats', () => {
    const raw = {
      bookmarks: [
        { id: 'i_1', name: '§6Iron', plainName: 'Iron', kind: 'item', modId: 'minecraft', iconAtlas: 0, iconX: 64, iconY: 0 },
        { id: 'i_1', name: 'Duplicate', plainName: 'Duplicate' },
        { id: 'f_2', name: 'Water', kind: 'fluid' },
        { id: '', name: 'EmptyId' },
        { id: 'i_noname' },
        null,
      ],
    }
    expect(parseImportedBookmarks(raw)).toEqual([
      {
        id: 'i_1', name: '§6Iron', plainName: 'Iron', kind: 'item', key: undefined, registry: undefined,
        modId: 'minecraft', iconAtlas: 0, iconX: 64, iconY: 0, hasEffect: undefined, catalogId: undefined, locale: undefined,
      },
      {
        id: 'f_2', name: 'Water', plainName: 'Water', kind: 'fluid', key: undefined, registry: undefined,
        modId: undefined, iconAtlas: null, iconX: null, iconY: null, hasEffect: undefined, catalogId: undefined, locale: undefined,
      },
    ])
    expect(parseImportedBookmarks([{ id: 'i_3', plainName: 'Tin' }])).toHaveLength(1)
    expect(parseImportedBookmarks({ invalid: true })).toBeNull()
    expect(parseImportedBookmarks('nope')).toBeNull()
  })

  test('renders the fused creative tab active state and localized three-section settings dialog', () => {
    const app = renderWorkbench(createElement(App), 'en_US', '/categories')
    expect(app).toMatch(/aria-current="page"[^>]*class="creative-tab"/)
    expect(app).toContain('class="sidebar-footer"')
    expect(app).toContain('NEI Options')

    const sidebarZh = renderWorkbench(createElement(SidebarLeft), 'zh_CN', '/categories')
    expect(sidebarZh).toContain('NEI 选项')
    expect(sidebarZh).toContain('class="wordmark sidebar-brand"')

    const storage: Record<string, unknown> = { 'neonei.invertWheel': true, 'neonei.showStatusBar': true }
    vi.stubGlobal('localStorage', { getItem: (key: string) => Object.hasOwn(storage, key) ? JSON.stringify(storage[key]) : null })
    const dialogZh = renderWorkbench(createElement(SettingsDialog, {
      dark: true, setDark: vi.fn(), catalogId: 'snap-2026', offline: false, ready: true,
    }), 'zh_CN')
    for (const label of ['工作台设置', '显示与外观', '交互与操作习惯', '本地数据与图鉴信息', '导出书签 JSON', '导入书签', '恢复默认']) {
      expect(dialogZh).toContain(label)
    }
    expect(dialogZh).toContain('aria-pressed="true">反转</button>')
    expect(dialogZh).toContain('aria-pressed="true">常驻显示</button>')
    expect(dialogZh).toContain('snap-2026')
  })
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

  test('decodes the legacy layout in x, y, z, palette order and defaults absent builder fields', () => {
    expect(parseStructureVoxels(fixture)).toEqual({
      dimensions: [5, 3, 6], controllerPos: [2, 2, 3], palette: fixture.palette, voxelsTruncated: false,
      controllerFacing: null, maxTier: 1, channels: [], variants: [],
      voxels: [
        { x: 1, y: 0, z: 2, paletteIndex: 0 }, { x: 4, y: 1, z: 2, paletteIndex: 1 },
        { x: 3, y: 1, z: 4, paletteIndex: 0 }, { x: 2, y: 2, z: 3, paletteIndex: 2 },
      ],
    })
  })

  const variants = [
    { tier: 1, dimensions: [5, 3, 6], totalBlocks: 4, controllerPos: [2, 2, 3], voxels: fixture.voxels,
      blockCounts: [{ item: fixture.palette[0], count: 2 }, { item: fixture.palette[1], count: 1 }] },
    { tier: 4, dimensions: [2, 1, 1], totalBlocks: 2, voxels: [0, 0, 0, 2, 1, 0, 0, 1],
      blockCounts: [{ item: fixture.palette[1], count: 1 }, { item: fixture.palette[2], count: 1 }] },
  ]

  test('keeps tier-specific layout and BOM data indexed into shared palette and models', () => {
    const channels = [{ name: 'coil', min: 1, max: 14 }, { name: 'glass', min: 1, max: 61 }]
    const models = [null, [{ p: 0, q }], null]
    const result = parseStructureVoxels({ ...fixture, variants, channels, maxTier: 14, controllerFacing: 'SOUTH', models })
    expect(result).toMatchObject({ controllerFacing: 'SOUTH', maxTier: 14, channels, models, palette: fixture.palette })
    expect(result.variants).toEqual([
      { ...variants[0], voxels: result.voxels },
      { ...variants[1], controllerPos: null, voxels: [
        { x: 0, y: 0, z: 0, paletteIndex: 2 }, { x: 1, y: 0, z: 0, paletteIndex: 1 },
      ] },
    ])
    expect(result.palette[result.variants[1].voxels[1].paletteIndex]).toBe(fixture.palette[1])
    expect(structureQuads(result, result.variants[1].voxels[1].paletteIndex)).toEqual(models[1])
  })

  test('falls back to the base layout when any tier is invalid and ignores malformed metadata', () => {
    const base = parseStructureVoxels(fixture)
    const broken = [null, {}, [variants[0], { ...variants[1], tier: 1 }],
      [variants[0], { ...variants[1], voxels: [2, 0, 0, 1] }], [{ ...variants[0], voxels: [0, 0, 0] }],
      [{ ...variants[0], blockCounts: [{ item: 'bad', count: -1 }] }]]
    for (const value of broken) expect(parseStructureVoxels({ ...fixture, variants: value })).toEqual(base)
    expect(parseStructureVoxels({ ...fixture, controllerFacing: 'UP', maxTier: 0, channels: [
      { name: 'coil', min: 5, max: 2 }, { name: '', min: 1, max: 2 }, { name: 'glass', min: 0, max: 61 },
    ] })).toMatchObject({ controllerFacing: null, maxTier: 1, channels: [{ name: 'glass', min: 0, max: 61 }] })
  })

  test.each([
    ['SOUTH', 3, -5], ['NORTH', -3, 5], ['EAST', -5, -3], ['WEST', 5, 3],
  ] as const)('calculates player-relative offsets for %s', (facing, right, back) => {
    expect(relativeToController([5, 1, 8], [2, 3, 3], facing)).toEqual({ dx: 3, dy: -2, dz: 5, right, up: -2, back })
    expect(relativeToController([2, 3, 3], [2, 3, 3], facing)).toEqual({ dx: 0, dy: 0, dz: 0, right: 0, up: 0, back: 0 })
  })

  test('preserves raw offsets without a facing and uses the origin without a controller', () => {
    expect(relativeToController([1, 2, 3], [2, 1, 1], null)).toEqual({ dx: -1, dy: 1, dz: 2, right: -1, up: 1, back: 2 })
    expect(relativeToController([1, 2, 3], null, 'NORTH')).toEqual({ dx: 1, dy: 2, dz: 3, right: -1, up: 2, back: 3 })
  })

  test('counts visible item refs across all modes, combining duplicate palette refs and skipping absent ones', () => {
    const { voxels, palette } = parseStructureVoxels(fixture)
    palette.push(palette[0], null)
    voxels.push({ x: 2, y: 1, z: 5, paletteIndex: 3 }, { x: 3, y: 1, z: 5, paletteIndex: 4 },
      { x: 4, y: 1, z: 5, paletteIndex: 99 })
    const [casing, hatch, controller] = fixture.palette
    expect(countVisibleBlocks(voxels, palette, 'all', 0)).toEqual(new Map([[casing, 3], [hatch, 1], [controller, 1]]))
    expect(countVisibleBlocks(voxels, palette, 'stack', 1)).toEqual(new Map([[casing, 3], [hatch, 1]]))
    expect(countVisibleBlocks(voxels, palette, 'single', 1)).toEqual(new Map([[casing, 2], [hatch, 1]]))
    expect(countVisibleBlocks(voxels, palette, 'single', 3).size).toBe(0)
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

  test('keeps animation frames only with a valid atlas tile and matching positive durations', () => {
    const base: StructureQuad = { a: [1, 64, 128], p: 0, q }
    const animation = { af: [[64, 128], [1984, 0]], at: [25, 75] }
    const invalid = [
      { af: [[64, 128]], at: [25] }, { af: [[64, 128], [1985, 0]] }, { af: [[64, 128], [0, -1]] },
      { af: [[64, 128], [1.25, 0]] }, { af: [[64, 128], [0, 0, 0]] }, { at: [25] }, { at: [25, 0] },
      { at: [25, -1] }, { at: [25, Infinity] }, { af: undefined }, { at: undefined },
    ]
    const layout = parseStructureVoxels({ ...fixture, models: [[{ ...base, ...animation },
      ...invalid.map(value => ({ ...base, ...animation, ...value })), { ...base, ...animation, a: undefined }]] })
    expect(layout.models?.[0]).toEqual([{ ...base, ...animation }, ...invalid.map(() => base), { p: 0, q }])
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

describe('small ores and Tinkers materials', () => {
  const ore = summary('i_ore', 'fixture:ore@0', 'Tin Ore')
  const dust = summary('i_dust', 'fixture:dust@0', 'Tin Dust')
  const gem = summary('i_gem', 'fixture:gem@0', 'Tin Gem')
  const entities = { i_ore: ore, i_dust: dust, i_gem: gem }
  const record = (domain: string, data: DomainDetail['data']): DomainDetail => ({
    domain, id: 'Tin', name: 'Tin', plainName: 'Tin', locale: 'en_US', tooltip: null, searchText: '', data, linkedItems: [], entities,
    iconAtlas: null, iconX: null, iconY: null,
  })

  test('renders small ore generation facts, per-dimension heights, and item and material links', () => {
    const view = renderWorkbench(createElement(GtSmallOres, { record: record('gt_small_ores', {
      minY: 5, maxY: 55, amount: 6, density: 2, weight: 145, biome: 'Forest', enabled: true, generatesBigOre: false,
      dimensions: [{ id: 'Overworld', minY: 10, maxY: 40 }, { id: 'Moon', minY: 20, maxY: 60 }],
      material: { id: 'Tin', name: 'Tin', ore: ore.key, dust: dust.key, gem: gem.key },
    }) }), 'zh_CN')
    for (const text of ['5 – 55', '10 – 40', '20 – 60', 'Overworld', 'Moon', 'Forest', '已启用', '生成大型矿石', 'Tin Dust', 'Tin Gem']) {
      expect(view).toContain(text)
    }
    expect(view).toMatch(/<dt>生成大型矿石<\/dt><dd>否<\/dd>/)
    expect(view).toContain('href="/domains/gt_materials/Tin?lang=zh_CN"')
    expect(view).toContain('href="/item/i_ore?direction=produce&amp;lang=zh_CN"')
  })

  test('renders scaled mining speed, a color swatch, the trait, projectile stats, and material items', () => {
    const view = renderWorkbench(createElement(TConstructMaterials, { record: record('tconstruct_materials', {
      name: 'tin', localizedName: 'Tin', durability: 750, toolSpeed: 735, attack: 3, harvestLevel: 2,
      handleDurability: 1.35, reinforced: 0, shoddy: -0.25, style: '§7', primaryColor: 110000,
      primaryColorHex: '#01AFB0', ability: '§aReinforced I', items: [dust.key],
      bow: { drawspeed: 15, flightSpeedMax: 2.5, durability: 420 },
      arrow: { mass: 0.85, breakChance: 0.1, accuracy: 0.9 },
    }) }))
    expect(view).toMatch(/<dt>Mining speed<\/dt><dd>7\.35<\/dd>/)
    expect(view).toMatch(/<dt>Reinforced<\/dt><dd>0<\/dd>/)
    expect(view).toContain('background-color:#01AFB0')
    expect(view).toContain('Reinforced I')
    expect(view).toContain('Bow Stats')
    expect(view).toMatch(/<dt>Draw speed<\/dt><dd>15<\/dd>/)
    expect(view).toContain('Arrow Stats')
    expect(view).toMatch(/<dt>Accuracy<\/dt><dd>0\.9<\/dd>/)
    expect(view).toContain('href="/item/i_dust?direction=produce&amp;lang=en_US"')
  })

  test('omits optional projectile cards when the material has no bow or arrow stats', () => {
    const view = renderWorkbench(createElement(TConstructMaterials, { record: record('tconstruct_materials', { durability: 24 }) }), 'zh_CN')
    expect(view).toContain('工具属性')
    expect(view).not.toMatch(/弓属性|箭属性/)
  })
})

describe('adapter readouts and domain links', () => {
  const recipe = (fields: Partial<RecipeSummary>): RecipeSummary => ({
    id: 'r_test', category: 'fixture', order: 0, adapter: 'generic_nei', grid: null, properties: {}, notes: [],
    durationTicks: null, euPerTick: null, voltageTier: null, inputs: null, outputs: null, ...fields,
  })
  const output = (key: string, slot = 0): NonNullable<RecipeSummary['outputs']>[number] =>
    ({ key, slot, kind: 'item', amount: 1, min: 1, max: 1, chance: 10000, role: 'result' })
  const choice = (key: string) => ({ key, amount: 1, chance: 10000, match: 'exact', consume: 'consume' })

  test('leaves no property strip on recipes with only defaults or empty values', () => {
    const defaults = recipe({ adapter: 'gt5u', properties: {
      fake: false, enabled: true, amperage: 1, specialValue: 0, cleanroom: false, low_gravity: 0,
      coil_heat: 0, fusion_threshold: 0, worldCrafting: false, combineWithTrash: false,
      empty: {}, list: [], missing: null, blank: '  ',
    } })
    const card = renderWorkbench(createElement(RecipeCard, { recipe: defaults, entities: {} }))
    expect(card).not.toContain('recipe-properties')
  })

  test('keeps non-default state and meaningful false and zero values while suppressing redundant adapter noise', () => {
    const special = recipe({ adapter: 'gt5u', properties: {
      enabled: false, amperage: 2, specialValue: -100, cleanroom: 1, low_gravity: true,
      circuit: 0, customFlag: false, customCount: 0,
    } })
    const card = renderWorkbench(createElement(RecipeCard, { recipe: special, entities: {} }))
    for (const [label, value] of [
      ['Enabled', 'No'], ['Amperage', '2A'], ['Special value', '-100'], ['Cleanroom', 'Required'],
      ['Low gravity', 'Required'], ['Circuit', '0'], ['custom Flag', 'No'], ['custom Count', '0'],
    ]) expect(card).toContain(`<dt>${label}</dt><dd>${value}</dd>`)

    const coal = recipe({ adapter: 'gt5u', properties: { enabled: true, amperage: 1, specialValue: 3, coal_casing_tier: 3 } })
    const coalZh = renderWorkbench(createElement(PropertyList, { recipe: coal }), 'zh_CN')
    expect(coalZh).toContain('<dt>CoAL 外壳等级</dt><dd>3</dd>')
    expect(coalZh).not.toMatch(/特殊值|已启用|电流/)

    const cleanroomFlag = recipe({ adapter: 'gt5u', properties: { cleanroom: true, specialValue: -200 } })
    expect(renderWorkbench(createElement(PropertyList, { recipe: cleanroomFlag }), 'zh_CN')).not.toContain('特殊值')

    const noise = [
      recipe({ adapter: 'enderio', properties: { bonusType: 'MULTIPLY_OUTPUT' } }),
      recipe({ adapter: 'ae2', properties: { machine: 'facade' } }),
      recipe({ adapter: 'tconstruct', properties: { consumeCast: false } }),
      recipe({ adapter: 'witchery', properties: { altarPower: 0, familiar: 0, dimension: 0, hatBonus: 0 } }),
      recipe({ adapter: 'bloodmagic', properties: { fillerChancePercent: 0 } }),
    ]
    for (const item of noise) expect(renderWorkbench(createElement(PropertyList, { recipe: item }))).toBe('')

    const tinkers = recipe({ adapter: 'tconstruct', properties: { consumeCast: true, temperature: 650 } })
    const tinkersZh = renderWorkbench(createElement(PropertyList, { recipe: tinkers }), 'zh_CN')
    expect(tinkersZh).toContain('<dt>消耗模具</dt><dd>是</dd>')
    expect(tinkersZh).toContain('<dt>温度</dt><dd>650 °C</dd>')
    expect(t('zh_CN', 'ticks', { ticks: 20, seconds: 1 })).toBe('20 tick（1 秒）')
  })

  test('omits the raw LootBags drop table, summarizes the bag, and keeps all 108 outputs in a scrollable region', () => {
    const loot = recipe({ adapter: 'lootbags', outputs: Array.from({ length: 108 }, (_, index) => output(`i_drop${index}`, index)),
      properties: { drops: [{ internals: 'rawLootData' }], minItems: 2, maxItems: 5, rarity: 'RARE', maxWeight: 2500, combineWithTrash: true } })
    const props = renderWorkbench(createElement(PropertyList, { recipe: loot }))
    expect(props).not.toMatch(/drops|rawLootData|internals|Min Items|Max Items/)
    for (const text of ['Items per bag', '2–5', 'Rare', 'Max weight', '2,500', 'Combine with trash', 'Yes']) expect(props).toContain(text)
    const card = renderWorkbench(createElement(RecipeCard, { recipe: loot, entities: {} }))
    expect(card).toContain('class="recipe-slots scrollable" role="region"')
    expect(card.match(/class="item-slot slot-filled"/g)).toHaveLength(108)
    expect(isWideRecipe(loot)).toBe(false)
    expect(card).not.toContain('data-wide="true"')
    expect(card).toContain('Items per bag 2–5 · Max weight 2,500')
    expect(card).toContain('Loot details')
    expect(sortItemFacets([
      { id: 'loot', name: 'LootBags', plainName: 'LootBags', handler: '', adapter: 'lootbags', order: 0, locale: 'en_US', iconAtlas: null, iconX: null, iconY: null, catalysts: [], recipeCount: 1 },
      { id: 'asm', name: 'Assembler', plainName: 'Assembler', handler: '', adapter: 'gt5u', order: 1, locale: 'en_US', iconAtlas: null, iconX: null, iconY: null, catalysts: [], recipeCount: 1 },
    ]).map(entry => entry.id)).toEqual(['asm', 'loot'])
    expect(sortItemRecipes([loot, recipe({ id: 'r_gt', adapter: 'gt5u' })]).map(entry => entry.id)).toEqual(['r_gt', 'r_test'])
    const smallCard = renderWorkbench(createElement(RecipeCard, { recipe: { ...loot, outputs: loot.outputs!.slice(0, 12) }, entities: {} }))
    expect(smallCard).not.toContain('scrollable')
  })

  test('hides VendingMachine NBT and displays only localized or readable condition names', () => {
    const trade = recipe({ adapter: 'vendingmachine', properties: { conditions: [
      { class: 'example.integration.BqCondition', nbt: { QuestID: 1329, privateData: 'hidden' } },
      { class: 'example.conditions.DailyResetCondition', nbt: { Timer: 1234 } },
      { nbt: { NotAConditionName: true } },
    ] } })
    expect(renderWorkbench(createElement(PropertyList, { recipe: trade }))).toBe('')
    for (const [lang, quest] of [['en_US', 'Quest Condition'], ['zh_CN', '任务条件']]) {
      const card = renderWorkbench(createElement(RecipeCard, { recipe: trade, entities: {} }), lang)
      expect(card).toContain(quest)
      expect(card).toContain('Daily Reset Condition')
      expect(card).not.toMatch(/BqCondition|example\.|QuestID|1329|privateData|1234|NotAConditionName/)
    }
  })

  test('translates adapter property labels and preserves exported chance text', () => {
    const binnie = recipe({ adapter: 'binnie', properties: { lossChance: '1.5%', tickChance: '2%', toleranceType: 'temperature', effect: 2 } })
    const ic2 = recipe({ adapter: 'ic2', properties: { special: 'Keep the container' } })
    const en = renderWorkbench(createElement(PropertyList, { recipe: binnie }))
    for (const [label, value] of [['Loss chance', '1.5%'], ['Tick chance', '2%'], ['Tolerance', 'Temperature'], ['Effect', '2']]) {
      expect(en).toContain(`<dt>${label}</dt><dd>${value}</dd>`)
    }
    const zh = renderWorkbench(createElement(PropertyList, { recipe: binnie }), 'zh_CN')
    for (const label of ['损耗概率', '每 tick 概率', '耐受类型', '效果']) expect(zh).toContain(`<dt>${label}</dt>`)
    expect(renderWorkbench(createElement(PropertyList, { recipe: ic2 }), 'zh_CN')).toContain('<dt>特殊</dt><dd>Keep the container</dd>')
  })

  test('formats power, coil heat, gravity, furnace, world crafting and machine values', () => {
    const stats = recipe({ properties: { energyMj: 3.25, energyRf: 33, coil_heat: 1800, low_gravity: true,
      furnaceType: 'blast_furnace', worldCrafting: true, machine: 'mutagen_producer' } })
    const en = renderWorkbench(createElement(PropertyList, { recipe: stats }))
    for (const text of ['3.25 MJ', '33 RF', '1,800 K', 'Required', 'Blast Furnace', 'In-world crafting', 'Mutagen Producer']) expect(en).toContain(text)
    const zh = renderWorkbench(createElement(PropertyList, { recipe: stats }), 'zh_CN')
    for (const text of ['3.25 MJ', '33 RF', '1,800 K', '需要', '高炉', '世界内合成', '诱变剂生产机']) expect(zh).toContain(text)
  })

  test.each([
    ['blockrenderer6343.integration.gregtech.GTNEIMultiblockHandler', 'structures'],
    ['blockrenderer6343.integration.structurelib.StructureCompatNEIHandler', 'structures'],
    ['StructureCompatNEIHandler', 'structures'],
    ['gtneioreplugin.plugin.gregtech5.PluginGT5VeinStat', 'gt_oreveins'],
    ['gtneioreplugin.plugin.gregtech5.PluginGT5SmallOreStat', 'gt_small_ores'],
    ['gtneioreplugin.plugin.gregtech5.PluginGT5UndergroundFluid', 'gt_underground_fluids'],
    ['com.kuba6000.mobsinfo.nei.MobHandler', 'mobs_drops'],
    ['com.gtnewhorizon.cropsnh.compatibility.NEI.CropHandler', 'cropsnh_crops'],
    ['tconstruct.plugins.nei.RecipeHandlerToolMaterials', 'tconstruct_materials'],
    ['net.bdew.neiaddons.forestry.BeeBreedingHandler', 'genetics_mutations'],
    ['BBABGuiRecipeTreeHandler', 'genetics_mutations'],
  ])('links %s to %s even without a filterable item', (category, domain) => {
    expect(recipeDomainLink(recipe({ category, outputs: [output('unindexed:raw@0')] }), {})).toBe(`/domains/${domain}`)
  })

  test('uses the first resolved input or output and falls back to the handler class for category aliases', () => {
    const handler = 'tconstruct.plugins.nei.RecipeHandlerToolMaterials'
    const item = summary('i_material#7', 'fixture:material@7', 'Material')
    const entities = { [item.id]: item }
    const withInput = recipe({ inputs: [{ slot: 0, kind: 'item', choices: [choice('missing'), choice(item.key)] }], outputs: [output('i_other')] })
    expect(recipeDomainLink(withInput, entities, handler)).toBe('/domains/tconstruct_materials?item=i_material%237')
    expect(recipeDomainLink({ ...withInput, inputs: null }, {}, handler)).toBe('/domains/tconstruct_materials?item=i_other')
    expect(recipeDomainLink(withInput, entities, 'unrelated.BeeBreedingHandler')).toBeNull()
    const card = renderWorkbench(createElement(RecipeCard, { recipe: { ...withInput, category: handler }, entities }), 'zh_CN')
    expect(card).toContain('href="/domains/tconstruct_materials?item=i_material%237&amp;lang=zh_CN"')
    expect(card).toContain('专题图鉴 →')
  })
})

const flowRecipes = ['a', 'b', 'c'].map(id => ({ id, recipeId: `r_${id}`, machine: {} }))

function flowProject(): FlowProject {
  const project = createEmptyProject('Steel plant', 'en_US')
  return { ...project, graph: { ...project.graph, targets: [{ entityId: 'i_target', amount: 1 }], nodes: flowRecipes } }
}

function stubFlowStorage() {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  })
  return values
}

describe('NeoFlow project store', () => {
  test('persists project tabs and the active tab; restores it when opening the studio again', () => {
    const values = stubFlowStorage()
    const first = flowProject()
    const second = createEmptyProject('PTFE', 'zh_CN')
    const third = createEmptyProject('Power', 'en_US')
    const start: StudioStorage = loadStudioProjects()
    expect(start).toEqual({ projects: [], activeId: null })
    const tabs = addProject(addProject(addProject(start, first), second), third)
    expect(tabs.activeId).toBe(third.id)
    expect(addProject(tabs, first)).toBe(tabs)
    expect(switchProject(tabs, 'missing')).toBe(tabs)
    const named = renameProject(second, '  PTFE line  ')
    expect(renameProject(named, ' ')).toBe(named)
    const switched = switchProject(replaceProject(tabs, named), named.id)
    saveStudioProjects(switched)
    expect(loadStudioProjects()).toEqual({ projects: [first, named, third], activeId: named.id })
    const closed = closeProject(closeProject(switched, first.id), named.id)
    expect(closed).toEqual({ projects: [third], activeId: third.id })
    expect(closeProject(closed, third.id)).toEqual(start)

    values.set('neonei.flow.v1', JSON.stringify({ projects: [{ invalid: true }, first, first], activeId: 'missing' }))
    expect(loadStudioProjects()).toEqual({ projects: [first], activeId: first.id })
    values.set('neonei.flow.v1', 'invalid JSON')
    expect(loadStudioProjects()).toEqual(start)
  })

  test('undoes and redoes snapshots including non-solver edits, and keeps only the newest 50', () => {
    const initial = flowProject()
    const changed = {
      ...initial, graph: updateNodeMachine(initial.graph, 'a', { voltageTier: 'HV' }),
      checkedRaw: ['i_ore'], positions: { a: { x: 24, y: 48 } },
    }
    const state = { past: pushHistory([], initial), future: [] }
    const undone = undoProject(changed, state)
    expect(undone).toEqual({ project: initial, history: { past: [], future: [changed] } })
    expect(undoProject(undone.project, undone.history)).toEqual(undone)
    const redone = redoProject(undone.project, undone.history)
    expect(redone).toEqual({ project: changed, history: state })
    expect(redoProject(redone.project, redone.history)).toEqual(redone)
    const past = Array.from({ length: 56 }, (_, i) => ({ ...initial, name: `Snapshot ${i}` }))
      .reduce<FlowProject[]>((history, entry) => pushHistory(history, entry), [])
    expect(past).toHaveLength(50)
    expect(past[0].name).toBe('Snapshot 6')
    expect(undoProject(changed, { past, future: [] }).project.name).toBe('Snapshot 55')
  })

  test('edits node overclocks, machine limits and slot choices; recipe replacement preserves pinning', () => {
    const { graph } = flowProject()
    const configured = updateNodeMachine(graph, 'a', { preset: 'ebf', voltageTier: 'HV', coilTier: 'nichrome', parallel: 4 })
    expect(updateNodeMachine(configured, 'a', { voltageTier: 'HV' })).toBe(configured)
    expect(updateNodeMachine(configured, 'missing', { voltageTier: 'EV' })).toBe(configured)
    expect(updateNodeMachine(configured, 'a', { parallel: undefined }).nodes[0].machine).not.toHaveProperty('parallel')
    const limited = updateNodeLimits(configured, 'a', { pinMachines: 1.5, maxMachines: 4 })
    expect(updateNodeLimits(limited, 'a', { pinMachines: -1, maxMachines: Infinity })).toBe(limited)
    expect(updateNodeLimits(limited, 'a', { maxMachines: null }).nodes[0]).not.toHaveProperty('maxMachines')
    const withChoice = setNodeChoice(limited, 'a', 0, 'i_copper')
    expect(withChoice.nodes[0].choiceMap).toEqual({ 0: 'i_copper' })
    expect(setNodeChoice(withChoice, 'a', -1, 'i_iron')).toBe(withChoice)
    expect(setNodeChoice(withChoice, 'a', 0, null).nodes[0]).not.toHaveProperty('choiceMap')
    const replaced = replaceNodeRecipe(withChoice, 'a', 'r_alt', 'lcr')
    expect(replaced.nodes[0]).toEqual({
      id: 'a', recipeId: 'r_alt', machine: { preset: 'lcr' }, pinMachines: 1.5, maxMachines: 4,
    })
    expect(replaced.nodes[1]).toBe(graph.nodes[1])
    expect(graph.nodes[0]).toEqual({ id: 'a', recipeId: 'r_a', machine: {} })
  })

  test('updates the base bus, targets and input caps independently', () => {
    const { graph } = flowProject()
    const supplied = applyBaseBusPreset(graph, ['i_ore', 'f_water', 'i_ore', ''])
    expect(supplied.baseBus).toEqual(['i_ore', 'f_water'])
    expect(toggleBaseBusEntity(supplied, 'i_ore').baseBus).toEqual(['f_water'])
    expect(toggleBaseBusEntity(supplied, 'i_coal').baseBus).toEqual(['i_ore', 'f_water', 'i_coal'])
    const targets = upsertTarget(upsertTarget(supplied, 'i_target', 16), 'f_resin', 1000)
    expect(upsertTarget(targets, 'f_resin', Infinity)).toBe(targets)
    expect(upsertTarget(targets, 'f_resin', 0)).toBe(targets)
    expect(targets.targets).toEqual([{ entityId: 'i_target', amount: 16 }, { entityId: 'f_resin', amount: 1000 }])
    expect(removeTarget(targets, 'i_target').targets).toEqual([{ entityId: 'f_resin', amount: 1000 }])
    const capped = setInputCap(setInputCap(targets, 'f_water', 0), 'i_ore', 8)
    expect(capped.maxInputs).toEqual({ f_water: 0, i_ore: 8 })
    expect(setInputCap(capped, 'f_water', -1)).toBe(capped)
    expect(setInputCap(capped, 'i_ore', null).maxInputs).toEqual({ f_water: 0 })
    expect(capped.baseBus).toEqual(supplied.baseBus)
    expect(capped.targets).toBe(targets.targets)
  })

  test('packs and folds clusters, keeping membership valid when recipes are removed', () => {
    const { graph } = flowProject()
    const clusters = createCluster([], ['a', 'b', 'a'], ' First steps ')
    const [cluster] = clusters
    expect(cluster).toMatchObject({ name: 'First steps', collapsed: true, nodeIds: ['a', 'b'] })
    expect(createCluster(clusters, ['a', 'c'], 'Overlapping')).toBe(clusters)
    expect(createCluster(clusters, ['c'], 'Too small')).toBe(clusters)
    const renamed = renameCluster(clusters, cluster.id, 'Preparation')
    const expanded = toggleClusterCollapsed(renamed, cluster.id)
    expect(expanded[0]).toEqual({ ...cluster, name: 'Preparation', collapsed: false })
    expect(dissolveCluster(expanded, cluster.id)).toEqual([])
    const pruned = removeNodes(graph, expanded, ['a'])
    expect(pruned.graph.nodes.map(node => node.id)).toEqual(['b', 'c'])
    expect(pruned.clusters[0].nodeIds).toEqual(['b'])
    expect(removeNodes(pruned.graph, pruned.clusters, ['b']).clusters).toEqual([])
    expect(graph.nodes).toHaveLength(3)
  })

  test('round-trips the project without trusting the exported solution and rejects invalid graphs', () => {
    const project = flowProject()
    const valid = {
      ...project, linkedTarget: true, clusters: createCluster([], ['a', 'b'], 'Production'),
      positions: { a: { x: 8, y: -32 } }, checkedRaw: ['i_ore'],
      graph: {
        ...project.graph, maxTotalEu: 8192, maxInputs: { i_ore: 0 },
        nodes: [{ ...flowRecipes[0], machine: { voltageTier: 'HV' as const }, choiceMap: { 0: 'i_ore' } }, ...flowRecipes.slice(1)],
      },
    }
    const exported = exportProjectJson(valid, flowFixture().solution)
    expect(JSON.parse(exported)).toMatchObject({ version: 1, solution: { status: 'optimal' } })
    expect(parseImportedProject(exported)).toEqual(valid)
    expect(parseImportedProject(valid)).toEqual(valid)
    expect(parseImportedProject({ version: 1, project: valid, solution: { ignored: true } })).toEqual(valid)
    const invalid = [
      '{', [], null, { version: 2, project: valid }, { version: 1, project: valid, solution: 'invalid' },
      { ...valid, positions: { a: { x: Infinity, y: 12 } } },
      { ...valid, clusters: [{ ...valid.clusters[0], nodeIds: ['unknown'] }] },
      { ...valid, clusters: [...valid.clusters, { ...valid.clusters[0], id: 'other', nodeIds: ['b', 'c'] }] },
      { ...valid, graph: { ...valid.graph, targets: [{ entityId: 'i_target', amount: 0 }] } },
      { ...valid, graph: { ...valid.graph, nodes: [flowRecipes[0], flowRecipes[0]] } },
      { ...valid, graph: { ...valid.graph, nodes: [{ ...flowRecipes[0], machine: { voltageTier: 'wrong' } }] } },
      { ...valid, graph: { ...valid.graph, maxInputs: { i_ore: -1 } } },
    ]
    for (const entry of invalid) expect(parseImportedProject(entry)).toBeNull()
  })
})

function flowFixture() {
  const graph = { ...flowProject().graph, baseBus: ['i_ore'] }
  const port = (entityId: string, totalRate: number, slot: number): FlowPort => ({
    entityId, kind: entityId.startsWith('f_') ? 'fluid' : 'item', totalRate, perRun: totalRate, slot, chance: 10000, probabilistic: false,
  })
  const machine = (id: string, exactMachines: number, activeEuPerTick: number, peakEuPerTick: number,
    inputs: FlowPort[], outputs: FlowPort[]): FlowNodeResult => ({
    id, recipeId: `r_${id}`, categoryId: 'fixture', adapter: 'gt5u', runs: 1, runsPerSec: 1,
    exactMachines, ceilMachines: Math.ceil(exactMachines), activeEuPerTick, peakEuPerTick, ampsNeeded: 1,
    totalTicks: 20, totalEu: 640, probabilistic: false, inputs, outputs,
    overclock: {
      preset: 'singleblock', voltageTier: 'LV', machineVoltage: 32, amperage: 1, ocMode: 'standard', maxParallel: 1,
      actualParallel: 1, tiersAbove: 0, overclocks: 0, euPerTick: 32, durationTicks: 20, subTickBatch: 1, runsPerSec1: 1,
      hasDuration: true,
    },
  })
  const edge = (fromNodeId: string, toNodeId: string, entityId: string, amount: number, isCycle = false): FlowEdge => ({
    id: `${fromNodeId}-${toNodeId}`, fromNodeId, toNodeId, entityId, amount,
    kind: entityId.startsWith('f_') ? 'fluid' : 'item', isCycle, probabilistic: false,
  })
  const solution: FlowResult = {
    status: 'optimal', mode: 'rate', timeUnit: 's', objective: 'min_eu', achievedScale: 1, targets: graph.targets,
    nodes: [
      machine('a', 1.25, 30, 40, [port('i_ore', 2, 0), port('f_coolant', 1, 1), port('f_recycle', 1, 2)],
        [port('f_intermediate', 2, 0), port('i_product', 2, 1)]),
      machine('b', 2.5, 40, 60, [port('i_ore', 3, 0), port('f_intermediate', 2, 1)],
        [port('f_recycle', 1, 0), port('i_product', 3, 1), port('i_scrap', 1, 2)]),
      machine('c', 1, 16, 16, [port('i_product', 5, 0), port('f_coolant', 1, 1)], [port('i_target', 1, 0)]),
    ],
    edges: [edge('a', 'b', 'f_intermediate', 2, true), edge('b', 'a', 'f_recycle', 1, true),
      edge('a', 'c', 'i_product', 2), edge('b', 'c', 'i_product', 3)],
    rawInputs: [
      { entityId: 'i_ore', kind: 'item', amount: 5, source: 'base_bus', recycledAmount: 0 },
      { entityId: 'f_coolant', kind: 'fluid', amount: 2, source: 'open_port', recycledAmount: 0 },
    ],
    catalysts: [], startupSeeds: [], byproducts: [{ entityId: 'i_scrap', kind: 'item', amount: 1, recycledAmount: 0 }],
    cycles: [{ index: 0, nodeIds: ['a', 'b'], edgeIds: ['a-b', 'b-a'], entities: ['f_intermediate', 'f_recycle'] }],
    machines: [], energy: { activeEuPerTick: 86, peakEuPerTick: 116, totalEu: 0, byTier: [] }, diagnostics: [], entities: {},
  }
  return { graph, solution }
}

describe('NeoFlow layout', () => {
  test('lays out Tarjan components between input and output terminals with distinct bypass and cycle rails', () => {
    const { graph, solution } = flowFixture()
    const unmarked = { ...solution, cycles: [], edges: solution.edges.map(edge => ({ ...edge, isCycle: false })) }
    const positions = { a: { x: 384, y: 96 } }
    const projected = projectGraph(graph, unmarked, [], positions)
    const { nodes, edges } = projected
    const byId = new Map(nodes.map(node => [node.id, node]))
    expect(nodes.map(({ kind, column }) => [kind, column])).toEqual([
      ['bus', 0], ['open_raw', 0], ['recipe', 1], ['recipe', 1], ['recipe', 2], ['target', 3], ['byproduct', 3],
    ])
    expect(byId.get('a')).toMatchObject({ ...positions.a, inCycle: true })
    expect(byId.get('b')).toMatchObject({ inCycle: true })
    expect(nodes.find(node => node.kind === 'bus')?.outputs[0]).toMatchObject({ source: 'base_bus', amount: 5 })
    expect(nodes.find(node => node.kind === 'open_raw')?.outputs[0]).toMatchObject({ source: 'open_port', kind: 'fluid' })
    expect(nodes.find(node => node.kind === 'target')?.inputs[0]).toMatchObject({ entityId: 'i_target', amount: 1 })
    const top = Math.min(...nodes.map(node => node.y))
    const bottom = Math.max(...nodes.map(node => node.y + node.height))
    expect(edges.find(edge => edge.entityId === 'f_coolant' && edge.toNodeId === 'c')?.bounds.minY).toBeLessThan(top)
    const feedback = edges.find(edge => edge.id === 'b-a')!
    expect(feedback.isCycle).toBe(true)
    expect(feedback.path).toContain(' Q ')
    expect(feedback.bounds.maxY).toBeGreaterThan(bottom)
    expect(projectGraph({ ...graph, nodes: [...graph.nodes].reverse() }, {
      ...unmarked, nodes: [...unmarked.nodes].reverse(), edges: [...unmarked.edges].reverse(),
    }, [], positions)).toEqual(projected)
  })

  test('folds internal edges while aggregating net external ports, energy and machine counts', () => {
    const { graph, solution } = flowFixture()
    const clusters = [{ id: 'packed', name: 'Mixing loop', nodeIds: ['a', 'b'], collapsed: true }]
    const { nodes, edges } = projectGraph(graph, { ...solution, cycles: [] }, clusters)
    const packed = nodes.find(node => node.id === 'packed')!
    expect(packed).toMatchObject({
      kind: 'cluster', column: 1, exactMachines: 3.75, ceilMachines: 5, activeEuPerTick: 70, peakEuPerTick: 100, inCycle: true,
    })
    expect(packed.inputs.map(({ entityId, amount }) => [entityId, amount])).toEqual([['f_coolant', 1], ['i_ore', 5]])
    expect(packed.outputs.map(({ entityId, amount }) => [entityId, amount])).toEqual([['i_product', 5], ['i_scrap', 1]])
    expect(nodes.some(node => ['a', 'b'].includes(node.id))).toBe(false)
    expect(edges.some(edge => ['f_intermediate', 'f_recycle'].includes(edge.entityId))).toBe(false)
    const links = edges.filter(edge => edge.fromNodeId === 'packed' && edge.toNodeId === 'c')
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ entityId: 'i_product', amount: 5 })
    expect(projectGraph(graph, solution, toggleClusterCollapsed(clusters, 'packed')).nodes.map(node => node.id))
      .toEqual(expect.arrayContaining(['a', 'b']))
    expect(graph.nodes).toHaveLength(3)
  })

  test('shows an unsolved target and fits both cards and wire bounds within zoom limits', () => {
    const graph: FlowRequest = { nodes: [], targets: [{ entityId: 'f_steam', amount: 1000 }] }
    expect(projectGraph(graph, undefined, []).nodes).toMatchObject([
      { kind: 'target', column: 1, inputs: [{ entityId: 'f_steam', kind: 'fluid', amount: 1000 }] },
    ])
    const card = [{ x: 100, y: 0, width: 200, height: 100 }]
    const rails = [{ bounds: { minX: 0, maxX: 400, minY: -60, maxY: 140 } }]
    expect(computeFitViewport(card, rails, 264, 264)).toEqual({ scale: 0.5, panX: 32, panY: 112 })
    expect(computeFitViewport(card, [], 1000, 1000).scale).toBe(1.05)
    expect(computeFitViewport(card, rails, 80, 80).scale).toBe(0.35)
    expect(computeFitViewport([], [], 100, 100)).toEqual({ scale: 1, panX: 0, panY: 0 })
    expect(computeFitViewport(card, [], 0, 100)).toEqual({ scale: 1, panX: 0, panY: 0 })
  })
})

describe('NeoFlow Studio rendering', () => {
  test.each([
    ['en_US', 'Back to Catalog', 'Add Target', 'Continuous Rate', 'Objective', 'Maximize Target', 'Max Total EU', 'Inspector'],
    ['zh_CN', '返回图鉴', '添加目标', '稳态产率', '优化目标', '最大化目标产量', '总功耗上限', '检查器'],
  ])('renders saved projects and solver controls in %s', (lang, back, addTarget, rate, objective, maxTarget, power, inspector) => {
    stubFlowStorage()
    const project = flowProject()
    const active = {
      ...project, graph: { ...project.graph, objective: 'max_target' as const, maxTotalEu: 8192 },
    }
    saveStudioProjects({ projects: [createEmptyProject('Backup line', lang), active], activeId: active.id })
    const html = renderWorkbench(createElement(PlannerView, { dark: true, setDark: vi.fn() }), lang, '/plan')
    for (const text of [back, addTarget, rate, objective, maxTarget, power, inspector, 'NeoFlow Studio', 'Backup line', active.name]) {
      expect(html).toContain(text)
    }
    for (const className of ['flow-studio', 'flow-studio-bar', 'flow-project-tabs', 'flow-param-bar', 'flow-param-readout',
      'flow-power-cap', 'flow-workspace', 'flow-stage', 'flow-inspector', 'flow-balance-drawer']) {
      expect(html).toContain(`class="${className}"`)
    }
    expect(html).toContain(`href="/?lang=${lang}"`)
    expect(html).toContain('aria-current="true"')
    expect(html).toContain('value="8192"')
    expect(html).toContain(`aria-label="${t(lang, 'theme')}"`)
  })

  test('App renders the studio directly on /plan; the catalog shell stays on the home route', () => {
    const plan = renderWorkbench(createElement(App), 'en_US', '/plan?target=f_steam')
    expect(plan).toContain('class="flow-studio"')
    expect(plan).toContain('class="flow-inspector"')
    expect(plan).not.toMatch(/class="(?:workspace|status-bar|mobile-bar)\b/)
    expect(plan).not.toContain('class="flow-power-cap"')
    const home = renderWorkbench(createElement(App), 'en_US')
    expect(home).toContain('class="workspace"')
    expect(home).not.toContain('class="flow-studio"')
  })
})

describe('workbench language', () => {
  test('selects the requested chrome locale and interpolates variables without changing their contents', () => {
    expect(t('zh_CN', 'planner')).toBe('生产规划')
    expect(t('en_US', 'planner')).toBe('Production Planner')
    expect(t('xx_XX', 'switchRecipe', { count: 3 })).toBe('Switch Recipe (3)')
    expect(t('zh_CN', 'chooseRecipe', { name: '$& {count}' })).toBe('为 $& {count} 选择配方')
  })

  test('localizes all thirteen known domains and leaves unknown IDs readable', () => {
    expect(domainKeys).toHaveLength(13)
    for (const domain of domainKeys) {
      expect(domainName(key => t('zh_CN', key), domain)).not.toBe(domainName(key => t('en_US', key), domain))
    }
    expect(domainName(key => t('zh_CN', key), 'gt_small_ores')).toBe('格雷科技小矿')
    expect(domainName(key => t('en_US', key), 'gt_small_ores')).toBe('GT Small Ores')
    expect(domainName(key => t('zh_CN', key), 'tconstruct_materials')).toBe('匠魂工具材料')
    expect(domainName(key => t('en_US', key), 'tconstruct_materials')).toBe("Tinkers' Materials")
    expect(domainName(key => t('zh_CN', key), 'future_domain')).toBe('future_domain')
  })
})
