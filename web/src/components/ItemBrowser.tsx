import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { api, atlasUrl } from '../api/client'
import type { ItemPage, ItemSort, Kind, Meta } from '../api/types'
import { pageNumber } from '../routes'
import { useCatalog, useDebounced, useText } from '../state'
import { clampPageInput, FilterIcon, ItemGrid, lastPage } from './Ui'
import { clearAtlasImageCache, warmAtlasImage } from './SpriteCanvas'

const browserTokens = (input: string): string[] => input.match(/\S+/gu) ?? []
const exclusion = /^-[\p{L}\p{Nd}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const trailingMod = /(?:^|\s)@([^\s]*)$/
const useBrowserLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect

const MAX_CACHE = 96
const pageCache = new Map<string, ItemPage>()
const inflight = new Map<string, Promise<ItemPage>>()

function warmAtlases(catalogId: string, data: ItemPage, prefetch = false) {
  if (!catalogId || typeof Image === 'undefined') return
  for (const item of data.items) {
    if (item.iconAtlas != null) warmAtlasImage(atlasUrl(item.iconAtlas, catalogId), prefetch)
  }
}

function getCachedPage(key: string): ItemPage | undefined {
  const hit = pageCache.get(key)
  if (!hit) return undefined
  pageCache.delete(key)
  pageCache.set(key, hit)
  return hit
}

function putCachedPage(key: string, data: ItemPage, catalogId = '', prefetch = false) {
  pageCache.delete(key)
  pageCache.set(key, data)
  if (pageCache.size > MAX_CACHE) {
    const oldest = pageCache.keys().next().value
    if (oldest !== undefined) pageCache.delete(oldest)
  }
  warmAtlases(catalogId, data, prefetch)
}

function loadCachedPage(key: string, catalogId: string, params: Parameters<typeof api.items>[0], prefetch = false): Promise<ItemPage> {
  const cached = getCachedPage(key)
  if (cached) return Promise.resolve(cached)
  const existing = inflight.get(key)
  if (existing) return existing
  const promise = api.items(params).then(data => {
    putCachedPage(key, data, catalogId, prefetch)
    return data
  }).finally(() => { inflight.delete(key) })
  inflight.set(key, promise)
  return promise
}

export function clearBrowserCache() {
  pageCache.clear()
  inflight.clear()
  clearAtlasImageCache()
}

export interface WheelState {
  accum: number
  lastAt: number
  lastTouchAt: number
}

export function consumeWheelStep(
  input: { deltaY: number; deltaX?: number; deltaMode?: number; shiftKey?: boolean },
  state: WheelState,
  now: number,
): number {
  // Windows Chromium/Firefox maps Shift+vertical-wheel into deltaX with deltaY=0.
  const raw = input.deltaY || (input.shiftKey ? (input.deltaX ?? 0) : 0)
  if (!raw) return 0
  const mode = input.deltaMode ?? 0
  const px = mode === 1 ? raw * 32 : mode === 2 ? raw * 120 : raw
  const step = input.shiftKey ? 10 : 1
  // Discrete physical mouse wheel notch (±100/±120px or line/page mode): immediate 1:1 with 0ms cooldown.
  if (mode !== 0 || Math.abs(px) >= 50) {
    state.accum = 0
    state.lastAt = now
    return Math.sign(px) * step
  }
  // Precision touchpad / micro-pixel scroll: accumulate to 60px per page with idle reset.
  if (now - state.lastAt > 180 || Math.sign(px) !== Math.sign(state.accum)) state.accum = 0
  state.lastAt = now
  state.accum += px
  if (Math.abs(state.accum) < 60 || now - state.lastTouchAt < 45) return 0
  const dir = Math.sign(state.accum)
  state.accum = 0
  state.lastTouchAt = now
  return dir * step
}

export function computeBrowserLimit(width: number, height: number): number {
  if (width <= 0 || height <= 0) return 60
  // The well has 5px padding on each edge; the last 36px slot needs no trailing 2px gap.
  const cols = Math.max(1, Math.floor((width - 8) / 38))
  const rows = Math.max(1, Math.floor((height - 8) / 38))
  return Math.min(200, cols * rows)
}

export function stepNeiPage(page: number, last: number, delta: number): number {
  if (last <= 1) return 1
  const current = Math.max(1, Math.min(last, page))
  return ((((current - 1 + delta) % last) + last) % last) + 1
}

export function anchorPage(page: number, oldLimit: number, newLimit: number): number {
  if (oldLimit <= 0 || newLimit <= 0 || page <= 1) return 1
  return Math.floor(((page - 1) * oldLimit) / newLimit) + 1
}

export function matchModSuggestions(input: string, mods: Meta['mods'], limit = 8) {
  const partial = input.match(trailingMod)?.[1].toLowerCase()
  if (partial === undefined) return []
  return mods.map(mod => ({ mod, match: mod.modId.toLowerCase().indexOf(partial) }))
    .filter(entry => entry.match >= 0)
    .sort((a, b) => Number(b.match === 0) - Number(a.match === 0)
      || (b.mod.items + b.mod.fluids) - (a.mod.items + a.mod.fluids))
    .slice(0, Math.max(0, limit)).map(entry => entry.mod)
}

export function parseBrowserQuery(input: string) {
  const words: string[] = []
  const exclude: string[] = []
  let mod: string | undefined
  let ore: string | undefined
  let kind: Kind | undefined
  for (const token of browserTokens(input)) {
    if (!mod && token.startsWith('@') && token.length > 1) mod = token.slice(1)
    else if (!ore && token.startsWith('#') && token.length > 1) ore = token.slice(1)
    else if (/^\$items?$/iu.test(token)) kind = 'item'
    else if (/^\$fluids?$/iu.test(token)) kind = 'fluid'
    else if (exclusion.test(token)) {
      const term = token.slice(1)
      // Consume excess tokens too; the API also parses exclusions in positive search text.
      if (exclude.length < 8 && !exclude.some(entry => entry.toLowerCase() === term.toLowerCase())) exclude.push(term)
    } else words.push(token)
  }
  return { q: words.join(' '), mod, ore, kind, exclude }
}

export function parseModQuery(input: string): { q: string; mod?: string } {
  const { q, mod } = parseBrowserQuery(input)
  return mod ? { q, mod } : { q }
}

export function removeBrowserToken(input: string, token: string) {
  const tokens = browserTokens(input)
  if (token.startsWith('-')) return tokens.filter(entry => entry.toLowerCase() !== token.toLowerCase()).join(' ')
  const index = tokens.indexOf(token)
  if (index >= 0) tokens.splice(index, 1)
  return tokens.join(' ')
}

export function ItemBrowser({ drawerOpen, onDrawerClose }: { drawerOpen?: boolean; onDrawerClose?: () => void }) {
  const { catalogId, lang, meta, query, updateQuery, searchOpen, invertWheel } = useCatalog()
  const t = useText()
  const panelRef = useRef<HTMLElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const filterBtn = useRef<HTMLButtonElement>(null)
  const help = useRef<HTMLButtonElement>(null)
  const wheelState = useRef<WheelState>({ accum: 0, lastAt: -Infinity, lastTouchAt: -Infinity })
  const lastDirRef = useRef<1 | -1>(1)
  const urlTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cancelEdit = useRef(false)
  const [limit, setLimit] = useState(60)
  const [layoutReady, setLayoutReady] = useState(typeof document === 'undefined')
  const [editingPage, setEditingPage] = useState(false)
  const [pageDraft, setPageDraft] = useState('1')
  const [filterOpen, setFilterOpen] = useState(false)
  const [syntaxOpen, setSyntaxOpen] = useState(false)
  const [focused, setFocused] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const [fetched, setFetched] = useState<{ key: string; data?: ItemPage; error?: Error }>()
  const [retained, setRetained] = useState<{ scope: string; data: ItemPage }>()
  const [attempt, setAttempt] = useState(0)

  const raw = query.get('bq') ?? ''
  const settled = useDebounced(raw)
  const waiting = raw !== settled
  const { mod: prefix, q, ore, kind: inlineKind, exclude } = parseBrowserQuery(raw)
  const modFilter = query.get('mod') ?? ''
  const mods = meta?.mods ?? []
  const mod = prefix
    ? mods.find(m => m.modId === prefix)?.modId ?? mods.find(m => m.modId.toLowerCase() === prefix.toLowerCase())?.modId ?? prefix
    : modFilter
  const kindRaw = query.get('kind')
  const kind = inlineKind ?? (kindRaw === 'item' || kindRaw === 'fluid' ? kindRaw : 'all')
  const sortRaw = query.get('sort')
  const sort: ItemSort = sortRaw === 'nei' || sortRaw === 'relevance' ? sortRaw : ''
  const urlPage = pageNumber(query.get('browserPage'))
  // Keep rapid wheel paging local to ItemBrowser so scrolling never triggers full-workbench re-renders.
  const [localPage, setLocalPage] = useState(urlPage)
  const pageRef = useRef(urlPage)
  const syncedUrlPageRef = useRef(urlPage)
  const page = localPage

  const cancelUrlSync = () => {
    clearTimeout(urlTimerRef.current)
    urlTimerRef.current = undefined
  }
  const flushPageToUrl = useEffectEvent(() => {
    cancelUrlSync()
    const target = pageRef.current
    if (target === urlPage) { syncedUrlPageRef.current = target; return }
    syncedUrlPageRef.current = target
    updateQuery({ browserPage: target === 1 ? null : target }, true)
  })
  const setBrowserPage = useEffectEvent((next: number, immediate = false) => {
    pageRef.current = next
    setLocalPage(next)
    cancelUrlSync()
    if (immediate) {
      syncedUrlPageRef.current = next
      updateQuery({ browserPage: next === 1 ? null : next }, true)
    } else {
      urlTimerRef.current = setTimeout(() => flushPageToUrl(), 180)
    }
  })

  // Sync from external URL changes (Back/Forward, filter reset) without clobbering active wheel bursts.
  useEffect(() => {
    if (urlPage === syncedUrlPageRef.current) return
    cancelUrlSync()
    syncedUrlPageRef.current = urlPage
    pageRef.current = urlPage
    setLocalPage(urlPage)
  }, [urlPage])
  useEffect(() => {
    const onPopState = () => {
      cancelUrlSync()
      const restored = pageNumber(new URLSearchParams(location.search).get('browserPage'))
      syncedUrlPageRef.current = restored
      pageRef.current = restored
      setLocalPage(restored)
    }
    window.addEventListener('popstate', onPopState)
    return () => { window.removeEventListener('popstate', onPopState); cancelUrlSync() }
  }, [])

  const filterScope = catalogId && !waiting ? JSON.stringify([catalogId, q, exclude, mod, ore, kind, sort, lang]) : ''
  const keyFor = (targetPage: number) => filterScope ? `${filterScope}:${limit}:${targetPage}` : ''
  const pageKey = layoutReady ? keyFor(page) : ''
  const cached = pageKey ? getCachedPage(pageKey) : undefined
  const activeData = cached ?? (fetched?.key === pageKey ? fetched.data : undefined)
  const activeError = !cached && fetched?.key === pageKey ? fetched.error : undefined
  // Keep the last rendered page visible during uncached flips or resizes so the grid never flashes blank.
  const displayed = activeData ?? (retained?.scope === filterScope ? retained.data : undefined)
  const total = displayed?.total ?? 0
  const last = displayed ? lastPage({ page, limit, total }) : 1
  const currentPage = Math.min(page, last)
  const loading = !!pageKey && !activeData && !activeError

  useEffect(() => {
    if (!activeData || !filterScope) return
    setRetained(prev => prev?.scope === filterScope && prev.data === activeData ? prev : { scope: filterScope, data: activeData })
  }, [activeData, filterScope])

  // Measure grid synchronously before first paint so initial fetch uses the exact viewport limit.
  const applyMeasuredSize = useEffectEvent((initial: boolean) => {
    const el = grid.current
    if (!el) return
    // Ignore any scrollbar on the retained page so it does not reduce the next page's capacity.
    const box = el.getBoundingClientRect()
    const width = box.width - 2 * el.clientLeft, height = box.height - 2 * el.clientTop
    if (width > 0 && height > 0) {
      const nextLimit = computeBrowserLimit(width, height)
      if (nextLimit !== limit) {
        if (!initial) {
          const nextPage = anchorPage(pageRef.current, limit, nextLimit)
          if (nextPage !== pageRef.current) setBrowserPage(nextPage, true)
        }
        setLimit(nextLimit)
      }
    }
    if (initial) setLayoutReady(true)
  })
  useBrowserLayoutEffect(() => { applyMeasuredSize(true) }, [])
  useEffect(() => {
    const el = grid.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let timer: ReturnType<typeof setTimeout>
    const observer = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(() => applyMeasuredSize(false), 120)
    })
    observer.observe(el)
    return () => { observer.disconnect(); clearTimeout(timer) }
  }, [])

  // Fetch current page on cache miss, reusing any in-flight prefetch without aborting it.
  useEffect(() => {
    if (!pageKey || getCachedPage(pageKey)) return
    let active = true
    const run = () => {
      void loadCachedPage(pageKey, catalogId, { q, exclude, mod, ore, kind, sort, page, lang, limit }).then(
        data => { if (active) setFetched({ key: pageKey, data }) },
        error => { if (active) setFetched({ key: pageKey, error: error instanceof Error ? error : new Error(String(error)) }) },
      )
    }
    if (inflight.has(pageKey) || inflight.size < 4) { run(); return () => { active = false } }
    const timer = setTimeout(run, 35)
    return () => { active = false; clearTimeout(timer) }
  }, [pageKey, attempt]) // eslint-disable-line react-hooks/exhaustive-deps

  // Clamp out-of-range page URL silently once real total is known.
  const clampResultPage = useEffectEvent(() => {
    if (activeData && activeData.page > lastPage(activeData)) setBrowserPage(lastPage(activeData), true)
  })
  useEffect(() => clampResultPage(), [activeData])

  // Directional lookahead prefetch (+1, +2, +3, -1 in scroll direction) + atlas pre-warming.
  useEffect(() => {
    if (!pageKey || !displayed || waiting || last <= 1) return
    const dir = lastDirRef.current
    const offsets = [dir, dir * 2, dir * 3, -dir]
    const targets = [...new Set(offsets.map(offset => stepNeiPage(page, last, offset)))]
      .filter(target => target !== page && !getCachedPage(keyFor(target)) && !inflight.has(keyFor(target)))
    if (!targets.length) return
    let budget = Math.max(0, 4 - inflight.size)
    for (const target of targets) {
      if (budget-- <= 0) break
      const targetKey = keyFor(target)
      void loadCachedPage(targetKey, catalogId, { q, exclude, mod, ore, kind, sort, page: target, lang, limit }, true)
        .catch(() => { /* Prefetch is best-effort. */ })
    }
  }, [pageKey, activeData, last, waiting]) // eslint-disable-line react-hooks/exhaustive-deps

  const stepBy = useEffectEvent((delta: number) => {
    if (!displayed || last <= 1 || !delta) return
    lastDirRef.current = delta > 0 ? 1 : -1
    setEditingPage(false)
    const base = Math.min(pageRef.current, last)
    setBrowserPage(stepNeiPage(base, last, delta))
  })

  const wheelPage = useEffectEvent((event: WheelEvent) => {
    if (event.ctrlKey || !displayed || last <= 1) return
    if (!event.deltaY && !(event.shiftKey && event.deltaX)) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('.mod-suggestions, select')) return
    // On narrow scrollable drawers, let native vertical scrolling work inside the slot list.
    const slotBox = grid.current
    if (slotBox && target && slotBox.contains(target) && slotBox.scrollHeight > slotBox.clientHeight + 2) return
    event.preventDefault()
    const delta = consumeWheelStep(event, wheelState.current, performance.now())
    if (delta) stepBy(invertWheel ? -delta : delta)
  })
  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const listener = (event: WheelEvent) => wheelPage(event)
    panel.addEventListener('wheel', listener, { passive: false })
    return () => panel.removeEventListener('wheel', listener)
  }, [])

  useEffect(() => {
    if (!syntaxOpen && !filterOpen) return
    const outside = (event: PointerEvent) => {
      if (!search.current?.contains(event.target as Node)) { setSyntaxOpen(false); setFilterOpen(false) }
    }
    const escape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape'
        || (event.target instanceof Element && event.target.closest('dialog[open]'))) return
      if (!grid.current?.getClientRects().length) { setSyntaxOpen(false); setFilterOpen(false); return }
      event.preventDefault()
      const wasFilter = filterOpen
      setSyntaxOpen(false)
      setFilterOpen(false)
      if (search.current?.contains(document.activeElement) && document.activeElement !== field.current) {
        (wasFilter ? filterBtn.current : help.current)?.focus()
      }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape) }
  }, [syntaxOpen, filterOpen])
  useEffect(() => {
    if (searchOpen || !drawerOpen && grid.current?.getClientRects().length === 0) {
      setSyntaxOpen(false)
      setFilterOpen(false)
    }
  }, [drawerOpen, searchOpen])

  const filter = (key: string, value: string) => {
    cancelUrlSync()
    syncedUrlPageRef.current = 1
    pageRef.current = 1
    setLocalPage(1)
    updateQuery({ [key]: value, browserPage: null }, true)
  }
  const resetDropdownFilters = () => {
    cancelUrlSync()
    syncedUrlPageRef.current = 1
    pageRef.current = 1
    setLocalPage(1)
    updateQuery({ kind: inlineKind ? undefined : 'all', mod: prefix ? undefined : '', sort: '', browserPage: null }, true)
  }
  const activeFilterCount = Number(kind !== 'all') + Number(!!mod) + Number(!!sort)
  const hasResettableFilters = (!inlineKind && kind !== 'all') || (!prefix && !!mod) || !!sort
  const queryChips = [...(ore ? [`#${ore}`] : []), ...exclude.map(term => `-${term}`)]
  const controlChips = [
    ...(!inlineKind && kind !== 'all' ? [{ key: 'kind', label: t(kind === 'fluid' ? 'fluids' : 'items'), clear: () => filter('kind', 'all') }] : []),
    ...(!prefix && mod ? [{ key: 'mod', label: `@${mod}`, clear: () => filter('mod', '') }] : []),
    ...(sort ? [{ key: 'sort', label: t(sort === 'nei' ? 'neiOrder' : 'relevance'), clear: () => filter('sort', '') }] : []),
  ]
  const suggestions = focused && !dismissed && !syntaxOpen && !filterOpen ? matchModSuggestions(raw, mods) : []
  const activeSuggestion = Math.min(highlight, suggestions.length - 1)
  const chooseMod = (modId: string) => {
    const next = raw.replace(trailingMod, token => `${token.slice(0, token.indexOf('@'))}@${modId} `)
    filter('bq', next)
    setHighlight(0)
    field.current?.focus()
  }
  const commitPageDraft = (rawDraft: string) => {
    const next = clampPageInput(rawDraft, currentPage, last)
    setEditingPage(false)
    if (next !== currentPage) setBrowserPage(next, true)
  }

  return (
    <aside ref={panelRef} id="items-drawer" className="nei-panel item-browser" aria-label={t('browser')}
      data-drawer-open={drawerOpen || undefined} role={drawerOpen ? 'dialog' : undefined} aria-modal={drawerOpen || undefined}>
      <div className="browser-heading">
        <h2>{t('browser')}</h2>
        <span>{displayed ? t('entries', { count: displayed.total.toLocaleString() }) : t('neiIndex')}</span>
        {drawerOpen && <button className="nei-button mini drawer-close" aria-label={t('close')} onClick={onDrawerClose}>×</button>}
      </div>
      <div className="browser-search" ref={search}>
        <label className="sr-only" htmlFor="item-browser-query">{t('filterItems')}</label>
        <div className="browser-search-field unified-search">
          <input ref={field} id="item-browser-query" type="search" role="combobox" placeholder={t('browserPlaceholder')}
            autoComplete="off" value={raw} aria-autocomplete="list" aria-expanded={suggestions.length > 0}
            aria-controls="item-browser-mods"
            aria-activedescendant={activeSuggestion >= 0 ? `item-browser-mod-${activeSuggestion}` : undefined}
            aria-describedby={syntaxOpen ? 'item-browser-syntax' : undefined}
            onFocus={() => { setFocused(true); setDismissed(false) }} onBlur={() => setFocused(false)}
            onChange={event => { setHighlight(0); setDismissed(false); filter('bq', event.target.value) }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return
              if (activeSuggestion >= 0) {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  setHighlight((activeSuggestion + suggestions.length + (event.key === 'ArrowDown' ? 1 : -1)) % suggestions.length)
                  return
                }
                if (event.key === 'Enter' || event.key === 'Tab' && !event.shiftKey) {
                  event.preventDefault()
                  chooseMod(suggestions[activeSuggestion].modId)
                  return
                }
                if (event.key === 'Escape') { event.preventDefault(); setDismissed(true); return }
              }
              if (event.key === 'Escape' && !drawerOpen && !syntaxOpen && !filterOpen) event.currentTarget.blur()
            }} />
          <button ref={filterBtn} type="button" className={`u-btn${filterOpen || activeFilterCount > 0 ? ' active' : ''}`}
            aria-label={t('browserFilters')} title={t('browserFilters')}
            aria-controls="item-browser-filters" aria-expanded={filterOpen}
            onClick={() => { setSyntaxOpen(false); setFilterOpen(open => !open) }}>
            <FilterIcon />
            {activeFilterCount > 0 && <span className="u-badge">{activeFilterCount}</span>}
          </button>
          <button ref={help} type="button" className={`u-btn syntax-toggle${syntaxOpen ? ' active' : ''}`}
            aria-label={t('syntaxHelp')} title={t('syntaxHelp')}
            aria-controls="item-browser-syntax" aria-expanded={syntaxOpen}
            onClick={() => { setFilterOpen(false); setSyntaxOpen(open => !open) }}>?</button>
        </div>
        <div className="browser-filter-popover" id="item-browser-filters" hidden={!filterOpen}>
          <div className="pop-row">
            <span>{t('itemKind')}</span>
            <div className="seg-group" role="group" aria-label={t('itemKind')}>
              {([['all', 'allKinds'], ['item', 'items'], ['fluid', 'fluids']] as const).map(([value, label]) => (
                <button key={value} type="button" className={`nei-button mini${kind === value ? ' selected' : ''}`}
                  aria-pressed={kind === value} disabled={!!inlineKind}
                  onClick={() => filter('kind', value)}>{t(label)}</button>
              ))}
            </div>
          </div>
          <div className="pop-row">
            <label htmlFor="item-browser-mod-select">{t('mod')}</label>
            <select id="item-browser-mod-select" aria-label={t('mod')} value={mod} disabled={!!prefix}
              onChange={event => filter('mod', event.target.value)}>
              <option value="">{t('allMods')}</option>
              {mods.map(entry => <option key={entry.modId} value={entry.modId}>{entry.modId}</option>)}
              {mod && !mods.some(entry => entry.modId === mod) && <option value={mod}>{mod}</option>}
            </select>
          </div>
          <div className="pop-row">
            <span>{t('sort')}</span>
            <div className="seg-group" role="group" aria-label={t('sort')}>
              {([['', 'auto'], ['nei', 'neiOrder'], ['relevance', 'relevance']] as const).map(([value, label]) => (
                <button key={value || 'auto'} type="button" className={`nei-button mini${sort === value ? ' selected' : ''}`}
                  aria-pressed={sort === value} onClick={() => filter('sort', value)}>{t(label)}</button>
              ))}
            </div>
          </div>
          {hasResettableFilters && <div className="pop-footer">
            <button type="button" className="nei-button mini" onClick={resetDropdownFilters}>{t('resetFilters')}</button>
          </div>}
        </div>
        <p className="syntax-popover" id="item-browser-syntax" hidden={!syntaxOpen}>{t('browserSyntax')}</p>
        <ul className="mod-suggestions" id="item-browser-mods" role="listbox" aria-label={t('modAutocomplete')} hidden={!suggestions.length}>
          {suggestions.map((entry, index) => <li key={entry.modId} id={`item-browser-mod-${index}`} role="option"
            aria-selected={index === activeSuggestion} onMouseEnter={() => setHighlight(index)}
            onPointerDown={event => event.preventDefault()} onClick={() => chooseMod(entry.modId)}>
            <span>@{entry.modId}</span><small>{(entry.items + entry.fluids).toLocaleString()}</small>
          </li>)}
        </ul>
      </div>
      {(queryChips.length > 0 || controlChips.length > 0) && <div className="browser-chips">
        {queryChips.map(token => (
          <button type="button" className="nei-button mini" key={token} title={token} aria-label={t('removeBrowserFilter', { token })}
            onClick={() => filter('bq', removeBrowserToken(raw, token))}>
            <span>{token}</span><span aria-hidden="true">×</span>
          </button>
        ))}
        {controlChips.map(chip => (
          <button type="button" className="nei-button mini" key={chip.key} title={chip.label} aria-label={t('removeBrowserFilter', { token: chip.label })}
            onClick={chip.clear}>
            <span>{chip.label}</span><span aria-hidden="true">×</span>
          </button>
        ))}
      </div>}
      <div className="nei-browser-pager">
        <button type="button" className="nei-button mini" aria-label={t('previousPage')} title={t('prevPageHint')}
          disabled={!displayed || last <= 1} onClick={event => stepBy(event.shiftKey ? -10 : -1)}>‹</button>
        {editingPage ? (
          <input type="number" className="pager-input nei-page-input" min={1} max={last} autoFocus
            aria-label={t('pageNumber')} value={pageDraft}
            onFocus={event => event.currentTarget.select()}
            onChange={event => setPageDraft(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') { event.preventDefault(); commitPageDraft(event.currentTarget.value) }
              else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setEditingPage(false) }
            }}
            onBlur={event => {
              if (cancelEdit.current) { cancelEdit.current = false; return }
              commitPageDraft(event.currentTarget.value)
            }} />
        ) : (
          <button type="button" className="nei-page-display"
            title={displayed ? `${t('jumpPageHint')} · ${t('entries', { count: displayed.total.toLocaleString() })}` : t('jumpPageHint')}
            disabled={!displayed || last <= 1}
            aria-live="polite" onClick={() => { cancelEdit.current = false; setPageDraft(String(currentPage)); setEditingPage(true) }}>
            {displayed ? <>{currentPage} / {last} <span className="nei-page-total">· {displayed.total.toLocaleString()}</span></> : '— / —'}
          </button>
        )}
        <button type="button" className="nei-button mini" aria-label={t('nextPage')} title={t('nextPageHint')}
          disabled={!displayed || last <= 1} onClick={event => stepBy(event.shiftKey ? 10 : 1)}>›</button>
      </div>
      <div className="browser-slots" ref={grid} onPointerDownCapture={() => flushPageToUrl()}>
        {activeError ? (
          <div className="panel-message" role="alert">
            <p>{activeError.message}</p>
            <button type="button" className="nei-button" onClick={() => { setFetched(undefined); setAttempt(n => n + 1) }}>{t('retry')}</button>
          </div>
        ) : !catalogId ? (
          <p className="panel-message">{t('waiting')}</p>
        ) : waiting && !displayed ? (
          <p className="panel-message">{t('searching')}</p>
        ) : displayed ? (
          displayed.items.length ? <ItemGrid items={displayed.items} byPosition canvasSprites /> : <p className="panel-message">{t('noItems')}</p>
        ) : loading ? (
          <p className="panel-message" role="status">{t('loading')}</p>
        ) : null}
      </div>
    </aside>
  )
}
