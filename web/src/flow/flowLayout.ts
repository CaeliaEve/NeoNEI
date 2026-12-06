import type { FlowEdge, FlowPort, FlowRequest, FlowResult, MaterialFlow } from '../api/types'
import type { CanvasViewport, ClusterDef, NodePos, ProjectedGraph, VisualEdge, VisualNode, VisualPort, WireBounds } from './types'

const cardWidth = 288
const columnPitch = 396
const rowGap = 40
const firstRow = 64
const portHeight = 24
const railGap = 16
const epsilon = 1e-9 // Match the solver's cutoff for allocated material.

type NodeKind = VisualNode['kind']
type PortMap = Map<string, VisualPort>

function isProcess(node: VisualNode): boolean {
  return node.kind === 'recipe' || node.kind === 'cluster'
}

function makeNode(id: string, kind: NodeKind, fields: Partial<VisualNode> = {}): VisualNode {
  return {
    id, kind, x: 0, y: 0, column: 0, width: cardWidth, height: 0, isRecovery: false,
    inputs: [], outputs: [], inCycle: false, exactMachines: 0, ceilMachines: 0,
    activeEuPerTick: 0, peakEuPerTick: 0, ...fields,
  }
}

function portRow(port: FlowPort): VisualPort {
  return {
    entityId: port.entityId, kind: port.kind, amount: port.totalRate,
    probabilistic: port.probabilistic, slot: port.slot, consume: port.consume,
  }
}

function mergePort(ports: PortMap, port: VisualPort): void {
  const existing = ports.get(port.entityId)
  if (existing) {
    existing.amount += port.amount
    existing.probabilistic ||= port.probabilistic
    if (port.recycledAmount !== undefined) {
      existing.recycledAmount = (existing.recycledAmount ?? 0) + port.recycledAmount
    }
    if (port.source === 'deficit') existing.source = port.source
  } else {
    ports.set(port.entityId, { ...port })
  }
}

function portsByEntity(ports: readonly VisualPort[]): PortMap {
  const grouped: PortMap = new Map()
  for (const port of ports) {
    if (port.amount > epsilon && port.consume !== 'keep') mergePort(grouped, port)
  }
  return grouped
}

function sortedPorts(ports: PortMap): VisualPort[] {
  return [...ports.keys()].sort().map(id => ports.get(id)!)
}

function materialPort(flow: MaterialFlow): VisualPort {
  return {
    entityId: flow.entityId, kind: flow.kind, amount: flow.amount,
    recycledAmount: flow.recycledAmount, probabilistic: false, source: flow.source,
  }
}

interface BalancePort { node: VisualNode; port: VisualPort }

function indexBalances(nodes: VisualNode[], balances: Map<string, PortMap>): Map<string, BalancePort[]> {
  const indexed = new Map<string, BalancePort[]>()
  for (const node of nodes) {
    for (const [id, port] of balances.get(node.id)!) {
      if (port.amount <= epsilon) continue
      const list = indexed.get(id)
      if (list) list.push({ node, port })
      else indexed.set(id, [{ node, port }])
    }
  }
  return indexed
}

