import { useId, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import type { CategorySummary, Entities, FlowMode, FlowNodeResult, FlowTimeUnit } from '../api/types'
import { ItemSlot } from '../components/ItemSlot'
import { formatAmount } from '../components/ItemSprite'
import { McText } from '../components/McText'
import { Link, Pager, QueryState } from '../components/Ui'
import { VoltageBadge } from '../components/VoltageBadge'
import { RecipeCard } from '../recipes/RecipeCard'
import { number, refItem, ticks } from '../recipes/parts'
import { categoryPath } from '../routes'
import { useCatalog, useResource, useText } from '../state'
import { fitsVoltage, hasPositiveYield, type PlanChoices, type PlanOptions } from './planner'

export function MachineName({ categoryId, categories }: { categoryId: string; categories: ReadonlyMap<string, CategorySummary> }) {
  return <Link className="plan-machine" to={categoryPath(categoryId)}><McText text={categories.get(categoryId)?.name ?? categoryId} /></Link>
}

function RecipePicker({ entityId, recipeId, name, maxTier, close, choose }: {
  entityId: string; recipeId: string; name: string; maxTier: PlanOptions['maxVoltageTier']; close: () => void; choose: (recipeId: string) => void
}) {
  const { catalogId, lang, setSlot } = useCatalog()
  const t = useText()
  const [page, setPage] = useState(1)
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const result = useResource(['plan producers', entityId, page, lang],
    signal => api.itemRecipes(entityId, { direction: 'produce', page, limit: 12, lang }, signal), catalogId)
  useLayoutEffect(() => {
    const modal = dialog.current
    modal?.showModal()
    return () => modal?.close()
  }, [])
  const dismiss = () => { setSlot(null); close() }
  const data = result.data
  const categories = new Map(data?.categories.map(category => [category.id, category]))
  const recipes = data?.recipes.filter(recipe => fitsVoltage(recipe, maxTier))
  return <dialog ref={dialog} className="nei-panel search-dialog plan-dialog" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); dismiss() }}
    onClick={event => { if (event.target === event.currentTarget) dismiss() }}>
    <div className="search-body">
      <div className="browser-heading"><h2 id={title}>{t('chooseRecipe', { name })}</h2>
        <button type="button" className="nei-button mini" onClick={dismiss}>{t('close')}</button>
      </div>
      <QueryState result={result}>
        <div className="recipe-list">
          {recipes?.map(recipe => {
            const current = recipe.id === recipeId
            const usable = hasPositiveYield(recipe, entityId)
            return <div className="plan-recipe-option" key={recipe.id}>
              <RecipeCard category={categories.get(recipe.category)} recipe={recipe} entities={data!.entities} />
              <button type="button" className={`nei-button${current ? ' selected' : ''}`} disabled={current || !usable}
                onClick={() => { choose(recipe.id); dismiss() }}>
                {t(current ? 'currentRecipe' : usable ? 'useRecipe' : 'noPositiveYield')}
              </button>
            </div>
          })}
        </div>
        {recipes?.length === 0 && <p className="panel-message">{t(maxTier ? 'noTierRecipes' : 'noRecipes')}</p>}
        <Pager data={data} onPage={setPage} />
      </QueryState>
    </div>
  </dialog>
}

export type FlowNodeContext = {
  entities: Entities
  categories: ReadonlyMap<string, CategorySummary>
  choices: PlanChoices
  mode: FlowMode
  timeUnit: FlowTimeUnit
  maxTier: PlanOptions['maxVoltageTier']
  busy: boolean
  cyclicNodeIds: ReadonlySet<string>
  changeRecipe: (id: string, recipeId?: string) => void
  toggleBase: (id: string) => void
}

export function PlanTreeNode({ node, tree }: { node: FlowNodeResult; tree: FlowNodeContext }) {
  const t = useText()
  const [pickerOpen, setPickerOpen] = useState(false)
  const { entities, categories, choices, mode, timeUnit, maxTier, busy, cyclicNodeIds, changeRecipe, toggleBase } = tree
  const primary = node.outputs[0]
  const entityId = primary?.entityId ?? node.id
  const item = refItem(entities, entityId, primary?.kind ?? 'item')
  const base = choices.baseBus.includes(entityId)
  const inCycle = cyclicNodeIds.has(node.id)
  const unitSuffix = mode === 'rate' ? `/${timeUnit}` : ''
  const oc = node.overclock
  return <li className="plan-node">
    <div className="plan-node-card">
      <div className="plan-node-line">
        <ItemSlot size={28} stacks={[{ item, amount: primary?.totalRate ?? node.runs }]} />
        <div className="plan-node-name">
          <McText text={item.name} /> <b>{formatAmount(primary?.totalRate ?? node.runs, item.kind)}{unitSuffix}</b>
        </div>
        {inCycle && <span className="plan-status" data-status="cycle">{t('cycle')}</span>}
        <span className="plan-status" data-status="crafted">{oc.preset}</span>
      </div>
      <div className="plan-node-stats">
        <MachineName categoryId={node.categoryId} categories={categories} />
        <span className="adapter-tag">{node.adapter}</span>
        {oc.voltageTier && <VoltageBadge tier={oc.voltageTier} />}
        {oc.coilTier && <span>{oc.coilTier} ({oc.effectiveHeat}K)</span>}
        {mode === 'rate' ? <>
          {node.exactMachines > 0 && <span>{t('exactMachines')}: {number(node.exactMachines)} ({node.ceilMachines})</span>}
          {node.activeEuPerTick > 0 && <span>{number(node.activeEuPerTick)} / {number(node.peakEuPerTick)} EU/t</span>}
          <span>{t('runs')}: {number(node.runs)}{unitSuffix}</span>
        </> : <>
          <span>{t('runs')}: {number(node.runs)}</span>
          {node.totalTicks > 0 && <span>{t('duration')}: {ticks(node.totalTicks, t)}</span>}
          {node.totalEu > 0 && <span>{t('totalEu', { amount: number(node.totalEu) })}</span>}
        </>}
      </div>
      {primary && <div className="plan-node-actions">
        <button className="nei-button mini" disabled={busy} onClick={() => setPickerOpen(true)}>
          {t('switchRecipe', { count: '…' })}
        </button>
        {Object.hasOwn(choices.overrides, entityId) && <button className="nei-button mini" disabled={busy}
          onClick={() => changeRecipe(entityId)}>{t('clearOverride')}</button>}
        <button className={`nei-button mini${base ? ' selected' : ''}`} aria-pressed={base} disabled={busy}
          onClick={() => toggleBase(entityId)}>{t(base ? 'unmarkBase' : 'markBase')}</button>
      </div>}
    </div>
    {pickerOpen && primary && <RecipePicker entityId={entityId} recipeId={node.recipeId} name={item.plainName} maxTier={maxTier}
      close={() => setPickerOpen(false)} choose={recipe => changeRecipe(entityId, recipe)} />}
  </li>
}
