import { useId, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import type { CategorySummary, Entities, PlanNode } from '../api/types'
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

function RecipePicker({ node, name, maxTier, close, choose }: {
  node: PlanNode; name: string; maxTier: PlanOptions['maxVoltageTier']; close: () => void; choose: (recipeId: string) => void
}) {
  const { catalogId, lang, setSlot } = useCatalog()
  const t = useText()
  const [page, setPage] = useState(1)
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const result = useResource(['plan producers', node.entityId, page, lang],
    signal => api.itemRecipes(node.entityId, { direction: 'produce', page, limit: 12, lang }, signal), catalogId)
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
            const current = recipe.id === node.recipeId
            const usable = hasPositiveYield(recipe, node.entityId)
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

type TreeContext = {
  entities: Entities; categories: ReadonlyMap<string, CategorySummary>; choices: PlanChoices
  maxTier: PlanOptions['maxVoltageTier']; busy: boolean
  changeRecipe: (id: string, recipeId?: string) => void; toggleBase: (id: string) => void
}

export function PlanTreeNode({ node, tree, depth = 0 }: { node: PlanNode; tree: TreeContext; depth?: number }) {
  const t = useText()
  const [open, setOpen] = useState(depth < 2)
  const [pickerOpen, setPickerOpen] = useState(false)
  const childrenId = useId()
  const { entities, categories, choices, maxTier, busy, changeRecipe, toggleBase } = tree
  const { entityId, children } = node
  const item = refItem(entities, entityId, 'item')
  const base = choices.baseItems.includes(entityId)
  return <li className="plan-node">
    <div className="plan-node-card">
      <div className="plan-node-line">
        {children.length > 0 && <button className="nei-button mini plan-expand" aria-expanded={open} aria-controls={childrenId}
          aria-label={t(open ? 'collapse' : 'expand', { name: item.plainName })} onClick={() => setOpen(value => !value)}>
          {open ? '▾' : '▸'}
        </button>}
        <ItemSlot size={28} stacks={[{ item, amount: node.amount }]} />
        <div className="plan-node-name"><McText text={item.name} /> <b>{formatAmount(node.amount, item.kind)}</b></div>
        <span className="plan-status" data-status={node.status}>{t(node.status)}</span>
      </div>
      {node.recipeId && <div className="plan-node-stats">
        {node.categoryId && <MachineName categoryId={node.categoryId} categories={categories} />}
        {node.adapter && <span className="adapter-tag">{node.adapter}</span>}
        {node.runs !== undefined && <span>{t('runs')}: {number(node.runs)}</span>}
        {node.voltageTier && <VoltageBadge tier={node.voltageTier} />}
        {node.euPerTick != null && <span>{number(node.euPerTick)} EU/t
          {node.durationTicks != null && ` · ${t('totalEu', { amount: number(node.totalEu) })}`}</span>}
        {node.durationTicks != null && <span>{t('duration')}: {ticks(node.durationTicks, t)} · Σ {ticks(node.totalTicks, t)}</span>}
      </div>}
      <div className="plan-node-actions">
        {node.alternativeCount > 1 && <button className="nei-button mini" disabled={busy} onClick={() => setPickerOpen(true)}>
          {t('switchRecipe', { count: node.alternativeCount })}
        </button>}
        {Object.hasOwn(choices.overrides, entityId) && <button className="nei-button mini" disabled={busy}
          onClick={() => changeRecipe(entityId)}>{t('clearOverride')}</button>}
        <button className={`nei-button mini${base ? ' selected' : ''}`} aria-pressed={base} disabled={busy}
          onClick={() => toggleBase(entityId)}>{t(base ? 'unmarkBase' : 'markBase')}</button>
      </div>
    </div>
    {pickerOpen && <RecipePicker node={node} name={item.plainName} maxTier={maxTier} close={() => setPickerOpen(false)}
      choose={recipe => changeRecipe(entityId, recipe)} />}
    {children.length > 0 && <ul className="plan-children" id={childrenId} hidden={!open}>
      {open && children.map((child, index) =>
        <PlanTreeNode key={`${child.entityId}:${index}`} node={child} tree={tree} depth={depth + 1} />)}
    </ul>}
  </li>
}