function connectTerminals(recipes: VisualNode[], edges: FlowEdge[], terminals: VisualNode[]): void {
  const inputs = new Map(recipes.map(node => [node.id, portsByEntity(node.inputs)]))
  const outputs = new Map(recipes.map(node => [node.id, portsByEntity(node.outputs)]))
  for (const edge of edges) {
    const input = inputs.get(edge.toNodeId)?.get(edge.entityId)
    const output = outputs.get(edge.fromNodeId)?.get(edge.entityId)
    if (input) input.amount -= edge.amount
    if (output) output.amount -= edge.amount
  }
  const demands = indexBalances(recipes, inputs)
  const supply = indexBalances(recipes, outputs)
  const rawSupply = new Map<string, BalancePort[]>()
  const recipeById = new Map(recipes.map(node => [node.id, node]))
  const edgeIds = new Set(edges.map(edge => edge.id))
  let serial = 0

  function connect(from: VisualNode, to: VisualNode, port: VisualPort, amount: number) {
    let id: string
    do { id = `terminal-wire:${++serial}` } while (edgeIds.has(id))
    edges.push({
      id, fromNodeId: from.id, toNodeId: to.id, entityId: port.entityId, kind: port.kind,
      amount, probabilistic: port.probabilistic, isCycle: false,
    })
  }

  // The solver allocates internal recipes first. Only unmatched demand and supply
  // should be wired to the corresponding terminal; a target can also be imported directly.
  for (const terminal of terminals.filter(node => node.column === 0)) {
    for (const port of terminal.outputs) {
      let available = port.amount
      for (const demand of demands.get(port.entityId) ?? []) {
        if (available <= epsilon) break
        const amount = Math.min(available, demand.port.amount)
        if (amount <= epsilon) continue
        connect(terminal, demand.node, demand.port, amount)
        demand.port.amount -= amount
        available -= amount
        for (const input of recipeById.get(demand.node.id)!.inputs) {
          if (input.entityId === port.entityId && input.consume !== 'keep') input.source = port.source
        }
      }
      if (available > epsilon) {
        const remaining = { node: terminal, port: { ...port, amount: available } }
        const entries = rawSupply.get(port.entityId)
        if (entries) entries.push(remaining)
        else rawSupply.set(port.entityId, [remaining])
      }
    }
  }

  for (const terminal of terminals.filter(node => node.column !== 0)) {
    for (const port of terminal.inputs) {
      let required = port.amount
      for (const output of supply.get(port.entityId) ?? []) {
        if (required <= epsilon) break
        const amount = Math.min(required, output.port.amount)
        if (amount <= epsilon) continue
        connect(output.node, terminal, output.port, amount)
        output.port.amount -= amount
        required -= amount
      }
      if (terminal.kind === 'target') {
        for (const raw of rawSupply.get(port.entityId) ?? []) {
          if (required <= epsilon) break
          const amount = Math.min(required, raw.port.amount)
          if (amount <= epsilon) continue
          connect(raw.node, terminal, raw.port, amount)
          raw.port.amount -= amount
          required -= amount
        }
      }
    }
  }
}

/** Tarjan emits components in reverse topological order. */
function stronglyConnected(ids: string[], outgoing: Map<string, string[]>): string[][] {
  const components: string[][] = []
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  function visit(id: string) {
    index.set(id, index.size)
    low.set(id, index.get(id)!)
    stack.push(id)
    onStack.add(id)
    for (const next of outgoing.get(id)!) {
      if (!index.has(next)) {
        visit(next)
        low.set(id, Math.min(low.get(id)!, low.get(next)!))
      } else if (onStack.has(next)) {
        low.set(id, Math.min(low.get(id)!, index.get(next)!))
      }
    }
    if (low.get(id) === index.get(id)) {
      const group: string[] = []
      let member: string
      do {
        member = stack.pop()!
        onStack.delete(member)
        group.push(member)
      } while (member !== id)
      components.push(group.sort())
    }
  }
  for (const id of ids) if (!index.has(id)) visit(id)
  return components
}

interface ComponentBoundary {
  entries: Set<string>
  raw: Set<string>
  exits: Set<string>
  byproducts: Set<string>
}

function primaryMembers(
  members: string[], boundary: ComponentBoundary, outgoing: Map<string, string[]>,
): Set<string> {
  const primary = new Set(boundary.entries)
  const starts = [...(boundary.entries.size ? boundary.entries : boundary.raw)].sort()
  const ends = boundary.exits.size ? boundary.exits : boundary.byproducts
  if (!ends.size) {
    primary.add(starts[0] ?? members[0])
    return primary
  }
  if (!starts.length) return new Set(ends)

  // Keep a shortest route from an entry to each useful output on the main row.
  // Extra raw feeds to recovery recipes do not by themselves make those recipes primary.
  const allowed = new Set(members)
  const previous = new Map<string, string | null>(starts.map(id => [id, null]))
  const queue = [...starts]
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]
    for (const next of outgoing.get(id)!) {
      if (!allowed.has(next) || previous.has(next)) continue
      previous.set(next, id)
      queue.push(next)
    }
  }
  for (const end of ends) {
    for (let id: string | null = end; id !== null && !primary.has(id); id = previous.get(id) ?? null) {
      primary.add(id)
    }
  }
  return primary
}

