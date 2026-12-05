import { useCallback, useEffect, useId, useState, type ComponentProps, type ReactNode } from 'react'
import {
  adapters, recipeSpecials, voltageTiers, type CategorySummary, type Entities, type ItemSummary, type Paging, type RecipeSpecial, type VoltageTier,
} from '../api/types'
import type { TextKey } from '../i18n'
import { refItem } from '../recipes/parts'
import { useCatalog, useText } from '../state'
import { ItemSlot } from './ItemSlot'
import { ItemSprite } from './ItemSprite'
import { McText } from './McText'
import { SpriteCanvas } from './SpriteCanvas'

export function Link({ to, preserve = true, onClick, ...props }: Omit<ComponentProps<'a'>, 'href'> & { to: string; preserve?: boolean }) {
  const { navigate, href } = useCatalog()
  return <a {...props} href={preserve ? href(to) : to} onClick={event => {
    onClick?.(event)
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    navigate(to, preserve)
  }} />
}

export function PanelTitle({ section, children }: { section?: string; children: ReactNode }) {
  return <header className="panel-title">{section && <div className="eyebrow">{section}</div>}<h1>{children}</h1></header>
}

export function BreadcrumbBar({ backTo, backLabel, crumbs, right }: {
  backTo: string; backLabel: string; crumbs: { label: string; to?: string }[]; right?: ReactNode
}) {
  const { back, canBack, navigate } = useCatalog()
  const t = useText()
  return <div className="breadcrumb-bar">
    <button className="nei-button mini" title={canBack ? t('back') : backLabel}
      onClick={() => canBack ? back() : navigate(backTo)}>‹ {t('back')}</button>
    <nav aria-label={t('breadcrumbs')}>
      <ol>{crumbs.map(({ label, to }, index) => (
        <li key={index}>{index > 0 && <span aria-hidden="true">/</span>}
          {to ? <Link to={to}>{label}</Link> : <span aria-current={index === crumbs.length - 1 ? 'page' : undefined}>{label}</span>}
        </li>
      ))}</ol>
    </nav>
    {right && <div className="breadcrumb-readout">{right}</div>}
  </div>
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

export const lastPage = (data: Paging) => Math.max(1, Math.ceil(data.total / data.limit))

export function clampPageInput(draft: string, current: number, last: number) {
  const value = Number(draft)
  return draft.trim() && Number.isFinite(value) ? Math.max(1, Math.min(last, Math.trunc(value))) : current
}

function PageInput({ page, last, onPage }: { page: number; last: number; onPage: (page: number) => void }) {
  const t = useText()
  const [draft, setDraft] = useState(String(page))
  useEffect(() => setDraft(String(page)), [page])
  return <input type="number" className="pager-input" min={1} max={last} aria-label={t('pageNumber')} value={draft}
    onChange={event => setDraft(event.target.value)}
    onKeyDown={event => {
      if (event.key === 'Enter') {
        event.preventDefault()
        event.currentTarget.blur()
      }
    }}
    onBlur={event => {
      const next = clampPageInput(event.currentTarget.value, page, last)
      setDraft(String(next))
      if (next !== page) onPage(next)
    }} />
}

export function Pager({ data, compact, onPage }: { data?: Paging; compact?: boolean; onPage: (page: number) => void }) {
  const t = useText()
  if (!data) return null
  const last = lastPage(data)
  return (
    <div className={`pager${compact ? ' pager-compact' : ''}`}>
      <button className="nei-button" aria-label={t('firstPage')} disabled={data.page <= 1} onClick={() => onPage(1)}>«</button>
      <button className="nei-button" aria-label={t('previousPage')} disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>‹</button>
      <PageInput page={data.page} last={last} onPage={onPage} />
      <span aria-live="polite">/ {last}</span>
      <button className="nei-button" aria-label={t('nextPage')} disabled={data.page >= last} onClick={() => onPage(data.page + 1)}>›</button>
      <button className="nei-button" aria-label={t('lastPage')} disabled={data.page >= last} onClick={() => onPage(last)}>»</button>
    </div>
  )
}

export function CatalystBanner({ catalysts, entities, initialLimit = 12 }: {
  catalysts: string[]; entities: Entities; initialLimit?: number
}) {
  const t = useText()
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const remaining = catalysts.length - initialLimit
  if (!catalysts.length) return null
  const visible = expanded ? catalysts : catalysts.slice(0, initialLimit)
  return <div className="recipe-catalysts catalyst-banner">
    <span>{t('machineCatalysts')}</span>
    <div className="catalyst-slots" id={id}>{visible.map((key, index) => (
      <ItemSlot key={`${key}:${index}`} size={24} stacks={[{ item: refItem(entities, key, 'item'), notes: [t('categoryCatalyst')] }]} />
    ))}</div>
    {remaining > 0 && <button className="nei-button mini" aria-expanded={expanded} aria-controls={id}
      aria-label={expanded ? t('collapseCatalysts') : t('expandCatalysts', { count: remaining })}
      onClick={() => setExpanded(value => !value)}>{expanded ? '▴' : `+${remaining}`}</button>}
  </div>
}

export function FilterIcon() {
  return (
    <svg className="filter-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path fill="currentColor" d="M2 2h12v2h-2v2h-2v2H9v6H7V8H6V6H4V4H2z" />
    </svg>
  )
}

export function RecipeFilterButton({ open, onToggle, activeCount, controls }: {
  open: boolean; onToggle: () => void; activeCount: number; controls: string
}) {
  const t = useText()
  return (
    <button type="button" className={`nei-button mini filter-toggle-btn${open || activeCount > 0 ? ' selected' : ''}`}
      aria-expanded={open} aria-controls={controls} onClick={onToggle}>
      <FilterIcon /> {t('filterToggle')}{activeCount > 0 ? ` (${activeCount})` : ''}{' '}
      <span aria-hidden="true">{open ? '▴' : '▾'}</span>
    </button>
  )
}

export function RecipeToolbar({ data, onPage, open = true, showPager = true, id }: {
  data?: Paging; onPage: (page: number) => void; open?: boolean; showPager?: boolean; id?: string
}) {
  const { recipeCols, setRecipeCols } = useCatalog()
  const t = useText()
  if (!open) return null
  const multiPage = !!data && lastPage(data) > 1
  return <div className="recipe-toolbar" id={id}>
    <RecipeFilters />
    <div className="recipe-toolbar-actions">
      <button type="button" className="nei-button mini" onClick={() => setRecipeCols(recipeCols === 2 ? 1 : 2)}>
        {t(recipeCols === 2 ? 'twoColumns' : 'oneColumn')}
      </button>
      {showPager && multiPage && <Pager data={data} compact onPage={onPage} />}
    </div>
  </div>
}

export function ItemGrid({ items, byPosition = false, canvasSprites = false }: {
  items: ItemSummary[]; byPosition?: boolean; canvasSprites?: boolean
}) {
  const { route, catalogId, animations } = useCatalog()
  const [canvasUnavailable, setCanvasUnavailable] = useState(false)
  const disableCanvas = useCallback(() => setCanvasUnavailable(true), [])
  const batched = canvasSprites && !canvasUnavailable
  return <div className={`slot-grid${batched ? ' slot-grid-batched' : ''}`}>
    {items.map((item, index) => (
      <ItemSlot key={byPosition ? index : item.id} stacks={[{ item }]}
        selected={route.name === 'item' && route.id === item.id} hideSprite={batched} />
    ))}
    {batched && <SpriteCanvas items={items} catalogId={catalogId} animations={animations} onUnavailable={disableCanvas} />}
  </div>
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
const recipeFilterControlKeys = ['adapter', 'voltageTier', 'minVoltageTier', 'maxVoltageTier', 'circuit', 'special'] as const
const recipeFilterKeys = [...recipeFilterControlKeys, 'category'] as const
const clearRecipePage = { category: null, page: null }
export const resetRecipeFilters = {
  ...Object.fromEntries(recipeFilterKeys.map(key => [key, null])),
  page: null,
}

export function countActiveRecipeFilters(query: URLSearchParams): number {
  const parsed = parseRecipeFilters(query)
  return Number(!!parsed.adapter)
    + Number(!!(parsed.voltageTier || parsed.minVoltageTier || parsed.maxVoltageTier))
    + Number(parsed.circuit !== undefined)
    + Number(!!parsed.special)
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
