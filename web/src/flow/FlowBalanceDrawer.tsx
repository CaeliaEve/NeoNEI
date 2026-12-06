import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { CategorySummary, Entities, FlowDiagnostic, FlowPresetsResponse, FlowResult, MaterialFlow } from '../api/types'
import { formatAmount, ItemSprite } from '../components/ItemSprite'
import { McText } from '../components/McText'
import { VoltageBadge } from '../components/VoltageBadge'
import { number, refItem } from '../recipes/parts'
import { useCatalog, useText } from '../state'

export interface FlowBalanceDrawerProps {
  solution?: FlowResult | null
  categories?: ReadonlyMap<string, CategorySummary>
  presets?: Pick<FlowPresetsResponse, 'machines'> | null
  checkedRaw: readonly string[]
  /** Current membership can differ from the last solved snapshot. */
  baseBus?: readonly string[]
  collapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  onCheckRaw: (entityId: string, checked: boolean) => void
  onExpand: (entityId: string) => void
  onToggleBaseBus: (entityId: string) => void
  onFocusNode: (nodeId: string) => void
}

const tabs = ['rawInputs', 'machines', 'byproducts', 'diagnostics'] as const
type BalanceTab = (typeof tabs)[number]
type Column = string | { numeric: string }
const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 5 } as const
const sourceKeys = { base_bus: 'baseBus', open_port: 'openPort', deficit: 'deficit' } as const
const rateSuffix = (solution: FlowResult) => solution.mode === 'rate' ? `/${solution.timeUnit}` : ''

function BalanceTable({ label, columns, children }: { label: string; columns: Column[]; children: ReactNode }) {
  return <table className="flow-balance-table" aria-label={label}>
    <thead><tr>{columns.map(column => typeof column === 'string'
      ? <th key={column} scope="col">{column}</th>
      : <th key={column.numeric} scope="col" className="flow-numeric">{column.numeric}</th>)}</tr></thead>
    <tbody>{children}</tbody>
  </table>
}

function MaterialCell({ entities, entityId, kind }: Pick<MaterialFlow, 'entityId' | 'kind'> & { entities: Entities }) {
  const { catalogId } = useCatalog()
  const item = refItem(entities, entityId, kind)
  return <span style={row}>
    <ItemSprite icon={item} catalogId={catalogId} kind={kind} size={20} />
    <span style={{ overflowWrap: 'anywhere' }}><McText text={item.name} /></span>
  </span>
}

function RawInputs({ solution, checkedRaw, baseBus, onCheckRaw, onExpand, onToggleBaseBus }: {
  solution: FlowResult
} & Pick<FlowBalanceDrawerProps, 'checkedRaw' | 'baseBus' | 'onCheckRaw' | 'onExpand' | 'onToggleBaseBus'>) {
  const zh = useCatalog().lang === 'zh_CN'
  const t = useText()
  const suffix = rateSuffix(solution)
  const checked = new Set(checkedRaw)
  const bus = baseBus && new Set(baseBus)
  const columns = [
    zh ? '采购' : 'Shopping list', t('material'), { numeric: zh ? '净外部用量' : 'Net input' },
    { numeric: t('recycled') }, zh ? '来源' : 'Source', zh ? '操作' : 'Actions',
  ]
  if (!solution.rawInputs.length) return <p>{t('nothingHere')}</p>
  return <BalanceTable label={t('rawInputs')} columns={columns}>
    {solution.rawInputs.map(({ entityId, kind, amount, recycledAmount, source }) => {
      const item = refItem(solution.entities, entityId, kind)
      const onBus = bus ? bus.has(entityId) : source === 'base_bus'
      const toggleLabel = onBus ? (zh ? '移出母线' : 'Remove from Base Bus') : (zh ? '标为母线' : 'Mark as Base Bus')
      return <tr key={entityId}>
        <td><input type="checkbox" checked={checked.has(entityId)} aria-label={zh ? `采购清单：${item.plainName}` : `Shopping list: ${item.plainName}`}
          onChange={event => onCheckRaw(entityId, event.currentTarget.checked)} /></td>
        <td><MaterialCell entities={solution.entities} entityId={entityId} kind={kind} /></td>
        <td className="flow-numeric">{formatAmount(amount, kind)}{suffix}</td>
        <td className="flow-numeric">{formatAmount(recycledAmount, kind)}{suffix}</td>
        <td>{source ? <span className="flow-chip" data-source={source} data-tone={source === 'deficit' ? 'warning' : undefined}>
          {t(sourceKeys[source])}
        </span> : '—'}</td>
        <td><div style={row}>
          <button type="button" className="flow-button" aria-label={t('expand', { name: item.plainName })}
            onClick={() => onExpand(entityId)}>{zh ? '展开' : 'Expand'}</button>
          <button type="button" className="flow-button" aria-label={`${toggleLabel}: ${item.plainName}`}
            onClick={() => onToggleBaseBus(entityId)}>{toggleLabel}</button>
        </div></td>
      </tr>
    })}
  </BalanceTable>
}