function layerNodes(nodes: Map<string, VisualNode>, edges: FlowEdge[]): void {
  const ids = [...nodes.keys()].filter(id => isProcess(nodes.get(id)!)).sort()
  const neighbors = new Map(ids.map(id => [id, new Set<string>()]))
  for (const edge of edges) {
    if (neighbors.has(edge.toNodeId)) neighbors.get(edge.fromNodeId)?.add(edge.toNodeId)
  }
  const outgoing = new Map([...neighbors].map(([id, next]) => [id, [...next].sort()]))
  const components = stronglyConnected(ids, outgoing)
  const membership = new Map<string, number>()
  const successors = components.map(() => new Set<number>())
  const rank = components.map(() => 1)
  const boundaries = components.map(() => ({
    entries: new Set<string>(), raw: new Set<string>(), exits: new Set<string>(), byproducts: new Set<string>(),
  }))
  components.forEach((members, index) => members.forEach(id => membership.set(id, index)))

  for (const edge of edges) {
    const { fromNodeId: from, toNodeId: to } = edge
    const a = membership.get(from), b = membership.get(to)
    if (a !== undefined && a === b) {
      edge.isCycle = true
      nodes.get(from)!.inCycle = nodes.get(to)!.inCycle = true
      continue
    }
    if (a !== undefined && b !== undefined) {
      successors[a].add(b)
      boundaries[a].exits.add(from)
      boundaries[b].entries.add(to)
    } else if (a !== undefined) {
      const boundary = boundaries[a]
      const kind = nodes.get(to)!.kind
      if (kind === 'target') boundary.exits.add(from)
      if (kind === 'byproduct') boundary.byproducts.add(from)
    } else if (b !== undefined) {
      boundaries[b].raw.add(to)
    }
  }

  for (let i = components.length - 1; i >= 0; i--) {
    for (const next of successors[i]) rank[next] = Math.max(rank[next], rank[i] + 1)
    const members = components[i]
    const primary = members.length > 1 ? primaryMembers(members, boundaries[i], outgoing) : null
    for (const id of members) {
      const node = nodes.get(id)!
      node.column = rank[i]
      node.isRecovery = primary !== null && !primary.has(id)
    }
  }
  const rightmostColumn = Math.max(0, ...rank) + 1
  for (const node of nodes.values()) {
    if (node.kind === 'target' || node.kind === 'byproduct') node.column = rightmostColumn
  }
}

function portOffset(node: VisualNode): number {
  return isProcess(node) ? 76 : 40
}

