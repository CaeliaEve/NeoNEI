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

export interface PlanRequest {
  target: string
  amount?: number
  lang?: string
  maxDepth?: number | null
  maxNodes?: number | null
  maxVoltageTier?: VoltageTier | ''
  preferAdapters?: string[]
  excludeCategories?: string[]
  baseItems?: string[]
  overrides?: Record<string, string>
}
export interface PlanNode {
  entityId: string
  amount: number
  status: 'crafted' | 'base' | 'raw' | 'cycle' | 'max_depth' | 'limit'
  recipeId?: string
  categoryId?: string
  adapter?: string
  runs?: number
  euPerTick: number | null
  voltageTier: string | null
  durationTicks: number | null
  totalTicks: number
  totalEu: number
  alternativeCount: number
  children: PlanNode[]
}
export interface PlanMaterial { entityId: string; kind: Kind; amount: number }
export interface PlanMachine {
  categoryId: string; adapter: string; runs: number; totalTicks: number; totalEu: number; maxVoltageTier: string
}
export interface PlanResult {
  target: string; amount: number; root: PlanNode; truncated: boolean
  rawInputs: PlanMaterial[]; catalysts: PlanMaterial[]; byproducts: PlanMaterial[]
  machines: PlanMachine[]; entities: Entities
}
