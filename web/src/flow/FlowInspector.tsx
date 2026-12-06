import { useId, useState, type ReactNode } from 'react'
import { api } from '../api/client'
import {
  voltageTiers, type CategorySummary, type Entities, type FlowNodeInput, type FlowNodeResult,
  type FlowPresetsResponse, type FlowResult, type ItemSummary, type MachineConfig, type VoltageTier,
} from '../api/types'
import { formatAmount, ItemSprite } from '../components/ItemSprite'
import { McText } from '../components/McText'
import { number, refItem, ticks } from '../recipes/parts'
import { useCatalog, useResource, useText } from '../state'
import type { ClusterDef, ExpandPrefs, FlowProject, ProjectedGraph, VisualNode } from './types'

type Tier = VoltageTier | ''
type LimitsPatch = Partial<Record<'pinMachines' | 'maxMachines', number | null>>

interface InspectorActions {
  onChangeMachine: (nodeId: string, patch: Partial<MachineConfig>) => void
  onChangeLimits: (nodeId: string, patch: LimitsPatch) => void
  onChangeChoice: (nodeId: string, slot: number, entityId: string | null) => void
  onSwitchRecipe: (nodeId: string, entityId: string) => void
  onRemoveNodes: (nodeIds: string[]) => void
  onPackCluster: (nodeIds: string[], name: string) => void
  onSetVoltageTier: (nodeIds: string[], tier: Tier) => void
  onRenameCluster: (clusterId: string, name: string) => void
  onToggleCluster: (clusterId: string) => void
  onDissolveCluster: (clusterId: string) => void
  onAddTarget: () => void
  onChangeTarget: (entityId: string, amount: number) => void
  onRemoveTarget: (entityId: string) => void
  onChangeInputCap: (entityId: string, cap: number | null) => void
  onToggleBaseBus: (entityId: string) => void
  onOpenPort: (entityId: string) => void
  onChangeExpandPrefs: (patch: Partial<ExpandPrefs>) => void
}

export interface FlowInspectorProps extends InspectorActions {
  project: FlowProject
  projected: ProjectedGraph
  selectedNodeIds: ReadonlySet<string>
  solution?: FlowResult | null
  presets?: FlowPresetsResponse | null
  categories?: ReadonlyMap<string, CategorySummary>
  entities?: Entities
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

type Presets = FlowInspectorProps['presets']
const narrow = { minWidth: 0, overflowWrap: 'anywhere' } as const
const itemLine = { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 } as const
const itemFor = (entities: Entities, id: string) => refItem(entities, id, id.startsWith('f_') ? 'fluid' : 'item')

function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  return <section className="flow-inspector-section" style={{ gridTemplateColumns: 'minmax(0, 1fr)' }}>
    <h3>{title}</h3>{children}
  </section>
}

function Field({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return <label className="flow-field" data-wide={wide || undefined}><span>{label}</span>{children}</label>
}

function NumberField({ label, value, onChange, placeholder, min = 0, max, step = 'any', clearable, wide }: {
  label: string; value?: number | null; onChange: (value: number | null) => void; placeholder?: string
  min?: number; max?: number; step?: number | 'any'; clearable?: boolean; wide?: boolean
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return <Field label={label} wide={wide}>
    <input type="number" min={min} max={max} step={step} placeholder={placeholder} required={!clearable}
      value={draft ?? value ?? ''} onBlur={() => setDraft(null)}
      onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur() }}
      onChange={event => {
        const field = event.currentTarget
        setDraft(field.value)
        if (!field.validity.valid) return
        if (clearable && field.value === '') onChange(null)
        else if (Number.isFinite(field.valueAsNumber)) onChange(field.valueAsNumber)
      }} />
  </Field>
}

function TierOptions() {
  return <>{voltageTiers.map(tier => <option key={tier} value={tier}>{tier}</option>)}</>
}

function PresetSelect({ label, value, presets, onChange }: {
  label: string; value: string; presets: Presets; onChange: (preset: string) => void
}) {
  const zh = useCatalog().lang === 'zh_CN'
  const t = useText()
  const key = presets?.machines.find(preset => preset.id === value.trim().toLowerCase())?.id ?? value
  return <Field label={label} wide><select value={key} onChange={event => onChange(event.currentTarget.value)}>
    <option value="">{t('auto')}</option>
    {key && !presets?.machines.some(preset => preset.id === key) && <option value={key}>{key}</option>}
    {presets?.machines.map(preset => <option key={preset.id} value={preset.id}>{zh ? preset.nameZh : preset.nameEn}</option>)}
  </select></Field>
}

