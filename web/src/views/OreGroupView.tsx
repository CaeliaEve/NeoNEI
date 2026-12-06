import { useState } from 'react'
import { api } from '../api/client'
import type { GroupPage, GroupSummary, ItemPage, OrePage } from '../api/types'
import { ItemSprite } from '../components/ItemSprite'
import { McText } from '../components/McText'
import { BreadcrumbBar, ItemGrid, lastPage, Link, Pager, PanelTitle, QueryState } from '../components/Ui'
import { pageNumber } from '../routes'
import { useCatalog, useDebounced, useResource, useText } from '../state'

export const oreQuickPrefixes = ['', 'ingot', 'dust', 'plate', 'circuit', 'gear', 'ore'] as const
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuidGroupKey(key: string): boolean {
  return uuidPattern.test(key)
}

export function OreGroupIndex({ mode }: { mode: 'ores' | 'groups' }) {
  const { catalogId, lang, query, updateQuery } = useCatalog()
  const t = useText()
  const raw = query.get('q') ?? ''
  const q = useDebounced(raw.trim())
  const waiting = q !== raw.trim()
  const page = pageNumber(query.get('page'))
  const [selectedKey, setSelectedKey] = useState('')
  const [detailPage, setDetailPage] = useState(1)

  const result = useResource<OrePage | GroupPage>(waiting ? null : [mode, lang, q, page],
    signal => mode === 'ores' ? api.ores({ q, page, limit: 50 }, signal) : api.groups({ q, page, lang, limit: 50 }, signal), catalogId)
  const data = result.data
  const filter = t(mode === 'ores' ? 'filterOres' : 'filterGroups')

  const entries: { key: string; count: number; group?: GroupSummary }[] = !data ? []
    : 'ores' in data
      ? data.ores.map(({ ore, count }) => ({ key: ore, count }))
      : data.groups.map(group => ({ key: group.key, count: group.memberCount, group }))
  const activeEntry = entries.find(entry => entry.key === selectedKey) ?? entries[0]
  const activeKey = activeEntry?.key ?? ''

  const memberResult = useResource<ItemPage & ({ ore: string } | { group: GroupSummary })>(
    activeKey ? [`${mode}-preview`, activeKey, detailPage, lang] : null,
    signal => mode === 'ores'
      ? api.ore(activeKey, { lang, page: detailPage, limit: 60 }, signal)
      : api.group(activeKey, { lang, page: detailPage, limit: 60 }, signal),
    catalogId,
  )
  const memberData = memberResult.data
  const selectEntry = (key: string) => {
    setSelectedKey(key)
    setDetailPage(1)
  }
  const activePrefix = raw.trim().toLowerCase()

  return <div className="m1-page">
    <div className="idx-bar">
      <input type="search" className="idx-search-input" aria-label={filter} value={raw} placeholder={`${filter}…`}
        onChange={event => { setDetailPage(1); updateQuery({ q: event.target.value, page: null }, true) }} />
      {mode === 'ores' && <div className="seg-group" role="group" aria-label={t('ores')}>
        {oreQuickPrefixes.map(prefix => (
          <button key={prefix || 'all'} type="button"
            className={`nei-button mini${activePrefix === prefix ? ' selected' : ''}`}
            aria-pressed={activePrefix === prefix}
            onClick={() => { setDetailPage(1); updateQuery({ q: prefix || null, page: null }, true) }}>
            {prefix || t('all')}
          </button>
        ))}
      </div>}
      {data && <span className="idx-count" role="status">{t('entries', { count: data.total.toLocaleString() })}</span>}
    </div>
    <QueryState result={result} empty={waiting ? t('searching') : undefined}>
      {data && (entries.length === 0 ? <p className="panel-message">{t('noMatches')}</p> : (
        <div className="m1-split">
          <div className="m1-master">
            <div className="m1-list" role="listbox" aria-label={t(mode)}>
              {entries.map(({ key, count, group }) => {
                const active = key === activeKey
                const label = group
                  ? (group.representative?.name ?? (isUuidGroupKey(key) ? t('group') : key))
                  : key
                return (
                  <button key={key} type="button" role="option" aria-selected={active}
                    className={`m1-row${active ? ' active' : ''}`} title={key}
                    onClick={() => selectEntry(key)}>
                    {group ? (group.representative && <ItemSprite icon={group.representative} catalogId={catalogId} size={20} />)
                      : <span className="m1-diamond" aria-hidden="true">◆</span>}
                    <span className={`m1-label${mode === 'ores' ? ' mono' : ''}`}>
                      {group ? <McText text={label} /> : label}
                    </span>
                    <span className="m1-cnt">{count.toLocaleString()}</span>
                  </button>
                )
              })}
            </div>
            {lastPage(data) > 1 && <Pager data={data} compact onPage={next => {
              setDetailPage(1)
              updateQuery({ page: next === 1 ? null : next })
            }} />}
          </div>

          <section className="m1-detail" aria-live="polite">
            {activeEntry ? <>
              <header className="m1-detail-head">
                <div className="m1-detail-title">
                  {activeEntry.group?.representative
                    ? <ItemSprite icon={activeEntry.group.representative} catalogId={catalogId} size={24} />
                    : <span className="m1-diamond" aria-hidden="true">◆</span>}
                  <h2>
                    {activeEntry.group
                      ? <McText text={activeEntry.group.representative?.name ?? (isUuidGroupKey(activeKey) ? t('group') : activeKey)} />
                      : activeKey}
                  </h2>
                  <span className="idx-count">{t('members', { count: (memberData?.total ?? activeEntry.count).toLocaleString() })}</span>
                </div>
                <div className="m1-detail-actions">
                  {mode === 'ores' && <button type="button" className="nei-button mini"
                    onClick={() => updateQuery({ bq: `#${activeKey}`, browserPage: null }, true)}>
                    {t('filterInBrowser', { token: `#${activeKey}` })}
                  </button>}
                  <Link className="nei-button mini" to={`/${mode}/${encodeURIComponent(activeKey)}`}>{t('openStandalone')}</Link>
                </div>
              </header>
              <QueryState result={memberResult}>
                {memberData && (memberData.items.length
                  ? <div className="m1-slots-well"><ItemGrid items={memberData.items} canvasSprites /></div>
                  : <p className="panel-message">{t('noMembers')}</p>)}
              </QueryState>
              <footer className="m1-detail-foot">
                <span>{t('hoverSlotHint')}</span>
                {memberData && lastPage(memberData) > 1 && <Pager data={memberData} compact onPage={setDetailPage} />}
              </footer>
            </> : <p className="panel-message">{t(mode === 'ores' ? 'selectOreHint' : 'selectGroupHint')}</p>}
          </section>
        </div>
      ))}
    </QueryState>
  </div>
}

