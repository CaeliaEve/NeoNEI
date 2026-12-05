import type { ComponentType } from 'react'
import { api } from '../api/client'
import { McText } from '../components/McText'
import { BreadcrumbBar, Link, Pager, PanelTitle, QueryState } from '../components/Ui'
import { GtCircuits, GtMaterials, GtOreVeins, GtSmallOres, GtUndergroundFluids } from '../domains/GtDomains'
import { Crops, GeneticsMutations, GeneticsSpecies, MobDrops, TcAspects, TcResearch, TConstructMaterials } from '../domains/MagicBioDomains'
import { StructureView } from '../domains/StructureView'
import { RefList, type DomainProps } from '../domains/parts'
import { domainName, type domainKeys } from '../i18n'
import { domainPath, pageNumber } from '../routes'
import { useCatalog, useDebounced, useResource, useText } from '../state'

const views = {
  gt_materials: GtMaterials, gt_circuits: GtCircuits, gt_oreveins: GtOreVeins, gt_small_ores: GtSmallOres, gt_underground_fluids: GtUndergroundFluids,
  tc4_aspects: TcAspects, tc4_research: TcResearch, tconstruct_materials: TConstructMaterials, genetics_species: GeneticsSpecies, genetics_mutations: GeneticsMutations,
  cropsnh_crops: Crops, mobs_drops: MobDrops, structures: StructureView,
} satisfies Record<(typeof domainKeys)[number], ComponentType<DomainProps>>

export function DomainIndex() {
  const { catalogId } = useCatalog()
  const t = useText()
  const result = useResource(['domains'], api.domains, catalogId)
  return <>
    <PanelTitle section={t('domainCatalog')}>{t('domains')}</PanelTitle>
    <QueryState result={result} empty={result.data?.domains.length === 0 ? t('noDomains') : undefined}>
      <div className="entry-list">{result.data?.domains.map(({ domain, count }) => (
        <Link to={domainPath(domain)} key={domain} className="entry">
          <span className="entry-name">{domainName(t, domain)}</span><span className="entry-count">{count.toLocaleString()}</span>
        </Link>
      ))}</div>
    </QueryState>
  </>
}

export function DomainList({ domain }: { domain: string }) {
  const { catalogId, lang, query, updateQuery } = useCatalog()
  const t = useText()
  const page = pageNumber(query.get('page'))
  const item = query.get('item') ?? ''
  const raw = query.get('q') ?? ''
  const q = useDebounced(raw.trim())
  const waiting = q !== raw.trim()
  const result = useResource(waiting ? null : ['domain', domain, q, item, page, lang],
    signal => api.domain(domain, { page, lang, item, q }, signal), catalogId)
  const filter = useResource(item ? ['item', item, lang] : null, signal => api.item(item, lang, signal), catalogId)
  return <>
    <BreadcrumbBar backTo="/domains" backLabel={t('domains')}
      crumbs={[{ label: t('domains'), to: '/domains' }, { label: domainName(t, domain) }]}
      right={result.data && t('entries', { count: result.data.total.toLocaleString() })} />
    <PanelTitle section={t('domainRecords')}>{domainName(t, domain)}</PanelTitle>
    <label className="index-search">{t('filterRecords')}<input type="search" value={raw}
      onChange={event => updateQuery({ q: event.target.value, page: null }, true)} /></label>
    {item && <div className="item-actions"><span>{t('linkedFilter', { item: filter.data?.plainName ?? item })}</span>
      <button className="nei-button mini" onClick={() => updateQuery({ item: null, page: null })}>{t('clearFilter')}</button>
    </div>}
    <QueryState result={result} empty={waiting ? t('searching') : undefined}>
      <div className="entry-list">{result.data?.records.map(record => (
        <Link to={domainPath(domain, record.id)} key={record.id} className="entry">
          <span className="entry-name"><McText text={record.name} /></span>
        </Link>
      ))}</div>
      {result.data?.records.length === 0 && <p className="panel-message">{t('noRecords')}</p>}
      <Pager data={result.data} onPage={next => updateQuery({ page: next === 1 ? null : next })} />
    </QueryState>
  </>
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
    <PanelTitle section={domainName(t, domain)}><McText text={record?.name ?? id} /></PanelTitle>
    <QueryState result={result}>{record && <>
      <div className="item-lore">{record.tooltip?.map((line, i) => <div key={i}><McText text={line} /></div>)}</div>
      {View && <View record={record} key={`${catalogId}:${domain}:${id}`} />}
      {record.domain !== 'structures' && record.domain !== 'tconstruct_materials' &&
        <RefList title="linkedItems" entities={record.entities} refs={record.linkedItems} />}
    </>}</QueryState>
  </>
}
