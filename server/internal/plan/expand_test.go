package plan

import (
	"errors"
	"fmt"
	"math"
	"slices"
	"testing"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

type expandTestCatalog struct {
	recipes []store.RecipeSummary
	kinds   map[string]string
}

func (c *expandTestCatalog) EntityKinds(ids []string) (map[string]string, error) {
	kinds := make(map[string]string, len(ids))
	for _, id := range ids {
		kinds[id] = c.kinds[id]
	}
	return kinds, nil
}

func (c *expandTestCatalog) ProducingRecipeMetadata(id string, excluded, above []string) ([]store.RecipeMetadata, error) {
	var rows []store.RecipeMetadata
	for _, r := range c.recipes {
		if canProduce(r, id) && !slices.Contains(excluded, r.Category) &&
			(r.VoltageTier == nil || !slices.Contains(above, *r.VoltageTier)) {
			rows = append(rows, store.RecipeMetadata{ID: r.ID, Category: r.Category, Adapter: r.Adapter, VoltageTier: r.VoltageTier, Order: r.Order})
		}
	}
	return rows, nil
}

func (c *expandTestCatalog) GetRecipeSummary(id string) (store.RecipeSummary, error) {
	for _, r := range c.recipes {
		if r.ID == id {
			return r, nil
		}
	}
	return store.RecipeSummary{}, store.ErrNotFound
}

func (c *expandTestCatalog) RecipeSummaries(ids []string) ([]store.RecipeSummary, error) {
	recipes := make([]store.RecipeSummary, 0, len(ids))
	for _, id := range ids {
		r, err := c.GetRecipeSummary(id)
		if err != nil {
			return nil, err
		}
		recipes = append(recipes, r)
	}
	return recipes, nil
}

func (c *expandTestCatalog) Hydrate(refs map[string]string, lang string) (map[string]store.ItemSummary, error) {
	items := make(map[string]store.ItemSummary, len(refs))
	for id, kind := range refs {
		items[id] = store.ItemSummary{ID: id, Kind: kind, Locale: lang}
	}
	return items, nil
}

func expandPtr[T any](v T) *T { return &v }

func expandRecipe(id string, inputs, outputs []string) store.RecipeSummary {
	r := store.RecipeSummary{ID: id, Recipe: dump.Recipe{
		Category: "factory", Adapter: "gt5u", VoltageTier: expandPtr("LV"),
		EUPerTick: expandPtr[int64](30), DurationTicks: expandPtr[int64](20),
	}}
	for i, id := range inputs {
		r.Inputs = append(r.Inputs, dump.RecipeInput{Slot: i, Kind: "item", Choices: []dump.RecipeChoice{
			{Key: id, Amount: 1, Consume: "consume", Chance: 10000},
		}})
	}
	for i, id := range outputs {
		r.Outputs = append(r.Outputs, dump.RecipeOutput{Slot: i, Key: id, Kind: "item", Amount: 1, Chance: 10000, Role: "result"})
	}
	return r
}

func expandCatalog(recipes ...store.RecipeSummary) *expandTestCatalog {
	db := &expandTestCatalog{recipes: recipes, kinds: map[string]string{}}
	for _, r := range recipes {
		for _, input := range r.Inputs {
			for _, ch := range input.Choices {
				db.kinds[ch.Key] = input.Kind
				for _, ret := range ch.Returns {
					db.kinds[ret.Key] = ret.Kind
				}
			}
		}
		for _, out := range r.Outputs {
			db.kinds[out.Key] = out.Kind
		}
	}
	return db
}

func requireExpansion(t *testing.T, db catalog, req ExpandRequest, wantRecipes ...string) *ExpandResult {
	t.Helper()
	res, err := Expand(db, req)
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, node := range res.Graph.Nodes {
		ids = append(ids, node.RecipeID)
	}
	if !slices.Equal(ids, wantRecipes) || res.Solution == nil || res.Solution.Status != "optimal" {
		t.Fatalf("recipes %v, want %v; solution %+v", ids, wantRecipes, res.Solution)
	}
	return res
}

func TestExpandBreadthFirstDeduplicatesRecipes(t *testing.T) {
	left := expandRecipe("left", []string{"steel"}, []string{"plate"})
	right := expandRecipe("right", []string{"steel"}, []string{"rod"})
	steel := expandRecipe("steel", []string{"ore"}, []string{"steel"})
	res := requireExpansion(t, expandCatalog(left, right, steel), ExpandRequest{
		Target: "ignored", Amount: -1, Targets: []FlowTarget{{"plate", 2}, {"rod", 3}},
	}, "left", "right", "steel")
	if res.Truncated || len(res.Solution.Edges) != 2 || res.Solution.Nodes[2].Runs != 5 {
		t.Fatalf("shared producer did not serve both branches: %+v", res.Solution)
	}
	if got := res.Solution.RawInputs; len(got) != 1 || got[0].EntityID != "ore" || got[0].Amount != 5 {
		t.Fatalf("raw inputs = %+v", got)
	}
}

func TestExpandReusesCoProductsAndContainerReturns(t *testing.T) {
	tower := expandRecipe("tower", []string{"filled"}, []string{"light", "heavy"})
	tower.Category = "gt.recipe.distillationtower"
	tower.Outputs[1].Role = "byproduct"
	tower.Inputs[0].Choices[0].Returns = []dump.ReturnStack{{Key: "empty", Kind: "item", Amount: 1}}
	consumer := expandRecipe("consumer", []string{"heavy", "empty"}, []string{"plastic"})
	heavy := expandRecipe("heavy-alone", []string{"ore"}, []string{"heavy"})
	empty := expandRecipe("empty-alone", []string{"ore"}, []string{"empty"})
	db := expandCatalog(tower, consumer, heavy, empty)
	req := ExpandRequest{Targets: []FlowTarget{{"light", 1}, {"plastic", 1}}}

	res := requireExpansion(t, db, req, "tower", "consumer")
	if res.Truncated || len(res.Solution.Edges) != 2 || len(res.Solution.RawInputs) != 1 ||
		res.Solution.RawInputs[0].EntityID != "filled" || res.Graph.Nodes[0].Machine.Preset != "distillation_tower" {
		t.Fatalf("co-products were not reused: %+v", res)
	}
	req.Overrides = map[string]string{"heavy": "heavy-alone", "empty": "tower"}
	requireExpansion(t, db, req, "tower", "consumer", "heavy-alone")
	req.Overrides = nil
	req.Nodes = []FlowNodeInput{{ID: "custom", RecipeID: "tower"}}
	res = requireExpansion(t, db, req, "tower", "consumer")
	if res.Graph.Nodes[0].ID != "custom" {
		t.Fatalf("existing node was replaced: %+v", res.Graph.Nodes)
	}
}

func TestExpandCyclesSolveAlgebraically(t *testing.T) {
	main := expandRecipe("main", []string{"a"}, []string{"b", "c"})
	main.Inputs[0].Choices[0].Amount, main.Outputs[0].Amount = 100, 95
	recovery := expandRecipe("recovery", []string{"b"}, []string{"a"})
	recovery.Inputs[0].Choices[0].Amount, recovery.Outputs[0].Amount = 95, 95

	res := requireExpansion(t, expandCatalog(main, recovery), ExpandRequest{
		Target: "c", Amount: 2, MaxInputs: map[string]float64{"c": 0},
	}, "main", "recovery")
	sol := res.Solution
	if res.Truncated || len(sol.Cycles) != 1 || len(sol.Edges) != 2 || len(sol.StartupSeeds) == 0 {
		t.Fatalf("loop was not closed: %+v", sol)
	}
	if len(sol.RawInputs) != 1 || sol.RawInputs[0].EntityID != "a" ||
		math.Abs(sol.RawInputs[0].Amount-10) > 1e-8 || math.Abs(sol.RawInputs[0].RecycledAmount-190) > 1e-8 {
		t.Fatalf("expected 10 makeup and 190 recycled units: %+v", sol.RawInputs)
	}
}

func TestExpandSinglePort(t *testing.T) {
	final := expandRecipe("final", []string{"part"}, []string{"product"})
	best := expandRecipe("best", []string{"base"}, []string{"part"})
	explicit := expandRecipe("explicit", []string{"intermediate"}, []string{"part"})
	explicit.Order = 1
	upstream := expandRecipe("upstream", nil, []string{"intermediate"})
	db := expandCatalog(final, best, explicit, upstream)
	nodes := make([]FlowNodeInput, 1, 2)
	nodes[0] = FlowNodeInput{ID: "n2", RecipeID: "final", Machine: MachineConfig{VoltageTier: "MV"}}
	req := ExpandRequest{Target: "product", ExpandEntityID: "part", Nodes: nodes}

	res := requireExpansion(t, db, req, "final", "best")
	if res.Graph.Nodes[0].Machine != nodes[0].Machine || res.Graph.Nodes[1].ID == nodes[0].ID ||
		nodes[:2][1].RecipeID != "" || len(res.Solution.Edges) != 1 ||
		!slices.Equal(res.Graph.Targets, []FlowTarget{{"product", 1}}) {
		t.Fatalf("unexpected single-port graph: %+v", res)
	}
	req.RecipeID = "explicit"
	res = requireExpansion(t, db, req, "final", "explicit")
	if len(res.Solution.RawInputs) != 1 || res.Solution.RawInputs[0].EntityID != "intermediate" {
		t.Fatalf("single-port mode expanded an upstream dependency: %+v", res.Solution.RawInputs)
	}
	req.Nodes = res.Graph.Nodes
	requireExpansion(t, db, req, "final", "explicit")
	req.ExpandEntityID, req.RecipeID = "", ""
	requireExpansion(t, db, req, "final", "explicit", "upstream")
}

func TestExpandPreservesChoicesForIntermediateReturns(t *testing.T) {
	final := expandRecipe("final", []string{"empty"}, []string{"product"})
	fill := expandRecipe("fill", nil, []string{"aa-filled"})
	recover := expandRecipe("recover", []string{"aa-filled"}, []string{"byproduct"})
	recover.Inputs[0].Choices = append(recover.Inputs[0].Choices, dump.RecipeChoice{
		Key: "zz-filled", Amount: 1, Consume: "consume", Chance: 10000,
		Returns: []dump.ReturnStack{{Key: "empty", Kind: "item", Amount: 1}},
	})
	db := expandCatalog(final, recover, fill)

	res := requireExpansion(t, db, ExpandRequest{Target: "product"}, "final", "recover")
	if len(res.Solution.Edges) != 1 || res.Solution.Edges[0].EntityID != "empty" ||
		len(res.Solution.RawInputs) != 1 || res.Solution.RawInputs[0].EntityID != "zz-filled" {
		t.Fatalf("solver did not use the selected recipe input: %+v", res.Solution)
	}
	requireExpansion(t, db, ExpandRequest{Target: "product", Nodes: res.Graph.Nodes}, "final", "recover")
}

func TestExpandCandidatesRankFilterPreviewAndHydrate(t *testing.T) {
	fake := expandRecipe("fake", nil, []string{"part"})
	fake.Properties = []byte(`{"fake":true}`)
	fake.Adapter = "other"
	preferred := expandRecipe("preferred", []string{"input"}, []string{"part", "extra"})
	preferred.Adapter, preferred.Order = "other", 2
	preferred.Inputs[0].Choices = append(preferred.Inputs[0].Choices, dump.RecipeChoice{
		Key: "unselected", Amount: 1, Consume: "consume", Chance: 10000,
		Returns: []dump.ReturnStack{{Key: "returned", Kind: "item", Amount: 1}},
	})
	fallback := expandRecipe("fallback", nil, []string{"part"})
	fallback.Outputs[0].Amount, fallback.Outputs[0].Chance = 3, 5000
	high := expandRecipe("high", nil, []string{"part"})
	high.Adapter, high.VoltageTier = "other", expandPtr("EV")
	excluded := expandRecipe("excluded", nil, []string{"part"})
	excluded.Adapter, excluded.Category = "other", "excluded"
	db := expandCatalog(fake, preferred, fallback, high, excluded)
	req := ExpandRequest{
		CandidatesOnly: true, ExpandEntityID: "part", MaxVoltageTier: "MV", DefaultPreset: "lcr", DefaultCoil: "kanthal",
		ExcludeCategories: []string{"excluded"}, PreferAdapters: []string{"other"}, Lang: "zh_CN",
	}
	res, err := Expand(db, req)
	if err != nil {
		t.Fatal(err)
	}
	if res.Solution != nil || res.TotalCandidates != 3 || len(res.Candidates) != 3 ||
		res.Candidates[0].RecipeID != "preferred" || res.Candidates[1].RecipeID != "fallback" ||
		res.Candidates[2].RecipeID != "fake" || !res.Candidates[2].Fake {
		t.Fatalf("unexpected ranked previews: %+v", res)
	}
	first := res.Candidates[0]
	if first.NetYield != 1 || first.CategoryID != preferred.Category || first.Adapter != "other" ||
		first.Recipe.ID != preferred.ID || *first.VoltageTier != "LV" || *first.EUPerTick != 30 || *first.DurationTicks != 20 ||
		first.Overclock.Preset != "lcr" || first.Overclock.VoltageTier != "MV" || first.Overclock.CoilTier != "kanthal" ||
		first.Overclock.EUPerTick != 120 || first.Overclock.DurationTicks != 5 {
		t.Fatalf("unexpected candidate metadata or overclock: %+v", first)
	}
	if !res.Candidates[1].Probabilistic || res.Candidates[1].NetYield != 1.5 {
		t.Fatalf("unexpected probabilistic yield: %+v", res.Candidates[1])
	}
	for _, id := range []string{"part", "input", "extra", "unselected", "returned"} {
		if item := res.Entities[id]; item.ID != id || item.Locale != "zh_CN" {
			t.Fatalf("entity %q was not hydrated in the requested language: %+v", id, item)
		}
	}
	req.CandidateLimit = 1
	limited, err := Expand(db, req)
	if err != nil || len(limited.Candidates) != 1 || limited.Candidates[0].RecipeID != "preferred" || limited.TotalCandidates != 3 {
		t.Fatalf("limited candidates = %+v, err = %v", limited, err)
	}
}

func TestExpandUsesDefaultCandidateLimit(t *testing.T) {
	var recipes []store.RecipeSummary
	for i := range 21 {
		r := expandRecipe(fmt.Sprintf("producer%d", i), nil, []string{"part"})
		r.Order = i
		recipes = append(recipes, r)
	}
	res, err := Expand(expandCatalog(recipes...), ExpandRequest{ExpandEntityID: "part", CandidatesOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	if res.TotalCandidates != 21 || len(res.Candidates) != 20 || res.Candidates[19].RecipeID != "producer19" {
		t.Fatalf("got %d of %d candidates, want first 20 of 21", len(res.Candidates), res.TotalCandidates)
	}
}

func TestExpandBaseBusBoundsAndFilters(t *testing.T) {
	finish := expandRecipe("finish", []string{"part", "tool"}, []string{"product"})
	finish.Inputs[1].Choices[0].Consume = "keep"
	part := expandRecipe("part", []string{"ore"}, []string{"part"})
	part.Category = "gt.recipe.blastfurnace"
	fallback := expandRecipe("fallback", []string{"ore"}, []string{"part"})
	fallback.Category, fallback.Adapter = "alternative", "generic_nei"
	high := expandRecipe("high", []string{"ore"}, []string{"part"})
	high.Adapter, high.VoltageTier = "preferred", expandPtr("HV")
	tool := expandRecipe("tool", nil, []string{"tool"})
	db := expandCatalog(finish, part, fallback, high, tool)
	for _, tc := range []struct {
		name      string
		edit      func(*ExpandRequest)
		recipes   []string
		truncated bool
		rawSource string
	}{
		{"base bus", func(r *ExpandRequest) { r.BaseBus = []string{"part"} }, []string{"finish"}, false, "base_bus"},
		{"depth limit", func(r *ExpandRequest) { r.MaxDepth = expandPtr(1) }, []string{"finish"}, true, "open_port"},
		{"node limit", func(r *ExpandRequest) { r.MaxNodes = expandPtr(1) }, []string{"finish"}, true, "open_port"},
		{"voltage limit", func(r *ExpandRequest) {
			r.MaxVoltageTier, r.PreferAdapters = "MV", []string{"preferred", "gt5u"}
		}, []string{"finish", "part"}, false, "open_port"},
		{"category exclusion", func(r *ExpandRequest) {
			r.ExcludeCategories = []string{part.Category}
		}, []string{"finish", "fallback"}, false, "open_port"},
		{"override", func(r *ExpandRequest) {
			r.Overrides = map[string]string{"part": "fallback"}
			r.ExcludeCategories = []string{fallback.Category}
		}, []string{"finish", "fallback"}, false, "open_port"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := ExpandRequest{Target: "product"}
			tc.edit(&req)
			res := requireExpansion(t, db, req, tc.recipes...)
			if res.Truncated != tc.truncated || len(res.Solution.RawInputs) != 1 || res.Solution.RawInputs[0].Source != tc.rawSource {
				t.Fatalf("truncated = %t, raw inputs = %+v", res.Truncated, res.Solution.RawInputs)
			}
		})
	}

	res := requireExpansion(t, db, ExpandRequest{Target: "product", DefaultPreset: "lcr", MaxVoltageTier: "MV", DefaultCoil: "kanthal"},
		"finish", "part")
	for _, node := range res.Graph.Nodes {
		if want := (MachineConfig{Preset: "lcr", VoltageTier: "MV", CoilTier: "kanthal"}); node.Machine != want {
			t.Errorf("machine config = %+v, want %+v", node.Machine, want)
		}
	}
}

func TestExpandDefaultLimits(t *testing.T) {
	for _, tc := range []struct {
		name        string
		count, want int
	}{{"depth", 8, 6}, {"nodes", 65, 64}} {
		t.Run(tc.name, func(t *testing.T) {
			var recipes []store.RecipeSummary
			var targets []FlowTarget
			for i := range tc.count {
				id := fmt.Sprintf("product%d", i)
				var inputs []string
				if tc.name == "depth" && i+1 < tc.count {
					inputs = []string{fmt.Sprintf("product%d", i+1)}
				}
				recipes = append(recipes, expandRecipe(id, inputs, []string{id}))
				if i == 0 || tc.name == "nodes" {
					targets = append(targets, FlowTarget{id, 1})
				}
			}
			res, err := Expand(expandCatalog(recipes...), ExpandRequest{Targets: targets})
			if err != nil {
				t.Fatal(err)
			}
			if !res.Truncated || len(res.Graph.Nodes) != tc.want || res.Solution.Status != "optimal" {
				t.Fatalf("truncated = %t, nodes = %d, status = %s", res.Truncated, len(res.Graph.Nodes), res.Solution.Status)
			}
		})
	}
}

func TestExpandValidation(t *testing.T) {
	out := expandRecipe("out-recipe", []string{"ore"}, []string{"out"})
	zero := expandRecipe("zero", []string{"out"}, []string{"out"})
	negative := expandRecipe("negative", []string{"out"}, []string{"out"})
	negative.Inputs[0].Choices[0].Amount = 2
	db := expandCatalog(out, zero, negative)
	for _, tc := range []struct {
		name string
		edit func(*ExpandRequest)
		want error
	}{
		{"maxDepth low", func(r *ExpandRequest) { r.MaxDepth = expandPtr(0) }, ErrInvalid},
		{"maxDepth high", func(r *ExpandRequest) { r.MaxDepth = expandPtr(13) }, ErrInvalid},
		{"maxNodes low", func(r *ExpandRequest) { r.MaxNodes = expandPtr(0) }, ErrInvalid},
		{"maxNodes high", func(r *ExpandRequest) { r.MaxNodes = expandPtr(257) }, ErrInvalid},
		{"candidateLimit low", func(r *ExpandRequest) { r.CandidateLimit = -1 }, ErrInvalid},
		{"candidateLimit high", func(r *ExpandRequest) { r.CandidateLimit = 101 }, ErrInvalid},
		{"voltage", func(r *ExpandRequest) { r.MaxVoltageTier = "invalid" }, ErrInvalid},
		{"preset", func(r *ExpandRequest) { r.DefaultPreset = "invalid" }, ErrInvalid},
		{"coil", func(r *ExpandRequest) { r.DefaultCoil = "invalid" }, ErrInvalid},
		{"missing override", func(r *ExpandRequest) { r.Overrides = map[string]string{"out": "missing"} }, ErrInvalid},
		{"wrong override output", func(r *ExpandRequest) { r.Overrides = map[string]string{"ore": "out-recipe"} }, ErrInvalid},
		{"zero net override", func(r *ExpandRequest) { r.Overrides = map[string]string{"out": "zero"} }, ErrInvalid},
		{"unused negative override", func(r *ExpandRequest) {
			r.Target, r.Overrides = "ore", map[string]string{"out": "negative"}
		}, ErrInvalid},
		{"unknown target", func(r *ExpandRequest) { r.Target = "unknown" }, store.ErrNotFound},
		{"unknown target among known", func(r *ExpandRequest) {
			r.Targets = []FlowTarget{{"out", 1}, {"unknown", 1}}
		}, store.ErrNotFound},
		{"duplicate target", func(r *ExpandRequest) { r.Targets = []FlowTarget{{"out", 1}, {"out", 2}} }, ErrInvalid},
		{"no target", func(r *ExpandRequest) { r.Target = "" }, ErrInvalid},
		{"invalid shorthand amount", func(r *ExpandRequest) { r.Amount = math.Inf(1) }, ErrInvalid},
		{"zero explicit amount", func(r *ExpandRequest) { r.Targets = []FlowTarget{{"out", 0}} }, ErrInvalid},
		{"unknown open port", func(r *ExpandRequest) { r.ExpandEntityID = "unknown" }, store.ErrNotFound},
		{"unknown preview target", func(r *ExpandRequest) {
			r.ExpandEntityID, r.Target, r.CandidatesOnly = "out", "unknown", true
		}, store.ErrNotFound},
		{"unknown explicit recipe", func(r *ExpandRequest) { r.ExpandEntityID, r.RecipeID = "out", "missing" }, ErrInvalid},
		{"explicit recipe with zero yield", func(r *ExpandRequest) { r.ExpandEntityID, r.RecipeID = "out", "zero" }, ErrInvalid},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := ExpandRequest{Target: "out"}
			tc.edit(&req)
			if res, err := Expand(db, req); res != nil || !errors.Is(err, tc.want) {
				t.Fatalf("Expand returned %+v, %v; want %v", res, err, tc.want)
			}
		})
	}
}
