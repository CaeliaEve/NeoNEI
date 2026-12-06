package plan

import (
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

type memCatalog struct {
	kinds      map[string]string
	recipes    []store.RecipeSummary
	batches    [][]string
	hydrations int
	lang       string
}

func ptr[T any](v T) *T { return &v }

func (c *memCatalog) EntityKinds(ids []string) (map[string]string, error) {
	out := make(map[string]string)
	for _, id := range ids {
		if k, found := c.kinds[id]; found {
			out[id] = k
		}
	}
	return out, nil
}

func (c *memCatalog) ProducingRecipeMetadata(id string, excluded, aboveVoltageTiers []string) ([]store.RecipeMetadata, error) {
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

func (c *memCatalog) RecipeSummaries(ids []string) ([]store.RecipeSummary, error) {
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

func (c *memCatalog) GetRecipeSummary(id string) (store.RecipeSummary, error) {
	for _, r := range c.recipes {
		if r.ID == id {
			return r, nil
		}
	}
	return store.RecipeSummary{}, store.ErrNotFound
}

func (c *memCatalog) Hydrate(refs map[string]string, lang string) (map[string]store.ItemSummary, error) {
	c.hydrations++
	c.lang = lang
	out := make(map[string]store.ItemSummary, len(refs))
	for id, kind := range refs {
		out[id] = store.ItemSummary{ID: id, Kind: kind}
	}
	return out, nil
}

func mkRecipe(id, category, tier string, eu, ticks int64, inputs []dump.RecipeInput, outputs ...dump.RecipeOutput) store.RecipeSummary {
	return store.RecipeSummary{ID: id, Recipe: dump.Recipe{
		Category: category, Adapter: "gt5u", VoltageTier: ptr(tier), EUPerTick: ptr(eu), DurationTicks: ptr(ticks),
		Inputs: inputs, Outputs: outputs,
	}}
}

func mkInput(slot int, id, kind string, amount int64) dump.RecipeInput {
	return dump.RecipeInput{Slot: slot, Kind: kind, Choices: []dump.RecipeChoice{
		{Key: id, Amount: amount, Consume: "consume", Chance: 10000},
	}}
}

func mkOutput(id, kind string, amount int64, chance int) dump.RecipeOutput {
	return dump.RecipeOutput{Key: id, Kind: kind, Amount: amount, Chance: chance, Role: "result"}
}

func solveFlow(t *testing.T, db catalog, req FlowRequest) *FlowResult {
	t.Helper()
	res, err := Solve(db, req)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func requireFlowValue(t *testing.T, label string, got, want float64) {
	t.Helper()
	if !almostEqual(got, want, 1e-7*max(1, math.Abs(want))) {
		t.Errorf("%s = %.10g, want %.10g", label, got, want)
	}
}

func hasDiagnostic(res *FlowResult, code, node, entity string) bool {
	return slices.ContainsFunc(res.Diagnostics, func(d Diagnostic) bool {
		return d.Code == code && d.NodeID == node && d.EntityID == entity
	})
}

func TestFlowChemicalLoopAndStartupSeeds(t *testing.T) {
	main := mkRecipe("main", "gt.recipe.chemicalreactor", "LV", 30, 20, []dump.RecipeInput{
		mkInput(0, "acid", "fluid", 100), mkInput(1, "ore", "item", 10),
		{Slot: 2, Kind: "item", Choices: []dump.RecipeChoice{{Key: "mold", Consume: "keep"}}},
	}, mkOutput("product", "item", 10, 10000), mkOutput("dilute", "fluid", 95, 10000))
	recovery := mkRecipe("recovery", "gt.recipe.distillery", "LV", 30, 20,
		[]dump.RecipeInput{mkInput(0, "dilute", "fluid", 95)}, mkOutput("acid", "fluid", 95, 10000))
	db := &memCatalog{recipes: []store.RecipeSummary{main, recovery}, kinds: map[string]string{
		"product": "item", "ore": "item", "acid": "fluid", "dilute": "fluid", "mold": "item",
	}}
	req := FlowRequest{Lang: "zh_CN", Targets: []FlowTarget{{"product", 10}},
		Nodes: []FlowNodeInput{{ID: "n2", RecipeID: "recovery"}, {ID: "n1", RecipeID: "main"}}}
	res := solveFlow(t, db, req)
	if res.Status != "optimal" || len(res.Cycles) != 1 || !slices.Equal(res.Cycles[0].NodeIDs, []string{"n1", "n2"}) {
		t.Fatalf("status %s, cycles %+v", res.Status, res.Cycles)
	}
	for _, n := range res.Nodes {
		requireFlowValue(t, n.ID, n.Runs, 1)
	}
	if len(res.Edges) != 2 || !res.Edges[0].IsCycle || !res.Edges[1].IsCycle || res.Edges[0].FromNodeID != "n2" || res.Edges[0].ToNodeID != "n1" {
		t.Fatalf("cycle edges: %+v", res.Edges)
	}
	for _, e := range res.Edges {
		requireFlowValue(t, e.EntityID+" edge", e.Amount, 95)
	}
	if len(res.RawInputs) != 2 || res.RawInputs[0].EntityID != "acid" || res.RawInputs[0].Source != "deficit" ||
		res.RawInputs[1].EntityID != "ore" || res.RawInputs[1].Source != "open_port" || !hasDiagnostic(res, "deficit", "", "acid") {
		t.Fatalf("inputs: %+v; diagnostics: %+v", res.RawInputs, res.Diagnostics)
	}
	requireFlowValue(t, "acid makeup", res.RawInputs[0].Amount, 5)
	requireFlowValue(t, "recycled acid", res.RawInputs[0].RecycledAmount, 95)
	requireFlowValue(t, "external ore", res.RawInputs[1].Amount, 10)
	if !slices.Equal(res.Catalysts, []MaterialFlow{{EntityID: "mold", Kind: "item", Amount: 1}}) {
		t.Fatalf("catalysts: %+v", res.Catalysts)
	}
	if len(res.StartupSeeds) != 1 || res.StartupSeeds[0].EntityID != "dilute" || res.StartupSeeds[0].CycleIndex != res.Cycles[0].Index {
		t.Fatalf("startup seeds: %+v", res.StartupSeeds)
	}
	requireFlowValue(t, "dilute seed", res.StartupSeeds[0].SuggestedSeedAmount, 95)
	requireFlowValue(t, "dilute recycled", res.StartupSeeds[0].RecycledAmount, 95)
	if db.hydrations != 1 || db.lang != "zh_CN" || len(res.Entities) != 5 || res.Entities["mold"].Kind != "item" {
		t.Fatalf("hydration: %d calls in %s, entities %+v", db.hydrations, db.lang, res.Entities)
	}
	requireFlowValue(t, "total active EU/t", res.Energy.ActiveEUPerTick, 60)
	if len(res.Energy.ByTier) != 1 || res.Energy.ByTier[0].CeilMachines != 2 || len(res.Machines) != 2 {
		t.Fatalf("machine summary: %+v %+v", res.Machines, res.Energy)
	}
	requireFlowValue(t, "LV amperage", res.Energy.ByTier[0].AmpsNeeded, 60.0/32)

	// A listed base bus still uses recirculated acid first and labels the makeup.
	req.BaseBus = []string{"acid"}
	slices.Reverse(req.Nodes)
	base := solveFlow(t, db, req)
	if !slices.Equal(res.Edges, base.Edges) || base.RawInputs[0].Source != "base_bus" || hasDiagnostic(base, "deficit", "", "acid") {
		t.Fatalf("base bus solve: edges %+v, raw %+v, diagnostics %+v", base.Edges, base.RawInputs, base.Diagnostics)
	}
}

func TestFlowBatchModeAndProbabilisticOutputs(t *testing.T) {
	r := mkRecipe("prob", "gt.recipe.centrifuge", "LV", 32, 20,
		[]dump.RecipeInput{mkInput(0, "dust", "item", 2)}, mkOutput("gem", "item", 2, 5000), mkOutput("slag", "item", 1, 10000))
	db := &memCatalog{recipes: []store.RecipeSummary{r}, kinds: map[string]string{"gem": "item"}}
	res := solveFlow(t, db, FlowRequest{Mode: "batch", TimeUnit: "m", Targets: []FlowTarget{{"gem", 5}}, Nodes: []FlowNodeInput{{ID: "n", RecipeID: r.ID}}})
	n := res.Nodes[0]
	if res.Status != "optimal" || !n.Probabilistic || !n.Outputs[0].Probabilistic || n.Outputs[0].Chance != 5000 || n.Outputs[1].Probabilistic {
		t.Fatalf("probabilistic batch: %+v", n)
	}
	requireFlowValue(t, "expected gem per run", n.Outputs[0].PerRun, 1)
	requireFlowValue(t, "batch runs", n.Runs, 5)
	requireFlowValue(t, "batch ticks", n.TotalTicks, 100)
	requireFlowValue(t, "batch EU", n.TotalEU, 3200)
	requireFlowValue(t, "summed EU", res.Energy.TotalEU, 3200)
	if len(res.Byproducts) != 1 || res.Byproducts[0].EntityID != "slag" {
		t.Fatalf("batch byproducts: %+v", res.Byproducts)
	}
	requireFlowValue(t, "batch slag", res.Byproducts[0].Amount, 5)

	batchCap := solveFlow(t, db, FlowRequest{Mode: "batch", Objective: "max_target", MaxTotalEU: 1600,
		Targets: []FlowTarget{{"gem", 1}}, Nodes: []FlowNodeInput{{ID: "n", RecipeID: r.ID}}})
	if batchCap.Status != "optimal" {
		t.Fatalf("batch cap: %+v", batchCap.Diagnostics)
	}
	requireFlowValue(t, "fractional batch output", batchCap.AchievedScale, 2.5)
	requireFlowValue(t, "capped batch EU", batchCap.Energy.TotalEU, 1600)

	pinned := solveFlow(t, db, FlowRequest{Mode: "batch", Targets: []FlowTarget{{"gem", 2}},
		Nodes: []FlowNodeInput{{ID: "n", RecipeID: r.ID, PinMachines: 2, MaxMachines: 2}}})
	if pinned.Status != "optimal" || pinned.Nodes[0].CeilMachines != 2 {
		t.Fatalf("pinned batch: %+v", pinned)
	}
	requireFlowValue(t, "parallel batch ticks", pinned.Nodes[0].TotalTicks, 20)
	requireFlowValue(t, "parallel batch EU", pinned.Energy.TotalEU, 1280)

	for _, node := range []FlowNodeInput{
		{ID: "n", RecipeID: r.ID, MaxMachines: 2},
		{ID: "n", RecipeID: r.ID, PinMachines: 2},
	} {
		reverse := solveFlow(t, db, FlowRequest{Mode: "batch", TimeUnit: "m", Objective: "max_target",
			Targets: []FlowTarget{{"gem", 1}}, Nodes: []FlowNodeInput{node}})
		if reverse.Status != "optimal" {
			t.Fatalf("batch reverse with a machine limit: %+v", reverse.Diagnostics)
		}
		requireFlowValue(t, "batch machine limit", reverse.AchievedScale, 2)
	}
}

func TestFlowChoiceMapAndConditionalReturns(t *testing.T) {
	in := mkInput(7, "a_container", "item", 1)
	in.Choices = append(in.Choices, dump.RecipeChoice{Key: "z_container", Consume: "chance", Amount: 1, Chance: 5000,
		Returns: []dump.ReturnStack{{Key: "empty", Kind: "item", Amount: 1}}})
	r := mkRecipe("r", "factory", "LV", 16, 20, []dump.RecipeInput{in}, mkOutput("out", "item", 1, 10000))
	db := &memCatalog{recipes: []store.RecipeSummary{r}, kinds: map[string]string{
		"a_container": "item", "z_container": "item", "empty": "item", "out": "item",
	}}
	req := FlowRequest{Targets: []FlowTarget{{"empty", 1}}, Nodes: []FlowNodeInput{{ID: "n", RecipeID: r.ID, ChoiceMap: map[int]string{7: "missing"}}}}
	res := solveFlow(t, db, req)
	if res.Nodes[0].Inputs[0].EntityID != "z_container" || !slices.ContainsFunc(res.Nodes[0].Outputs, func(p FlowPort) bool { return p.EntityID == "empty" && p.Probabilistic }) {
		t.Fatalf("conditional default: %+v", res.Nodes[0])
	}
	requireFlowValue(t, "conditional returns runs", res.Nodes[0].Runs, 2)
	requireFlowValue(t, "conditional consumption", res.RawInputs[0].Amount, 1)
	req.Targets[0].EntityID, req.Nodes[0].ChoiceMap[7] = "out", "z_container"
	res = solveFlow(t, db, req)
	if res.Nodes[0].Inputs[0].EntityID != "z_container" || len(res.Byproducts) != 1 || res.Byproducts[0].EntityID != "empty" {
		t.Fatalf("explicit slot choice: %+v", res)
	}
	requireFlowValue(t, "expected returned container", res.Byproducts[0].Amount, .5)
}

func TestFlowReverseMaxTargetUnderPowerCap(t *testing.T) {
	r := mkRecipe("bend", "gt.recipe.bender", "MV", 128, 20,
		[]dump.RecipeInput{mkInput(0, "steel", "item", 1)}, mkOutput("plate", "item", 2, 10000))
	db := &memCatalog{recipes: []store.RecipeSummary{r}, kinds: map[string]string{"plate": "item"}}
	for _, tc := range []struct {
		unit  string
		scale float64
	}{{"t", .4}, {"s", 8}, {"m", 480}} {
		t.Run(tc.unit, func(t *testing.T) {
			res := solveFlow(t, db, FlowRequest{TimeUnit: tc.unit, Objective: "max_target", MaxTotalEU: 512,
				Targets: []FlowTarget{{"plate", 1}}, Nodes: []FlowNodeInput{{ID: "n", RecipeID: r.ID}}})
			if res.Status != "optimal" || res.Objective != "max_target" || res.Nodes[0].CeilMachines != 4 {
				t.Fatalf("reverse solve: %+v", res)
			}
			requireFlowValue(t, "scale", res.AchievedScale, tc.scale)
			requireFlowValue(t, "achieved target", res.Targets[0].Amount, tc.scale)
			requireFlowValue(t, "runs per second", res.Nodes[0].RunsPerSec, 4)
			requireFlowValue(t, "active EU/t", res.Energy.ActiveEUPerTick, 512)
		})
	}
}

func TestFlowReverseSmallNonzeroScale(t *testing.T) {
	r := mkRecipe("r", "factory", "LV", 32, 20, nil, mkOutput("out", "item", 1, 5000))
	db := &memCatalog{recipes: []store.RecipeSummary{r}, kinds: map[string]string{"out": "item"}}
	res := solveFlow(t, db, FlowRequest{Objective: "max_target", MaxTotalEU: 32,
		Targets: []FlowTarget{{"out", 1e9}}, Nodes: []FlowNodeInput{{ID: "n", RecipeID: r.ID}}})
	if res.Status != "optimal" || !almostEqual(res.AchievedScale, 5e-10, 1e-16) {
		t.Fatalf("small positive scale: %s %.10g", res.Status, res.AchievedScale)
	}
	requireFlowValue(t, "output at small scale", res.Targets[0].Amount, .5)
}

func TestFlowReverseLexicographicAndImportLimits(t *testing.T) {
	fast := mkRecipe("fast", "factory", "MV", 128, 5, []dump.RecipeInput{mkInput(0, "ore", "item", 1)},
		mkOutput("plates", "item", 2, 10000), mkOutput("slag", "item", 1, 10000))
	cheap := mkRecipe("cheap", "factory", "LV", 16, 20, fast.Inputs, fast.Outputs...)
	db := &memCatalog{recipes: []store.RecipeSummary{fast, cheap}, kinds: map[string]string{"plates": "item", "slag": "item"}}
	req := FlowRequest{Objective: "max_target", MaxInputs: map[string]float64{"ore": 3}, BaseBus: []string{"plates"},
		Targets: []FlowTarget{{"plates", 2}, {"slag", 1}},
		Nodes:   []FlowNodeInput{{ID: "a", RecipeID: fast.ID}, {ID: "z", RecipeID: cheap.ID}}}
	res := solveFlow(t, db, req)
	if res.Status != "optimal" || len(res.RawInputs) != 1 || res.RawInputs[0].EntityID != "ore" || len(res.Byproducts) != 0 {
		t.Fatalf("reverse tie break: %+v", res)
	}
	requireFlowValue(t, "maximum with ore cap", res.AchievedScale, 3)
	requireFlowValue(t, "expensive producer runs", res.Nodes[0].Runs, 0)
	requireFlowValue(t, "cheap producer runs", res.Nodes[1].Runs, 3)

	req.MaxInputs = map[string]float64{"ore": 0}
	res = solveFlow(t, db, req)
	if res.Status != "optimal" || res.AchievedScale != 0 || len(res.RawInputs) != 0 {
		t.Fatalf("zero capacity: %+v", res)
	}
	req.MaxInputs = map[string]float64{"unrelated": 1}
	res = solveFlow(t, db, req)
	if res.Status != "unbounded" || !hasDiagnostic(res, "unbounded_max_target", "", "") {
		t.Fatalf("unbounded reverse: %+v", res)
	}
}

func TestFlowConflictingPinsDiagnostic(t *testing.T) {
	r := mkRecipe("r", "gt.recipe.bender", "LV", 32, 20,
		[]dump.RecipeInput{mkInput(0, "in", "item", 1)}, mkOutput("out", "item", 1, 10000))
	db := &memCatalog{recipes: []store.RecipeSummary{r}, kinds: map[string]string{"out": "item"}}
	req := FlowRequest{Targets: []FlowTarget{{"out", 1}}, Nodes: []FlowNodeInput{{ID: "n", RecipeID: r.ID, PinMachines: 5, MaxMachines: 2}}}
	res := solveFlow(t, db, req)
	if res.Status != "infeasible" || !hasDiagnostic(res, "infeasible_constraints", "", "") || !hasDiagnostic(res, "conflicting_machine_limits", "n", "") {
		t.Fatalf("conflicting limits: %+v", res)
	}
	req.Nodes[0].PinMachines, req.Nodes[0].MaxMachines = 1.5, 2
	res = solveFlow(t, db, req)
	if res.Status != "optimal" || len(res.Byproducts) != 1 || res.Nodes[0].CeilMachines != 2 {
		t.Fatalf("valid pin: %+v", res)
	}
	requireFlowValue(t, "pinned exact machines", res.Nodes[0].ExactMachines, 1.5)
	requireFlowValue(t, "pinned excess", res.Byproducts[0].Amount, .5)
	requireFlowValue(t, "pinned average EU/t", res.Energy.ActiveEUPerTick, 48)
	requireFlowValue(t, "installed peak EU/t", res.Energy.PeakEUPerTick, 64)

	req.Objective, req.Nodes[0].PinMachines = "max_target", 0
	res = solveFlow(t, db, req)
	if res.Status != "optimal" {
		t.Fatalf("max machines: %+v", res.Diagnostics)
	}
	requireFlowValue(t, "capacity from maxMachines", res.AchievedScale, 2)
}

func TestFlowMultiProducerObjectives(t *testing.T) {
	out := mkOutput("out", "item", 1, 10000)
	in := []dump.RecipeInput{mkInput(0, "ore", "item", 1)}
	eco := mkRecipe("eco", "factory", "LV", 8, 20, in, out)
	fast := mkRecipe("fast", "factory", "MV", 128, 5, in, out)
	// The third route saves 1 ore per 100 outputs but needs much more time and EU.
	lean := mkRecipe("lean", "factory", "IV", 8192, 400000,
		[]dump.RecipeInput{mkInput(0, "ore", "item", 99)}, mkOutput("out", "item", 100, 10000))
	db := &memCatalog{recipes: []store.RecipeSummary{eco, fast, lean}, kinds: map[string]string{"out": "item"}}
	for _, tc := range []struct {
		objective, winner string
		runs              float64
	}{
		{"min_eu", "eco", 100}, {"min_machines", "fast", 100}, {"min_raw", "lean", 1},
	} {
		t.Run(tc.objective, func(t *testing.T) {
			res := solveFlow(t, db, FlowRequest{Objective: tc.objective, Targets: []FlowTarget{{"out", 100}},
				Nodes: []FlowNodeInput{{ID: "fast", RecipeID: fast.ID}, {ID: "eco", RecipeID: eco.ID}, {ID: "lean", RecipeID: lean.ID}}})
			if res.Status != "optimal" {
				t.Fatalf("status %s, diagnostics %+v", res.Status, res.Diagnostics)
			}
			for _, n := range res.Nodes {
				want := 0.0
				if n.ID == tc.winner {
					want = tc.runs
				}
				requireFlowValue(t, n.ID, n.Runs, want)
			}
		})
	}
}

func TestFlowMachineDiagnostics(t *testing.T) {
	r := mkRecipe("r", "gt.recipe.blastfurnace", "HV", 480, 100, nil, mkOutput("out", "item", 1, 10000))
	r.Properties = []byte(`{"coil_heat": 3000}`)
	db := &memCatalog{recipes: []store.RecipeSummary{r}, kinds: map[string]string{"out": "item"}}
	res := solveFlow(t, db, FlowRequest{Targets: []FlowTarget{{"out", 1}}, Nodes: []FlowNodeInput{
		{ID: "n", RecipeID: r.ID, Machine: MachineConfig{VoltageTier: "LV", CoilTier: "cupronickel"}},
	}})
	if res.Nodes[0].Overclock.Preset != "ebf" || !hasDiagnostic(res, "underpowered", "n", "") || !hasDiagnostic(res, "insufficient_heat", "n", "") {
		t.Fatalf("EBF diagnostics: %+v", res)
	}
}

func TestFlowSingleNodeCycleAndGreedyAllocation(t *testing.T) {
	r := mkRecipe("self", "factory", "LV", 16, 20, []dump.RecipeInput{mkInput(0, "seed", "item", 1)},
		mkOutput("seed", "item", 2, 10000))
	consumer := mkRecipe("consumer", "factory", "LV", 16, 20, []dump.RecipeInput{mkInput(0, "seed", "item", 1)},
		mkOutput("final", "item", 1, 10000))
	db := &memCatalog{recipes: []store.RecipeSummary{r, consumer}, kinds: map[string]string{"final": "item"}}
	res := solveFlow(t, db, FlowRequest{Targets: []FlowTarget{{"final", 2}}, Nodes: []FlowNodeInput{
		{ID: "z", RecipeID: consumer.ID}, {ID: "a", RecipeID: r.ID}, {ID: "y", RecipeID: consumer.ID, PinMachines: 1},
	}})
	if res.Status != "optimal" || !slices.Equal(db.batches[0], []string{"consumer", "self"}) || len(res.Edges) != 3 ||
		!res.Edges[0].IsCycle || res.Edges[0].FromNodeID != "a" || res.Edges[0].ToNodeID != "a" ||
		res.Edges[1].IsCycle || res.Edges[1].ToNodeID != "y" || res.Edges[2].IsCycle || res.Edges[2].ToNodeID != "z" ||
		len(res.StartupSeeds) != 1 || len(res.Cycles) != 1 || !slices.Equal(res.Cycles[0].NodeIDs, []string{"a"}) {
		t.Fatalf("self loop: edges %+v, cycles %+v, seeds %+v, batches %v", res.Edges, res.Cycles, res.StartupSeeds, db.batches)
	}
	requireFlowValue(t, "self-loop seed", res.StartupSeeds[0].SuggestedSeedAmount, 1)
}

func TestFlowValidation(t *testing.T) {
	r := mkRecipe("r", "factory", "LV", 16, 20, nil, mkOutput("out", "item", 1, 10000))
	db := &memCatalog{recipes: []store.RecipeSummary{r}, kinds: map[string]string{"out": "item"}}
	for _, tc := range []struct {
		name string
		edit func(*FlowRequest)
		want error
	}{
		{"mode", func(r *FlowRequest) { r.Mode = "bad" }, ErrInvalid},
		{"unit", func(r *FlowRequest) { r.TimeUnit = "hours" }, ErrInvalid},
		{"objective", func(r *FlowRequest) { r.Objective = "bad" }, ErrInvalid},
		{"no targets", func(r *FlowRequest) { r.Targets = nil }, ErrInvalid},
		{"empty target", func(r *FlowRequest) { r.Targets[0].EntityID = " " }, ErrInvalid},
		{"missing target", func(r *FlowRequest) { r.Targets[0].EntityID = "missing" }, store.ErrNotFound},
		{"zero target", func(r *FlowRequest) { r.Targets[0].Amount = 0 }, ErrInvalid},
		{"oversize target", func(r *FlowRequest) { r.Targets[0].Amount = 1e9 + 1 }, ErrInvalid},
		{"nonfinite target", func(r *FlowRequest) { r.Targets[0].Amount = math.NaN() }, ErrInvalid},
		{"duplicate target", func(r *FlowRequest) { r.Targets = append(r.Targets, r.Targets[0]) }, ErrInvalid},
		{"too many nodes", func(r *FlowRequest) { r.Nodes = make([]FlowNodeInput, maxFlowNodes+1) }, ErrInvalid},
		{"empty node", func(r *FlowRequest) { r.Nodes[0].ID = "" }, ErrInvalid},
		{"duplicate node", func(r *FlowRequest) { r.Nodes = append(r.Nodes, r.Nodes[0]) }, ErrInvalid},
		{"unknown recipe", func(r *FlowRequest) { r.Nodes[0].RecipeID = "missing" }, ErrInvalid},
		{"negative pin", func(r *FlowRequest) { r.Nodes[0].PinMachines = -1 }, ErrInvalid},
		{"nonfinite cap", func(r *FlowRequest) { r.Nodes[0].MaxMachines = math.Inf(1) }, ErrInvalid},
		{"negative energy", func(r *FlowRequest) { r.MaxTotalEU = -1 }, ErrInvalid},
		{"negative input cap", func(r *FlowRequest) { r.MaxInputs = map[string]float64{"in": -1} }, ErrInvalid},
		{"empty input cap ID", func(r *FlowRequest) { r.MaxInputs = map[string]float64{" ": 1} }, ErrInvalid},
		{"empty base bus ID", func(r *FlowRequest) { r.BaseBus = []string{""} }, ErrInvalid},
		{"without reverse cap", func(r *FlowRequest) { r.Objective = "max_target" }, ErrInvalid},
		{"tier", func(r *FlowRequest) { r.Nodes[0].Machine.VoltageTier = "no" }, ErrInvalid},
		{"OC mode", func(r *FlowRequest) { r.Nodes[0].Machine.OCMode = "no" }, ErrInvalid},
		{"coil", func(r *FlowRequest) { r.Nodes[0].Machine.CoilTier = "no" }, ErrInvalid},
		{"preset", func(r *FlowRequest) { r.Nodes[0].Machine.Preset = "no" }, ErrInvalid},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := FlowRequest{Targets: []FlowTarget{{"out", 1}}, Nodes: []FlowNodeInput{{ID: "n", RecipeID: r.ID}}}
			tc.edit(&req)
			if _, err := Solve(db, req); !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
		})
	}
	res := solveFlow(t, db, FlowRequest{Targets: []FlowTarget{{"out", 1e9}}})
	if res.Status != "optimal" || res.Mode != "rate" || res.TimeUnit != "s" || res.Objective != "min_eu" ||
		len(res.RawInputs) != 1 || res.RawInputs[0].Amount != 1e9 || res.RawInputs[0].Source != "open_port" {
		t.Fatalf("empty graph with defaults: %+v", res)
	}
}

func TestRecipeSelectorRankedCandidates(t *testing.T) {
	out := mkOutput("target", "item", 1, 10000)
	db := &memCatalog{kinds: map[string]string{"target": "item", "known": "item"}}
	for i := range recipeBatchSize {
		r := mkRecipe(fmt.Sprintf("fake_%02d", i), "factory", "LV", 16, 20, nil, out)
		r.Properties = []byte(`{"fake":true}`)
		r.Order = i
		db.recipes = append(db.recipes, r)
	}
	in := mkInput(0, "known", "item", 1)
	real := mkRecipe("real", "parts_recycling", "MV", 64, 20, []dump.RecipeInput{in}, out)
	missing := mkRecipe("aa_missing", real.Category, "MV", 64, 20, []dump.RecipeInput{mkInput(0, "missing", "item", 1)}, out)
	db.recipes = append(db.recipes, real, missing)
	s := newRecipeSelector(db, selectorConfig{})
	c, count, err := s.selectBest("target", nil)
	if err != nil || c.recipe.ID != "real" || count != recipeBatchSize+2 || len(db.batches) != 2 {
		t.Fatalf("selected %s of %d from %v: %v", c.recipe.ID, count, db.batches, err)
	}
	cs, count, err := s.listCandidates("target", 3, nil)
	if err != nil || count != recipeBatchSize+2 || len(cs) != 3 || cs[0].recipe.ID != "real" || cs[1].recipe.ID != "aa_missing" || cs[2].recipe.ID != "fake_00" || len(db.batches) != 2 {
		t.Fatalf("ranked candidates: %+v (%d), batches %v: %v", cs, count, db.batches, err)
	}
	s = newRecipeSelector(db, selectorConfig{aboveVoltageTiers: VoltageTiers[tierRank("LV")+1:]})
	c, count, err = s.selectBest("target", nil)
	if err != nil || c.recipe.ID != "fake_00" || count != recipeBatchSize {
		t.Fatalf("voltage filter selected %s of %d: %v", c.recipe.ID, count, err)
	}
	in.Choices = append(in.Choices, dump.RecipeChoice{Key: "base", Amount: 1, Consume: "consume", Chance: 10000})
	real.Inputs = []dump.RecipeInput{in}
	s = newRecipeSelector(db, selectorConfig{base: set([]string{"base"})})
	chosen, err := s.defaultChoices(real, "target", nil)
	if err != nil || chosen[0].Key != "base" {
		t.Fatalf("default choice: %+v %v", chosen, err)
	}
	chosen, err = s.defaultChoices(real, "target", set([]string{"base"}))
	if err != nil || chosen[0].Key != "known" {
		t.Fatalf("avoid choice: %+v %v", chosen, err)
	}
}

func TestFlowRealGTNHGoldenCases(t *testing.T) {
	const snapshot = "dcc49ce5-7772-4a77-bf36-2bddff910641"
	root := os.Getenv("NEONEI_GOLDEN_CATALOG")
	if root == "" {
		root = filepath.Join(os.Getenv("USERPROFILE"), ".gemini", "antigravity", "brain",
			"e46ced1f-e632-4ec1-a319-1fe8e6ba5967", "scratch", "accept-catalog-b3")
	}
	if _, err := os.Stat(filepath.Join(root, "snapshots", snapshot, "catalog.db")); errors.Is(err, os.ErrNotExist) {
		t.Skipf("GTNH 2.9.2 snapshot %s not found in %s", snapshot, root)
	} else if err != nil {
		t.Fatal(err)
	}
	st, err := store.OpenSnapshot(context.Background(), root, snapshot)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	const ebfID = "r_d77fe5487d91a6c8"
	ebf, err := st.GetRecipeSummary(ebfID)
	if err != nil {
		t.Fatal(err)
	}
	ebfRequest := func(coil string) FlowRequest {
		return FlowRequest{Targets: []FlowTarget{{ebf.Outputs[0].Key, 1}}, Nodes: []FlowNodeInput{{ID: "ebf", RecipeID: ebfID,
			Machine: MachineConfig{VoltageTier: "IV", CoilTier: coil}}}}
	}
	t.Run("EBF coil ladder", func(t *testing.T) {
		cupronickel := solveFlow(t, st, ebfRequest("cupronickel"))
		if !hasDiagnostic(cupronickel, "insufficient_heat", "ebf", "") {
			t.Fatalf("Cupronickel should fall short of the required heat: %+v", cupronickel.Diagnostics)
		}
		for _, tc := range []struct {
			coil          string
			heat, perfect int
			ticks, eu     int64
			active        float64
		}{
			{"nichrome", 3901, 0, 25, 7296, 2280}, {"hssg", 5701, 1, 12, 6585, 987.75},
		} {
			res := solveFlow(t, st, ebfRequest(tc.coil))
			oc := res.Nodes[0].Overclock
			if res.Status != "optimal" || len(res.Diagnostics) != 0 || oc.EffectiveHeat != tc.heat || oc.PerfectHeatOCs != tc.perfect ||
				oc.DurationTicks != tc.ticks || oc.EUPerTick != tc.eu {
				t.Fatalf("%s: status=%s, OC=%+v, diagnostics=%+v", tc.coil, res.Status, oc, res.Diagnostics)
			}
			requireFlowValue(t, tc.coil+" active EU/t", res.Energy.ActiveEUPerTick, tc.active)
		}
	})
	t.Run("power-capped reverse solve", func(t *testing.T) {
		req := ebfRequest("hssg")
		req.Objective, req.MaxTotalEU = "max_target", 8192
		res := solveFlow(t, st, req)
		if res.Status != "optimal" || len(res.Diagnostics) != 0 {
			t.Fatalf("reverse EBF: %s %+v", res.Status, res.Diagnostics)
		}
		requireFlowValue(t, "scaled titanium output", res.AchievedScale, 8192.0/987.75)
		requireFlowValue(t, "active power at cap", res.Energy.ActiveEUPerTick, 8192)
		if len(res.Energy.ByTier) != 1 || res.Energy.ByTier[0].VoltageTier != "IV" {
			t.Fatalf("unexpected EBF power tiers: %+v", res.Energy.ByTier)
		}
		requireFlowValue(t, "IV amperage at cap", res.Energy.ByTier[0].AmpsNeeded, 1)
	})
	t.Run("Distillation Tower", func(t *testing.T) {
		const dtID = "r_159e44f0ba7e4bf8"
		dt, err := st.GetRecipeSummary(dtID)
		if err != nil {
			t.Fatal(err)
		}
		// The first fluid target is 3000 mB/run. Taking 1000 mB/s leaves the
		// other three outputs in surplus at one third of their per-run amounts.
		res := solveFlow(t, st, FlowRequest{Targets: []FlowTarget{{dt.Outputs[1].Key, 1000}},
			Nodes: []FlowNodeInput{{ID: "dt", RecipeID: dtID}}})
		if res.Status != "optimal" || len(res.Byproducts) != 3 || res.Nodes[0].Overclock.Preset != "distillation_tower" || len(res.Diagnostics) != 0 {
			t.Fatalf("distillation tower: %s %+v %+v", res.Status, res.Byproducts, res.Diagnostics)
		}
		requireFlowValue(t, "DT runs", res.Nodes[0].Runs, 1.0/3)
		for _, i := range []int{0, 2, 3} {
			o := dt.Outputs[i]
			j := slices.IndexFunc(res.Byproducts, func(m MaterialFlow) bool { return o.Key == m.EntityID })
			if j < 0 {
				t.Errorf("missing byproduct %s", o.Key)
				continue
			}
			requireFlowValue(t, o.Key, res.Byproducts[j].Amount, float64(o.Amount)/3)
		}
	})
	t.Run("PTFE 1000 mB/s LCR expansion", func(t *testing.T) {
		ids, err := st.EntityIDsByKeys([]string{
			"fluid:molten.polytetrafluoroethylene", "fluid:water", "fluid:oxygen",
			"fluid:hydrogen", "fluid:chlorine", "fluid:fluorine", "fluid:methane",
			"fluid:sulfuricacid", "fluid:hydrochloricacid_gt5u",
		})
		if err != nil {
			t.Fatal(err)
		}
		ptfeID := ids["fluid:molten.polytetrafluoroethylene"]
		if ptfeID == "" {
			t.Fatal("missing molten PTFE in catalog")
		}
		var baseBus []string
		for k, id := range ids {
			if k != "fluid:molten.polytetrafluoroethylene" && id != "" {
				baseBus = append(baseBus, id)
			}
		}
		exp, err := Expand(st, ExpandRequest{
			Mode: "rate", TimeUnit: "s", Lang: "zh_CN",
			Targets:           []FlowTarget{{EntityID: ptfeID, Amount: 1000}},
			MaxVoltageTier:    "IV",
			DefaultPreset:     "lcr",
			BaseBus:           baseBus,
			ExcludeCategories: []string{"gt.recipe.canner", "gt.recipe.category.fluid_extractor_recycling", "gt.recipe.fluidextractor"},
		})
		if err != nil {
			t.Fatal(err)
		}
		if exp.Solution == nil || exp.Solution.Status != "optimal" || len(exp.Graph.Nodes) == 0 {
			t.Fatalf("PTFE expand/solve failed: %+v", exp)
		}
		if exp.Solution.Entities[ptfeID].PlainName == "" {
			t.Fatalf("expected hydrated zh_CN PTFE entity, got %+v", exp.Solution.Entities[ptfeID])
		}
		if exp.Solution.Energy.ActiveEUPerTick <= 0 {
			t.Fatalf("expected positive EU/t for PTFE production, got %+v", exp.Solution.Energy)
		}
	})
}
