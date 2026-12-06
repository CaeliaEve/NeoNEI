import { useId, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import type { CandidateRecipe, CategorySummary, Entities, FlowExpandRequest, FlowRequest, ItemSummary, Kind } from '../api/types'
import { formatAmount, ItemSprite } from '../components/ItemSprite'
import { McText } from '../components/McText'
import { VoltageBadge } from '../components/VoltageBadge'
import { number, refItem, ticks } from '../recipes/parts'
import { useCatalog, useDebounced, useResource, useText } from '../state'
import type { ExpandPrefs } from './types'

interface CandidatePickerProps {
  mode: 'candidates'
  graph: FlowRequest
  expandPrefs: ExpandPrefs
  expandEntityId: string
  currentRecipeId?: string
  entities?: Entities
  categories?: ReadonlyMap<string, CategorySummary>
  onSelectRecipe: (recipeId: string) => void
  onMarkBaseBus: (entityId: string) => void
}

interface TargetPickerProps {
  mode: 'search'
  onAddTarget: (entityId: string, amount: number, item: ItemSummary) => void
}

export type FlowPortPickerProps = (CandidatePickerProps | TargetPickerProps) & {
  open: boolean
  onClose: () => void
}

const wrap = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 5, minWidth: 0 } as const
const text = { minWidth: 0, overflowWrap: 'anywhere' } as const
const fullCard = { gridTemplateColumns: 'minmax(0, 1fr)' } as const

function CandidateCard({ candidate, item, entities, category, current, switching, onSelect }: {
  candidate: CandidateRecipe
  item: ItemSummary
  entities: Entities
  category?: CategorySummary
  current: boolean
  switching: boolean
  onSelect: () => void
}) {
  const { catalogId, lang } = useCatalog()
  const t = useText()
  const zh = lang === 'zh_CN'
  const { recipe, overclock: oc } = candidate
  const inputs = (recipe.inputs ?? []).flatMap(slot => {
    const choice = slot.choices?.find(entry => entry.key)
    return choice ? [{ ...choice, slot: slot.slot, kind: slot.kind }] : []
  })
  const outputs = (recipe.outputs ?? []).filter(output => output.key)
  const sprites = (stacks: { key: string; slot: number; amount: number; kind: Kind }[]) => stacks.map((stack, index) => {
    const material = refItem(entities, stack.key, stack.kind)
    const label = `${material.plainName} · ${formatAmount(stack.amount, stack.kind)}`
    return <span key={`${stack.kind}:${stack.slot}:${index}`} role="img" aria-label={label} title={label}>
      <ItemSprite icon={material} size={20} kind={material.kind} catalogId={catalogId} />
    </span>
  })
  const tier = oc.voltageTier || candidate.voltageTier
  const addLabel = switching ? t('useRecipe') : zh ? '添加到画布' : 'Add to Canvas'

  return <article className="flow-candidate" style={fullCard}>
    <header style={wrap}>
      <ItemSprite icon={item} size={24} kind={item.kind} catalogId={catalogId} />
      <h3 style={text}><McText text={category?.name ?? candidate.categoryId} /></h3>
      {tier && <VoltageBadge tier={tier} />}
      {candidate.fake && <span className="flow-chip" data-tone="warning" title={t('fakeHint')}>{t('fake')}</span>}
      {candidate.probabilistic && <span className="flow-chip" data-tone="warning">{zh ? '概率产出' : 'Probabilistic'}</span>}
      {current && <span className="flow-chip">{t('currentRecipe')}</span>}
    </header>
    {(inputs.length > 0 || outputs.length > 0) && <div style={wrap}>
      <div role="group" aria-label={t('ingredients')} style={wrap}>{inputs.length ? sprites(inputs) : '—'}</div>
      <span aria-hidden="true">→</span>
      <div role="group" aria-label={t('outputs')} style={wrap}>{outputs.length ? sprites(outputs) : '—'}</div>
    </div>}
    <div style={wrap}>
      <span>{zh ? '单次净产量' : 'Net yield per run'}: <b>{formatAmount(candidate.netYield, item.kind)}</b></span>
      {oc.hasDuration && <span className="flow-chip">{ticks(oc.durationTicks, t)}</span>}
      <span className="flow-chip">{number(oc.euPerTick)} EU/t</span>
      <span className="flow-chip">{zh ? '超频次数' : 'Overclocks'}: {number(oc.overclocks)}</span>
      {oc.underpowered && <span className="flow-chip" data-tone="warning">{zh ? '供电不足' : 'Insufficient power'}</span>}
      {oc.insufficientHeat && <span className="flow-chip" data-tone="warning">{zh ? '温度不足' : 'Insufficient heat'}{' '}
        ({number(oc.effectiveHeat ?? 0)} K / {number(oc.recipeHeat ?? 0)} K)</span>}
    </div>
    <div style={wrap}><button type="button" className="flow-button" disabled={current} onClick={onSelect}>{addLabel}</button></div>
  </article>
}

