import { useId, useState } from 'react'
import { api } from '../api/client'
import type { CategorySummary } from '../api/types'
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

export function filterCategories(categories: CategorySummary[], input: string, adapter: string) {
  const term = input.trim().toLowerCase()
  return categories.filter(category => (!adapter || category.adapter === adapter)
    && (!term || [category.name, category.plainName, category.id, category.handler].some(value => value.toLowerCase().includes(term))))
}

export function formatCompactCount(count: number): string {
  if (count >= 1000) return `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return String(count)
}

const adapterSectionSpecs: { id: string; label: TextKey; adapters?: readonly string[] }[] = [
  { id: 'gt5u', label: 'catGroupGt5u', adapters: ['gt5u'] },
  { id: 'vanilla', label: 'catGroupVanilla', adapters: ['vanilla_crafting'] },
  { id: 'ae2', label: 'catGroupAe2', adapters: ['ae2'] },
  { id: 'tc4', label: 'catGroupTc4', adapters: ['tc4'] },
  { id: 'forestry', label: 'catGroupForestry', adapters: ['forestry', 'gendustry', 'binnie'] },
  { id: 'tconstruct', label: 'catGroupTinkers', adapters: ['tconstruct'] },
  { id: 'magic', label: 'catGroupMagic', adapters: ['botania', 'bloodmagic', 'witchery'] },
  { id: 'other', label: 'catGroupOther' },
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
    return [{ id: spec.id, label: spec.label, items: ordered, totalRecipes }]
  })
}

export function CategoryIndex() {
  const { catalogId, lang } = useCatalog()
  const t = useText()
  const result = useResource(['categories', lang], signal => api.categories(lang, signal), catalogId)
  const [input, setInput] = useState('')
  const [adapter, setAdapter] = useState('')
  const [hideEmpty, setHideEmpty] = useState(true)
  const [sortHot, setSortHot] = useState(true)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const categories = result.data?.categories ?? []
  const adapters = [...new Set(categories.map(category => category.adapter))].filter(Boolean).sort()
  const baseMatched = filterCategories(categories, input, adapter)
  const matched = hideEmpty ? baseMatched.filter(category => category.recipeCount > 0) : baseMatched
  const sections = groupCategoriesByAdapter(matched, sortHot)

  return <>
    <div className="idx-bar">
      <input type="search" className="idx-search-input" aria-label={t('filterCategories')} placeholder={t('filterCategories')}
        value={input} onChange={event => setInput(event.target.value)} />
      <select aria-label={t('adapter')} value={adapter} onChange={event => setAdapter(event.target.value)}>
        <option value="">{t('allAdapters')}</option>
        {adapters.map(id => <option key={id}>{id}</option>)}
      </select>
      <button type="button" className={`nei-button mini${sortHot ? ' selected' : ''}`} aria-pressed={sortHot}
        onClick={() => setSortHot(hot => !hot)}>
        {t(sortHot ? 'sortByRecipes' : 'sortDefault')}
      </button>
      <button type="button" className={`nei-button mini${hideEmpty ? ' selected' : ''}`} aria-pressed={hideEmpty}
        onClick={() => setHideEmpty(value => !value)}>
        {t('hideEmptyCategories')}
      </button>
      {result.data && <span className="idx-count" role="status">{t('matchedCategories', {
        count: matched.length.toLocaleString(), total: categories.length.toLocaleString(),
      })}</span>}
    </div>
    <QueryState result={result} empty={result.data?.categories.length === 0 ? t('noCategories') : undefined}>
      <div className="tile-sections">
        {sections.map(section => {
          const isCollapsed = !!collapsed[section.id]
          const leadIcon = section.items.find(item => item.iconAtlas != null) ?? section.items[0]
          return (
            <section className="tile-section" key={section.id}>
              <button type="button" className="sec-head" aria-expanded={!isCollapsed}
                onClick={() => setCollapsed(prev => ({ ...prev, [section.id]: !prev[section.id] }))}>
                <span aria-hidden="true">{isCollapsed ? '▸' : '▾'}</span>
                {leadIcon && <ItemSprite icon={leadIcon} catalogId={catalogId} size={16} category />}
                <span>{t(section.label)}</span>
                <span className="sec-meta">{t('sectionStats', {
                  cats: section.items.length.toLocaleString(),
                  recipes: section.totalRecipes.toLocaleString(),
                })}</span>
              </button>
              {!isCollapsed && <div className="tile-wall">
                {section.items.map(category => (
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
              </div>}
            </section>
          )
        })}
      </div>
      {result.data && matched.length === 0 && <p className="panel-message">{t('noMatches')}</p>}
    </QueryState>
  </>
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
