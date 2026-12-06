import { useEffect, useId, type CSSProperties, type MouseEvent } from 'react'
import {
  voltageTiers, type CategorySummary, type Entities, type FlowDiagnostic, type FlowMode,
  type FlowPresetsResponse, type FlowTimeUnit, type ItemSummary, type MachineConfig, type VoltageTier,
} from '../api/types'
import { formatAmount, ItemSprite } from '../components/ItemSprite'
import { McText } from '../components/McText'
import { VoltageBadge } from '../components/VoltageBadge'
import { number, refItem, ticks } from '../recipes/parts'
import { useCatalog, useText } from '../state'
import type { VisualNode, VisualPort } from './types'

export interface FlowNodeCardProps {
  node: VisualNode
  selected?: boolean
  entities?: Entities
  categories?: ReadonlyMap<string, CategorySummary>
  presets?: Pick<FlowPresetsResponse, 'coils'> & Partial<Pick<FlowPresetsResponse, 'machines'>>
  machine?: MachineConfig
  diagnostics?: readonly FlowDiagnostic[]
  mode?: FlowMode
  timeUnit?: FlowTimeUnit
  onOpenPort?: (entityId: string) => void
  onChangeMachine?: (nodeId: string, patch: Partial<MachineConfig>) => void
  onToggleCluster?: (clusterId: string) => void
  onSelect?: (nodeId: string, additive: boolean) => void
}

const emptyEntities: Entities = {}
const ellipsis: CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }
export const flowControlSelector = 'button, select, input, textarea, a, [contenteditable="true"]'

function useItemTooltip(item: ItemSummary | undefined, notes: string[] = []) {
  const { setSlot } = useCatalog()
  const owner = useId()
  const hide = () => setSlot(active => active?.owner === owner ? null : active)
  useEffect(() => () => setSlot(active => active?.owner === owner ? null : active), [owner, setSlot])

  function show(x: number, y: number) {
    if (item) setSlot({ owner, item, notes, x, y, canOpen: item.id !== item.key })
  }
  return {
    hide,
    hover: {
      onMouseEnter: (event: MouseEvent<HTMLElement>) => show(event.clientX, event.clientY),
      onMouseLeave: hide,
    },
    show,
  }
}

function PortRow({ port, direction, entities, suffix, isOpenTerminal, onOpenPort }: {
  port: VisualPort
  direction: 'input' | 'output'
  entities: Entities
  suffix: string
  isOpenTerminal: boolean
  onOpenPort?: FlowNodeCardProps['onOpenPort']
}) {
  const { catalogId } = useCatalog()
  const t = useText()
  const item = refItem(entities, port.entityId, port.kind)
  const keep = port.consume === 'keep'
  const amount = keep ? t('consumedAbbr')
    : `${port.probabilistic ? '≈' : ''}${formatAmount(port.amount, port.kind)}${suffix}`
  const isOpen = isOpenTerminal || port.source === 'open_port' || port.source === 'deficit'
  const source = port.source === 'deficit' ? t('deficit') : isOpen ? t('openPort')
    : port.source === 'base_bus' ? t('baseBus') : ''
  const tooltip = useItemTooltip(item, [keep ? t('notConsumed') : t('amountNote', { amount }), source].filter(Boolean))
  const rowProps = {
    className: isOpen ? 'flow-port open-port' : 'flow-port',
    'data-direction': direction,
    'data-source': port.source,
    ...tooltip.hover,
  }
  const sprite = <ItemSprite icon={item} catalogId={catalogId} kind={item.kind} size={20} />
  const name = <span className="flow-port-name"><McText text={item.name} /></span>
  const quantity = <span className="flow-port-amount">{amount}</span>
  const plus = isOpen && <span aria-hidden="true" style={{ flex: 'none' }}>+</span>
  const contents = direction === 'input'
    ? <>{sprite}{name}{quantity}{plus}</>
    : <>{plus}{quantity}{name}{sprite}</>
  if (isOpen) return <button type="button" {...rowProps} disabled={!onOpenPort}
    aria-label={`${t('expand', { name: item.plainName })} · ${source} · ${amount}`}
    onFocus={event => {
      const rect = event.currentTarget.getBoundingClientRect()
      tooltip.show(rect.right, rect.bottom)
    }}
    onBlur={tooltip.hide}
    onClick={() => { tooltip.hide(); onOpenPort?.(port.entityId) }}>
    {contents}
  </button>
  return <div {...rowProps}>{contents}</div>
}

