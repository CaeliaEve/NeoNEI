import { useEffect, useId, type ReactNode } from 'react'
import type { TextKey } from '../i18n'
import type { Route } from '../routes'
import { itemPath } from '../routes'
import { toItemSummary, useCatalog, useText, type SavedItem } from '../state'
import { ItemSlot } from './ItemSlot'
import { ItemSprite } from './ItemSprite'
import { McText } from './McText'
import { GearIcon } from './SettingsDialog'
import { Link } from './Ui'

const quickLinks: [to: string, label: TextKey, shortLabel: TextKey, routes: Route['name'][], icon: ReactNode][] = [
  ['/categories', 'categories', 'navCategories', ['categories', 'category'], <>
    <path fill="#302018" d="M1 2h14v13H1z" />
    <path fill="#b18049" d="M2 3h12v11H2z" />
    <path fill="#e5ba7e" d="M2 3h12v1H2zm0 0h1v11H2z" />
    <path fill="#774535" d="M4 5h8v1H4zm0 3h8v1H4zm0 3h8v1H4zM6 5h1v7H6zm3 0h1v7H9z" />
  </>],
  ['/ores', 'ores', 'navOres', ['ores', 'ore'], <>
    <path fill="#29262c" d="M3 2h10v2h2v9h-2v2H3v-2H1V4h2z" />
    <path fill="#777583" d="M3 4h10v9H3z" />
    <path fill="#a5a0ae" d="M3 4h10v1H3zm0 1h1v8H3z" />
    <path fill="#f0c768" d="M5 6h2v2H5zm4 1h3v2H9zm-3 3h3v2H6z" />
  </>],
  ['/groups', 'groups', 'navGroups', ['groups', 'group'], <>
    <path fill="#27222c" d="M2 2h6v3h6v9H5v-3H2z" />
    <path fill="#d1a86a" d="M3 3h4v7H3z" />
    <path fill="#80629b" d="M6 6h7v7H6z" />
    <path fill="#cea9ed" d="M6 6h7v1H6zm0 1h1v6H6zm2 2h3v2H8z" />
  </>],
  ['/domains', 'domains', 'navDomains', ['domains', 'domain', 'domainRecord'], <>
    <path fill="#26231c" d="M1 3h6v1h2V3h6v10H9v1H7v-1H1z" />
    <path fill="#ead7a1" d="M2 4h5v1h1v8H7v-1H2zm7 1h1V4h4v8H9z" />
    <path fill="#a47556" d="M3 6h3v1H3zm0 3h3v1H3zm7-3h3v1h-3zm0 3h3v1h-3z" />
  </>],
  ['/plan', 'planner', 'navPlanner', ['plan'], <>
    <path fill="#202535" d="M2 2h12v13H2z" />
    <path fill="#3a6588" d="M3 3h10v11H3z" />
    <path fill="#8ec3d9" d="M3 3h10v1H3zM7 5h2v2H7zm0 2h1v3H7zM5 9h6v1H5zm0 2h2v2H5zm5 0h2v2h-2z" />
  </>],
]

export function PrimaryNav({ drawer = false, onNavigate }: { drawer?: boolean; onNavigate?: () => void }) {
  const { route } = useCatalog()
  const t = useText()
  return <nav className={drawer ? 'drawer-nav' : 'creative-tabs'} aria-label={t('navigation')}>
    {quickLinks.map(([to, label, shortLabel, routes, icon]) => {
      const active = routes.includes(route.name)
      return <Link key={to} to={to} aria-current={active ? 'page' : undefined} title={t(label)}
        aria-label={t(drawer ? label : shortLabel)}
        onClick={onNavigate && (event => {
          if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) onNavigate()
        })}
        className={drawer ? `nei-button nav-button${active ? ' selected' : ''}` : 'creative-tab'}>
        <svg className="nav-icon" viewBox="0 0 16 16" aria-hidden="true">{icon}</svg>
        <span>{t(drawer ? label : shortLabel)}</span>
      </Link>
    })}
  </nav>
}

