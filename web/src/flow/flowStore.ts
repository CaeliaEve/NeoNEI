import { voltageTiers, type FlowNodeInput, type FlowRequest, type FlowResult, type MachineConfig } from '../api/types'
import type { ClusterDef, FlowProject, HistoryState, StudioStorage } from './types'

const storageKey = 'neonei.flow.v1'
const historyLimit = 50

function newId(prefix: string): string {
  const token = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `${prefix}-${token}`
}

export function createEmptyProject(name: string, lang: string): FlowProject {
  return {
    id: newId('project'), name, updatedAt: Date.now(),
    graph: { mode: 'rate', timeUnit: 's', objective: 'min_eu', lang, targets: [], nodes: [], baseBus: [] },
    expandPrefs: {
      maxDepth: 6, maxNodes: 64, maxVoltageTier: '', defaultPreset: '', defaultCoil: '',
      excludeCategories: [], preferAdapters: [], overrides: {},
    },
    clusters: [], positions: {}, checkedRaw: [],
  }
}

export function loadStudioProjects(): StudioStorage {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    const saved = isRecord(raw) ? raw : {}
    const entries = Array.isArray(raw) ? raw : saved.projects
    if (Array.isArray(entries)) {
      const projects: FlowProject[] = []
      const ids = new Set<string>()
      for (const entry of entries) {
        if (isProject(entry) && !ids.has(entry.id)) {
          projects.push(entry)
          ids.add(entry.id)
        }
      }
      const activeId = typeof saved.activeId === 'string' && ids.has(saved.activeId)
        ? saved.activeId : projects[0]?.id ?? null
      return { projects, activeId }
    }
  } catch { /* Storage may be unavailable or contain invalid JSON. */ }
  return { projects: [], activeId: null }
}

export function saveStudioProjects({ projects, activeId }: StudioStorage): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ projects, activeId }))
  } catch { /* In-memory editing still works when storage is disabled or full. */ }
}

export function addProject<T extends StudioStorage>(studio: T, project: FlowProject): T {
  return studio.projects.some(entry => entry.id === project.id) ? studio
    : { ...studio, activeId: project.id, projects: [...studio.projects, project] }
}

export function switchProject<T extends StudioStorage>(studio: T, id: string): T {
  return studio.activeId === id || !studio.projects.some(project => project.id === id) ? studio
    : { ...studio, activeId: id }
}

export function renameProject(project: FlowProject, name: string): FlowProject {
  const trimmed = name.trim()
  return trimmed && trimmed !== project.name ? { ...project, name: trimmed } : project
}

export function replaceProject<T extends StudioStorage>(studio: T, project: FlowProject): T {
  return { ...studio, projects: studio.projects.map(entry => entry.id === project.id ? project : entry) }
}

export function closeProject<T extends StudioStorage>(studio: T, id: string): T {
  const index = studio.projects.findIndex(project => project.id === id)
  if (index < 0) return studio
  const projects = studio.projects.filter(project => project.id !== id)
  const activeId = studio.activeId === id ? projects[Math.min(index, projects.length - 1)]?.id ?? null : studio.activeId
  return { ...studio, projects, activeId }
}

export function pushHistory(past: readonly FlowProject[], snapshot: FlowProject): FlowProject[] {
  return [...past.slice(1 - historyLimit), snapshot]
}

export function undoProject(project: FlowProject, history: HistoryState): { project: FlowProject; history: HistoryState } {
  const previous = history.past.at(-1)
  return previous ? {
    project: previous,
    history: { past: history.past.slice(0, -1), future: pushHistory(history.future, project) },
  } : { project, history }
}

export function redoProject(project: FlowProject, history: HistoryState): { project: FlowProject; history: HistoryState } {
  const next = history.future.at(-1)
  return next ? {
    project: next,
    history: { past: pushHistory(history.past, project), future: history.future.slice(0, -1) },
  } : { project, history }
}

function updateNode(graph: FlowRequest, nodeId: string, update: (node: FlowNodeInput) => FlowNodeInput): FlowRequest {
  const index = graph.nodes.findIndex(node => node.id === nodeId)
  if (index < 0) return graph
  const node = update(graph.nodes[index])
  if (node === graph.nodes[index]) return graph
  const nodes = [...graph.nodes]
  nodes[index] = node
  return { ...graph, nodes }
}