function nodeWarnings(node: VisualNode, diagnostics: readonly FlowDiagnostic[] | undefined, zh: boolean) {
  const overclock = node.result?.overclock
  const known = [
    { code: 'underpowered', flagged: overclock?.underpowered, label: zh ? '电压不足' : 'Low power' },
    { code: 'insufficient_heat', flagged: overclock?.insufficientHeat, label: zh ? '温度不足' : 'Low heat' },
    { code: 'conflicting_machine_limits', label: zh ? '台数冲突' : 'Machine limits' },
  ]
  return known.flatMap(({ code, flagged, label }) => {
    const diagnostic = diagnostics?.find(entry => entry.code === code)
    return diagnostic || flagged ? [{ code, label, detail: diagnostic?.message || label }] : []
  })
}

export function FlowNodeCard({
  node, selected = false, entities = emptyEntities, categories, presets, machine, diagnostics,
  mode = 'rate', timeUnit = 's', onOpenPort, onChangeMachine, onToggleCluster, onSelect,
}: FlowNodeCardProps) {
  const { catalogId, lang } = useCatalog()
  const t = useText()
  const zh = lang === 'zh_CN'
  const { kind, result, cluster } = node
  const isRecipe = kind === 'recipe'
  const isProcess = isRecipe || kind === 'cluster'
  const primary = isRecipe ? node.outputs[0] : undefined
  const item = primary && refItem(entities, primary.entityId, primary.kind)
  const tooltip = useItemTooltip(item)
  const overclock = result?.overclock
  const voltage = machine?.voltageTier ?? overclock?.voltageTier ?? ''
  const badgeTier = voltage || overclock?.voltageTier
  const presetId = machine?.preset || overclock?.preset
  const preset = presets?.machines?.find(entry => entry.id === presetId)
  const category = result && categories?.get(result.categoryId)
  const coiled = presetId === 'ebf' || presetId === 'mebf' || (overclock?.recipeHeat ?? 0) > 0
  const coils = coiled ? presets?.coils : undefined
  const coil = (machine?.coilTier ?? overclock?.coilTier ?? '').toLowerCase()
  const coilId = (coil && coils?.find(entry => entry.id === coil || entry.tier.toLowerCase() === coil)?.id) || ''
  const expandable = kind === 'cluster' && cluster && onToggleCluster
  const auto = zh ? '自动' : 'Auto'
  const coilLabel = zh ? '加热线圈' : 'Heating coil'
  const suffix = mode === 'rate' ? `/${timeUnit}` : ''

  const title = {
    recipe: item?.name ?? category?.name ?? node.recipeId ?? (zh ? '配方' : 'Recipe'),
    cluster: cluster?.name ?? (zh ? '集群' : 'Cluster'),
    bus: t('baseBus'),
    open_raw: zh ? '敞口原料' : 'Open Ports',
    target: t('target'),
    byproduct: t('byproducts'),
  }[kind]
  const subtitle = isRecipe
    ? [category?.name ?? result?.categoryId, preset ? (zh ? preset.nameZh : preset.nameEn) : presetId].filter(Boolean).join(' · ')
    : kind === 'cluster' && cluster
      ? zh ? `${number(cluster.nodeIds.length)} 个节点` : `${number(cluster.nodeIds.length)} ${cluster.nodeIds.length === 1 ? 'node' : 'nodes'}`
      : kind === 'target' && node.achievedScale !== undefined
        ? `${zh ? '达成倍率' : 'Achieved scale'}: ${number(node.achievedScale)}×` : ''
  const warnings = nodeWarnings(node, diagnostics, zh)
  const machines = `${number(node.exactMachines)} (${number(node.ceilMachines)})`
  const power = `${number(node.activeEuPerTick)} EU/t`
  const durationTicks = mode === 'batch' && result && result.totalTicks > 0
    ? result.totalTicks
    : overclock?.hasDuration ? overclock.durationTicks : 0

  const renderPorts = (ports: VisualPort[], direction: 'input' | 'output') => ports.map((port, index) =>
    <PortRow key={`${port.entityId}:${port.slot ?? index}:${index}`} {...{
      port, direction, entities, suffix, isOpenTerminal: kind === 'open_raw', onOpenPort,
    }} />)

  return <article className="flow-node" data-node-id={node.id} data-kind={kind} data-selected={selected}
    style={{ left: node.x, top: node.y, width: node.width, minHeight: node.height }}
    tabIndex={onSelect || expandable ? 0 : undefined}
    aria-label={item?.plainName ?? category?.plainName ?? title}
    aria-keyshortcuts={expandable ? 'Enter' : undefined}
    onDoubleClick={event => {
      if (expandable && !(event.target instanceof Element && event.target.closest(flowControlSelector))) expandable(cluster.id)
    }}
    onKeyDown={event => {
      if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
      event.preventDefault()
      if (event.key === 'Enter' && expandable) expandable(cluster.id)
      else onSelect?.(node.id, event.shiftKey)
    }}>
    <header className="flow-node-heading">
      {item && <span {...tooltip.hover}>
        <ItemSprite icon={item} kind={item.kind} size={24} catalogId={catalogId} />
      </span>}
      <div style={{ flex: '1 1 0' }}>
        <span className="flow-node-title"><McText text={title} /></span>
        {subtitle && <span className="flow-node-subtitle"><McText text={subtitle} /></span>}
        {(node.inCycle || warnings.length > 0) && <div style={{ display: 'flex', gap: 3 }}>
          {node.inCycle && <span className="flow-chip" data-tone="cycle" title={t('cycle')}
            aria-label={t('cycle')} style={{ padding: '0 3px' }}>↻</span>}
          {warnings.map(({ code, label, detail }) => <span key={code} className="flow-chip" data-tone="warning"
            title={detail} style={{ ...ellipsis, padding: '0 3px' }}>{label}</span>)}
        </div>}
      </div>
      {isRecipe && badgeTier && <VoltageBadge tier={badgeTier} />}
    </header>
    {isProcess && <div className="flow-node-metrics">
      <span title={`${t('exactMachines')}: ${machines}`} style={ellipsis}>{machines}</span>
      <span title={`${t('activeEu')}: ${power}`} style={ellipsis}>{power}</span>
      {isRecipe && durationTicks > 0 && <span title={ticks(durationTicks, t)} style={ellipsis}>{number(durationTicks)} t</span>}
    </div>}
    {/* The headings, metrics and 24px rows match the port anchors in flowLayout. */}
    <div className="flow-node-ports" data-single={!isProcess}>
      {(isProcess || node.inputs.length > 0) && <div>{renderPorts(node.inputs, 'input')}</div>}
      {(isProcess || node.outputs.length > 0) && <div>{renderPorts(node.outputs, 'output')}</div>}
    </div>
    {isRecipe && <div className="flow-node-controls">
      <select aria-label={t('voltage')} title={t('voltage')} value={voltage}
        disabled={!onChangeMachine}
        onChange={event => onChangeMachine?.(node.id, { voltageTier: event.currentTarget.value as VoltageTier | '' })}>
        <option value="">{auto}</option>
        {voltage && !voltageTiers.some(tier => tier === voltage) && <option value={voltage} disabled>{voltage}</option>}
        {voltageTiers.map(tier => <option key={tier} value={tier}>{tier}</option>)}
      </select>
      {!!coils?.length && <select aria-label={coilLabel} title={coilLabel} value={coilId}
        disabled={!onChangeMachine}
        onChange={event => onChangeMachine?.(node.id, { coilTier: event.currentTarget.value })}>
        <option value="">{auto}</option>
        {coils.map(entry => <option key={entry.id} value={entry.id}>
          {zh ? entry.nameZh : entry.nameEn}{entry.heat > 0 ? ` · ${number(entry.heat)} K` : ''}
        </option>)}
      </select>}
    </div>}
  </article>
}
