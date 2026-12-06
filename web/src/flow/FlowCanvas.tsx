import {
  useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
  type MouseEvent, type PointerEvent, type ReactNode, type Ref,
} from 'react'
import type { FlowDiagnostic, FlowResult, MachineConfig } from '../api/types'
import { formatAmount } from '../components/ItemSprite'
import { refItem } from '../recipes/parts'
import { useCatalog, useText } from '../state'
import { FlowNodeCard, flowControlSelector, type FlowNodeCardProps } from './FlowNodeCard'
import { buildWirePath, computeFitViewport } from './flowLayout'
import type { CanvasViewport, NodePos, ProjectedGraph, VisualEdge, VisualNode, WireBounds } from './types'

export interface FlowCanvasHandle {
  fitView: () => void
  focusNode: (nodeId: string) => void
  clearWireSelection: () => void
}

export interface FlowCanvasProps extends Pick<FlowNodeCardProps,
  'entities' | 'categories' | 'presets' | 'mode' | 'timeUnit' | 'onOpenPort' | 'onChangeMachine' | 'onToggleCluster'> {
  ref?: Ref<FlowCanvasHandle>
  graph: ProjectedGraph
  solution?: FlowResult | null
  machineByNodeId?: ReadonlyMap<string, MachineConfig>
  selectedNodeIds: ReadonlySet<string>
  onSelectionChange: (ids: Set<string>) => void
  /** Called once after a completed drag, with only the positions that changed. */
  onMoveNodes: (positions: Record<string, NodePos>) => void
  /** Pass the project ID (or change this key to request another automatic fit). */
  fitKey?: string | number
  emptyState?: ReactNode
}

type Size = { width: number; height: number }
type Marquee = { left: number; top: number; width: number; height: number }
type Focus = { kind: 'node' | 'edge'; id: string }
type Gesture = { id: number; start: NodePos; viewport: CanvasViewport; moved: boolean } & (
  { kind: 'pan'; clearOnClick: boolean } |
  { kind: 'marquee'; selection: ReadonlySet<string> } |
  { kind: 'nodes'; nodeId: string; additive: boolean; nodes: VisualNode[] }
)

const initialViewport: CanvasViewport = { panX: 0, panY: 0, scale: 1 }
const emptyPositions: Record<string, NodePos> = {}
const overlaySelector = '[data-flow-overlay]'
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value))
const snap = (value: number) => Math.round(value / 8) * 8

function screenPoint(event: { clientX: number; clientY: number }, stage: HTMLElement): NodePos {
  const rect = stage.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}

function worldPoint({ x, y }: NodePos, { panX, panY, scale }: CanvasViewport): NodePos {
  return { x: (x - panX) / scale, y: (y - panY) / scale }
}

function zoomAt(viewport: CanvasViewport, anchor: NodePos, factor: number): CanvasViewport {
  const scale = clamp(viewport.scale * factor, .2, 2.5)
  if (scale === viewport.scale) return viewport
  const world = worldPoint(anchor, viewport)
  return { scale, panX: anchor.x - world.x * scale, panY: anchor.y - world.y * scale }
}

function boxBetween(a: NodePos, b: NodePos): Marquee {
  return { left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}

function draggedPositions(nodes: VisualNode[], dx: number, dy: number): Record<string, NodePos> {
  return Object.fromEntries(nodes.flatMap(node => {
    const x = snap(node.x + dx), y = snap(node.y + dy)
    return x === node.x && y === node.y ? [] : [[node.id, { x, y }]]
  }))
}

function graphBounds(nodes: readonly VisualNode[], edges: readonly VisualEdge[]): WireBounds {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const node of nodes) {
    minX = Math.min(minX, node.x); minY = Math.min(minY, node.y)
    maxX = Math.max(maxX, node.x + node.width); maxY = Math.max(maxY, node.y + node.height)
  }
  for (const { bounds } of edges) {
    minX = Math.min(minX, bounds.minX); minY = Math.min(minY, bounds.minY)
    maxX = Math.max(maxX, bounds.maxX); maxY = Math.max(maxY, bounds.maxY)
  }
  return { minX, minY, maxX, maxY }
}

