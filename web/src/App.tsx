import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react'
import { api, pollCatalog } from './api/client'
import { GlobalSearch } from './components/GlobalSearch'
import { ItemBrowser } from './components/ItemBrowser'
import { ItemSlot } from './components/ItemSlot'
import { McTooltip } from './components/McTooltip'
import { PrimaryNav, SidebarLeft } from './components/SidebarLeft'
import { Link, PanelTitle } from './components/Ui'
import { domainPath, withQuery } from './routes'
import { CatalogProvider, readStorage, toItemSummary, useCatalog, useLocaleControl, useResource, useText, writeStorage } from './state'
import { CategoryIndex, CategoryView } from './views/CategoryView'
import { ItemDetail } from './views/ItemDetail'
import { OreGroupIndex, OreGroupView } from './views/OreGroupView'
import { DomainIndex, DomainList, DomainRecord } from './views/DomainsView'
import { PlannerView } from './views/PlannerView'

type DrawerId = 'navigation-drawer' | 'items-drawer'
type DrawerState = { id: DrawerId; path: string; focusSearch?: boolean } | null
const narrowScreen = '(max-width: 820px)'
const isNarrowScreen = () => window.matchMedia(narrowScreen).matches
function subscribeToNarrowScreen(callback: () => void) {
  const media = window.matchMedia(narrowScreen)
  media.addEventListener('change', callback)
  return () => media.removeEventListener('change', callback)
}

export function updateWorkbenchDrawer(current: DrawerState, { path, narrow, toggle, focusSearch }: {
  path: string; narrow: boolean; toggle?: DrawerId; focusSearch?: boolean
}): DrawerState {
  if (!narrow) return null
  const active = current?.path === path ? current : null
  return toggle ? (active?.id === toggle ? null : { id: toggle, path, focusSearch }) : active
}

const homeDomains = ['structures', 'gt_oreveins', 'gt_materials', 'gt_circuits', 'tc4_research', 'tconstruct_materials', 'mobs_drops'] as const

function Overview() {
  const { catalogId, meta, query, recent, bookmarks, setSearchOpen } = useCatalog()
  const t = useText()
  const stats = [
    ['items', '/categories'], ['fluids', withQuery('/', { kind: 'fluid', lang: query.get('lang') })],
    ['recipes', '/categories'], ['domains', '/domains'],
  ] as const
  const resume = (recent.length ? recent : bookmarks).slice(0, 16)
  return <>
    <header className="workbench-heading">
      <h1>{t('workbenchHome')}</h1>
      <button className="nei-button" onClick={() => setSearchOpen(true)}>{t('catalogSearch')} <kbd>Ctrl+K</kbd></button>
    </header>
    <div className="workbench-stats">{stats.map(([label, to]) => (
      <Link key={label} to={to} preserve={label !== 'fluids'} className="nei-button">
        <span>{t(label === 'domains' ? 'navDomains' : label)}</span><strong>{meta?.counts[label].toLocaleString() ?? '—'}</strong>
      </Link>
    ))}</div>
    <div className="workbench-resume">
      <section>
        <h2>{t('continueReading')}</h2>
        <div className="browser-slots resume-slots">{resume.length
          ? resume.map(item => <ItemSlot key={item.id} stacks={[{ item: toItemSummary(item, catalogId) }]} />)
          : <p>{t('resumeHint')}</p>}</div>
      </section>
      <section>
        <h2>{t('quickDomains')}</h2>
        <div className="workbench-domains">
          {homeDomains.map(domain => <Link key={domain} to={domainPath(domain)} className="nei-button mini">{t(domain)}</Link>)}
          <Link to="/plan" className="nei-button mini">▨ {t('planner')}</Link>
        </div>
      </section>
    </div>
    <div className="shortcut-strip">
      <span><kbd>/</kbd> {t('filterItems')}</span><span><kbd>P</kbd> {t('planner')}</span><span><kbd>Backspace</kbd> {t('back')}</span>
      <span><kbd>R</kbd> {t('recipes')} · <kbd>U</kbd> {t('uses')} · <kbd>A</kbd> {t('bookmark')}</span>
    </div>
  </>
}

function CenterView() {
  const { route, catalogId } = useCatalog()
  const t = useText()
  switch (route.name) {
    case 'home': return <Overview />
    case 'missing': return <><PanelTitle>{t('unknownPage')}</PanelTitle><Link className="nei-button" to="/">{t('backInventory')}</Link></>
    case 'plan': return <PlannerView key={catalogId} />
  }
  if (!catalogId) return <p className="panel-message" role="status">{t('waiting')}</p>
  switch (route.name) {
    case 'item': return <ItemDetail id={route.id} />
    case 'categories': return <CategoryIndex />
    case 'category': return <CategoryView id={route.id} />
    case 'ores': case 'groups': return <OreGroupIndex mode={route.name} />
    case 'ore': return <OreGroupView mode="ores" id={route.ore} />
    case 'group': return <OreGroupView mode="groups" id={route.groupKey} />
    case 'domains': return <DomainIndex />
    case 'domain': return <DomainList domain={route.domain} />
    case 'domainRecord': return <DomainRecord domain={route.domain} id={route.id} />
  }
}

