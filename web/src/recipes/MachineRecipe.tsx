import { VoltageBadge } from '../components/VoltageBadge'
import { useText } from '../state'
import { CraftingGrid } from './GridRecipe'
import { Aspects, InputSlots, number, OutputSlots, PropertyList, RecipeArrow, ticks, VendingConditions, type RecipeProps } from './parts'

export function MachineRecipe(props: RecipeProps) {
  const t = useText()
  const { recipe, entities } = props
  const inputs = [...recipe.inputs ?? []].sort((a, b) => a.slot - b.slot)
  const items = inputs.filter(input => input.kind === 'item')
  const fluids = inputs.filter(input => input.kind === 'fluid')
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
    {(recipe.voltageTier || recipe.euPerTick !== null || recipe.durationTicks !== null) && <div className="machine-readout">
      {recipe.voltageTier && <VoltageBadge tier={recipe.voltageTier} />}
      {recipe.euPerTick !== null && <span>{number(recipe.euPerTick)} EU/t</span>}
      {recipe.durationTicks !== null && <span>{ticks(recipe.durationTicks, t)}</span>}
      {recipe.euPerTick !== null && recipe.durationTicks !== null && <span>{t('totalEu', { amount: number(recipe.euPerTick * recipe.durationTicks) })}</span>}
    </div>}
    <Aspects recipe={recipe} />
    <VendingConditions recipe={recipe} />
    <PropertyList recipe={recipe} omit={['aspects']} />
  </>
}