function previewEdges(graph: ProjectedGraph, nodes: VisualNode[], positions: Record<string, NodePos>): VisualEdge[] {
  const { minY: top, maxY: bottom } = graphBounds(nodes, [])
  const original = new Map(graph.nodes.map(node => [node.id, node]))
  const move = (point: NodePos, id: string) => {
    if (!Object.hasOwn(positions, id)) return point
    const start = original.get(id)!
    return { x: point.x + positions[id].x - start.x, y: point.y + positions[id].y - start.y }
  }
  let returns = 0, bypasses = 0
  return graph.edges.map(edge => {
    const from = move(edge.from, edge.fromNodeId), to = move(edge.to, edge.toNodeId)
    const returning = edge.isCycle && to.x <= from.x
    const bypass = !returning && edge.toColumn > edge.fromColumn + 1
    const railIndex = returning ? returns++ : bypass ? bypasses++ : 0
    // The live labels use the same rail spacing as the paths from flowLayout.
    const offset = 24 + railIndex * 16
    const y = returning ? Math.max(bottom, from.y, to.y) + offset
      : bypass ? Math.min(top, from.y, to.y) - offset : (from.y + to.y) / 2
    const left = Math.min(from.x, to.x), right = Math.max(from.x, to.x)
    return {
      ...edge, from, to, railIndex, path: buildWirePath(edge, from, to, railIndex, { top, bottom }),
      label: { x: (from.x + to.x) / 2, y },
      bounds: {
        minX: returning || bypass ? Math.min(left, to.x - 20) : left,
        maxX: returning || bypass ? Math.max(right, from.x + 20) : right,
        minY: Math.min(from.y, to.y, y), maxY: Math.max(from.y, to.y, y),
      },
    }
  })
}

function wireAmount({ kind, amount, probabilistic }: VisualEdge, suffix: string) {
  const value = kind === 'fluid' ? amount / 1000 : amount
  const text = value >= 10000 ? `${compact.format(value)}${kind === 'fluid' ? ' B' : ''}`
    : amount > 0 && amount < .001 ? `<0.001${kind === 'fluid' ? ' mB' : ''}` : formatAmount(amount, kind)
  return `${probabilistic ? '≈' : ''}${text}${suffix}`
}

function FlowMinimap({ nodes, edges, viewport, size, selected, label, onCenter }: {
  nodes: VisualNode[]
  edges: VisualEdge[]
  viewport: CanvasViewport
  size: Size
  selected: ReadonlySet<string>
  label: string
  onCenter: (point: NodePos) => void
}) {
  const svg = useRef<SVGSVGElement>(null)
  const { minX, minY, maxX, maxY } = useMemo(() => graphBounds(nodes, edges), [nodes, edges])
  const pad = Math.max(maxX - minX, maxY - minY, 1) * .045
  const width = maxX - minX + 2 * pad, height = maxY - minY + 2 * pad
  const topLeft = worldPoint({ x: 0, y: 0 }, viewport)
  function center(event: MouseEvent<HTMLButtonElement>) {
    const matrix = svg.current?.getScreenCTM()
    if (!matrix || event.detail === 0) {
      onCenter({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 })
      return
    }
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
    onCenter({ x: clamp(x, minX - pad, maxX + pad), y: clamp(y, minY - pad, maxY + pad) })
  }
  return <button type="button" className="flow-minimap" data-flow-overlay aria-label={label} title={label}
    style={{ padding: 0 }} onClick={center}>
    <svg ref={svg} viewBox={`${minX - pad} ${minY - pad} ${width} ${height}`} aria-hidden="true">
      {nodes.map(node => <rect key={node.id} x={node.x} y={node.y} width={node.width} height={node.height}
        fill={selected.has(node.id) ? 'var(--gold)' : node.kind === 'cluster' ? 'var(--accent)' : 'var(--muted)'} />)}
      <rect x={topLeft.x} y={topLeft.y} width={size.width / viewport.scale} height={size.height / viewport.scale}
        fill="var(--flow-grid-minor)" stroke="var(--accent)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
    </svg>
  </button>
}