function arrange(nodes: VisualNode[], positions: Readonly<Record<string, NodePos>>): void {
  const terminalOrder: Partial<Record<NodeKind, number>> = { open_raw: 1, byproduct: 1 }
  nodes.sort((a, b) => a.column - b.column || Number(a.isRecovery) - Number(b.isRecovery) ||
    (terminalOrder[a.kind] ?? 0) - (terminalOrder[b.kind] ?? 0) || compareId(a.id, b.id))
  const nextRow = new Map<number, number>()
  for (const node of nodes) {
    const y = nextRow.get(node.column) ?? firstRow
    const override = Object.hasOwn(positions, node.id) ? positions[node.id] : undefined
    node.x = override?.x ?? node.column * columnPitch
    node.y = override?.y ?? y
    node.height = portOffset(node) + portHeight * Math.max(1, node.inputs.length, node.outputs.length) +
      (node.kind === 'recipe' ? 36 : 8)
    nextRow.set(node.column, y + node.height + rowGap)
  }
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function portPoint(node: VisualNode, entityId: string, output: boolean): NodePos {
  const ports = output ? node.outputs : node.inputs
  const matches = (port: VisualPort) => port.entityId === entityId && port.consume !== 'keep'
  const index = ports.findIndex(port => matches(port) && port.amount > epsilon)
  const row = Math.max(0, index < 0 ? ports.findIndex(matches) : index)
  return {
    x: node.x + (output ? node.width : 0),
    y: node.y + portOffset(node) + (row + .5) * portHeight,
  }
}

export function projectGraph(
  graph: FlowRequest, solution: FlowResult | null | undefined, clusters: readonly ClusterDef[],
  positions: Readonly<Record<string, NodePos>> = {},
): ProjectedGraph {
  const cycleMembers = new Set(solution?.cycles.flatMap(cycle => cycle.nodeIds))
  const recipes = (solution ? solution.nodes.map(result => makeNode(result.id, 'recipe', {
    recipeId: result.recipeId, result, inputs: (result.inputs ?? []).map(portRow),
    outputs: (result.outputs ?? []).map(portRow), inCycle: cycleMembers.has(result.id),
    exactMachines: result.exactMachines, ceilMachines: result.ceilMachines,
    activeEuPerTick: result.activeEuPerTick, peakEuPerTick: result.peakEuPerTick,
  })) : graph.nodes.map(node => makeNode(node.id, 'recipe', { recipeId: node.recipeId })))
    .sort((a, b) => compareId(a.id, b.id))
  const recipeById = new Map(recipes.map(node => [node.id, node]))
  const edges = (solution?.edges ?? [])
    .filter(edge => edge.amount > epsilon && recipeById.has(edge.fromNodeId) && recipeById.has(edge.toNodeId))
    .map(edge => ({ ...edge }))
    .sort((a, b) => compareId(a.id, b.id))
  for (const edge of edges) {
    if (edge.isCycle) recipeById.get(edge.fromNodeId)!.inCycle = recipeById.get(edge.toNodeId)!.inCycle = true
  }

  const visible = new Map(recipeById)
  const owner = new Map<string, string>()
  const reserved = new Set(recipeById.keys())
  function visualId(base: string) {
    let id = base, n = 1
    while (reserved.has(id)) id = `${base}:${n++}`
    reserved.add(id)
    return id
  }

  for (const cluster of [...clusters].sort((a, b) => compareId(a.id, b.id))) {
    if (!cluster.collapsed) continue
    const members = [...new Set(cluster.nodeIds)].sort()
      .filter(member => recipeById.has(member) && !owner.has(member))
    if (!members.length) continue
    const id = visualId(cluster.id)
    const node = makeNode(id, 'cluster', { cluster })
    for (const member of members) {
      const recipe = recipeById.get(member)!
      node.exactMachines += recipe.exactMachines
      node.ceilMachines += recipe.ceilMachines
      node.activeEuPerTick += recipe.activeEuPerTick
      node.peakEuPerTick += recipe.peakEuPerTick
      node.inCycle ||= recipe.inCycle
      visible.delete(member)
      owner.set(member, id)
    }
    visible.set(id, node)
  }

  const terminals: VisualNode[] = []
  const bus: PortMap = new Map(), raw: PortMap = new Map(), byproducts: PortMap = new Map()
  const baseBus = new Set(graph.baseBus)
  for (const flow of solution?.rawInputs ?? []) {
    if (flow.amount <= epsilon) continue
    const source = flow.source || (baseBus.has(flow.entityId) ? 'base_bus' : 'open_port')
    mergePort(source === 'base_bus' ? bus : raw, { ...materialPort(flow), source })
  }
  for (const flow of solution?.byproducts ?? []) {
    if (flow.amount > epsilon) mergePort(byproducts, materialPort(flow))
  }
  if (bus.size) terminals.push(makeNode(visualId('terminal:bus'), 'bus', { outputs: sortedPorts(bus) }))
  if (raw.size) terminals.push(makeNode(visualId('terminal:open_raw'), 'open_raw', { outputs: sortedPorts(raw) }))
  const targets = solution?.targets ?? graph.targets
  if (targets.length) {
    const inputs: VisualPort[] = targets.map(target => ({
      entityId: target.entityId, amount: target.amount, probabilistic: false,
      kind: solution?.entities?.[target.entityId]?.kind ?? (target.entityId.startsWith('f_') ? 'fluid' : 'item'),
    }))
    terminals.push(makeNode(visualId('terminal:target'), 'target', {
      column: 1, inputs,
      achievedScale: solution?.objective === 'max_target' && solution.status === 'optimal'
        ? solution.achievedScale : undefined,
    }))
  }
  if (byproducts.size) terminals.push(makeNode(visualId('terminal:byproduct'), 'byproduct', {
    column: 1, inputs: sortedPorts(byproducts),
  }))
  for (const terminal of terminals) visible.set(terminal.id, terminal)
  connectTerminals(recipes, edges, terminals)

  const projected = new Map<string, FlowEdge>()
  const clusterInputs = new Map<string, PortMap>(), clusterOutputs = new Map<string, PortMap>()
  for (const edge of edges) {
    const from = owner.get(edge.fromNodeId), to = owner.get(edge.toNodeId)
    if (from !== undefined && from === to) continue
    const fromNodeId = from ?? edge.fromNodeId, toNodeId = to ?? edge.toNodeId
    const key = JSON.stringify([fromNodeId, toNodeId, edge.entityId])
    const existing = projected.get(key)
    if (existing) {
      existing.amount += edge.amount
      existing.isCycle ||= edge.isCycle
      existing.probabilistic ||= edge.probabilistic
    } else {
      projected.set(key, { ...edge, fromNodeId, toNodeId })
    }
    const port = { entityId: edge.entityId, kind: edge.kind, amount: edge.amount, probabilistic: edge.probabilistic }
    if (from !== undefined) {
      const ports = clusterOutputs.get(from) ?? new Map()
      mergePort(ports, port)
      clusterOutputs.set(from, ports)
    }
    if (to !== undefined) {
      const ports = clusterInputs.get(to) ?? new Map()
      const source = visible.get(fromNodeId)!.outputs.find(output => output.entityId === edge.entityId)?.source
      mergePort(ports, { ...port, source })
      clusterInputs.set(to, ports)
    }
  }
  for (const node of visible.values()) {
    if (node.kind !== 'cluster') continue
    const inputs = clusterInputs.get(node.id), outputs = clusterOutputs.get(node.id)
    if (inputs) node.inputs = sortedPorts(inputs)
    if (outputs) node.outputs = sortedPorts(outputs)
  }
  const nodes = [...visible.values()]
  const visibleEdges = [...projected.values()]
  layerNodes(visible, visibleEdges)
  arrange(nodes, positions)
  return { nodes, edges: routeEdges(nodes, visible, visibleEdges) }
}

type WireLayer = Pick<VisualEdge, 'fromColumn' | 'toColumn' | 'isCycle'>
type WireRails = { top: number; bottom: number }

function wireKind(edge: WireLayer, from: NodePos, to: NodePos) {
  if (edge.isCycle && to.x <= from.x) return 'return'
  if (edge.toColumn > edge.fromColumn + 1) return 'bypass'
  return 'elbow'
}

function wireGeometry(edge: WireLayer, from: NodePos, to: NodePos, index: number, rails: WireRails) {
  const minX = Math.min(from.x, to.x), maxX = Math.max(from.x, to.x)
  const minY = Math.min(from.y, to.y), maxY = Math.max(from.y, to.y)
  const start = `M ${from.x},${from.y}`
  const finish = `V ${to.y} H ${to.x}`
  const kind = wireKind(edge, from, to)
  if (kind === 'elbow') {
    const midX = (from.x + to.x) / 2
    return {
      path: `${start} H ${midX} ${finish}`, label: { x: midX, y: (from.y + to.y) / 2 },
      bounds: { minX, minY, maxX, maxY },
    }
  }

  const outX = from.x + 20, inX = to.x - 20
  const left = Math.min(minX, outX, inX), right = Math.max(maxX, outX, inX)
  if (kind === 'bypass') {
    const y = Math.min(rails.top, minY) - 24 - index * railGap
    return {
      path: `${start} H ${outX} V ${y} H ${inX} ${finish}`, label: { x: (outX + inX) / 2, y },
      bounds: { minX: left, minY: y, maxX: right, maxY },
    }
  }

  const y = Math.max(rails.bottom, maxY) + 24 + index * railGap
  const r = 12
  return {
    path: `${start} H ${outX} V ${y - r} Q ${outX},${y} ${outX - r},${y} H ${inX + r} ` +
      `Q ${inX},${y} ${inX},${y - r} ${finish}`,
    label: { x: (outX + inX) / 2, y },
    bounds: { minX: left, minY, maxX: right, maxY: y },
  }
}

export function buildWirePath(
  edge: WireLayer, fromPt: NodePos, toPt: NodePos, railIndex = 0,
  rails: WireRails = { top: Math.min(fromPt.y, toPt.y), bottom: Math.max(fromPt.y, toPt.y) },
): string {
  return wireGeometry(edge, fromPt, toPt, railIndex, rails).path
}

function routeEdges(nodes: VisualNode[], byId: Map<string, VisualNode>, edges: FlowEdge[]): VisualEdge[] {
  if (!edges.length) return []
  const rails = {
    top: Math.min(...nodes.map(node => node.y)),
    bottom: Math.max(...nodes.map(node => node.y + node.height)),
  }
  let bypass = 0, returns = 0
  return edges.map(edge => {
    const source = byId.get(edge.fromNodeId)!, destination = byId.get(edge.toNodeId)!
    const from = portPoint(source, edge.entityId, true), to = portPoint(destination, edge.entityId, false)
    const layer = { fromColumn: source.column, toColumn: destination.column, isCycle: edge.isCycle }
    const kind = wireKind(layer, from, to)
    const railIndex = kind === 'bypass' ? bypass++ : kind === 'return' ? returns++ : 0
    return { ...edge, ...layer, from, to, railIndex, ...wireGeometry(layer, from, to, railIndex, rails) }
  })
}

export function computeFitViewport(
  nodes: readonly Pick<VisualNode, 'x' | 'y' | 'width' | 'height'>[],
  edges: readonly Pick<VisualEdge, 'bounds'>[], stageW: number, stageH: number,
): CanvasViewport {
  if ((!nodes.length && !edges.length) || stageW <= 0 || stageH <= 0 ||
    !Number.isFinite(stageW) || !Number.isFinite(stageH)) return { panX: 0, panY: 0, scale: 1 }
  const bounds: WireBounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  function include(box: WireBounds) {
    bounds.minX = Math.min(bounds.minX, box.minX)
    bounds.minY = Math.min(bounds.minY, box.minY)
    bounds.maxX = Math.max(bounds.maxX, box.maxX)
    bounds.maxY = Math.max(bounds.maxY, box.maxY)
  }
  for (const { x, y, width, height } of nodes) include({ minX: x, minY: y, maxX: x + width, maxY: y + height })
  for (const edge of edges) include(edge.bounds)
  const { minX, minY, maxX, maxY } = bounds
  const pad = 32
  const scale = Math.max(.35, Math.min(1.05,
    Math.max(1, stageW - 2 * pad) / Math.max(1, maxX - minX),
    Math.max(1, stageH - 2 * pad) / Math.max(1, maxY - minY),
  ))
  return { panX: (stageW - (maxX + minX) * scale) / 2, panY: (stageH - (maxY + minY) * scale) / 2, scale }
}