export function OreGroupView({ mode, id }: { mode: 'ores' | 'groups'; id: string }) {
  const { catalogId, lang, query, updateQuery } = useCatalog()
  const t = useText()
  const page = pageNumber(query.get('page'))
  const result = useResource<ItemPage & ({ ore: string } | { group: GroupSummary })>([mode, id, page, lang],
    signal => mode === 'ores' ? api.ore(id, { lang, page }, signal) : api.group(id, { lang, page }, signal), catalogId)
  const data = result.data
  const name = data && 'group' in data ? data.group.representative?.name : undefined
  const title = t(mode)
  return <>
    <BreadcrumbBar backTo={`/${mode}`} backLabel={title}
      crumbs={[{ label: title, to: `/${mode}` }, { label: data && 'group' in data ? data.group.representative?.plainName ?? id : id }]}
      right={data && t('members', { count: data.total.toLocaleString() })} />
    <PanelTitle section={title}><McText text={name ?? id} /></PanelTitle>
    {name && !isUuidGroupKey(id) && <div className="item-key">{id}</div>}
    <QueryState result={result}>
      {data && <>
        {data.items.length ? <div className="members-grid"><ItemGrid items={data.items} canvasSprites /></div>
          : <p className="panel-message">{t('noMembers')}</p>}
        {lastPage(data) > 1 && <Pager data={data} onPage={next => updateQuery({ page: next === 1 ? null : next })} />}
      </>}
    </QueryState>
  </>
}
