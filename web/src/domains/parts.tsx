import type { ReactNode } from 'react'
import { api } from '../api/client'
import type { DomainDetail, Entities } from '../api/types'
import { ItemSlot } from '../components/ItemSlot'
import { McText } from '../components/McText'
import { Link } from '../components/Ui'
import type { TextKey } from '../i18n'
import { number } from '../recipes/parts'
import { domainPath } from '../routes'
import { useCatalog, useResource, useText } from '../state'
import { colorHex, numeric, resolveEntity, string } from './helpers'

export type DomainProps = { record: DomainDetail }

export function DomainSection({ title, children }: { title: TextKey; children: ReactNode }) {
  const t = useText()
  return <section className="domain-section"><h2>{t(title)}</h2>{children}</section>
}

export function Facts({ entries }: { entries: [TextKey, ReactNode][] }) {
  const t = useText()
  const valid = entries.filter(([, value]) => value != null && value !== '' && value !== false)
  return valid.length ? <dl className="recipe-properties domain-facts">{valid.map(([key, value]) =>
    <div key={key}><dt>{t(key)}</dt><dd>{value}</dd></div>)}</dl> : null
}

export function Bool({ value }: { value: unknown }) {
  const t = useText()
  return typeof value === 'boolean' ? t(value ? 'yes' : 'no') : '—'
}

export function Color({ value }: { value: unknown }) {
  const color = colorHex(value)
  return color ? <><span className="swatch" style={{ backgroundColor: color }} aria-hidden="true" /><code>{color}</code></> : null
}

export function RefSlot({ entities, value, amount, size = 24 }: {
  entities: Entities; value: unknown; amount?: number; size?: number
}) {
  const key = string(value)
  if (!key) return <span className="muted">—</span>
  const item = resolveEntity(entities, key)
  return item ? <span className="domain-item">
    <ItemSlot stacks={[{ item, amount }]} size={size} />
    <span><McText text={item.name} /></span>
  </span> : <code className="domain-missing">{key}</code>
}

export function RefList({ title, entities, refs }: { title: TextKey; entities: Entities; refs: string[] }) {
  return refs.length ? <DomainSection title={title}><ul className="domain-tiles">{refs.map((ref, index) =>
    <li className="entry" key={`${ref}:${index}`}><RefSlot entities={entities} value={ref} /></li>)}</ul></DomainSection> : null
}

export function DomainLink({ domain, id, fallback }: { domain: string; id: string; fallback?: string }) {
  const { lang, catalogId } = useCatalog()
  const result = useResource(id ? ['domain record', domain, id, lang] : null,
    signal => api.domainRecord(domain, id, lang, signal), catalogId)
  return id ? <Link className="text-chip" to={domainPath(domain, id)} title={id}>
    <McText text={result.data?.name ?? fallback ?? id} />
  </Link> : <span className="muted">—</span>
}

export function DomainLinks({ title, domain, ids }: { title: TextKey; domain: string; ids: string[] }) {
  return ids.length ? <DomainSection title={title}><div className="domain-links">
    {ids.map((id, index) => <DomainLink key={`${id}:${index}`} domain={domain} id={id} />)}
  </div></DomainSection> : null
}

export function Multiline({ lines }: { lines: string[] }) {
  return lines.length ? <pre className="domain-lines">{lines.flatMap(line => line.split(/\r\n|\r|\n/)).map((line, index) =>
    <span key={index}><McText text={line} />{'\n'}</span>)}</pre> : null
}

export function range(low: unknown, high: unknown, format = number) {
  const min = numeric(low), max = numeric(high)
  return min === max ? (min === undefined ? '—' : format(min)) : `${min === undefined ? '—' : format(min)} – ${max === undefined ? '—' : format(max)}`
}