function MachinePower({ solution, categories, presets }: {
  solution: FlowResult
} & Pick<FlowBalanceDrawerProps, 'categories' | 'presets'>) {
  const zh = useCatalog().lang === 'zh_CN'
  const t = useText()
  const presetNames = new Map(presets?.machines.map(preset => [preset.id, zh ? preset.nameZh : preset.nameEn]))
  const columns = [
    t('category'), zh ? '机器预设' : 'Machine preset', t('voltage'),
    { numeric: zh ? '精确机台数' : 'Exact machines' }, { numeric: zh ? '整机台数' : 'Rounded up' },
    { numeric: t('activeEu') }, { numeric: t('peakEu') }, { numeric: zh ? '所需电流' : 'Amps needed' },
  ]
  return <>
    {solution.energy.byTier.length > 0 && <div style={{ ...row, paddingBlock: '4px' }}>
      <strong>{zh ? '各等级能源仓电流' : 'Energy hatch amperage by tier'}</strong>
      {solution.energy.byTier.map(tier => <span key={tier.voltageTier} className="flow-chip" style={row}>
        <VoltageBadge tier={tier.voltageTier} /> <span>{number(tier.ampsNeeded)} A</span>
      </span>)}
    </div>}
    {solution.machines.length ? <BalanceTable label={t('machines')} columns={columns}>
      {solution.machines.map(machine => <tr key={JSON.stringify([machine.categoryId, machine.adapter, machine.preset, machine.voltageTier])}>
        <td><McText text={categories?.get(machine.categoryId)?.name ?? machine.categoryId} /></td>
        <td>{presetNames.get(machine.preset) ?? machine.preset}</td>
        <td>{machine.voltageTier ? <VoltageBadge tier={machine.voltageTier} /> : '—'}</td>
        <td className="flow-numeric">{number(machine.exactMachines)}</td>
        <td className="flow-numeric">{number(machine.ceilMachines)}</td>
        <td className="flow-numeric">{number(machine.activeEuPerTick)} EU/t</td>
        <td className="flow-numeric">{number(machine.peakEuPerTick)} EU/t</td>
        <td className="flow-numeric">{number(machine.ampsNeeded)} A</td>
      </tr>)}
    </BalanceTable> : <p>{t('nothingHere')}</p>}
  </>
}

function Materials({ title, materials, entities, suffix, keep }: {
  title: string; materials: MaterialFlow[]; entities: Entities; suffix: string; keep?: boolean
}) {
  const t = useText()
  return <section style={{ marginBlockEnd: 6 }}>
    <h3>{title}{keep && <small className="muted"> · {t('notConsumed')}</small>}</h3>
    {materials.length ? <BalanceTable label={title} columns={[t('material'), { numeric: t('amount') }]}>
      {materials.map(material => <tr key={material.entityId}>
        <td><MaterialCell entities={entities} {...material} /></td>
        <td className="flow-numeric">{formatAmount(material.amount, material.kind)}{suffix}</td>
      </tr>)}
    </BalanceTable> : <p>{t('nothingHere')}</p>}
  </section>
}