export function updateNodeMachine(graph: FlowRequest, nodeId: string, patch: Partial<MachineConfig>): FlowRequest {
  return updateNode(graph, nodeId, node => {
    const keys = Object.keys(patch) as (keyof MachineConfig)[]
    if (keys.every(key => patch[key] === node.machine[key])) return node
    const machine = { ...node.machine, ...patch }
    for (const key of keys) if (machine[key] === undefined) delete machine[key]
    return { ...node, machine }
  })
}

type NodeLimitsPatch = { [K in 'pinMachines' | 'maxMachines']?: number | null }

export function updateNodeLimits(graph: FlowRequest, nodeId: string, patch: NodeLimitsPatch): FlowRequest {
  return updateNode(graph, nodeId, node => {
    const next = { ...node }
    let changed = false
    for (const key of ['pinMachines', 'maxMachines'] as const) {
      if (!Object.hasOwn(patch, key)) continue
      const value = patch[key] ?? undefined
      if (value === node[key] || (value !== undefined && !nonNegative(value))) continue
      if (value === undefined) delete next[key]
      else next[key] = value
      changed = true
    }
    return changed ? next : node
  })
}

export function setNodeChoice(graph: FlowRequest, nodeId: string, slot: number, key?: string | null): FlowRequest {
  if (!nonNegativeInteger(slot)) return graph
  return updateNode(graph, nodeId, node => {
    const value = key && key.trim() ? key : undefined
    if (node.choiceMap?.[slot] === value) return node
    const choiceMap = { ...node.choiceMap }
    const next = { ...node }
    if (value === undefined) delete choiceMap[slot]
    else choiceMap[slot] = value
    if (Object.keys(choiceMap).length) next.choiceMap = choiceMap
    else delete next.choiceMap
    return next
  })
}

export function replaceNodeRecipe(graph: FlowRequest, nodeId: string, recipeId: string, defaultPreset = ''): FlowRequest {
  if (!nonEmptyString(recipeId)) return graph
  return updateNode(graph, nodeId, node => {
    if (node.recipeId === recipeId) return node
    const next = { ...node, recipeId, machine: defaultPreset ? { preset: defaultPreset } : {} }
    delete next.choiceMap
    return next
  })
}

export function removeNodes(graph: FlowRequest, clusters: ClusterDef[], nodeIds: readonly string[]) {
  const removed = new Set(nodeIds)
  const nodes = graph.nodes.filter(node => !removed.has(node.id))
  return {
    graph: nodes.length === graph.nodes.length ? graph : { ...graph, nodes },
    clusters: clusters.some(cluster => cluster.nodeIds.some(id => removed.has(id)))
      ? clusters.flatMap(cluster => {
        const remaining = cluster.nodeIds.filter(id => !removed.has(id))
        return remaining.length === cluster.nodeIds.length ? [cluster]
          : remaining.length ? [{ ...cluster, nodeIds: remaining }] : []
      })
      : clusters,
  }
}

export function toggleBaseBusEntity(graph: FlowRequest, entityId: string): FlowRequest {
  if (!nonEmptyString(entityId)) return graph
  const baseBus = graph.baseBus ?? []
  return {
    ...graph, baseBus: baseBus.includes(entityId) ? baseBus.filter(id => id !== entityId) : [...baseBus, entityId],
  }
}

export function applyBaseBusPreset(graph: FlowRequest, entityIds: readonly string[]): FlowRequest {
  const baseBus = [...new Set(entityIds.filter(nonEmptyString))]
  const current = graph.baseBus ?? []
  return current.length === baseBus.length && current.every((id, i) => id === baseBus[i]) ? graph : { ...graph, baseBus }
}

export function upsertTarget(graph: FlowRequest, entityId: string, amount: number): FlowRequest {
  if (!nonEmptyString(entityId) || !targetAmount(amount)) return graph
  const existing = graph.targets.find(target => target.entityId === entityId)
  if (existing?.amount === amount) return graph
  const target = { entityId, amount }
  return { ...graph, targets: existing
    ? graph.targets.map(item => item === existing ? target : item)
    : [...graph.targets, target] }
}

export function removeTarget(graph: FlowRequest, entityId: string): FlowRequest {
  const targets = graph.targets.filter(target => target.entityId !== entityId)
  return targets.length === graph.targets.length ? graph : { ...graph, targets }
}

