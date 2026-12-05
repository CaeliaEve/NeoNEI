import { useEffect } from 'react'
import { api } from '../api/client'
import type { Direction } from '../api/types'
import { ItemSlot } from '../components/ItemSlot'
import { McText } from '../components/McText'
import { CategoryLabel, Link, Pager, QueryState, RecipeFilters, useRecipeFilters } from '../components/Ui'
import { domainName } from '../i18n'
import { RecipeCard } from '../recipes/RecipeCard'
import { domainPath, pageNumber, withQuery } from '../routes'
import { useCatalog, useResource, useText } from '../state'

export function ItemDetail({ id }: { id: string }) {
  const { catalogId, lang, query, updateQuery, visitItem, bookmarks, toggleBookmark } = useCatalog()
  const t = useText()
  const result = useResource(['item', id, lang], signal => api.item(id, lang, signal), catalogId)
  const item = result.data
  const direction: Direction = query.get('direction') === 'use' ? 'use' : 'produce'
  const category = query.get('category') ?? ''
  const page = pageNumber(query.get('page'))
  const filters = useRecipeFilters()
  const recipes = useResource(['item recipes', id, direction, category, filters, page, lang],
    signal => api.itemRecipes(id, { lang, direction, category, ...filters, page, limit: 12 }, signal), catalogId)
  const list = recipes.data
  const categories = new Map(list?.categories.map(entry => [entry.id, entry]))
  const saved = bookmarks.some(entry => entry.id === id)
  useEffect(() => { if (item) visitItem(item) }, [item, visitItem])

  return <QueryState result={result}>{item && <>
    <header className="item-heading">
      <ItemSlot stacks={[{ item, lines: item.tooltip }]} size={48} />
      <div className="item-name">
        <div className="eyebrow">{t(item.kind)} {item.modId && ` / ${item.modId}`}</div>
        <h1><McText text={item.name} /></h1>
        <div className="item-key">{item.key}</div>
      </div>
    </header>
    <div className="item-actions">
      <button className={`nei-button${saved ? ' selected' : ''}`} aria-pressed={saved} onClick={() => toggleBookmark(item)}>
        {saved ? '★' : '☆'} {t(saved ? 'bookmarked' : 'bookmark')}
      </button>
      <Link className="nei-button" to={withQuery('/plan', { target: id })}>{t('planner')} <kbd>P</kbd></Link>
      {item.kind === 'fluid' && <span className="muted">{item.temperature} K{item.isGas ? ` · ${t('gas')}` : ''}</span>}
    </div>
    {item.tooltip?.length ? <div className="item-lore">{item.tooltip.map((line, index) => <div key={index}><McText text={line} /></div>)}</div> : null}
    {(item.ores.length > 0 || item.groupKey || item.domains.length > 0) && <div className="item-links">
      {item.ores.map(ore => <Link to={`/ores/${encodeURIComponent(ore)}`} key={ore} className="text-chip">{ore}</Link>)}
      {item.groupKey && <Link to={`/groups/${encodeURIComponent(item.groupKey)}`} className="text-chip">{t('group')}: {item.groupKey}</Link>}
      {item.domains.map(record => <Link to={domainPath(record.domain, record.id)} className="text-chip" key={`${record.domain}:${record.id}`}
        title={domainName(t, record.domain)}><McText text={record.name} /></Link>)}
    </div>}
    <div className="recipe-direction" role="group" aria-label={t('recipeDirection')}>
      {(['produce', 'use'] as const).map(value => (
        <button key={value} className={`nei-button${direction === value ? ' selected' : ''}`} aria-pressed={direction === value}
          onClick={() => updateQuery({ direction: value, category: null, page: null })}>
          <kbd>{value === 'use' ? 'U' : 'R'}</kbd> {t(value === 'use' ? 'uses' : 'recipes')}
          <b>{item.recipeSummary[value === 'use' ? 'useCount' : 'produceCount'].toLocaleString()}</b>
        </button>
      ))}
    </div>
    <RecipeFilters />
    <QueryState result={recipes}>{list && <>
      {(list.categories.length > 0 || category) && <div className="category-tabs" role="group" aria-label={t('categories')}>
        <button className={`nei-button${category ? '' : ' selected'}`} aria-pressed={!category} onClick={() => updateQuery({ category: null, page: null })}>
          {t('allCategories')}
        </button>
        {list.categories.map(entry => <button key={entry.id} className={`nei-button${category === entry.id ? ' selected' : ''}`}
          aria-pressed={category === entry.id} onClick={() => updateQuery({ category: entry.id, page: null })}>
          <CategoryLabel category={entry} />
        </button>)}
      </div>}
      {list.recipes.length === 0 && <p className="panel-message">{t('noRecipes')}</p>}
      <div className="recipe-list">{list.recipes.map(recipe => <RecipeCard key={recipe.id} recipe={recipe} entities={list.entities}
        category={categories.get(recipe.category)} />)}</div>
      <Pager data={list} onPage={next => updateQuery({ page: next === 1 ? null : next })} />
    </>}</QueryState>
  </>}</QueryState>
}
