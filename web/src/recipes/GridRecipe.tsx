import { useText } from '../state'
import { Aspects, InputSlot, InputSlots, OutputSlots, PropertyList, RecipeArrow, type RecipeProps } from './parts'

export function CraftingGrid({ recipe, entities }: RecipeProps) {
  const t = useText()
  const grid = recipe.grid
  const compact = grid ? grid.width > 3 || grid.height > 3 : recipe.adapter === 'avaritia'
  const width = Math.min(9, Math.max(1, grid?.width || (compact ? 9 : 3)))
  const height = Math.min(9, Math.max(1, grid?.height || (compact ? 9 : 3)))
  const inputs = recipe.inputs ?? []
  const bySlot = new Map(inputs.filter(input => input.kind === 'item').map(input => [input.slot, input]))
  const slots = grid?.cells ?? Array.from({ length: width * height }, (_, index) => index)
  const usedInputs = new Set(slots.slice(0, width * height))
  const extras = inputs.filter(input => input.kind !== 'item' || !usedInputs.has(input.slot))
  return <div className="crafting-input">
    <div className="crafting-grid" aria-label={t('grid', { width, height })}
      style={{ gridTemplateColumns: `repeat(${width}, max-content)` }}>
      {Array.from({ length: width * height }, (_, i) => (
        <InputSlot key={i} size={compact ? 20 : 32} input={slots[i] == null ? undefined : bySlot.get(slots[i])} entities={entities} />
      ))}
    </div>
    {grid?.shaped === false && <span className="recipe-caption">↔ {t('shapeless')}</span>}
    {extras.length > 0 && <InputSlots inputs={extras} entities={entities} />}
  </div>
}

export function GridRecipe(props: RecipeProps) {
  return <>
    <div className="recipe-workbench">
      <CraftingGrid {...props} />
      <RecipeArrow />
      <OutputSlots {...props} />
    </div>
    <Aspects recipe={props.recipe} />
    <PropertyList recipe={props.recipe} omit={['aspects']} />
  </>
}
