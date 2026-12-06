import { useEffect, useRef, type ComponentType, type CSSProperties } from 'react'
import { api } from '../api/client'
import type { DomainCount, DomainPage, DomainSummary } from '../api/types'
import { ItemSprite } from '../components/ItemSprite'
import { McText } from '../components/McText'
import { BreadcrumbBar, lastPage, Link, Pager, PanelTitle, QueryState } from '../components/Ui'
import { GtCircuits, GtMaterials, GtOreVeins, GtSmallOres, GtUndergroundFluids } from '../domains/GtDomains'
import { Crops, GeneticsMutations, GeneticsSpecies, MobDrops, TcAspects, TcResearch, TConstructMaterials } from '../domains/MagicBioDomains'
import { StructureView } from '../domains/StructureView'
import { RefList, type DomainProps } from '../domains/parts'
import { domainName, shortDomainName, type domainKeys } from '../i18n'
import { domainPath, pageNumber } from '../routes'
import { readStorage, useCatalog, useDebounced, useResource, useText, writeStorage } from '../state'
import { formatCompactCount, usePagedTileGrid } from './CategoryView'

const views = {
  gt_materials: GtMaterials, gt_circuits: GtCircuits, gt_oreveins: GtOreVeins, gt_small_ores: GtSmallOres, gt_underground_fluids: GtUndergroundFluids,
  tc4_aspects: TcAspects, tc4_research: TcResearch, tconstruct_materials: TConstructMaterials, genetics_species: GeneticsSpecies, genetics_mutations: GeneticsMutations,
  cropsnh_crops: Crops, mobs_drops: MobDrops, structures: StructureView,
} satisfies Record<(typeof domainKeys)[number], ComponentType<DomainProps>>

const domainOrder = [
  'structures', 'gt_materials', 'gt_oreveins', 'gt_small_ores', 'gt_underground_fluids', 'gt_circuits',
  'tc4_research', 'tc4_aspects', 'tconstruct_materials', 'genetics_species', 'genetics_mutations', 'cropsnh_crops', 'mobs_drops',
] as const

export function sortDomainCounts(list: DomainCount[]): DomainCount[] {
  return [...list].sort((a, b) => {
    const ia = domainOrder.indexOf(a.domain as (typeof domainOrder)[number])
    const ib = domainOrder.indexOf(b.domain as (typeof domainOrder)[number])
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib)
    return a.domain.localeCompare(b.domain)
  })
}

function DomainVisual({ icon, color, fallbackIcon, catalogId, size }: {
  icon: Pick<DomainSummary, 'iconAtlas' | 'iconX' | 'iconY' | 'iconAnim' | 'hasEffect'>
  color?: string
  fallbackIcon?: Pick<DomainCount, 'iconAtlas' | 'iconX' | 'iconY' | 'iconAnim' | 'hasEffect'>
  catalogId: string
  size: number
}) {
  if (icon.iconAtlas != null) return <ItemSprite icon={icon} catalogId={catalogId} size={size} />
  if (color && /^#[\da-f]{6}$/i.test(color)) {
    return <span className="tile-color-swatch" style={{ backgroundColor: color, width: size - 4, height: size - 4 }} aria-hidden="true" />
  }
  if (fallbackIcon?.iconAtlas != null) return <ItemSprite icon={fallbackIcon} catalogId={catalogId} size={size} />
  return <span className="tile-fallback-glyph" aria-hidden="true">◈</span>
}

const domainListCache = new Map<string, DomainCount[]>()
const MAX_PAGE_CACHE = 48
const domainPageCache = new Map<string, DomainPage>()

function putDomainPage(key: string, data: DomainPage) {
  domainPageCache.delete(key)
  domainPageCache.set(key, data)
  if (domainPageCache.size > MAX_PAGE_CACHE) {
    const oldest = domainPageCache.keys().next().value
    if (oldest !== undefined) domainPageCache.delete(oldest)
  }
}