export function setInputCap(graph: FlowRequest, entityId: string, cap: number | null): FlowRequest {
  if (!nonEmptyString(entityId) || (cap !== null && !nonNegative(cap))) return graph
  const existing = graph.maxInputs
  if (cap === null ? !existing || !Object.hasOwn(existing, entityId)
    : existing && Object.hasOwn(existing, entityId) && existing[entityId] === cap) return graph
  const maxInputs = { ...existing, ...(cap === null ? {} : { [entityId]: cap }) }
  if (cap === null) delete maxInputs[entityId]
  return { ...graph, maxInputs }
}

export function createCluster(clusters: ClusterDef[], nodeIds: readonly string[], name: string): ClusterDef[] {
  const members = [...new Set(nodeIds)]
  if (members.length < 2 || !members.every(nonEmptyString) || !nonEmptyString(name)) return clusters
  const assigned = new Set(clusters.flatMap(cluster => cluster.nodeIds))
  if (members.some(id => assigned.has(id))) return clusters
  return [...clusters, { id: newId('cluster'), name: name.trim(), nodeIds: members, collapsed: true }]
}

export function toggleClusterCollapsed(clusters: ClusterDef[], clusterId: string): ClusterDef[] {
  return clusters.some(cluster => cluster.id === clusterId)
    ? clusters.map(cluster => cluster.id === clusterId ? { ...cluster, collapsed: !cluster.collapsed } : cluster)
    : clusters
}

export function renameCluster(clusters: ClusterDef[], clusterId: string, name: string): ClusterDef[] {
  const trimmed = name.trim()
  return trimmed && clusters.some(cluster => cluster.id === clusterId && cluster.name !== trimmed)
    ? clusters.map(cluster => cluster.id === clusterId ? { ...cluster, name: trimmed } : cluster)
    : clusters
}

export function dissolveCluster(clusters: ClusterDef[], clusterId: string): ClusterDef[] {
  const remaining = clusters.filter(cluster => cluster.id !== clusterId)
  return remaining.length === clusters.length ? clusters : remaining
}

export function exportProjectJson(project: FlowProject, solution?: FlowResult | null): string {
  return JSON.stringify({ version: 1, project, solution: solution ?? null }, null, 2)
}

export function parseImportedProject(raw: unknown): FlowProject | null {
  try {
    const value: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!isRecord(value)) return null
    if (!Object.hasOwn(value, 'version')) return isProject(value) ? value : null
    // The solution is an export for reference. Imported projects are always re-solved.
    return value.version === 1 && onlyKeys(value, ['version', 'project', 'solution']) &&
      optional(value.solution, item => item === null || isRecord(item)) && isProject(value.project)
      ? value.project : null
  } catch {
    return null
  }
}

type JsonRecord = Record<string, unknown>
type Check = (value: unknown) => boolean

function isRecord(value: unknown): value is JsonRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const string = (value: unknown): value is string => typeof value === 'string'
const nonEmptyString = (value: unknown): value is string => string(value) && value.trim().length > 0
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const nonNegative = (value: unknown): value is number => finite(value) && value >= 0
const nonNegativeInteger = (value: unknown): value is number => nonNegative(value) && Number.isSafeInteger(value)
const targetAmount = (value: unknown): value is number => finite(value) && value > 0 && value <= 1e9
const bool = (value: unknown): value is boolean => typeof value === 'boolean'
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(nonEmptyString)
const unique = (ids: string[]) => new Set(ids).size === ids.length
const voltage = (value: unknown) => value === '' || voltageTiers.some(tier => tier === value)
const optional = (value: unknown, check: Check) => value === undefined || check(value)
const onlyKeys = (value: JsonRecord, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key))
const recordOf = (value: unknown, check: Check, checkKey: Check = nonEmptyString) =>
  isRecord(value) && Object.entries(value).every(([key, entry]) => checkKey(key) && check(entry))

const machineFields: { [K in keyof MachineConfig]-?: Check } = {
  preset: string, voltageTier: voltage, amperage: nonNegativeInteger,
  ocMode: value => value === 'standard' || value === 'perfect' || value === 'none',
  parallel: nonNegativeInteger, speedMultiplier: nonNegative, eutDiscount: nonNegative,
  coilTier: string, machineHeat: nonNegativeInteger, heatOC: bool, heatDiscount: bool,
  applyEbfTierHeatBonus: bool, amperageOC: bool, allowSubTick: bool,
}