function Candidates({ graph, expandPrefs, expandEntityId, currentRecipeId, entities: knownEntities, categories,
  onSelectRecipe, onMarkBaseBus, onClose }: CandidatePickerProps & { onClose: () => void }) {
  const { catalogId, lang } = useCatalog()
  const t = useText()
  const zh = lang === 'zh_CN'
  const request: FlowExpandRequest = { ...graph, ...expandPrefs, lang, expandEntityId, candidatesOnly: true, candidateLimit: 24 }
  // useResource aborts the preview when the request changes or this pane unmounts.
  const result = useResource(expandEntityId ? ['flow-candidates', request] : null, signal => api.flowExpand(request, signal), catalogId)
  const entities = { ...knownEntities, ...result.data?.entities }
  const item = refItem(entities, expandEntityId, expandEntityId.startsWith('f_') ? 'fluid' : 'item')
  const alreadyOnBus = graph.baseBus?.includes(expandEntityId)
  const candidates = result.data?.candidates ?? []
  const total = result.data?.totalCandidates ?? candidates.length
  return <>
    <div style={{ ...wrap, justifyContent: 'space-between' }}>
      <div style={wrap}>
        <ItemSprite icon={item} catalogId={catalogId} kind={item.kind} size={24} />
        <strong style={text}><McText text={item.name} /></strong>
      </div>
      <button type="button" className="flow-button" disabled={!expandEntityId || alreadyOnBus} onClick={() => {
        onMarkBaseBus(expandEntityId)
        onClose()
      }}>{alreadyOnBus ? t('baseBus') : zh ? '标为母线' : 'Mark as Base Bus'}</button>
    </div>
    {(!catalogId || result.loading) && <p role="status">{t(catalogId ? 'loading' : 'waiting')}</p>}
    {result.error && <p role="alert">{zh ? '无法加载候选配方。' : 'Could not load candidate recipes.'}{' '}
      <button type="button" className="flow-button" onClick={result.retry}>{t('retry')}</button></p>}
    {((result.data && !candidates.length) || !expandEntityId) && <p role="status">{t('noMatches')}</p>}
    {total > candidates.length && <p className="muted" role="status">
      {t('recipeCount', { count: number(candidates.length), total: number(total) })}
    </p>}
    {candidates.map(candidate => <CandidateCard key={candidate.recipeId} candidate={candidate} item={item} entities={entities}
      category={categories?.get(candidate.categoryId)} current={candidate.recipeId === currentRecipeId} switching={!!currentRecipeId}
      onSelect={() => { onSelectRecipe(candidate.recipeId); onClose() }} />)}
  </>
}

