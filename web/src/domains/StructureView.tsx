import { Component, lazy, Suspense, useMemo, useState, type ReactNode } from 'react'
import type { Entities } from '../api/types'
import { number } from '../recipes/parts'
import { useText } from '../state'
import { array, numeric, object, parseStructureVoxels, resolveEntity, string, strings, type StructureLayout } from './helpers'
import { DomainSection, Facts, Multiline, RefSlot, type DomainProps } from './parts'

const Structure3DViewer = lazy(() => import('./Structure3DViewer'))

export type PreviewProps = {
  layout: StructureLayout
  entities: Entities
  selected: string | null
  onSelect: (ref: string) => void
  onFailure: () => void
}

class PreviewBoundary extends Component<{ fallback: ReactNode; children: ReactNode; onFailure: () => void }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { this.props.onFailure() }
  render() { return this.state.failed ? this.props.fallback : this.props.children }
}

export function StructureView({ record }: DomainProps) {
  const t = useText()
  const data = object(record.data)
  const layout = useMemo(() => parseStructureVoxels(record.data), [record.data])
  const [selected, setSelected] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const { entities } = record
  const rows = array(data.blockCounts).map(object).filter(row => string(row.item))
  const identify = (ref: string) => resolveEntity(entities, ref)?.id ?? ref
  const select = (ref: string) => { const id = identify(ref); setSelected(old => old === id ? null : id) }
  const previewFailed = () => setFailed(true)
  const unavailable = <p className="panel-message" role="status">{t('webglFailed')}</p>
  const canPreview = layout.voxels.length > 0 && !layout.voxelsTruncated && !failed
  return <>
    <Facts entries={[
      ['structureSize', layout.dimensions.some(Boolean) ? layout.dimensions.join(' × ') : null],
      ['totalBlocks', numeric(data.totalBlocks)],
      ['controller', <><RefSlot entities={entities} value={data.controller} />
        {layout.controllerPos && <code className="muted"> ({layout.controllerPos.join(', ')})</code>}</>],
    ]} />
    {!record.tooltip?.length && <Multiline lines={strings(data.description)} />}
    <DomainSection title="view3d">
      {layout.voxelsTruncated ? <p className="panel-message">{t('truncatedVoxels')}</p>
        : !layout.voxels.length ? <p className="panel-message">{t('noVoxels')}</p>
        : failed ? unavailable : <PreviewBoundary fallback={unavailable} onFailure={previewFailed}>
          <Suspense fallback={<p className="panel-message" role="status">{t('loading3d')}</p>}>
            <Structure3DViewer layout={layout} entities={entities} selected={selected} onSelect={select} onFailure={previewFailed} />
          </Suspense>
        </PreviewBoundary>}
    </DomainSection>
    <DomainSection title="bom">
      {rows.length ? <div className="domain-scroll"><table className="domain-table structure-bom">
        <thead><tr><th scope="col">{t('block')}</th><th scope="col">{t('count')}</th>
          {canPreview && <th scope="col" aria-label={t('highlight')} />}</tr></thead>
        <tbody>{rows.map((row, index) => {
          const ref = string(row.item)
          const active = selected === identify(ref)
          const count = numeric(row.count)
          const name = resolveEntity(entities, ref)?.plainName ?? ref
          return <tr key={`${ref}:${index}`} className={canPreview && active ? 'structure-selected' : undefined}>
            <td><RefSlot entities={entities} value={ref} /></td><td>{count === undefined ? '—' : number(count)}</td>
            {canPreview && <td><button type="button" className={`nei-button mini${active ? ' selected' : ''}`}
              title={t('selectBlock', { name })} aria-label={t('selectBlock', { name })} aria-pressed={active}
              onClick={() => select(ref)}>◎</button></td>}
          </tr>
        })}</tbody>
      </table></div> : <p className="panel-message">{t('nothingHere')}</p>}
    </DomainSection>
  </>
}
