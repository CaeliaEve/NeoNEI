package plan

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

// ExpandRequest describes a production graph to build or an open port to fill.
type ExpandRequest struct {
	Mode              string             `json:"mode,omitempty"`
	TimeUnit          string             `json:"timeUnit,omitempty"`
	Objective         string             `json:"objective,omitempty"`
	Lang              string             `json:"lang,omitempty"`
	Targets           []FlowTarget       `json:"targets,omitempty"`
	Target            string             `json:"target,omitempty"`
	Amount            float64            `json:"amount,omitempty"`
	Nodes             []FlowNodeInput    `json:"nodes,omitempty"`
	ExpandEntityID    string             `json:"expandEntityId,omitempty"`
	RecipeID          string             `json:"recipeId,omitempty"`
	CandidatesOnly    bool               `json:"candidatesOnly,omitempty"`
	CandidateLimit    int                `json:"candidateLimit,omitempty"`
	MaxDepth          *int               `json:"maxDepth,omitempty"`
	MaxNodes          *int               `json:"maxNodes,omitempty"`
	MaxVoltageTier    string             `json:"maxVoltageTier,omitempty"`
	DefaultPreset     string             `json:"defaultPreset,omitempty"`
	DefaultCoil       string             `json:"defaultCoil,omitempty"`
	PreferAdapters    []string           `json:"preferAdapters,omitempty"`
	ExcludeCategories []string           `json:"excludeCategories,omitempty"`
	BaseBus           []string           `json:"baseBus,omitempty"`
	Overrides         map[string]string  `json:"overrides,omitempty"`
	MaxTotalEU        float64            `json:"maxTotalEu,omitempty"`
	MaxInputs         map[string]float64 `json:"maxInputs,omitempty"`
}

// CandidateRecipe describes an eligible producer and its default machine preview.
type CandidateRecipe struct {
	RecipeID      string              `json:"recipeId"`
	CategoryID    string              `json:"categoryId"`
	Adapter       string              `json:"adapter"`
	NetYield      float64             `json:"netYield"`
	Probabilistic bool                `json:"probabilistic"`
	Fake          bool                `json:"fake,omitempty"`
	VoltageTier   *string             `json:"voltageTier"`
	EUPerTick     *int64              `json:"euPerTick"`
	DurationTicks *int64              `json:"durationTicks"`
	Overclock     OverclockResult     `json:"overclock"`
	Recipe        store.RecipeSummary `json:"recipe"`
}

// ExpandResult contains a solved graph or a list of producers for an open port.
type ExpandResult struct {
	Truncated       bool                         `json:"truncated"`
	Graph           FlowRequest                  `json:"graph"`
	Solution        *FlowResult                  `json:"solution,omitempty"`
	Candidates      []CandidateRecipe            `json:"candidates,omitempty"`
	TotalCandidates int                          `json:"totalCandidates,omitempty"`
	Entities        map[string]store.ItemSummary `json:"entities,omitempty"`
}

// Expand fills one open port or builds a production graph breadth first.
func Expand(db catalog, req ExpandRequest) (*ExpandResult, error) {
	maxDepth, maxNodes, limit, err := req.limits()
	if err != nil {
		return nil, err
	}
	if len(req.Targets) == 0 && req.Target != "" {
		amount := req.Amount
		if amount == 0 {
			amount = 1
		}
		req.Targets = []FlowTarget{{EntityID: req.Target, Amount: amount}}
	}
	graph := FlowRequest{
		Mode: req.Mode, TimeUnit: req.TimeUnit, Objective: req.Objective, Lang: req.Lang,
		Targets: req.Targets, Nodes: append([]FlowNodeInput{}, req.Nodes...), BaseBus: req.BaseBus,
		MaxTotalEU: req.MaxTotalEU, MaxInputs: req.MaxInputs,
	}
	if req.CandidatesOnly {
		if strings.TrimSpace(req.ExpandEntityID) == "" {
			return nil, invalid("candidatesOnly requires expandEntityId")
		}
		// Candidate lookup does not require a graph, but supplied targets must be valid.
		if len(graph.Targets) != 0 {
			targets := FlowRequest{Targets: graph.Targets}
			if err := targets.validate(); err != nil {
				return nil, err
			}
		}
	} else if err := graph.validate(); err != nil {
		return nil, err
	}

	selector, err := req.selector(db)
	if err != nil {
		return nil, err
	}
	if req.CandidatesOnly {
		return req.previewCandidates(selector, limit)
	}

	nodes := newExpansionNodes(&graph, req)
	var truncated bool
	if req.ExpandEntityID != "" {
		var selected candidate
		if req.RecipeID != "" {
			selected, err = expansionProducer(selector, req.ExpandEntityID, req.RecipeID)
		} else {
			selected, _, err = selector.selectBest(req.ExpandEntityID, nil)
		}
		if err != nil {
			return nil, err
		}
		if selected.yield > 0 && !nodes.recipes[selected.recipe.ID] {
			nodes.add(selected)
		}
	} else {
		truncated, err = nodes.expandBreadthFirst(selector, maxDepth, maxNodes)
		if err != nil {
			return nil, err
		}
	}
	solution, err := Solve(db, graph)
	if err != nil {
		return nil, err
	}
	return &ExpandResult{Truncated: truncated, Graph: graph, Solution: solution}, nil
}

