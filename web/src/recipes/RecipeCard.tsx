import type { CategorySummary, Entities, RecipeSummary } from '../api/types'
import { McText } from '../components/McText'
import { CatalystBanner, CategoryLabel, Link } from '../components/Ui'
import { VoltageBadge } from '../components/VoltageBadge'
import { resolveEntity } from '../domains/helpers'
import type { domainKeys } from '../i18n'
import { categoryPath, domainPath, withQuery } from '../routes'
import { useText } from '../state'
import { AltarRecipe } from './AltarRecipe'
import { GridRecipe } from './GridRecipe'
import { MachineRecipe } from './MachineRecipe'
import { properties, ReturnSlots, type RecipeProps } from './parts'

type Layout = 'grid' | 'machine' | 'altar'
export function recipeLayout(recipe: Pick<RecipeSummary, 'adapter' | 'category' | 'grid' | 'properties'>, handler = ''): Layout {
  const { adapter, grid } = recipe
  const data = properties(recipe)
  const identity = `${recipe.category} ${handler} ${data.type ?? ''}`.toLowerCase().replaceAll(/[^a-z0-9]+/g, '')
  if (adapter === 'tc4' && identity.includes('infusion')) return 'altar'
  if (adapter === 'botania' && ('mana' in data || 'catalyst' in data || /mana|altar|apothecary|brewery/.test(identity))) return 'altar'
  if (adapter === 'tc4' && /arcane|wand/.test(identity)) return 'grid'
  if (adapter === 'avaritia' || (grid && adapter !== 'forestry')) return 'grid'
  return 'machine'
}

export function isWideRecipe({ adapter, grid, inputs, outputs }: Pick<RecipeSummary, 'adapter' | 'grid' | 'inputs' | 'outputs'>): boolean {
  return adapter === 'avaritia' || (grid?.width ?? 0) > 3 || (adapter !== 'lootbags' && (inputs?.length ?? 0) + (outputs?.length ?? 0) > 12)
}

const layouts = { grid: GridRecipe, machine: MachineRecipe, altar: AltarRecipe }
const domainHandlers = {
  'blockrenderer6343.integration.gregtech.GTNEIMultiblockHandler': 'structures',
  'blockrenderer6343.integration.structurelib.StructureCompatNEIHandler': 'structures',
  StructureCompatNEIHandler: 'structures',
  'gtneioreplugin.plugin.gregtech5.PluginGT5VeinStat': 'gt_oreveins',
  'gtneioreplugin.plugin.gregtech5.PluginGT5SmallOreStat': 'gt_small_ores',
  'gtneioreplugin.plugin.gregtech5.PluginGT5UndergroundFluid': 'gt_underground_fluids',
  'com.kuba6000.mobsinfo.nei.MobHandler': 'mobs_drops',
  'tconstruct.plugins.nei.RecipeHandlerToolMaterials': 'tconstruct_materials',
} satisfies Record<string, (typeof domainKeys)[number]>

function handlerDomain(id: string) {
  if (Object.hasOwn(domainHandlers, id)) return domainHandlers[id as keyof typeof domainHandlers]
  if (id.startsWith('com.gtnewhorizon.cropsnh.compatibility.NEI.')) return 'cropsnh_crops'
  if (/^net\.bdew\.neiaddons\..*BreedingHandler$|(?:^|\.)BBABGuiRecipeTreeHandler$/.test(id)) return 'genetics_mutations'
}

export function recipeDomainLink(recipe: Pick<RecipeSummary, 'category' | 'inputs' | 'outputs'>, entities: Entities, handler = '') {
  const domain = handlerDomain(recipe.category) ?? handlerDomain(handler)
  if (!domain) return null
  const refs = [
    ...(recipe.inputs ?? []).flatMap(input => (input.choices ?? []).map(choice => choice.key)),
    ...(recipe.outputs ?? []).map(output => output.key),
  ]
  for (const ref of refs) {
    const item = resolveEntity(entities, ref)
    const id = item && item.id !== item.key ? item.id : /^[if]_[\w-]+$/.test(ref) ? ref : null
    if (id) return withQuery(domainPath(domain), { item: id })
  }
  return domainPath(domain)
}

export function RecipeCard({ category, recipe, entities, showCatalysts = true }: RecipeProps & { category?: CategorySummary; showCatalysts?: boolean }) {
  const t = useText()
  const layout = recipeLayout(recipe, category?.handler)
  const LayoutBody = layouts[layout]
  const data = properties(recipe)
  const fake = data.fake === true
  const domain = recipeDomainLink(recipe, entities, category?.handler)
  const lootRarity = recipe.adapter === 'lootbags' && typeof data.rarity === 'string'
    ? ({ common: 'common', uncommon: 'uncommon', rare: 'rare', epic: 'epic', legendary: 'legendary' } as const)[data.rarity.toLowerCase() as 'common']
    : undefined
  return (
    <article className="recipe-card" data-layout={layout} data-wide={isWideRecipe(recipe) ? 'true' : undefined}>
      <header className="recipe-heading">
        <h3><Link className="category-title-link" to={categoryPath(recipe.category)}>
          {category ? <CategoryLabel category={category} count={false} /> : recipe.category}
        </Link></h3>
        <div className="recipe-tags">{fake && <span className="fake-tag" title={t('fakeHint')}>{t('fake')}</span>}
          {recipe.voltageTier ? <VoltageBadge tier={recipe.voltageTier} />
            : lootRarity ? <span className="adapter-tag" title={recipe.adapter}>{t(lootRarity)}</span>
              : <span className="adapter-tag" title={recipe.adapter}>{recipe.adapter}</span>}
          {domain && <Link className="nei-button mini" to={domain}>{t('openInDomain')}</Link>}
        </div>
      </header>
      <LayoutBody recipe={recipe} entities={entities} />
      <ReturnSlots recipe={recipe} entities={entities} />
      {showCatalysts && category?.catalysts?.length
        ? <CatalystBanner key={category.id} catalysts={category.catalysts} entities={entities} initialLimit={6} /> : null}
      {recipe.notes?.length ? <div className="recipe-notes">
        {recipe.notes.map((line, index) => <p key={index}><McText text={line} /></p>)}
      </div> : null}
    </article>
  )
}