function DomainBrowser({ requestedDomain }: { requestedDomain?: string }) {
  const { catalogId, lang, query, updateQuery, invertWheel } = useCatalog()
  const t = useText()
  const cachedDomains = domainListCache.get(catalogId)
  const domainsResult = useResource(
    cachedDomains ? null : ['domains'],
    async signal => {
      const data = await api.domains(signal)
      if (catalogId && data.domains.length) domainListCache.set(catalogId, data.domains)
      return data
    },
    catalogId,
  )
  const rawDomains = cachedDomains ?? domainsResult.data?.domains ?? []
  const domains = sortDomainCounts(rawDomains)

  const storedDomain = readStorage<string>('lastDomain', 'structures') || 'structures'
  const activeDomain = requestedDomain
    || (domains.length
      ? (domains.some(d => d.domain === storedDomain) ? storedDomain
        : domains.some(d => d.domain === 'structures') ? 'structures' : domains[0].domain)
      : storedDomain)
  const activeDomainInfo = domains.find(d => d.domain === activeDomain)

  useEffect(() => {
    if (activeDomain) writeStorage('lastDomain', activeDomain)
  }, [activeDomain])

  const page = pageNumber(query.get('page'))
  const item = query.get('item') ?? ''
  const raw = query.get('q') ?? ''
  const q = useDebounced(raw.trim())
  const waiting = q !== raw.trim()
  const changePage = (next: number) => updateQuery({ page: next === 1 ? null : next })

  const totalPagesRef = useRef(1)
  const { stageRef, cols, pageSize, layoutReady } = usePagedTileGrid(totalPagesRef.current, page, changePage, invertWheel)
  const cacheKey = `${catalogId}|${activeDomain}|${q}|${item}|${page}|${pageSize}|${lang}`
  const cachedPage = layoutReady && activeDomain && !waiting ? domainPageCache.get(cacheKey) : undefined
  const recordsResult = useResource(
    !cachedPage && layoutReady && activeDomain && !waiting ? ['domain', activeDomain, q, item, page, pageSize, lang] : null,
    async signal => {
      const data = await api.domain(activeDomain, { page, limit: pageSize, lang, item, q }, signal)
      if (catalogId) putDomainPage(cacheKey, data)
      return data
    },
    catalogId,
    ['domain-browser'],
  )
  const linkedFilter = useResource(item ? ['item', item, lang] : null, signal => api.item(item, lang, signal), catalogId)
  const recordData = cachedPage ?? recordsResult.data ?? recordsResult.previousData
  const totalPages = recordData ? lastPage(recordData) : 1
  totalPagesRef.current = totalPages

  // Warm adjacent page silently so mouse-wheel paging feels instant.
  useEffect(() => {
    if (!catalogId || !layoutReady || !activeDomain || waiting || !recordData || totalPages <= 1) return
    const nextPage = page < totalPages ? page + 1 : 1
    const nextKey = `${catalogId}|${activeDomain}|${q}|${item}|${nextPage}|${pageSize}|${lang}`
    if (domainPageCache.has(nextKey)) return
    const controller = new AbortController()
    void api.domain(activeDomain, { page: nextPage, limit: pageSize, lang, item, q }, controller.signal)
      .then(data => { if (!controller.signal.aborted) putDomainPage(nextKey, data) })
      .catch(() => { /* Best-effort prefetch. */ })
    return () => controller.abort()
  }, [catalogId, layoutReady, activeDomain, waiting, recordData, page, totalPages, pageSize, lang, item, q])

  const loadingWall = !cachedPage && recordsResult.loading

  return <div className="paged-index-page">
    <QueryState result={cachedDomains ? { loading: false, retry: domainsResult.retry } : domainsResult}
      empty={!cachedDomains && domainsResult.data?.domains.length === 0 ? t('noDomains') : undefined}>
      {domains.length > 0 && <nav className="mini-dom-bar" aria-label={t('domains')}>
        {domains.map(entry => {
          const active = entry.domain === activeDomain
          const full = domainName(t, entry.domain)
          return (
            <Link to={domainPath(entry.domain)} key={entry.domain}
              className={`mini-dom-tile${active ? ' selected' : ''}`}
              aria-current={active ? 'page' : undefined}
              title={`${full} · ${entry.count.toLocaleString()}`}>
              <DomainVisual icon={entry} color={entry.color} catalogId={catalogId} size={22} />
              <span className="m-lbl">{shortDomainName(t, entry.domain)}</span>
              <span className="m-cnt">{formatCompactCount(entry.count)}</span>
            </Link>
          )
        })}
      </nav>}
    </QueryState>

    {activeDomain && <>
      <div className="idx-bar">
        <input type="search" className="idx-search-input" aria-label={t('filterRecords')}
          placeholder={t('filterDomainRecords', { domain: domainName(t, activeDomain) })}
          value={raw} onChange={event => updateQuery({ q: event.target.value, page: null }, true)} />
        {item && <button type="button" className="nei-button mini"
          onClick={() => updateQuery({ item: null, page: null })}>
          {t('linkedFilter', { item: linkedFilter.data?.plainName ?? item })} ×
        </button>}
        <span className="idx-count" role="status">
          {domainName(t, activeDomain)}
          {recordData ? ` · ${t('entries', { count: recordData.total.toLocaleString() })}` : ''}
        </span>
        {recordData && totalPages > 1 && <Pager data={recordData} compact onPage={changePage} />}
      </div>

      <div className="tile-wall-stage" ref={stageRef}>
        <QueryState result={{ ...recordsResult, loading: loadingWall && !recordData }}
          empty={waiting && !recordData ? t('searching') : undefined}>
          {recordData && (recordData.records.length > 0 ? <div
            className={`tile-wall paged-wall${loadingWall ? ' is-loading' : ''}`}
            style={{ '--tile-cols': cols } as CSSProperties}>
            {recordData.records.map(record => (
              <Link to={domainPath(activeDomain, record.id)} key={record.id} className="block-tile" title={record.plainName}>
                <span className="tile-pedestal">
                  <DomainVisual icon={record} color={record.color} fallbackIcon={activeDomainInfo} catalogId={catalogId} size={32} />
                </span>
                <span className="tile-title"><McText text={record.name} /></span>
              </Link>
            ))}
          </div> : <p className="panel-message">{t('noRecords')}</p>)}
        </QueryState>
      </div>

      {recordData && recordData.records.length > 0 && <footer className="paged-index-foot">
        <span>{t('wheelPageHint')}</span>
        {totalPages > 1 && <Pager data={recordData} compact onPage={changePage} />}
      </footer>}
    </>}
  </div>
}

