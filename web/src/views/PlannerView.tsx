import {
  useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ChangeEvent,
} from 'react'
import { api } from '../api/client'
import type { Entities, FlowExpandRequest, FlowPresetsResponse, FlowRequest, FlowResult, ItemSummary } from '../api/types'
import { GearIcon } from '../components/SettingsDialog'
import { Link } from '../components/Ui'
import { FlowBalanceDrawer } from '../flow/FlowBalanceDrawer'
import { FlowCanvas, type FlowCanvasHandle } from '../flow/FlowCanvas'
import { FlowInspector, type InspectorActions } from '../flow/FlowInspector'
import { FlowPortPicker } from '../flow/FlowPortPicker'
import { projectGraph } from '../flow/flowLayout'
import {
  addProject, applyBaseBusPreset, closeProject, createCluster, createEmptyProject, dissolveCluster, exportProjectJson,
  loadStudioProjects, parseImportedProject, pushHistory, redoProject, removeNodes, removeTarget, renameCluster, renameProject,
  replaceNodeRecipe, replaceProject, saveStudioProjects, setInputCap, setNodeChoice, switchProject, toggleBaseBusEntity,
  toggleClusterCollapsed, undoProject, updateNodeLimits, updateNodeMachine, upsertTarget,
} from '../flow/flowStore'
import type { FlowProject, HistoryState, StudioStorage } from '../flow/types'
import { t as translate, type TextKey } from '../i18n'
import { number } from '../recipes/parts'
import { useCatalog, useResource, useText } from '../state'

type Expansion = Pick<FlowExpandRequest, 'expandEntityId' | 'recipeId'> & { automatic?: boolean }
type Picker = { kind: 'search' } | { kind: 'port'; entityId: string } | { kind: 'recipe'; entityId: string; nodeId: string }
type RequestScope = { graph: FlowRequest; lang: string; catalogId: string }
type Solved = RequestScope & { solution?: FlowResult; truncated?: boolean }
type Failed = RequestScope & { message: string; expansion?: Expansion }
type Studio = StudioStorage & {
  histories: ReadonlyMap<string, HistoryState>
  navigationKey?: string
  expansion?: Expansion
  solved?: Solved
  failed?: Failed
}

const emptyHistory: HistoryState = { past: [], future: [] }
const emptySelection: ReadonlySet<string> = new Set()
const automaticExpansion: Expansion = { automatic: true }
const inspectorMedia = '(max-width: 960px)'
const wideScreen = () => !window.matchMedia?.(inspectorMedia).matches
const serverWideScreen = () => true
const editable = 'input, select, textarea, dialog, [contenteditable]:not([contenteditable="false"])'
const objectiveLabels = {
  min_eu: 'minEu', min_machines: 'minMachines', min_raw: 'minRaw', max_target: 'flowMaxTarget',
} as const satisfies Record<NonNullable<FlowRequest['objective']>, TextKey>
const statuses: Partial<Record<string, TextKey>> = {
  optimal: 'flowOptimal', infeasible: 'flowInfeasible', unbounded: 'flowUnbounded', iteration_limit: 'flowIterationLimit',
}

function subscribeToInspectorScreen(listener: () => void) {
  const media = window.matchMedia?.(inspectorMedia)
  media?.addEventListener('change', listener)
  return () => media?.removeEventListener('change', listener)
}

function getProject(studio: Studio) {
  // Initialization and closing the last tab always leave one active project.
  return studio.projects.find(project => project.id === studio.activeId)!
}

function setActive(studio: Studio, next: Studio) {
  return studio.activeId === next.activeId ? next : { ...next, expansion: undefined, solved: undefined, failed: undefined }
}

function recordEdit(studio: Studio, before: FlowProject, after: FlowProject, preserveLink = false): Studio {
  if (before === after) return studio
  const history = studio.histories.get(before.id) ?? emptyHistory
  const histories = new Map(studio.histories).set(before.id, { past: pushHistory(history.past, before), future: [] })
  return replaceProject({ ...studio, histories }, {
    ...after, updatedAt: Date.now(), linkedTarget: preserveLink ? after.linkedTarget : undefined,
  })
}

