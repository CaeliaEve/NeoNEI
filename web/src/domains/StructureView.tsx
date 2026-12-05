import { Component, lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Entities } from '../api/types'
import { number } from '../recipes/parts'
import { useCatalog, useText } from '../state'
import { array, countVisibleBlocks, numeric, object, parseStructureVoxels, resolveEntity, string, strings,
  type LayerMode, type StructureLayout } from './helpers'
import { DomainSection, Facts, Multiline, RefSlot, type DomainProps } from './parts'

const Structure3DViewer = lazy(() => import('./Structure3DViewer'))

export type PreviewProps = {
  layout: StructureLayout
  entities: Entities
  display: { mode: LayerMode; layer: number; focusDim: boolean; selected: string | null }
  tierControl: ReactNode
  expanded: boolean
  onMode: (mode: LayerMode) => void
  onLayer: (layer: number) => void
  onFocusDim: (focus: boolean) => void
  onExpand: () => void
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
  const { searchOpen } = useCatalog()
  const data = object(record.data)
  const base = useMemo(() => parseStructureVoxels(record.data), [record.data])
  const [tier, setTier] = useState(base.variants[0]?.tier ?? 1)
  const variant = base.variants.find(option => option.tier === tier)
  const layout = useMemo(() => variant ? {
    ...base, dimensions: variant.dimensions, controllerPos: variant.controllerPos, voxels: variant.voxels, voxelsTruncated: false,
  } : base, [base, variant])
  const maxLayer = Math.max(0, layout.dimensions[1] - 1)
  const [mode, setMode] = useState<LayerMode>('all')
  const [layer, setLayer] = useState(maxLayer)
  const [selected, setSelected] = useState<string | null>(null)
  const [focusDim, setFocusDim] = useState(true)
  const [expanded, setExpanded] = useState(false)
  const [failed, setFailed] = useState(false)
  const { entities } = record
  const rows = variant?.blockCounts ?? array(data.blockCounts).map(object).flatMap(row => {
    const item = string(row.item)
    return item ? [{ item, count: numeric(row.count) }] : []
  })
  const identify = (ref: string) => resolveEntity(entities, ref)?.id ?? ref
  const select = (ref: string) => {
    const id = identify(ref)
    if (selected !== id) setFocusDim(true)
    setSelected(selected === id ? null : id)
  }
  const previewFailed = () => setFailed(true)
  const unavailable = <p className="panel-message" role="status">{t('webglFailed')}</p>
  const canPreview = layout.voxels.length > 0 && !layout.voxelsTruncated && !failed
  const fullscreen = canPreview && expanded
  const y = Math.min(layer, maxLayer)
  const visibleCounts = useMemo(() => {
    if (!canPreview || mode === 'all') return null
    const counts = new Map<string, number>()
    for (const [ref, count] of countVisibleBlocks(layout.voxels, layout.palette, mode, y)) {
      const id = resolveEntity(entities, ref)?.id ?? ref
      counts.set(id, (counts.get(id) ?? 0) + count)
    }
    return counts
  }, [layout, entities, canPreview, mode, y])
  useEffect(() => {
    if (!fullscreen || searchOpen) return
    const exit = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setExpanded(false)
      }
    }
    window.addEventListener('keydown', exit, true)
    return () => window.removeEventListener('keydown', exit, true)
  }, [fullscreen, searchOpen])
  const tierControl = base.variants.length > 1 && <label>{t('tier')} <select value={tier} onChange={event => {
    const next = base.variants.find(option => option.tier === Number(event.target.value))
    if (!next) return
    setTier(next.tier)
    setLayer(Math.min(layer, Math.max(0, next.dimensions[1] - 1)))
    if (selected && !next.voxels.some(({ paletteIndex }) => identify(base.palette[paletteIndex]!) === selected)) setSelected(null)
  }}>
    {base.variants.map(option => <option key={option.tier} value={option.tier}>T{option.tier}</option>)}
  </select></label>
  return <>
    <Facts entries={[
      ['structureSize', layout.dimensions.some(Boolean) ? layout.dimensions.join(' × ') : null],
      ['totalBlocks', variant?.totalBlocks ?? numeric(data.totalBlocks)],
      ['controller', <><RefSlot entities={entities} value={data.controller} />
        {layout.controllerPos && <code className="muted"> ({layout.controllerPos.join(', ')})</code>}</>],
      ['channels', base.channels.length ? <span className="domain-links">{base.channels.map(({ name, min, max }, index) =>
        <span className="text-chip" key={`${name}:${index}`}>{name} {min}–{max}</span>)}</span> : null],
    ]} />
    {!record.tooltip?.length && <Multiline lines={strings(data.description)} />}
    <DomainSection title="view3d">
      <div className={fullscreen ? 'structure-preview structure-fullscreen' : 'structure-preview'}>
        {!canPreview ? <>
          {tierControl && <div className="structure-controls">{tierControl}</div>}
          {failed ? unavailable : <p className="panel-message">{t(layout.voxelsTruncated ? 'truncatedVoxels' : 'noVoxels')}</p>}
        </> : <PreviewBoundary fallback={unavailable} onFailure={previewFailed}>
          <Suspense fallback={<p className="panel-message" role="status">{t('loading3d')}</p>}>
            <Structure3DViewer layout={layout} entities={entities} display={{ mode, layer: y, focusDim, selected }}
              tierControl={tierControl} expanded={fullscreen} onMode={setMode} onLayer={setLayer} onFocusDim={setFocusDim}
              onExpand={() => setExpanded(!expanded)} onSelect={select} onFailure={previewFailed} />
          </Suspense>
        </PreviewBoundary>}
      </div>
    </DomainSection>
    <DomainSection title="bom">
      {rows.length ? <div className="domain-scroll"><table className="domain-table structure-bom">
        <thead><tr><th scope="col">{t('block')}</th><th scope="col">{t(visibleCounts ? 'layerCount' : 'count')}</th>
          {canPreview && <th scope="col" aria-label={t('highlight')} />}</tr></thead>
        <tbody>{rows.map(({ item: ref, count }, index) => {
          const id = identify(ref)
          const active = canPreview && selected === id
          const visible = visibleCounts?.get(id) ?? 0
          const className = [visibleCounts && (visible ? 'structure-layer-visible' : 'structure-layer-empty'),
            active && 'structure-selected'].filter(Boolean).join(' ')
          const name = resolveEntity(entities, ref)?.plainName ?? ref
          return <tr key={`${ref}:${index}`} className={className || undefined}>
            <td><RefSlot entities={entities} value={ref} /></td>
            <td>{visibleCounts && `${number(visible)} / `}{count === undefined ? '—' : number(count)}</td>
            {canPreview && <td><button type="button" className={`nei-button mini${active ? ' selected' : ''}`}
              title={t('selectBlock', { name })} aria-label={t('selectBlock', { name })} aria-pressed={active}
              onClick={() => select(ref)}>◎</button></td>}
          </tr>
        })}</tbody>
      </table></div> : <p className="panel-message">{t('nothingHere')}</p>}
    </DomainSection>
  </>
}