function CoilSelect({ label, value, presets, onChange }: {
  label: string; value: string; presets: Presets; onChange: (coil: string) => void
}) {
  const zh = useCatalog().lang === 'zh_CN'
  const t = useText()
  const normalized = value.trim().toLowerCase()
  const key = presets?.coils.find(coil => coil.id === normalized || coil.tier.toLowerCase() === normalized)?.id ?? value
  return <Field label={label} wide><select value={key} onChange={event => onChange(event.currentTarget.value)}>
    <option value="">{t('auto')}</option>
    {key && !presets?.coils.some(coil => coil.id === key) && <option value={key}>{key}</option>}
    {presets?.coils.map(coil => <option key={coil.id} value={coil.id}>
      {zh ? coil.nameZh : coil.nameEn}{coil.heat > 0 ? ` · ${number(coil.heat)} K` : ''}
    </option>)}
  </select></Field>
}

function Metric({ label, value, wide }: { label: string; value: ReactNode; wide?: boolean }) {
  return <div className="flow-field" data-wide={wide || undefined}>
    <dt>{label}</dt><dd style={{ color: 'var(--ink)' }}>{value}</dd>
  </div>
}

function ItemName({ item }: { item: ItemSummary }) {
  const { catalogId } = useCatalog()
  return <span style={itemLine}>
    <ItemSprite icon={item} catalogId={catalogId} size={20} kind={item.kind} />
    <span style={narrow}><McText text={item.name} /></span>
  </span>
}

