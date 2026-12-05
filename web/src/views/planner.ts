import { voltageTiers, type PlanRequest, type RecipeSummary, type VoltageTier } from '../api/types'

export type PlanOptions = Required<Pick<PlanRequest, 'amount' | 'maxVoltageTier'>> & { maxDepth: number; maxNodes: number }
export const defaultPlanOptions: PlanOptions = { amount: 1, maxVoltageTier: '', maxDepth: 6, maxNodes: 500 }
export type PlanChoices = { overrides: Record<string, string>; baseItems: string[] }
export const emptyPlanChoices: PlanChoices = { overrides: {}, baseItems: [] }

export function setRecipeOverride(choices: PlanChoices, entityId: string, recipeId?: string): PlanChoices {
  if (recipeId) return { ...choices, overrides: { ...choices.overrides, [entityId]: recipeId } }
  const overrides = { ...choices.overrides }
  delete overrides[entityId]
  return { ...choices, overrides }
}

export function toggleBaseItem(choices: PlanChoices, entityId: string): PlanChoices {
  return { ...choices, baseItems: choices.baseItems.includes(entityId)
    ? choices.baseItems.filter(id => id !== entityId) : [...choices.baseItems, entityId] }
}

export function makePlanRequest(target: string, lang: string, options: PlanOptions, choices: PlanChoices): PlanRequest {
  return { target, lang, ...options, baseItems: [...choices.baseItems], overrides: { ...choices.overrides } }
}

export function fitsVoltage(recipe: RecipeSummary, maxTier: PlanOptions['maxVoltageTier']) {
  return !maxTier || voltageTiers.indexOf(recipe.voltageTier as VoltageTier) <= voltageTiers.indexOf(maxTier)
}

// The planner tries yield-maximizing ingredient choices if its preferred choices yield nothing.
// Use the same upper bound so the picker doesn't offer recipes the server will reject.
export function hasPositiveYield(recipe: RecipeSummary, entityId: string) {
  let yieldTotal = (recipe.outputs ?? []).reduce((sum, output) =>
    sum + (output.key === entityId ? output.amount * output.chance : 0), 0)
  for (const input of recipe.inputs ?? []) {
    let best = -Infinity
    for (const choice of input.choices ?? []) {
      if (!choice.key) continue
      const keep = choice.consume === 'keep'
      const consumed = !keep && choice.key === entityId ? choice.amount * choice.chance : 0
      const contribution = (choice.returns ?? []).reduce((sum, stack) =>
        sum + (stack.key === entityId ? stack.amount * (keep ? 10000 : choice.chance) : 0), -consumed)
      best = Math.max(best, contribution)
    }
    if (best !== -Infinity) yieldTotal += best
  }
  return yieldTotal > 0
}