function localizedDiagnostic(diag: FlowDiagnostic, solution: FlowResult, zh: boolean) {
  if (!zh) return diag.message || diag.code
  switch (diag.code) {
    case 'underpowered': return '当前电压和电流无法驱动此配方。'
    case 'insufficient_heat': {
      const oc = solution.nodes.find(node => node.id === diag.nodeId)?.overclock
      return oc ? `配方需要 ${number(oc.recipeHeat ?? 0)} K，当前机器只能提供 ${number(oc.effectiveHeat ?? 0)} K。` : '当前机器的温度不足。'
    }
    case 'deficit': return '产量无法满足需求，必须从外部补充。'
    case 'conflicting_machine_limits': return '固定机台数超过机台数上限。'
    case 'infeasible_constraints': return '当前固定值和上限无法满足物料守恒。'
    case 'unbounded_max_target': return '目标产量没有上限。请限制生产节点、功耗或外部输入。'
    case 'iteration_limit': return '求解器达到迭代上限，未能找到解。'
    default: return diag.message || diag.code
  }
}

function Diagnostics({ solution, onFocusNode }: { solution: FlowResult; onFocusNode: FlowBalanceDrawerProps['onFocusNode'] }) {
  const zh = useCatalog().lang === 'zh_CN'
  const t = useText()
  return <>
    <section style={{ marginBlockEnd: 6 }}>
      <h3>{t('startupSeeds')}</h3>
      {solution.startupSeeds.length ? <BalanceTable label={t('startupSeeds')} columns={[
        t('material'), { numeric: zh ? '建议种子用量' : 'Suggested seed amount' }, { numeric: zh ? '循环编号' : 'Cycle index' },
      ]}>
        {solution.startupSeeds.map(seed => <tr key={`${seed.cycleIndex}:${seed.entityId}`}>
          <td><MaterialCell entities={solution.entities} {...seed} /></td>
          <td className="flow-numeric">{formatAmount(seed.suggestedSeedAmount, seed.kind)}</td>
          <td className="flow-numeric">{number(seed.cycleIndex)}</td>
        </tr>)}
      </BalanceTable> : <p>{t('nothingHere')}</p>}
    </section>
    <section>
      <h3>{zh ? '诊断' : 'Diagnostics'}</h3>
      {solution.diagnostics.length ? <ul style={{ marginBlock: 4, paddingInlineStart: '1.25em' }}>
        {solution.diagnostics.map((diag, index) => {
          const { nodeId, entityId, severity } = diag
          const item = entityId ? refItem(solution.entities, entityId, entityId.startsWith('f_') ? 'fluid' : 'item') : undefined
          const level = severity === 'error' ? (zh ? '错误' : 'Error')
            : severity === 'warning' ? (zh ? '警告' : 'Warning') : severity
          const description = <span style={{ overflowWrap: 'anywhere' }}>
            {level && <strong>{level}: </strong>}{item && <><McText text={item.name} /> · </>}
            {localizedDiagnostic(diag, solution, zh)}
          </span>
          return <li key={`${diag.code}:${nodeId ?? entityId ?? ''}:${index}`} style={{ marginBlock: 3 }}>
            {nodeId ? <button type="button" className="flow-button" style={{ textAlign: 'start' }}
              title={zh ? `定位节点 ${nodeId}` : `Focus node ${nodeId}`} onClick={() => onFocusNode(nodeId)}>{description}</button>
              : description}
          </li>
        })}
      </ul> : <p>{t('nothingHere')}</p>}
    </section>
  </>
}