function RecipeEditor({ node, result, presets, entities, actions }: {
  node: FlowNodeInput; result?: FlowNodeResult; presets: Presets; entities: Entities; actions: InspectorActions
}) {
  const { lang, catalogId } = useCatalog()
  const t = useText()
  const zh = lang === 'zh_CN'
  const { machine, id } = node
  // useResource keys requests by catalog, recipe and locale and aborts them on cleanup.
  const detail = useResource(['flow-recipe', node.recipeId, lang], signal => api.recipe(node.recipeId, lang, signal), catalogId)
  const recipe = detail.data
  const choices = (recipe?.inputs ?? []).filter(input => (input.choices?.length ?? 0) > 1)
  const recipeOutputs = recipe?.outputs?.filter(output => output.key && output.amount > 0 && output.chance > 0)
  const output = recipeOutputs?.find(port => port.role === 'result') ?? recipeOutputs?.[0]
  const resultOutput = result?.outputs?.find(port => port.perRun > 0)
  const entityId = output?.key ?? resultOutput?.entityId
  const item = entityId ? refItem({ ...entities, ...recipe?.entities }, entityId, output?.kind ?? resultOutput?.kind ?? 'item') : undefined
  const oc = result?.overclock
  const presetId = machine.preset?.trim().toLowerCase() || oc?.preset
  const preset = presets?.machines.find(option => option.id === presetId)
  const changeMachine = (patch: Partial<MachineConfig>) => actions.onChangeMachine(id, patch)
  const overrides = [
    ['amperage', t('amperage'), 1, 1],
    ['parallel', zh ? '并行数' : 'Parallel', 1, 1],
    ['speedMultiplier', zh ? '速度倍率' : 'Speed multiplier', Number.MIN_VALUE, 'any'],
    ['eutDiscount', zh ? '功耗倍率' : 'EU/t multiplier', Number.MIN_VALUE, 'any'],
  ] as const
  const flags = [
    ['heatOC', zh ? '温度超频' : 'Heat overclocking'],
    ['heatDiscount', zh ? '温度节能' : 'Heat discount'],
    ['applyEbfTierHeatBonus', zh ? '电力高炉电压加温' : 'EBF voltage heat bonus'],
    ['amperageOC', zh ? '电流超频' : 'Amperage overclocking'],
    ['allowSubTick', zh ? '允许亚刻运行' : 'Allow sub-tick operation'],
  ] as const

  return <>
    <Section title={item ? <ItemName item={item} /> : node.recipeId}>
      <div className="flow-inspector-grid">
        <PresetSelect label={zh ? '机器预设' : 'Machine preset'} value={machine.preset ?? ''} presets={presets}
          onChange={value => changeMachine({ preset: value })} />
        <Field label={t('voltage')}>
          <select value={machine.voltageTier ?? ''} onChange={event => changeMachine({ voltageTier: event.currentTarget.value as Tier })}>
            <option value="">{t('auto')}{!machine.voltageTier && oc?.voltageTier ? ` · ${oc.voltageTier}` : ''}</option><TierOptions />
          </select>
        </Field>
        <Field label={zh ? '超频模式' : 'Overclock mode'}>
          <select value={machine.ocMode ?? ''} onChange={event => {
            changeMachine({ ocMode: (event.currentTarget.value || undefined) as MachineConfig['ocMode'] })
          }}>
            <option value="">{t('auto')}</option>
            <option value="standard">{zh ? '标准' : 'Standard'}</option>
            <option value="perfect">{zh ? '完美' : 'Perfect'}</option>
            <option value="none">{zh ? '不超频' : 'None'}</option>
          </select>
        </Field>
        {overrides.map(([key, label, min, step]) => <NumberField key={key} label={label} value={machine[key] || undefined}
          min={min} step={step} clearable placeholder={preset ? String(preset[key]) : t('auto')}
          onChange={value => changeMachine({ [key]: value ?? undefined })} />)}
        <CoilSelect label={t('heatingCoil')} value={machine.coilTier ?? ''} presets={presets}
          onChange={value => changeMachine({ coilTier: value })} />
        {oc && ((oc.recipeHeat ?? 0) > 0 || (oc.effectiveHeat ?? 0) > 0 || !!machine.coilTier || presetId === 'ebf' || presetId === 'mebf') && <div className="flow-field" data-wide="true">
          <span>{zh ? '有效温度／所需温度' : 'Effective heat / required heat'}: {number(oc.effectiveHeat ?? 0)} K / {number(oc.recipeHeat ?? 0)} K</span>
          <span>{zh ? '完美温度超频次数' : 'Perfect heat overclocks'}: {number(oc.perfectHeatOCs ?? 0)}</span>
          {oc.insufficientHeat && <span className="flow-chip" data-tone="warning">{zh ? '温度不足' : 'Insufficient heat'}</span>}
        </div>}
        {flags.map(([key, label]) => <label key={key} className="flow-field" data-wide="true"
          style={{ gridTemplateColumns: 'auto minmax(0, 1fr)', alignItems: 'center' }}>
          <input type="checkbox" checked={machine[key] ?? preset?.[key] ?? false}
            onChange={event => changeMachine({ [key]: event.currentTarget.checked })} />{label}
        </label>)}
        <NumberField label={zh ? '固定机台数' : 'Pin machines'} value={node.pinMachines}
          placeholder={t('auto')} clearable onChange={value => actions.onChangeLimits(id, { pinMachines: value })} />
        <NumberField label={zh ? '机台数上限' : 'Max machines'} value={node.maxMachines}
          placeholder={t('noLimit')} clearable onChange={value => actions.onChangeLimits(id, { maxMachines: value })} />
      </div>
    </Section>
    {result && <Section title={zh ? '求解结果' : 'Solved metrics'}>
      <dl className="flow-inspector-grid">
        <Metric label={zh ? '机台数（向上取整）' : 'Machines (rounded up)'}
          value={`${number(result.exactMachines)} (${number(result.ceilMachines)})`} />
        <Metric label={t('duration')} value={oc?.hasDuration ? ticks(oc.durationTicks, t) : '—'} />
        <Metric label={t('activeEu')} value={`${number(result.activeEuPerTick)} EU/t`} />
        <Metric label={t('peakEu')} value={`${number(result.peakEuPerTick)} EU/t`} />
        <Metric label={t('amperage')} value={`${number(result.ampsNeeded)} A`} />
        <Metric label={zh ? '亚刻批量' : 'Sub-tick batch'} value={number(oc?.subTickBatch ?? 0)} />
      </dl>
      {oc?.underpowered && <span className="flow-chip" data-tone="warning">{zh ? '供电不足' : 'Insufficient power'}</span>}
    </Section>}
    {(detail.loading || detail.error || !catalogId || choices.length > 0) && <Section title={t('navOres')}>
      {(detail.loading || !catalogId) && <p role="status">{t(catalogId ? 'loading' : 'waiting')}</p>}
      {detail.error && <p role="alert">{zh ? '无法加载配方原料。' : 'Could not load recipe ingredients.'}{' '}
        <button type="button" className="flow-button" onClick={detail.retry}>{t('retry')}</button></p>}
      {choices.length > 0 && <div className="flow-inspector-grid">
        {choices.map(({ slot, kind, choices: alternatives }) => {
          const options = [...new Map(alternatives?.filter(choice => choice.key).map(choice => [choice.key, choice])).values()]
          const selected = node.choiceMap?.[slot] ?? ''
          const resolved = result?.inputs?.find(port => port.slot === slot && port.kind === kind)?.entityId
          const choiceEntities = recipe?.entities ?? entities
          const automatic = resolved && options.some(choice => choice.key === resolved)
            ? refItem(choiceEntities, resolved, kind).plainName : ''
          return <Field key={`${kind}:${slot}`} label={zh ? `原料槽 ${slot}` : `Input slot ${slot}`} wide>
            <select value={options.some(choice => choice.key === selected) ? selected : ''}
              onChange={event => actions.onChangeChoice(id, slot, event.currentTarget.value || null)}>
              <option value="">{t('auto')}{!selected && automatic ? ` · ${automatic}` : ''}</option>
              {options.map(choice => <option key={choice.key} value={choice.key}>
                {refItem(choiceEntities, choice.key, kind).plainName} · {formatAmount(choice.amount, kind)}
              </option>)}
            </select>
          </Field>
        })}
      </div>}
    </Section>}
    <div className="flow-inspector-actions">
      <button type="button" className="flow-button" disabled={!entityId} onClick={() => entityId && actions.onSwitchRecipe(id, entityId)}>
        {zh ? '切换配方' : 'Switch Recipe'}
      </button>
      <button type="button" className="flow-button" onClick={() => actions.onRemoveNodes([id])}>{zh ? '移除节点' : 'Remove Node'}</button>
    </div>
  </>
}