function placeholderName(name: string) {
  return name === translate('en_US', 'flowUntitled') || name === translate('zh_CN', 'flowUntitled')
}

function withSolvedName(project: FlowProject, solution?: FlowResult): FlowProject {
  const [target] = project.graph.targets
  const name = target && project.graph.targets.length === 1 && solution?.entities[target.entityId]?.plainName
  return name && placeholderName(project.name) ? renameProject(project, name) : project
}

function sameTopology(graph: FlowRequest, previous: FlowRequest) {
  if (graph === previous) return true
  if (graph.nodes.length !== previous.nodes.length || graph.targets.length !== previous.targets.length) return false
  const recipes = new Map(previous.nodes.map(node => [node.id, node.recipeId]))
  const targets = new Set(previous.targets.map(target => target.entityId))
  return graph.nodes.every(node => recipes.get(node.id) === node.recipeId) &&
    graph.targets.every(target => targets.has(target.entityId))
}

function ProjectTab({ project, active, onActivate, onRename, onClose }: {
  project: FlowProject; active: boolean; onActivate: () => void; onRename: (name: string) => void; onClose: () => void
}) {
  const t = useText()
  const [draft, setDraft] = useState<string | null>(null)
  const renameLabel = t('flowRenameProject', { name: project.name })
  const closeLabel = t('flowCloseProject', { name: project.name })
  return <div className="flow-project-tab">
    {draft === null ? <button type="button" className="flow-button flow-project-name" aria-current={active || undefined}
      title={project.name} onClick={onActivate} onDoubleClick={() => setDraft(project.name)}>
      <span>{project.name}</span>
    </button> : <input className="flow-project-name" aria-label={t('flowProjectName')} value={draft}
      autoFocus onFocus={event => event.currentTarget.select()}
      onChange={event => setDraft(event.currentTarget.value)}
      onBlur={event => { onRename(event.currentTarget.value); setDraft(null) }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') { event.stopPropagation(); setDraft(null) }
      }} />}
    <button type="button" className="flow-button" aria-label={renameLabel} title={renameLabel}
      onClick={() => { onActivate(); setDraft(project.name) }}>✎</button>
    <button type="button" className="flow-button" aria-label={closeLabel} title={closeLabel} onClick={onClose}>×</button>
  </div>
}

