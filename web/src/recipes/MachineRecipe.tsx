import { useId, useState } from 'react'
import { useText } from '../state'
import { CraftingGrid } from './GridRecipe'
import { Aspects, InputSlots, number, OutputSlots, properties, PropertyList, RecipeArrow, ticks, VendingConditions, type RecipeProps } from './parts'

export function MachineRecipe(props: RecipeProps) {
  const t = useText()
  const lootPropsId = useId()
  const [lootExpanded, setLootExpanded] = useState(false)
  const { recipe, entities } = props
  const inputs = [...recipe.inputs ?? []].sort((a, b) => a.slot - b.slot)
  const items = inputs.filter(input => input.kind === 'item')
  const fluids = inputs.filter(input => input.kind === 'fluid')
  const isLoot = recipe.adapter === 'lootbags'
  const data = isLoot ? properties(recipe) : null
  const lootSummary: string[] = []
  if (data) {
    const min = typeof data.minItems === 'number' ? data.minItems : null
    const max = typeof data.maxItems === 'number' ? data.maxItems : null
    const bound = min ?? max
    if (bound !== null) {
      const range = min !== null && max !== null && min !== max ? `${number(min)}–${number(max)}` : number(bound)
      lootSummary.push(`${t('itemsPerBag')} ${range}`)
    }
    if (typeof data.maxWeight === 'number') lootSummary.push(`${t('maxWeight')} ${number(data.maxWeight)}`)
  }
  return <>
    <div className="recipe-workbench machine-workbench">
      <div className="machine-inputs">
        {recipe.grid ? <CraftingGrid {...props} /> : <>
          {items.length > 0 && <><span className="recipe-caption">{t('ingredients')}</span><InputSlots inputs={items} entities={entities} /></>}
          {fluids.length > 0 && <><span className="recipe-caption">{t('fluids')}</span><InputSlots inputs={fluids} entities={entities} /></>}
          {!inputs.length && <span className="muted">{t('noInputs')}</span>}
        </>}
      </div>
      <RecipeArrow />
      <div><span className="recipe-caption">{t('outputs')}</span><OutputSlots {...props} /></div>
    </div>
    {(recipe.euPerTick !== null || recipe.durationTicks !== null) && <div className="machine-readout">
      {recipe.euPerTick !== null && <span>{number(recipe.euPerTick)} EU/t</span>}
      {recipe.durationTicks !== null && <span>{ticks(recipe.durationTicks, t)}</span>}
      {recipe.euPerTick !== null && recipe.durationTicks !== null &&
        <span className="machine-readout-end">{t('totalEu', { amount: number(recipe.euPerTick * recipe.durationTicks) })}</span>}
    </div>}
    <Aspects recipe={recipe} />
    <VendingConditions recipe={recipe} />
    {isLoot ? <>
      <div className="machine-readout loot-summary">
        <span>{lootSummary.join(' · ') || t('lootDetails')}</span>
        <button type="button" className="nei-button mini machine-readout-end" aria-expanded={lootExpanded} aria-controls={lootPropsId}
          onClick={() => setLootExpanded(open => !open)}>
          {lootExpanded ? '▾' : '▸'} {t(lootExpanded ? 'hideDetails' : 'lootDetails')}
        </button>
      </div>
      {lootExpanded && <div id={lootPropsId}><PropertyList recipe={recipe} omit={['aspects']} /></div>}
    </> : <PropertyList recipe={recipe} omit={['aspects']} />}
  </>
}