function Workbench({ dark, setDark, catalogId, offline, ready, metaError, retryMeta }: {
  dark: boolean; setDark: (dark: boolean) => void; catalogId: string; offline: boolean; ready: boolean
  metaError?: string; retryMeta?: () => void
}) {
  const { lang, query, route, searchOpen, setSearchOpen, setSlot, animations, setAnimations, leftCollapsed } = useCatalog()
  const t = useText()
  const { setLang, locales } = useLocaleControl()
  const status = offline ? t(catalogId ? 'connectionLost' : 'unavailable')
    : !ready ? t('connecting') : t('catalog', { id: catalogId })
  const error = offline ? t('retrying') : metaError
  const path = location.pathname
  const drawerPath = route.name === 'item' ? `${path}?${query.get('direction') ?? ''}` : path
  const narrow = useSyncExternalStore(subscribeToNarrowScreen, isNarrowScreen, () => false)
  const [openDrawer, setOpenDrawer] = useState<DrawerState>(null)
  const drawerContext = { path: drawerPath, narrow: narrow && !searchOpen }
  const drawer = updateWorkbenchDrawer(openDrawer, drawerContext)
  const toggleDrawer = (toggle: DrawerId, focusSearch = false) =>
    setOpenDrawer(current => updateWorkbenchDrawer(current, { ...drawerContext, toggle, focusSearch }))
  const closeDrawer = () => { setOpenDrawer(null); setSlot(null) }
  useEffect(() => {
    if (drawer !== openDrawer) setOpenDrawer(drawer)
  }, [drawer, openDrawer])
  useEffect(() => {
    if (!drawer) return
    const panel = document.getElementById(drawer.id)
    panel?.querySelector<HTMLElement>(drawer.focusSearch ? '#item-browser-query' : '.drawer-close')?.focus()
    return () => {
      const focused = document.activeElement
      if (focused === document.body || panel?.contains(focused)) {
        document.querySelector<HTMLElement>(`[aria-controls="${drawer.id}"]`)?.focus()
      }
    }
  }, [drawer])
  const onWorkbenchKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || searchOpen) return
    if (event.key === 'Escape' && drawer) {
      event.preventDefault()
      closeDrawer()
      return
    }
    if (event.key !== '/' || event.repeat || event.ctrlKey || event.altKey || event.metaKey
      || (event.target instanceof Element && event.target.closest('input, select, textarea, dialog, [contenteditable]:not([contenteditable="false"])'))) return
    event.preventDefault()
    if (narrow && drawer?.id !== 'items-drawer') toggleDrawer('items-drawer', true)
    else document.getElementById('item-browser-query')?.focus()
  })
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onWorkbenchKey(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])
  useEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }) }, [path])
  return <>
    <header className="topbar" inert={!!drawer}>
      <Link className="wordmark" to="/" aria-label={`NeoNEI · ${t('inventory')}`}><span className="brand-icon" aria-hidden="true">▦</span><span>Neo<span>NEI</span></span></Link>
      <PrimaryNav />
      <div className="top-controls">
        {([['navigation-drawer', 'menuDrawer'], ['items-drawer', 'itemsDrawer']] as const).map(([id, label]) => (
          <button key={id} className="nei-button drawer-toggle" aria-controls={id} aria-expanded={drawer?.id === id}
            onClick={() => toggleDrawer(id)}>{t(label)}</button>
        ))}
        <button className="nei-button top-search" onClick={() => setSearchOpen(true)}>{t('search')} <kbd>Ctrl+K</kbd></button>
        <div className="locale-toggle" role="group" aria-label={t('language')}>
          {([['zh_CN', '中文'], ['en_US', 'EN']] as const).map(([locale, label]) => <button key={locale}
            className={`nei-button${lang === locale ? ' selected' : ''}`} aria-label={locale} aria-pressed={lang === locale}
            disabled={!locales.includes(locale)} onClick={() => setLang(locale)}>{label}</button>)}
        </div>
        <button className="nei-button theme-button" aria-pressed={dark} onClick={() => setDark(!dark)}>
          <span aria-hidden="true">{dark ? '☀' : '◒'}</span> {t(dark ? 'dark' : 'classic')}
        </button>
        <button className={`nei-button${animations ? ' selected' : ''}`} aria-pressed={animations}
          title={t('toggleAnimations')} onClick={() => setAnimations(!animations)}>{t(animations ? 'animationsOn' : 'animationsOff')}</button>
      </div>
    </header>
    <div className="workspace" data-left-collapsed={leftCollapsed}>
      <SidebarLeft drawerOpen={drawer?.id === 'navigation-drawer'} onDrawerClose={closeDrawer} />
      <main className="nei-panel center-panel" id="catalog-view" inert={!!drawer}><CenterView /></main>
      <ItemBrowser drawerOpen={drawer?.id === 'items-drawer'} onDrawerClose={closeDrawer} />
    </div>
    {drawer && <div className="drawer-backdrop" aria-hidden="true" onClick={closeDrawer} />}
    <footer className="status-bar" title={error} inert={!!drawer}>
      <span className={`status-lamp${error ? ' offline' : ''}`} aria-hidden="true" />
      <span role="status">{status}{error ? ` · ${error}` : ''}</span>
      {retryMeta && <button className="nei-button mini" onClick={retryMeta}>{t('retryMeta')}</button>}
    </footer>
    <GlobalSearch />
    <McTooltip />
  </>
}

export default function App() {
  const [dark, setDark] = useState(() => readStorage<boolean>('dark', false))
  const [catalogId, setCatalogId] = useState('')
  const [offline, setOffline] = useState(false)
  const meta = useResource(['meta'], api.meta, catalogId)
  useEffect(() => {
    const controller = new AbortController()
    pollCatalog(health => { setCatalogId(health.catalogId); setOffline(false) }, () => setOffline(true), controller.signal)
    return () => controller.abort()
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'classic'
    writeStorage('dark', dark)
  }, [dark])
  const ready = !!(meta.data || meta.error)
  return <CatalogProvider catalogId={ready ? catalogId : ''} meta={meta.data}>
    <Workbench dark={dark} setDark={setDark} catalogId={catalogId} offline={offline} ready={ready} metaError={meta.error?.message}
      retryMeta={meta.error ? meta.retry : undefined} />
  </CatalogProvider>
}
