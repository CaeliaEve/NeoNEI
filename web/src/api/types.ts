export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
export type Kind = 'item' | 'fluid'
export type Direction = 'produce' | 'use'
export type ItemSort = '' | 'nei' | 'relevance'
export const voltageTiers = ['ULV', 'LV', 'MV', 'HV', 'EV', 'IV', 'LuV', 'ZPM', 'UV', 'UHV', 'UEV', 'UIV', 'UMV', 'UXV', 'MAX'] as const
export type VoltageTier = (typeof voltageTiers)[number]
export const recipeSpecials = ['cleanroom', 'low_gravity', 'coil', 'fusion', 'fake', 'real'] as const
export type RecipeSpecial = (typeof recipeSpecials)[number]
export const adapters = [
  'gt5u', 'vanilla_crafting', 'tc4', 'forestry', 'tconstruct', 'enderio', 'botania', 'railcraft', 'bloodmagic',
  'ae2', 'avaritia', 'witchery', 'buildcraft', 'gendustry', 'vendingmachine', 'lootbags', 'amunra', 'extrautils', 'binnie', 'ic2', 'generic_nei',
] as const

export interface Health { status: 'ok'; catalogId: string }
export interface Meta {
  catalogId: string
  environment: { mcVersion: string; javaVersion: string; modCount: number; worldName: string; modsFingerprint: string }
  defaultLocale: string
  locales: string[] | null
  mods: { modId: string; items: number; fluids: number }[]
  counts: {
    items: number; fluids: number; oreGroups: number; groups: number; categories: number
    recipes: number; domains: number; locales: number; icons: number; diagnostics: number
  }
  diagnosticCount: number
}
export interface IconAnim {
  frames: [number, number][]
  frameTimesMs: number[]
}
export interface Icon {
  iconAtlas: number | null
  iconX: number | null
  iconY: number | null
  iconAnim?: IconAnim | null
  hasEffect?: boolean
}
export interface ItemSummary extends Icon {
  id: string
  kind: Kind
  key: string
  registry: string
  modId: string
  name: string
  plainName: string
  locale: string
  groupKey: string | null
}
export interface ItemDetail extends ItemSummary {
  recipeSummary: { produceCount: number; useCount: number }
  meta: number
  nbt: JsonValue
  neiOrder: number
  stackLimit: number
  durability: number
  temperature: number
  isGas: boolean
  viscosity: number
  luminosity: number
  density: number
  tooltip: string[] | null
  ores: string[]
  domains: DomainSummary[]
}
export type Entities = Record<string, ItemSummary>
export interface CategorySummary extends Icon {
  id: string
  name: string
  plainName: string
  locale: string
  order: number
  handler: string
  adapter: string
  catalysts: string[] | null
  recipeCount: number
}
export interface ReturnStack { kind: Kind; key: string; amount: number }
export interface RecipeChoice {
  key: string
  amount: number
  consume: string
  chance: number
  match: string
  returns?: ReturnStack[]
}
export interface RecipeInput { slot: number; kind: Kind; choices: RecipeChoice[] | null }
export interface RecipeOutput extends ReturnStack { slot: number; min: number; max: number; chance: number; role: string }
export interface RecipeGrid { width: number; height: number; shaped: boolean; cells: (number | null)[] | null }
export interface RecipeSummary {
  id: string
  category: string
  order: number
  adapter: string
  inputs: RecipeInput[] | null
  outputs: RecipeOutput[] | null
  grid: RecipeGrid | null
  durationTicks: number | null
  euPerTick: number | null
  voltageTier: string | null
  properties: JsonValue
  notes: string[] | null
}
export type RecipeDetail = Omit<RecipeSummary, 'category'> & { category: CategorySummary; entities: Entities }
export interface OreSummary { ore: string; count: number }
export interface GroupSummary { key: string; order: number; memberCount: number; representative: ItemSummary | null }
export interface DomainCount extends Icon {
  domain: string
  count: number
  color?: string
}
export interface DomainSummary extends Icon {
  domain: string
  id: string
  name: string
  plainName: string
  locale: string
  tooltip: string[] | null
  searchText: string
  color?: string
}
export interface DomainDetail extends DomainSummary { data: JsonValue; linkedItems: string[]; entities: Entities }
export interface Paging { page: number; limit: number; total: number }
export type ItemPage = Paging & { items: ItemSummary[] }
export type OrePage = Paging & { ores: OreSummary[] }
export type GroupPage = Paging & { groups: GroupSummary[] }
export type DomainPage = Paging & { domain: string; records: DomainSummary[] }
export type RecipesPage = Paging & { recipes: RecipeSummary[]; entities: Entities }
export type ItemRecipesPage = RecipesPage & { categories: CategorySummary[] }
export type CategoryRecipesPage = RecipesPage & { category: CategorySummary }
export interface SearchResult {
  query: string
  limit: number
  items: Pick<ItemPage, 'total' | 'items'>
  fluids: Pick<ItemPage, 'total' | 'items'>
  categories: { total: number; categories: CategorySummary[] }
  domains: Pick<DomainPage, 'total' | 'records'>
}

export type FlowMode = 'rate' | 'batch'
export type FlowTimeUnit = 't' | 's' | 'm'
export type FlowObjective = 'min_eu' | 'min_machines' | 'min_raw' | 'max_target'

export interface MachineConfig {
  preset?: string
  voltageTier?: VoltageTier | ''
  amperage?: number
  ocMode?: 'standard' | 'perfect' | 'none'
  parallel?: number
  speedMultiplier?: number
  eutDiscount?: number
  coilTier?: string
  machineHeat?: number
  heatOC?: boolean
  heatDiscount?: boolean
  applyEbfTierHeatBonus?: boolean
  amperageOC?: boolean
  allowSubTick?: boolean
}

