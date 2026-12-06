import type {
  FlowEdge, FlowExpandRequest, FlowNodeResult, FlowRequest, Kind, MaterialFlow,
} from '../api/types'

export interface NodePos { x: number; y: number }

export interface ClusterDef {
  id: string
  name: string
  nodeIds: string[]
  collapsed: boolean
}

export type ExpandPrefs = Required<Pick<FlowExpandRequest,
  'maxDepth' | 'maxNodes' | 'maxVoltageTier' | 'defaultPreset' | 'defaultCoil' |
  'excludeCategories' | 'preferAdapters' | 'overrides'
>>

export interface FlowProject {
  id: string
  name: string
  graph: FlowRequest
  expandPrefs: ExpandPrefs
  clusters: ClusterDef[]
  positions: Record<string, NodePos>
  checkedRaw: string[]
  updatedAt: number
  /** A deep-linked project that has not been edited since it was opened. */
  linkedTarget?: boolean
}

export interface HistoryState {
  past: FlowProject[]
  future: FlowProject[]
}

export interface StudioStorage {
  projects: FlowProject[]
  activeId: string | null
}

export interface StudioState extends StudioStorage {
  /** The history belongs to the active project and is kept in memory. */
  history: HistoryState
}

export interface VisualPort {
  entityId: string
  kind: Kind
  amount: number
  probabilistic: boolean
  slot?: number
  consume?: string
  source?: MaterialFlow['source']
  recycledAmount?: number
}

export interface VisualNode extends NodePos {
  id: string
  kind: 'bus' | 'open_raw' | 'recipe' | 'cluster' | 'target' | 'byproduct'
  width: number
  height: number
  column: number
  isRecovery: boolean
  inputs: VisualPort[]
  outputs: VisualPort[]
  inCycle: boolean
  exactMachines: number
  ceilMachines: number
  activeEuPerTick: number
  peakEuPerTick: number
  recipeId?: string
  result?: FlowNodeResult
  cluster?: ClusterDef
  achievedScale?: number
}

export interface WireBounds { minX: number; minY: number; maxX: number; maxY: number }

export interface VisualEdge extends FlowEdge {
  fromColumn: number
  toColumn: number
  from: NodePos
  to: NodePos
  railIndex: number
  path: string
  label: NodePos
  bounds: WireBounds
}

export interface ProjectedGraph {
  nodes: VisualNode[]
  edges: VisualEdge[]
}

export interface CanvasViewport { panX: number; panY: number; scale: number }
