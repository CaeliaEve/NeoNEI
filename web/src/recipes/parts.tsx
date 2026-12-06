import type { Entities, ItemSummary, JsonValue, Kind, RecipeInput, RecipeSummary } from '../api/types'
import { ItemSlot, type SlotStack } from '../components/ItemSlot'
import { formatAmount, formatChance } from '../components/ItemSprite'
import { McText } from '../components/McText'
import type { TextKey, Translate } from '../i18n'
import { useText } from '../state'

export type RecipeProps = { recipe: RecipeSummary; entities: Entities }
export function properties(recipe: Pick<RecipeSummary, 'properties'>): Record<string, JsonValue> {
  const data = recipe.properties
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
}

export function refItem(entities: Entities, key: string, kind: Kind): ItemSummary {
  return Object.hasOwn(entities, key) ? entities[key] : {
    id: key, key, kind, name: key, plainName: key, registry: key, modId: '', locale: '',
    groupKey: null, iconAtlas: null, iconX: null, iconY: null,
  }
}

export function InputSlot({ input, entities, size }: { input?: RecipeInput; entities: Entities; size?: number }) {
  const t = useText()
  const stacks = (input?.choices ?? []).filter(choice => choice.key).map(choice => {
    const kind = input!.kind
    const notes = []
    if (choice.consume === 'damage') notes.push(t('damage'))
    if (choice.match && !['exact', 'fluid'].includes(choice.match)) notes.push(t('match', { type: choice.match.replaceAll('_', ' ') }))
    for (const ret of choice.returns ?? []) notes.push(t('returns', { amount: formatAmount(ret.amount, ret.kind), item: refItem(entities, ret.key, ret.kind).plainName }))
    return { item: refItem(entities, choice.key, kind), amount: choice.amount, chance: choice.chance,
      keep: choice.consume === 'keep', notes }
  })
  return <ItemSlot stacks={stacks} size={size} />
}

export function InputSlots({ inputs, entities }: { inputs: RecipeInput[]; entities: Entities }) {
  return <div className="recipe-slots">{inputs.map(input => <InputSlot key={`${input.kind}:${input.slot}`} input={input} entities={entities} />)}</div>
}

export function OutputSlots({ recipe, entities }: RecipeProps) {
  const t = useText()
  const outputs = (recipe.outputs ?? []).filter(output => output.key).sort((a, b) => a.slot - b.slot)
  const scrollable = outputs.length > 12
  return <div className={`recipe-slots${scrollable ? ' scrollable' : ''}`} role={scrollable ? 'region' : undefined}
    tabIndex={scrollable ? 0 : undefined} aria-label={t('outputs')}>{outputs.length ? outputs.map(output => {
    const notes = [
      output.role && output.role !== 'result' ? t('role', { role: output.role }) : '',
      output.min !== output.max ? t('range', { range: `${formatAmount(output.min, output.kind)} – ${formatAmount(output.max, output.kind)}` }) : '',
    ].filter(Boolean)
    return <ItemSlot key={`${output.kind}:${output.slot}:${output.key}`}
      stacks={[{ item: refItem(entities, output.key, output.kind), amount: output.amount, chance: output.chance, notes }]} />
  }) : <span className="muted">{t('noOutput')}</span>}</div>
}

export function ReturnSlots({ recipe, entities }: RecipeProps) {
  const t = useText()
  const returns = new Map<string, SlotStack>()
  for (const input of recipe.inputs ?? []) for (const choice of input.choices ?? []) for (const ret of choice.returns ?? []) {
    if (ret.key) returns.set(`${ret.kind}:${ret.key}:${ret.amount}`, {
      item: refItem(entities, ret.key, ret.kind), amount: ret.amount, notes: [t('returnedHint')],
    })
  }
  if (!returns.size) return null
  return <div className="recipe-catalysts">
    <span>{t('returnedItems')}</span><div className="recipe-slots">
      {Array.from(returns, ([key, stack]) => <ItemSlot key={key} stacks={[stack]} />)}
    </div>
  </div>
}

