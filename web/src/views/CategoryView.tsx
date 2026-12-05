import { useId, useState } from 'react'
import { api } from '../api/client'
import type { CategorySummary } from '../api/types'
import { McText } from '../components/McText'
import { ItemSprite } from '../components/ItemSprite'
import {
  BreadcrumbBar, CatalystBanner, CategoryLabel, countActiveRecipeFilters, lastPage, Link, Pager, PanelTitle, QueryState,
  RecipeFilterButton, RecipeToolbar, useRecipeFilters,
} from '../components/Ui'
import { RecipeCard } from '../recipes/RecipeCard'
import { categoryPath, pageNumber } from '../routes'
import { useCatalog, useResource, useText } from '../state'

export function filterCategories(categories: CategorySummary[], input: string, adapter: string) {
  const term = input.trim().toLowerCase()
  return categories.filter(category => (!adapter || category.adapter === adapter)
    && (!term || [category.name, category.plainName, category.id, category.handler].some(value => value.toLowerCase().includes(term))))
}

export function CategoryIndex() {
  const { catalogId, lang } = useCatalog()
  const t = useText()
  const result = useResource(['categories', lang], signal => api.categories(lang, signal), catalogId)
  const [input, setInput] = useState('')
  const [adapter, setAdapter] = useState('')
  const categories = result.data?.categories ?? []
  const adapters = [...new Set(categories.map(category => category.adapter))].filter(Boolean).sort()
  const matched = filterCategories(categories, input, adapter)
  return <>
    <PanelTitle section={t('neiIndex')}>{t('categories')}</PanelTitle>
    <div className="category-index-controls">
      <input type="search" aria-label={t('filterCategories')} placeholder={t('filterCategories')}
        value={input} onChange={event => setInput(event.target.value)} />
      <select aria-label={t('adapter')} value={adapter} onChange={event => setAdapter(event.target.value)}>
        <option value="">{t('allAdapters')}</option>
        {adapters.map(id => <option key={id}>{id}</option>)}
      </select>
      {result.data && <span className="count-line" role="status">{t('matchedCategories', {
        count: matched.length.toLocaleString(), total: categories.length.toLocaleString(),
      })}</span>}
    </div>
    <QueryState result={result} empty={result.data?.categories.length === 0 ? t('noCategories') : undefined}>
      <div className="entry-list">{matched.map(category => (
        <Link to={categoryPath(category.id)} key={category.id} className="entry"><CategoryLabel category={category} /></Link>
      ))}</div>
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
