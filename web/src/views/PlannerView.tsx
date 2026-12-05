import { useEffect, useId, useState, type KeyboardEvent } from 'react'
import { api } from '../api/client'
import { voltageTiers, type CategorySummary, type PlanResult } from '../api/types'
import { parseModQuery } from '../components/ItemBrowser'
import { ItemSlot } from '../components/ItemSlot'
import { formatAmount, ItemSprite } from '../components/ItemSprite'
import { McText } from '../components/McText'
import { PanelTitle, QueryState } from '../components/Ui'
import { VoltageBadge } from '../components/VoltageBadge'
import { number, refItem, ticks } from '../recipes/parts'
import { useCatalog, useDebounced, useResource, useText } from '../state'
import { MachineName, PlanTreeNode } from './PlanTreeNode'
import { defaultPlanOptions, emptyPlanChoices, makePlanRequest, setRecipeOverride, toggleBaseItem, type PlanOptions } from './planner'

function PlanTarget({ target }: { target: string }) {
  const { catalogId, lang, updateQuery } = useCatalog()
  const t = useText()
  const [text, setText] = useState('')
  const delayed = useDebounced(text.trim())
  const pending = text.trim() !== delayed
  const { q, mod } = parseModQuery(delayed)
  const current = useResource(target ? ['plan target', target, lang] : null, signal => api.item(target, lang, signal), catalogId)
  const choices = useResource(delayed && !pending ? ['plan target search', delayed, lang] : null,
    signal => api.items({ lang, q, mod, sort: 'relevance', limit: 12 }, signal), catalogId)
  const item = current.data
  return <>
    <div className="plan-target">
      <ItemSlot size={40} stacks={item ? [{ item, lines: item.tooltip }] : []} />
      <div><h2>{t('target')}</h2>
        {target ? <QueryState result={current}>{item && <McText text={item.name} />}</QueryState>
          : <p className="muted">{t('targetHint')}</p>}
      </div>
    </div>
    <label className="index-search">{t('findTarget')}<input type="search" value={text} autoComplete="off"
      onChange={event => setText(event.target.value)} placeholder={t('browserPlaceholder')} /></label>
    {text.trim() && <QueryState result={choices} empty={!catalogId ? t('waiting') : pending ? t('searching')
      : choices.data?.items.length === 0 ? t('noMatches') : undefined}>
      <div className="entry-list plan-target-results">
        {choices.data?.items.map(option => <button type="button" className="entry" key={option.id}
          onClick={() => { updateQuery({ target: option.id }); setText('') }}>
          <ItemSprite icon={option} kind={option.kind} size={20} catalogId={catalogId} />
          <span className="entry-name"><McText text={option.name} /></span><small>{option.modId}</small>
        </button>)}
      </div>
    </QueryState>}
  </>
}

const tabs = ['rawInputs', 'catalysts', 'byproducts', 'machines'] as const
function Summary({ plan, categories }: { plan: PlanResult; categories: ReadonlyMap<string, CategorySummary> }) {
  const t = useText()
  const [tab, setTab] = useState<(typeof tabs)[number]>('rawInputs')
  const [checked, setChecked] = useState<ReadonlyMap<string, number>>(() => new Map())
  const id = useId()
  const tabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
      : event.key === 'ArrowRight' ? (index + 1) % tabs.length : -1
    if (next === -1) return
    event.preventDefault()
    setTab(tabs[next])
    document.getElementById(`${id}-${tabs[next]}`)?.focus()
  }
  return <section className="plan-pane">
    <h2>{t('totals')}</h2>
    <div className="category-tabs" role="tablist" aria-label={t('totals')}>
      {tabs.map((key, index) => <button key={key} id={`${id}-${key}`} className={`nei-button mini${tab === key ? ' selected' : ''}`}
        type="button" role="tab" aria-selected={tab === key} aria-controls={`${id}-panel`} tabIndex={tab === key ? 0 : -1}
        onKeyDown={event => tabKey(event, index)} onClick={() => setTab(key)}>{t(key)} <b>{plan[key].length}</b></button>)}
    </div>
    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} tabIndex={0}>
      {!plan[tab].length && <p className="panel-message">{t('nothingHere')}</p>}
      {tab === 'machines' ? <ul className="plan-summary">{plan.machines.map(machine =>
        <li className="plan-summary-machine" key={`${machine.categoryId}:${machine.adapter}`}>
          <MachineName categoryId={machine.categoryId} categories={categories} /> <span className="adapter-tag">{machine.adapter}</span>
          <div className="plan-node-stats">{machine.maxVoltageTier && <VoltageBadge tier={machine.maxVoltageTier} />}
            <span>{t('runs')}: {number(machine.runs)}</span><span>{ticks(machine.totalTicks, t)}</span>
            <span>{t('totalEu', { amount: number(machine.totalEu) })}</span>
          </div>
        </li>)}</ul> : <ul className="plan-summary">{plan[tab].map(material => {
        const { entityId, kind, amount } = material
        const item = refItem(plan.entities, entityId, kind)
        const ticked = tab === 'rawInputs' && checked.get(entityId) === amount
        return <li className={ticked ? 'shopping-checked' : undefined} key={entityId}>
          {tab === 'rawInputs' && <input type="checkbox" aria-label={item.plainName} checked={ticked} onChange={() => setChecked(old => {
            const next = new Map(old)
            if (ticked) next.delete(entityId)
            else next.set(entityId, amount)
            return next
          })} />}
          <ItemSlot size={24} stacks={[{ item, amount }]} />
          <span className="entry-name"><McText text={item.name} /></span><b>{formatAmount(amount, kind)}</b>
        </li>
      })}</ul>}
    </div>
  </section>
}

