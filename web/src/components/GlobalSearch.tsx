import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../api/client'
import { domainName } from '../i18n'
import { categoryPath, domainPath, itemPath } from '../routes'
import { useCatalog, useDebounced, useResource, useText } from '../state'
import { ItemSprite } from './ItemSprite'
import { McText } from './McText'
import { CategoryLabel, Link, QueryState } from './Ui'

function ResultGroup({ title, total, children }: { title: string; total: number; children: ReactNode }) {
  const t = useText()
  return (
    <section className="search-group">
      <h3>{title} <span>{total.toLocaleString()}</span></h3>
      {total ? <div className="entry-list">{children}</div> : <p className="muted">{t('noMatches')}</p>}
    </section>
  )
}

export function GlobalSearch() {
  const { catalogId, lang, searchOpen, setSearchOpen } = useCatalog()
  const t = useText()
  const [text, setText] = useState('')
  const q = useDebounced(text.trim(), 180)
  const pending = q !== text.trim()
  const result = useResource(searchOpen && q && !pending ? ['search', q, lang] : null, signal => api.search(q, lang, signal), catalogId)
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const modal = dialog.current
    if (!modal) return
    if (searchOpen && !modal.open) { modal.showModal(); field.current?.focus(); field.current?.select() }
    else if (!searchOpen && modal.open) modal.close()
  }, [searchOpen])
  const close = () => setSearchOpen(false)
  const data = result.data
  return (
    <dialog ref={dialog} className="nei-panel search-dialog" aria-labelledby="search-title"
      onCancel={event => { event.preventDefault(); close() }}
      onClick={event => { if (event.target === event.currentTarget) close() }}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Enter') return
        const links = Array.from(dialog.current?.querySelectorAll<HTMLAnchorElement>('.search-group a') ?? [])
        if (!links.length) return
        if (event.key === 'Enter') {
          if (event.target === field.current) { event.preventDefault(); links[0].click() }
          return
        }
        if (event.target !== field.current && !links.includes(event.target as HTMLAnchorElement)) return
        event.preventDefault()
        const index = links.indexOf(event.target as HTMLAnchorElement)
        if (index === 0 && event.key === 'ArrowUp') field.current?.focus()
        else links[Math.max(0, Math.min(links.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))].focus()
      }}>
      <div className="search-body">
        <div className="browser-heading"><h2 id="search-title">{t('catalogSearch')}</h2><button className="nei-button mini" aria-label={t('close')} onClick={close}>Esc</button></div>
        <input ref={field} type="search" value={text} autoComplete="off" aria-label={t('catalogSearch')}
          placeholder={t('searchPlaceholder')} onChange={event => setText(event.target.value)} />
        <QueryState result={result} empty={!catalogId ? t('waiting') : !text.trim() ? t('searchHint')
          : pending ? t('searching') : undefined}>
          {data && <div className="search-results">
            {(['items', 'fluids'] as const).map(group => <ResultGroup key={group} title={t(group)} total={data[group].total}>
              {data[group].items.map(item => <Link to={itemPath(item.id)} className="entry" key={item.id} onClick={close}>
                <ItemSprite icon={item} catalogId={catalogId} kind={item.kind} size={20} />
                <span className="entry-name"><McText text={item.name} /></span><small>{item.modId}</small>
              </Link>)}
            </ResultGroup>)}
            <ResultGroup title={t('categories')} total={data.categories.total}>
              {data.categories.categories.map(category => <Link key={category.id} to={categoryPath(category.id)} className="entry" onClick={close}>
                <CategoryLabel category={category} />
              </Link>)}
            </ResultGroup>
            <ResultGroup title={t('domains')} total={data.domains.total}>
              {data.domains.records.map(record => <Link to={domainPath(record.domain, record.id)} className="entry" key={`${record.domain}:${record.id}`} onClick={close}>
                <span className="entry-name"><McText text={record.name} /></span><small>{domainName(t, record.domain)}</small>
              </Link>)}
            </ResultGroup>
          </div>}
        </QueryState>
      </div>
    </dialog>
  )
}