function ParamBar({ graph, presets, solution, status, busy, editGraph }: {
  graph: FlowRequest; presets?: FlowPresetsResponse; solution?: FlowResult; status: string; busy: boolean
  editGraph: (edit: (graph: FlowRequest) => FlowRequest) => void
}) {
  const { lang } = useCatalog()
  const t = useText()
  const mode = graph.mode ?? 'rate'
  const objective = graph.objective ?? 'min_eu'
  const bus = new Set(graph.baseBus)
  const preset = presets?.baseBuses.find(entry =>
    !!entry.entityIds.length && bus.size === new Set(entry.entityIds).size && entry.entityIds.every(id => bus.has(id)))
  const busValue = preset?.id ?? (bus.size ? '__custom' : '')
  return <div className="flow-param-bar">
    <label className="flow-param-field">{t('flowEraBaseBus')}
      <select value={busValue} onChange={event => {
        const entry = presets?.baseBuses.find(preset => preset.id === event.currentTarget.value)
        editGraph(graph => applyBaseBusPreset(graph, entry?.entityIds ?? []))
      }}>
        <option value="">{t('flowNoBus')}</option>
        {busValue === '__custom' && <option value="__custom" disabled>{t('flowCustomBus')}</option>}
        {presets?.baseBuses.map(entry => <option key={entry.id} value={entry.id}>
          {lang === 'zh_CN' ? entry.nameZh : entry.nameEn}
        </option>)}
      </select>
    </label>
    <div className="flow-segmented" role="group" aria-label={t('flowMode')}>
      {(['rate', 'batch'] as const).map(value => <button key={value} type="button" className="flow-button"
        aria-pressed={mode === value} onClick={() => editGraph(graph => (graph.mode ?? 'rate') === value
          ? graph : { ...graph, mode: value })}>{t(value === 'rate' ? 'rateMode' : 'batchMode')}</button>)}
    </div>
    {mode === 'rate' && <label className="flow-param-field">{t('timeUnit')}
      <select value={graph.timeUnit ?? 's'} onChange={event => {
        const timeUnit = event.currentTarget.value as FlowRequest['timeUnit']
        editGraph(graph => ({ ...graph, timeUnit }))
      }}>
        <option value="t">{t('perTick')}</option><option value="s">{t('perSecond')}</option><option value="m">{t('perMinute')}</option>
      </select>
    </label>}
    <label className="flow-param-field">{t('objective')}
      <select value={objective} onChange={event => {
        const objective = event.currentTarget.value as FlowRequest['objective']
        editGraph(graph => ({ ...graph, objective }))
      }}>
        {Object.entries(objectiveLabels).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
      </select>
    </label>
    {(objective === 'max_target' || graph.maxTotalEu !== undefined) &&
      <label className="flow-param-field">{t('flowMaxTotalEu')}
        <input className="flow-power-cap" type="number" min={0} step="any" placeholder={t('noLimit')}
          value={graph.maxTotalEu ?? ''} onChange={event => {
            const input = event.currentTarget
            if (!input.validity.valid) return
            const maxTotalEu = input.value === '' ? undefined : input.valueAsNumber
            if (maxTotalEu === undefined || Number.isFinite(maxTotalEu)) editGraph(graph =>
              graph.maxTotalEu === maxTotalEu ? graph : { ...graph, maxTotalEu })
          }} />
      </label>}
    <div className="flow-param-readout" role="status" aria-busy={busy}>
      <span>{t('activeEu')}: <strong>{solution ? `${number(solution.energy.activeEuPerTick)} EU/t` : '—'}</strong></span>
      <span>{t('peakEu')}: <strong>{solution ? `${number(solution.energy.peakEuPerTick)} EU/t` : '—'}</strong></span>
      <span>{t('flowTotalMachines')}: <strong>{solution ? number(solution.machines.reduce((sum, m) => sum + m.ceilMachines, 0)) : '—'}</strong></span>
      <span>{t('flowCycleCount')}: <strong>{solution ? number(solution.cycles.length) : '—'}</strong></span>
      <span className="flow-chip" data-tone={solution?.cycles.length ? 'cycle' : undefined}>{status}</span>
    </div>
  </div>
}

export function PlannerView({ dark = false, setDark }: { dark?: boolean; setDark?: (dark: boolean) => void }) {
  const { catalogId, lang, query, navigationIndex, searchOpen, setSearchOpen, settingsOpen, setSettingsOpen, setSlot } = useCatalog()
  const t = useText()
  const presets = useResource(['flow-presets', lang], signal => api.flowPresets(lang, signal), catalogId)
  const listed = useResource(['categories', lang], signal => api.categories(lang, signal), catalogId)
  const categories = useMemo(() => new Map(listed.data?.categories.map(category => [category.id, category])), [listed.data])
  const [studio, setStudio] = useState<Studio>(() => {
    const saved: Studio = { ...loadStudioProjects(), histories: new Map() }
    return saved.activeId ? saved : addProject(saved, createEmptyProject(t('flowUntitled'), lang))
  })
  const project = getProject(studio)
  const { id: projectId, graph } = project
  const { expansion, failed, solved } = studio
  const history = studio.histories.get(projectId) ?? emptyHistory
  const [inspectorOverride, setInspectorOpen] = useState<boolean>()
  const wide = useSyncExternalStore(subscribeToInspectorScreen, wideScreen, serverWideScreen)
  const inspectorOpen = inspectorOverride ?? wide
  const [selection, setSelection] = useState<{ projectId: string; ids: Set<string> }>()
  const [pickerState, setPickerState] = useState<{ projectId: string; picker: Picker }>()
  const picker = pickerState?.projectId === projectId ? pickerState.picker : undefined
  const [picked, setPicked] = useState<{ lang: string; items: Entities }>()
  const [importError, setImportError] = useState(false)
  const [fitVersion, setFitVersion] = useState(0)
  const canvasRef = useRef<FlowCanvasHandle>(null)
  const importRef = useRef<HTMLInputElement>(null)
  const requestSeq = useRef(0)
  const { projects, activeId } = studio
  const target = query.get('target')?.trim() ?? ''
  const amountParam = Number(query.get('amount'))
  const amount = amountParam > 0 && amountParam <= 1e9 ? amountParam : target.startsWith('f_') ? 1000 : 1
  const navigationKey = JSON.stringify([navigationIndex, target, amount])
  const ingesting = !!target && studio.navigationKey !== navigationKey
  const expandPrefs = expansion ? project.expandPrefs : undefined
  const currentSolve = solved?.graph === graph && solved.lang === lang && solved.catalogId === catalogId
  const currentError = failed?.graph === graph && failed.lang === lang && failed.catalogId === catalogId ? failed : undefined
  const solution = graph.targets.length && solved?.lang === lang && solved.catalogId === catalogId &&
    sameTopology(graph, solved.graph) ? solved.solution : undefined
  const busy = !!catalogId && (ingesting || !!graph.targets.length && (!!expansion || (!currentSolve && !currentError)))
  const entities = useMemo(() => ({
    ...presets.data?.entities, ...(picked?.lang === lang ? picked.items : undefined), ...solution?.entities,
  }), [presets.data, picked, lang, solution])
  const projected = useMemo(() => projectGraph(graph, solution, project.clusters, project.positions),
    [graph, solution, project.clusters, project.positions])
  const machineByNodeId = useMemo(() => new Map(graph.nodes.map(node => [node.id, node.machine])), [graph.nodes])
  const selected = useMemo(() => {
    if (selection?.projectId !== projectId || !selection.ids.size) return emptySelection
    const visible = new Set([...projected.nodes.map(node => node.id), ...project.clusters.map(cluster => cluster.id)])
    return new Set([...selection.ids].filter(id => visible.has(id)))
  }, [selection, projectId, projected.nodes, project.clusters])
  const selectedRecipes = graph.nodes.filter(node => selected.has(node.id)).map(node => node.id)
  const assigned = new Set(project.clusters.flatMap(cluster => cluster.nodeIds))
  const packable = selectedRecipes.filter(id => !assigned.has(id))

  useEffect(() => saveStudioProjects({ projects, activeId }), [projects, activeId])

  const ingestTarget = useEffectEvent(() => {
    if (studio.navigationKey === navigationKey || (target && !catalogId)) return
    if (target) {
      setSelection(undefined)
      setPickerState(undefined)
      setSlot(null)
    }
    const fresh = target ? createEmptyProject(t('flowUntitled'), lang) : undefined
    setStudio(studio => {
      if (studio.navigationKey === navigationKey) return studio
      const next = { ...studio, navigationKey }
      if (!fresh) return next
      const matching = studio.projects.find(project => {
        const [entry] = project.graph.targets
        return project.linkedTarget && project.graph.targets.length === 1 && entry.entityId === target && entry.amount === amount
      })
      if (matching) {
        const active = setActive(next, switchProject(next, matching.id))
        return matching.graph.nodes.length ? active : { ...active, expansion: automaticExpansion, failed: undefined }
      }
      const current = getProject(studio)
      const canReuse = !current.graph.nodes.length && !current.graph.targets.length && placeholderName(current.name)
      const base = canReuse ? current : fresh
      const linked = { ...base, graph: upsertTarget(base.graph, target, amount), linkedTarget: true }
      const updated = canReuse
        ? recordEdit(next, current, linked, true)
        : setActive(next, addProject(next, linked))
      return { ...updated, expansion: automaticExpansion, failed: undefined }
    })
  })
  useLayoutEffect(() => { ingestTarget() }, [navigationKey, catalogId])

  useLayoutEffect(() => {
    if (!catalogId || ingesting || !graph.targets.length || (!expansion && (currentSolve || currentError))) return
    const controller = new AbortController()
    const seq = ++requestSeq.current
    const scope = { graph, lang, catalogId }
    const isCurrent = () => !controller.signal.aborted && seq === requestSeq.current
    const matches = (state: Studio) => state.activeId === projectId && getProject(state).graph === graph &&
      state.expansion === expansion && (!expansion || getProject(state).expandPrefs === expandPrefs)

    const timer = window.setTimeout(async () => {
      try {
        const expanded = expansion && await api.flowExpand({
          ...graph, ...expandPrefs, lang, expandEntityId: expansion.expandEntityId, recipeId: expansion.recipeId,
        }, controller.signal)
        if (!isCurrent()) return
        // Expansion appends nodes. Retain the editor's original targets and parameters.
        const nextGraph = expanded && expanded.graph.nodes.length !== graph.nodes.length
          ? { ...graph, nodes: expanded.graph.nodes } : graph
        const solution = (expanded || undefined)?.solution ?? await api.flowSolve({ ...nextGraph, lang }, controller.signal)
        if (!isCurrent()) return
        setStudio(state => {
          if (!matches(state)) return state
          const before = getProject(state)
          const after = nextGraph === graph ? before : { ...before, graph: nextGraph }
          const updated = recordEdit(state, before, after, !!expansion?.automatic)
          return replaceProject({
            ...updated, expansion: undefined, failed: undefined,
            solved: {
              ...scope, graph: nextGraph, solution,
              truncated: expanded ? expanded.truncated : state.solved?.truncated,
            },
          }, withSolvedName(getProject(updated), solution))
        })
      } catch (error) {
        if (!isCurrent()) return
        const message = error instanceof Error ? error.message : String(error)
        setStudio(state => matches(state) ? {
          ...state, expansion: undefined, failed: { ...scope, expansion, message },
        } : state)
      }
    }, expansion ? 0 : 140)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [catalogId, lang, projectId, graph, ingesting, expansion, expandPrefs, currentSolve, currentError])

  function select(ids: Set<string>) {
    setSelection({ projectId, ids })
    setSlot(null)
  }
  function changeProject(edit: (current: FlowProject) => FlowProject, id = projectId, expand?: Expansion) {
    setStudio(state => {
      const before = state.projects.find(entry => entry.id === id)
      if (!before) return state
      const after = edit(before)
      const updated = recordEdit(state, before, after)
      if (state.activeId !== id || after.graph === before.graph) return updated
      // Keep first-target expansion queued through parameter edits made before it completes.
      const stillExpanding = state.expansion?.automatic && !after.graph.nodes.length &&
        before.graph.targets.every(target => after.graph.targets.some(entry => entry.entityId === target.entityId))
      return { ...updated, expansion: expand ?? (stillExpanding ? state.expansion : undefined), failed: undefined }
    })
  }
  function editGraph(edit: (graph: FlowRequest) => FlowRequest) {
    changeProject(project => {
      const graph = edit(project.graph)
      return graph === project.graph ? project : { ...project, graph }
    })
  }
  function activate(next: (state: Studio) => Studio) {
    setStudio(state => setActive(state, next(state)))
    setSelection(undefined)
    setPickerState(undefined)
    setSlot(null)
  }
  function closeTab(id: string) {
    const fallback = createEmptyProject(t('flowUntitled'), lang)
    const close = (state: Studio) => {
      const next = closeProject(state, id)
      if (next === state) return state
      const histories = new Map(next.histories)
      histories.delete(id)
      return { ...(next.activeId ? next : addProject(next, fallback)), histories }
    }
    if (id === projectId) activate(close)
    else setStudio(close)
  }
  function stepHistory(step: typeof undoProject) {
    setStudio(state => {
      const project = getProject(state)
      const history = state.histories.get(project.id) ?? emptyHistory
      const next = step(project, history)
      if (next.project === project) return state
      return replaceProject({
        ...state, histories: new Map(state.histories).set(project.id, next.history), expansion: undefined, failed: undefined,
      }, next.project)
    })
  }
  function startExpansion(next: Expansion) {
    setStudio(state => state.activeId === projectId
      ? { ...state, expansion: next, failed: undefined } : state)
  }
  function showPicker(picker: Picker) {
    setPickerState({ projectId, picker })
    setSlot(null)
  }
  function onAddTarget(entityId: string, amount: number, item: ItemSummary) {
    setPicked(previous => ({ lang, items: { ...(previous?.lang === lang ? previous.items : undefined), [entityId]: item } }))
    changeProject(project => {
      const graph = upsertTarget(project.graph, entityId, amount)
      return graph === project.graph ? project : { ...project, graph }
    }, projectId, graph.nodes.length ? undefined : automaticExpansion)
  }
  function deleteRecipes(ids: string[]) {
    const removed = new Set(ids)
    changeProject(project => {
      const result = removeNodes(project.graph, project.clusters, ids)
      if (result.graph === project.graph) return project
      const dissolved = new Set(project.clusters.filter(cluster => cluster.nodeIds.every(id => removed.has(id))).map(cluster => cluster.id))
      const positions = Object.fromEntries(Object.entries(project.positions).filter(([id]) => !removed.has(id) && !dissolved.has(id)))
      return { ...project, ...result, positions }
    })
    select(new Set([...selected].filter(id => !removed.has(id))))
  }
  function relayout() {
    if (!Object.keys(project.positions).length) canvasRef.current?.fitView()
    else {
      changeProject(project => ({ ...project, positions: {} }))
      setFitVersion(version => version + 1)
    }
  }

  const onStudioKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || picker || searchOpen || settingsOpen ||
      (event.target instanceof Element && event.target.closest(editable))) return
    const key = event.key.toLowerCase()
    if (event.ctrlKey || event.metaKey) {
      if (key === 'y' || (key === 'z' && event.shiftKey)) stepHistory(redoProject)
      else if (key === 'z') stepHistory(undoProject)
      else return
    } else if (key === 'delete' || key === 'backspace') {
      if (!selectedRecipes.length) return
      deleteRecipes(selectedRecipes)
    } else if (key === 'f' || key === '0') canvasRef.current?.fitView()
    else if (key === 'escape') { select(new Set()); canvasRef.current?.clearWireSelection() }
    else return
    event.preventDefault()
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onStudioKey(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  const actions = {
    onChangeMachine: (id, patch) => editGraph(graph => updateNodeMachine(graph, id, patch)),
    onChangeLimits: (id, patch) => editGraph(graph => updateNodeLimits(graph, id, patch)),
    onChangeChoice: (id, slot, entity) => editGraph(graph => setNodeChoice(graph, id, slot, entity)),
    onSwitchRecipe: (nodeId, entityId) => showPicker({ kind: 'recipe', nodeId, entityId }),
    onRemoveNodes: deleteRecipes,
    onPackCluster: (ids, name) => {
      const clusters = createCluster(project.clusters, ids, name)
      if (clusters === project.clusters) return
      changeProject(project => ({ ...project, clusters }))
      select(new Set([clusters.at(-1)!.id]))
    },
    onSetVoltageTier: (ids, voltageTier) =>
      editGraph(graph => ids.reduce((current, id) => updateNodeMachine(current, id, { voltageTier }), graph)),
    onRenameCluster: (id, name) => changeProject(project => {
      const clusters = renameCluster(project.clusters, id, name)
      return clusters === project.clusters ? project : { ...project, clusters }
    }),
    onToggleCluster: id => {
      changeProject(project => {
        const clusters = toggleClusterCollapsed(project.clusters, id)
        return clusters === project.clusters ? project : { ...project, clusters }
      })
      select(new Set([id]))
    },
    onDissolveCluster: id => {
      changeProject(project => {
        const clusters = dissolveCluster(project.clusters, id)
        if (clusters === project.clusters) return project
        const positions = { ...project.positions }
        delete positions[id]
        return { ...project, clusters, positions }
      })
      select(new Set(project.clusters.find(cluster => cluster.id === id)?.nodeIds))
    },
    onAddTarget: () => showPicker({ kind: 'search' }),
    onChangeTarget: (entity, amount) => editGraph(graph => upsertTarget(graph, entity, amount)),
    onRemoveTarget: entity => editGraph(graph => removeTarget(graph, entity)),
    onChangeInputCap: (entity, cap) => editGraph(graph => setInputCap(graph, entity, cap)),
    onToggleBaseBus: entity => editGraph(graph => toggleBaseBusEntity(graph, entity)),
    onOpenPort: entityId => showPicker({ kind: 'port', entityId }),
    onChangeExpandPrefs: patch => changeProject(project => {
      const keys = Object.keys(patch) as (keyof FlowProject['expandPrefs'])[]
      return keys.every(key => project.expandPrefs[key] === patch[key]) ? project
        : { ...project, expandPrefs: { ...project.expandPrefs, ...patch } }
    }),
  } satisfies InspectorActions

  async function importJson(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    try {
      const imported = parseImportedProject(await file.text())
      if (!imported) { setImportError(true); return }
      const fresh = createEmptyProject(imported.name, lang)
      activate(studio => addProject(studio, { ...imported, id: fresh.id, updatedAt: fresh.updatedAt, linkedTarget: undefined }))
      setImportError(false)
    } catch { setImportError(true) }
  }
  function exportJson() {
    const blob = new Blob([exportProjectJson(project, currentSolve ? solution : undefined)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `neoflow-${project.id.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const statusKey = !catalogId ? 'waiting' : expansion || ingesting ? 'flowExpanding'
    : busy ? 'flowSolving' : currentError ? (currentError.expansion ? 'flowExpandFailed' : 'flowSolveFailed')
      : solution ? statuses[solution.status] : 'flowIdle'
  const status = statusKey ? t(statusKey) : solution?.status ?? ''
  const toggleInspector = t(inspectorOpen ? 'collapse' : 'expand', { name: t('flowInspector') })
  const closePicker = () => setPickerState(undefined)
  const truncated = !!solution && solved?.truncated

  return <main className="flow-studio" aria-label={t('flowStudio')} data-inspector-open={inspectorOpen}>
    <header className="flow-studio-bar">
      <Link to="/" className="flow-button">← {t('flowBackCatalog')}</Link>
      <h1 className="flow-brand">{t('flowStudio')}</h1>
      <nav className="flow-project-tabs" aria-label={t('flowProjects')}>
        {projects.map(tab => <ProjectTab key={tab.id} project={tab} active={tab.id === projectId}
          onActivate={() => { if (tab.id !== projectId) activate(state => switchProject(state, tab.id)) }}
          onRename={name => changeProject(project => renameProject(project, name), tab.id)}
          onClose={() => closeTab(tab.id)} />)}
      </nav>
      <button type="button" className="flow-button" aria-label={t('flowNewProject')} title={t('flowNewProject')}
        onClick={() => {
          const fresh = createEmptyProject(t('flowUntitled'), lang)
          activate(state => addProject(state, fresh))
        }}>+</button>
      <div className="flow-studio-actions">
        <button type="button" className="flow-button" title="Ctrl+Z" aria-keyshortcuts="Control+Z Meta+Z"
          disabled={!history.past.length} onClick={() => stepHistory(undoProject)}>{t('flowUndo')}</button>
        <button type="button" className="flow-button" title="Ctrl+Y / Ctrl+Shift+Z"
          aria-keyshortcuts="Control+Y Meta+Y Control+Shift+Z Meta+Shift+Z" disabled={!history.future.length}
          onClick={() => stepHistory(redoProject)}>{t('flowRedo')}</button>
        <button type="button" className="flow-button" aria-haspopup="dialog" onClick={actions.onAddTarget}>{t('flowAddTarget')}</button>
        <button type="button" className="flow-button" disabled={!catalogId || !graph.targets.length || !!expansion || ingesting}
          onClick={() => startExpansion({})}>{t('flowAutoExpand')}</button>
        <button type="button" className="flow-button" disabled={packable.length < 2}
          onClick={() => actions.onPackCluster(packable, t('flowClusterName', { number: project.clusters.length + 1 }))}>{t('flowPackCluster')}</button>
        <button type="button" className="flow-button" aria-keyshortcuts="F 0" onClick={relayout}>{t('flowFitView')}</button>
        <button type="button" className="flow-button" onClick={exportJson}>{t('exportJson')}</button>
        <button type="button" className="flow-button" onClick={() => importRef.current?.click()}>{t('flowImportJson')}</button>
        <input type="file" accept=".json,application/json" hidden ref={importRef} onChange={importJson} />
        <button type="button" className="flow-button" aria-haspopup="dialog" title={`${t('search')} (Ctrl+K)`}
          onClick={() => { setSlot(null); setSearchOpen(true) }}>{t('search')}</button>
        <button type="button" className="flow-button" aria-label={t('settings')} title={t('settings')} aria-haspopup="dialog"
          onClick={() => { setSlot(null); setSettingsOpen(true) }}><GearIcon /></button>
        {setDark && <button type="button" className="flow-button" aria-label={t('theme')} title={t('theme')}
          aria-pressed={dark} onClick={() => setDark(!dark)}>{t(dark ? 'dark' : 'classic')}</button>}
      </div>
      <button type="button" className="flow-button flow-inspector-toggle" aria-expanded={inspectorOpen} title={toggleInspector}
        onClick={() => setInspectorOpen(!inspectorOpen)}>{t('flowInspector')}</button>
    </header>
    <ParamBar key={projectId} {...{ graph, solution, status, busy, editGraph }} presets={presets.data} />
    <div className="flow-workspace">
      <FlowCanvas key={projectId} ref={canvasRef} graph={projected} solution={solution} entities={entities} categories={categories}
        presets={presets.data} mode={solution?.mode ?? graph.mode} timeUnit={solution?.timeUnit ?? graph.timeUnit}
        machineByNodeId={machineByNodeId} selectedNodeIds={selected} onSelectionChange={select} fitKey={fitVersion}
        onChangeMachine={actions.onChangeMachine} onOpenPort={actions.onOpenPort} onToggleCluster={actions.onToggleCluster}
        onMoveNodes={positions => changeProject(project => ({ ...project, positions: { ...project.positions, ...positions } }))}
        emptyState={<>
          <h2>{t('flowEmptyTitle')}</h2><p>{t('flowEmptyHint')}</p>
          <button type="button" className="flow-button" aria-haspopup="dialog" onClick={actions.onAddTarget}>{t('flowAddTarget')}</button>
        </>} />
      <FlowInspector {...actions} {...{ project, projected, solution, entities, categories }}
        selectedNodeIds={selected} presets={presets.data} open={inspectorOpen} onOpenChange={setInspectorOpen} />
      {(importError || currentError || truncated) && <div className="flow-studio-notices">
        {importError && <div className="flow-chip" data-tone="warning" role="alert">
          {t('flowInvalidImport')}{' '}<button type="button" className="flow-button" onClick={() => setImportError(false)}>{t('close')}</button>
        </div>}
        {currentError && <div className="flow-chip" data-tone="warning" role="alert">
          {status} {currentError.message}{' '}
          <button type="button" className="flow-button" onClick={() => setStudio(state => ({
            ...state, failed: undefined, expansion: currentError.expansion,
          }))}>{t('retry')}</button>
        </div>}
        {truncated && <div className="flow-chip" data-tone="warning" role="status">{t('planTruncated')}</div>}
      </div>}
    </div>
    <FlowBalanceDrawer solution={solution} categories={categories} presets={presets.data} checkedRaw={project.checkedRaw}
      baseBus={graph.baseBus} onExpand={actions.onOpenPort} onToggleBaseBus={actions.onToggleBaseBus}
      onCheckRaw={(entity, checked) => changeProject(project => ({
        ...project, checkedRaw: checked ? [...new Set([...project.checkedRaw, entity])] : project.checkedRaw.filter(id => id !== entity),
      }))}
      onFocusNode={nodeId => {
        const visual = projected.nodes.find(node => node.id === nodeId || node.cluster?.nodeIds.includes(nodeId))
        if (visual) select(new Set([visual.id]))
        canvasRef.current?.focusNode(nodeId)
      }} />
    {picker && !searchOpen && !settingsOpen && (picker.kind === 'search'
      ? <FlowPortPicker open mode="search" onClose={closePicker} onAddTarget={onAddTarget} />
      : <FlowPortPicker open mode="candidates" onClose={closePicker} graph={graph} expandPrefs={project.expandPrefs}
        expandEntityId={picker.entityId} entities={entities} categories={categories}
        currentRecipeId={picker.kind === 'recipe' ? graph.nodes.find(node => node.id === picker.nodeId)?.recipeId : undefined}
        onMarkBaseBus={entity => {
          if (!graph.baseBus?.includes(entity)) actions.onToggleBaseBus(entity)
        }}
        onSelectRecipe={recipeId => {
          if (picker.kind === 'recipe') changeProject(project => {
            const graph = replaceNodeRecipe(project.graph, picker.nodeId, recipeId, project.expandPrefs.defaultPreset)
            return graph === project.graph ? project : { ...project, graph }
          })
          else startExpansion({ expandEntityId: picker.entityId, recipeId })
        }} />)}
  </main>
}
