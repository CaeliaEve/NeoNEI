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

type testCatalog struct {
	kinds      map[string]string
	recipes    []store.RecipeSummary
	batches    [][]string
	hydrations int
	lang       string
}

func ptr[T any](v T) *T { return &v }

func (c *testCatalog) EntityKinds(ids []string) (map[string]string, error) {
	out := make(map[string]string)
	for _, id := range ids {
		if k, found := c.kinds[id]; found {
			out[id] = k
		}
	}
	return out, nil
}

func (c *testCatalog) ProducingRecipeMetadata(id string, excluded, aboveVoltageTiers []string) ([]store.RecipeMetadata, error) {
	var out []store.RecipeMetadata
	for _, r := range c.recipes {
		if slices.Contains(excluded, r.Category) || (r.VoltageTier != nil && slices.Contains(aboveVoltageTiers, *r.VoltageTier)) {
			continue
		}
		produces := slices.ContainsFunc(r.Outputs, func(out dump.RecipeOutput) bool { return out.Key == id }) ||
			slices.ContainsFunc(r.Inputs, func(slot dump.RecipeInput) bool {
				return slices.ContainsFunc(slot.Choices, func(choice dump.RecipeChoice) bool {
					return slices.ContainsFunc(choice.Returns, func(ret dump.ReturnStack) bool { return ret.Key == id })
				})
			})
		if produces {
			out = append(out, store.RecipeMetadata{ID: r.ID, Category: r.Category, Adapter: r.Adapter, VoltageTier: r.VoltageTier, Order: r.Order})
		}
	}
	return out, nil
}

