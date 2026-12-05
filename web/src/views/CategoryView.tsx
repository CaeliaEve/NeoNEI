import { api } from '../api/client'
import { McText } from '../components/McText'
import { ItemSprite } from '../components/ItemSprite'
import { CategoryLabel, Link, Pager, PanelTitle, QueryState, RecipeFilters, useRecipeFilters } from '../components/Ui'
import { RecipeCard } from '../recipes/RecipeCard'
import { categoryPath, pageNumber } from '../routes'
import { useCatalog, useResource, useText } from '../state'

export function CategoryIndex() {
  const { catalogId, lang } = useCatalog()
  const t = useText()
  const result = useResource(['categories', lang], signal => api.categories(lang, signal), catalogId)
  return <>
    <PanelTitle section={t('neiIndex')}>{t('categories')}</PanelTitle>
    <QueryState result={result} empty={result.data?.categories.length === 0 ? t('noCategories') : undefined}>
      <div className="entry-list">{result.data?.categories.map(category => (
        <Link to={categoryPath(category.id)} key={category.id} className="entry"><CategoryLabel category={category} /></Link>
      ))}</div>
    </QueryState>
  </>
}

export function CategoryView({ id }: { id: string }) {
  const { catalogId, lang, query, updateQuery } = useCatalog()
  const t = useText()
  const page = pageNumber(query.get('page'))
  const filters = useRecipeFilters()
  const result = useResource(['category recipes', id, lang, filters, page],
    signal => api.categoryRecipes(id, { lang, ...filters, page, limit: 12 }, signal), catalogId)
  const data = result.data
  return <>
    <Link to="/categories" className="back-link">‹ {t('categories')}</Link>
    <PanelTitle section={t('recipeCategory')}>
      {data && <ItemSprite icon={data.category} catalogId={catalogId} size={32} category />}
      <McText text={data?.category.name ?? id} />
    </PanelTitle>
    {data && <p className="count-line">{t('recipeCount', { count: data.total.toLocaleString(), total: data.category.recipeCount.toLocaleString() })}</p>}
    <RecipeFilters />
    <QueryState result={result}>
      {data && <>
        {data.recipes.length === 0 && <p className="panel-message">{t('noRecipes')}</p>}
        <div className="recipe-list">{data.recipes.map(recipe => <RecipeCard key={recipe.id} recipe={recipe}
          category={data.category} entities={data.entities} />)}</div>
        <Pager data={data} onPage={next => updateQuery({ page: next === 1 ? null : next })} />
      </>}
    </QueryState>
  </>
}