function ClusterEditor({ cluster, project, results, entities, categories, actions }: {
  cluster: ClusterDef; project: FlowProject; results: ReadonlyMap<string, FlowNodeResult>; entities: Entities
  categories: FlowInspectorProps['categories']; actions: InspectorActions
}) {
  const zh = useCatalog().lang === 'zh_CN'
  const t = useText()
  const [draft, setDraft] = useState<string | null>(null)
  return <Section title={zh ? '集群' : 'Cluster'}>
    <Field label={zh ? '集群名称' : 'Cluster name'} wide>
      <input value={draft ?? cluster.name} onChange={event => setDraft(event.currentTarget.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur() }}
        onBlur={event => {
          const name = event.currentTarget.value.trim()
          if (name && name !== cluster.name) actions.onRenameCluster(cluster.id, name)
          setDraft(null)
        }} />
    </Field>
    <div className="flow-inspector-actions">
      <button type="button" className="flow-button" onClick={() => actions.onToggleCluster(cluster.id)}>
        {cluster.collapsed ? (zh ? '展开集群' : 'Unfold') : (zh ? '折叠集群' : 'Fold')}
      </button>
      <button type="button" className="flow-button" onClick={() => actions.onDissolveCluster(cluster.id)}>{zh ? '解散集群' : 'Dissolve'}</button>
    </div>
    <ul style={{ margin: 0, paddingInlineStart: '1.25em' }}>
      {cluster.nodeIds.map(id => {
        const node = project.graph.nodes.find(entry => entry.id === id)
        if (!node) return null
        const candidate = results.get(id)
        const result = candidate?.recipeId === node.recipeId ? candidate : undefined
        const output = result?.outputs?.[0]
        const category = result && (categories?.get(result.categoryId)?.name ?? result.categoryId)
        return <li key={id}>
          <McText text={output ? refItem(entities, output.entityId, output.kind).name : category ?? node.recipeId} />
          <div className="muted">{[category && output ? category : '', node.recipeId].filter(Boolean).join(' · ')}</div>
          {result && <div>{t('exactMachines')}: {number(result.exactMachines)} ({number(result.ceilMachines)}) · {number(result.activeEuPerTick)} EU/t</div>}
        </li>
      })}
    </ul>
  </Section>
}

