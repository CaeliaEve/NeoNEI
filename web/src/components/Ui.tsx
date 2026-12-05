import type { ComponentProps, ReactNode } from 'react'
import {
  adapters, recipeSpecials, voltageTiers, type CategorySummary, type ItemSummary, type Paging, type RecipeSpecial, type VoltageTier,
} from '../api/types'
import type { TextKey } from '../i18n'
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

type Tier = VoltageTier | ''
type TierBound = 'minVoltageTier' | 'maxVoltageTier'
const tierValue = (value: string | null): Tier => voltageTiers.find(tier => tier === value) ?? ''
const recipeFilterKeys = ['adapter', 'voltageTier', 'minVoltageTier', 'maxVoltageTier', 'circuit', 'special', 'category'] as const
const clearRecipePage = { category: null, page: null }
export const resetRecipeFilters = {
  ...Object.fromEntries(recipeFilterKeys.map(key => [key, null])),
  page: null,
}

export function parseCircuit(value: string | null) {
  if (!value || !/^\d+$/.test(value)) return undefined
  const number = Number(value)
  return number <= 255 ? number : undefined
}

function voltageRange(min: Tier, max: Tier, changed: TierBound = 'minVoltageTier') {
  if (min && max && voltageTiers.indexOf(min) > voltageTiers.indexOf(max)) {
    if (changed === 'minVoltageTier') max = min
    else min = max
  }
  return { minVoltageTier: min, maxVoltageTier: max }
}

export function parseRecipeFilters(query: URLSearchParams) {
  const adapter = query.get('adapter') ?? ''
  const range = voltageRange(tierValue(query.get('minVoltageTier')), tierValue(query.get('maxVoltageTier')))
  const special = query.get('special')
  return {
    adapter: /\s/u.test(adapter) ? '' : adapter,
    voltageTier: range.minVoltageTier || range.maxVoltageTier ? '' as const : tierValue(query.get('voltageTier')),
    ...range,
    circuit: parseCircuit(query.get('circuit')),
    special: recipeSpecials.find(value => value === special) ?? '' as const,
  }
}

export function changeRecipeTier(filters: ReturnType<typeof parseRecipeFilters>, bound: TierBound, value: string) {
  return {
    ...voltageRange(
      bound === 'minVoltageTier' ? tierValue(value) : filters.minVoltageTier || filters.voltageTier,
      bound === 'maxVoltageTier' ? tierValue(value) : filters.maxVoltageTier || filters.voltageTier,
      bound,
    ),
    voltageTier: null,
    ...clearRecipePage,
  }
}

export function useRecipeFilters() {
  return parseRecipeFilters(useCatalog().query)
}

const specialLabels = {
  cleanroom: 'cleanroom', low_gravity: 'lowGravityFilter', coil: 'heatingCoil', fusion: 'fusion',
  real: 'realOnly', fake: 'displayOnly',
} as const satisfies Record<RecipeSpecial, TextKey>

export function RecipeFilters() {
  const { query, updateQuery } = useCatalog()
  const t = useText()
  const filters = useRecipeFilters()
  const { adapter, voltageTier, circuit, special } = filters
  const active = recipeFilterKeys.some(key => !!query.get(key))
  return (
    <div className="filter-row" role="group" aria-label={t('recipeFilters')}>
      <label>{t('adapter')}
        <select value={adapter} onChange={event => updateQuery({ adapter: event.target.value, ...clearRecipePage })}>
          <option value="">{t('allAdapters')}</option>
          {adapters.map(id => <option key={id}>{id}</option>)}
          {adapter && !(adapters as readonly string[]).includes(adapter) && <option>{adapter}</option>}
        </select>
      </label>
      {(['minVoltageTier', 'maxVoltageTier'] as const).map(bound => (
        <label key={bound}>{t(bound === 'minVoltageTier' ? 'minVoltage' : 'maxVoltage')}
          <select value={filters[bound] || voltageTier}
            onChange={event => updateQuery(changeRecipeTier(filters, bound, event.target.value))}>
            <option value="">{t('allTiers')}</option>
            {voltageTiers.map(tier => <option key={tier}>{tier}</option>)}
          </select>
        </label>
      ))}
      <label>{t('circuit')}
        <input type="number" min={0} max={255} step={1} placeholder="0–24" value={circuit ?? ''}
          onChange={event => {
            const { value, validity } = event.currentTarget
            const next = parseCircuit(value)
            if (next !== undefined || (value === '' && !validity.badInput)) {
              updateQuery({ circuit: next, ...clearRecipePage }, true)
            }
          }} />
      </label>
      <label>{t('recipeSpecial')}
        <select value={special} onChange={event => updateQuery({ special: event.target.value, ...clearRecipePage })}>
          <option value="">{t('all')}</option>
          {(['cleanroom', 'low_gravity', 'coil', 'fusion', 'real', 'fake'] as const).map(value =>
            <option key={value} value={value}>{t(specialLabels[value])}</option>)}
        </select>
      </label>
      {active && <button className="nei-button mini" onClick={() => updateQuery(resetRecipeFilters)}>{t('resetFilters')}</button>}
    </div>
  )
}
