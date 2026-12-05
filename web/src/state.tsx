import {
  createContext, useCallback, useContext, useEffect, useEffectEvent, useState, type Dispatch, type ReactNode, type SetStateAction,
} from 'react'
import type { ItemSummary, Meta } from './api/types'
import { t, type Translate } from './i18n'
import { browserKeys, itemPath, parseLocation, withQuery, type QueryUpdate } from './routes'

export function readStorage<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem(`neonei.${key}`)
    return value === null ? fallback : JSON.parse(value) as T
  } catch {
    return fallback
  }
}

export function writeStorage(key: string, value: unknown) {
  try { localStorage.setItem(`neonei.${key}`, JSON.stringify(value)) } catch { /* Storage can be disabled. */ }
}

export type SavedItem = Pick<ItemSummary, 'id' | 'name' | 'plainName'>
export interface ActiveSlot {
  owner: string
  item: ItemSummary
  notes: string[]
  lines?: string[] | null
  x: number
  y: number
  canOpen: boolean
  portal?: HTMLElement
}
type HoveredItem = { owner: string; item: ItemSummary }
type Nav = ReturnType<typeof useNavigation>
type AppState = Nav & {
  catalogId: string
  lang: string
  meta?: Meta
  bookmarks: SavedItem[]
  recent: SavedItem[]
  toggleBookmark: (item: SavedItem) => void
  visitItem: (item: SavedItem) => void
  currentItem: SavedItem | undefined
  slot: ActiveSlot | null
  setSlot: Dispatch<SetStateAction<ActiveSlot | null>>
  hovered: HoveredItem | null
  setHovered: Dispatch<SetStateAction<HoveredItem | null>>
  animations: boolean
  setAnimations: (on: boolean) => void
  searchOpen: boolean
  setSearchOpen: (open: boolean) => void
}
const Catalog = createContext<AppState | null>(null)
export function useCatalogOptional() { return useContext(Catalog) }

export function useCatalog() {
  const ctx = useCatalogOptional()
  if (!ctx) throw new Error('Catalog context is missing.')
  return ctx
}

export function useText(): Translate {
  const { lang } = useCatalog()
  return (key, values) => t(lang, key, values)
}

function readURL() {
  return new URL(location.href)
}