function BulkEditor({ count, recipeIds, clusters, actions }: {
  count: number; recipeIds: string[]; clusters: readonly ClusterDef[]; actions: InspectorActions
}) {
  const zh = useCatalog().lang === 'zh_CN'
  const t = useText()
  const [name, setName] = useState('')
  const defaultName = `${zh ? '集群' : 'Cluster'} ${clusters.length + 1}`
  const alreadyAssigned = clusters.some(cluster => cluster.nodeIds.some(id => recipeIds.includes(id)))
  return <Section title={zh ? `已选择 ${number(count)} 个节点` : `${number(count)} nodes selected`}>
    <Field label={zh ? '集群名称' : 'Cluster name'} wide>
      <input value={name} placeholder={defaultName} onChange={event => setName(event.currentTarget.value)} />
    </Field>
    <div className="flow-inspector-actions">
      <button type="button" className="flow-button" disabled={recipeIds.length < 2 || alreadyAssigned}
        onClick={() => actions.onPackCluster(recipeIds, name.trim() || defaultName)}>{zh ? '打包成集群' : 'Pack into Cluster'}</button>
      <button type="button" className="flow-button" disabled={!recipeIds.length}
        onClick={() => actions.onRemoveNodes(recipeIds)}>{zh ? '删除配方节点' : 'Delete Recipe Nodes'}</button>
    </div>
    {alreadyAssigned && <p className="muted">{zh ? '请先解散所选配方所属的集群。' : 'Dissolve the selected recipes’ clusters before repacking.'}</p>}
    <Field label={zh ? '批量设置电压等级' : 'Set Voltage Tier'} wide>
      <select value="mixed" disabled={!recipeIds.length} onChange={event => actions.onSetVoltageTier(recipeIds, event.currentTarget.value as Tier)}>
        <option value="mixed" disabled>{zh ? '选择电压等级…' : 'Choose a tier…'}</option>
        <option value="">{t('auto')}</option><TierOptions />
      </select>
    </Field>
  </Section>
}

function TerminalEditor({ node, project, entities, actions }: {
  node: VisualNode; project: FlowProject; entities: Entities; actions: InspectorActions
}) {
  const zh = useCatalog().lang === 'zh_CN'
  const t = useText()
  const { graph } = project
  const suffix = graph.mode === 'batch' ? '' : `/${graph.timeUnit ?? 's'}`
  const unit = (item: ItemSummary) => ` (${item.kind === 'fluid' ? 'mB' : zh ? '个' : 'items'}${suffix})`
  if (node.kind === 'target') return <>
    {graph.targets.map(target => {
      const item = itemFor(entities, target.entityId)
      return <Section key={target.entityId} title={<ItemName item={item} />}>
        <NumberField label={`${t('amount')}${unit(item)}`} value={target.amount} min={Number.MIN_VALUE} max={1e9} wide
          onChange={value => { if (value !== null) actions.onChangeTarget(target.entityId, value) }} />
        <div className="flow-inspector-actions"><button type="button" className="flow-button"
          onClick={() => actions.onRemoveTarget(target.entityId)}>{zh ? '移除目标' : 'Remove Target'}</button></div>
      </Section>
    })}
    <button type="button" className="flow-button" onClick={actions.onAddTarget}>{zh ? '添加目标' : 'Add Target'}</button>
  </>
  if (node.kind === 'byproduct') return <Section title={t('byproducts')}>
    {node.inputs.map(port => <div key={port.entityId} style={narrow}>
      <ItemName item={refItem(entities, port.entityId, port.kind)} />
      <p>{formatAmount(port.amount, port.kind)}{suffix}</p>
    </div>)}
    {!node.inputs.length && <p>{t('nothingHere')}</p>}
  </Section>
  return <>
    {node.outputs.map(port => {
      const item = refItem(entities, port.entityId, port.kind)
      const onBus = graph.baseBus?.includes(port.entityId) ?? false
      return <Section key={port.entityId} title={<ItemName item={item} />}>
        <p>{formatAmount(port.amount, port.kind)}{suffix} · {t(port.source === 'deficit' ? 'deficit' : onBus ? 'baseBus' : 'openPort')}</p>
        <NumberField label={`${zh ? '供给上限' : 'Input cap'}${unit(item)}`} value={graph.maxInputs?.[port.entityId]}
          clearable placeholder={t('noLimit')} wide onChange={value => actions.onChangeInputCap(port.entityId, value)} />
        <div className="flow-inspector-actions">
          {node.kind === 'open_raw' && <button type="button" className="flow-button" title={t('expand', { name: item.plainName })}
            onClick={() => actions.onOpenPort(port.entityId)}>{zh ? '展开' : 'Expand'}</button>}
          <button type="button" className="flow-button" onClick={() => actions.onToggleBaseBus(port.entityId)}>
            {onBus ? (zh ? '移出母线' : 'Remove from Base Bus') : (zh ? '标为母线' : 'Mark as Base Bus')}
          </button>
        </div>
      </Section>
    })}
  </>
}