func (req ExpandRequest) limits() (depth, nodes, candidates int, err error) {
	depth, nodes, candidates = 6, 64, 20
	if req.MaxDepth != nil {
		depth = *req.MaxDepth
	}
	if req.MaxNodes != nil {
		nodes = *req.MaxNodes
	}
	if req.CandidateLimit != 0 {
		candidates = req.CandidateLimit
	}
	switch {
	case depth < 1 || depth > 12:
		err = invalid("maxDepth must be between 1 and 12")
	case nodes < 1 || nodes > maxFlowNodes:
		err = invalid("maxNodes must be between 1 and %d", maxFlowNodes)
	case candidates < 1 || candidates > 100:
		err = invalid("candidateLimit must be between 1 and 100")
	case req.MaxVoltageTier != "" && tierRank(req.MaxVoltageTier) < 0:
		err = invalid("unknown maxVoltageTier %q", req.MaxVoltageTier)
	}
	if err == nil {
		if _, ok := LookupPreset(req.DefaultPreset); req.DefaultPreset != "" && !ok {
			err = invalid("unknown defaultPreset %q", req.DefaultPreset)
		} else if _, ok := LookupCoil(req.DefaultCoil); req.DefaultCoil != "" && !ok {
			err = invalid("unknown defaultCoil %q", req.DefaultCoil)
		}
	}
	return
}

func (req ExpandRequest) selector(db catalog) (*recipeSelector, error) {
	ids := make(map[string]bool, len(req.Targets)+1)
	for _, target := range req.Targets {
		ids[target.EntityID] = true
	}
	if req.ExpandEntityID != "" {
		ids[req.ExpandEntityID] = true
	}
	kinds, err := db.EntityKinds(sortedKeys(ids))
	if err != nil {
		return nil, err
	}
	for _, target := range req.Targets {
		if kinds[target.EntityID] == "" {
			return nil, fmt.Errorf("target %q: %w", target.EntityID, store.ErrNotFound)
		}
	}
	if req.ExpandEntityID != "" && kinds[req.ExpandEntityID] == "" {
		return nil, fmt.Errorf("expandEntityId %q: %w", req.ExpandEntityID, store.ErrNotFound)
	}

	cfg := selectorConfig{
		base: set(req.BaseBus), excluded: req.ExcludeCategories,
		adapters:  make(map[string]int, len(req.PreferAdapters)),
		overrides: make(map[string]store.RecipeSummary, len(req.Overrides)),
	}
	if tier := tierRank(req.MaxVoltageTier); tier >= 0 {
		cfg.aboveVoltageTiers = VoltageTiers[tier+1:]
	}
	for _, adapter := range req.PreferAdapters {
		if _, exists := cfg.adapters[adapter]; !exists {
			cfg.adapters[adapter] = len(cfg.adapters)
		}
	}
	selector := newRecipeSelector(db, cfg)
	for id, kind := range kinds {
		selector.kinds[id] = kind
	}
	for _, id := range sortedKeys(req.Overrides) {
		selected, err := expansionProducer(selector, id, req.Overrides[id])
		if err != nil {
			return nil, fmt.Errorf("override: %w", err)
		}
		selector.overrides[id] = selected.recipe
	}
	return selector, nil
}

