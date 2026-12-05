import { Fragment } from 'react'
import { formatChance } from '../components/ItemSprite'
import { McText } from '../components/McText'
import type { TextKey, Translate } from '../i18n'
import { number, ticks } from '../recipes/parts'
import { useText } from '../state'
import { array, numeric, object, string, strings } from './helpers'
import { Bool, Color, DomainLink, DomainLinks, DomainSection, Facts, Multiline, RefList, RefSlot, range, type DomainProps } from './parts'

export function TcAspects({ record }: DomainProps) {
  const data = object(record.data)
  return <>
    <Facts entries={[['color', data.color ? <Color value={data.color} /> : null], ['primal', <Bool value={data.primal} />]]} />
    {string(data.description) && !record.tooltip?.includes(string(data.description)) &&
      <DomainSection title="description"><McText text={string(data.description)} /></DomainSection>}
    <DomainLinks title="components" domain="tc4_aspects" ids={strings(data.components)} />
  </>
}

export function TcResearch({ record }: DomainProps) {
  const data = object(record.data)
  const aspects = array(data.aspects).map(object)
  return <>
    <Facts entries={[['category', <McText text={string(data.categoryName) || string(data.category)} />],
      ['complexity', numeric(data.complexity)], ['pages', numeric(data.pageCount)]]} />
    <DomainLinks title="parents" domain="tc4_research" ids={strings(data.parents)} />
    <DomainLinks title="hiddenParents" domain="tc4_research" ids={strings(data.parentsHidden)} />
    <DomainLinks title="siblings" domain="tc4_research" ids={strings(data.siblings)} />
    {aspects.length > 0 && <DomainSection title="aspects"><ul className="domain-tiles">{aspects.map((aspect, index) =>
      <li className="entry" key={index}><DomainLink domain="tc4_aspects" id={string(aspect.tag)} /> <b>{numeric(aspect.amount)}</b></li>)}</ul></DomainSection>}
  </>
}

export function TConstructMaterials({ record }: DomainProps) {
  const data = object(record.data)
  const toolSpeed = numeric(data.toolSpeed)
  const ability = string(record.tooltip?.[0]) || string(data.ability)
  const style = string(data.style)
  const bow = object(data.bow), arrow = object(data.arrow)
  const items = strings(data.items)
  const formatted = (value: unknown) => {
    const n = numeric(value)
    return n === undefined ? undefined : number(n)
  }
  return <>
    <DomainSection title="toolStats"><Facts entries={[
      ['durability', formatted(data.durability)], ['toolSpeed', toolSpeed === undefined ? null : number(toolSpeed / 100)],
      ['attack', formatted(data.attack)], ['harvestLevel', formatted(data.harvestLevel)],
      ['handleDurability', formatted(data.handleDurability)], ['reinforced', formatted(data.reinforced)],
      ['shoddy', formatted(data.shoddy)], ['style', style ? <McText text={style} /> : formatted(data.style)],
      ['primaryColor', data.primaryColorHex ? <Color value={data.primaryColorHex} /> : null],
      ['ability', ability ? <McText text={ability} /> : null],
    ]} /></DomainSection>
    <div className="material-stat-cards">
      {Object.keys(bow).length > 0 && <DomainSection title="bow"><Facts entries={[
        ['drawspeed', formatted(bow.drawspeed)], ['flightSpeedMax', formatted(bow.flightSpeedMax)], ['durability', formatted(bow.durability)],
      ]} /></DomainSection>}
      {Object.keys(arrow).length > 0 && <DomainSection title="arrow"><Facts entries={[
        ['mass', formatted(arrow.mass)], ['breakChance', formatted(arrow.breakChance)], ['accuracy', formatted(arrow.accuracy)],
      ]} /></DomainSection>}
    </div>
    <RefList title="items" entities={record.entities} refs={items.length ? items : record.linkedItems} />
  </>
}

function DropTiles({ record, title, values, format }: DomainProps & {
  title: TextKey; values: unknown; format: (chance: number) => string
}) {
  const drops = array(values).map(object)
  return drops.length ? <DomainSection title={title}><ul className="domain-tiles">
    {drops.map((drop, index) => {
      const chance = numeric(drop.chance)
      return <li className="entry" key={index}><span className="entry-name">
        <RefSlot entities={record.entities} value={drop.item} />
      </span>{chance !== undefined && <b>{format(chance)}</b>}</li>
    })}
  </ul></DomainSection> : null
}

const climates = ['icy', 'cold', 'temperate', 'warm', 'hot', 'hellish', 'damp', 'arid'] as const

export function GeneticsSpecies({ record }: DomainProps) {
  const t = useText()
  const data = object(record.data)
  return <>
    <Facts entries={[['root', string(data.root)], ['binomial', string(data.binomial) ? <i>{string(data.binomial)}</i> : null],
      ['branch', string(data.branch)], ['authority', string(data.authority)], ['complexity', numeric(data.complexity)],
      ['temperature', climate(data.temperature, t)], ['humidity', climate(data.humidity, t)],
      ['primaryColor', data.primaryColor ? <Color value={data.primaryColor} /> : null],
      ['secondaryColor', data.secondaryColor ? <Color value={data.secondaryColor} /> : null],
      ['dominant', <Bool value={data.dominant} />], ['secret', <Bool value={data.secret} />]]} />
    <DropTiles record={record} title="products" values={data.products} format={chance => `${number(chance * 100)}%`} />
    <DropTiles record={record} title="specialties" values={data.specialties} format={chance => `${number(chance * 100)}%`} />
  </>
}

