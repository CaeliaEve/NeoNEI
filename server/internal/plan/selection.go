package plan

import (
	"cmp"
	"encoding/json"
	"slices"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

var tiers = []string{"ULV", "LV", "MV", "HV", "EV", "IV", "LuV", "ZPM", "UV", "UHV", "UEV", "UIV", "UMV", "UXV", "MAX"}
var defaultAdapters = []string{"gt5u", "vanilla_crafting", "tc4", "forestry", "enderio", "botania", "tconstruct",
	"avaritia", "bloodmagic", "railcraft", "buildcraft", "ae2", "witchery", "generic_nei"}

func tierRank(tier string) int { return slices.Index(tiers, tier) }

const recipeBatchSize = 16

type candidate struct {
	recipe       store.RecipeSummary
	rank         recipeRank
	choices      []dump.RecipeChoice
	yield        float64
	output       int // deterministic result, deterministic secondary, probabilistic result, probabilistic secondary
	fake         bool
	missingInput bool
}

type recipeRank struct {
	recycling, adapter, tier, order int
}

type rankedRecipe struct {
	id   string
	rank recipeRank
}

type recipeCandidates struct {
	ranked []rankedRecipe
	loaded []store.RecipeSummary
}

func (s *solver) selectRecipe(id string) (candidate, int, error) {
	var best candidate
	if r, override := s.overrides[id]; override {
		if err := s.loadChoiceKinds([]store.RecipeSummary{r}); err != nil {
			return best, 0, err
		}
		best = s.evaluate(r, id)
		if best.yield <= 0 {
			return best, 0, invalid("override recipe %q has no positive net yield for %q", r.ID, id)
		}
		return best, 1, nil
	}
	recipes := s.recipes[id]
	if recipes == nil {
		meta, err := s.ProducingRecipeMetadata(id, s.excluded, s.aboveVoltageTiers)
		if err != nil {
			return best, 0, err
		}
		recipes = &recipeCandidates{ranked: make([]rankedRecipe, len(meta))}
		for i, m := range meta {
			recipes.ranked[i] = rankedRecipe{m.ID, s.rank(m)}
		}
		slices.SortFunc(recipes.ranked, func(a, b rankedRecipe) int {
			return cmp.Or(compareRank(a.rank, 0, b.rank, 0), cmp.Compare(a.id, b.id))
		})
		s.recipes[id] = recipes
	}
	for i, meta := range recipes.ranked {
		// Assume the next unseen recipe is real and makes a deterministic result.
		// If it still loses on rank, every remaining recipe loses too. Leave exact
		// ties in play: their input quality can change the winner.
		if best.yield > 0 && !best.fake && compareRank(best.rank, best.output, meta.rank, 0) < 0 {
			break
		}
		if i == len(recipes.loaded) {
			end := min(i+recipeBatchSize, len(recipes.ranked))
			ids := make([]string, 0, end-i)
			for _, r := range recipes.ranked[i:end] {
				ids = append(ids, r.id)
			}
			batch, err := s.RecipeSummaries(ids)
			if err != nil {
				return best, 0, err
			}
			if err := s.loadChoiceKinds(batch); err != nil {
				return best, 0, err
			}
			recipes.loaded = append(recipes.loaded, batch...)
		}
		next := s.evaluate(recipes.loaded[i], id)
		if next.yield <= 0 {
			continue
		}
		next.rank = meta.rank
		if best.yield <= 0 || compareCandidates(next, best) < 0 {
			best = next
		}
	}
	return best, len(recipes.ranked), nil
}

func (s *solver) rank(meta store.RecipeMetadata) recipeRank {
	r := recipeRank{adapter: len(s.adapters), tier: -1, order: meta.Order}
	if rank, ok := s.adapters[meta.Adapter]; ok {
		r.adapter = rank
	}
	if strings.Contains(strings.ToLower(meta.Category), "recycling") {
		r.recycling = 1
	}
	if meta.VoltageTier != nil {
		r.tier = tierRank(*meta.VoltageTier)
	}
	return r
}

func compareRank(a recipeRank, aOutput int, b recipeRank, bOutput int) int {
	return cmp.Or(cmp.Compare(a.recycling, b.recycling), cmp.Compare(a.adapter, b.adapter),
		cmp.Compare(aOutput/2, bOutput/2), cmp.Compare(a.tier, b.tier), cmp.Compare(a.order, b.order))
}

func compareCandidates(a, b candidate) int {
	if a.fake != b.fake {
		if a.fake {
			return 1
		}
		return -1
	}
	if order := cmp.Or(compareRank(a.rank, a.output, b.rank, b.output), cmp.Compare(a.output, b.output)); order != 0 {
		return order
	}
	if a.missingInput != b.missingInput {
		if a.missingInput {
			return 1
		}
		return -1
	}
	return cmp.Or(cmp.Compare(len(a.recipe.Inputs), len(b.recipe.Inputs)), cmp.Compare(a.recipe.ID, b.recipe.ID))
}

func (s *solver) loadChoiceKinds(recipes []store.RecipeSummary) error {
	missing := map[string]bool{}
	for _, r := range recipes {
		for _, slot := range r.Inputs {
			for _, ch := range slot.Choices {
				if len(slot.Choices) == 1 && (ch.Consume == "keep" || expected(ch.Amount, ch.Chance) <= 0) {
					continue
				}
				if _, cached := s.kinds[ch.Key]; !cached && ch.Key != "" {
					missing[ch.Key] = true
				}
			}
		}
	}
	if len(missing) == 0 {
		return nil
	}
	found, err := s.EntityKinds(sortedKeys(missing))
	if err != nil {
		return err
	}
	for key := range missing {
		s.kinds[key] = found[key] // Cache misses as well as hits.
	}
	return nil
}

func (s *solver) choose(choices []dump.RecipeChoice, target string, maximizeYield bool) (best dump.RecipeChoice) {
	rank := func(key string) int {
		if s.ancestors[key] {
			return 3
		}
		if s.base[key] {
			return 0
		}
		if s.kinds[key] != "" {
			return 1
		}
		return 2
	}
	for _, choice := range choices {
		if choice.Key == "" {
			continue
		}
		if best.Key == "" {
			best = choice
			continue
		}
		order := cmp.Or(cmp.Compare(rank(choice.Key), rank(best.Key)), cmp.Compare(choice.Key, best.Key))
		if maximizeYield {
			order = cmp.Or(cmp.Compare(contribution(best, target), contribution(choice, target)), order)
		}
		if order < 0 {
			best = choice
		}
	}
	return best
}

func (s *solver) evaluate(r store.RecipeSummary, id string) candidate {
	c := candidate{recipe: r, choices: make([]dump.RecipeChoice, len(r.Inputs))}
	var properties struct {
		Fake bool `json:"fake"`
	}
	if json.Unmarshal(r.Properties, &properties) == nil {
		c.fake = properties.Fake
	}
	var outputYield float64
	rank := 4
	for _, out := range r.Outputs {
		if amount := expected(out.Amount, out.Chance); out.Key == id && amount > 0 {
			outputYield += amount
			rank = min(rank, outputRank(out.Chance, out.Role))
		}
	}
	evaluateChoices := func(maximizeYield bool) {
		c.yield, c.output, c.missingInput = outputYield, rank, false
		for i, slot := range r.Inputs {
			choice := s.choose(slot.Choices, id, maximizeYield)
			c.choices[i] = choice
			if choice.Key != "" && choice.Consume != "keep" && expected(choice.Amount, choice.Chance) > 0 && s.kinds[choice.Key] == "" {
				c.missingInput = true
			}
			c.yield += contribution(choice, id)
			for _, ret := range choice.Returns {
				if ret.Key == id && expected(ret.Amount, returnChance(choice)) > 0 {
					c.output = min(c.output, outputRank(returnChance(choice), "return"))
				}
			}
		}
	}
	evaluateChoices(false)
	if c.yield <= 0 {
		// An alternative may be required to produce a target returned by an input slot.
		evaluateChoices(true)
	}
	return c
}

func outputRank(chance int, role string) int {
	rank := 0
	if chance != 10000 {
		rank += 2
	}
	if role != "result" {
		rank++
	}
	return rank
}

func expected(amount int64, chance int) float64 {
	return float64(amount) * (float64(chance) / 10000)
}

func returnChance(choice dump.RecipeChoice) int {
	if choice.Consume == "keep" {
		return 10000
	}
	return choice.Chance
}

func contribution(choice dump.RecipeChoice, id string) float64 {
	var net float64
	if choice.Key == id && choice.Consume != "keep" {
		net -= expected(choice.Amount, choice.Chance)
	}
	for _, ret := range choice.Returns {
		if ret.Key == id {
			net += expected(ret.Amount, returnChance(choice))
		}
	}
	return net
}

func canProduce(r store.RecipeSummary, id string) bool {
	if id == "" {
		return false
	}
	for _, out := range r.Outputs {
		if out.Key == id && expected(out.Amount, out.Chance) > 0 {
			return true
		}
	}
	for _, slot := range r.Inputs {
		for _, choice := range slot.Choices {
			for _, ret := range choice.Returns {
				if ret.Key == id && expected(ret.Amount, returnChance(choice)) > 0 {
					return true
				}
			}
		}
	}
	return false
}
