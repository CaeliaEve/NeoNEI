import type { ComponentProps, ReactNode } from 'react'
import { adapters, voltageTiers, type CategorySummary, type ItemSummary, type Paging, type VoltageTier } from '../api/types'
import { useCatalog, useText } from '../state'
import { ItemSlot } from './ItemSlot'
import { ItemSprite } from './ItemSprite'
import { McText } from './McText'

export function Link({ to, onClick, ...props }: Omit<ComponentProps<'a'>, 'href'> & { to: string }) {
  const { navigate, href } = useCatalog()
  return <a {...props} href={href(to)} onClick={event => {
    onClick?.(event)
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    navigate(to)
  }} />
}

export function PanelTitle({ section, children }: { section?: string; children: ReactNode }) {
  return <header className="panel-title">{section && <div className="eyebrow">{section}</div>}<h1>{children}</h1></header>
}

export function QueryState({ result, empty, children }: {
  result: { loading: boolean; error?: Error; retry: () => void }
  empty?: string
  children?: ReactNode
}) {
  const t = useText()
  if (result.error) return (
    <div className="panel-message" role="alert">
      <p>{result.error.message}</p><button className="nei-button" onClick={result.retry}>{t('retry')}</button>
    </div>
  )
  if (result.loading) return <p className="panel-message" role="status">{t('loading')}</p>
  if (empty) return <p className="panel-message">{empty}</p>
  return <>{children}</>
}

export function Pager({ data, onPage }: { data?: Paging; onPage: (page: number) => void }) {
  const t = useText()
  if (!data) return null
  const last = Math.max(1, Math.ceil(data.total / data.limit))
  return (
    <div className="pager">
      <button className="nei-button" aria-label={t('firstPage')} disabled={data.page <= 1} onClick={() => onPage(1)}>«</button>
      <button className="nei-button" aria-label={t('previousPage')} disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>‹</button>
      <span aria-live="polite">{data.page} / {last}</span>
      <button className="nei-button" aria-label={t('nextPage')} disabled={data.page >= last} onClick={() => onPage(data.page + 1)}>›</button>
      <button className="nei-button" aria-label={t('lastPage')} disabled={data.page >= last} onClick={() => onPage(last)}>»</button>
    </div>
  )
}

export function ItemGrid({ items }: { items: ItemSummary[] }) {
  const { route } = useCatalog()
  return <div className="slot-grid">{items.map(item => (
    <ItemSlot key={item.id} stacks={[{ item }]} selected={route.name === 'item' && route.id === item.id} />
  ))}</div>
}

export function CategoryLabel({ category, count = true }: { category: CategorySummary; count?: boolean }) {
  const { catalogId } = useCatalog()
  return <>
    <ItemSprite icon={category} catalogId={catalogId} size={20} category />
    <span className="entry-name"><McText text={category.name} /></span>
    {count && <span className="entry-count">{category.recipeCount.toLocaleString()}</span>}
  </>
}

export function useRecipeFilters() {
  const { query } = useCatalog()
  const tier = query.get('voltageTier') as VoltageTier | null
  const adapter = query.get('adapter') || ''
  return { adapter: /\s/u.test(adapter) ? '' : adapter, voltageTier: tier && voltageTiers.includes(tier) ? tier : '' as const }
}

export function RecipeFilters() {
  const { updateQuery } = useCatalog()
  const t = useText()
  const { adapter, voltageTier } = useRecipeFilters()
  return (
    <div className="filter-row">
      <label>{t('adapter')}
        <select value={adapter} onChange={event => updateQuery({ adapter: event.target.value, category: null, page: null })}>
          <option value="">{t('allAdapters')}</option>
          {adapters.map(id => <option key={id}>{id}</option>)}
          {adapter && !(adapters as readonly string[]).includes(adapter) && <option>{adapter}</option>}
        </select>
      </label>
      <label>{t('voltage')}
        <select value={voltageTier} onChange={event => updateQuery({ voltageTier: event.target.value, category: null, page: null })}>
          <option value="">{t('allTiers')}</option>
          {voltageTiers.map(tier => <option key={tier}>{tier}</option>)}
        </select>
      </label>
    </div>
  )
}
