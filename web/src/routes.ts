import type { Direction } from './api/types'

export type Route =
  | { name: 'home' | 'categories' | 'ores' | 'groups' | 'domains' | 'plan' | 'missing' }
  | { name: 'item' | 'category'; id: string }
  | { name: 'ore'; ore: string }
  | { name: 'group'; groupKey: string }
  | { name: 'domain'; domain: string }
  | { name: 'domainRecord'; domain: string; id: string }

export function parseRoute(path: string): Route {
  const normalized = path.replace(/\/+$/, '')
  try {
    if (!normalized) return { name: 'home' }
    const [root, a, b, ...extra] = normalized.slice(1).split('/').map(decodeURIComponent)
    if (!normalized.startsWith('/') || extra.length || a === '' || b === '') return { name: 'missing' }
    if (b !== undefined) return root === 'domains' ? { name: 'domainRecord', domain: a, id: b } : { name: 'missing' }
    switch (root) {
      case 'item': return a ? { name: 'item', id: a } : { name: 'missing' }
      case 'category': return a ? { name: 'category', id: a } : { name: 'missing' }
      case 'ores': return a ? { name: 'ore', ore: a } : { name: 'ores' }
      case 'groups': return a ? { name: 'group', groupKey: a } : { name: 'groups' }
      case 'domains': return a ? { name: 'domain', domain: a } : { name: 'domains' }
      case 'categories': return { name: a ? 'missing' : 'categories' }
      case 'plan': return { name: a ? 'missing' : 'plan' }
      default: return { name: 'missing' }
    }
  } catch {
    return { name: 'missing' }
  }
}

export function parseLocation(url: URL) {
  return { route: parseRoute(url.pathname), query: url.searchParams }
}

export const browserKeys = ['bq', 'kind', 'mod', 'sort', 'browserPage'] as const
export type QueryUpdate = Record<string, string | number | null | undefined>
export function withQuery(path: string, values: QueryUpdate) {
  const [pathname, search] = path.split('?')
  const query = new URLSearchParams(search)
  for (const [key, value] of Object.entries(values)) {
    if (value === null || value === undefined || value === '') query.delete(key)
    else query.set(key, String(value))
  }
  return query.size ? `${pathname}?${query}` : pathname
}

export function itemPath(id: string, direction?: Direction) {
  return withQuery(`/item/${encodeURIComponent(id)}`, { direction })
}
export const categoryPath = (id: string) => `/category/${encodeURIComponent(id)}`
export const domainPath = (domain: string, id?: string) =>
  `/domains/${encodeURIComponent(domain)}${id === undefined ? '' : `/${encodeURIComponent(id)}`}`

export function pageNumber(value: string | null) {
  const page = /^\d+$/.test(value ?? '') ? Number(value) : 1
  return Number.isSafeInteger(page) && page > 0 ? page : 1
}
