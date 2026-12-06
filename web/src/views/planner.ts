import { voltageTiers, type FlowExpandRequest, type FlowMode, type FlowObjective, type FlowTimeUnit, type RecipeSummary, type VoltageTier } from '../api/types'

export type PlanOptions = {
  mode: FlowMode
  timeUnit: FlowTimeUnit
  objective: FlowObjective
  amount: number
  maxVoltageTier: VoltageTier | ''
  maxDepth: number
  maxNodes: number
}
export const defaultPlanOptions: PlanOptions = {
  mode: 'rate', timeUnit: 's', objective: 'min_eu', amount: 1, maxVoltageTier: '', maxDepth: 6, maxNodes: 64,
}
export type PlanChoices = { overrides: Record<string, string>; baseBus: string[] }
export const emptyPlanChoices: PlanChoices = { overrides: {}, baseBus: [] }

export function setRecipeOverride(choices: PlanChoices, entityId: string, recipeId?: string): PlanChoices {
  if (recipeId) return { ...choices, overrides: { ...choices.overrides, [entityId]: recipeId } }
  const overrides = { ...choices.overrides }
  delete overrides[entityId]
  return { ...choices, overrides }
}

export function toggleBaseItem(choices: PlanChoices, entityId: string): PlanChoices {
  return {
    ...choices,
    baseBus: choices.baseBus.includes(entityId)
      ? choices.baseBus.filter(id => id !== entityId) : [...choices.baseBus, entityId],
  }
}

export function makePlanRequest(target: string, lang: string, options: PlanOptions, choices: PlanChoices): FlowExpandRequest {
  return {
    target, lang, ...options,
    baseBus: [...choices.baseBus],
    overrides: { ...choices.overrides },
  }
}

export function fitsVoltage(recipe: RecipeSummary, maxTier: PlanOptions['maxVoltageTier']) {
  return !maxTier || voltageTiers.indexOf(recipe.voltageTier as VoltageTier) <= voltageTiers.indexOf(maxTier)
}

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
