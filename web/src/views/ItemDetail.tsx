import { useEffect, useId, useState } from 'react'
import { api } from '../api/client'
import type { Direction, ItemDetail as Item } from '../api/types'
import { ItemSlot } from '../components/ItemSlot'
import { McText } from '../components/McText'
import { BreadcrumbBar, CatalystBanner, CategoryLabel, Link, Pager, QueryState, RecipeToolbar, useRecipeFilters } from '../components/Ui'
import { domainName } from '../i18n'
import { RecipeCard } from '../recipes/RecipeCard'
import { domainPath, pageNumber, withQuery } from '../routes'
import { useCatalog, useResource, useText } from '../state'

function ItemMeta({ item }: { item: Item }) {
  const t = useText()
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const lore = item.tooltip?.length ?? 0
  const uuidGroup = item.groupKey ? /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item.groupKey) : false
  const chips = [
    ...item.ores.map(ore => <Link to={`/ores/${encodeURIComponent(ore)}`} key={`ore:${ore}`} className="text-chip">{ore}</Link>),
    ...item.domains.map(record => <Link to={domainPath(record.domain, record.id)} className="text-chip" key={`${record.domain}:${record.id}`}
      title={domainName(t, record.domain)}><McText text={record.name} /></Link>),
    ...(item.groupKey ? [<Link to={`/groups/${encodeURIComponent(item.groupKey)}`} key="group" className="text-chip"
      title={`${t('group')}: ${item.groupKey}`}>
      {uuidGroup ? t('groups') : `${t('group')}: ${item.groupKey}`}
    </Link>] : []),
  ]
  if (!lore && !chips.length) return null
  return <div className="item-meta">
    <div className="item-meta-summary">
      <button className="nei-button mini" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(value => !value)}>
        {expanded ? '▾' : '▸'} {t(expanded ? 'collapseDetails' : 'expandDetails')}{' '}
        {t('detailCounts', { lore, ores: item.ores.length, domains: item.domains.length })}
      </button>
      {!expanded && <div className="item-meta-preview">
        {chips.slice(0, 3)}
        {chips.length > 3 && <span className="entry-count">+{chips.length - 3}</span>}
      </div>}
    </div>
    <div className="item-meta-body" id={id} hidden={!expanded}>
      {expanded && <>
        {lore > 0 && <div className="item-lore">{item.tooltip?.map((line, index) => <div key={index}><McText text={line} /></div>)}</div>}
        {chips.length > 0 && <div className="item-links">{chips}</div>}
      </>}
    </div>
  </div>
}

export function ItemDetail({ id }: { id: string }) {
  const { catalogId, lang, query, updateQuery, visitItem, bookmarks, toggleBookmark, recipeCols } = useCatalog()
  const t = useText()
  const result = useResource(['item', id, lang], signal => api.item(id, lang, signal), catalogId)
  const item = result.data
  const direction: Direction = query.get('direction') === 'use' ? 'use' : 'produce'
  const category = query.get('category') ?? ''
  const page = pageNumber(query.get('page'))
  const filters = useRecipeFilters()
  const recipeScope = ['item recipes', id, direction, filters, lang]
  const recipes = useResource([...recipeScope, category, page],
    signal => api.itemRecipes(id, { lang, direction, category, ...filters, page, limit: 12 }, signal), catalogId, recipeScope)
  const list = recipes.data
  const source = list ?? recipes.previousData
  const facets = source?.categories ?? []
  const categories = new Map(facets.map(entry => [entry.id, entry]))
  const selectedCategory = categories.get(category)
  const catalysts = selectedCategory?.catalysts
  const paging = list ?? (source && {
    page, limit: source.limit,
    total: category ? selectedCategory?.recipeCount ?? 0 : facets.reduce((sum, entry) => sum + entry.recipeCount, 0),
  })
  const saved = bookmarks.some(entry => entry.id === id)
  const chooseCategory = (next: string) => updateQuery({ category: next || null, page: null })
  useEffect(() => { if (item) visitItem(item) }, [item, visitItem])

  return <QueryState result={result}>{item && <>
    <BreadcrumbBar backTo="/" backLabel={t('inventory')}
      crumbs={[{ label: t(item.kind) }, ...(item.modId ? [{ label: item.modId }] : []), { label: item.plainName }]}
      right={<code>{item.key}</code>} />
    <header className="item-heading">
      <ItemSlot stacks={[{ item, lines: item.tooltip }]} size={44} />
      <div className="item-name">
        <h1><McText text={item.name} /></h1>
        <div className="muted item-subtitle">{item.kind === 'fluid'
          ? `${item.temperature} K${item.isGas ? ` · ${t('gas')}` : ''}`
          : t('stackLimit', { count: item.stackLimit })}</div>
      </div>
      <div className="item-primary-actions">
        <div className="recipe-direction" role="group" aria-label={t('recipeDirection')}>
          {(['produce', 'use'] as const).map(value => (
            <button key={value} className={`nei-button${direction === value ? ' selected' : ''}`} aria-pressed={direction === value}
              onClick={() => updateQuery({ direction: value, category: null, page: null })}>
              <kbd>{value === 'use' ? 'U' : 'R'}</kbd> {t(value === 'use' ? 'uses' : 'recipes')}
              <b>{item.recipeSummary[value === 'use' ? 'useCount' : 'produceCount'].toLocaleString()}</b>
            </button>
          ))}
        </div>
        <button className={`nei-button${saved ? ' selected' : ''}`} aria-pressed={saved} onClick={() => toggleBookmark(item)}>
          ★ {t(saved ? 'bookmarked' : 'bookmark')}
        </button>
        <Link className="nei-button" to={withQuery('/plan', { target: id })}>▨ {t('planItem')} <kbd>P</kbd></Link>
      </div>
    </header>
    <ItemMeta key={id} item={item} />
    {(categories.size > 0 || category) && <div className="category-switcher">
      <div className="cat-strip" role="group" aria-label={t('categories')}>
        <button className={`nei-button${category ? '' : ' selected'}`} aria-pressed={!category} onClick={() => chooseCategory('')}>
          {t('allCategories')}
        </button>
        {facets.map(entry => <button key={entry.id} className={`nei-button${category === entry.id ? ' selected' : ''}`}
          aria-pressed={category === entry.id} onClick={() => chooseCategory(entry.id)}>
          <CategoryLabel category={entry} />
        </button>)}
      </div>
      {categories.size > 6 && <select className="category-jump" aria-label={t('allCategoriesJump', { count: categories.size })}
        value={categories.has(category) ? category : ''} onChange={event => chooseCategory(event.target.value)}>
        <option value="">{t('allCategoriesJump', { count: categories.size })}</option>
        {facets.map(entry => <option key={entry.id} value={entry.id}>{entry.plainName}</option>)}
      </select>}
    </div>}
    <RecipeToolbar data={paging} onPage={next => updateQuery({ page: next === 1 ? null : next })} />
    {source && !!catalysts?.length && <CatalystBanner key={category} catalysts={catalysts} entities={source.entities} />}
    <QueryState result={recipes}>{list && <>
      {list.recipes.length === 0 && <p className="panel-message">{t('noRecipes')}</p>}
      <div className="recipe-list-wrap"><div className={`recipe-list${recipeCols === 2 ? ' two-col' : ''}`}>
        {list.recipes.map(recipe => <RecipeCard key={recipe.id} recipe={recipe} entities={list.entities}
          showCatalysts={!category} category={categories.get(recipe.category)} />)}
      </div></div>
      <Pager data={list} onPage={next => updateQuery({ page: next === 1 ? null : next })} />
    </>}</QueryState>
  </>}</QueryState>
}
