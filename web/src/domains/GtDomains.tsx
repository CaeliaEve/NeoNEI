import { formatAmount, formatChance } from '../components/ItemSprite'
import { VoltageBadge } from '../components/VoltageBadge'
import type { TextKey } from '../i18n'
import { number } from '../recipes/parts'
import { useText } from '../state'
import { array, numeric, object, string, strings } from './helpers'
import { Bool, Color, DomainLink, DomainSection, Facts, RefList, RefSlot, range, type DomainProps } from './parts'

export function GtMaterials({ record }: DomainProps) {
  const t = useText()
  const data = object(record.data)
  const components = array(data.components).map(object)
  const forms = Object.entries(object(data.forms))
  return <>
    <Facts entries={[['formula', string(data.formula)], ['color', data.color ? <Color value={data.color} /> : null]]} />
    {components.length > 0 && <DomainSection title="components"><ul className="domain-tiles">
      {components.map((entry, index) => {
        const amount = numeric(entry.amount)
        return <li key={index} className="entry"><DomainLink domain="gt_materials" id={string(entry.material)} />
          {amount !== undefined && <b>×{number(amount)}</b>}
        </li>
      })}
    </ul></DomainSection>}
    {forms.length > 0 && <DomainSection title="forms"><ul className="domain-tiles">
      {forms.map(([form, ref]) => <li key={form} className="entry domain-form">
        <small>{form === 'fluid' || form === 'gas' ? t(form) : form}</small>
        <RefSlot entities={record.entities} value={ref} />
      </li>)}
    </ul></DomainSection>}
  </>
}

const circuitFamilies: Record<string, TextKey> = { line: 'circuitLine', individual: 'circuitIndividual', parts: 'circuitParts', items: 'circuitItems' }
export function GtCircuits({ record }: DomainProps) {
  const t = useText()
  const data = object(record.data)
  const steps = array(data.steps).map(object)
  const family = string(data.kind)
  return <>
    <Facts entries={[['family', Object.hasOwn(circuitFamilies, family) ? t(circuitFamilies[family]) : family], ['order', numeric(data.order)]]} />
    <RefList title="boards" entities={record.entities} refs={strings(data.boards)} />
    {steps.length > 0 && <DomainSection title="steps"><ol className="domain-progression">
      {steps.map((entry, index) => <li key={index} className="entry">
        <span className="entry-count">{index + 1}</span>
        <span className="entry-name"><RefSlot entities={record.entities} value={entry.item} /></span>
        {string(entry.tier) && <VoltageBadge tier={string(entry.tier)} />}
      </li>)}
    </ol></DomainSection>}
  </>
}

function YRange({ low, high }: { low: unknown; high: unknown }) {
  const min = numeric(low), max = numeric(high)
  const lower = Math.min(0, min ?? 0, max ?? 0)
  const upper = Math.max(255, min ?? 0, max ?? 0)
  const span = upper - lower + 1
  return <div className="domain-range">
    <span>{range(low, high)}</span>
    {min !== undefined && max !== undefined && max >= min && <div className="domain-range-track" aria-hidden="true">
      <i style={{ left: `${(min - lower) * 100 / span}%`, width: `${(max - min + 1) * 100 / span}%` }} />
    </div>}
  </div>
}

export function GtOreVeins({ record }: DomainProps) {
  const t = useText()
  const data = object(record.data)
  const dimensions = array(data.dimensions).map(object)
  const places = ['primary', 'secondary', 'between', 'sporadic'] as const
  return <>
    <Facts entries={[['yRange', <YRange low={data.minY} high={data.maxY} />], ['weight', numeric(data.weight)],
      ['density', numeric(data.density)], ['size', numeric(data.size)], ['enabled', <Bool value={data.enabled} />]]} />
    <DomainSection title="oresInVein"><ul className="domain-tiles">{places.map(key => {
      const ore = object(data[key])
      const name = string(ore.name)
      const id = string(ore.id)
      return <li className="entry domain-form" key={key}><small>{t(key)}</small>
        {string(ore.item) ? <RefSlot entities={record.entities} value={ore.item} />
          : <DomainLink domain="gt_materials" id={id} fallback={name || undefined} />}
      </li>
    })}</ul></DomainSection>
    {dimensions.length > 0 && <DomainSection title="dimensions"><ul className="domain-tiles">{dimensions.map((dimension, index) =>
      <li className="entry domain-form" key={index}><b>{string(dimension.id)}</b>
        <YRange low={dimension.minY} high={dimension.maxY} />
      </li>)}</ul></DomainSection>}
  </>
}

export function GtSmallOres({ record }: DomainProps) {
  const t = useText()
  const data = object(record.data)
  const dimensions = array(data.dimensions).map(object).filter(dimension => string(dimension.id))
  const material = object(data.material)
  const name = string(material.name)
  const materialId = string(material.id)
  const forms = (['ore', 'dust', 'gem'] as const).filter(form => string(material[form]))
  return <>
    <Facts entries={[
      ['yRange', <YRange low={data.minY} high={data.maxY} />], ['amount', numeric(data.amount)], ['weight', numeric(data.weight)],
      ['density', numeric(data.density)], ['biome', string(data.biome)], ['enabled', <Bool value={data.enabled} />],
      ['generatesBigOre', <Bool value={data.generatesBigOre} />],
    ]} />
    {(materialId || name || forms.length > 0) && <DomainSection title="material">
      {(materialId || name) && <div className="domain-links">
        {materialId ? <DomainLink domain="gt_materials" id={materialId} fallback={name || undefined} /> : name}
      </div>}
      {forms.length > 0 && <ul className="domain-tiles">{forms.map(form => <li key={form} className="entry domain-form">
        <small>{t(`${form}Form`)}</small><RefSlot entities={record.entities} value={material[form]} />
      </li>)}</ul>}
    </DomainSection>}
    {dimensions.length > 0 && <DomainSection title="dimensions"><ul className="domain-tiles">{dimensions.map((dimension, index) =>
      <li className="entry domain-form" key={index}><b>{string(dimension.id)}</b>
        <YRange low={dimension.minY} high={dimension.maxY} />
      </li>)}</ul></DomainSection>}
  </>
}

export function GtUndergroundFluids({ record }: DomainProps) {
  const t = useText()
  const data = object(record.data)
  const fluids = array(data.fluids).map(object)
  const asFluid = (value: number) => formatAmount(value, 'fluid')
  return <>
    <Facts entries={[['dimensions', <>{record.plainName} <code>{string(data.dimensionId) || record.id}</code></>]]} />
    <DomainSection title="fluids">
      {fluids.length ? <div className="domain-scroll"><table className="domain-table">
        <thead><tr>{(['fluid', 'chance', 'yield', 'weight', 'depletion'] as const).map(key => <th key={key} scope="col">{t(key)}</th>)}</tr></thead>
        <tbody>{fluids.map((entry, index) => {
          const chance = numeric(entry.chance)
          const depletion = numeric(entry.decreasePerOperation)
          return <tr key={index}>
            <td><RefSlot entities={record.entities} value={entry.fluid} /></td>
            <td>{chance === undefined ? '—' : <>{formatChance(chance)}
              <progress className="domain-chance" max={10000} value={chance} aria-label={t('chance')} /></>}</td>
            <td>{range(entry.minYield, entry.maxYield, asFluid)}</td>
            <td>{numeric(entry.weight) ?? '—'}</td><td>{depletion === undefined ? '—' : asFluid(depletion)}</td>
          </tr>
        })}</tbody>
      </table></div> : <p className="muted">{t('nothingHere')}</p>}
    </DomainSection>
  </>
}
