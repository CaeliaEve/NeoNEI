import { api } from '../api/client'
import type { GroupPage, GroupSummary, ItemPage, OrePage } from '../api/types'
import { ItemSprite } from '../components/ItemSprite'
import { McText } from '../components/McText'
import { BreadcrumbBar, ItemGrid, Link, Pager, PanelTitle, QueryState } from '../components/Ui'
import { pageNumber } from '../routes'
import { useCatalog, useDebounced, useResource, useText } from '../state'

export function OreGroupIndex({ mode }: { mode: 'ores' | 'groups' }) {
  const { catalogId, lang, query, updateQuery } = useCatalog()
  const t = useText()
  const raw = query.get('q') ?? ''
  const q = useDebounced(raw.trim())
  const waiting = q !== raw.trim()
  const page = pageNumber(query.get('page'))
  const result = useResource<OrePage | GroupPage>(waiting ? null : [mode, lang, q, page],
    signal => mode === 'ores' ? api.ores({ q, page }, signal) : api.groups({ q, page, lang }, signal), catalogId)
  const data = result.data
  const filter = t(mode === 'ores' ? 'filterOres' : 'filterGroups')
  return <>
    <PanelTitle section={t('neiIndex')}>{t(mode)}</PanelTitle>
    <label className="index-search">{filter}<input type="search" value={raw} placeholder={`${filter}…`}
      onChange={event => updateQuery({ q: event.target.value, page: null }, true)} /></label>
    <QueryState result={result} empty={waiting ? t('searching') : undefined}>
      {data && <div className="entry-list">
        {'ores' in data ? data.ores.map(({ ore, count }) => (
          <Link key={ore} className="entry" to={`/ores/${encodeURIComponent(ore)}`}>
            <span aria-hidden="true">◆</span><span className="entry-name">{ore}</span><span className="entry-count">{count}</span>
          </Link>
        )) : data.groups.map(({ key, memberCount, representative }) => (
          <Link key={key} className="entry" to={`/groups/${encodeURIComponent(key)}`}>
            {representative && <ItemSprite icon={representative} catalogId={catalogId} size={24} />}
            <span className="entry-name"><McText text={representative?.name ?? key} />
              {representative && <small>{key}</small>}</span><span className="entry-count">{memberCount}</span>
          </Link>
        ))}
      </div>}
      {data?.total === 0 && <p className="panel-message">{t('noMatches')}</p>}
      <Pager data={data} onPage={next => updateQuery({ page: next === 1 ? null : next })} />
    </QueryState>
  </>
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
    {name && <div className="item-key">{id}</div>}
    <QueryState result={result}>
      {data && <>
        {data.items.length ? <div className="members-grid"><ItemGrid items={data.items} /></div>
          : <p className="panel-message">{t('noMembers')}</p>}
        <Pager data={data} onPage={next => updateQuery({ page: next === 1 ? null : next })} />
      </>}
    </QueryState>
  </>
}