export interface OverclockResult {
  preset: string
  voltageTier: string
  machineVoltage: number
  amperage: number
  ocMode: string
  coilTier?: string
  effectiveHeat?: number
  recipeHeat?: number
  maxParallel: number
  actualParallel: number
  tiersAbove: number
  overclocks: number
  perfectHeatOCs?: number
  euPerTick: number
  durationTicks: number
  subTickBatch: number
  runsPerSec1: number
  hasDuration: boolean
  underpowered?: boolean
  insufficientHeat?: boolean
}

export interface FlowTarget { entityId: string; amount: number }

export interface FlowNodeInput {
  id: string
  recipeId: string
  machine: MachineConfig
  choiceMap?: Record<number, string>
  pinMachines?: number
  maxMachines?: number
}

export interface FlowRequest {
  mode?: FlowMode
  timeUnit?: FlowTimeUnit
  objective?: FlowObjective
  lang?: string
  targets: FlowTarget[]
  nodes: FlowNodeInput[]
  baseBus?: string[]
  maxTotalEu?: number
  maxInputs?: Record<string, number>
}

export interface FlowExpandRequest {
  mode?: FlowMode
  timeUnit?: FlowTimeUnit
  objective?: FlowObjective
  lang?: string
  targets?: FlowTarget[]
  target?: string
  amount?: number
  nodes?: FlowNodeInput[]
  expandEntityId?: string
  recipeId?: string
  candidatesOnly?: boolean
  candidateLimit?: number
  maxDepth?: number | null
  maxNodes?: number | null
  maxVoltageTier?: VoltageTier | ''
  defaultPreset?: string
  defaultCoil?: string
  preferAdapters?: string[]
  excludeCategories?: string[]
  baseBus?: string[]
  overrides?: Record<string, string>
  maxTotalEu?: number
  maxInputs?: Record<string, number>
}

export interface FlowPort {
  slot: number
  entityId: string
  kind: Kind
  perRun: number
  totalRate: number
  chance: number
  probabilistic: boolean
  consume?: string
}

export interface FlowNodeResult {
  id: string
  recipeId: string
  categoryId: string
  adapter: string
  runs: number
  runsPerSec: number
  exactMachines: number
  ceilMachines: number
  activeEuPerTick: number
  peakEuPerTick: number
  ampsNeeded: number
  totalTicks: number
  totalEu: number
  probabilistic: boolean
  overclock: OverclockResult
  inputs: FlowPort[]
  outputs: FlowPort[]
}

export interface FlowEdge {
  id: string
  fromNodeId: string
  toNodeId: string
  entityId: string
  kind: Kind
  amount: number
  probabilistic: boolean
  isCycle: boolean
}

export interface MaterialFlow {
  entityId: string
  kind: Kind
  amount: number
  recycledAmount: number
  source?: 'base_bus' | 'open_port' | 'deficit' | ''
}

export interface StartupSeed {
  entityId: string
  kind: Kind
  suggestedSeedAmount: number
  recycledAmount: number
  cycleIndex: number
}

export interface CycleGroup {
  index: number
  nodeIds: string[]
  edgeIds: string[]
  entities: string[]
}

export interface MachineSummary {
  categoryId: string
  adapter: string
  preset: string
  voltageTier: string
  exactMachines: number
  ceilMachines: number
  runs: number
  activeEuPerTick: number
  peakEuPerTick: number
  ampsNeeded: number
  totalTicks: number
  totalEu: number
}

export interface TierEnergySummary {
  voltageTier: string
  machineVoltage: number
  activeEuPerTick: number
  peakEuPerTick: number
  ampsNeeded: number
  ceilMachines: number
}

export interface EnergySummary {
  activeEuPerTick: number
  peakEuPerTick: number
  totalEu: number
  byTier: TierEnergySummary[]
}

export interface FlowDiagnostic {
  severity: string
  code: string
  nodeId?: string
  entityId?: string
  message: string
}

export interface FlowResult {
  status: string
  mode: FlowMode
  timeUnit: FlowTimeUnit
  objective: FlowObjective
  achievedScale: number
  targets: FlowTarget[]
  nodes: FlowNodeResult[]
  edges: FlowEdge[]
  cycles: CycleGroup[]
  rawInputs: MaterialFlow[]
  catalysts: MaterialFlow[]
  byproducts: MaterialFlow[]
  startupSeeds: StartupSeed[]
  machines: MachineSummary[]
  energy: EnergySummary
  diagnostics: FlowDiagnostic[]
  entities: Entities
}

export interface CandidateRecipe {
  recipeId: string
  categoryId: string
  adapter: string
  netYield: number
  probabilistic: boolean
  fake?: boolean
  voltageTier: string | null
  euPerTick: number | null
  durationTicks: number | null
  overclock: OverclockResult
  recipe: RecipeSummary
}

export interface FlowExpandResponse {
  truncated: boolean
  graph: FlowRequest
  solution?: FlowResult
  candidates?: CandidateRecipe[]
  totalCandidates?: number
  entities?: Entities
}

export interface FlowPresetsResponse {
  voltageTiers: { tier: VoltageTier; voltage: number }[]
  coils: { id: string; tier: string; heat: number; nameEn: string; nameZh: string }[]
  machines: {
    id: string; nameEn: string; nameZh: string; ocMode: string; parallel: number; amperage: number
    speedMultiplier: number; eutDiscount: number; heatOC: boolean; heatDiscount: boolean
    applyEbfTierHeatBonus: boolean; amperageOC: boolean; allowSubTick: boolean
  }[]
  baseBuses: { id: string; tier: string; nameEn: string; nameZh: string; entityIds: string[] }[]
  entities: Entities
}