export function FlowCanvas({
  ref, graph, solution, selectedNodeIds, onSelectionChange, onMoveNodes, machineByNodeId, emptyState, fitKey,
  entities = solution?.entities, mode = solution?.mode ?? 'rate', timeUnit = solution?.timeUnit ?? 's', ...cardProps
}: FlowCanvasProps) {
  const { lang, setSlot } = useCatalog()
  const t = useText()
  const zh = lang === 'zh_CN'
  const stage = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const userMoved = useRef(false)
  const lastFit = useRef<{ key: FlowCanvasProps['fitKey']; topology: string; solved: boolean; width: number; height: number }>(null)
  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  const [viewport, setViewport] = useState(initialViewport)
  const [preview, setPreview] = useState<Record<string, NodePos>>(emptyPositions)
  const [panning, setPanning] = useState(false)
  const [marquee, setMarquee] = useState<Marquee | null>(null)
  const [hover, setHover] = useState<Focus | null>(null)
  const [selectedEdge, setSelectedEdge] = useState<{ id: string; key: FlowCanvasProps['fitKey'] } | null>(null)

  const nodes = useMemo(() => preview === emptyPositions ? graph.nodes : graph.nodes.map(node =>
    Object.hasOwn(preview, node.id) ? { ...node, ...preview[node.id] } : node), [graph.nodes, preview])
  const edges = useMemo(() => preview === emptyPositions ? graph.edges : previewEdges(graph, nodes, preview),
    [graph, nodes, preview])
  const topology = useMemo(() => JSON.stringify(graph.nodes.map(node => node.id).sort()), [graph.nodes])
  const solved = !!solution
  const diagnostics = useMemo(() => {
    const byNode = new Map<string, FlowDiagnostic[]>()
    const errors: FlowDiagnostic[] = []
    for (const diagnostic of solution?.diagnostics ?? []) {
      if (diagnostic.severity === 'error') errors.push(diagnostic)
      if (!diagnostic.nodeId) continue
      const entries = byNode.get(diagnostic.nodeId) ?? []
      if (!entries.length) byNode.set(diagnostic.nodeId, entries)
      entries.push(diagnostic)
    }
    return { byNode, errors }
  }, [solution?.diagnostics])

  function fitView() {
    const element = stage.current
    if (!element?.clientWidth || !element.clientHeight) return
    userMoved.current = false
    setViewport(computeFitViewport(graph.nodes, graph.edges, element.clientWidth, element.clientHeight))
    setSlot(null)
  }
  function focusNode(nodeId: string) {
    const element = stage.current
    if (!element?.clientWidth || !element.clientHeight) return
    const target = graph.nodes.find(node => node.id === nodeId || node.cluster?.nodeIds.includes(nodeId))
    if (!target) return
    userMoved.current = true
    const cx = target.x + target.width / 2
    const cy = target.y + target.height / 2
    setViewport(current => {
      const scale = clamp(Math.max(current.scale, 0.85), 0.2, 2.5)
      return { scale, panX: element.clientWidth / 2 - cx * scale, panY: element.clientHeight / 2 - cy * scale }
    })
    setSlot(null)
  }
  useImperativeHandle(ref, () => ({ fitView, focusNode, clearWireSelection: () => setSelectedEdge(null) }))

  useLayoutEffect(() => {
    const element = stage.current!
    function measure() {
      const width = element.clientWidth, height = element.clientHeight
      setSize(old => width === old.width && height === old.height ? old : { width, height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const autoFit = useEffectEvent(fitView)
  useLayoutEffect(() => {
    if (!size.width || !size.height) return
    const previous = lastFit.current
    const layoutChanged = !previous || previous.key !== fitKey || previous.topology !== topology || (!previous.solved && solved)
    const resizedBeforeMove = !userMoved.current && (previous?.width !== size.width || previous?.height !== size.height)
    if (!layoutChanged && !resizedBeforeMove) return
    lastFit.current = { key: fitKey, topology, solved, width: size.width, height: size.height }
    autoFit()
  }, [fitKey, topology, solved, size.width, size.height])

  const wheel = useEffectEvent((event: WheelEvent) => {
    const element = stage.current
    const target = event.target instanceof Element ? event.target : null
    if (!element || target?.closest(`${overlaySelector}, ${flowControlSelector}`)) return
    event.preventDefault()
    if (gesture.current || !event.deltaY) return
    const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1
    const factor = Math.exp(-clamp(event.deltaY * multiplier, -600, 600) * .0018)
    const anchor = screenPoint(event, element)
    userMoved.current = true
    setViewport(current => zoomAt(current, anchor, factor))
    setSlot(null)
  })
  useEffect(() => {
    const element = stage.current!
    const listener = (event: WheelEvent) => wheel(event)
    element.addEventListener('wheel', listener, { passive: false })
    return () => element.removeEventListener('wheel', listener)
  }, [])

  function selectNode(id: string, additive: boolean) {
    const next = new Set(additive ? selectedNodeIds : [])
    if (additive && next.has(id)) next.delete(id)
    else next.add(id)
    setSelectedEdge(null)
    onSelectionChange(next)
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current || (event.button !== 0 && event.button !== 1) || !(event.target instanceof Element)) return
    const { target, currentTarget, shiftKey, pointerId } = event
    if (target.closest(overlaySelector)) return
    const middle = event.button === 1
    if (!middle && target.closest(`${flowControlSelector}, [data-edge-id]`)) return
    const start = screenPoint(event, currentTarget)
    const common = { id: pointerId, start, viewport, moved: false }
    const card = middle ? null : target.closest<HTMLElement>('[data-node-id]')
    const nodeId = card?.dataset.nodeId
    if (nodeId !== undefined) {
      const dragSelection = shiftKey || selectedNodeIds.has(nodeId) ? new Set(selectedNodeIds) : new Set<string>()
      dragSelection.add(nodeId)
      const moving = graph.nodes.filter(node => dragSelection.has(node.id))
      gesture.current = { ...common, kind: 'nodes', nodeId, additive: shiftKey, nodes: moving }
    } else if (!middle && shiftKey) {
      gesture.current = { ...common, kind: 'marquee', selection: selectedNodeIds }
    } else {
      gesture.current = { ...common, kind: 'pan', clearOnClick: !middle }
      setPanning(true)
    }
    event.preventDefault()
    card?.focus({ preventScroll: true })
    const captureTarget = card ?? currentTarget
    captureTarget.setPointerCapture(pointerId)
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current
    if (!active || active.id !== event.pointerId) return
    const point = screenPoint(event, event.currentTarget)
    const dx = point.x - active.start.x, dy = point.y - active.start.y
    if (!active.moved) {
      if (Math.hypot(dx, dy) < 4) return
      active.moved = true
      setSlot(null)
      setHover(null)
      if (active.kind === 'nodes') {
        setSelectedEdge(null)
        const next = new Set(active.nodes.map(node => node.id))
        if (next.size !== selectedNodeIds.size || [...next].some(id => !selectedNodeIds.has(id))) onSelectionChange(next)
      }
    }
    if (active.kind === 'pan') {
      userMoved.current = true
      setViewport({ ...active.viewport, panX: active.viewport.panX + dx, panY: active.viewport.panY + dy })
    }
    else if (active.kind === 'marquee') setMarquee(boxBetween(active.start, point))
    else setPreview(draggedPositions(active.nodes, dx / active.viewport.scale, dy / active.viewport.scale))
  }

  function clearGesture() {
    gesture.current = null
    setPanning(false)
    setMarquee(null)
    setPreview(emptyPositions)
  }

  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current
    if (!active || active.id !== event.pointerId) return
    const end = screenPoint(event, event.currentTarget)
    const dx = end.x - active.start.x, dy = end.y - active.start.y
    const moved = active.moved || Math.hypot(dx, dy) >= 4
    clearGesture()
    if (active.kind === 'nodes') {
      if (!moved) selectNode(active.nodeId, active.additive)
      else {
        const positions = draggedPositions(active.nodes, dx / active.viewport.scale, dy / active.viewport.scale)
        if (Object.keys(positions).length) onMoveNodes(positions)
      }
    } else if (active.kind === 'marquee' && moved) {
      const box = boxBetween(worldPoint(active.start, active.viewport), worldPoint(end, active.viewport))
      const next = new Set(active.selection)
      for (const node of graph.nodes) {
        if (node.x <= box.left + box.width && node.x + node.width >= box.left &&
            node.y <= box.top + box.height && node.y + node.height >= box.top) next.add(node.id)
      }
      setSelectedEdge(null)
      onSelectionChange(next)
    } else if (active.kind === 'pan') {
      if (moved) setViewport({ ...active.viewport, panX: active.viewport.panX + dx, panY: active.viewport.panY + dy })
      else if (active.clearOnClick) {
        setSelectedEdge(null)
        onSelectionChange(new Set())
      }
    }
  }

  function pointerOver(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current?.moved || !(event.target instanceof Element)) return
    const target = event.target
    const nodeId = target.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId
    const edgeId = target.closest<SVGElement>('[data-edge-id]')?.dataset.edgeId
    const focus = nodeId !== undefined ? { kind: 'node' as const, id: nodeId }
      : edgeId !== undefined ? { kind: 'edge' as const, id: edgeId } : null
    setHover(current => current?.kind === focus?.kind && current?.id === focus?.id ? current : focus)
  }

  const edgeFocusId = hover?.kind === 'edge' ? hover.id : selectedEdge?.key === fitKey ? selectedEdge?.id : undefined
  const focusedEdge = edges.find(edge => edge.id === edgeFocusId)
  const focusedNodes = hover?.kind === 'node' ? new Set([hover.id])
    : focusedEdge ? new Set([focusedEdge.fromNodeId, focusedEdge.toNodeId]) : selectedNodeIds
  const suffix = mode === 'rate' ? `/${timeUnit}` : ''
  const fitLabel = t('flowFitView')
  function zoomCenter(factor: number) {
    userMoved.current = true
    setViewport(current => zoomAt(current, { x: size.width / 2, y: size.height / 2 }, factor))
    setSlot(null)
  }

  return <div className="flow-stage" ref={stage} data-panning={panning}
    aria-label={zh ? '产线画布' : 'Production flow canvas'} role="region"
    style={{ touchAction: 'none', userSelect: 'none' }}
    onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp}
    onPointerOver={pointerOver} onPointerLeave={() => setHover(null)}
    onPointerCancel={event => { if (gesture.current?.id === event.pointerId) clearGesture() }}
    onLostPointerCapture={event => { if (gesture.current?.id === event.pointerId) clearGesture() }}
    onDragStart={event => { if (gesture.current) event.preventDefault() }}>
    <div className="flow-world" style={{ transform: `translate(${viewport.panX}px, ${viewport.panY}px) scale(${viewport.scale})` }}>
      <svg className="flow-wires" width="100%" height="100%" aria-label={zh ? '物料流向' : 'Material flows'}>
        {edges.map(edge => {
          const highlighted = focusedNodes.has(edge.fromNodeId) || focusedNodes.has(edge.toNodeId)
          const dimmed = focusedNodes.size > 0 && !highlighted
          const name = entities ? refItem(entities, edge.entityId, edge.kind).plainName : edge.entityId
          return <path key={edge.id} className="flow-wire" d={edge.path} data-edge-id={edge.id}
            data-kind={edge.kind} data-cycle={edge.isCycle} data-highlighted={highlighted} data-dimmed={dimmed}
            onClick={() => { setSelectedEdge({ id: edge.id, key: fitKey }); onSelectionChange(new Set()) }}>
            <title>{`${name} · ${formatAmount(edge.amount, edge.kind)}${suffix}`}</title>
          </path>
        })}
        {edges.map(edge => <text key={edge.id} className="flow-wire-label" textAnchor="middle"
          x={edge.label.x} y={edge.label.y - 6}
          data-dimmed={focusedNodes.size > 0 && !focusedNodes.has(edge.fromNodeId) && !focusedNodes.has(edge.toNodeId)}>
          {wireAmount(edge, suffix)}
        </text>)}
      </svg>
      {nodes.map(node => <FlowNodeCard key={node.id} {...cardProps} node={node} entities={entities}
        selected={selectedNodeIds.has(node.id)} machine={machineByNodeId?.get(node.id)} onSelect={selectNode}
        diagnostics={node.cluster ? node.cluster.nodeIds.flatMap(id => diagnostics.byNode.get(id) ?? []) : diagnostics.byNode.get(node.id)}
        mode={mode} timeUnit={timeUnit} />)}
    </div>
    {marquee && <div className="flow-marquee" style={marquee} aria-hidden="true" />}
    <div className="flow-zoom" data-flow-overlay role="group" aria-label={zh ? '画布缩放' : 'Canvas zoom'}>
      <button type="button" className="flow-button" onClick={() => zoomCenter(1 / 1.25)}
        aria-label={zh ? '缩小' : 'Zoom out'}>−</button>
      <button type="button" className="flow-button" onClick={() => zoomCenter(1.25)}
        aria-label={zh ? '放大' : 'Zoom in'}>+</button>
      <button type="button" className="flow-button" onClick={fitView} title={fitLabel}
        aria-label={`${fitLabel} (${Math.round(viewport.scale * 100)}%)`}>{Math.round(viewport.scale * 100)}%</button>
    </div>
    <div className="flow-legend" data-flow-overlay aria-label={zh ? '图例' : 'Legend'}>
      {(['item', 'fluid', 'cycle'] as const).map(kind => <span key={kind} className="flow-chip">
        <svg width="18" height="8" aria-hidden="true" style={{ verticalAlign: 'middle', pointerEvents: 'none' }}>
          <path className="flow-wire" data-kind={kind} data-cycle={kind === 'cycle'} d="M 0,4 H 18"
            style={{ pointerEvents: 'none' }} />
        </svg>{' '}{t(kind)}
      </span>)}
      <span className="flow-chip" data-tone="warning">+ {t('openPort')}</span>
    </div>
    {!!nodes.length && <FlowMinimap nodes={nodes} edges={edges} size={size} viewport={viewport} selected={selectedNodeIds}
      label={zh ? '在小地图中定位画布' : 'Center canvas using the minimap'}
      onCenter={point => {
        userMoved.current = true
        setViewport(current => ({
          ...current, panX: size.width / 2 - point.x * current.scale, panY: size.height / 2 - point.y * current.scale,
        }))
        setSlot(null)
      }} />}
    {!!diagnostics.errors.length && <div className="flow-diagnostic" data-flow-overlay role="alert"
      style={{ maxHeight: '35%', overflow: 'auto', userSelect: 'text' }}>
      <strong>{zh ? '求解错误' : 'Solver errors'}</strong>
      <ul style={{ margin: '4px 0 0', paddingInlineStart: 16 }}>
        {diagnostics.errors.map(({ code, message }, index) => <li key={`${code}:${index}`}>{message || code}</li>)}
      </ul>
    </div>}
    {!nodes.length && <div className="flow-empty" data-flow-overlay>{emptyState ?? t('targetHint')}</div>}
  </div>
}
