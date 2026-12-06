import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { api } from '../api/client'
import type { CategorySummary } from '../api/types'
import { consumeWheelStep, type WheelState } from '../components/ItemBrowser'
import { ItemSprite } from '../components/ItemSprite'
import { McText } from '../components/McText'
import {
  BreadcrumbBar, CatalystBanner, countActiveRecipeFilters, lastPage, Link, Pager, PanelTitle, QueryState,
  RecipeFilterButton, RecipeToolbar, useRecipeFilters,
} from '../components/Ui'
import type { TextKey } from '../i18n'
import { RecipeCard } from '../recipes/RecipeCard'
import { categoryPath, pageNumber } from '../routes'
import { useCatalog, useResource, useText } from '../state'

const useClientLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect

export function filterCategories(categories: CategorySummary[], input: string, adapter: string) {
  const term = input.trim().toLowerCase()
  return categories.filter(category => (!adapter || category.adapter === adapter)
    && (!term || [category.name, category.plainName, category.id, category.handler].some(value => value.toLowerCase().includes(term))))
}

export function formatCompactCount(count: number): string {
  if (count >= 1000) return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return String(count)
}

export function computeTileGridCapacity(width: number, height: number, minTileWidth = 100, tileHeight = 98, gap = 6) {
  const cols = Math.max(2, Math.floor((width + gap) / (minTileWidth + gap)))
  const rows = height > 0 ? Math.max(2, Math.floor((height + gap) / (tileHeight + gap))) : 5
  return { cols, rows, pageSize: Math.min(100, cols * rows) }
}

