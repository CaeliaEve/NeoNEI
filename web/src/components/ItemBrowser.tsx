import { api } from '../api/client'
import type { ItemSort } from '../api/types'
import { pageNumber } from '../routes'
import { useCatalog, useDebounced, useResource, useText } from '../state'
import { ItemGrid, Pager, QueryState } from './Ui'

export function parseModQuery(input: string): { q: string; mod?: string } {
  const match = /^@([^\s@]+)(?:\s+|$)/u.exec(input.trimStart())
  return match ? { mod: match[1], q: input.trimStart().slice(match[0].length).trim() } : { q: input.trim() }
}

export function ItemBrowser() {
  const { catalogId, lang, meta, query, updateQuery } = useCatalog()
  const t = useText()
  const raw = query.get('bq') ?? ''
  const settled = useDebounced(raw)
  const waiting = raw !== settled
  const { mod: prefix, q } = parseModQuery(settled)
  const modFilter = query.get('mod') ?? ''
  const mods = meta?.mods ?? []
  const mod = prefix
    ? mods.find(m => m.modId === prefix)?.modId ?? mods.find(m => m.modId.toLowerCase() === prefix.toLowerCase())?.modId ?? prefix
    : modFilter
  const kindRaw = query.get('kind')
  const kind = kindRaw === 'item' || kindRaw === 'fluid' ? kindRaw : 'all'
  const sortRaw = query.get('sort')
  const sort: ItemSort = sortRaw === 'nei' || sortRaw === 'relevance' ? sortRaw : ''
  const page = pageNumber(query.get('browserPage'))
  const result = useResource(waiting ? null : ['browser', q, mod, kind, sort, page, lang],
    signal => api.items({ q, mod, kind, sort, page, lang, limit: 60 }, signal), catalogId)
  const filter = (key: string, value: string) => updateQuery({ [key]: value, browserPage: null }, true)
  const displayedMod = prefix ? mod : modFilter
  return (
    <aside className="nei-panel item-browser" aria-label={t('browser')}>
      <div className="browser-heading">
        <h2>{t('browser')}</h2>
        <span>{result.data ? t('entries', { count: result.data.total.toLocaleString() }) : t('neiIndex')}</span>
      </div>
      <label className="browser-search">
        <span>{t('filterItems')}</span>
        <input id="item-browser-query" type="search" placeholder={t('browserPlaceholder')} autoComplete="off" value={raw}
          onChange={event => filter('bq', event.target.value)}
          onKeyDown={event => { if (event.key === 'Escape') event.currentTarget.blur() }} />
      </label>
      <div className="browser-filters">
        <select aria-label={t('itemKind')} value={kind} onChange={event => filter('kind', event.target.value)}>
          <option value="all">{t('allKinds')}</option><option value="item">{t('items')}</option><option value="fluid">{t('fluids')}</option>
        </select>
        <select aria-label={t('mod')} value={displayedMod} disabled={!!prefix} onChange={event => filter('mod', event.target.value)}>
          <option value="">{t('allMods')}</option>
          {mods.map(entry => <option key={entry.modId} value={entry.modId}>{entry.modId}</option>)}
          {displayedMod && !mods.some(entry => entry.modId === displayedMod) && <option value={displayedMod}>{displayedMod}</option>}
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