func expansionProducer(selector *recipeSelector, id, recipeID string) (candidate, error) {
	r, err := selector.GetRecipeSummary(recipeID)
	if errors.Is(err, store.ErrNotFound) {
		return candidate{}, invalid("unknown recipeId %q", recipeID)
	}
	if err != nil {
		return candidate{}, err
	}
	if !canProduce(r, id) {
		return candidate{}, invalid("recipe %q does not produce %q", recipeID, id)
	}
	if err := selector.loadChoiceKinds([]store.RecipeSummary{r}); err != nil {
		return candidate{}, err
	}
	selected := selector.evaluate(r, id, nil)
	if selected.yield <= 0 {
		return candidate{}, invalid("recipe %q has no positive net yield for %q", recipeID, id)
	}
	return selected, nil
}

func (req ExpandRequest) machine(r store.RecipeSummary) MachineConfig {
	cfg := MachineConfig{Preset: req.DefaultPreset, VoltageTier: req.MaxVoltageTier, CoilTier: req.DefaultCoil}
	if cfg.Preset == "" {
		cfg.Preset = DefaultPresetForCategory(r.Category)
	}
	if cfg.VoltageTier == "" && r.VoltageTier != nil {
		cfg.VoltageTier = *r.VoltageTier
	}
	return cfg
}

func (req ExpandRequest) previewCandidates(selector *recipeSelector, limit int) (*ExpandResult, error) {
	ranked, count, err := selector.listCandidates(req.ExpandEntityID, limit, nil)
	if err != nil {
		return nil, err
	}
	res := &ExpandResult{Candidates: make([]CandidateRecipe, 0, len(ranked)), TotalCandidates: count}
	refs := map[string]string{req.ExpandEntityID: selector.kinds[req.ExpandEntityID]}
	for _, c := range ranked {
		r := c.recipe
		for _, in := range r.Inputs {
			for _, ch := range in.Choices {
				refs[ch.Key] = in.Kind
				for _, ret := range ch.Returns {
					refs[ret.Key] = ret.Kind
				}
			}
		}
		for _, out := range r.Outputs {
			refs[out.Key] = out.Kind
		}
		res.Candidates = append(res.Candidates, CandidateRecipe{
			RecipeID: r.ID, CategoryID: r.Category, Adapter: r.Adapter, NetYield: c.yield,
			Probabilistic: expansionProbabilistic(c), Fake: c.fake,
			VoltageTier: r.VoltageTier, EUPerTick: r.EUPerTick, DurationTicks: r.DurationTicks,
			Overclock: CalculateOverclock(ExtractRecipePhysics(r), req.machine(r)), Recipe: r,
		})
	}
	delete(refs, "")
	res.Entities, err = selector.Hydrate(refs, req.Lang)
	if err != nil {
		return nil, err
	}
	return res, nil
}

func expansionProbabilistic(c candidate) bool {
	for _, out := range c.recipe.Outputs {
		if out.Key != "" && out.Amount > 0 && out.Chance > 0 && out.Chance < 10000 {
			return true
		}
	}
	for _, ch := range c.choices {
		if ch.Key == "" || ch.Consume == "keep" || ch.Chance <= 0 || ch.Chance >= 10000 {
			continue
		}
		if ch.Amount > 0 || slices.ContainsFunc(ch.Returns, func(ret dump.ReturnStack) bool {
			return ret.Key != "" && ret.Amount > 0
		}) {
			return true
		}
	}
	return false
}

type expansionNodes struct {
	graph        *FlowRequest
	defaults     ExpandRequest
	recipes, ids map[string]bool
	nextID       int
}

func newExpansionNodes(graph *FlowRequest, req ExpandRequest) *expansionNodes {
	n := &expansionNodes{
		graph: graph, defaults: req, recipes: make(map[string]bool, len(graph.Nodes)),
		ids: make(map[string]bool, len(graph.Nodes)), nextID: len(graph.Nodes) + 1,
	}
	for _, node := range graph.Nodes {
		n.recipes[node.RecipeID], n.ids[node.ID] = true, true
	}
	return n
}