export function usePagedTileGrid(totalPages: number, page: number, onPage: (next: number) => void, invertWheel: boolean) {
  const stageRef = useRef<HTMLDivElement>(null)
  const wheelState = useRef<WheelState>({ accum: 0, lastAt: -Infinity, lastTouchAt: -Infinity })
  const [grid, setGrid] = useState({ cols: 7, pageSize: 35 })
  const [layoutReady, setLayoutReady] = useState(typeof document === 'undefined')

  useClientLayoutEffect(() => {
    const el = stageRef.current
    if (!el) return
    const measure = () => {
      const width = el.clientWidth
      if (!width) return
      const locked = typeof window !== 'undefined' && window.matchMedia('(min-width: 1120px)').matches
      const next = computeTileGridCapacity(width, locked ? el.clientHeight : 0)
      setGrid(prev => prev.cols === next.cols && prev.pageSize === next.pageSize ? prev : { cols: next.cols, pageSize: next.pageSize })
      setLayoutReady(true)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const onWheel = useEffectEvent((event: WheelEvent) => {
    if (totalPages <= 1) return
    if (typeof window !== 'undefined' && !window.matchMedia('(min-width: 1120px)').matches) return
    const step = consumeWheelStep(event, wheelState.current, performance.now())
    event.preventDefault()
    if (!step) return
    const delta = invertWheel ? -step : step
    const next = (((page - 1 + delta) % totalPages) + totalPages) % totalPages + 1
    if (next !== page) onPage(next)
  })

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const listener = (event: WheelEvent) => onWheel(event)
    el.addEventListener('wheel', listener, { passive: false })
    return () => el.removeEventListener('wheel', listener)
  }, [])

  return { stageRef, cols: grid.cols, pageSize: grid.pageSize, layoutReady }
}

const adapterSectionSpecs: { id: string; label: TextKey; pill: TextKey; adapters?: readonly string[] }[] = [
  { id: 'gt5u', label: 'catGroupGt5u', pill: 'catPillGt5u', adapters: ['gt5u'] },
  { id: 'vanilla', label: 'catGroupVanilla', pill: 'catPillVanilla', adapters: ['vanilla_crafting'] },
  { id: 'ae2', label: 'catGroupAe2', pill: 'catPillAe2', adapters: ['ae2'] },
  { id: 'tc4', label: 'catGroupTc4', pill: 'catPillTc4', adapters: ['tc4'] },
  { id: 'forestry', label: 'catGroupForestry', pill: 'catPillForestry', adapters: ['forestry', 'gendustry', 'binnie'] },
  { id: 'tconstruct', label: 'catGroupTinkers', pill: 'catPillTinkers', adapters: ['tconstruct'] },
  { id: 'magic', label: 'catGroupMagic', pill: 'catPillMagic', adapters: ['botania', 'bloodmagic', 'witchery'] },
  { id: 'other', label: 'catGroupOther', pill: 'catPillOther' },
]

export function groupCategoriesByAdapter(categories: CategorySummary[], sortHot = true) {
  const buckets = new Map<string, CategorySummary[]>()
  for (const spec of adapterSectionSpecs) buckets.set(spec.id, [])
  for (const category of categories) {
    const spec = adapterSectionSpecs.find(entry => entry.adapters?.includes(category.adapter))
    buckets.get(spec?.id ?? 'other')!.push(category)
  }
  return adapterSectionSpecs.flatMap(spec => {
    const items = buckets.get(spec.id) ?? []
    if (!items.length) return []
    const ordered = sortHot
      ? [...items].sort((a, b) => b.recipeCount - a.recipeCount || a.order - b.order)
      : items
    const totalRecipes = ordered.reduce((sum, entry) => sum + entry.recipeCount, 0)
    return [{ id: spec.id, label: spec.label, pill: spec.pill, items: ordered, totalRecipes }]
  })
}

export function CategoryIndex() {
  const { catalogId, lang, invertWheel } = useCatalog()
  const t = useText()
  const result = useResource(['categories', lang], signal => api.categories(lang, signal), catalogId)
  const [input, setInput] = useState('')
  const [adapter, setAdapter] = useState('')
  const [group, setGroup] = useState('')
  const [hideEmpty, setHideEmpty] = useState(true)
  const [sortHot, setSortHot] = useState(true)
  const [page, setPage] = useState(1)

  const categories = result.data?.categories ?? []
  const adapters = [...new Set(categories.map(category => category.adapter))].filter(Boolean).sort()
  const baseMatched = filterCategories(categories, input, adapter)
  const matched = hideEmpty ? baseMatched.filter(category => category.recipeCount > 0) : baseMatched
  const sections = groupCategoriesByAdapter(matched, sortHot)
  const activeSection = group ? sections.find(s => s.id === group) : undefined
  const pool = activeSection
    ? activeSection.items
    : sortHot
      ? [...matched].sort((a, b) => b.recipeCount - a.recipeCount || a.order - b.order)
      : matched

  const totalPagesRef = useRef(1)
  const { stageRef, cols, pageSize } = usePagedTileGrid(totalPagesRef.current, page, setPage, invertWheel)
  const totalPages = Math.max(1, Math.ceil(pool.length / pageSize))
  totalPagesRef.current = totalPages
  const safePage = Math.min(page, totalPages)
  const pageItems = pool.slice((safePage - 1) * pageSize, safePage * pageSize)
  const paging = { page: safePage, limit: pageSize, total: pool.length }

  return <div className="paged-index-page">
    <div className="idx-bar">
      <input type="search" className="idx-search-input" aria-label={t('filterCategories')} placeholder={t('filterCategories')}
        value={input} onChange={event => { setInput(event.target.value); setPage(1) }} />
      <select aria-label={t('adapter')} value={adapter} onChange={event => { setAdapter(event.target.value); setGroup(''); setPage(1) }}>
        <option value="">{t('allAdapters')}</option>
        {adapters.map(id => <option key={id}>{id}</option>)}
      </select>
      <button type="button" className={`nei-button mini${sortHot ? ' selected' : ''}`} aria-pressed={sortHot}
        onClick={() => { setSortHot(hot => !hot); setPage(1) }}>
        {t(sortHot ? 'sortByRecipes' : 'sortDefault')}
      </button>
      <button type="button" className={`nei-button mini${hideEmpty ? ' selected' : ''}`} aria-pressed={hideEmpty}
        onClick={() => { setHideEmpty(value => !value); setPage(1) }}>
        {t('hideEmptyCategories')}
      </button>
      {result.data && <span className="idx-count" role="status">{t('matchedCategories', {
        count: matched.length.toLocaleString(), total: categories.length.toLocaleString(),
      })}</span>}
      {totalPages > 1 && <Pager data={paging} compact onPage={setPage} />}
    </div>

    {sections.length > 1 && <div className="cat-group-bar" role="group" aria-label={t('categories')}>
      <button type="button" className={`nei-button mini${!activeSection ? ' selected' : ''}`} aria-pressed={!activeSection}
        onClick={() => { setGroup(''); setPage(1) }}>
        {t('all')} <span className="pill-cnt">{matched.length.toLocaleString()}</span>
      </button>
      {sections.map(section => {
        const active = activeSection?.id === section.id
        return (
          <button key={section.id} type="button" className={`nei-button mini${active ? ' selected' : ''}`}
            aria-pressed={active} title={t(section.label)}
            onClick={() => { setGroup(active ? '' : section.id); setPage(1) }}>
            {t(section.pill)} <span className="pill-cnt">{section.items.length.toLocaleString()}</span>
          </button>
        )
      })}
    </div>}

    <div className="tile-wall-stage" ref={stageRef}>
      <QueryState result={result} empty={result.data?.categories.length === 0 ? t('noCategories') : undefined}>
        {pageItems.length > 0 ? <div className="tile-wall paged-wall" style={{ '--tile-cols': cols } as CSSProperties}>
          {pageItems.map(category => (
            <Link to={categoryPath(category.id)} key={category.id}
              className={`block-tile${category.recipeCount === 0 ? ' zero-tile' : ''}`}
              title={`${category.plainName} (${category.adapter}) · ${category.recipeCount.toLocaleString()}`}>
              <span className="tile-badge">{formatCompactCount(category.recipeCount)}</span>
              <span className="tile-pedestal">
                <ItemSprite icon={category} catalogId={catalogId} size={32} category />
              </span>
              <span className="tile-title"><McText text={category.name} /></span>
            </Link>
          ))}
        </div> : result.data && <p className="panel-message">{t('noMatches')}</p>}
      </QueryState>
    </div>

    {result.data && pool.length > 0 && <footer className="paged-index-foot">
      <span>{t('wheelPageHint')}</span>
      {totalPages > 1 && <Pager data={paging} compact onPage={setPage} />}
    </footer>}
  </div>
}

export function CategoryView({ id }: { id: string }) {
  const { catalogId, lang, query, updateQuery, recipeCols } = useCatalog()
  const t = useText()
  const toolbarId = useId()
  const [filterOpen, setFilterOpen] = useState(false)
  const page = pageNumber(query.get('page'))
  const filters = useRecipeFilters()
  const activeFilterCount = countActiveRecipeFilters(query)
  const toolbarExpanded = filterOpen || activeFilterCount > 0
  const scope = ['category recipes', id, lang, filters]
  const result = useResource([...scope, page],
    signal => api.categoryRecipes(id, { lang, ...filters, page, limit: 12 }, signal), catalogId, scope)
  const data = result.data ?? result.previousData
  const paging = data && { ...data, page }
  const multiPage = !!paging && lastPage(paging) > 1
  const changePage = (next: number) => updateQuery({ page: next === 1 ? null : next })
  return <>
    <BreadcrumbBar backTo="/categories" backLabel={t('categories')}
      crumbs={[{ label: t('categories'), to: '/categories' }, { label: data?.category.plainName ?? id }]}
      right={data && t('recipeCount', { count: data.total.toLocaleString(), total: data.category.recipeCount.toLocaleString() })} />
    <PanelTitle section={t('recipeCategory')}>
      {data && <ItemSprite icon={data.category} catalogId={catalogId} size={32} category />}
      <McText text={data?.category.name ?? id} />
    </PanelTitle>
    {!!data?.category.catalysts?.length && <CatalystBanner key={id} catalysts={data.category.catalysts} entities={data.entities} />}
    <div className="recipe-strip-bar">
      {multiPage && <Pager data={paging} compact onPage={changePage} />}
      <RecipeFilterButton open={toolbarExpanded} onToggle={() => setFilterOpen(open => !open)}
        activeCount={activeFilterCount} controls={toolbarId} />
    </div>
    <RecipeToolbar id={toolbarId} open={toolbarExpanded} data={paging} onPage={changePage} showPager={false} />
    <QueryState result={result}>
      {data && <>
        {data.recipes.length === 0 && <p className="panel-message">{t('noRecipes')}</p>}
        <div className="recipe-list-wrap"><div className={`recipe-list${recipeCols === 2 ? ' two-col' : ''}`}>
          {data.recipes.map(recipe => <RecipeCard key={recipe.id} recipe={recipe}
            category={data.category} entities={data.entities} showCatalysts={false} />)}
        </div></div>
        {lastPage(data) > 1 && <Pager data={data} onPage={changePage} />}
      </>}
    </QueryState>
  </>
}