export function PlannerView() {
  const { catalogId, lang, query } = useCatalog()
  const t = useText()
  const target = query.get('target') ?? ''
  const [amount, setAmount] = useState(String(defaultPlanOptions.amount))
  const [depth, setDepth] = useState(String(defaultPlanOptions.maxDepth))
  const [nodes, setNodes] = useState(String(defaultPlanOptions.maxNodes))
  const [maxTier, setMaxTier] = useState<PlanOptions['maxVoltageTier']>('')
  const [options, setOptions] = useState(defaultPlanOptions)
  const [choices, setChoices] = useState(emptyPlanChoices)
  const [previous, setPrevious] = useState<{ plan: PlanResult; lang: string }>()
  const request = makePlanRequest(target, lang, options, choices)
  const result = useResource(target ? ['plan', request] : null, signal => api.plan(request, signal), catalogId)
  const listed = useResource(['categories', lang], signal => api.categories(lang, signal), catalogId)
  const categories = new Map(listed.data?.categories.map(category => [category.id, category]))
  const plan = result.data ?? (result.loading && previous?.plan.target === target && previous.lang === lang ? previous.plan : undefined)
  useEffect(() => {
    if (result.data) setPrevious({ plan: result.data, lang })
  }, [result.data, lang])
  const overrideCount = Object.keys(choices.overrides).length
  const apply = (nextAmount: number) => setOptions({ amount: nextAmount, maxVoltageTier: maxTier, maxDepth: Number(depth), maxNodes: Number(nodes) })
  const exportPlan = () => {
    if (!result.data) return
    const blob = new Blob([JSON.stringify({ request, ...result.data }, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `neonei-plan-${target.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <>
    <PanelTitle section={t('workbench')}>{t('planner')}</PanelTitle>
    <PlanTarget target={target} />
    <form className="plan-controls" onSubmit={event => { event.preventDefault(); apply(Number(amount)) }}>
      <div className="plan-fields">
        <label>{t('amount')}<input type="number" min={Number.MIN_VALUE} max={1e9} step="any" required value={amount}
          onChange={event => setAmount(event.target.value)} /></label>
        <div className="plan-presets" role="group" aria-label={t('amountPresets')}>
          {[1, 16, 64, 1000].map(value => <button className={`nei-button mini${Number(amount) === value ? ' selected' : ''}`}
            type="button" key={value} onClick={() => {
              setAmount(String(value))
              const valid = Number.isInteger(Number(depth)) && Number(depth) >= 1 && Number(depth) <= 12 &&
                Number.isInteger(Number(nodes)) && Number(nodes) >= 1 && Number(nodes) <= 2000
              if (valid && target) apply(value)
            }}>{value}</button>)}
        </div>
        <label>{t('maxVoltage')}<select value={maxTier} onChange={event => setMaxTier(event.target.value as typeof maxTier)}>
          <option value="">{t('noLimit')}</option>{voltageTiers.map(tier => <option key={tier}>{tier}</option>)}
        </select></label>
        <label>{t('maxDepth')}<input type="number" min={1} max={12} required value={depth} onChange={event => setDepth(event.target.value)} /></label>
        <label>{t('maxNodes')}<input type="number" min={1} max={2000} required value={nodes} onChange={event => setNodes(event.target.value)} /></label>
      </div>
      <div className="plan-control-buttons">
        <button className="nei-button selected" disabled={!target || !catalogId || result.loading}>{t('calculate')}</button>
        <button type="button" className="nei-button" disabled={!overrideCount} onClick={() => setChoices(old => ({ ...old, overrides: {} }))}>
          {t('resetOverrides', { count: overrideCount })}
        </button>
        <button type="button" className="nei-button" disabled={!choices.baseItems.length} onClick={() => setChoices(old => ({ ...old, baseItems: [] }))}>
          {t('resetBase', { count: choices.baseItems.length })}
        </button>
        <button type="button" className="nei-button" disabled={!result.data} onClick={exportPlan}>{t('exportJson')}</button>
      </div>
    </form>
    <QueryState result={result} empty={!catalogId ? t('waiting') : undefined} />
    {plan && <>
      {plan.truncated && <p className="panel-message plan-warning" role="status">{t('planTruncated')}</p>}
      <p className="plan-estimate">{t('planEstimate')}</p>
      <div className="plan-columns" aria-busy={result.loading}>
        <section className="plan-pane">
          <h2>{t('productionTree')}</h2>
          <ul className="plan-tree"><PlanTreeNode node={plan.root} key={target} tree={{
            entities: plan.entities, categories, choices, maxTier: options.maxVoltageTier, busy: result.loading,
            changeRecipe: (entity, recipe) => setChoices(old => setRecipeOverride(old, entity, recipe)),
            toggleBase: entity => setChoices(old => toggleBaseItem(old, entity)),
          }} /></ul>
        </section>
        <Summary key={target} plan={plan} categories={categories} />
      </div>
    </>}
  </>
}