export function FlowBalanceDrawer(props: FlowBalanceDrawerProps) {
  const { solution, collapsed, onCollapsedChange } = props
  const zh = useCatalog().lang === 'zh_CN'
  const t = useText()
  const [localCollapsed, setLocalCollapsed] = useState(false)
  const [active, setActive] = useState<BalanceTab>('rawInputs')
  const closed = collapsed ?? localCollapsed
  const id = useId()
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const machineTotal = solution ? solution.machines.reduce((sum, entry) => sum + entry.ceilMachines, 0) : 0
  const secondaryCount = solution ? solution.byproducts.length + solution.catalysts.length : 0
  const diagCount = solution ? solution.startupSeeds.length + solution.diagnostics.length : 0
  const labels: Record<BalanceTab, string> = {
    rawInputs: `${t('rawInputs')}${solution ? ` (${number(solution.rawInputs.length)})` : ''}`,
    machines: `${zh ? '机器与功耗' : 'Machines & Power'}${solution ? ` (${number(machineTotal)})` : ''}`,
    byproducts: `${t('byproducts')}${zh ? '与' : ' & '}${t('catalysts')}${secondaryCount > 0 ? ` (${number(secondaryCount)})` : ''}`,
    diagnostics: `${t('startupSeeds')}${zh ? '与诊断' : ' & Diagnostics'}${diagCount > 0 ? ` (${number(diagCount)})` : ''}`,
  }
  const title = t('totals')
  const bodyId = `${id}-body`
  const toggleLabel = t(closed ? 'expand' : 'collapse', { name: title })
  const changeCollapsed = (next: boolean) => {
    if (collapsed === undefined) setLocalCollapsed(next)
    onCollapsedChange?.(next)
  }
  const activate = (tab: BalanceTab) => {
    setActive(tab)
    if (closed) changeCollapsed(false)
  }
  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl'
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : event.key === 'ArrowLeft' ? (index + (rtl ? 1 : -1) + tabs.length) % tabs.length
        : event.key === 'ArrowRight' ? (index + (rtl ? -1 : 1) + tabs.length) % tabs.length : undefined
    if (next === undefined) return
    event.preventDefault()
    activate(tabs[next])
    buttons.current[next]?.focus()
  }

  let content: ReactNode = <p>{t('nothingHere')}</p>
  if (!closed && solution) {
    switch (active) {
      case 'rawInputs': content = <RawInputs {...props} solution={solution} />; break
      case 'machines': content = <MachinePower solution={solution} categories={props.categories} presets={props.presets} />; break
      case 'byproducts': content = <>
        <Materials title={t('byproducts')} materials={solution.byproducts} entities={solution.entities} suffix={rateSuffix(solution)} />
        <Materials title={t('catalysts')} materials={solution.catalysts} entities={solution.entities} suffix="" keep />
      </>; break
      case 'diagnostics': content = <Diagnostics solution={solution} onFocusNode={props.onFocusNode} />; break
    }
  }

  return <section className="flow-balance-drawer" aria-label={title} data-collapsed={closed}>
    <header className="flow-balance-heading">
      <div className="flow-balance-tabs" role="tablist" aria-label={title}>
        {tabs.map((tab, index) => <button key={tab} ref={element => { buttons.current[index] = element }}
          id={`${id}-tab-${tab}`} type="button" className="flow-button" role="tab" aria-selected={active === tab}
          aria-controls={`${id}-panel-${tab}`} tabIndex={active === tab ? 0 : -1}
          onClick={() => activate(tab)} onKeyDown={event => navigateTabs(event, index)}>{labels[tab]}</button>)}
      </div>
      <button type="button" className="flow-button" aria-controls={bodyId} aria-expanded={!closed} aria-label={toggleLabel}
        title={toggleLabel} onClick={() => changeCollapsed(!closed)}>{closed ? '▴' : '▾'}</button>
    </header>
    <div id={bodyId} className="flow-balance-body" hidden={closed}>
      {tabs.map(tab => <div key={tab} id={`${id}-panel-${tab}`} role="tabpanel" aria-labelledby={`${id}-tab-${tab}`}
        hidden={active !== tab} tabIndex={active === tab && !closed ? 0 : undefined}>
        {active === tab && !closed && content}
      </div>)}
    </div>
  </section>
}