function useNavigation() {
  const [url, setURL] = useState(readURL)
  const [index, setIndex] = useState<number>(() => history.state?.neoneiIndex ?? 0)
  const { route, query } = parseLocation(url)
  useEffect(() => {
    history.replaceState({ ...history.state, neoneiIndex: history.state?.neoneiIndex ?? 0 }, '', location.href)
    function sync() {
      setURL(readURL())
      setIndex(history.state?.neoneiIndex ?? 0)
    }
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [])

  const href = (path: string) => {
    const next = new URL(path, url)
    for (const key of [...browserKeys, 'lang']) {
      const value = query.get(key)
      if (value !== null && !next.searchParams.has(key)) next.searchParams.set(key, value)
    }
    return next.pathname + next.search + next.hash
  }
  const navigate = (path: string, preserve = true, replace = false) => {
    const target = preserve ? href(path) : path
    if (target === location.pathname + location.search + location.hash) return
    const next = history.state?.neoneiIndex ?? 0
    const newIndex = replace ? next : next + 1
    if (replace) history.replaceState({ ...history.state, neoneiIndex: newIndex }, '', target)
    else history.pushState({ neoneiIndex: newIndex }, '', target)
    setIndex(newIndex)
    setURL(readURL())
  }
  return {
    route, query, href, navigate,
    back: () => { if (index > 0) history.back() },
    canBack: index > 0,
    updateQuery: (changes: QueryUpdate, replace = false) =>
      navigate(withQuery(location.pathname + location.search, changes), false, replace),
  }
}

function savedItem({ id, name, plainName }: SavedItem): SavedItem { return { id, name, plainName } }

export function CatalogProvider({ catalogId, meta, children }: { catalogId: string; meta?: Meta; children: ReactNode }) {
  const nav = useNavigation()
  const locales = meta?.locales ?? []
  const [preference, setPreference] = useState(() => readStorage<string>('lang', ''))
  const requestedLang = nav.query.get('lang') ?? preference
  const lang = locales.includes(requestedLang) ? requestedLang
    : locales.includes('zh_CN') ? 'zh_CN' : meta?.defaultLocale || 'en_US'
  const [bookmarks, setBookmarks] = useState(() => readStorage<SavedItem[]>('bookmarks', []))
  const [recent, setRecent] = useState(() => readStorage<SavedItem[]>('recent', []))
  const [slot, setSlot] = useState<ActiveSlot | null>(null)
  const [hovered, setHovered] = useState<HoveredItem | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [animations, updateAnimations] = useState(() => {
    const stored = readStorage<unknown>('animations', null)
    return typeof stored === 'boolean' ? stored
      : !(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  })
  const setAnimations = (next: boolean) => {
    updateAnimations(next)
    writeStorage('animations', next)
  }
  const itemId = nav.route.name === 'item' ? nav.route.id : undefined
  const currentItem = recent.find(item => item.id === itemId)
  const visitItem = useCallback((item: SavedItem) => {
    setRecent(list => list[0]?.id === item.id && list[0].name === item.name
      ? list : [savedItem(item), ...list.filter(entry => entry.id !== item.id)].slice(0, 20))
    setBookmarks(list => list.map(entry => entry.id === item.id && entry.name !== item.name ? savedItem(item) : entry))
  }, [])
  const toggleBookmark = (item: SavedItem) => {
    setBookmarks(list => list.some(entry => entry.id === item.id)
      ? list.filter(entry => entry.id !== item.id) : [savedItem(item), ...list])
  }
  const setLang = (next: string) => {
    setPreference(next)
    writeStorage('lang', next)
    nav.updateQuery({ lang: next }, true)
  }

  useEffect(() => writeStorage('bookmarks', bookmarks), [bookmarks])
  useEffect(() => writeStorage('recent', recent), [recent])
  useEffect(() => { document.documentElement.lang = lang.replace('_', '-') }, [lang])
  useEffect(() => { document.documentElement.dataset.animations = animations ? 'on' : 'off' }, [animations])
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.repeat) return
    const target = event.target instanceof Element ? event.target : null
    const key = event.key.toLowerCase()
    const fromStructure = hovered && /^[ruap]$/.test(key) && target?.closest('.structure-controls')
    if (!fromStructure && target?.closest('input, select, textarea, dialog, [contenteditable]:not([contenteditable="false"])')) return
    if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 'k') {
      event.preventDefault()
      setSlot(null)
      setSearchOpen(open => !open)
      return
    }
    if (event.ctrlKey || event.metaKey || event.altKey || searchOpen) return
    const item = hovered?.item ?? (slot ? (slot.canOpen ? slot.item : undefined) : currentItem ?? (itemId ? { id: itemId } : undefined))
    switch (key) {
      case 'r':
      case 'u':
        if (item) nav.navigate(itemPath(item.id, key === 'r' ? 'produce' : 'use'))
        break
      case 'a':
        if (item && 'name' in item) toggleBookmark(item)
        break
      case 'p': nav.navigate(withQuery('/plan', { target: item?.id })); break
      case 'backspace': nav.back(); break
      case 'escape': setSlot(null); break
      default: return
    }
    event.preventDefault()
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])
  const clearHover = useEffectEvent(() => { setSlot(null); setHovered(null) })
  const locationKey = location.pathname + location.search
  useEffect(() => clearHover(), [locationKey, catalogId])

  return (
    <Catalog.Provider value={{
      ...nav, catalogId, meta, lang, bookmarks, recent, toggleBookmark, visitItem, currentItem, slot, setSlot, hovered, setHovered,
      searchOpen, setSearchOpen, animations, setAnimations,
    }}>
      <LocaleControl.Provider value={{ setLang, locales }}>{children}</LocaleControl.Provider>
    </Catalog.Provider>
  )
}

const LocaleControl = createContext<{ setLang: (lang: string) => void; locales: string[] }>({ setLang: () => {}, locales: [] })
export function useLocaleControl() { return useContext(LocaleControl) }

export function useResource<T>(parts: unknown[] | null, load: (signal: AbortSignal) => Promise<T>, catalogId: string) {
  const key = catalogId && parts !== null ? JSON.stringify([catalogId, ...parts]) : ''
  const fetchData = useEffectEvent(load)
  const [result, setResult] = useState<{ key: string; data?: T; error?: Error }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    fetchData(controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ key, data }) },
      error => { if (!controller.signal.aborted) setResult({ key, error: error instanceof Error ? error : new Error(String(error)) }) },
    )
    return () => controller.abort()
  }, [key, attempt])
  const active = result?.key === key ? result : undefined
  return {
    data: active?.data, error: active?.error, loading: !!key && !active,
    retry: () => { setResult(undefined); setAttempt(count => count + 1) },
  }
}

export function useDebounced<T>(value: T, delay = 225) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}