func (c *testCatalog) RecipeSummaries(ids []string) ([]store.RecipeSummary, error) {
	c.batches = append(c.batches, slices.Clone(ids))
	out := make([]store.RecipeSummary, 0, len(ids))
	for _, id := range ids {
		r, err := c.GetRecipeSummary(id)
		if err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, nil
}

func (c *testCatalog) GetRecipeSummary(id string) (store.RecipeSummary, error) {
	for _, r := range c.recipes {
		if r.ID == id {
			return r, nil
		}
	}
	return store.RecipeSummary{}, store.ErrNotFound
}

func (c *testCatalog) Hydrate(refs map[string]string, lang string) (map[string]store.ItemSummary, error) {
	c.hydrations++
	c.lang = lang
	out := make(map[string]store.ItemSummary, len(refs))
	for id, kind := range refs {
		out[id] = store.ItemSummary{ID: id, Kind: kind}
	}
	return out, nil
}

func choice(id string, amount int64) dump.RecipeChoice {
	return dump.RecipeChoice{Key: id, Amount: amount, Consume: "consume", Chance: 10000}
}

func slot(choices ...dump.RecipeChoice) dump.RecipeInput {
	return dump.RecipeInput{Kind: "item", Choices: choices}
}

func product(id string, amount int64) dump.RecipeOutput {
	return dump.RecipeOutput{Key: id, Kind: "item", Role: "result", Chance: 10000, Amount: amount}
}

func recipe(id, category, adapter, tier string, target dump.RecipeOutput, inputs ...dump.RecipeInput) store.RecipeSummary {
	return store.RecipeSummary{ID: id, Recipe: dump.Recipe{
		Category: category, Adapter: adapter, VoltageTier: ptr(tier), Inputs: inputs, Outputs: []dump.RecipeOutput{target},
	}}
}

func build(t *testing.T, db *testCatalog, req Request) *Result {
	t.Helper()
	got, err := Build(db, req)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestProductionAccounting(t *testing.T) {
	keep := func(n int64) dump.RecipeInput {
		return slot(dump.RecipeChoice{Key: "mold", Amount: n, Consume: "keep"})
	}
	bucket := choice("bucket_of_flux", 1)
	bucket.Returns = []dump.ReturnStack{{Key: "bucket", Kind: "item", Amount: 1}}
	root := recipe("rotor_recipe", "forge", "gt5u", "MV", product("rotor", 2),
		slot(choice("steel", 2)), keep(1), slot(bucket))
	root.Inputs = append(root.Inputs, slot(dump.RecipeChoice{Key: "circuit", Consume: "keep"}))
	root.DurationTicks, root.EUPerTick = ptr(int64(20)), ptr(int64(32))
	root.Outputs = append(root.Outputs, dump.RecipeOutput{Key: "scrap", Kind: "item", Role: "byproduct", Amount: 2, Chance: 5000})
	steel := recipe("steel_recipe", "forge", "gt5u", "LV", product("steel", 2), slot(choice("ore", 3)), keep(2),
		dump.RecipeInput{Kind: "fluid", Choices: []dump.RecipeChoice{{Key: "acid", Amount: 8, Consume: "chance", Chance: 2500}}})
	steel.DurationTicks, steel.EUPerTick = ptr(int64(10)), ptr(int64(16))
	db := &testCatalog{kinds: map[string]string{"rotor": "item"}, recipes: []store.RecipeSummary{root, steel}}
	got := build(t, db, Request{Target: "rotor", Amount: 5, Lang: "zh_CN"})
	if got.Truncated || got.Root.Status != "crafted" || got.Root.Runs != 2.5 || got.Root.TotalEU != 1600 ||
		got.Root.AlternativeCount != 1 || len(got.Root.Children) != 2 || got.Root.Children[0].Runs != 2.5 ||
		got.Root.Children[0].Status != "crafted" || len(got.Root.Children[0].Children) != 2 {
		t.Fatalf("tree: %+v", got.Root)
	}
	raw := []Material{{"acid", "fluid", 5}, {"bucket_of_flux", "item", 2.5}, {"ore", "item", 7.5}}
	catalysts := []Material{{"circuit", "item", 1}, {"mold", "item", 2}}
	byproducts := []Material{{"bucket", "item", 2.5}, {"scrap", "item", 2.5}}
	if !slices.Equal(got.RawInputs, raw) || !slices.Equal(got.Catalysts, catalysts) || !slices.Equal(got.Byproducts, byproducts) {
		t.Fatalf("accounting: raw=%+v catalysts=%+v byproducts=%+v", got.RawInputs, got.Catalysts, got.Byproducts)
	}
	if !slices.Equal(got.Machines, []Machine{{"forge", "gt5u", 5, 75, 2000, "MV"}}) {
		t.Fatalf("machines: %+v", got.Machines)
	}
	if db.hydrations != 1 || db.lang != "zh_CN" || len(got.Entities) != 9 ||
		got.Entities["acid"].Kind != "fluid" || got.Entities["bucket"].ID != "bucket" || got.Entities["mold"].ID != "mold" {
		t.Fatalf("hydration (%d calls in %q): %+v", db.hydrations, db.lang, got.Entities)
	}
}

func TestSelectionFiltersAndOverrides(t *testing.T) {
	target := product("target", 1)
	pureLoop := recipe("pure_self", "craft", "gt5u", "ULV", target, slot(choice("target", 1)))
	high := recipe("high", "high", "gt5u", "HV", target)
	low := recipe("low", "low", "vanilla_crafting", "LV", target)
	recycle := recipe("recycle", "part_recycling", "gt5u", "ULV", target)
	other := recipe("other", "other", "gt5u", "ULV", product("unrelated", 1))
	db := &testCatalog{kinds: map[string]string{"target": "item"}, recipes: []store.RecipeSummary{recycle, low, pureLoop, high, other}}
	for _, tc := range []struct {
		label  string
		req    Request
		status string
		id     string
		count  int
	}{
		{"defaults", Request{}, "crafted", "high", 4},
		{"tier cap", Request{MaxVoltageTier: "LV"}, "crafted", "low", 3},
		{"exclude", Request{ExcludeCategories: []string{"high"}}, "crafted", "low", 3},
		{"adapter preference", Request{PreferAdapters: []string{"vanilla_crafting", "gt5u"}}, "crafted", "low", 4},
		{"recycling as fallback", Request{ExcludeCategories: []string{"high", "low"}}, "crafted", "recycle", 2},
		{"pure loop cannot craft", Request{ExcludeCategories: []string{"high", "low", "part_recycling"}}, "raw", "", 1},
		{"override wins", Request{MaxVoltageTier: "LV", ExcludeCategories: []string{"high"},
			Overrides: map[string]string{"target": "high"}}, "crafted", "high", 1},
		{"base bypasses recipes", Request{BaseItems: []string{"target"}}, "base", "", 0},
	} {
		t.Run(tc.label, func(t *testing.T) {
			tc.req.Target = "target"
			got := build(t, db, tc.req)
			if got.Root.Status != tc.status || got.Root.RecipeID != tc.id || got.Root.AlternativeCount != tc.count {
				t.Fatalf("want %s %s (%d): %+v", tc.status, tc.id, tc.count, got.Root)
			}
		})
	}
	for _, id := range []string{"missing", "other", "pure_self"} {
		if _, err := Build(db, Request{Target: "target", Overrides: map[string]string{"target": id}}); !errors.Is(err, ErrInvalid) {
			t.Errorf("override %s: %v", id, err)
		}
	}
}

func TestRankingTies(t *testing.T) {
	out := product("target", 2)
	for _, label := range []string{"probability", "role", "voltage", "slots", "order", "id", "catalog inputs"} {
		t.Run(label, func(t *testing.T) {
			best := recipe("a", "factory", "gt5u", "LV", out)
			other := recipe("b", "factory", "gt5u", "LV", out)
			switch label {
			case "probability":
				best.ID = "z"
				other.VoltageTier = ptr("ULV")
				other.Outputs[0].Chance = 5000
			case "role":
				best.ID = "z"
				other.Outputs[0].Role = "byproduct"
			case "voltage":
				best.ID = "z"
				other.VoltageTier = ptr("MV")
			case "slots":
				best.ID = "z"
				other.Inputs = []dump.RecipeInput{slot(choice("ore", 1))}
			case "order":
				best.ID = "z"
				best.Outputs[0].Role = "byproduct"
				other.Order = 1
			case "catalog inputs":
				best.ID = "z"
				best.Inputs = []dump.RecipeInput{slot(choice("ore", 1))}
				other.Inputs = []dump.RecipeInput{slot(choice("fake_ore", 1))}
			}
			db := &testCatalog{kinds: map[string]string{"target": "item", "ore": "item"}, recipes: []store.RecipeSummary{other, best}}
			got := build(t, db, Request{Target: "target"})
			if got.Root.RecipeID != best.ID || got.Root.AlternativeCount != 2 {
				t.Fatalf("want %s: %+v", best.ID, got.Root)
			}
		})
	}
}

func TestRecipePayloadBatches(t *testing.T) {
	const total = 707
	target := product("target", 1)
	kinds := map[string]string{"target": "item", "ore": "item"}
	db := &testCatalog{kinds: kinds}
	for i := total - 1; i >= 0; i-- {
		r := recipe(fmt.Sprintf("recipe_%03d", i), "factory", "gt5u", "LV", target)
		r.Order = i
		switch i {
		case 0:
			r.Inputs = []dump.RecipeInput{slot(choice("target", 1))}
		case 1:
			r.Properties = []byte(`{"fake":true}`)
		case 2:
			r.Inputs = []dump.RecipeInput{slot(choice("fake_ore", 1))}
		case 3:
			r.Order = 2
			r.Inputs = []dump.RecipeInput{slot(choice("ore", 1))}
		}
		db.recipes = append(db.recipes, r)
	}
	got := build(t, db, Request{Target: "target", MaxDepth: ptr(1)})
	if got.Root.RecipeID != "recipe_003" || got.Root.AlternativeCount != total ||
		len(db.batches) != 1 || len(db.batches[0]) != recipeBatchSize {
		t.Fatalf("root: %+v; payload batches: %v", got.Root, db.batches)
	}
}

func TestRealRecipeBeyondFakeBatch(t *testing.T) {
	target := product("target", 1)
	db := &testCatalog{kinds: map[string]string{"target": "item"}}
	for i := 0; i < recipeBatchSize; i++ {
		r := recipe(fmt.Sprintf("fake_%02d", i), "factory", "gt5u", "LV", target)
		r.Order = i
		r.Properties = []byte(`{"fake":true}`)
		db.recipes = append(db.recipes, r)
	}
	// Even a real recipe in a less preferred metadata group beats the fake batch.
	real := recipe("real", "parts_recycling", "vanilla_crafting", "MV", target)
	db.recipes = append(db.recipes, real)
	got := build(t, db, Request{Target: "target"})
	if got.Root.RecipeID != real.ID || got.Root.AlternativeCount != recipeBatchSize+1 ||
		len(db.batches) != 2 || !slices.Equal(db.batches[1], []string{real.ID}) {
		t.Fatalf("root: %+v; payload batches: %v", got.Root, db.batches)
	}

	got = build(t, db, Request{Target: "target", MaxVoltageTier: "LV"})
	if got.Root.RecipeID != "fake_00" || got.Root.AlternativeCount != recipeBatchSize {
		t.Fatalf("fake fallback after voltage filter: %+v", got.Root)
	}
}

func TestCyclesChoicesAndLimits(t *testing.T) {
	a := recipe("a", "craft", "gt5u", "ULV", product("a", 1), slot(choice("b", 1)),
		slot(choice("z_base", 1), choice("x_known", 1), choice("0_unknown", 1)))
	b := recipe("b", "craft", "gt5u", "ULV", product("b", 1), slot(choice("a", 1), choice("q", 1)))
	db := &testCatalog{kinds: map[string]string{"a": "item", "b": "item", "z_base": "item", "x_known": "item"},
		recipes: []store.RecipeSummary{a, b}}
	got := build(t, db, Request{Target: "a", BaseItems: []string{"z_base"}})
	if got.Root.Children[0].Children[0].EntityID != "q" || got.Root.Children[1].Status != "base" ||
		got.Root.Children[1].EntityID != "z_base" {
		t.Fatalf("choices should prefer a non-cycle and designated base: %+v", got.Root)
	}
	db.recipes[1].Inputs[0] = slot(choice("a", 1))
	got = build(t, db, Request{Target: "a"})
	if got.Root.Children[0].Children[0].Status != "cycle" || got.Root.Children[1].EntityID != "x_known" ||
		!slices.Equal(got.RawInputs, []Material{{"a", "item", 1}, {"x_known", "item", 1}}) {
		t.Fatalf("cycle or catalog preference: %+v", got)
	}
	got = build(t, db, Request{Target: "a", MaxDepth: ptr(1)})
	if !got.Truncated || got.Root.Children[0].Status != "max_depth" || got.RawInputs[0].EntityID != "b" {
		t.Fatalf("depth limit: %+v", got)
	}
	got = build(t, db, Request{Target: "a", MaxNodes: ptr(1)})
	if !got.Truncated || got.Root.Children[0].Status != "limit" || got.Root.Children[1].Status != "limit" ||
		!slices.Equal(got.RawInputs, []Material{{"b", "item", 1}, {"x_known", "item", 1}}) {
		t.Fatalf("node limit: %+v", got)
	}
}

func TestExpectedNetYieldAndConditionalReturns(t *testing.T) {
	out := product("target", 6)
	out.Chance = 5000
	expanding := recipe("multiply", "craft", "gt5u", "ULV", out, slot(choice("target", 1)))
	db := &testCatalog{kinds: map[string]string{"target": "item"}, recipes: []store.RecipeSummary{expanding}}
	got := build(t, db, Request{Target: "target", Amount: 5})
	if got.Root.Runs != 2.5 || got.Root.Children[0].Status != "cycle" || len(got.Byproducts) != 0 {
		t.Fatalf("net yield: %+v", got)
	}

	withReturn := choice("z_container", 1)
	withReturn.Chance = 5000
	withReturn.Returns = []dump.ReturnStack{{Key: "target", Kind: "item", Amount: 1}}
	returning := recipe("return_only", "craft", "gt5u", "LV", product("ordinary_output", 2),
		slot(choice("a_container", 1), withReturn))
	db.recipes = []store.RecipeSummary{returning}
	db.kinds["a_container"], db.kinds["z_container"] = "item", "item"
	got = build(t, db, Request{Target: "target"})
	if got.Root.Runs != 2 || !slices.Equal(got.RawInputs, []Material{{"z_container", "item", 1}}) ||
		!slices.Equal(got.Byproducts, []Material{{"ordinary_output", "item", 4}}) {
		t.Fatalf("conditional returns: %+v", got)
	}
}

func TestPlanValidation(t *testing.T) {
	db := &testCatalog{kinds: map[string]string{"fluid": "fluid"}}
	for _, amount := range []float64{-1, 1e9 + 1, math.NaN(), math.Inf(1), math.Inf(-1)} {
		if _, err := Build(db, Request{Target: "fluid", Amount: amount}); !errors.Is(err, ErrInvalid) {
			t.Errorf("amount %v: %v", amount, err)
		}
	}
	if _, err := Build(db, Request{Target: "missing"}); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("missing target: %v", err)
	}
	got := build(t, db, Request{Target: "fluid", Amount: 1e9, MaxDepth: ptr(12), MaxNodes: ptr(2000), MaxVoltageTier: "MAX"})
	if got.Amount != 1e9 || got.Root.Status != "raw" || got.RawInputs[0].Kind != "fluid" {
		t.Fatalf("range boundaries: %+v", got)
	}
}