function isNode(value: unknown): value is FlowNodeInput {
  return isRecord(value) && onlyKeys(value, ['id', 'recipeId', 'machine', 'choiceMap', 'pinMachines', 'maxMachines']) &&
    nonEmptyString(value.id) && nonEmptyString(value.recipeId) && isRecord(value.machine) &&
    Object.entries(value.machine).every(([key, item]) =>
      Object.hasOwn(machineFields, key) && machineFields[key as keyof MachineConfig](item)) &&
    optional(value.choiceMap, item => recordOf(item, nonEmptyString,
      key => string(key) && /^(0|[1-9]\d*)$/.test(key) && nonNegativeInteger(Number(key)))) &&
    optional(value.pinMachines, nonNegative) && optional(value.maxMachines, nonNegative)
}

function isGraph(value: unknown): value is FlowRequest {
  if (!isRecord(value) || !onlyKeys(value, [
    'mode', 'timeUnit', 'objective', 'lang', 'targets', 'nodes', 'baseBus', 'maxTotalEu', 'maxInputs',
  ])) return false
  const { targets, nodes } = value
  return optional(value.mode, item => item === 'rate' || item === 'batch') &&
    optional(value.timeUnit, item => item === 't' || item === 's' || item === 'm') &&
    optional(value.objective, item => item === 'min_eu' || item === 'min_machines' || item === 'min_raw' || item === 'max_target') &&
    optional(value.lang, string) && optional(value.baseBus, strings) &&
    optional(value.maxTotalEu, nonNegative) && optional(value.maxInputs, item => recordOf(item, nonNegative)) &&
    Array.isArray(targets) && targets.every(item => isRecord(item) &&
      onlyKeys(item, ['entityId', 'amount']) && nonEmptyString(item.entityId) && targetAmount(item.amount)) &&
    unique(targets.map(item => item.entityId)) &&
    Array.isArray(nodes) && nodes.length <= 256 && nodes.every(isNode) && unique(nodes.map(node => node.id))
}

function isProject(value: unknown): value is FlowProject {
  if (!isRecord(value) || !onlyKeys(value, [
    'id', 'name', 'graph', 'expandPrefs', 'clusters', 'positions', 'checkedRaw', 'updatedAt', 'linkedTarget',
  ]) || !nonEmptyString(value.id) || !nonEmptyString(value.name) || !isGraph(value.graph) ||
    !nonNegative(value.updatedAt) || !optional(value.linkedTarget, bool) || !strings(value.checkedRaw) || !unique(value.checkedRaw) ||
    !recordOf(value.positions, item =>
      isRecord(item) && onlyKeys(item, ['x', 'y']) && finite(item.x) && finite(item.y))) return false

  const prefs = value.expandPrefs
  if (!isRecord(prefs) || !onlyKeys(prefs, [
    'maxDepth', 'maxNodes', 'maxVoltageTier', 'defaultPreset', 'defaultCoil', 'excludeCategories', 'preferAdapters', 'overrides',
  ]) || !(prefs.maxDepth === null || (nonNegativeInteger(prefs.maxDepth) && prefs.maxDepth >= 1 && prefs.maxDepth <= 12)) ||
    !(prefs.maxNodes === null || (nonNegativeInteger(prefs.maxNodes) && prefs.maxNodes >= 1 && prefs.maxNodes <= 256)) ||
    !voltage(prefs.maxVoltageTier) || !string(prefs.defaultPreset) || !string(prefs.defaultCoil) ||
    !strings(prefs.excludeCategories) || !strings(prefs.preferAdapters) || !recordOf(prefs.overrides, nonEmptyString)) return false

  if (!Array.isArray(value.clusters)) return false
  const unassigned = new Set(value.graph.nodes.map(node => node.id))
  const ids = new Set(unassigned)
  for (const cluster of value.clusters) {
    if (!isRecord(cluster) || !onlyKeys(cluster, ['id', 'name', 'nodeIds', 'collapsed']) ||
      !nonEmptyString(cluster.id) || ids.has(cluster.id) || !nonEmptyString(cluster.name) ||
      !bool(cluster.collapsed) || !strings(cluster.nodeIds) || !cluster.nodeIds.length ||
      !cluster.nodeIds.every(id => unassigned.delete(id))) return false
    ids.add(cluster.id)
  }
  return true
}
