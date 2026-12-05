import { api } from '../api/client'
import type { ItemSort, Kind } from '../api/types'
import { pageNumber } from '../routes'
import { useCatalog, useDebounced, useResource, useText } from '../state'
import { ItemGrid, Pager, QueryState } from './Ui'

const browserTokens = (input: string): string[] => input.match(/\S+/gu) ?? []
const exclusion = /^-[\p{L}\p{Nd}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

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
  const { catalogId, lang, meta, query, updateQuery } = useCatalog()
  const t = useText()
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
  const result = useResource(waiting ? null : ['browser', q, exclude, mod, ore, kind, sort, page, lang],
    signal => api.items({ q, exclude, mod, ore, kind, sort, page, lang, limit: 60 }, signal), catalogId)
  const filter = (key: string, value: string) => updateQuery({ [key]: value, browserPage: null }, true)
  const chips = [...(ore ? [`#${ore}`] : []), ...exclude.map(term => `-${term}`)]
  return (
    <aside id="items-drawer" className="nei-panel item-browser" aria-label={t('browser')}
      data-drawer-open={drawerOpen || undefined} role={drawerOpen ? 'dialog' : undefined} aria-modal={drawerOpen || undefined}>
      <div className="browser-heading">
        <h2>{t('browser')}</h2>
        <span>{result.data ? t('entries', { count: result.data.total.toLocaleString() }) : t('neiIndex')}</span>
        {drawerOpen && <button className="nei-button mini drawer-close" aria-label={t('close')} onClick={onDrawerClose}>×</button>}
      </div>
      <label className="browser-search">
        <span>{t('filterItems')}</span>
        <input id="item-browser-query" type="search" placeholder={t('browserPlaceholder')} autoComplete="off" value={raw}
          aria-describedby="item-browser-syntax"
          onChange={event => filter('bq', event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape' && !drawerOpen) event.currentTarget.blur() }} />
      </label>
      {chips.length > 0 && <div className="browser-chips">{chips.map(token => (
        <button className="nei-button mini" key={token} title={token} aria-label={t('removeBrowserFilter', { token })}
          onClick={() => filter('bq', removeBrowserToken(raw, token))}>
          <span>{token}</span><span aria-hidden="true">×</span>
        </button>
      ))}</div>}
      <p className="browser-syntax" id="item-browser-syntax">{t('browserSyntax')}</p>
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
      <div className="browser-slots">
        <QueryState result={result} empty={waiting ? t('searching') : !catalogId ? t('waiting')
          : result.data?.items.length === 0 ? t('noItems') : undefined}>
          {result.data && <ItemGrid items={result.data.items} />}
        </QueryState>
      </div>
      <Pager data={result.data} onPage={next => updateQuery({ browserPage: next === 1 ? null : next })} />
      <p className="browser-legend"><kbd>R</kbd> {t('recipes')} <kbd>U</kbd> {t('uses')} <kbd>A</kbd> {t('bookmark')}</p>
    </aside>
  )
}