const propertyLabels: Record<string, TextKey> = {
  type: 'process', circuit: 'circuit', cleanroom: 'cleanroom', burnTimeTicks: 'burnTime', baseByproductChance: 'baseByproductChance',
  altarPower: 'altarPower', familiar: 'familiar', ritual: 'ritual', jar: 'jar', jars: 'jars',
  secondaryOutputs: 'secondaryOutputs', eu: 'energy', mana: 'mana', research: 'research', catalyst: 'catalyst',
  energyMj: 'energyMj', energyRf: 'energyRf', coil_heat: 'coilHeat', low_gravity: 'lowGravity', furnaceType: 'furnaceType',
  worldCrafting: 'worldCrafting', machine: 'machine', itemsPerBag: 'itemsPerBag', rarity: 'rarity', maxWeight: 'maxWeight',
  combineWithTrash: 'combineWithTrash', groupId: 'lootGroupId', groupName: 'lootGroup', trashGroup: 'trashGroup',
  amperage: 'amperage', enabled: 'enabled', specialValue: 'specialValue',
  lossChance: 'lossChance', tickChance: 'tickChance', toleranceType: 'toleranceType', effect: 'effect', special: 'special',
  coal_casing_tier: 'coalCasingTier', chemplant_casing_tier: 'chemplantCasingTier',
  space_elevator_module_tier: 'spaceElevatorTier', compression_tier: 'compressionTier',
  fog_plasma_tier: 'fogPlasmaTier', fog_plasma_multistep: 'fogPlasmaMultistep',
  fuel_value: 'fuelValue', fuel_type: 'fuelType', recycle: 'recycle', additives: 'additives',
  no_gas: 'noGas', no_gas_circuit_config: 'noGasCircuit', research_station_data: 'researchData',
  dissolution_tank_ratio: 'dissolutionRatio', instability: 'instability', temperature: 'temperature',
  consumeCast: 'consumeCast', fermentationValue: 'fermentationValue', packagingTime: 'packagingTime',
  lpCost: 'lpCost', bloodOrbTier: 'bloodOrbTier', orbLevel: 'orbLevel', radius: 'radius',
  consumptionRate: 'consumptionRate', drainRate: 'drainRate', reagentAmount: 'reagentAmount',
  processType: 'process',
}
const gtSemanticSpecialKeys = [
  'coil_heat', 'coal_casing_tier', 'chemplant_casing_tier', 'space_elevator_module_tier',
  'compression_tier', 'fog_plasma_tier', 'fuel_value', 'fuel_type', 'research_station_data',
  'dissolution_tank_ratio',
] as const
const propertyUnits: Record<string, string> = { energyMj: 'MJ', energyRf: 'RF', coil_heat: 'K' }
const namedValues: Record<string, Record<string, TextKey>> = {
  furnaceType: { blast_furnace: 'blastFurnace', smoker: 'smoker' },
  machine: { sampler: 'sampler', extractor: 'extractor', mutatron: 'mutatron', liquifier: 'liquifier',
    mutagen_producer: 'mutagenProducer', transposer: 'transposer' },
  rarity: { common: 'common', uncommon: 'uncommon', rare: 'rare', epic: 'epic', legendary: 'legendary' },
}
const numbers = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 })
export const number = (value: number) => numbers.format(value)
export const ticks = (value: number, t: Translate) => t('ticks', { ticks: number(value), seconds: number(value / 20) })
const words = (value: string) => value.replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replaceAll('_', ' ')
const title = (value: string) => words(value).replace(/\b[a-z]/g, letter => letter.toUpperCase())

function isDefaultProperty(key: string, value: JsonValue, adapter: string, data: Record<string, JsonValue>): boolean {
  if (value === null) return true
  if (typeof value === 'string') {
    if (!value.trim()) return true
    if (adapter === 'enderio' && key === 'bonusType' && value === 'MULTIPLY_OUTPUT') return true
    if (adapter === 'ae2' && key === 'machine' && value === 'facade') return true
    return false
  }
  if (typeof value === 'object') return Object.keys(value).length === 0
  if (adapter === 'bloodmagic' && key === 'fillerChancePercent' && value === 0) return true
  if (adapter === 'witchery' && (key === 'altarPower' || key === 'familiar' || key === 'dimension' || key === 'hatBonus') && value === 0) return true
  if (key === 'specialValue') {
    if (value === 0) return true
    if (value === -200 && (data.cleanroom === true || data.cleanroom === 1)) return true
    if (gtSemanticSpecialKeys.some(semantic => data[semantic] !== undefined && data[semantic] !== null && data[semantic] !== 0)) return true
  }
  switch (key) {
    case 'enabled': return value === true
    case 'amperage': return value === 1
    case 'coil_heat':
    case 'fusion_threshold': return value === 0
    case 'cleanroom':
    case 'low_gravity': return value === false || value === 0
    case 'worldCrafting':
    case 'combineWithTrash':
    case 'fog_plasma_multistep':
    case 'recycle':
    case 'consumeCast': return value === false
    default: return false
  }
}