function RecentItem({ saved }: { saved: SavedItem }) {
  const { catalogId, navigate, setSlot } = useCatalog()
  const owner = useId()
  const item = toItemSummary(saved, catalogId)
  useEffect(() => () => setSlot(active => active?.owner === owner ? null : active), [setSlot, owner])
  const hide = () => setSlot(active => active?.owner === owner ? null : active)
  const show = (x: number, y: number) => setSlot({ owner, item, notes: [], x, y, canOpen: true })
  return <li>
    <Link to={itemPath(item.id, 'produce')} className="recent-item" onClick={hide}
      onContextMenu={event => { event.preventDefault(); hide(); navigate(itemPath(item.id, 'use')) }}
      onMouseEnter={event => show(event.clientX, event.clientY)} onMouseLeave={hide}
      onFocus={event => {
        const rect = event.currentTarget.getBoundingClientRect()
        show(rect.right, rect.bottom)
      }} onBlur={hide}>
      <ItemSprite icon={item} catalogId={catalogId} size={20} kind={item.kind} />
      <span><McText text={item.name} /></span>
    </Link>
  </li>
}

export function SidebarLeft({ drawerOpen, onDrawerClose }: { drawerOpen?: boolean; onDrawerClose?: () => void }) {
  const {
    catalogId, bookmarks, recent, clearRecent, back, canBack, forward, canForward,
    leftCollapsed, setLeftCollapsed, setSettingsOpen, setSlot,
  } = useCatalog()
  const t = useText()
  const collapsed = leftCollapsed && !drawerOpen
  const openSettings = () => {
    setSlot(null)
    onDrawerClose?.()
    setSettingsOpen(true)
  }
  return (
    <aside id="navigation-drawer" className="nei-panel sidebar" aria-label={t(drawerOpen ? 'menu' : 'bookmarkShelf')}
      data-drawer-open={drawerOpen || undefined} role={drawerOpen ? 'dialog' : undefined} aria-modal={drawerOpen || undefined}>
      <div className="sidebar-brand-row">
        <Link className="wordmark sidebar-brand" to="/" aria-label={`NeoNEI · ${t('inventory')}`} title={`NeoNEI · ${t('inventory')}`}
          onClick={drawerOpen ? onDrawerClose : undefined}>
          <span className="brand-icon" aria-hidden="true">▦</span>
          {!collapsed && <span>Neo<span>NEI</span></span>}
        </Link>
        {drawerOpen ? <button type="button" className="nei-button mini drawer-close" aria-label={t('close')} onClick={onDrawerClose}>×</button>
          : <button type="button" className="nei-button mini sidebar-collapse" aria-expanded={!leftCollapsed} title={t('toggleSidebar')}
            aria-label={t('toggleSidebar')} onClick={() => setLeftCollapsed(!leftCollapsed)}>◧</button>}
      </div>
      {!collapsed && <div className="sidebar-actions">
        <button type="button" className="nei-button mini history-back" disabled={!canBack} onClick={back}>‹ {t('back')}</button>
        <button type="button" className="nei-button mini" disabled={!canForward} title={t('forward')} aria-label={t('forward')} onClick={forward}>›</button>
      </div>}
      {collapsed ? <>
        <span className="shelf-count" aria-label={`${t('bookmarks')}: ${bookmarks.length}`}>★{bookmarks.length}</span>
        {bookmarks.length > 0 && <div className="browser-slots bookmark-grid">
          {bookmarks.slice(0, 8).map(item => <ItemSlot key={item.id} size={24} stacks={[{ item: toItemSummary(item, catalogId) }]} />)}
        </div>}
      </> : <>
        {drawerOpen && <PrimaryNav drawer onNavigate={onDrawerClose} />}
        <section className="sidebar-section bookmark-section">
          <h2><span>{t('bookmarks')} <kbd>A</kbd></span><span className="shelf-count">{bookmarks.length}</span></h2>
          {bookmarks.length > 0 ? <div className="browser-slots bookmark-grid">
            {bookmarks.map(item => <ItemSlot key={item.id} size={32} stacks={[{ item: toItemSummary(item, catalogId) }]} />)}
          </div> : <p>{t('addBookmarkHint')}</p>}
        </section>
        <section className="sidebar-section recent-section">
          <h2>{t('history')}{recent.length > 0 &&
            <button type="button" className="nei-button mini" onClick={clearRecent}>{t('clearHistory')}</button>}</h2>
          {recent.length > 0 ? <ul className="saved-list">{recent.map(item => <RecentItem key={item.id} saved={item} />)}</ul>
            : <p>{t('noHistory')}</p>}
        </section>
      </>}
      <div className="sidebar-footer">
        <button type="button" className="nei-button mini sidebar-options" aria-haspopup="dialog" aria-controls="nei-settings"
          title={`${t('neiOptions')} (,)`} aria-label={t('neiOptions')} onClick={openSettings}>
          <GearIcon />
          {!collapsed && <span>{t('neiOptions')}</span>}
        </button>
      </div>
    </aside>
  )
}
