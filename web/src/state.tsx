import {
  createContext, useCallback, useContext, useEffect, useEffectEvent, useState, type Dispatch, type ReactNode, type SetStateAction,
} from 'react'
import { api } from './api/client'
import type { IconAnim, ItemSummary, Kind, Meta } from './api/types'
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

export interface SavedItem {
  id: string
  name: string
  plainName: string
  kind?: Kind
  key?: string
  registry?: string
  modId?: string
  iconAtlas?: number | null
  iconX?: number | null
  iconY?: number | null
  iconAnim?: IconAnim | null
  hasEffect?: boolean
  catalogId?: string
  locale?: string
}

export function parseImportedBookmarks(raw: unknown): SavedItem[] | null {
  const list = Array.isArray(raw) ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { bookmarks?: unknown }).bookmarks)
      ? (raw as { bookmarks: unknown[] }).bookmarks : null
  if (!list) return null
  const out: SavedItem[] = []
  const seen = new Set<string>()
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    const name = typeof rec.name === 'string' ? rec.name.trim() : ''
    const plainName = typeof rec.plainName === 'string' ? rec.plainName.trim() : name
    if (!id || (!name && !plainName) || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      name: name || plainName,
      plainName: plainName || name,
      kind: rec.kind === 'fluid' ? 'fluid' : rec.kind === 'item' ? 'item' : undefined,
      key: typeof rec.key === 'string' ? rec.key : undefined,
      registry: typeof rec.registry === 'string' ? rec.registry : undefined,
      modId: typeof rec.modId === 'string' ? rec.modId : undefined,
      iconAtlas: typeof rec.iconAtlas === 'number' ? rec.iconAtlas : null,
      iconX: typeof rec.iconX === 'number' ? rec.iconX : null,
      iconY: typeof rec.iconY === 'number' ? rec.iconY : null,
      hasEffect: typeof rec.hasEffect === 'boolean' ? rec.hasEffect : undefined,
      catalogId: typeof rec.catalogId === 'string' ? rec.catalogId : undefined,
      locale: typeof rec.locale === 'string' ? rec.locale : undefined,
    })
  }
  return out
}

