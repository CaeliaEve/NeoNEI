import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import type { ItemPage, ItemSort, Kind, Meta } from '../api/types'
import { pageNumber } from '../routes'
import { useCatalog, useDebounced, useText } from '../state'
import { clampPageInput, ItemGrid, lastPage } from './Ui'

const browserTokens = (input: string): string[] => input.match(/\S+/gu) ?? []
const exclusion = /^-[\p{L}\p{Nd}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const trailingMod = /(?:^|\s)@([^\s]*)$/
const useBrowserLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect

const MAX_CACHE = 48
const pageCache = new Map<string, ItemPage>()

function getCachedPage(key: string): ItemPage | undefined {
  const hit = pageCache.get(key)
  if (!hit) return undefined
  pageCache.delete(key)
  pageCache.set(key, hit)
  return hit
}

function putCachedPage(key: string, data: ItemPage) {
  pageCache.delete(key)
  pageCache.set(key, data)
  if (pageCache.size > MAX_CACHE) {
    const oldest = pageCache.keys().next().value
    if (oldest !== undefined) pageCache.delete(oldest)
  }
}

export function clearBrowserCache() {
  pageCache.clear()
}

export function computeBrowserLimit(width: number, height: number): number {
  if (width <= 0 || height <= 0) return 60
  const cols = Math.max(4, Math.floor((width - 8) / 38))
  const rows = Math.max(5, Math.floor((height - 8) / 38))
  return Math.min(200, Math.max(40, cols * rows))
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
  const { catalogId, lang, meta, query, updateQuery, searchOpen } = useCatalog()
  const t = useText()
  const grid = useRef<HTMLDivElement>(null)
  const pagerRef = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const help = useRef<HTMLButtonElement>(null)
  const wheelAt = useRef(-Infinity)
  const wheelAccum = useRef(0)
  const cancelEdit = useRef(false)
  const [limit, setLimit] = useState(60)
  const [layoutReady, setLayoutReady] = useState(typeof document === 'undefined')
  const [editingPage, setEditingPage] = useState(false)
  const [pageDraft, setPageDraft] = useState('1')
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
  const page = pageNumber(query.get('browserPage'))

  // Always replace history state so flipping NEI pages never pollutes the Back stack.
  const onPage = (next: number) => updateQuery({ browserPage: next === 1 ? null : next }, true)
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
    const width = el.clientWidth, height = el.clientHeight
    if (width > 0 && height > 0) {
      const nextLimit = computeBrowserLimit(width, height)
      if (nextLimit !== limit) {
        if (!initial) {
          const nextPage = anchorPage(page, limit, nextLimit)
          if (nextPage !== page) onPage(nextPage)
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

  // Fetch current page only on cache miss.
  useEffect(() => {
    if (!pageKey || getCachedPage(pageKey)) return
    const controller = new AbortController()
    api.items({ q, exclude, mod, ore, kind, sort, page, lang, limit }, controller.signal).then(
      data => {
        if (controller.signal.aborted) return
        putCachedPage(pageKey, data)
        setFetched({ key: pageKey, data })
      },
      error => {
        if (controller.signal.aborted) return
        setFetched({ key: pageKey, error: error instanceof Error ? error : new Error(String(error)) })
      },
    )
    return () => controller.abort()
  }, [pageKey, attempt]) // eslint-disable-line react-hooks/exhaustive-deps

  // Clamp out-of-range page URL silently once real total is known.
  const clampResultPage = useEffectEvent(() => {
    if (activeData && activeData.page > lastPage(activeData)) onPage(lastPage(activeData))
  })
  useEffect(() => clampResultPage(), [activeData])

  // Silently prefetch adjacent NEI pages (+1 and -1 with wrap-around) for 0ms instant flips.
  useEffect(() => {
    if (!pageKey || !activeData || waiting) return
    const totalPages = lastPage(activeData)
    if (totalPages <= 1) return
    const targets = [...new Set([stepNeiPage(page, totalPages, 1), stepNeiPage(page, totalPages, -1)])]
      .filter(target => target !== page && !getCachedPage(keyFor(target)))
    if (!targets.length) return
    const controller = new AbortController()
    for (const target of targets) {
      const targetKey = keyFor(target)
      void api.items({ q, exclude, mod, ore, kind, sort, page: target, lang, limit }, controller.signal)
        .then(data => { if (!controller.signal.aborted) putCachedPage(targetKey, data) })
        .catch(() => { /* Prefetch is best-effort. */ })
    }
    return () => controller.abort()
  }, [pageKey, activeData, waiting]) // eslint-disable-line react-hooks/exhaustive-deps

  const stepBy = useEffectEvent((delta: number) => {
    if (!displayed || last <= 1) return
    setEditingPage(false)
    onPage(stepNeiPage(currentPage, last, delta))
  })

  const wheelPage = useEffectEvent((event: WheelEvent, el: HTMLDivElement) => {
    if (!event.deltaY || event.ctrlKey || !displayed || last <= 1) return
    // On narrow scrollable drawers, let native vertical scrolling work.
    if (el === grid.current && el.scrollHeight > el.clientHeight + 2) return
    event.preventDefault()
    const now = performance.now()
    if (now - wheelAt.current < 70) return
    const delta = event.deltaMode === 1 ? event.deltaY * 32 : event.deltaY
    if (Math.sign(delta) !== Math.sign(wheelAccum.current)) wheelAccum.current = 0
    wheelAccum.current += delta
    if (Math.abs(wheelAccum.current) < 32) return
    const direction = Math.sign(wheelAccum.current)
    wheelAccum.current = 0
    wheelAt.current = now
    stepBy(direction * (event.shiftKey ? 10 : 1))
  })
  useEffect(() => {
    const targets = [grid.current, pagerRef.current].filter((el): el is HTMLDivElement => !!el)
    const cleanups = targets.map(el => {
      const listener = (event: WheelEvent) => wheelPage(event, el)
      el.addEventListener('wheel', listener, { passive: false })
      return () => el.removeEventListener('wheel', listener)
    })
    return () => cleanups.forEach(release => release())
  }, [])

  useEffect(() => {
    if (!syntaxOpen) return
    const outside = (event: PointerEvent) => {
      if (!search.current?.contains(event.target as Node)) setSyntaxOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== 'Escape'
        || (event.target instanceof Element && event.target.closest('dialog[open]'))) return
      if (!grid.current?.getClientRects().length) { setSyntaxOpen(false); return }
      event.preventDefault()
      setSyntaxOpen(false)
      if (search.current?.contains(document.activeElement) && document.activeElement !== field.current) help.current?.focus()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape) }
  }, [syntaxOpen])
  useEffect(() => {
    if (searchOpen || !drawerOpen && grid.current?.getClientRects().length === 0) setSyntaxOpen(false)
  }, [drawerOpen, searchOpen])

  const filter = (key: string, value: string) => updateQuery({ [key]: value, browserPage: null }, true)
  const chips = [...(ore ? [`#${ore}`] : []), ...exclude.map(term => `-${term}`)]
  const suggestions = focused && !dismissed && !syntaxOpen ? matchModSuggestions(raw, mods) : []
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
    if (next !== currentPage) onPage(next)
  }

  return (
    <aside id="items-drawer" className="nei-panel item-browser" aria-label={t('browser')}
      data-drawer-open={drawerOpen || undefined} role={drawerOpen ? 'dialog' : undefined} aria-modal={drawerOpen || undefined}>
      <div className="browser-heading">
        <h2>{t('browser')}</h2>
        <span>{displayed ? t('entries', { count: displayed.total.toLocaleString() }) : t('neiIndex')}</span>
        {drawerOpen && <button className="nei-button mini drawer-close" aria-label={t('close')} onClick={onDrawerClose}>×</button>}
      </div>
      <div className="browser-search" ref={search}>
        <label htmlFor="item-browser-query">{t('filterItems')}</label>
        <div className="browser-search-field">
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
              if (event.key === 'Escape' && !drawerOpen && !syntaxOpen) event.currentTarget.blur()
            }} />
          <button ref={help} className="nei-button mini syntax-toggle" aria-label={t('syntaxHelp')} title={t('syntaxHelp')}
            aria-controls="item-browser-syntax" aria-expanded={syntaxOpen} onClick={() => setSyntaxOpen(open => !open)}>?</button>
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
      {chips.length > 0 && <div className="browser-chips">{chips.map(token => (
        <button className="nei-button mini" key={token} title={token} aria-label={t('removeBrowserFilter', { token })}
          onClick={() => filter('bq', removeBrowserToken(raw, token))}>
          <span>{token}</span><span aria-hidden="true">×</span>
        </button>
      ))}</div>}
      <div className="browser-filters">
        <select aria-label={t('itemKind')} value={kind} disabled={!!inlineKind} onChange={event => filter('kind', event.target.value)}>
          <option value="all">{t('allKinds')}</option><option value="item">{t('items')}</option><option value="fluid">{t('fluids')}</option>
        </select>
        <select aria-label={t('mod')} value={mod} disabled={!!prefix} onChange={event => filter('mod', event.target.value)}>
          <option value="">{t('allMods')}</option>
          {mods.map(entry => <option key={entry.modId} value={entry.modId}>{entry.modId}</option>)}
          {mod && !mods.some(entry => entry.modId === mod) && <option value={mod}>{mod}</option>}
        </select>
        <select aria-label={t('sort')} value={sort} onChange={event => filter('sort', event.target.value)}>
          <option value="">{t('auto')}</option><option value="nei">{t('neiOrder')}</option><option value="relevance">{t('relevance')}</option>
        </select>
      </div>
      <div className="nei-browser-pager" ref={pagerRef}>
        <button className="nei-button mini" aria-label={t('previousPage')} title={t('prevPageHint')}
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
          <button className="nei-page-display" title={t('jumpPageHint')} disabled={!displayed || last <= 1}
            aria-live="polite" onClick={() => { cancelEdit.current = false; setPageDraft(String(currentPage)); setEditingPage(true) }}>
            {displayed ? `${currentPage} / ${last}` : '— / —'}
          </button>
        )}
        <button className="nei-button mini" aria-label={t('nextPage')} title={t('nextPageHint')}
          disabled={!displayed || last <= 1} onClick={event => stepBy(event.shiftKey ? 10 : 1)}>›</button>
      </div>
      <div className="browser-slots" ref={grid}>
        {activeError ? (
          <div className="panel-message" role="alert">
            <p>{activeError.message}</p>
            <button className="nei-button" onClick={() => { setFetched(undefined); setAttempt(n => n + 1) }}>{t('retry')}</button>
          </div>
        ) : !catalogId ? (
          <p className="panel-message">{t('waiting')}</p>
        ) : waiting && !displayed ? (
          <p className="panel-message">{t('searching')}</p>
        ) : displayed ? (
          displayed.items.length ? <ItemGrid items={displayed.items} byPosition /> : <p className="panel-message">{t('noItems')}</p>
        ) : loading ? (
          <p className="panel-message" role="status">{t('loading')}</p>
        ) : null}
      </div>
      <p className="browser-legend"><kbd>{t('wheel')}</kbd> {t('wheelPage')} · <kbd>Shift</kbd> ±10 · <kbd title={t('recipes')}>R</kbd>{' '}
        <kbd title={t('uses')}>U</kbd>{' '}<kbd title={t('bookmark')}>A</kbd></p>
    </aside>
  )
}