function GraphOverview({ project, solution, presets, entities, actions }: {
  project: FlowProject; solution: FlowInspectorProps['solution']; presets: Presets; entities: Entities; actions: InspectorActions
}) {
  const zh = useCatalog().lang === 'zh_CN'
  const t = useText()
  const { graph, expandPrefs } = project
  const bus = [...new Set(graph.baseBus)]
  const caps = Object.entries(graph.maxInputs ?? {})
  const suffix = graph.mode === 'batch' ? '' : `/${graph.timeUnit ?? 's'}`
  const machineCount = solution?.machines.reduce((sum, machine) => sum + machine.ceilMachines, 0)
  return <>
    <Section title={zh ? '产线概览' : 'Graph overview'}>
      <dl className="flow-inspector-grid">
        <Metric label={t('activeEu')} value={solution ? `${number(solution.energy.activeEuPerTick)} EU/t` : '—'} />
        <Metric label={t('peakEu')} value={solution ? `${number(solution.energy.peakEuPerTick)} EU/t` : '—'} />
        <Metric label={t('exactMachines')} value={machineCount === undefined ? '—' : number(machineCount)} />
        <Metric label={zh ? '循环数' : 'Cycles'} value={solution ? number(solution.cycles.length) : '—'} />
      </dl>
      <div className="flow-inspector-actions"><button type="button" className="flow-button" onClick={actions.onAddTarget}>
        {zh ? '添加目标' : 'Add Target'}
      </button></div>
    </Section>
    <Section title={t('baseBus')}>
      {bus.map(id => {
        const item = itemFor(entities, id)
        return <div key={id} className="flow-inspector-actions" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
          <ItemName item={item} />
          <button type="button" className="flow-button" aria-label={zh ? `从母线移除 ${item.plainName}` : `Remove ${item.plainName} from Base Bus`}
            onClick={() => actions.onToggleBaseBus(id)}>{zh ? '移除' : 'Remove'}</button>
        </div>
      })}
      {!bus.length && <p>{t('nothingHere')}</p>}
    </Section>
    <Section title={zh ? '供给上限' : 'Input caps'}>
      {caps.map(([id, cap]) => {
        const item = itemFor(entities, id)
        return <div key={id} style={narrow}>
          <ItemName item={item} />
          <div className="flow-inspector-actions" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={narrow}>{formatAmount(cap, item.kind)}{suffix}</span>
            <button type="button" className="flow-button"
              aria-label={zh ? `清除 ${item.plainName} 的供给上限` : `Clear input cap for ${item.plainName}`}
              onClick={() => actions.onChangeInputCap(id, null)}>{zh ? '清除上限' : 'Clear cap'}</button>
          </div>
        </div>
      })}
      {!caps.length && <p>{t('noLimit')}</p>}
    </Section>
    <Section title={zh ? '展开偏好' : 'Expand Preferences'}>
      <div className="flow-inspector-grid">
        <NumberField label={t('maxDepth')} value={expandPrefs.maxDepth} min={1} max={12} step={1}
          clearable placeholder={t('auto')} onChange={value => actions.onChangeExpandPrefs({ maxDepth: value })} />
        <NumberField label={t('maxNodes')} value={expandPrefs.maxNodes} min={1} max={256} step={1}
          clearable placeholder={t('auto')} onChange={value => actions.onChangeExpandPrefs({ maxNodes: value })} />
        <Field label={t('maxVoltage')} wide>
          <select value={expandPrefs.maxVoltageTier} onChange={event => actions.onChangeExpandPrefs({ maxVoltageTier: event.currentTarget.value as Tier })}>
            <option value="">{t('noLimit')}</option><TierOptions />
          </select>
        </Field>
        <PresetSelect label={zh ? '默认机器预设' : 'Default machine preset'} value={expandPrefs.defaultPreset} presets={presets}
          onChange={value => actions.onChangeExpandPrefs({ defaultPreset: value })} />
        <CoilSelect label={zh ? '默认加热线圈' : 'Default heating coil'} value={expandPrefs.defaultCoil} presets={presets}
          onChange={value => actions.onChangeExpandPrefs({ defaultCoil: value })} />
      </div>
    </Section>
  </>
}