function TargetRow({ item, onAdd }: { item: ItemSummary; onAdd: (amount: number) => void }) {
  const { catalogId, lang } = useCatalog()
  const t = useText()
  const zh = lang === 'zh_CN'
  const [amount, setAmount] = useState(() => item.kind === 'fluid' ? '1000' : '1')
  const parsed = Number(amount)
  const valid = Number.isFinite(parsed) && parsed > 0 && parsed <= 1e9
  const label = item.kind === 'fluid' ? `${t('amount')} (mB)` : t('amount')
  return <form className="flow-candidate" style={fullCard} onSubmit={event => {
    event.preventDefault()
    if (valid) onAdd(parsed)
  }}>
    <div style={{ ...wrap, justifyContent: 'space-between' }}>
      <div style={wrap}>
        <ItemSprite icon={item} catalogId={catalogId} kind={item.kind} size={24} />
        <strong style={text}><McText text={item.name} /></strong>
        {item.modId && <small className="muted" style={text}>{item.modId}</small>}
      </div>
      <div style={wrap}>
        <label style={wrap}>{label}<input type="number" min={Number.MIN_VALUE} max={1e9} step="any" required value={amount}
          aria-label={`${label}: ${item.plainName}`} style={{ width: '11ch' }} onChange={event => setAmount(event.currentTarget.value)} /></label>
        <button type="submit" className="flow-button" disabled={!valid}>{zh ? '添加目标' : 'Add Target'}</button>
      </div>
    </div>
  </form>
}

function TargetSearch({ onAddTarget, onClose }: Pick<TargetPickerProps, 'onAddTarget'> & { onClose: () => void }) {
  const { catalogId, lang } = useCatalog()
  const t = useText()
  const zh = lang === 'zh_CN'
  const [query, setQuery] = useState('')
  const trimmed = query.trim()
  const q = useDebounced(trimmed, 180)
  const pending = q !== trimmed
  const result = useResource(q && !pending ? ['flow-target-search', q, lang] : null,
    signal => api.items({ q, lang, sort: 'relevance', limit: 24 }, signal), catalogId)
  const status = !catalogId ? t('waiting') : !trimmed ? t('searchHint')
    : pending || result.loading ? t('searching') : result.data?.items.length === 0 ? t('noMatches') : ''
  return <>
    <input type="search" aria-label={t('search')} placeholder={t('findTarget')} autoComplete="off" value={query}
      onChange={event => setQuery(event.currentTarget.value)} />
    {status && <p className="muted" role="status">{status}</p>}
    {result.error && <p role="alert">{zh ? '无法搜索图鉴。' : 'Could not search the catalog.'}{' '}
      <button type="button" className="flow-button" onClick={result.retry}>{t('retry')}</button></p>}
    {result.data?.items.map(item => <TargetRow key={item.id} item={item}
      onAdd={amount => { onAddTarget(item.id, amount, item); onClose() }} />)}
  </>
}

function isBackdrop(event: { target: EventTarget | null; currentTarget: HTMLDialogElement; clientX: number; clientY: number }) {
  if (event.target !== event.currentTarget) return false
  const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect()
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom
}

export function FlowPortPicker(props: FlowPortPickerProps) {
  const { open, mode, onClose } = props
  const zh = useCatalog().lang === 'zh_CN'
  const t = useText()
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const backdropDown = useRef(false)
  useLayoutEffect(() => {
    const modal = dialog.current
    if (!modal) return
    if (open) {
      backdropDown.current = false
      if (!modal.open) modal.showModal()
      if (mode === 'search') modal.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
    } else if (modal.open) modal.close()
  }, [open, mode])

  const title = mode === 'search' ? (zh ? '添加目标' : 'Add Target')
    : props.currentRecipeId ? (zh ? '切换配方' : 'Switch Recipe')
      : (zh ? '选择生产配方' : 'Choose a Producing Recipe')
  return <dialog ref={dialog} className="flow-picker" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (open) onClose() }}
    onClose={event => { if (open && !event.currentTarget.open) onClose() }}
    onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}
    onPointerDown={event => { backdropDown.current = isBackdrop(event) }}
    onPointerCancel={() => { backdropDown.current = false }}
    onClick={event => {
      const fromBackdrop = backdropDown.current
      backdropDown.current = false
      if (open && fromBackdrop && isBackdrop(event)) onClose()
    }}>
    <header className="flow-picker-heading">
      <h2 id={titleId}>{title}</h2><button type="button" className="flow-button" onClick={onClose}>{t('close')}</button>
    </header>
    <div className="flow-picker-body">
      {open && (mode === 'candidates' ? <Candidates {...props} /> : <TargetSearch {...props} />)}
    </div>
  </dialog>
}
