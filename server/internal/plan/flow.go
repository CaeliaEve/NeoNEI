package plan

import (
	"cmp"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

type FlowTarget struct {
	EntityID string  `json:"entityId"`
	Amount   float64 `json:"amount"`
}

type FlowNodeInput struct {
	ID          string         `json:"id"`
	RecipeID    string         `json:"recipeId"`
	Machine     MachineConfig  `json:"machine"`
	ChoiceMap   map[int]string `json:"choiceMap,omitempty"`
	PinMachines float64        `json:"pinMachines,omitempty"`
	MaxMachines float64        `json:"maxMachines,omitempty"`
}

type FlowRequest struct {
	Mode       string             `json:"mode,omitempty"`
	TimeUnit   string             `json:"timeUnit,omitempty"`
	Objective  string             `json:"objective,omitempty"`
	Lang       string             `json:"lang,omitempty"`
	Targets    []FlowTarget       `json:"targets"`
	Nodes      []FlowNodeInput    `json:"nodes"`
	BaseBus    []string           `json:"baseBus,omitempty"`
	MaxTotalEU float64            `json:"maxTotalEu,omitempty"`
	MaxInputs  map[string]float64 `json:"maxInputs,omitempty"`
}

type FlowPort struct {
	Slot          int     `json:"slot"`
	EntityID      string  `json:"entityId"`
	Kind          string  `json:"kind"`
	PerRun        float64 `json:"perRun"`
	TotalRate     float64 `json:"totalRate"`
	Chance        int     `json:"chance"`
	Probabilistic bool    `json:"probabilistic"`
	Consume       string  `json:"consume,omitempty"`
}

type FlowNodeResult struct {
	ID              string          `json:"id"`
	RecipeID        string          `json:"recipeId"`
	CategoryID      string          `json:"categoryId"`
	Adapter         string          `json:"adapter"`
	Runs            float64         `json:"runs"`
	RunsPerSec      float64         `json:"runsPerSec"`
	ExactMachines   float64         `json:"exactMachines"`
	CeilMachines    int             `json:"ceilMachines"`
	ActiveEUPerTick float64         `json:"activeEuPerTick"`
	PeakEUPerTick   float64         `json:"peakEuPerTick"`
	AmpsNeeded      float64         `json:"ampsNeeded"`
	TotalTicks      float64         `json:"totalTicks"`
	TotalEU         float64         `json:"totalEu"`
	Probabilistic   bool            `json:"probabilistic"`
	Overclock       OverclockResult `json:"overclock"`
	Inputs          []FlowPort      `json:"inputs"`
	Outputs         []FlowPort      `json:"outputs"`
}

type FlowEdge struct {
	ID            string  `json:"id"`
	FromNodeID    string  `json:"fromNodeId"`
	ToNodeID      string  `json:"toNodeId"`
	EntityID      string  `json:"entityId"`
	Kind          string  `json:"kind"`
	Amount        float64 `json:"amount"`
	Probabilistic bool    `json:"probabilistic"`
	IsCycle       bool    `json:"isCycle"`
}

type MaterialFlow struct {
	EntityID       string  `json:"entityId"`
	Kind           string  `json:"kind"`
	Amount         float64 `json:"amount"`
	RecycledAmount float64 `json:"recycledAmount"`
	Source         string  `json:"source,omitempty"`
}

type StartupSeed struct {
	EntityID            string  `json:"entityId"`
	Kind                string  `json:"kind"`
	SuggestedSeedAmount float64 `json:"suggestedSeedAmount"`
	RecycledAmount      float64 `json:"recycledAmount"`
	CycleIndex          int     `json:"cycleIndex"`
}

type CycleGroup struct {
	Index    int      `json:"index"`
	NodeIDs  []string `json:"nodeIds"`
	EdgeIDs  []string `json:"edgeIds"`
	Entities []string `json:"entities"`
}

type MachineSummary struct {
	CategoryID      string  `json:"categoryId"`
	Adapter         string  `json:"adapter"`
	Preset          string  `json:"preset"`
	VoltageTier     string  `json:"voltageTier"`
	ExactMachines   float64 `json:"exactMachines"`
	CeilMachines    int     `json:"ceilMachines"`
	Runs            float64 `json:"runs"`
	ActiveEUPerTick float64 `json:"activeEuPerTick"`
	PeakEUPerTick   float64 `json:"peakEuPerTick"`
	AmpsNeeded      float64 `json:"ampsNeeded"`
	TotalTicks      float64 `json:"totalTicks"`
	TotalEU         float64 `json:"totalEu"`
}

type EnergySummary struct {
	ActiveEUPerTick float64             `json:"activeEuPerTick"`
	PeakEUPerTick   float64             `json:"peakEuPerTick"`
	TotalEU         float64             `json:"totalEu"`
	ByTier          []TierEnergySummary `json:"byTier"`
}

type TierEnergySummary struct {
	VoltageTier     string  `json:"voltageTier"`
	MachineVoltage  int64   `json:"machineVoltage"`
	ActiveEUPerTick float64 `json:"activeEuPerTick"`
	PeakEUPerTick   float64 `json:"peakEuPerTick"`
	AmpsNeeded      float64 `json:"ampsNeeded"`
	CeilMachines    int     `json:"ceilMachines"`
}

type Diagnostic struct {
	Severity string `json:"severity"`
	Code     string `json:"code"`
	NodeID   string `json:"nodeId,omitempty"`
	EntityID string `json:"entityId,omitempty"`
	Message  string `json:"message"`
}

type FlowResult struct {
	Status        string                       `json:"status"`
	Mode          string                       `json:"mode"`
	TimeUnit      string                       `json:"timeUnit"`
	Objective     string                       `json:"objective"`
	AchievedScale float64                      `json:"achievedScale"`
	Targets       []FlowTarget                 `json:"targets"`
	Nodes         []FlowNodeResult             `json:"nodes"`
	Edges         []FlowEdge                   `json:"edges"`
	Cycles        []CycleGroup                 `json:"cycles"`
	RawInputs     []MaterialFlow               `json:"rawInputs"`
	Catalysts     []MaterialFlow               `json:"catalysts"`
	Byproducts    []MaterialFlow               `json:"byproducts"`
	StartupSeeds  []StartupSeed                `json:"startupSeeds"`
	Machines      []MachineSummary             `json:"machines"`
	Energy        EnergySummary                `json:"energy"`
	Diagnostics   []Diagnostic                 `json:"diagnostics"`
	Entities      map[string]store.ItemSummary `json:"entities"`
}

const (
	maxFlowNodes = 256
	flowEps      = 1e-9
)

func (req *FlowRequest) validate() error {
	switch req.Mode {
	case "":
		req.Mode = "rate"
	case "rate", "batch":
	default:
		return invalid("mode must be rate or batch")
	}
	switch req.TimeUnit {
	case "":
		req.TimeUnit = "s"
	case "t", "s", "m":
	default:
		return invalid("timeUnit must be t, s, or m")
	}
	switch req.Objective {
	case "":
		req.Objective = "min_eu"
	case "min_eu", "min_machines", "min_raw", "max_target":
	default:
		return invalid("objective must be min_eu, min_machines, min_raw, or max_target")
	}
	if len(req.Targets) == 0 {
		return invalid("at least one target is required")
	}
	targets := make(map[string]bool, len(req.Targets))
	for _, target := range req.Targets {
		if strings.TrimSpace(target.EntityID) == "" || !nonnegativeFinite(target.Amount) || target.Amount <= 0 || target.Amount > 1e9 {
			return invalid("each target requires an entityId and an amount greater than 0 and at most 1e9")
		}
		if targets[target.EntityID] {
			return invalid("duplicate target %q", target.EntityID)
		}
		targets[target.EntityID] = true
	}
	if len(req.Nodes) > maxFlowNodes {
		return invalid("at most %d nodes are allowed", maxFlowNodes)
	}
	if !nonnegativeFinite(req.MaxTotalEU) {
		return invalid("maxTotalEu must be finite and nonnegative")
	}
	for _, id := range sortedKeys(req.MaxInputs) {
		if strings.TrimSpace(id) == "" {
			return invalid("maxInputs requires nonempty entity IDs")
		}
		if !nonnegativeFinite(req.MaxInputs[id]) {
			return invalid("maxInputs for %q must be finite and nonnegative", id)
		}
	}
	for _, id := range req.BaseBus {
		if strings.TrimSpace(id) == "" {
			return invalid("baseBus requires nonempty entity IDs")
		}
	}
	bounded := req.MaxTotalEU > 0 || len(req.MaxInputs) > 0
	nodes := make(map[string]bool, len(req.Nodes))
	for _, node := range req.Nodes {
		if strings.TrimSpace(node.ID) == "" || strings.TrimSpace(node.RecipeID) == "" {
			return invalid("each node requires an id and recipeId")
		}
		if nodes[node.ID] {
			return invalid("duplicate node id %q", node.ID)
		}
		nodes[node.ID] = true
		if !nonnegativeFinite(node.PinMachines) || !nonnegativeFinite(node.MaxMachines) {
			return invalid("node %q pinMachines and maxMachines must be finite and nonnegative", node.ID)
		}
		bounded = bounded || node.PinMachines > 0 || node.MaxMachines > 0
		if err := validateFlowMachine(node.ID, node.Machine); err != nil {
			return err
		}
	}
	if req.Objective == "max_target" && !bounded {
		return invalid("max_target requires maxTotalEu, maxInputs, pinMachines, or maxMachines")
	}
	return nil
}

func nonnegativeFinite(n float64) bool { return n >= 0 && !math.IsInf(n, 1) }

func validateFlowMachine(id string, cfg MachineConfig) error {
	if cfg.VoltageTier != "" && tierRank(cfg.VoltageTier) < 0 {
		return invalid("node %q has unknown voltageTier %q", id, cfg.VoltageTier)
	}
	if mode := cfg.OCMode; mode != "" && mode != "standard" && mode != "perfect" && mode != "none" {
		return invalid("node %q has unknown ocMode %q", id, mode)
	}
	if _, ok := LookupCoil(cfg.CoilTier); cfg.CoilTier != "" && !ok {
		return invalid("node %q has unknown coilTier %q", id, cfg.CoilTier)
	}
	if _, ok := LookupPreset(cfg.Preset); cfg.Preset != "" && !ok {
		return invalid("node %q has unknown preset %q", id, cfg.Preset)
	}
	if cfg.Parallel < 0 || cfg.Amperage < 0 || cfg.MachineHeat < 0 ||
		!nonnegativeFinite(cfg.SpeedMultiplier) || !nonnegativeFinite(cfg.EutDiscount) {
		return invalid("node %q machine settings must be finite and nonnegative", id)
	}
	return nil
}

func secondsPerUnit(unit string) float64 {
	switch unit {
	case "t":
		return 1.0 / 20
	case "m":
		return 60
	default:
		return 1
	}
}

type flowQuantity struct {
	amount        float64
	probabilistic bool
}

type flowNode struct {
	input       FlowNodeInput
	result      FlowNodeResult
	in, out     map[string]flowQuantity
	runCapacity float64 // runs per chosen rate unit (per second in batch)
	energyCost  float64 // EU/t per run in rate mode, total EU per recipe run in batch
}

type flowGraph struct {
	nodes       []flowNode
	entities    []string // ordered conservation rows
	refs        map[string]string
	target      map[string]float64
	base        map[string]bool
	hasProducer map[string]bool
}

// Solve balances the explicitly supplied recipe nodes against a common material bus.
func Solve(db catalog, req FlowRequest) (*FlowResult, error) {
	if err := req.validate(); err != nil {
		return nil, err
	}
	res := &FlowResult{
		Mode: req.Mode, TimeUnit: req.TimeUnit, Objective: req.Objective, Targets: slices.Clone(req.Targets),
		Nodes: []FlowNodeResult{}, Edges: []FlowEdge{}, Cycles: []CycleGroup{}, RawInputs: []MaterialFlow{},
		Catalysts: []MaterialFlow{}, Byproducts: []MaterialFlow{}, StartupSeeds: []StartupSeed{},
		Machines: []MachineSummary{}, Energy: EnergySummary{ByTier: []TierEnergySummary{}}, Diagnostics: []Diagnostic{},
	}
	g, err := inspectFlow(db, req, res)
	if err != nil {
		return nil, err
	}

	scale := 1.0
	var solved LPResult
	switch {
	case slices.ContainsFunc(req.Nodes, conflictingMachineLimits):
		solved.Status = LPInfeasible
	case req.Objective == "max_target":
		solved = SolveLP(g.program(req, 0, true))
		if solved.Status == LPOptimal {
			scale = max(0, solved.X[len(solved.X)-1])
			// Fix the maximum target before optimizing EU. Keep the import
			// restrictions in both stages, including when the maximum is zero.
			solved = SolveLP(g.program(req, scale, false))
		}
	default:
		solved = SolveLP(g.program(req, scale, false))
	}
	res.Status = string(solved.Status)
	if solved.Status == LPOptimal {
		res.AchievedScale = scale
		for i := range res.Targets {
			res.Targets[i].Amount *= scale
		}
		g.reportSolution(res, solved.X)
	} else {
		g.reportFailure(res, solved.Status)
		for _, node := range g.nodes {
			res.Nodes = append(res.Nodes, node.result)
		}
	}
	res.Entities, err = db.Hydrate(g.refs, req.Lang)
	if err != nil {
		return nil, err
	}
	return res, nil
}

func inspectFlow(db catalog, req FlowRequest, res *FlowResult) (*flowGraph, error) {
	g := &flowGraph{
		nodes: make([]flowNode, 0, len(req.Nodes)), refs: make(map[string]string),
		target: make(map[string]float64, len(req.Targets)), base: set(req.BaseBus), hasProducer: make(map[string]bool),
	}
	entities := make(map[string]bool)
	for _, target := range req.Targets {
		g.target[target.EntityID] = target.Amount
		entities[target.EntityID] = true
	}
	for id := range req.MaxInputs {
		entities[id] = true
	}
	references := set(req.BaseBus)
	for id := range entities {
		references[id] = true
	}
	kinds, err := db.EntityKinds(sortedKeys(references))
	if err != nil {
		return nil, err
	}
	for _, target := range req.Targets {
		if kinds[target.EntityID] == "" {
			return nil, fmt.Errorf("target %q: %w", target.EntityID, store.ErrNotFound)
		}
	}
	for id, kind := range kinds {
		g.refs[id] = kind
	}
	recipeIDs := make(map[string]bool, len(req.Nodes))
	for _, node := range req.Nodes {
		recipeIDs[node.RecipeID] = true
	}
	recipes, err := db.RecipeSummaries(sortedKeys(recipeIDs))
	if errors.Is(err, store.ErrNotFound) {
		return nil, invalid("nodes contain an unknown recipeId")
	}
	if err != nil {
		return nil, err
	}
	byID := make(map[string]store.RecipeSummary, len(recipes))
	for _, recipe := range recipes {
		byID[recipe.ID] = recipe
	}
	selector := newRecipeSelector(db, selectorConfig{base: g.base})
	maps.Copy(selector.kinds, kinds)
	if err := selector.loadChoiceKinds(recipes); err != nil {
		return nil, err
	}
	for _, input := range req.Nodes {
		recipe, ok := byID[input.RecipeID]
		if !ok {
			return nil, invalid("node %q has unknown recipeId %q", input.ID, input.RecipeID)
		}
		node, err := g.inspectNode(req, selector, recipe, input)
		if err != nil {
			return nil, err
		}
		oc := node.result.Overclock
		if oc.Underpowered {
			res.Diagnostics = append(res.Diagnostics, Diagnostic{Severity: "warning", Code: "underpowered", NodeID: input.ID,
				Message: "The configured voltage and amperage cannot power this recipe."})
		}
		if oc.InsufficientHeat {
			res.Diagnostics = append(res.Diagnostics, Diagnostic{Severity: "warning", Code: "insufficient_heat", NodeID: input.ID,
				Message: fmt.Sprintf("Requires %d K; configured machine supplies %d K.", oc.RecipeHeat, oc.EffectiveHeat)})
		}
		for id := range node.in {
			entities[id] = true
		}
		for id := range node.out {
			entities[id], g.hasProducer[id] = true, true
		}
		g.nodes = append(g.nodes, node)
	}
	g.entities = sortedKeys(entities)
	return g, nil
}

func (g *flowGraph) inspectNode(req FlowRequest, selector *recipeSelector, recipe store.RecipeSummary, input FlowNodeInput) (flowNode, error) {
	cfg := input.Machine
	if cfg.Preset == "" {
		cfg.Preset = DefaultPresetForCategory(recipe.Category)
	}
	oc := CalculateOverclock(ExtractRecipePhysics(recipe), cfg)
	n := flowNode{
		input: input,
		result: FlowNodeResult{ID: input.ID, RecipeID: recipe.ID, CategoryID: recipe.Category, Adapter: recipe.Adapter,
			Overclock: oc, Inputs: []FlowPort{}, Outputs: []FlowPort{}},
		in: make(map[string]flowQuantity), out: make(map[string]flowQuantity),
		runCapacity: oc.RunsPerSec1,
	}
	if req.Mode == "rate" {
		n.runCapacity *= secondsPerUnit(req.TimeUnit)
		if n.runCapacity > 0 {
			n.energyCost = float64(oc.EUPerTick) / n.runCapacity
		}
	} else if oc.HasDuration {
		n.energyCost = float64(oc.DurationTicks) / (float64(oc.ActualParallel) * oc.SubTickBatch) * float64(oc.EUPerTick)
	}
	if !nonnegativeFinite(n.runCapacity) || !nonnegativeFinite(n.energyCost) ||
		!nonnegativeFinite(input.PinMachines*n.runCapacity) || !nonnegativeFinite(input.MaxMachines*n.runCapacity) ||
		(n.runCapacity > 0 && !nonnegativeFinite(1/n.runCapacity)) {
		return flowNode{}, invalid("node %q machine settings exceed the supported numeric range", input.ID)
	}

	// Usually the choice follows the base bus and catalog ranking. If the
	// recipe would otherwise fail to produce a target (e.g. a container
	// return), the selector can pick the alternative with positive net yield.
	var target string
	for _, t := range req.Targets {
		if canProduce(recipe, t.EntityID) {
			target = t.EntityID
			break
		}
	}
	choices, err := selector.defaultChoices(recipe, target, nil)
	if err != nil {
		return flowNode{}, err
	}
	for _, out := range recipe.Outputs {
		g.addPort(&n, true, out.Slot, out.Key, out.Kind, expected(out.Amount, out.Chance), out.Chance, "")
	}
	for i, slot := range recipe.Inputs {
		ch := choices[i]
		if key := input.ChoiceMap[slot.Slot]; key != "" {
			if index := slices.IndexFunc(slot.Choices, func(c dump.RecipeChoice) bool { return c.Key == key }); index >= 0 {
				ch = slot.Choices[index]
			}
		}
		if ch.Consume == "keep" {
			g.addPort(&n, false, slot.Slot, ch.Key, slot.Kind, max(1, float64(ch.Amount)), 10000, ch.Consume)
		} else {
			g.addPort(&n, false, slot.Slot, ch.Key, slot.Kind, expected(ch.Amount, ch.Chance), ch.Chance, ch.Consume)
		}
		for _, ret := range ch.Returns {
			chance := returnChance(ch)
			g.addPort(&n, true, slot.Slot, ret.Key, ret.Kind, expected(ret.Amount, chance), chance, "")
		}
	}
	return n, nil
}

func (g *flowGraph) addPort(n *flowNode, output bool, slot int, id, kind string, amount float64, chance int, consume string) {
	if id == "" || amount <= 0 {
		return
	}
	if g.refs[id] == "" {
		g.refs[id] = kind
	}
	port := FlowPort{Slot: slot, EntityID: id, Kind: g.refs[id], PerRun: amount, Chance: chance,
		Consume: consume, Probabilistic: chance > 0 && chance < 10000}
	n.result.Probabilistic = n.result.Probabilistic || port.Probabilistic
	q := n.in
	if output {
		n.result.Outputs = append(n.result.Outputs, port)
		q = n.out
	} else {
		n.result.Inputs = append(n.result.Inputs, port)
	}
	if consume != "keep" {
		old := q[id]
		q[id] = flowQuantity{amount: old.amount + amount, probabilistic: old.probabilistic || port.Probabilistic}
	}
}

func (g *flowGraph) program(req FlowRequest, scale float64, maximize bool) LinearProgram {
	n, m := len(g.nodes), len(g.entities)
	lambda := n + 2*m
	lp := LinearProgram{NumVars: lambda}
	if maximize {
		lp.NumVars++
	}
	lp.Cost = make([]float64, lp.NumVars)
	objective := req.Objective
	if objective == "max_target" {
		objective = "min_eu"
	}
	for i, id := range g.entities {
		row := LPConstraint{Op: LPEq, RHS: g.target[id] * scale}
		for j, node := range g.nodes {
			if net := node.out[id].amount - node.in[id].amount; net != 0 {
				row.Terms = append(row.Terms, LPTerm{j, net})
			}
		}
		// In reverse mode, target and internal imports cannot stand in for
		// production. Absent columns stay at zero in both LP stages.
		deficit := g.hasProducer[id] && !g.base[id]
		if req.Objective != "max_target" || (g.target[id] == 0 && !deficit) {
			row.Terms = append(row.Terms, LPTerm{n + i, 1})
		}
		row.Terms = append(row.Terms, LPTerm{n + m + i, -1})
		if maximize && g.target[id] > 0 {
			row.Terms = append(row.Terms, LPTerm{lambda, -g.target[id]})
		}
		lp.Rows = append(lp.Rows, row)
		if !maximize {
			lp.Cost[n+i], lp.Cost[n+m+i] = 10, 1e-3
			if deficit {
				lp.Cost[n+i] = 1e6
			} else if objective == "min_raw" {
				lp.Cost[n+i] = 100
			}
		}
	}
	energy := LPConstraint{Op: LPLE, RHS: req.MaxTotalEU}
	for i, node := range g.nodes {
		// Batch quantity bounds use each machine's per-second recipe capacity.
		if node.input.PinMachines > 0 {
			lp.Rows = append(lp.Rows, LPConstraint{Terms: []LPTerm{{i, 1}}, Op: LPEq, RHS: node.input.PinMachines * node.runCapacity})
		}
		if node.input.MaxMachines > 0 {
			lp.Rows = append(lp.Rows, LPConstraint{Terms: []LPTerm{{i, 1}}, Op: LPLE, RHS: node.input.MaxMachines * node.runCapacity})
		}
		if req.MaxTotalEU > 0 && node.energyCost > 0 {
			energy.Terms = append(energy.Terms, LPTerm{i, node.energyCost})
		}
		if !maximize {
			switch objective {
			case "min_eu":
				lp.Cost[i] = 1e-5*node.energyCost + 1e-5
			case "min_machines":
				lp.Cost[i] = 1e-5
				if node.runCapacity > 0 {
					lp.Cost[i] += 1e-3 / node.runCapacity
				}
			case "min_raw":
				lp.Cost[i] = 1e-4
			}
		}
	}
	if len(energy.Terms) > 0 {
		lp.Rows = append(lp.Rows, energy)
	}
	for i, id := range g.entities {
		if cap, ok := req.MaxInputs[id]; ok {
			lp.Rows = append(lp.Rows, LPConstraint{Terms: []LPTerm{{n + i, 1}}, Op: LPLE, RHS: cap})
		}
	}
	if maximize {
		lp.Cost[lambda] = -1
	}
	return lp
}

func conflictingMachineLimits(node FlowNodeInput) bool {
	return node.MaxMachines > 0 && node.PinMachines > node.MaxMachines
}

func (g *flowGraph) reportFailure(res *FlowResult, status LPStatus) {
	d := Diagnostic{Severity: "error"}
	switch status {
	case LPInfeasible:
		d.Code, d.Message = "infeasible_constraints", "The graph cannot satisfy conservation with the current pins and caps."
		for _, n := range g.nodes {
			if conflictingMachineLimits(n.input) {
				res.Diagnostics = append(res.Diagnostics, Diagnostic{Severity: "error", Code: "conflicting_machine_limits",
					NodeID: n.input.ID, Message: "pinMachines exceeds maxMachines."})
			}
		}
	case LPUnbounded:
		d.Code, d.Message = "unbounded_max_target", "The supplied bounds do not limit target production; cap a producing node, its energy, or its external inputs."
	case LPIterLimit:
		d.Code, d.Message = "iteration_limit", "The solver reached its pivot limit before finding a solution."
	}
	res.Diagnostics = append(res.Diagnostics, d)
}

func (g *flowGraph) reportSolution(res *FlowResult, x []float64) {
	n, m := len(g.nodes), len(g.entities)
	runs, external, excess := x[:n], x[n:n+m], x[n+m:n+2*m]
	catalysts := make(map[string]float64)
	for i, node := range g.nodes {
		result := node.result
		result.Runs = max(0, runs[i])
		for j, port := range result.Inputs {
			if port.Consume == "keep" {
				if result.Runs > flowEps {
					catalysts[port.EntityID] = max(catalysts[port.EntityID], port.PerRun)
				}
			} else {
				result.Inputs[j].TotalRate = port.PerRun * result.Runs
			}
		}
		for j, port := range result.Outputs {
			result.Outputs[j].TotalRate = port.PerRun * result.Runs
		}
		oc := result.Overclock
		if res.Mode == "rate" {
			result.RunsPerSec = result.Runs / secondsPerUnit(res.TimeUnit)
			if node.runCapacity > 0 {
				result.ExactMachines = result.Runs / node.runCapacity
				result.CeilMachines = int(math.Ceil(result.ExactMachines - flowEps))
				result.ActiveEUPerTick = result.ExactMachines * float64(oc.EUPerTick)
				result.PeakEUPerTick = float64(result.CeilMachines) * float64(oc.EUPerTick)
				result.AmpsNeeded = result.ActiveEUPerTick / float64(oc.MachineVoltage)
			}
		} else if oc.HasDuration && result.Runs > flowEps {
			machines := 1.0
			if node.input.MaxMachines > 0 {
				machines = min(machines, node.input.MaxMachines)
			}
			if node.input.PinMachines > 0 {
				machines = node.input.PinMachines
			}
			result.ExactMachines = machines
			result.CeilMachines = int(math.Ceil(machines - flowEps))
			result.ActiveEUPerTick = machines * float64(oc.EUPerTick)
			result.PeakEUPerTick = float64(result.CeilMachines) * float64(oc.EUPerTick)
			if oc.MachineVoltage > 0 {
				result.AmpsNeeded = result.ActiveEUPerTick / float64(oc.MachineVoltage)
			}
			result.TotalTicks = result.Runs * float64(oc.DurationTicks) / (float64(oc.ActualParallel) * oc.SubTickBatch * machines)
			// More machines shorten the wall time without reducing the energy for the whole batch.
			result.TotalEU = node.energyCost * result.Runs
		}
		res.Nodes = append(res.Nodes, result)
	}
	for _, id := range sortedKeys(catalysts) {
		res.Catalysts = append(res.Catalysts, MaterialFlow{EntityID: id, Kind: g.refs[id], Amount: catalysts[id]})
	}

	edges, order := g.allocateEdges(runs)
	recycled := g.reportCycles(res, edges, order, external)
	for i, id := range g.entities {
		if amount := external[i]; amount > flowEps {
			source := "open_port"
			if g.base[id] {
				source = "base_bus"
			} else if g.hasProducer[id] {
				source = "deficit"
				if amount > 1e-7 {
					res.Diagnostics = append(res.Diagnostics, Diagnostic{Severity: "warning", Code: "deficit", EntityID: id,
						Message: "Production does not cover demand; external makeup is required."})
				}
			}
			res.RawInputs = append(res.RawInputs, MaterialFlow{EntityID: id, Kind: g.refs[id], Amount: amount,
				RecycledAmount: recycled[id], Source: source})
		}
		if amount := excess[i]; amount > flowEps {
			res.Byproducts = append(res.Byproducts, MaterialFlow{EntityID: id, Kind: g.refs[id], Amount: amount, RecycledAmount: recycled[id]})
		}
	}
	res.summarizeMachines()
}

type allocatedEdge struct {
	FlowEdge
	from, to int // node indices for SCC traversal
}

func (g *flowGraph) allocateEdges(runs []float64) ([]allocatedEdge, []int) {
	order := make([]int, len(g.nodes))
	for i := range order {
		order[i] = i
	}
	slices.SortFunc(order, func(a, b int) int { return cmp.Compare(g.nodes[a].input.ID, g.nodes[b].input.ID) })
	type portFlow struct {
		node int
		flowQuantity
	}
	var edges []allocatedEdge
	supply, demand := make([]portFlow, 0, len(order)), make([]portFlow, 0, len(order))
	for _, id := range g.entities {
		supply, demand = supply[:0], demand[:0]
		for _, i := range order {
			n := g.nodes[i]
			if q := n.out[id]; q.amount*runs[i] > flowEps {
				q.amount *= runs[i]
				supply = append(supply, portFlow{i, q})
			}
			if q := n.in[id]; q.amount*runs[i] > flowEps {
				q.amount *= runs[i]
				demand = append(demand, portFlow{i, q})
			}
		}
		for p, c := 0, 0; p < len(supply) && c < len(demand); {
			from, to := &supply[p], &demand[c]
			amount := min(from.amount, to.amount)
			edges = append(edges, allocatedEdge{FlowEdge: FlowEdge{
				ID: "e" + strconv.Itoa(len(edges)+1), FromNodeID: g.nodes[from.node].input.ID, ToNodeID: g.nodes[to.node].input.ID,
				EntityID: id, Kind: g.refs[id], Amount: amount, Probabilistic: from.probabilistic || to.probabilistic,
			}, from: from.node, to: to.node})
			from.amount -= amount
			to.amount -= amount
			if from.amount <= flowEps {
				p++
			}
			if to.amount <= flowEps {
				c++
			}
		}
	}
	return edges, order
}

// flowComponents returns Tarjan SCC labels for the active internal graph.
func flowComponents(order []int, edges []allocatedEdge) []int {
	graph := make([][]int, len(order))
	for _, edge := range edges {
		graph[edge.from] = append(graph[edge.from], edge.to)
	}
	index, low, component := make([]int, len(order)), make([]int, len(order)), make([]int, len(order))
	onStack := make([]bool, len(order))
	stack := make([]int, 0, len(order))
	serial, nextComponent := 0, 0
	var visit func(int)
	visit = func(node int) {
		serial++
		index[node], low[node] = serial, serial
		stack = append(stack, node)
		onStack[node] = true
		for _, other := range graph[node] {
			if index[other] == 0 {
				visit(other)
				low[node] = min(low[node], low[other])
			} else if onStack[other] {
				low[node] = min(low[node], index[other])
			}
		}
		if low[node] == index[node] {
			for {
				last := len(stack) - 1
				member := stack[last]
				stack = stack[:last]
				component[member], onStack[member] = nextComponent, false
				if member == node {
					break
				}
			}
			nextComponent++
		}
	}
	for _, node := range order {
		if index[node] == 0 {
			visit(node)
		}
	}
	return component
}

func (g *flowGraph) reportCycles(res *FlowResult, edges []allocatedEdge, order []int, external []float64) map[string]float64 {
	component := flowComponents(order, edges)
	type cycle struct {
		nodes []int
		edges []string
		flows map[string]float64
	}
	cyclic := make(map[int]*cycle)
	recycled := make(map[string]float64)
	for _, edge := range edges {
		label := component[edge.from]
		if label == component[edge.to] {
			edge.IsCycle = true
			c := cyclic[label]
			if c == nil {
				c = &cycle{flows: make(map[string]float64)}
				cyclic[label] = c
			}
			c.edges = append(c.edges, edge.ID)
			c.flows[edge.EntityID] += edge.Amount
			recycled[edge.EntityID] += edge.Amount
		}
		res.Edges = append(res.Edges, edge.FlowEdge)
	}
	var groups []*cycle
	for _, node := range order {
		if c := cyclic[component[node]]; c != nil {
			if len(c.nodes) == 0 {
				groups = append(groups, c)
			}
			c.nodes = append(c.nodes, node)
		}
	}
	for i, c := range groups {
		group := CycleGroup{Index: i, EdgeIDs: c.edges, Entities: sortedKeys(c.flows)}
		for _, node := range c.nodes {
			group.NodeIDs = append(group.NodeIDs, g.nodes[node].input.ID)
		}
		for _, id := range group.Entities {
			if externalIndex, _ := slices.BinarySearch(g.entities, id); external[externalIndex] <= 1e-6 {
				var seed float64
				for _, node := range c.nodes {
					seed = max(seed, g.nodes[node].in[id].amount)
				}
				res.StartupSeeds = append(res.StartupSeeds, StartupSeed{EntityID: id, Kind: g.refs[id],
					SuggestedSeedAmount: seed, RecycledAmount: c.flows[id], CycleIndex: i})
			}
		}
		res.Cycles = append(res.Cycles, group)
	}
	return recycled
}

func (res *FlowResult) summarizeMachines() {
	machines := make(map[[4]string]MachineSummary)
	tiers := make(map[string]TierEnergySummary)
	for _, n := range res.Nodes {
		if n.Runs <= flowEps {
			continue
		}
		oc := n.Overclock
		key := [4]string{n.CategoryID, n.Adapter, oc.Preset, oc.VoltageTier}
		m := machines[key]
		m.CategoryID, m.Adapter, m.Preset, m.VoltageTier = key[0], key[1], key[2], key[3]
		m.ExactMachines += n.ExactMachines
		m.CeilMachines += n.CeilMachines
		m.Runs += n.Runs
		m.ActiveEUPerTick += n.ActiveEUPerTick
		m.PeakEUPerTick += n.PeakEUPerTick
		m.AmpsNeeded += n.AmpsNeeded
		m.TotalTicks += n.TotalTicks
		m.TotalEU += n.TotalEU
		machines[key] = m

		res.Energy.ActiveEUPerTick += n.ActiveEUPerTick
		res.Energy.PeakEUPerTick += n.PeakEUPerTick
		res.Energy.TotalEU += n.TotalEU
		tier := tiers[oc.VoltageTier]
		tier.VoltageTier, tier.MachineVoltage = oc.VoltageTier, oc.MachineVoltage
		tier.ActiveEUPerTick += n.ActiveEUPerTick
		tier.PeakEUPerTick += n.PeakEUPerTick
		tier.AmpsNeeded += n.AmpsNeeded
		tier.CeilMachines += n.CeilMachines
		tiers[oc.VoltageTier] = tier
	}
	for _, m := range machines {
		res.Machines = append(res.Machines, m)
	}
	slices.SortFunc(res.Machines, func(a, b MachineSummary) int {
		return cmp.Or(cmp.Compare(a.CategoryID, b.CategoryID), cmp.Compare(a.Adapter, b.Adapter),
			cmp.Compare(a.Preset, b.Preset), cmp.Compare(tierRank(a.VoltageTier), tierRank(b.VoltageTier)))
	})
	for _, tier := range VoltageTiers {
		if summary, ok := tiers[tier]; ok {
			res.Energy.ByTier = append(res.Energy.ByTier, summary)
		}
	}
}
