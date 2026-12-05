import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react'
import { api, pollCatalog } from './api/client'
import { GlobalSearch } from './components/GlobalSearch'
import { ItemBrowser } from './components/ItemBrowser'
import { ItemSlot } from './components/ItemSlot'
import { McTooltip } from './components/McTooltip'
import { quickLinks, SidebarLeft } from './components/SidebarLeft'
import { Link, PanelTitle } from './components/Ui'
import { CatalogProvider, readStorage, useCatalog, useLocaleControl, useResource, useText, writeStorage } from './state'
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

function Overview() {
  const { meta, setSearchOpen } = useCatalog()
  const t = useText()
  const stats = meta ? [
    ['items', meta.counts.items], ['fluids', meta.counts.fluids],
    ['recipes', meta.counts.recipes], ['categories', meta.counts.categories],
  ] as const : []
  return <>
    <PanelTitle section="NOT ENOUGH ITEMS">{t('inventory')}</PanelTitle>
    <div className="inventory-intro">
      <div className="crafting-grid inventory-grid" aria-hidden="true">{Array.from({ length: 9 }, (_, i) => <ItemSlot key={i} />)}</div>
      <div>
        <h2>{t('itemCatalog')}</h2>
        <p>{t('inventoryHint')}</p>
        <button className="nei-button" onClick={() => setSearchOpen(true)}>{t('catalogSearch')} <kbd>Ctrl+K</kbd></button>
      </div>
    </div>
    {stats.length > 0 && <dl className="inventory-counts">{stats.map(([label, count]) => (
      <div key={label}><dt>{t(label)}</dt><dd>{count.toLocaleString()}</dd></div>
    ))}</dl>}
    <h2 className="index-heading">{t('catalogIndex')}</h2>
    <div className="entry-list overview-links">{quickLinks.slice(1).map(([to, label, icon]) => (
      <Link to={to} key={to} className="entry"><span aria-hidden="true">{icon}</span><span className="entry-name">{t(label)}</span><span aria-hidden="true">›</span></Link>
    ))}</div>
    <div className="shortcut-strip">
      <span><kbd>/</kbd> {t('filterItems')}</span><span><kbd>P</kbd> {t('planner')}</span><span><kbd>Backspace</kbd> {t('back')}</span>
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
  const { lang, query, route, searchOpen, setSearchOpen, setSlot, animations, setAnimations } = useCatalog()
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
    window.addEventListener('keydown', listener, true)
    return () => window.removeEventListener('keydown', listener, true)
  }, [])
  useEffect(() => { window.scrollTo({ top: 0, behavior: 'instant' }) }, [path])
  return <>
    <header className="topbar" inert={!!drawer}>
      <Link className="wordmark" to="/" aria-label={`NeoNEI · ${t('inventory')}`}><span className="brand-icon" aria-hidden="true">▦</span><span>Neo<span>NEI</span></span></Link>
      <span className="edition">{t('edition')}</span>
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
    <div className="workspace">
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
