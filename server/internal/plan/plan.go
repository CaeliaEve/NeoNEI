// Package plan builds a bounded production tree from a read-only catalog.
package plan

import (
	"cmp"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

type Request struct {
	Target            string            `json:"target"`
	Amount            float64           `json:"amount"`
	Lang              string            `json:"lang"`
	MaxDepth          *int              `json:"maxDepth"`
	MaxNodes          *int              `json:"maxNodes"`
	MaxVoltageTier    string            `json:"maxVoltageTier"`
	PreferAdapters    []string          `json:"preferAdapters"`
	ExcludeCategories []string          `json:"excludeCategories"`
	BaseItems         []string          `json:"baseItems"`
	Overrides         map[string]string `json:"overrides"`
}

type Node struct {
	EntityID         string  `json:"entityId"`
	Amount           float64 `json:"amount"`
	Status           string  `json:"status"`
	RecipeID         string  `json:"recipeId,omitempty"`
	CategoryID       string  `json:"categoryId,omitempty"`
	Adapter          string  `json:"adapter,omitempty"`
	Runs             float64 `json:"runs,omitempty"`
	EUPerTick        *int64  `json:"euPerTick"`
	VoltageTier      *string `json:"voltageTier"`
	DurationTicks    *int64  `json:"durationTicks"`
	TotalTicks       float64 `json:"totalTicks"`
	TotalEU          float64 `json:"totalEu"`
	AlternativeCount int     `json:"alternativeCount"`
	Children         []Node  `json:"children"`
}

type Material struct {
	EntityID string  `json:"entityId"`
	Kind     string  `json:"kind"`
	Amount   float64 `json:"amount"`
}

type Machine struct {
	CategoryID     string  `json:"categoryId"`
	Adapter        string  `json:"adapter"`
	Runs           float64 `json:"runs"`
	TotalTicks     float64 `json:"totalTicks"`
	TotalEU        float64 `json:"totalEu"`
	MaxVoltageTier string  `json:"maxVoltageTier"`
}

type Result struct {
	Target     string                       `json:"target"`
	Amount     float64                      `json:"amount"`
	Truncated  bool                         `json:"truncated"`
	Root       Node                         `json:"root"`
	RawInputs  []Material                   `json:"rawInputs"`
	Catalysts  []Material                   `json:"catalysts"`
	Byproducts []Material                   `json:"byproducts"`
	Machines   []Machine                    `json:"machines"`
	Entities   map[string]store.ItemSummary `json:"entities"`
}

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

type solver struct {
	catalog
	maxDepth, maxNodes          int
	nodeCount                   int
	truncated                   bool
	base, ancestors             map[string]bool
	excluded, aboveVoltageTiers []string
	adapters                    map[string]int
	overrides                   map[string]store.RecipeSummary
	recipes                     map[string]*recipeCandidates
	kinds, refs                 map[string]string
	raw, catalysts, products    map[string]float64
	machines                    map[[2]string]Machine
}

func Build(db catalog, req Request) (*Result, error) {
	if strings.TrimSpace(req.Target) == "" {
		return nil, invalid("target is required")
	}
	if req.Amount == 0 {
		req.Amount = 1
	}
	if math.IsNaN(req.Amount) || req.Amount <= 0 || req.Amount > 1e9 {
		return nil, invalid("amount must be greater than 0 and at most 1e9")
	}
	maxDepth, maxNodes := 6, 500
	if req.MaxDepth != nil {
		maxDepth = *req.MaxDepth
	}
	if req.MaxNodes != nil {
		maxNodes = *req.MaxNodes
	}
	if maxDepth < 1 || maxDepth > 12 {
		return nil, invalid("maxDepth must be between 1 and 12")
	}
	if maxNodes < 1 || maxNodes > 2000 {
		return nil, invalid("maxNodes must be between 1 and 2000")
	}
	maxTier := tierRank(req.MaxVoltageTier)
	if req.MaxVoltageTier != "" && maxTier < 0 {
		return nil, invalid("maxVoltageTier must be a GregTech tier (ULV through MAX)")
	}
	if len(req.PreferAdapters) == 0 {
		req.PreferAdapters = defaultAdapters
	}
	kinds, err := db.EntityKinds([]string{req.Target})
	if err != nil {
		return nil, err
	}
	kind := kinds[req.Target]
	if kind == "" {
		return nil, store.ErrNotFound
	}
	var aboveVoltageTiers []string
	if maxTier >= 0 {
		aboveVoltageTiers = tiers[maxTier+1:]
	}
	s := &solver{
		catalog: db, maxDepth: maxDepth, maxNodes: maxNodes,
		base: set(req.BaseItems), ancestors: map[string]bool{},
		excluded: req.ExcludeCategories, aboveVoltageTiers: aboveVoltageTiers,
		adapters: make(map[string]int), overrides: make(map[string]store.RecipeSummary),
		recipes: make(map[string]*recipeCandidates), kinds: kinds, refs: map[string]string{},
		raw: map[string]float64{}, catalysts: map[string]float64{}, products: map[string]float64{},
		machines: map[[2]string]Machine{},
	}
	for _, adapter := range req.PreferAdapters {
		if _, exists := s.adapters[adapter]; !exists {
			s.adapters[adapter] = len(s.adapters)
		}
	}
	for _, id := range sortedKeys(req.Overrides) {
		recipeID := req.Overrides[id]
		r, err := db.GetRecipeSummary(recipeID)
		if errors.Is(err, store.ErrNotFound) || (err == nil && !canProduce(r, id)) {
			return nil, invalid("override recipe %q does not produce %q", recipeID, id)
		}
		if err != nil {
			return nil, err
		}
		s.overrides[id] = r
	}
	root, err := s.visit(req.Target, kind, req.Amount, 0)
	if err != nil {
		return nil, err
	}
	entities, err := db.Hydrate(s.refs, req.Lang)
	if err != nil {
		return nil, err
	}
	machines := make([]Machine, 0, len(s.machines))
	for _, m := range s.machines {
		machines = append(machines, m)
	}
	slices.SortFunc(machines, func(a, b Machine) int {
		return cmp.Or(cmp.Compare(a.CategoryID, b.CategoryID), cmp.Compare(a.Adapter, b.Adapter))
	})
	return &Result{Target: req.Target, Amount: req.Amount, Root: root, Truncated: s.truncated,
		RawInputs: s.materials(s.raw), Catalysts: s.materials(s.catalysts), Byproducts: s.materials(s.products),
		Machines: machines, Entities: entities}, nil
}

func (s *solver) visit(id, kind string, amount float64, depth int) (Node, error) {
	s.refs[id] = kind
	n := Node{EntityID: id, Amount: amount, Children: []Node{}}
	// Once the evaluation budget is spent, keep the pending requirements as limit leaves.
	if s.nodeCount >= s.maxNodes {
		s.truncated = true
		n.Status = "limit"
	} else {
		s.nodeCount++
		switch {
		case s.ancestors[id]:
			n.Status = "cycle"
		case s.base[id]:
			n.Status = "base"
		case depth >= s.maxDepth:
			n.Status = "max_depth"
			s.truncated = true
		}
	}
	if n.Status != "" {
		s.raw[id] += amount
		return n, nil
	}

	s.ancestors[id] = true
	defer delete(s.ancestors, id)
	selected, count, err := s.selectRecipe(id)
	if err != nil {
		return Node{}, err
	}
	n.AlternativeCount = count
	if selected.yield <= 0 {
		n.Status = "raw"
		s.raw[id] += amount
		return n, nil
	}

	r := selected.recipe
	n.Status, n.RecipeID, n.CategoryID, n.Adapter = "crafted", r.ID, r.Category, r.Adapter
	n.DurationTicks, n.EUPerTick, n.VoltageTier = r.DurationTicks, r.EUPerTick, r.VoltageTier
	n.Runs = amount / selected.yield
	if n.DurationTicks != nil {
		n.TotalTicks = n.Runs * float64(*n.DurationTicks)
	}
	if n.EUPerTick != nil {
		n.TotalEU = n.TotalTicks * float64(*n.EUPerTick)
	}
	key := [2]string{r.Category, r.Adapter}
	m := s.machines[key]
	m.CategoryID, m.Adapter = r.Category, r.Adapter
	m.Runs, m.TotalTicks, m.TotalEU = m.Runs+n.Runs, m.TotalTicks+n.TotalTicks, m.TotalEU+n.TotalEU
	if r.VoltageTier != nil && tierRank(*r.VoltageTier) > tierRank(m.MaxVoltageTier) {
		m.MaxVoltageTier = *r.VoltageTier
	}
	s.machines[key] = m

	for _, out := range r.Outputs {
		s.byproduct(id, out.Key, out.Kind, n.Runs*expected(out.Amount, out.Chance))
	}
	for i, choice := range selected.choices {
		if choice.Key == "" {
			continue
		}
		kind := r.Inputs[i].Kind
		for _, ret := range choice.Returns {
			s.byproduct(id, ret.Key, ret.Kind, n.Runs*expected(ret.Amount, returnChance(choice)))
		}
		if choice.Consume == "keep" {
			s.refs[choice.Key] = kind
			s.catalysts[choice.Key] = max(s.catalysts[choice.Key], 1, float64(choice.Amount))
		} else if need := n.Runs * expected(choice.Amount, choice.Chance); need > 0 {
			child, err := s.visit(choice.Key, kind, need, depth+1)
			if err != nil {
				return Node{}, err
			}
			n.Children = append(n.Children, child)
		}
	}
	return n, nil
}

func (s *solver) byproduct(target, id, kind string, amount float64) {
	if id != target && id != "" && amount > 0 {
		s.refs[id] = kind
		s.products[id] += amount
	}
}

func (s *solver) materials(totals map[string]float64) []Material {
	out := make([]Material, 0, len(totals))
	for _, id := range sortedKeys(totals) {
		out = append(out, Material{EntityID: id, Kind: s.refs[id], Amount: totals[id]})
	}
	return out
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