func (n *expansionNodes) add(c candidate) {
	var id string
	for {
		id = fmt.Sprintf("n%d", n.nextID)
		n.nextID++
		if !n.ids[id] {
			break
		}
	}
	node := FlowNodeInput{ID: id, RecipeID: c.recipe.ID, Machine: n.defaults.machine(c.recipe)}
	// Keep the same alternatives when Solve inspects the graph. A selected
	// choice can be what produces an intermediate container return.
	for i, in := range c.recipe.Inputs {
		if len(in.Choices) > 1 && c.choices[i].Key != "" {
			if node.ChoiceMap == nil {
				node.ChoiceMap = make(map[int]string)
			}
			node.ChoiceMap[in.Slot] = c.choices[i].Key
		}
	}
	n.graph.Nodes = append(n.graph.Nodes, node)
	n.recipes[c.recipe.ID], n.ids[id] = true, true
}

func (n *expansionNodes) expandBreadthFirst(selector *recipeSelector, maxDepth, maxNodes int) (bool, error) {
	type pending struct {
		id    string
		depth int
	}
	queue := make([]pending, 0, len(n.graph.Targets))
	for _, target := range n.graph.Targets {
		queue = append(queue, pending{target.EntityID, 0})
	}
	produced := make(map[string]bool)
	register := func(r store.RecipeSummary, choices []dump.RecipeChoice, inputDepth int) {
		for _, out := range r.Outputs {
			if out.Key != "" && expected(out.Amount, out.Chance) > 0 {
				produced[out.Key] = true
			}
		}
		for _, ch := range choices {
			for _, ret := range ch.Returns {
				if ret.Key != "" && expected(ret.Amount, returnChance(ch)) > 0 {
					produced[ret.Key] = true
				}
			}
			if ch.Key != "" && ch.Consume != "keep" && expected(ch.Amount, ch.Chance) > 0 {
				queue = append(queue, pending{ch.Key, inputDepth})
			}
		}
	}
	if len(n.graph.Nodes) != 0 {
		recipes, err := selector.RecipeSummaries(sortedKeys(n.recipes))
		if errors.Is(err, store.ErrNotFound) {
			return false, invalid("nodes contain an unknown recipeId")
		}
		if err != nil {
			return false, err
		}
		byID := make(map[string]store.RecipeSummary, len(recipes))
		for _, r := range recipes {
			byID[r.ID] = r
		}
		if err := selector.loadChoiceKinds(recipes); err != nil {
			return false, err
		}
		for _, node := range n.graph.Nodes {
			r, ok := byID[node.RecipeID]
			if !ok {
				return false, invalid("node %q has unknown recipeId %q", node.ID, node.RecipeID)
			}
			register(r, n.placedChoices(selector, r, node), 1)
		}
	}

	expanded := make(map[string]bool)
	truncated := false
	for head := 0; head < len(queue); head++ {
		id, depth := queue[head].id, queue[head].depth
		if selector.base[id] || expanded[id] {
			continue
		}
		expanded[id] = true
		if override, forced := selector.overrides[id]; forced {
			if n.recipes[override.ID] {
				continue
			}
		} else if produced[id] {
			continue
		}
		if depth >= maxDepth || len(n.graph.Nodes) >= maxNodes {
			truncated = true
			continue
		}
		selected, _, err := selector.selectBest(id, nil)
		if err != nil {
			return false, err
		}
		if selected.yield <= 0 || n.recipes[selected.recipe.ID] {
			continue
		}
		n.add(selected)
		register(selected.recipe, selected.choices, depth+1)
	}
	return truncated, nil
}

// Match Solve's choice policy for nodes whose inputs were already configured.
func (n *expansionNodes) placedChoices(selector *recipeSelector, recipe store.RecipeSummary, node FlowNodeInput) []dump.RecipeChoice {
	var target string
	for _, t := range n.graph.Targets {
		if canProduce(recipe, t.EntityID) {
			target = t.EntityID
			break
		}
	}
	choices := selector.evaluate(recipe, target, nil).choices
	for i, in := range recipe.Inputs {
		if key := node.ChoiceMap[in.Slot]; key != "" {
			if at := slices.IndexFunc(in.Choices, func(c dump.RecipeChoice) bool { return c.Key == key }); at >= 0 {
				choices[i] = in.Choices[at]
			}
		}
	}
	return choices
}