export function FlowInspector(props: FlowInspectorProps) {
  const { project, projected, selectedNodeIds, solution, presets, categories, open, onOpenChange } = props
  const zh = useCatalog().lang === 'zh_CN'
  const t = useText()
  const [localOpen, setLocalOpen] = useState(true)
  const expanded = open ?? localOpen
  const bodyId = useId()
  const titleId = useId()
  const entities = { ...presets?.entities, ...props.entities, ...solution?.entities }
  const recipes = new Map(project.graph.nodes.map(node => [node.id, node]))
  const visuals = new Map(projected.nodes.map(node => [node.id, node]))
  const clusters = new Map(project.clusters.map(cluster => [cluster.id, cluster]))
  const results = new Map(solution?.nodes.map(node => [node.id, node]))
  const ids = [...selectedNodeIds].filter(id => visuals.has(id) || recipes.has(id) || clusters.has(id))
  const singleId = ids.length === 1 ? ids[0] : undefined
  const selected = singleId ? visuals.get(singleId) : undefined
  const recipe = singleId ? recipes.get(singleId) : undefined
  const cluster = singleId ? clusters.get(selected?.cluster?.id ?? singleId) : undefined
  const title = zh ? '检查器' : 'Inspector'
  const toggleLabel = t(expanded ? 'collapse' : 'expand', { name: title })
  let content: ReactNode
  if (expanded) {
    if (ids.length > 1) {
      content = <BulkEditor key={project.id} count={ids.length} recipeIds={ids.filter(id => recipes.has(id))}
        clusters={project.clusters} actions={props} />
    } else if (recipe) {
      const result = results.get(recipe.id) ?? selected?.result
      content = <RecipeEditor key={`${project.id}:${recipe.id}:${recipe.recipeId}`} node={recipe}
        result={result?.recipeId === recipe.recipeId ? result : undefined} presets={presets} entities={entities} actions={props} />
    } else if (cluster) {
      content = <ClusterEditor key={`${project.id}:${cluster.id}`} cluster={cluster} project={project}
        results={results} entities={entities} categories={categories} actions={props} />
    } else if (selected && selected.kind !== 'cluster' && selected.kind !== 'recipe') {
      content = <TerminalEditor key={`${project.id}:${selected.id}`} node={selected} project={project} entities={entities} actions={props} />
    } else {
      content = <GraphOverview key={project.id} project={project} solution={solution} presets={presets} entities={entities} actions={props} />
    }
  }
  return <aside className="flow-inspector" aria-labelledby={titleId} data-collapsed={!expanded}>
    <header className="flow-inspector-heading">
      <h2 id={titleId}>{title}</h2>
      <button type="button" className="flow-button" aria-label={toggleLabel} title={toggleLabel}
        aria-controls={bodyId} aria-expanded={expanded} onClick={() => {
          if (open === undefined) setLocalOpen(!expanded)
          onOpenChange?.(!expanded)
        }}>{expanded ? '▸' : '◂'}</button>
    </header>
    <div id={bodyId} className="flow-inspector-body" hidden={!expanded}>{content}</div>
  </aside>
}