function climate(value: unknown, t: Translate) {
  const raw = string(value)
  const normalized = raw.toLowerCase()
  const key = climates.find(option => option === (normalized === 'normal' ? 'temperate' : normalized))
  return key ? t(key) : raw
}

export function GeneticsMutations({ record }: DomainProps) {
  const data = object(record.data)
  const root = string(data.root)
  const chance = numeric(data.baseChance)
  const conditions = strings(data.conditions)
  const species = (side: 'parent0' | 'parent1' | 'result') => {
    const uid = string(data[side])
    return <DomainLink domain="genetics_species" id={uid ? `${root}:${uid}` : ''} fallback={string(data[`${side}Name`]) || undefined} />
  }
  return <>
    <DomainSection title="mutation"><div className="domain-links mutation-chain">
      {species('parent0')} <b>+</b> {species('parent1')} <b>→</b> {species('result')}
    </div></DomainSection>
    <Facts entries={[['root', root], ['chance', chance === undefined ? '' : `${number(chance)}%`], ['secret', <Bool value={data.secret} />]]} />
    {conditions.length > 0 && <DomainSection title="conditions"><Multiline lines={conditions} /></DomainSection>}
  </>
}

export function Crops({ record }: DomainProps) {
  const t = useText()
  const data = object(record.data)
  const { entities } = record
  const attributes = strings(data.attributes)
  const requirements = array(data.requirements).map(object)
  const parents = array(data.breedingParents).map(strings).filter(ids => ids.length > 0)
  const pools = strings(data.mutationPools)
  const seed = string(data.seed)
  const multiplier = numeric(data.dropMultiplier)
  const duration = numeric(data.growthDuration)
  return <>
    <Facts entries={[['tier', numeric(data.tier)], ['creator', string(data.creator)], ['soilType', string(data.soilType)],
      ['light', range(data.minLight, data.maxLight)], ['attributes', attributes.join(' · ')]]} />
    <DomainSection title="growth">
      <Facts entries={[['growthDuration', duration === undefined ? null : ticks(duration, t)], ['seedBedTier', numeric(data.minSeedBedTier)],
        ['dropMultiplier', multiplier === undefined ? '' : `×${number(multiplier)}`]]} />
      <Multiline lines={requirements.map(entry => string(entry.description) || string(entry.type)).filter(Boolean)} />
    </DomainSection>
    <RefList title="seeds" entities={entities} refs={seed ? [seed] : []} />
    <RefList title="alternateSeeds" entities={entities} refs={strings(data.alternateSeeds)} />
    <RefList title="soils" entities={entities} refs={strings(data.soils)} />
    <RefList title="underblocks" entities={entities} refs={strings(data.underblocks)} />
    <DropTiles record={record} title="drops" values={data.drops} format={formatChance} />
    {parents.length > 0 && <DomainSection title="cropParents"><ol className="domain-progression">
      {parents.map((group, index) => <li className="entry domain-links" key={index}>
        {group.map((id, position) => <Fragment key={`${id}:${position}`}>{position > 0 && <b>+</b>}
          <DomainLink domain="cropsnh_crops" id={id} />
        </Fragment>)} <b>→</b> <McText text={record.name} />
      </li>)}
    </ol></DomainSection>}
    {pools.length > 0 && <DomainSection title="pools"><div className="domain-links">
      {pools.map(pool => <span className="text-chip" key={pool}>{pool}</span>)}
    </div></DomainSection>}
  </>
}

const dropTypes = ['normal', 'rare', 'additional', 'infernal'] as const
export function MobDrops({ record }: DomainProps) {
  const t = useText()
  const data = object(record.data)
  const drops = array(data.drops).map(object)
  return <>
    <Facts entries={[['mod', string(data.mod)], ['health', numeric(data.maxHealth)], ['armor', numeric(data.armor)],
      ['peaceful', <Bool value={data.isPeaceful} />], ['alwaysInfernal', <Bool value={data.isInfernal} />],
      ['infernalAllowed', <Bool value={data.infernalAllowed} />]]} />
    <RefList title="alwaysDrops" entities={record.entities} refs={strings(data.alwaysDrops)} />
    <DomainSection title="drops">
      {drops.length ? <div className="domain-scroll"><table className="domain-table mob-table">
        <thead><tr>{(['item', 'dropType', 'chance', 'amount', 'looting', 'playerOnly', 'variableChance'] as const).map(key =>
          <th scope="col" key={key}>{t(key)}</th>)}</tr></thead>
        <tbody>{drops.map((drop, index) => {
          const type = string(drop.type)
          const typeKey = dropTypes.find(key => key === type)
          const chance = numeric(drop.chance)
          const conditions = strings(drop.specialConditions)
          return <Fragment key={index}>
            <tr>
              <td><RefSlot entities={record.entities} value={drop.item} /></td>
              <td>{typeKey ? t(typeKey) : type || '—'}</td><td>{chance === undefined ? '—' : formatChance(chance)}</td>
              <td>{range(drop.minAmount, drop.maxAmount)}</td>
              <td><Bool value={drop.lootable} /></td><td><Bool value={drop.playerOnly} /></td><td><Bool value={drop.variableChance} /></td>
            </tr>
            {conditions.length > 0 && <tr className="mob-conditions"><td colSpan={7}>
              <h3>{t('specialConditions')}</h3><Multiline lines={conditions} />
            </td></tr>}
          </Fragment>
        })}</tbody>
      </table></div> : <p className="muted">{t('nothingHere')}</p>}
    </DomainSection>
  </>
}
