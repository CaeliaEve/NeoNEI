import { useText } from '../state'
import { Aspects, InputSlot, InputSlots, number, OutputSlots, properties, PropertyList, RecipeArrow, type RecipeProps } from './parts'

export function AltarRecipe(props: RecipeProps) {
  const t = useText()
  const { recipe, entities } = props
  const inputs = [...recipe.inputs ?? []].sort((a, b) => a.slot - b.slot)
  const [center, ...outer] = inputs
  const { mana } = properties(recipe)
  const infusion = recipe.adapter === 'tc4'
  return <>
    <div className={`recipe-workbench altar-workbench${infusion ? ' infusion-workbench' : ''}`}>
      {infusion && outer.length <= 12 ? <div className="altar-ring" aria-label={t('infusion')}>
        <div className="altar-position"><InputSlot input={center} entities={entities} /></div>
        {outer.map((input, index) => {
          const angle = index / outer.length * Math.PI * 2 - Math.PI / 2
          return <div className="altar-position" key={`${input.kind}:${input.slot}`}
            style={{ left: `${50 + Math.cos(angle) * 39}%`, top: `${50 + Math.sin(angle) * 39}%` }}>
            <InputSlot size={outer.length > 8 ? 24 : 32} input={input} entities={entities} />
          </div>
        })}
      </div> : <InputSlots inputs={inputs} entities={entities} />}
      <div className="altar-middle">
        {typeof mana === 'number' && <span className="mana-label"><span aria-hidden="true">♦</span> {number(mana)} {t('mana')}</span>}
        <RecipeArrow />
      </div>
      <OutputSlots {...props} />
    </div>
    <Aspects recipe={recipe} />
    <PropertyList recipe={recipe} omit={['aspects', 'mana']} />
  </>
}