export function defaultAnimationsPreference(): boolean {
  return !(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}

export function toItemSummary(saved: SavedItem, catalogId = saved.catalogId): ItemSummary {
  // An atlas coordinate is only meaningful in the snapshot that supplied it.
  const icon = saved.catalogId === catalogId ? saved : undefined
  return {
    id: saved.id, name: saved.name, plainName: saved.plainName, kind: saved.kind ?? 'item',
    key: saved.key ?? '', registry: saved.registry ?? '', modId: saved.modId ?? '', locale: saved.locale ?? '',
    groupKey: null, iconAtlas: icon?.iconAtlas ?? null, iconX: icon?.iconX ?? null, iconY: icon?.iconY ?? null,
    iconAnim: icon?.iconAnim, hasEffect: icon?.hasEffect,
  }
}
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
  clearRecent: () => void
  toggleBookmark: (item: SavedItem) => void
  importBookmarks: (items: SavedItem[]) => number
  visitItem: (item: SavedItem) => void
  currentItem: SavedItem | undefined
  leftCollapsed: boolean
  setLeftCollapsed: (collapsed: boolean) => void
  recipeCols: 1 | 2
  setRecipeCols: (cols: 1 | 2) => void
  invertWheel: boolean
  setInvertWheel: (invert: boolean) => void
  showStatusBar: boolean
  setShowStatusBar: (show: boolean) => void
  slot: ActiveSlot | null
  setSlot: Dispatch<SetStateAction<ActiveSlot | null>>
  hovered: HoveredItem | null
  setHovered: Dispatch<SetStateAction<HoveredItem | null>>
  animations: boolean
  setAnimations: (on: boolean) => void
  searchOpen: boolean
  setSearchOpen: (open: boolean) => void
  settingsOpen: boolean
  setSettingsOpen: (open: boolean) => void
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
  const [maxIndex, setMaxIndex] = useState(index)
  const { route, query } = parseLocation(url)
  useEffect(() => {
    history.replaceState({ ...history.state, neoneiIndex: history.state?.neoneiIndex ?? 0 }, '', location.href)
    function sync() {
      setURL(readURL())
      const restoredIndex = history.state?.neoneiIndex ?? 0
      setIndex(restoredIndex)
      setMaxIndex(max => Math.max(max, restoredIndex))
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
    else {
      history.pushState({ neoneiIndex: newIndex }, '', target)
      setMaxIndex(newIndex)
    }
    setIndex(newIndex)
    setURL(readURL())
  }
  return {
    route, query, href, navigate, navigationIndex: index,
    back: () => { if (index > 0) history.back() },
    canBack: index > 0,
    forward: () => { if (index < maxIndex) history.forward() },
    canForward: index < maxIndex,
    updateQuery: (changes: QueryUpdate, replace = false) =>
      navigate(withQuery(location.pathname + location.search, changes), false, replace),
  }
}

function savedItem(item: SavedItem, catalogId: string, lang: string): SavedItem {
  const { id, name, plainName, kind, key, registry, modId, iconAtlas, iconX, iconY, iconAnim, hasEffect } = item
  return { id, name, plainName, kind, key, registry, modId, iconAtlas, iconX, iconY, iconAnim, hasEffect, catalogId, locale: lang }
}

const needsHydration = (entry: SavedItem, catalogId: string, lang: string) =>
  entry.catalogId !== catalogId || entry.locale !== lang || entry.iconAtlas === undefined

export function CatalogProvider({ catalogId, meta, children }: { catalogId: string; meta?: Meta; children: ReactNode }) {
  const nav = useNavigation()
  const locales = meta?.locales ?? []
  const [preference, setPreference] = useState(() => readStorage<string>('lang', ''))
  const requestedLang = nav.query.get('lang') ?? preference
  const lang = locales.includes(requestedLang) ? requestedLang
    : locales.includes('zh_CN') ? 'zh_CN' : meta?.defaultLocale || 'en_US'
  const [bookmarks, setBookmarks] = useState(() => readStorage<SavedItem[]>('bookmarks', []))
  const [recent, setRecent] = useState(() => readStorage<SavedItem[]>('recent', []))
  const [visitedItem, setVisitedItem] = useState<SavedItem>()
  const [leftCollapsed, setLeftCollapsed] = useState(() => readStorage<unknown>('leftCollapsed', false) === true)
  const [recipeCols, setRecipeCols] = useState<1 | 2>(() => readStorage<unknown>('recipeCols', 2) === 1 ? 1 : 2)
  const [invertWheel, setInvertWheel] = useState(() => readStorage<unknown>('invertWheel', false) === true)
  const [showStatusBar, setShowStatusBar] = useState(() => readStorage<unknown>('showStatusBar', false) === true)
  const [slot, setSlot] = useState<ActiveSlot | null>(null)
  const [hovered, setHovered] = useState<HoveredItem | null>(null)
  const [openDialog, setOpenDialog] = useState<'search' | 'settings' | null>(null)
  const searchOpen = openDialog === 'search'
  const settingsOpen = openDialog === 'settings'
  const setSearchOpen = (open: boolean) => setOpenDialog(current => open ? 'search' : current === 'search' ? null : current)
  const setSettingsOpen = (open: boolean) => setOpenDialog(current => open ? 'settings' : current === 'settings' ? null : current)
  const [animations, updateAnimations] = useState(() => {
    const stored = readStorage<unknown>('animations', null)
    return typeof stored === 'boolean' ? stored : defaultAnimationsPreference()
  })
  const setAnimations = (next: boolean) => {
    updateAnimations(next)
    writeStorage('animations', next)
  }
  const itemId = nav.route.name === 'item' ? nav.route.id : undefined
  const currentItem = visitedItem?.id === itemId ? visitedItem : recent.find(item => item.id === itemId)
  const visitItem = useCallback((item: SavedItem) => {
    const entry = savedItem(item, catalogId, lang)
    setVisitedItem(entry)
    setRecent(list => [entry, ...list.filter(saved => saved.id !== item.id)].slice(0, 20))
    setBookmarks(list => list.some(saved => saved.id === item.id)
      ? list.map(saved => saved.id === item.id ? entry : saved) : list)
  }, [catalogId, lang])
  const toggleBookmark = (item: SavedItem) => {
    setBookmarks(list => list.some(entry => entry.id === item.id)
      ? list.filter(entry => entry.id !== item.id) : [savedItem(item, catalogId, lang), ...list])
  }
  const importBookmarks = (items: SavedItem[]) => {
    const existing = new Set(bookmarks.map(entry => entry.id))
    const fresh = items.filter(entry => !existing.has(entry.id))
    if (!fresh.length) return 0
    setBookmarks(list => {
      const seen = new Set(list.map(entry => entry.id))
      const added = items.filter(entry => !seen.has(entry.id))
      return added.length ? [...added, ...list] : list
    })
    return fresh.length
  }
  const setLang = (next: string) => {
    setPreference(next)
    writeStorage('lang', next)
    nav.updateQuery({ lang: next }, true)
  }

  useEffect(() => writeStorage('bookmarks', bookmarks), [bookmarks])
  useEffect(() => writeStorage('recent', recent), [recent])
  useEffect(() => writeStorage('leftCollapsed', leftCollapsed), [leftCollapsed])
  useEffect(() => writeStorage('recipeCols', recipeCols), [recipeCols])
  useEffect(() => writeStorage('invertWheel', invertWheel), [invertWheel])
  useEffect(() => writeStorage('showStatusBar', showStatusBar), [showStatusBar])
  const refreshSavedItems = useEffectEvent((signal: AbortSignal) => {
    const ids = [...new Set([...bookmarks, ...recent].filter(entry => needsHydration(entry, catalogId, lang))
      .map(entry => entry.id))].slice(0, 30)
    let next = 0
    async function worker() {
      while (!signal.aborted && next < ids.length) {
        const id = ids[next++]
        try {
          const item = await api.item(id, lang, signal)
          if (signal.aborted) return
          const fresh = savedItem(item, catalogId, lang)
          const refresh = (list: SavedItem[]) => list.some(entry => entry.id === id)
            ? list.map(entry => entry.id === id ? fresh : entry) : list
          setBookmarks(refresh)
          setRecent(refresh)
        } catch { /* Keep saved names and links when an item is missing or the catalog is offline. */ }
      }
    }
    for (let i = 0; i < Math.min(4, ids.length); i++) void worker()
  })
  useEffect(() => {
    if (!catalogId) return
    const controller = new AbortController()
    refreshSavedItems(controller.signal)
    return () => controller.abort()
  }, [catalogId, lang])
  useEffect(() => { document.documentElement.lang = lang.replace('_', '-') }, [lang])
  useEffect(() => { document.documentElement.dataset.animations = animations ? 'on' : 'off' }, [animations])
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.repeat) return
    const target = event.target instanceof Element ? event.target : null
    const key = event.key.toLowerCase()
    if ((event.ctrlKey || event.metaKey) && !event.altKey && key === 'k') {
      event.preventDefault()
      setSlot(null)
      setSearchOpen(!searchOpen)
      return
    }
    const editable = target?.closest('input, select, textarea, [contenteditable]:not([contenteditable="false"])')
    if (key === ',' && !event.ctrlKey && !event.metaKey && !event.altKey && !editable && !searchOpen) {
      if (settingsOpen || !target?.closest('dialog')) {
        event.preventDefault()
        setSlot(null)
        setSettingsOpen(!settingsOpen)
        return
      }
    }
    if (settingsOpen) return
    const fromStructure = hovered && /^[ruap]$/.test(key) && target?.closest('.structure-controls')
    if (!fromStructure && (editable || target?.closest('dialog'))) return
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
      case 'backspace':
        if (nav.route.name === 'plan') return
        nav.back()
        break
      case 'escape':
        if (nav.route.name === 'plan') return
        setSlot(null)
        break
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
  const hoverParams = new URLSearchParams(location.search)
  hoverParams.delete('browserPage')
  const hoverLocationKey = hoverParams.size ? `${location.pathname}?${hoverParams}` : location.pathname
  useEffect(() => clearHover(), [hoverLocationKey, catalogId])

  return (
    <Catalog.Provider value={{
      ...nav, catalogId, meta, lang, bookmarks, recent, toggleBookmark, importBookmarks, visitItem, currentItem, slot, setSlot, hovered, setHovered,
      searchOpen, setSearchOpen, settingsOpen, setSettingsOpen, animations, setAnimations, leftCollapsed, setLeftCollapsed,
      recipeCols, setRecipeCols, invertWheel, setInvertWheel, showStatusBar, setShowStatusBar,
      clearRecent: () => setRecent([]),
    }}>
      <LocaleControl.Provider value={{ setLang, locales }}>{children}</LocaleControl.Provider>
    </Catalog.Provider>
  )
}

const LocaleControl = createContext<{ setLang: (lang: string) => void; locales: string[] }>({ setLang: () => {}, locales: [] })
export function useLocaleControl() { return useContext(LocaleControl) }

export function useResource<T>(parts: unknown[] | null, load: (signal: AbortSignal) => Promise<T>, catalogId: string, retainWithin?: unknown[]) {
  const key = catalogId && parts !== null ? JSON.stringify([catalogId, ...parts]) : ''
  const scope = key && retainWithin ? JSON.stringify([catalogId, ...retainWithin]) : ''
  const fetchData = useEffectEvent(load)
  const [result, setResult] = useState<{ key: string; scope: string; data?: T; error?: Error }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    fetchData(controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ key, scope, data }) },
      error => { if (!controller.signal.aborted) setResult({ key, scope, error: error instanceof Error ? error : new Error(String(error)) }) },
    )
    return () => controller.abort()
  }, [key, scope, attempt])
  const active = result?.key === key ? result : undefined
  return {
    data: active?.data, error: active?.error, loading: !!key && !active,
    previousData: scope && !active && result?.scope === scope ? result.data : undefined,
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
