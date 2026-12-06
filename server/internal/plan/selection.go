// Package plan solves production flows from a read-only recipe catalog.
package plan

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

type catalog interface {
	EntityKinds([]string) (map[string]string, error)
	ProducingRecipeMetadata(string, []string, []string) ([]store.RecipeMetadata, error)
	RecipeSummaries([]string) ([]store.RecipeSummary, error)
	GetRecipeSummary(string) (store.RecipeSummary, error)
	Hydrate(map[string]string, string) (map[string]store.ItemSummary, error)
}

var ErrInvalid = errors.New("invalid plan request")

func invalid(message string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(message, args...))
}

func set(ids []string) map[string]bool {
	m := make(map[string]bool, len(ids))
	for _, id := range ids {
		m[id] = true
	}
	return m
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for id := range m {
		keys = append(keys, id)
	}
	slices.Sort(keys)
	return keys
}

var defaultAdapters = []string{"gt5u", "vanilla_crafting", "tc4", "forestry", "enderio", "botania", "tconstruct",
	"avaritia", "bloodmagic", "railcraft", "buildcraft", "ae2", "witchery", "generic_nei"}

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

type selectorConfig struct {
	excluded, aboveVoltageTiers []string
	adapters                    map[string]int
	base                        map[string]bool
	overrides                   map[string]store.RecipeSummary
}

type recipeSelector struct {
	catalog
	selectorConfig
	recipes map[string]*recipeCandidates
	kinds   map[string]string
}

func newRecipeSelector(db catalog, cfg selectorConfig) *recipeSelector {
	if len(cfg.adapters) == 0 {
		cfg.adapters = make(map[string]int, len(defaultAdapters))
		for i, adapter := range defaultAdapters {
			cfg.adapters[adapter] = i
		}
	}
	return &recipeSelector{
		catalog: db, selectorConfig: cfg, recipes: make(map[string]*recipeCandidates), kinds: make(map[string]string),
	}
}

func (s *recipeSelector) selectBest(id string, avoid map[string]bool) (candidate, int, error) {
	ranked, count, err := s.listCandidates(id, 1, avoid)
	if len(ranked) == 0 {
		return candidate{}, count, err
	}
	return ranked[0], count, err
}

// listCandidates ranks positive-yield recipes and returns the producer count
// before yield filtering. A nonpositive limit lists all eligible candidates.
func (s *recipeSelector) listCandidates(id string, limit int, avoid map[string]bool) ([]candidate, int, error) {
	if r, override := s.overrides[id]; override {
		if err := s.loadChoiceKinds([]store.RecipeSummary{r}); err != nil {
			return nil, 0, err
		}
		c := s.evaluate(r, id, avoid)
		if c.yield <= 0 {
			return nil, 0, invalid("override recipe %q has no positive net yield for %q", r.ID, id)
		}
		return []candidate{c}, 1, nil
	}
	recipes := s.recipes[id]
	if recipes == nil {
		meta, err := s.ProducingRecipeMetadata(id, s.excluded, s.aboveVoltageTiers)
		if err != nil {
			return nil, 0, err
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
	var ranked []candidate
	for i, meta := range recipes.ranked {
		// Even if the next unseen recipe is real and deterministic, strict
		// rank losses cannot improve the list. Exact ties can on input quality.
		if limit > 0 && len(ranked) == limit {
			last := ranked[limit-1]
			if !last.fake && compareRank(last.rank, last.output, meta.rank, 0) < 0 {
				break
			}
		}
		if i == len(recipes.loaded) {
			end := min(i+recipeBatchSize, len(recipes.ranked))
			ids := make([]string, 0, end-i)
			for _, r := range recipes.ranked[i:end] {
				ids = append(ids, r.id)
			}
			batch, err := s.RecipeSummaries(ids)
			if err != nil {
				return nil, 0, err
			}
			if err := s.loadChoiceKinds(batch); err != nil {
				return nil, 0, err
			}
			recipes.loaded = append(recipes.loaded, batch...)
		}
		next := s.evaluate(recipes.loaded[i], id, avoid)
		if next.yield <= 0 {
			continue
		}
		next.rank = meta.rank
		if limit <= 0 {
			ranked = append(ranked, next)
			continue
		}
		at, _ := slices.BinarySearchFunc(ranked, next, compareCandidates)
		if at < limit {
			ranked = slices.Insert(ranked, at, next)
			if len(ranked) > limit {
				ranked = slices.Delete(ranked, limit, len(ranked))
			}
		}
	}
	if limit <= 0 {
		slices.SortFunc(ranked, compareCandidates)
	}
	return ranked, len(recipes.ranked), nil
}

func (s *recipeSelector) rank(meta store.RecipeMetadata) recipeRank {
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

func (s *recipeSelector) loadChoiceKinds(recipes []store.RecipeSummary) error {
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

func (s *recipeSelector) choose(choices []dump.RecipeChoice, target string, avoid map[string]bool, maximizeYield bool) (best dump.RecipeChoice) {
	rank := func(key string) int {
		if avoid[key] {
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

func (s *recipeSelector) defaultChoices(r store.RecipeSummary, target string, avoid map[string]bool) ([]dump.RecipeChoice, error) {
	if err := s.loadChoiceKinds([]store.RecipeSummary{r}); err != nil {
		return nil, err
	}
	return s.evaluate(r, target, avoid).choices, nil
}

func (s *recipeSelector) evaluate(r store.RecipeSummary, id string, avoid map[string]bool) candidate {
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
			choice := s.choose(slot.Choices, id, avoid, maximizeYield)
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
