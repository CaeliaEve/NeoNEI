import { itemPath } from '../routes'
import { useCatalog, useText, type SavedItem } from '../state'
import { McText } from './McText'
import { Link } from './Ui'

export const quickLinks = [
  ['/', 'inventory', '▦'], ['/categories', 'categories', '▤'], ['/ores', 'ores', '◆'],
  ['/groups', 'groups', '▧'], ['/domains', 'domains', '▣'], ['/plan', 'planner', '▨'],
] as const

function ItemLinks({ items, remove }: { items: SavedItem[]; remove?: (item: SavedItem) => void }) {
  const t = useText()
  return <ul className="saved-list">{items.map(item => (
    <li key={item.id}>
      <Link to={itemPath(item.id)} title={item.plainName}><McText text={item.name} /></Link>
      {remove && <button className="nei-button mini" aria-label={t('removeBookmark', { name: item.plainName })} onClick={() => remove(item)}>×</button>}
    </li>
  ))}</ul>
}

export function SidebarLeft({ drawerOpen, onDrawerClose }: { drawerOpen?: boolean; onDrawerClose?: () => void }) {
  const { bookmarks, recent, toggleBookmark, back, canBack, route } = useCatalog()
  const t = useText()
  return (
    <aside id="navigation-drawer" className="nei-panel sidebar" aria-label={t('navigation')}
      data-drawer-open={drawerOpen || undefined} role={drawerOpen ? 'dialog' : undefined} aria-modal={drawerOpen || undefined}>
      {drawerOpen && <button className="nei-button mini drawer-close" aria-label={t('close')} onClick={onDrawerClose}>×</button>}
      <nav aria-label={t('quickLinks')}>
        <h2>{t('neiOptions')}</h2>
        {quickLinks.map(([to, label, icon]) => {
          const active = to === '/' ? route.name === 'home'
            : location.pathname === to || location.pathname.startsWith(`${to}/`)
              || to === '/categories' && route.name === 'category'
          return <Link key={to} to={to} className={`nei-button nav-button${active ? ' selected' : ''}`}
            aria-current={active ? 'page' : undefined}><span aria-hidden="true">{icon}</span>{t(label)}</Link>
        })}
      </nav>
      <section className="sidebar-section">
        <h2>{t('bookmarks')} <kbd>A</kbd></h2>
        {bookmarks.length > 0 ? <ItemLinks items={bookmarks} remove={toggleBookmark} /> : <p>{t('addBookmarkHint')}</p>}
      </section>
      <section className="sidebar-section">
        <h2>{t('history')}</h2>
        <button className="nei-button history-back" disabled={!canBack} onClick={back}>‹ {t('back')}</button>
        {recent.length > 0 ? <ItemLinks items={recent} /> : <p>{t('noHistory')}</p>}
      </section>
    </aside>
  )
}
