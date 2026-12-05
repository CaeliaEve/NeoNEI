import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { api } from '../api/client'
import type { ItemSort, Kind, Meta } from '../api/types'
import { pageNumber } from '../routes'
import { useCatalog, useDebounced, useResource, useText } from '../state'
import { ItemGrid, lastPage, Pager, QueryState } from './Ui'

const browserTokens = (input: string): string[] => input.match(/\S+/gu) ?? []
const exclusion = /^-[\p{L}\p{Nd}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const trailingMod = /(?:^|\s)@([^\s]*)$/

export function computeBrowserLimit(width: number, height: number): number {
  if (width <= 0 || height <= 0) return 60
  const cols = Math.max(4, Math.floor((width - 8) / 38))
  const rows = Math.max(5, Math.floor((height - 8) / 38))
  return Math.min(200, Math.max(40, cols * rows))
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
  const search = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const help = useRef<HTMLButtonElement>(null)
  const wheelAt = useRef(-Infinity)
  const [limit, setLimit] = useState(60)
  const [syntaxOpen, setSyntaxOpen] = useState(false)
  const [focused, setFocused] = useState(false)
  const [highlight, setHighlight] = useState(0)
  const [dismissed, setDismissed] = useState(false)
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
  const scope = ['browser', q, exclude, mod, ore, kind, sort, lang]
  const result = useResource(waiting ? null : [...scope, page, limit],
    signal => api.items({ q, exclude, mod, ore, kind, sort, page, lang, limit }, signal), catalogId, scope)
  const browserPage = result.data ?? result.previousData
  const onPage = (next: number, replace = false) => updateQuery({ browserPage: next === 1 ? null : next }, replace)
  const clampResultPage = useEffectEvent(() => {
    if (result.data && result.data.page > lastPage(result.data)) onPage(lastPage(result.data), true)
  })
  useEffect(() => clampResultPage(), [result.data])
  useEffect(() => {
    const el = grid.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let timer: ReturnType<typeof setTimeout>
    const observer = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const { width, height } = el.getBoundingClientRect()
        if (width > 0 && height > 0) setLimit(computeBrowserLimit(width - 2, height - 2))
      }, 150)
    })
    observer.observe(el, { box: 'border-box' })
    return () => { observer.disconnect(); clearTimeout(timer) }
  }, [])
  const wheelPage = useEffectEvent((event: WheelEvent, el: HTMLDivElement) => {
    const data = result.data
    if (!event.deltaY || event.ctrlKey || !data || el.scrollHeight > el.clientHeight + 2) return
    const last = lastPage(data)
    if (last <= 1) return
    const next = Math.max(1, Math.min(last, data.page + Math.sign(event.deltaY)))
    if (next === data.page) return
    event.preventDefault()
    const now = performance.now()
    if (now - wheelAt.current < 140) return
    wheelAt.current = now
    onPage(next)
  })
  useEffect(() => {
    const el = grid.current
    if (!el) return
    const listener = (event: WheelEvent) => wheelPage(event, el)
    el.addEventListener('wheel', listener, { passive: false })
    return () => el.removeEventListener('wheel', listener)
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
  return (
    <aside id="items-drawer" className="nei-panel item-browser" aria-label={t('browser')}
      data-drawer-open={drawerOpen || undefined} role={drawerOpen ? 'dialog' : undefined} aria-modal={drawerOpen || undefined}>
      <div className="browser-heading">
        <h2>{t('browser')}</h2>
        <span>{browserPage ? t('entries', { count: browserPage.total.toLocaleString() }) : t('neiIndex')}</span>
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
      <div className="browser-slots" ref={grid}>
        <QueryState result={result} empty={waiting ? t('searching') : !catalogId ? t('waiting')
          : result.data?.items.length === 0 ? t('noItems') : undefined}>
          {result.data && <ItemGrid items={result.data.items} />}
        </QueryState>
      </div>
      <div className="browser-paging"><Pager data={browserPage && { page, limit, total: browserPage.total }} onPage={onPage} /></div>
      <p className="browser-legend"><kbd>{t('wheel')}</kbd> {t('wheelPage')} · <kbd title={t('recipes')}>R</kbd>{' '}
        <kbd title={t('uses')}>U</kbd>{' '}<kbd title={t('bookmark')}>A</kbd></p>
    </aside>
  )
}