function propertyText(key: string, value: JsonValue, t: Translate, adapter = ''): string {
  const requirement = key === 'cleanroom' || key === 'low_gravity'
  if (typeof value === 'boolean' || (requirement && (value === 0 || value === 1))) {
    return t(value && requirement ? 'required' : value ? 'yes' : 'no')
  }
  if (typeof value === 'number') {
    if (key === 'burnTimeTicks') return ticks(value, t)
    if (key === 'baseByproductChance') return formatChance(value)
    if (key === 'amperage') return `${number(value)}A`
    if (key === 'temperature' && adapter === 'tconstruct') return `${number(value)} °C`
    if (Object.hasOwn(propertyUnits, key)) return `${number(value)} ${propertyUnits[key]}`
    return number(value)
  }
  if (typeof value === 'string' && Object.hasOwn(namedValues, key)) {
    const values = namedValues[key]
    const id = value.toLowerCase()
    return Object.hasOwn(values, id) ? t(values[id]) : title(value === value.toUpperCase() ? id : value)
  }
  if (Array.isArray(value)) return value.map(entry => propertyText('', entry, t, adapter)).join(', ')
  if (value && typeof value === 'object') return Object.entries(value).map(([k, v]) => `${k}: ${propertyText('', v, t, adapter)}`).join(', ')
  if (typeof value === 'string' && key === 'toleranceType') return title(value)
  return typeof value === 'string' && key === 'type' ? words(value) : (value ?? '')
}

export function PropertyList({ recipe, omit = [] }: { recipe: RecipeSummary; omit?: string[] }) {
  const t = useText()
  const data = properties(recipe)
  const hidden = new Set(['fake', ...omit])
  const entries = Object.entries(data)
  if (recipe.adapter === 'lootbags') {
    for (const key of ['drops', 'minItems', 'maxItems']) hidden.add(key)
    const min = typeof data.minItems === 'number' ? data.minItems : null
    const max = typeof data.maxItems === 'number' ? data.maxItems : null
    const bound = min ?? max
    if (bound !== null) entries.unshift(['itemsPerBag', min !== null && max !== null && min !== max
      ? `${number(min)}–${number(max)}` : number(bound)])
  }
  if (recipe.adapter === 'vendingmachine') hidden.add('conditions')
  const visible = entries.filter(([key, value]) => !hidden.has(key) && !isDefaultProperty(key, value, recipe.adapter, data))
  if (!visible.length) return null
  return (
    <dl className="recipe-properties">{visible.map(([key, value]) => (
      <div key={key}><dt>{Object.hasOwn(propertyLabels, key) ? t(propertyLabels[key]) : words(key)}</dt>
        <dd>{key === 'color' && typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) &&
          <span className="swatch" style={{ backgroundColor: value }} aria-hidden="true" />}
          <McText text={propertyText(key, value, t, recipe.adapter)} />
        </dd>
      </div>
    ))}</dl>
  )
}

export function VendingConditions({ recipe }: { recipe: RecipeSummary }) {
  const t = useText()
  const raw = properties(recipe).conditions
  if (recipe.adapter !== 'vendingmachine' || !Array.isArray(raw)) return null
  const conditions = raw.flatMap(condition => {
    const name = typeof condition === 'string' ? condition
      : condition && typeof condition === 'object' && !Array.isArray(condition) ? condition.class ?? condition.name : null
    if (typeof name !== 'string') return []
    const simple = name.trim().split(/[.$]/).at(-1)
    if (!simple || !/^[\p{L}\p{N}_ -]+$/u.test(simple)) return []
    return simple.toLowerCase() === 'bqcondition' ? [t('questCondition')] : [title(simple)]
  })
  return conditions.length ? <div className="machine-readout"><b>{t('conditions')}</b>
    {conditions.map((name, index) => <span key={index} className="text-chip">{name}</span>)}
  </div> : null
}

const aspectColors: Record<string, string> = {
  aer: '#ead45d', aqua: '#72abff', ignis: '#f7804f', terra: '#79b848', ordo: '#e9e8ca', perditio: '#b68abe',
}
export function Aspects({ recipe }: { recipe: RecipeSummary }) {
  const t = useText()
  const data = properties(recipe).aspects
  const aspects = data && typeof data === 'object' && !Array.isArray(data)
    ? Object.entries(data).filter((entry): entry is [string, number] => typeof entry[1] === 'number') : []
  if (!aspects.length) return null
  return <div className="recipe-catalysts">
    <span>{t('aspects')}</span><div className="aspect-list">{aspects.map(([tag, count]) => (
      <span className="aspect" key={tag}><i style={{ backgroundColor: aspectColors[tag] ?? '#b68abe' }} />{tag} <b>{count}</b></span>
    ))}</div>
  </div>
}

export function RecipeArrow() { return <div className="recipe-arrow" aria-hidden="true" /> }