export function DomainIndex() {
  return <DomainBrowser />
}

export function DomainList({ domain }: { domain?: string }) {
  return <DomainBrowser requestedDomain={domain} />
}

export function DomainRecord({ domain, id }: { domain: string; id: string }) {
  const { catalogId, lang } = useCatalog()
  const t = useText()
  const result = useResource(['domain record', domain, id, lang], signal => api.domainRecord(domain, id, lang, signal), catalogId)
  const record = result.data
  const View = Object.hasOwn(views, domain) ? views[domain as keyof typeof views] : undefined
  return <>
    <BreadcrumbBar backTo={domainPath(domain)} backLabel={domainName(t, domain)}
      crumbs={[{ label: t('domains'), to: '/domains' }, { label: domainName(t, domain), to: domainPath(domain) },
        { label: record?.plainName ?? id }]} />
    <PanelTitle section={domainName(t, domain)}>
      {record?.iconAtlas != null && <ItemSprite icon={record} catalogId={catalogId} size={32} />}
      <McText text={record?.name ?? id} />
    </PanelTitle>
    <QueryState result={result}>{record && <>
      <div className="item-lore">{record.tooltip?.map((line, i) => <div key={i}><McText text={line} /></div>)}</div>
      {View && <View record={record} key={`${catalogId}:${domain}:${id}`} />}
      {record.domain !== 'structures' && record.domain !== 'tconstruct_materials' &&
        <RefList title="linkedItems" entities={record.entities} refs={record.linkedItems} />}
    </>}</QueryState>
  </>
}
