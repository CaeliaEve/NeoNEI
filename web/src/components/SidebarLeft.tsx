import { useEffect, useId } from 'react'
import { itemPath } from '../routes'
import { toItemSummary, useCatalog, useText, type SavedItem } from '../state'
import { ItemSlot } from './ItemSlot'
import { ItemSprite } from './ItemSprite'
import { McText } from './McText'
import { Link } from './Ui'

const quickLinks = [
  ['/', 'inventory', '▦', 'inventory'], ['/categories', 'categories', '▤', 'navCategories'],
  ['/ores', 'ores', '◆', 'navOres'], ['/groups', 'groups', '▧', 'navGroups'],
  ['/domains', 'domains', '▣', 'navDomains'], ['/plan', 'planner', '▨', 'navPlanner'],
] as const

export function PrimaryNav({ drawer = false }: { drawer?: boolean }) {
  const { route } = useCatalog()
  const t = useText()
  return <nav className={drawer ? 'drawer-nav' : 'top-nav'} aria-label={t('quickLinks')}>
    {quickLinks.slice(1).map(([to, label, icon, shortLabel]) => {
      const active = route.name === label
        || label === 'categories' && route.name === 'category'
        || label === 'ores' && route.name === 'ore'
        || label === 'groups' && route.name === 'group'
        || label === 'domains' && (route.name === 'domain' || route.name === 'domainRecord')
        || label === 'planner' && route.name === 'plan'
      return <Link key={to} to={to} aria-current={active ? 'page' : undefined} aria-label={t(label)}
        className={drawer ? `nei-button nav-button${active ? ' selected' : ''}` : 'top-nav-btn'}>
        {drawer && <span aria-hidden="true">{icon}</span>}{t(drawer ? label : shortLabel)}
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
  const { catalogId, bookmarks, recent, clearRecent, back, canBack, forward, canForward, leftCollapsed, setLeftCollapsed } = useCatalog()
  const t = useText()
  const collapsed = leftCollapsed && !drawerOpen
  return (
    <aside id="navigation-drawer" className="nei-panel sidebar" aria-label={t('navigation')}
      data-drawer-open={drawerOpen || undefined} role={drawerOpen ? 'dialog' : undefined} aria-modal={drawerOpen || undefined}>
      <div className="sidebar-actions">
        {!collapsed && <>
          <button className="nei-button mini history-back" disabled={!canBack} onClick={back}>‹ {t('back')}</button>
          <button className="nei-button mini" disabled={!canForward} title={t('forward')} aria-label={t('forward')} onClick={forward}>›</button>
        </>}
        {drawerOpen ? <button className="nei-button mini drawer-close" aria-label={t('close')} onClick={onDrawerClose}>×</button>
          : <button className="nei-button mini sidebar-collapse" aria-expanded={!leftCollapsed} title={t('toggleSidebar')}
            aria-label={t('toggleSidebar')} onClick={() => setLeftCollapsed(!leftCollapsed)}>◧</button>}
      </div>
      {collapsed ? <>
        <span className="shelf-count" aria-label={`${t('bookmarks')}: ${bookmarks.length}`}>★{bookmarks.length}</span>
        {bookmarks.length > 0 && <div className="browser-slots bookmark-grid">
          {bookmarks.slice(0, 8).map(item => <ItemSlot key={item.id} size={24} stacks={[{ item: toItemSummary(item, catalogId) }]} />)}
        </div>}
      </> : <>
        {drawerOpen && <PrimaryNav drawer />}
        <section className="sidebar-section bookmark-section">
          <h2><span>{t('bookmarks')} <kbd>A</kbd></span><span className="shelf-count">{bookmarks.length}</span></h2>
          {bookmarks.length > 0 ? <div className="browser-slots bookmark-grid">
            {bookmarks.map(item => <ItemSlot key={item.id} size={32} stacks={[{ item: toItemSummary(item, catalogId) }]} />)}
          </div> : <p>{t('addBookmarkHint')}</p>}
        </section>
        <section className="sidebar-section recent-section">
          <h2>{t('history')}{recent.length > 0 &&
            <button className="nei-button mini" onClick={clearRecent}>{t('clearHistory')}</button>}</h2>
          {recent.length > 0 ? <ul className="saved-list">{recent.map(item => <RecentItem key={item.id} saved={item} />)}</ul>
            : <p>{t('noHistory')}</p>}
        </section>
      </>}
    </aside>
  )
}
