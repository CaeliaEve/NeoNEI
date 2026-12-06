import type {
  CategoryRecipesPage, CategorySummary, Direction, DomainCount, DomainDetail, DomainPage,
  FlowExpandRequest, FlowExpandResponse, FlowPresetsResponse, FlowRequest, FlowResult,
  GroupPage, GroupSummary, Health, ItemDetail, ItemPage, ItemRecipesPage, ItemSort, Kind,
  Meta, OrePage, RecipeDetail, RecipeSpecial, SearchResult, VoltageTier,
} from './types'

const base = (import.meta.env.VITE_API_BASE ?? '').replace(/\/+$/, '')
const segment = encodeURIComponent
type PageQuery = { page?: number; limit?: number }
type LocalizedPage = PageQuery & { lang?: string }
type ItemQuery = LocalizedPage & {
  q?: string; exclude?: readonly string[]; kind?: Kind | 'all'; mod?: string; ore?: string; group?: string; sort?: ItemSort
}
type RecipeQuery = LocalizedPage & {
  adapter?: string; voltageTier?: VoltageTier | ''; minVoltageTier?: VoltageTier | ''; maxVoltageTier?: VoltageTier | ''
  circuit?: number; special?: RecipeSpecial | ''
}
type Query = Record<string, string | number | readonly string[] | undefined>

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message)
    this.name = 'ApiError'
  }
}

function queryString(query?: Query) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query ?? {})) {
    if (Array.isArray(value)) {
      for (const entry of value) if (entry !== '') params.append(key, entry)
    } else if (value !== undefined && value !== '') {
      params.set(key, String(value))
    }
  }
  const encoded = params.toString()
  return encoded ? `?${encoded}` : ''
}

async function request<T>(path: string, query?: Query, signal?: AbortSignal, body?: unknown, cache: RequestCache = 'no-cache'): Promise<T> {
  const response = await fetch(`${base}/api/v1${path}${queryString(query)}`, {
    cache, signal, ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new ApiError(response.status, payload?.error?.code ?? 'http_error',
      payload?.error?.message ?? `HTTP ${response.status}`)
  }
  return response.json() as Promise<T>
}

export function atlasUrl(atlas: number, catalogId: string) {
  return `${base}/assets/atlases/atlas-${String(atlas).padStart(3, '0')}.png?catalog=${segment(catalogId)}`
}

export const api = {
  health: (signal?: AbortSignal) => request<Health>('/health', undefined, signal, undefined, 'no-store'),
  meta: (signal?: AbortSignal) => request<Meta>('/meta', undefined, signal),
  items: (query: ItemQuery, signal?: AbortSignal) => request<ItemPage>('/items', query, signal),
  item: (id: string, lang: string, signal?: AbortSignal) => request<ItemDetail>(`/items/${segment(id)}`, { lang }, signal),
  itemRecipes: (id: string, query: RecipeQuery & { direction?: Direction; category?: string }, signal?: AbortSignal) =>
    request<ItemRecipesPage>(`/items/${segment(id)}/recipes`, query, signal),
  recipe: (id: string, lang: string, signal?: AbortSignal) => request<RecipeDetail>(`/recipes/${segment(id)}`, { lang }, signal),
  categories: (lang: string, signal?: AbortSignal) => request<{ categories: CategorySummary[] }>('/categories', { lang }, signal),
  categoryRecipes: (id: string, query: RecipeQuery, signal?: AbortSignal) =>
    request<CategoryRecipesPage>(`/categories/${segment(id)}/recipes`, query, signal),
  search: (q: string, lang: string, signal?: AbortSignal) => request<SearchResult>('/search', { q, lang }, signal),
  ores: (query: PageQuery & { q?: string }, signal?: AbortSignal) => request<OrePage>('/ores', query, signal),
  ore: (ore: string, query: LocalizedPage, signal?: AbortSignal) => request<ItemPage & { ore: string }>(`/ores/${segment(ore)}`, query, signal),
  groups: (query: LocalizedPage & { q?: string }, signal?: AbortSignal) => request<GroupPage>('/groups', query, signal),
  group: (key: string, query: LocalizedPage, signal?: AbortSignal) => request<ItemPage & { group: GroupSummary }>(`/groups/${segment(key)}`, query, signal),
  domains: (signal?: AbortSignal) => request<{ domains: DomainCount[] }>('/domains', { icons: 1 }, signal),
  domain: (domain: string, query: LocalizedPage & { q?: string; item?: string }, signal?: AbortSignal) =>
    request<DomainPage>(`/domains/${segment(domain)}`, { ...query, icons: 1 }, signal),
  domainRecord: (domain: string, id: string, lang: string, signal?: AbortSignal) =>
    request<DomainDetail>(`/domains/${segment(domain)}/${segment(id)}`, { lang }, signal),
  flowPresets: (lang: string, signal?: AbortSignal) => request<FlowPresetsResponse>('/flow/presets', { lang }, signal),
  flowExpand: (body: FlowExpandRequest, signal?: AbortSignal) => request<FlowExpandResponse>('/flow/expand', undefined, signal, body, 'no-store'),
  flowSolve: (body: FlowRequest, signal?: AbortSignal) => request<FlowResult>('/flow/solve', undefined, signal, body, 'no-store'),
}

export function pollCatalog(onCatalog: (catalog: Health) => void, onError: (error: unknown) => void, signal: AbortSignal, interval = 5_000) {
  let timer: ReturnType<typeof setTimeout>
  async function tick() {
    try {
      const health = await api.health(signal)
      if (!signal.aborted) onCatalog(health)
    } catch (error) {
      if (!signal.aborted) onError(error)
    } finally {
      if (!signal.aborted) timer = setTimeout(tick, interval)
    }
  }
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  if (!signal.aborted) void tick()
}
