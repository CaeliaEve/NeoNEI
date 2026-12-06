# NeoFlow Backend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended) or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace NeoNEI's legacy DFS tree planner (`server/internal/plan`, `POST /api/v1/plan`) with **NeoFlow** — a Grasshopper-inspired parametric flow-graph linear programming (LP) solver with exact GTNH 2.9.2 overclock physics, `/api/v1/flow/{presets,expand,solve}` HTTP endpoints, upgraded `neonei_plan` MCP integration, and a lightweight `web/` compatibility update so the frontend remains green ahead of the NeoFlow canvas milestone.

**Architecture:**
- `server/internal/plan/overclock.go` ports GTNH 2.9.2 `OverclockCalculator`, `HeatingCoilLevel`, and `ParallelHelper` power clamping directly from `gregtech-5.09.54.277.jar` formulas, plus built-in machine presets and era Base Bus definitions.
- `server/internal/plan/simplex.go` implements a pure-Go, zero-dependency Two-Phase Simplex LP solver with Bland's anti-cycling rule, degenerate artificial basis cleanup, and iteration guardrails (`CGO_ENABLED=0`).
- `server/internal/plan/selection.go` preserves and adapts NeoNEI's recipe-ranking, OreDict slot choice, and expected-yield heuristics for graph expansion and candidate previewing.
- `server/internal/plan/flow.go` models the directed flow graph (`FlowRequest` / `FlowResult`), assembles conservation & capacity constraints (`rate` + `batch`, multi-target, `min_eu` / `min_machines` / `min_raw`, and two-stage lexicographic `max_target` reverse solving), allocates concrete flow edges, detects cycles via Tarjan SCC, separates non-consumed catalysts and cycle `startupSeeds`, and emits structured diagnostics.
- `server/internal/plan/expand.go` implements progressive BFS auto-expansion with `recipeId`/co-product node deduplication up to `baseBus`, single open-port expansion, and ranked `candidatesOnly` previews with precomputed overclock metrics.
- `server/internal/api/flow.go` exposes `GET /api/v1/flow/presets`, `POST /api/v1/flow/expand`, and `POST /api/v1/flow/solve`, removing legacy `/api/v1/plan`.
- `server/internal/mcp/` upgrades `neonei_plan` to target `POST /api/v1/flow/expand` with structured object/boolean schema validation.
- `web/src/` updates API types, client, and `PlannerView` in place (keeping `web/src` at `<= 42` files) to consume `/api/v1/flow/expand` and `/api/v1/flow/solve`.

**Tech Stack:** Go 1.24+ (`CGO_ENABLED=0`, standard library + existing 2 direct deps in `server/go.mod`), SQLite (`catalog.db` read-only via `server/internal/store`), React 19 / TypeScript / Vitest / Vite in `web/`.

**Design Spec:** `docs/superpowers/specs/2026-12-07-neoflow-backend-design.md`

---

## File Map

| Action | Path | Responsibility |
| :--- | :--- | :--- |
| Modify | `server/internal/store/query.go` | Add `EntityIDsByKeys(keys []string) (map[string]string, error)` using existing `UNIQUE` indexes on `items.item_key` and `fluids.fluid_key` (zero schema change). |
| Modify | `server/internal/store/query_test.go` | Unit test `EntityIDsByKeys`. |
| Create | `server/internal/plan/overclock.go` | Voltage table (`ULV`..`MAX`), `HeatingCoilLevel` table, exact GTNH 2.9.2 `CalculateOverclock` with `ParallelHelper` clamping, recipe property extractor (`coil_heat`, `amperage`), machine presets, category default preset mapper, era Base Bus preset definitions & hydration (`Presets`). |
| Create | `server/internal/plan/overclock_test.go` | Exact unit tests matching GTNH 2.9.2 bytecode (ULV floor, 4x/2x, LCR 4x/4x, EBF 900K/1800K/HV+ hatch bonus, ParallelHelper clamping, 1t clamp & sub-tick throughput, underpowered & insufficient heat, presets). |
| Create | `server/internal/plan/simplex.go` | Pure Go Two-Phase Simplex LP solver (`SolveLP`) with Bland's rule, slack/surplus/artificial handling, degenerate artificial elimination, infeasible/unbounded/iteration-limit statuses. |
| Create | `server/internal/plan/simplex_test.go` | Unit tests covering Distillation Tower 1-in/6-out with slack, coupled recycling loop, multi-producer objective trade-offs, capped maximization, infeasibility, unboundedness, degeneracy. |
| Modify | `server/internal/plan/selection.go` | Adapt `selection.go` from legacy `solver` to reusable `recipeSelector` (used by `expand.go` and `flow.go` for ranked recipe lookup, OreDict default choice, and candidate previewing). |
| Create | `server/internal/plan/flow.go` | `FlowRequest`, `FlowResult`, nodes, ports, edges, cycles, startup seeds, diagnostics, conservation LP builder, two-stage lexicographic `max_target`, greedy deterministic edge allocation, Tarjan SCC, `Solve(db, req)`. |
| Create | `server/internal/plan/expand.go` | `ExpandRequest`, `ExpandResult`, `CandidateRecipe`, progressive BFS auto-expansion with `recipeId`/co-product deduplication, single open-port expansion, `candidatesOnly` mode, `Expand(db, req)`. |
| Create | `server/internal/plan/flow_test.go` | Synthetic unit tests (multi-output, chemical loop + startup seeds, catalysts, probabilistic yields, `batch` vs `rate`, `pinMachines`/`maxMachines`/`maxTotalEu`/`maxInputs`, `max_target`, conflicting pins) + real GTNH 2.9.2 `dcc49ce5/catalog.db` golden tests (PTFE, Distillation Tower, EBF coil ladder, 4A IV reverse solve). |
| Create | `server/internal/plan/expand_test.go` | Unit tests for BFS deduplication, co-product reuse, open-port expansion, `candidatesOnly` with OC previews, overrides, filters, and validation errors. |
| Delete | `server/internal/plan/plan.go` | Legacy DFS tree solver (clean replacement). |
| Delete | `server/internal/plan/plan_test.go` | Legacy DFS tree tests (coverage migrated to `flow_test.go` & `expand_test.go`). |
| Create | `server/internal/api/flow.go` | HTTP handlers for `GET /api/v1/flow/presets`, `POST /api/v1/flow/expand`, `POST /api/v1/flow/solve` (256 KiB JSON body limit for rich graphs, `Cache-Control: no-store` on POST, ETag/cache on GET presets). |
| Delete | `server/internal/api/plan.go` | Legacy `/api/v1/plan` handler. |
| Modify | `server/internal/api/api.go` | Register `/api/v1/flow/presets`, `/api/v1/flow/expand`, `/api/v1/flow/solve`; remove `/api/v1/plan`; update OPTIONS `Allow` header. |
| Modify | `server/internal/api/api_test.go` | Replace `TestBatch1PlanHTTP` with comprehensive `TestNeoFlowHTTP` covering presets, expand, solve, validation, and method/CORS rules. |
| Modify | `server/internal/api/web_test.go` | Update passthrough test routes from `/api/v1/plan` to `/api/v1/flow/presets` and `/api/v1/flow/expand`. |
| Modify | `docs/api.md` | Document `/api/v1/flow/{presets,expand,solve}` and updated `neonei_plan` MCP tool; remove `/api/v1/plan`. |
| Modify | `server/internal/mcp/tools.go` | Upgrade `neonei_plan` schema (targets/target, mode, timeUnit, maxVoltageTier, objective, maxTotalEu, baseBus, overrides, etc.) and extend `schema.accepts()` for `boolean` & nested `object` properties. |
| Modify | `server/internal/mcp/http.go` | Route `neonei_plan` to `POST /api/v1/flow/expand` (normalizing shorthand `target` + `amount` into `targets` if provided). |
| Modify | `server/internal/mcp/mcp_test.go` | Update MCP tool tests for new `neonei_plan` payload & `/api/v1/flow/expand` route. |
| Modify | `web/src/api/types.ts` | Replace legacy `Plan*` types with NeoFlow API types (`FlowPresetsResponse`, `FlowExpandRequest`, `FlowExpandResponse`, `FlowRequest`, `FlowResult`, etc.). |
| Modify | `web/src/api/client.ts` | Replace `api.plan` with `api.flowPresets`, `api.flowExpand`, `api.flowSolve`. |
| Modify | `web/src/views/planner.ts` | Update helper state/request builders for NeoFlow (`mode`, `timeUnit`, `maxVoltageTier`, `baseBus`, `overrides`, `makeFlowExpandRequest`). |
| Modify | `web/src/views/PlanTreeNode.tsx` | Adapt to render a solved `FlowNodeResult` card (machine badge, exact/ceil machine count, active/peak EU/t, recipe switcher, base-bus toggle, cycle indicator) without adding new files (`web/src` stays at 42). |
| Modify | `web/src/views/PlannerView.tsx` | Adapt to call `api.flowExpand`, render mode/timeUnit/voltage controls, solved nodes, flow edges/cycles/startup seeds summary, and raw/catalyst/byproduct/machine totals. |
| Modify | `web/src/i18n.ts` | Add localized EN/ZH labels for NeoFlow rate/batch/timeUnit/machines/cycles/startup seeds. |
| Modify | `web/src/w2.test.ts` | Update `production plan requests` test block to assert NeoFlow request helpers & rendering. |

---

## Task 1: Store Key Resolution Helper (`EntityIDsByKeys`)

**Files:**
- Modify: `server/internal/store/query.go`
- Modify: `server/internal/store/query_test.go`

- [ ] **Step 1: Add failing test for `EntityIDsByKeys` in `server/internal/store/query_test.go`**

Read the end of `server/internal/store/query_test.go` to find the existing fixture helper, then append a test `TestEntityIDsByKeys`:

```go
func TestEntityIDsByKeys(t *testing.T) {
	st := openTestStore(t) // use the existing store test helper in query_test.go
	got, err := st.EntityIDsByKeys([]string{steelKey, fluidKey, "missing:key@0"})
	if err != nil {
		t.Fatal(err)
	}
	if got[steelKey] == "" || got[fluidKey] == "" {
		t.Fatalf("expected item and fluid IDs, got %+v", got)
	}
	if _, exists := got["missing:key@0"]; exists {
		t.Fatalf("missing key should not be present: %+v", got)
	}
	empty, err := st.EntityIDsByKeys(nil)
	if err != nil || len(empty) != 0 {
		t.Fatalf("empty input: %+v (%v)", empty, err)
	}
}
```

- [ ] **Step 2: Run test to confirm compilation failure**

Run in `E:\codex\NEI\NeoNEI\server`:
```powershell
go test ./internal/store -run TestEntityIDsByKeys
```
Expected: FAIL (`st.EntityIDsByKeys undefined`).

- [ ] **Step 3: Implement `EntityIDsByKeys` in `server/internal/store/query.go`**

Place right below `EntityKinds` in `server/internal/store/query.go`:

```go
// EntityIDsByKeys maps raw item_key / fluid_key values to their catalog entity IDs.
func (s *Store) EntityIDsByKeys(keys []string) (map[string]string, error) {
	if len(keys) == 0 {
		return map[string]string{}, nil
	}
	raw, err := json.Marshal(keys)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.Query(`WITH want AS (SELECT value AS k FROM json_each(?))
 SELECT i.item_key, i.id FROM want JOIN items i ON i.item_key=want.k
 UNION ALL
 SELECT f.fluid_key, f.id FROM want JOIN fluids f ON f.fluid_key=want.k`, string(raw))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make(map[string]string, len(keys))
	for rows.Next() {
		var key, id string
		if err := rows.Scan(&key, &id); err != nil {
			return nil, err
		}
		result[key] = id
	}
	return result, rows.Err()
}
```

- [ ] **Step 4: Run `store` package tests to verify pass**

```powershell
go test ./internal/store
```
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add server/internal/store/query.go server/internal/store/query_test.go
git commit -m "store: add EntityIDsByKeys lookup for NeoFlow base bus presets"
```

---

## Task 2: Exact GTNH 2.9.2 Overclock Calculator & Presets (`overclock.go`)

**Files:**
- Create: `server/internal/plan/overclock.go`
- Create: `server/internal/plan/overclock_test.go`

- [ ] **Step 1: Write comprehensive failing tests in `server/internal/plan/overclock_test.go`**

Cover every verified formula from `gregtech-5.09.54.277.jar` (`OverclockCalculator`, `HeatingCoilLevel`, `ParallelHelper`):

```go
package plan

import (
	"math"
	"testing"
)

func almostEqual(a, b, tol float64) bool {
	return math.Abs(a-b) <= tol
}

func TestVoltageAndCoilTables(t *testing.T) {
	if TierVoltage("ULV") != 8 || TierVoltage("LV") != 32 || TierVoltage("IV") != 8192 || TierVoltage("MAX") != 2147483640 {
		t.Fatalf("unexpected tier voltages: ULV=%d LV=%d IV=%d MAX=%d",
			TierVoltage("ULV"), TierVoltage("LV"), TierVoltage("IV"), TierVoltage("MAX"))
	}
	if TierVoltage("INVALID") != 0 {
		t.Fatalf("invalid tier should return 0")
	}
	if c, ok := LookupCoil("cupronickel"); !ok || c.Heat != 1801 || c.Tier != "LV" {
		t.Fatalf("cupronickel coil: %+v (%v)", c, ok)
	}
	if c, ok := LookupCoil("hssg"); !ok || c.Heat != 5401 || c.Tier != "IV" {
		t.Fatalf("hssg coil: %+v (%v)", c, ok)
	}
	if c, ok := LookupCoil("eternal"); !ok || c.Heat != 13501 || c.Tier != "MAX" {
		t.Fatalf("eternal coil: %+v (%v)", c, ok)
	}
}

func TestOverclockStandardAndULVFloor(t *testing.T) {
	// 1) ULV 8 EU/t recipe in LV machine -> 0 overclocks (32 EU/t LV floor!)
	res := CalculateOverclock(
		RecipePhysics{EUPerTick: 8, BaseDurationTicks: 100, HasDuration: true},
		MachineConfig{Preset: "singleblock", VoltageTier: "LV"},
	)
	if res.Overclocks != 0 || res.EUPerTick != 8 || res.DurationTicks != 100 || res.Underpowered {
		t.Fatalf("ULV in LV floor failed: %+v", res)
	}

	// 2) ULV 8 EU/t recipe in MV machine -> 1 overclock (128 / 32 = 4 => 1 OC)
	res = CalculateOverclock(
		RecipePhysics{EUPerTick: 8, BaseDurationTicks: 100, HasDuration: true},
		MachineConfig{Preset: "singleblock", VoltageTier: "MV"},
	)
	if res.Overclocks != 1 || res.EUPerTick != 32 || res.DurationTicks != 50 {
		t.Fatalf("ULV in MV failed: %+v", res)
	}

	// 3) LV 30 EU/t, 200t recipe in HV singleblock -> 2 standard OCs (4^2=16x EU, 2^2=4x speed)
	res = CalculateOverclock(
		RecipePhysics{EUPerTick: 30, BaseDurationTicks: 200, HasDuration: true},
		MachineConfig{Preset: "singleblock", VoltageTier: "HV"},
	)
	if res.Overclocks != 2 || res.EUPerTick != 480 || res.DurationTicks != 50 || !almostEqual(res.RunsPerSec1, 0.4, 1e-9) {
		t.Fatalf("LV in HV standard OC failed: %+v", res)
	}

	// 4) Underpowered: HV 480 EU/t in LV machine
	res = CalculateOverclock(
		RecipePhysics{EUPerTick: 480, BaseDurationTicks: 100, HasDuration: true},
		MachineConfig{Preset: "singleblock", VoltageTier: "LV"},
	)
	if !res.Underpowered || res.TiersAbove != -1 {
		t.Fatalf("expected underpowered: %+v", res)
	}
}

func TestOverclockLCRPerfectAndSubTick(t *testing.T) {
	// LCR (4x/4x perfect OC, 2A hatch): LV 30 EU/t, 160t in HV (512V) -> 2 perfect OCs -> 480 EU/t, 10t
	res := CalculateOverclock(
		RecipePhysics{EUPerTick: 30, BaseDurationTicks: 160, HasDuration: true},
		MachineConfig{Preset: "lcr", VoltageTier: "HV"},
	)
	if res.Overclocks != 2 || res.EUPerTick != 480 || res.DurationTicks != 10 || !almostEqual(res.SubTickBatch, 1.0, 1e-9) {
		t.Fatalf("LCR HV perfect OC failed: %+v", res)
	}

	// Sub-tick clamp: LV 30 EU/t, 20t in IV LCR (8192V, 4 perfect OCs -> 20 / 256 = 0.078125t)
	res = CalculateOverclock(
		RecipePhysics{EUPerTick: 30, BaseDurationTicks: 20, HasDuration: true},
		MachineConfig{Preset: "lcr", VoltageTier: "IV"},
	)
	if res.DurationTicks != 1 || !almostEqual(res.SubTickBatch, 256.0/20.0, 1e-6) {
		t.Fatalf("LCR sub-tick failed: %+v", res)
	}

	// Singleblock clamps to 1t WITHOUT sub-tick batching
	sb := CalculateOverclock(
		RecipePhysics{EUPerTick: 30, BaseDurationTicks: 2, HasDuration: true},
		MachineConfig{Preset: "singleblock", VoltageTier: "EV"},
	)
	if sb.DurationTicks != 1 || !almostEqual(sb.SubTickBatch, 1.0, 1e-9) {
		t.Fatalf("singleblock should not sub-tick: %+v", sb)
	}
}

func TestOverclockEBFCoilBonusesAndParallelHelperClamping(t *testing.T) {
	// Titanium-like EBF recipe: 480 EU/t, 400t, 1700K
	// EBF on HV (512V, 2A -> +100K hatch bonus) with Nichrome coil (3601K) => effectiveHeat = 3701K.
	// heatSurplus = 3701 - 1700 = 2001K => floor(2001/900) = 2 EU discounts (0.95^2 = 0.9025),
	// floor(2001/1800) = 1 heat perfect OC upgrade!
	// singleParallelEUt = 480 * 0.9025 = 433.2. On EV (2048V, 2A -> 1 OC):
	// effectiveHeat on EV = 3601 + 100*(4-2) = 3801K, surplus = 2101K -> 2 discounts (0.9025), 1 perfect heat OC.
	// 1 OC -> perfectHeatOCs=1, regularOCs=0 -> euPerTick=ceil(433.2 * 4)=1733, ticks=floor(400/4)=100.
	res := CalculateOverclock(
		RecipePhysics{EUPerTick: 480, BaseDurationTicks: 400, RecipeHeat: 1700, HasDuration: true},
		MachineConfig{Preset: "ebf", VoltageTier: "EV", CoilTier: "nichrome"},
	)
	if res.EffectiveHeat != 3801 || res.Overclocks != 1 || res.PerfectHeatOCs != 1 ||
		res.EUPerTick != 1733 || res.DurationTicks != 100 || res.InsufficientHeat {
		t.Fatalf("EBF coil bonus mismatch: %+v", res)
	}

	// Insufficient heat check
	cold := CalculateOverclock(
		RecipePhysics{EUPerTick: 480, BaseDurationTicks: 400, RecipeHeat: 3000, HasDuration: true},
		MachineConfig{Preset: "ebf", VoltageTier: "HV", CoilTier: "cupronickel"},
	)
	if !cold.InsufficientHeat {
		t.Fatalf("expected insufficient heat: %+v", cold)
	}

	// Mega EBF (256 max parallel, amperageOC=true) on 2A IV (16,384 EU/t) running 1920 EU/t recipe (2000K) with TPV coil (4501+300=4801K):
	// heatSurplus = 2801 => 3 discounts (0.95^3 = 0.857375) => singleParallelEUt = 1646.16.
	// ParallelHelper clamps actualParallel = floor(16384 / 1646.16) = 9 (NOT underpowered!).
	mebf := CalculateOverclock(
		RecipePhysics{EUPerTick: 1920, BaseDurationTicks: 200, RecipeHeat: 2000, HasDuration: true},
		MachineConfig{Preset: "mebf", VoltageTier: "IV", Amperage: 2, CoilTier: "tpv"},
	)
	if mebf.Underpowered || mebf.ActualParallel != 9 {
		t.Fatalf("Mega EBF ParallelHelper clamping failed: %+v", mebf)
	}
}

func TestDefaultPresetForCategory(t *testing.T) {
	if DefaultPresetForCategory("gt.recipe.blastfurnace") != "ebf" {
		t.Fatalf("expected ebf")
	}
	if DefaultPresetForCategory("gt.recipe.largechemicalreactor") != "lcr" {
		t.Fatalf("expected lcr")
	}
	if DefaultPresetForCategory("gt.recipe.distillationtower") != "distillation_tower" {
		t.Fatalf("expected distillation_tower")
	}
	if DefaultPresetForCategory("gt.recipe.assembler") != "singleblock" {
		t.Fatalf("expected singleblock")
	}
}
```

- [ ] **Step 2: Run test to confirm failure**

```powershell
go test ./internal/plan -run "TestVoltage|TestOverclock|TestDefaultPreset"
```
Expected: FAIL (undefined functions/types).

- [ ] **Step 3: Implement `server/internal/plan/overclock.go`**

```go
package plan

import (
	"encoding/json"
	"math"
	"slices"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

// VoltageTiers lists GregTech tiers in ascending order (ULV = 0 .. MAX = 14).
var VoltageTiers = []string{
	"ULV", "LV", "MV", "HV", "EV", "IV", "LuV", "ZPM", "UV", "UHV", "UEV", "UIV", "UMV", "UXV", "MAX",
}

// GTValues.V[0..14] exact per-amp voltages in GTNH 2.9.2.
var tierVoltages = []int64{
	8, 32, 128, 512, 2048, 8192, 32768, 131072, 524288,
	2097152, 8388608, 33554432, 134217728, 536870912, 2147483640,
}

func tierRank(tier string) int { return slices.Index(VoltageTiers, tier) }

// TierVoltage returns the single-amp EU/t of a GregTech voltage tier, or 0 if invalid.
func TierVoltage(tier string) int64 {
	idx := tierRank(tier)
	if idx < 0 {
		return 0
	}
	return tierVoltages[idx]
}

// TierForVoltage returns the lowest voltage tier whose voltage >= euPerTick.
func TierForVoltage(euPerTick int64) string {
	for i, v := range tierVoltages {
		if euPerTick <= v {
			return VoltageTiers[i]
		}
	}
	return VoltageTiers[len(VoltageTiers)-1]
}

// CoilSpec mirrors gregtech.api.enums.HeatingCoilLevel in GTNH 2.9.2.
type CoilSpec struct {
	ID     string `json:"id"`
	Tier   string `json:"tier"`
	Heat   int    `json:"heat"`
	NameEN string `json:"nameEn"`
	NameZH string `json:"nameZh"`
}

// HeatingCoils lists GTNH 2.9.2 coils in exact HeatingCoilLevel ordinal order (heat = ordinal*900 + 1).
var HeatingCoils = []CoilSpec{
	{ID: "none", Tier: "", Heat: 0, NameEN: "None", NameZH: "无线圈"},
	{ID: "cupronickel", Tier: "LV", Heat: 1801, NameEN: "Cupronickel", NameZH: "白铜"},
	{ID: "kanthal", Tier: "MV", Heat: 2701, NameEN: "Kanthal", NameZH: "坎塔尔"},
	{ID: "nichrome", Tier: "HV", Heat: 3601, NameEN: "Nichrome", NameZH: "镍铬"},
	{ID: "tpv", Tier: "EV", Heat: 4501, NameEN: "TPV-Alloy", NameZH: "钨钢"},
	{ID: "hssg", Tier: "IV", Heat: 5401, NameEN: "HSS-G", NameZH: "HSS-G"},
	{ID: "hsss", Tier: "LuV", Heat: 6301, NameEN: "HSS-S", NameZH: "HSS-S"},
	{ID: "naquadah", Tier: "ZPM", Heat: 7201, NameEN: "Naquadah", NameZH: "硅岩"},
	{ID: "naquadah_alloy", Tier: "UV", Heat: 8101, NameEN: "Naquadah Alloy", NameZH: "硅岩合金"},
	{ID: "trinium", Tier: "UHV", Heat: 9001, NameEN: "Trinium", NameZH: "凯金"},
	{ID: "electrum_flux", Tier: "UEV", Heat: 9901, NameEN: "Electrum Flux", NameZH: "富通量琥珀金"},
	{ID: "awakened_draconium", Tier: "UIV", Heat: 10801, NameEN: "Awakened Draconium", NameZH: "觉醒龙"},
	{ID: "infinity", Tier: "UMV", Heat: 11701, NameEN: "Infinity", NameZH: "无尽"},
	{ID: "hypogen", Tier: "UXV", Heat: 12601, NameEN: "Hypogen", NameZH: "海珀珍"},
	{ID: "eternal", Tier: "MAX", Heat: 13501, NameEN: "Eternal", NameZH: "永恒"},
}

// LookupCoil finds a coil by ID or by GT voltage tier name (case-insensitive).
func LookupCoil(id string) (CoilSpec, bool) {
	needle := strings.ToLower(strings.TrimSpace(id))
	for _, c := range HeatingCoils {
		if c.ID == needle || (c.Tier != "" && strings.ToLower(c.Tier) == needle) {
			return c, true
		}
	}
	return CoilSpec{}, false
}

// MinimumCoilForHeat returns the lowest HeatingCoilLevel ID satisfying requiredHeat (accounting for EBF hatch tier bonus).
func MinimumCoilForHeat(requiredHeat int, machineTier string, ebfTierBonus bool) string {
	if requiredHeat <= 0 {
		return ""
	}
	bonus := 0
	if ebfTierBonus {
		if rank := tierRank(machineTier); rank > 2 {
			bonus = (rank - 2) * 100
		}
	}
	for _, c := range HeatingCoils {
		if c.Heat > 0 && c.Heat+bonus >= requiredHeat {
			return c.ID
		}
	}
	return HeatingCoils[len(HeatingCoils)-1].ID
}

// MachinePreset describes a canonical GTNH 2.9.2 machine overclock profile.
type MachinePreset struct {
	ID                    string  `json:"id"`
	NameEN                string  `json:"nameEn"`
	NameZH                string  `json:"nameZh"`
	OCMode                string  `json:"ocMode"` // "standard" | "perfect" | "none"
	Parallel              int     `json:"parallel"`
	Amperage              int     `json:"amperage"`
	SpeedMultiplier       float64 `json:"speedMultiplier"`
	EutDiscount           float64 `json:"eutDiscount"`
	HeatOC                bool    `json:"heatOC"`
	HeatDiscount          bool    `json:"heatDiscount"`
	ApplyEbfTierHeatBonus bool    `json:"applyEbfTierHeatBonus"`
	AmperageOC            bool    `json:"amperageOC"`
	AllowSubTick          bool    `json:"allowSubTick"`
}

var BuiltinPresets = []MachinePreset{
	{
		ID: "singleblock", NameEN: "GT Singleblock", NameZH: "格雷单方块机器",
		OCMode: "standard", Parallel: 1, Amperage: 1, SpeedMultiplier: 1, EutDiscount: 1,
	},
	{
		ID: "lcr", NameEN: "Large Chemical Reactor (LCR)", NameZH: "大型化学反应釜 (LCR)",
		OCMode: "perfect", Parallel: 1, Amperage: 2, SpeedMultiplier: 1, EutDiscount: 1,
		AllowSubTick: true,
	},
	{
		ID: "ebf", NameEN: "Electric Blast Furnace (EBF)", NameZH: "电力高炉 (EBF)",
		OCMode: "standard", Parallel: 1, Amperage: 2, SpeedMultiplier: 1, EutDiscount: 1,
		HeatOC: true, HeatDiscount: true, ApplyEbfTierHeatBonus: true,
	},
	{
		ID: "mebf", NameEN: "Mega Electric Blast Furnace (Mega EBF)", NameZH: "巨型电力高炉 (Mega EBF)",
		OCMode: "standard", Parallel: 256, Amperage: 2, SpeedMultiplier: 1, EutDiscount: 1,
		HeatOC: true, HeatDiscount: true, ApplyEbfTierHeatBonus: true, AmperageOC: true, AllowSubTick: true,
	},
	{
		ID: "distillation_tower", NameEN: "Distillation Tower", NameZH: "蒸馏塔",
		OCMode: "standard", Parallel: 1, Amperage: 2, SpeedMultiplier: 1, EutDiscount: 1,
		AllowSubTick: true,
	},
	{
		ID: "assembly_line", NameEN: "Assembly Line", NameZH: "装配线",
		OCMode: "standard", Parallel: 1, Amperage: 2, SpeedMultiplier: 1, EutDiscount: 1,
	},
	{
		ID: "gtpp_multi", NameEN: "GT++ Multiblock", NameZH: "GT++ 多方块",
		OCMode: "standard", Parallel: 4, Amperage: 2, SpeedMultiplier: 1.5, EutDiscount: 0.9,
		AmperageOC: true, AllowSubTick: true,
	},
}

func LookupPreset(id string) (MachinePreset, bool) {
	needle := strings.ToLower(strings.TrimSpace(id))
	for _, p := range BuiltinPresets {
		if p.ID == needle {
			return p, true
		}
	}
	return MachinePreset{}, false
}

// DefaultPresetForCategory infers the appropriate GTNH machine preset from a recipe category ID.
func DefaultPresetForCategory(categoryID string) string {
	low := strings.ToLower(categoryID)
	switch {
	case strings.Contains(low, "largechemicalreactor"):
		return "lcr"
	case strings.Contains(low, "blastfurnace") && !strings.Contains(low, "primitive"):
		return "ebf"
	case strings.Contains(low, "alloyblastsmelter"):
		return "ebf"
	case strings.Contains(low, "distillationtower"):
		return "distillation_tower"
	case strings.Contains(low, "assemblyline"):
		return "assembly_line"
	default:
		return "singleblock"
	}
}

// MachineConfig configures a NeoFlow node's machine, voltage, coil, and modifiers.
// Zero/nil fields inherit defaults from Preset (defaulting to "singleblock").
type MachineConfig struct {
	Preset                string   `json:"preset,omitempty"`
	VoltageTier           string   `json:"voltageTier,omitempty"`
	Amperage              int      `json:"amperage,omitempty"`
	OCMode                string   `json:"ocMode,omitempty"` // "standard" | "perfect" | "none"
	Parallel              int      `json:"parallel,omitempty"`
	SpeedMultiplier       float64  `json:"speedMultiplier,omitempty"`
	EutDiscount           float64  `json:"eutDiscount,omitempty"`
	CoilTier              string   `json:"coilTier,omitempty"`
	MachineHeat           int      `json:"machineHeat,omitempty"`
	HeatOC                *bool    `json:"heatOC,omitempty"`
	HeatDiscount          *bool    `json:"heatDiscount,omitempty"`
	ApplyEbfTierHeatBonus *bool    `json:"applyEbfTierHeatBonus,omitempty"`
	AmperageOC            *bool    `json:"amperageOC,omitempty"`
	AllowSubTick          *bool    `json:"allowSubTick,omitempty"`
}

// RecipePhysics captures the numeric fields extracted from a catalog recipe for overclock calculation.
type RecipePhysics struct {
	EUPerTick         int64
	BaseDurationTicks int64
	RecipeHeat        int
	RecipeAmperage    int
	VoltageTier       string
	HasDuration       bool
}

// ExtractRecipePhysics extracts EU/t, duration, amperage, and coil_heat from a store.RecipeSummary.
func ExtractRecipePhysics(r store.RecipeSummary) RecipePhysics {
	p := RecipePhysics{RecipeAmperage: 1}
	if r.EUPerTick != nil && *r.EUPerTick > 0 {
		p.EUPerTick = *r.EUPerTick
	}
	if r.DurationTicks != nil && *r.DurationTicks > 0 {
		p.BaseDurationTicks = *r.DurationTicks
		p.HasDuration = true
	}
	if r.VoltageTier != nil {
		p.VoltageTier = *r.VoltageTier
	}
	if len(r.Properties) > 0 {
		var props struct {
			CoilHeat float64 `json:"coil_heat"`
			Amperage float64 `json:"amperage"`
		}
		if json.Unmarshal(r.Properties, &props) == nil {
			if props.CoilHeat > 0 {
				p.RecipeHeat = int(math.Round(props.CoilHeat))
			}
			if props.Amperage >= 1 {
				p.RecipeAmperage = int(math.Round(props.Amperage))
			}
		}
	}
	return p
}

// OverclockResult holds the solved single-machine physics for one recipe node.
type OverclockResult struct {
	Preset            string  `json:"preset"`
	VoltageTier       string  `json:"voltageTier"`
	MachineVoltage    int64   `json:"machineVoltage"`
	Amperage          int     `json:"amperage"`
	OCMode            string  `json:"ocMode"`
	CoilTier          string  `json:"coilTier,omitempty"`
	EffectiveHeat     int     `json:"effectiveHeat,omitempty"`
	RecipeHeat        int     `json:"recipeHeat,omitempty"`
	MaxParallel       int     `json:"maxParallel"`
	ActualParallel    int     `json:"actualParallel"`
	TiersAbove        int     `json:"tiersAbove"`
	Overclocks        int     `json:"overclocks"`
	PerfectHeatOCs    int     `json:"perfectHeatOCs,omitempty"`
	EUPerTick         int64   `json:"euPerTick"`
	DurationTicks     int64   `json:"durationTicks"`
	SubTickBatch      float64 `json:"subTickBatch"`
	RunsPerSec1       float64 `json:"runsPerSec1"`
	HasDuration       bool    `json:"hasDuration"`
	Underpowered      bool    `json:"underpowered,omitempty"`
	InsufficientHeat  bool    `json:"insufficientHeat,omitempty"`
}

func resolveMachineConfig(cfg MachineConfig, recipe RecipePhysics) (MachinePreset, string, int, string, int) {
	presetID := strings.TrimSpace(cfg.Preset)
	if presetID == "" {
		presetID = "singleblock"
	}
	p, ok := LookupPreset(presetID)
	if !ok {
		p = BuiltinPresets[0]
	}
	if cfg.OCMode != "" {
		p.OCMode = cfg.OCMode
	}
	if cfg.Parallel > 0 {
		p.Parallel = cfg.Parallel
	}
	if cfg.Amperage > 0 {
		p.Amperage = cfg.Amperage
	}
	if cfg.SpeedMultiplier > 0 {
		p.SpeedMultiplier = cfg.SpeedMultiplier
	}
	if cfg.EutDiscount > 0 {
		p.EutDiscount = cfg.EutDiscount
	}
	if cfg.HeatOC != nil {
		p.HeatOC = *cfg.HeatOC
	}
	if cfg.HeatDiscount != nil {
		p.HeatDiscount = *cfg.HeatDiscount
	}
	if cfg.ApplyEbfTierHeatBonus != nil {
		p.ApplyEbfTierHeatBonus = *cfg.ApplyEbfTierHeatBonus
	}
	if cfg.AmperageOC != nil {
		p.AmperageOC = *cfg.AmperageOC
	}
	if cfg.AllowSubTick != nil {
		p.AllowSubTick = *cfg.AllowSubTick
	}
	if p.Parallel < 1 {
		p.Parallel = 1
	}
	if p.Amperage < 1 {
		p.Amperage = 1
	}
	if p.SpeedMultiplier <= 0 {
		p.SpeedMultiplier = 1
	}
	if p.EutDiscount <= 0 {
		p.EutDiscount = 1
	}

	tier := cfg.VoltageTier
	if tier == "" {
		if recipe.VoltageTier != "" {
			tier = recipe.VoltageTier
		} else if recipe.EUPerTick > 0 {
			tier = TierForVoltage(recipe.EUPerTick)
		} else {
			tier = "LV"
		}
	}
	rank := tierRank(tier)
	if rank < 0 {
		tier = "LV"
		rank = 1
	}

	coilID := strings.ToLower(strings.TrimSpace(cfg.CoilTier))
	heat := cfg.MachineHeat
	if heat <= 0 && coilID != "" {
		if c, found := LookupCoil(coilID); found {
			coilID = c.ID
			heat = c.Heat
		}
	}
	if heat <= 0 && recipe.RecipeHeat > 0 && p.HeatOC {
		// Auto-select minimum valid coil when caller didn't pick one explicitly.
		coilID = MinimumCoilForHeat(recipe.RecipeHeat, tier, p.ApplyEbfTierHeatBonus)
		if c, found := LookupCoil(coilID); found {
			heat = c.Heat
		}
	}
	if heat > 0 && p.ApplyEbfTierHeatBonus && rank > 2 {
		heat += (rank - 2) * 100
	}
	return p, tier, p.Amperage, coilID, heat
}

// CalculateOverclock ports GTNH 2.9.2 gregtech.api.util.OverclockCalculator + ParallelHelper clamping.
func CalculateOverclock(recipe RecipePhysics, cfg MachineConfig) OverclockResult {
	p, tier, amps, coilID, effHeat := resolveMachineConfig(cfg, recipe)
	voltage := TierVoltage(tier)
	out := OverclockResult{
		Preset:         p.ID,
		VoltageTier:    tier,
		MachineVoltage: voltage,
		Amperage:       amps,
		OCMode:         p.OCMode,
		CoilTier:       coilID,
		EffectiveHeat:  effHeat,
		RecipeHeat:     recipe.RecipeHeat,
		MaxParallel:    p.Parallel,
		ActualParallel: p.Parallel,
		SubTickBatch:   1.0,
		HasDuration:    recipe.HasDuration,
	}

	if recipe.RecipeHeat > 0 && effHeat < recipe.RecipeHeat {
		out.InsufficientHeat = true
	}

	if !recipe.HasDuration {
		out.ActualParallel = 1
		return out
	}

	recipeEUt := float64(recipe.EUPerTick) * float64(max(1, recipe.RecipeAmperage))
	heatSurplus := max(0, effHeat-recipe.RecipeHeat)
	heatDiscountMult := 1.0
	if p.HeatDiscount && recipe.RecipeHeat > 0 && heatSurplus >= 900 {
		heatDiscountMult = math.Pow(0.95, float64(heatSurplus/900))
	}
	singleParallelEUt := recipeEUt * p.EutDiscount * heatDiscountMult
	maxAvailableEUt := float64(voltage) * float64(amps)

	if recipeEUt > 0 && singleParallelEUt > maxAvailableEUt+1e-9 {
		out.Underpowered = true
		out.TiersAbove = -1
		out.ActualParallel = 1
		out.EUPerTick = int64(math.Ceil(singleParallelEUt))
		out.DurationTicks = max(int64(1), int64(math.Ceil(float64(recipe.BaseDurationTicks)/p.SpeedMultiplier)))
		out.RunsPerSec1 = 20.0 / float64(out.DurationTicks)
		return out
	}

	if singleParallelEUt > 0 {
		fit := int(math.Floor((maxAvailableEUt + 1e-9) / singleParallelEUt))
		if fit < 1 {
			fit = 1
		}
		if fit < out.ActualParallel {
			out.ActualParallel = fit
		}
	}

	effectiveRecipeEUt := singleParallelEUt * float64(out.ActualParallel)
	durationModifier := 1.0 / p.SpeedMultiplier

	if p.OCMode == "none" || recipeEUt <= 0 {
		out.EUPerTick = int64(math.Ceil(effectiveRecipeEUt))
		rawTicks := float64(recipe.BaseDurationTicks) * durationModifier
		out.DurationTicks = max(int64(1), int64(math.Ceil(rawTicks-1e-9)))
		if rawTicks < 1.0 && p.AllowSubTick && rawTicks > 0 {
			out.SubTickBatch = 1.0 / rawTicks
		}
		out.RunsPerSec1 = 20.0 * float64(out.ActualParallel) * out.SubTickBatch / float64(out.DurationTicks)
		return out
	}

	usedAmps := amps
	if !p.AmperageOC {
		usedAmps = min(amps, out.ActualParallel)
	}
	machineEUt := float64(voltage) * float64(usedAmps)

	// GTNH OverclockCalculator.getTiersAbove: floor(log4(round(machineEUt*100) / max(3200, round(effectiveRecipeEUt*100))))
	num := math.Round(machineEUt * 100.0)
	den := math.Max(3200.0, math.Round(effectiveRecipeEUt*100.0))
	tiersAbove := int(math.Floor(math.Log(num/den) / math.Log(4.0)))
	out.TiersAbove = tiersAbove

	overclocks := max(0, tiersAbove)
	if !p.AmperageOC && recipeEUt > 0 {
		machineTierIdx := max(1, log4Ceil(float64(voltage)/8.0))
		recipeTierIdx := max(1, log4Ceil(recipeEUt/8.0))
		tierCap := max(0, machineTierIdx-recipeTierIdx)
		if overclocks > tierCap {
			overclocks = tierCap
		}
	}
	out.Overclocks = overclocks

	perfectHeatOCs := 0
	if p.HeatOC && recipe.RecipeHeat > 0 && heatSurplus >= 1800 {
		perfectHeatOCs = min(overclocks, heatSurplus/1800)
	}
	regularOCs := overclocks - perfectHeatOCs
	out.PerfectHeatOCs = perfectHeatOCs

	durDec := 2.0
	if p.OCMode == "perfect" {
		durDec = 4.0
	}
	out.EUPerTick = int64(math.Ceil(effectiveRecipeEUt * math.Pow(4.0, float64(overclocks)) - 1e-9))
	rawTicks := (float64(recipe.BaseDurationTicks) * durationModifier) /
		(math.Pow(4.0, float64(perfectHeatOCs)) * math.Pow(durDec, float64(regularOCs)))
	if rawTicks < 1.0 {
		out.DurationTicks = 1
		if p.AllowSubTick && rawTicks > 0 {
			out.SubTickBatch = 1.0 / rawTicks
		}
	} else {
		out.DurationTicks = max(int64(1), int64(math.Floor(rawTicks+1e-9)))
	}
	out.RunsPerSec1 = 20.0 * float64(out.ActualParallel) * out.SubTickBatch / float64(out.DurationTicks)
	return out
}

func log4Ceil(v float64) int {
	if v <= 1.0 {
		return 0
	}
	return int(math.Ceil(math.Log(v)/math.Log(4.0) - 1e-9))
}

// EraBaseBusPreset defines an era-curated base supply list.
type EraBaseBusPreset struct {
	ID        string   `json:"id"`
	Tier      string   `json:"tier"`
	NameEN    string   `json:"nameEn"`
	NameZH    string   `json:"nameZh"`
	EntityIDs []string `json:"entityIds"`
}

type eraBusSpec struct {
	id, tier, nameEN, nameZH string
	keys                     []string
}

var eraBusSpecs = []eraBusSpec{
	{
		id: "lv", tier: "LV", nameEN: "LV Base Bus", nameZH: "LV 基础母线",
		keys: []string{
			"fluid:water", "fluid:air", "fluid:steam",
			"minecraft:cobblestone@0", "minecraft:sand@0", "minecraft:coal@0",
			"minecraft:iron_ingot@0", "minecraft:gold_ingot@0", "minecraft:redstone@0", "minecraft:clay_ball@0",
		},
	},
	{
		id: "mv", tier: "MV", nameEN: "MV Chemical Bus", nameZH: "MV 化工母线",
		keys: []string{
			"fluid:water", "fluid:air", "fluid:oxygen", "fluid:hydrogen", "fluid:nitrogen", "fluid:oil", "fluid:methane",
			"minecraft:cobblestone@0", "minecraft:sand@0", "minecraft:coal@0",
			"minecraft:iron_ingot@0", "minecraft:gold_ingot@0", "minecraft:redstone@0", "minecraft:diamond@0", "minecraft:glowstone_dust@0",
		},
	},
	{
		id: "hv", tier: "HV", nameEN: "HV Petrochemical Bus", nameZH: "HV 石化母线",
		keys: []string{
			"fluid:water", "fluid:ic2distilledwater", "fluid:air", "fluid:oxygen", "fluid:hydrogen", "fluid:nitrogen",
			"fluid:chlorine", "fluid:fluorine", "fluid:ethylene", "fluid:methane", "fluid:sulfuricacid",
			"fluid:hydrochloricacid_gt5u", "fluid:lubricant", "fluid:oil",
			"minecraft:coal@0", "minecraft:iron_ingot@0", "minecraft:gold_ingot@0", "minecraft:redstone@0", "minecraft:diamond@0",
		},
	},
	{
		id: "iv", tier: "IV", nameEN: "IV Industrial Bus", nameZH: "IV 工业母线",
		keys: []string{
			"fluid:water", "fluid:ic2distilledwater", "fluid:air", "fluid:liquidair", "fluid:oxygen", "fluid:hydrogen",
			"fluid:nitrogen", "fluid:chlorine", "fluid:fluorine", "fluid:ammonia", "fluid:nitricacid",
			"fluid:ethylene", "fluid:methane", "fluid:sulfuricacid", "fluid:hydrochloricacid_gt5u", "fluid:lubricant",
			"fluid:argon", "fluid:helium", "fluid:molten.polytetrafluoroethylene",
			"minecraft:coal@0", "minecraft:iron_ingot@0", "minecraft:gold_ingot@0", "minecraft:redstone@0", "minecraft:diamond@0",
		},
	},
}

// PresetsResponse is returned by GET /api/v1/flow/presets.
type PresetsResponse struct {
	VoltageTiers []VoltageTierSpec            `json:"voltageTiers"`
	Coils        []CoilSpec                   `json:"coils"`
	Machines     []MachinePreset              `json:"machines"`
	BaseBuses    []EraBaseBusPreset           `json:"baseBuses"`
	Entities     map[string]store.ItemSummary `json:"entities"`
}

type VoltageTierSpec struct {
	Tier    string `json:"tier"`
	Voltage int64  `json:"voltage"`
}

type presetCatalog interface {
	EntityIDsByKeys([]string) (map[string]string, error)
	Hydrate(map[string]string, string) (map[string]store.ItemSummary, error)
}

// Presets builds the full NeoFlow presets response hydrated against the active catalog.
func Presets(db presetCatalog, lang string) (*PresetsResponse, error) {
	allKeySet := map[string]bool{}
	for _, spec := range eraBusSpecs {
		for _, k := range spec.keys {
			allKeySet[k] = true
		}
	}
	keyList := sortedKeys(allKeySet)
	resolved, err := db.EntityIDsByKeys(keyList)
	if err != nil {
		return nil, err
	}
	refs := make(map[string]string, len(resolved))
	buses := make([]EraBaseBusPreset, 0, len(eraBusSpecs))
	for _, spec := range eraBusSpecs {
		ids := make([]string, 0, len(spec.keys))
		for _, k := range spec.keys {
			if id := resolved[k]; id != "" {
				ids = append(ids, id)
				if strings.HasPrefix(k, "fluid:") || strings.HasPrefix(id, "f_") {
					refs[id] = "fluid"
				} else {
					refs[id] = "item"
				}
			}
		}
		buses = append(buses, EraBaseBusPreset{
			ID: spec.id, Tier: spec.tier, NameEN: spec.nameEN, NameZH: spec.nameZH, EntityIDs: ids,
		})
	}
	entities := map[string]store.ItemSummary{}
	if len(refs) > 0 {
		entities, err = db.Hydrate(refs, lang)
		if err != nil {
			return nil, err
		}
	}
	vt := make([]VoltageTierSpec, len(VoltageTiers))
	for i, name := range VoltageTiers {
		vt[i] = VoltageTierSpec{Tier: name, Voltage: tierVoltages[i]}
	}
	return &PresetsResponse{
		VoltageTiers: vt,
		Coils:        slices.Clone(HeatingCoils),
		Machines:     slices.Clone(BuiltinPresets),
		BaseBuses:    buses,
		Entities:     entities,
	}, nil
}
```

- [ ] **Step 4: Run overclock tests to verify pass**

```powershell
go test -v ./internal/plan -run "TestVoltage|TestOverclock|TestDefaultPreset"
```
Expected: ALL PASS.

- [ ] **Step 5: Commit**

```powershell
git add server/internal/plan/overclock.go server/internal/plan/overclock_test.go
git commit -m "plan: implement GTNH 2.9.2 OverclockCalculator, coil ladder, and presets"
```

---

## Task 3: Pure-Go Two-Phase Simplex LP Solver (`simplex.go`)

**Files:**
- Create: `server/internal/plan/simplex.go`
- Create: `server/internal/plan/simplex_test.go`

- [ ] **Step 1: Write failing unit tests in `server/internal/plan/simplex_test.go`**

```go
package plan

import (
	"testing"
)

func TestSimplexDistillationMultiOutput(t *testing.T) {
	// 1 crude -> 2 diesel + 1 naphtha + 1 gas; demand diesel >= 10, naphtha >= 3
	// Variables: r0 (distillation), w_diesel, w_naphtha, w_gas
	lp := LinearProgram{
		NumVars: 4,
		Cost:    []float64{10, 0.001, 0.001, 0.001},
		Rows: []LPConstraint{
			{Op: LPEq, RHS: 10, Terms: []LPTerm{{0, 2}, {1, -1}}},
			{Op: LPEq, RHS: 3, Terms: []LPTerm{{0, 1}, {2, -1}}},
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, 1}, {3, -1}}},
		},
	}
	res := SolveLP(lp)
	if res.Status != LPOptimal {
		t.Fatalf("status=%s", res.Status)
	}
	if !almostEqual(res.X[0], 5, 1e-7) || !almostEqual(res.X[1], 0, 1e-7) ||
		!almostEqual(res.X[2], 2, 1e-7) || !almostEqual(res.X[3], 5, 1e-7) {
		t.Fatalf("unexpected solution: %+v", res.X)
	}
}

func TestSimplexChemicalRecyclingLoop(t *testing.T) {
	// Main recipe r0: consumes 100 acid + 10 raw -> produces 10 product + 95 dilute
	// Recovery recipe r1: consumes 95 dilute -> produces 95 acid
	// Demand: 10 product. Net external acid makeup must be 5, r0=1, r1=1!
	// Vars: 0:r0, 1:r1, 2:u_acid, 3:u_dilute, 4:u_product, 5:w_acid, 6:w_dilute, 7:w_product
	lp := LinearProgram{
		NumVars: 8,
		Cost:    []float64{1, 1, 10, 1e6, 1e6, 1e-3, 1e-3, 1e-3},
		Rows: []LPConstraint{
			// product: 10*r0 + u_product - w_product = 10
			{Op: LPEq, RHS: 10, Terms: []LPTerm{{0, 10}, {4, 1}, {7, -1}}},
			// acid: -100*r0 + 95*r1 + u_acid - w_acid = 0
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, -100}, {1, 95}, {2, 1}, {5, -1}}},
			// dilute: 95*r0 - 95*r1 + u_dilute - w_dilute = 0
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, 95}, {1, -95}, {3, 1}, {6, -1}}},
		},
	}
	res := SolveLP(lp)
	if res.Status != LPOptimal {
		t.Fatalf("status=%s", res.Status)
	}
	if !almostEqual(res.X[0], 1, 1e-7) || !almostEqual(res.X[1], 1, 1e-7) || !almostEqual(res.X[2], 5, 1e-7) {
		t.Fatalf("loop balance mismatch: r0=%.4f r1=%.4f u_acid=%.4f", res.X[0], res.X[1], res.X[2])
	}
}

func TestSimplexObjectivesAndReverseMaxTarget(t *testing.T) {
	// Two producers for X: r0 costs 100 EU, 1 machine; r1 costs 20 EU, 4 machines. Demand X = 10.
	minEU := SolveLP(LinearProgram{
		NumVars: 2, Cost: []float64{100, 20},
		Rows: []LPConstraint{{Op: LPEq, RHS: 10, Terms: []LPTerm{{0, 1}, {1, 1}}}},
	})
	if minEU.Status != LPOptimal || !almostEqual(minEU.X[1], 10, 1e-7) {
		t.Fatalf("minEU: %+v", minEU)
	}
	minMach := SolveLP(LinearProgram{
		NumVars: 2, Cost: []float64{1, 4},
		Rows: []LPConstraint{{Op: LPEq, RHS: 10, Terms: []LPTerm{{0, 1}, {1, 1}}}},
	})
	if minMach.Status != LPOptimal || !almostEqual(minMach.X[0], 10, 1e-7) {
		t.Fatalf("minMach: %+v", minMach)
	}

	// Reverse max_target: maximize lambda (var 1) subject to 2*r0 - 10*lambda = 0 and 128*r0 <= 8192
	rev := SolveLP(LinearProgram{
		NumVars: 2, Cost: []float64{0, -1},
		Rows: []LPConstraint{
			{Op: LPEq, RHS: 0, Terms: []LPTerm{{0, 2}, {1, -10}}},
			{Op: LPLE, RHS: 8192, Terms: []LPTerm{{0, 128}}},
		},
	})
	if rev.Status != LPOptimal || !almostEqual(rev.X[0], 64, 1e-7) || !almostEqual(rev.X[1], 12.8, 1e-7) {
		t.Fatalf("reverse max_target: %+v", rev)
	}
}

func TestSimplexInfeasibleUnboundedAndRedundant(t *testing.T) {
	// Conflicting pins: x0 = 5 AND x0 <= 2
	inf := SolveLP(LinearProgram{
		NumVars: 1, Cost: []float64{1},
		Rows: []LPConstraint{
			{Op: LPEq, RHS: 5, Terms: []LPTerm{{0, 1}}},
			{Op: LPLE, RHS: 2, Terms: []LPTerm{{0, 1}}},
		},
	})
	if inf.Status != LPInfeasible {
		t.Fatalf("expected infeasible, got %+v", inf)
	}

	// Unbounded: minimize -x0 with x0 >= 0
	unb := SolveLP(LinearProgram{
		NumVars: 1, Cost: []float64{-1},
		Rows: []LPConstraint{{Op: LPGE, RHS: 1, Terms: []LPTerm{{0, 1}}}},
	})
	if unb.Status != LPUnbounded {
		t.Fatalf("expected unbounded, got %+v", unb)
	}

	// Duplicate/redundant equality rows (degenerate artificial cleanup)
	red := SolveLP(LinearProgram{
		NumVars: 2, Cost: []float64{3, 2},
		Rows: []LPConstraint{
			{Op: LPEq, RHS: 4, Terms: []LPTerm{{0, 1}, {1, 1}}},
			{Op: LPEq, RHS: 4, Terms: []LPTerm{{0, 1}, {1, 1}}},
		},
	})
	if red.Status != LPOptimal || !almostEqual(red.X[1], 4, 1e-7) {
		t.Fatalf("redundant rows failed: %+v", red)
	}
}
```

- [ ] **Step 2: Run test to verify failure**

```powershell
go test ./internal/plan -run TestSimplex
```
Expected: FAIL (undefined types).

- [ ] **Step 3: Implement `server/internal/plan/simplex.go`**

```go
package plan

import "math"

type LPCompareOp int

const (
	LPEq LPCompareOp = iota
	LPLE
	LPGE
)

type LPStatus string

const (
	LPOptimal    LPStatus = "optimal"
	LPInfeasible LPStatus = "infeasible"
	LPUnbounded  LPStatus = "unbounded"
	LPIterLimit  LPStatus = "iteration_limit"
)

type LPTerm struct {
	Col   int
	Coeff float64
}

type LPConstraint struct {
	Terms []LPTerm
	Op    LPCompareOp
	RHS   float64
}

type LinearProgram struct {
	NumVars       int
	Cost          []float64
	Rows          []LPConstraint
	MaxIterations int
}

type LPResult struct {
	Status     LPStatus
	Objective  float64
	X          []float64
	Iterations int
}

const (
	lpEps         = 1e-9
	lpRatioTieEps = 1e-11
	lpDefaultIter = 10_000
)

// SolveLP minimizes Cost^T * x subject to Rows and x >= 0 using Two-Phase Simplex with Bland's rule.
func SolveLP(lp LinearProgram) LPResult {
	n := lp.NumVars
	m := len(lp.Rows)
	if n == 0 {
		for _, row := range lp.Rows {
			ok := (row.Op == LPEq && math.Abs(row.RHS) <= lpEps) ||
				(row.Op == LPLE && row.RHS >= -lpEps) ||
				(row.Op == LPGE && row.RHS <= lpEps)
			if !ok {
				return LPResult{Status: LPInfeasible}
			}
		}
		return LPResult{Status: LPOptimal, X: []float64{}}
	}
	if m == 0 {
		x := make([]float64, n)
		for j := 0; j < n; j++ {
			if j < len(lp.Cost) && lp.Cost[j] < -lpEps {
				return LPResult{Status: LPUnbounded}
			}
		}
		return LPResult{Status: LPOptimal, X: x}
	}

	maxIter := lp.MaxIterations
	if maxIter <= 0 {
		maxIter = lpDefaultIter
	}

	// Canonicalize rows so RHS >= 0 and count slack/surplus/artificial columns.
	type normRow struct {
		terms []LPTerm
		op    LPCompareOp
		rhs   float64
	}
	rows := make([]normRow, m)
	numSlacks := 0
	numArtificial := 0
	for i, r := range lp.Rows {
		sign := 1.0
		op := r.Op
		rhs := r.RHS
		if rhs < 0 {
			sign = -1.0
			rhs = -rhs
			switch op {
			case LPLE:
				op = LPGE
			case LPGE:
				op = LPLE
			}
		}
		terms := make([]LPTerm, len(r.Terms))
		for k, t := range r.Terms {
			terms[k] = LPTerm{Col: t.Col, Coeff: sign * t.Coeff}
		}
		rows[i] = normRow{terms: terms, op: op, rhs: rhs}
		switch op {
		case LPLE:
			numSlacks++
		case LPGE:
			numSlacks++
			numArtificial++
		case LPEq:
			numArtificial++
		}
	}

	firstSlack := n
	firstArt := n + numSlacks
	totalCols := firstArt + numArtificial
	rhsCol := totalCols

	// Dense tableau: rows 0..m-1 are constraints, row m is objective reduced costs.
	tab := make([][]float64, m+1)
	for i := range tab {
		tab[i] = make([]float64, totalCols+1)
	}
	basis := make([]int, m)
	active := make([]bool, m)
	for i := range active {
		active[i] = true
	}

	nextSlack := firstSlack
	nextArt := firstArt
	for i, r := range rows {
		for _, t := range r.terms {
			if t.Col >= 0 && t.Col < n {
				tab[i][t.Col] += t.Coeff
			}
		}
		tab[i][rhsCol] = r.rhs
		switch r.op {
		case LPLE:
			tab[i][nextSlack] = 1.0
			basis[i] = nextSlack
			nextSlack++
		case LPGE:
			tab[i][nextSlack] = -1.0
			nextSlack++
			tab[i][nextArt] = 1.0
			basis[i] = nextArt
			nextArt++
		case LPEq:
			tab[i][nextArt] = 1.0
			basis[i] = nextArt
			nextArt++
		}
	}

	pivot := func(leave, enter, numCols int) {
		p := tab[leave][enter]
		invP := 1.0 / p
		lrow := tab[leave]
		for j := 0; j < numCols; j++ {
			lrow[j] *= invP
		}
		lrow[rhsCol] *= invP
		lrow[enter] = 1.0

		for r := 0; r <= m; r++ {
			if r == leave || (r < m && !active[r]) {
				continue
			}
			factor := tab[r][enter]
			if math.Abs(factor) <= 1e-15 {
				continue
			}
			trow := tab[r]
			for j := 0; j < numCols; j++ {
				trow[j] -= factor * lrow[j]
			}
			trow[rhsCol] -= factor * lrow[rhsCol]
			trow[enter] = 0.0
		}
		basis[leave] = enter
	}

	totalIters := 0
	runSimplex := func(numCols int) LPStatus {
		for totalIters < maxIter {
			// Bland's rule: first column with reduced cost < -lpEps enters.
			enter := -1
			for j := 0; j < numCols; j++ {
				if tab[m][j] < -lpEps {
					enter = j
					break
				}
			}
			if enter == -1 {
				return LPOptimal
			}

			// Minimum ratio test with Bland's tie-breaker (smallest basic variable index).
			leave := -1
			bestRatio := math.Inf(1)
			for i := 0; i < m; i++ {
				if !active[i] {
					continue
				}
				a := tab[i][enter]
				if a <= lpEps {
					continue
				}
				rhs := tab[i][rhsCol]
				if rhs < 0 && rhs > -lpEps {
					rhs = 0
				}
				ratio := rhs / a
				if leave == -1 || ratio < bestRatio-lpRatioTieEps ||
					(math.Abs(ratio-bestRatio) <= lpRatioTieEps && basis[i] < basis[leave]) {
					leave = i
					bestRatio = ratio
				}
			}
			if leave == -1 {
				return LPUnbounded
			}
			pivot(leave, enter, numCols)
			totalIters++
		}
		return LPIterLimit
	}

	// Phase I: minimize sum of artificial variables.
	if numArtificial > 0 {
		for j := firstArt; j < totalCols; j++ {
			tab[m][j] = 1.0
		}
		for i := 0; i < m; i++ {
			if basis[i] >= firstArt {
				for j := 0; j < totalCols; j++ {
					tab[m][j] -= tab[i][j]
				}
				tab[m][rhsCol] -= tab[i][rhsCol]
			}
		}
		status := runSimplex(totalCols)
		if status != LPOptimal {
			return LPResult{Status: status, Iterations: totalIters}
		}
		if -tab[m][rhsCol] > 1e-6 {
			return LPResult{Status: LPInfeasible, Iterations: totalIters}
		}
		// Drive any remaining degenerate artificial variables out of the basis.
		for i := 0; i < m; i++ {
			if !active[i] || basis[i] < firstArt {
				continue
			}
			pivotCol := -1
			bestAbs := lpEps
			for j := 0; j < firstArt; j++ {
				if v := math.Abs(tab[i][j]); v > bestAbs {
					bestAbs = v
					pivotCol = j
				}
			}
			if pivotCol >= 0 {
				pivot(i, pivotCol, firstArt)
			} else {
				// Redundant 0 == 0 row.
				active[i] = false
			}
		}
	}

	// Phase II: install true objective on columns 0..firstArt-1.
	for j := 0; j <= totalCols; j++ {
		tab[m][j] = 0
	}
	for j := 0; j < n && j < len(lp.Cost); j++ {
		tab[m][j] = lp.Cost[j]
	}
	for i := 0; i < m; i++ {
		if !active[i] {
			continue
		}
		b := basis[i]
		if b < n && b < len(lp.Cost) && lp.Cost[b] != 0 {
			c := lp.Cost[b]
			for j := 0; j < firstArt; j++ {
				tab[m][j] -= c * tab[i][j]
			}
			tab[m][rhsCol] -= c * tab[i][rhsCol]
		}
	}

	status := runSimplex(firstArt)
	if status != LPOptimal {
		return LPResult{Status: status, Iterations: totalIters}
	}
	x := make([]float64, n)
	for i := 0; i < m; i++ {
		if active[i] && basis[i] < n {
			val := tab[i][rhsCol]
			if val < 0 && val > -1e-7 {
				val = 0
			}
			x[basis[i]] = val
		}
	}
	return LPResult{
		Status:     LPOptimal,
		Objective:  -tab[m][rhsCol],
		X:          x,
		Iterations: totalIters,
	}
}
```

- [ ] **Step 4: Run Simplex tests to verify pass**

```powershell
go test -v ./internal/plan -run TestSimplex
```
Expected: ALL PASS.

- [ ] **Step 5: Commit**

```powershell
git add server/internal/plan/simplex.go server/internal/plan/simplex_test.go
git commit -m "plan: implement pure-Go Two-Phase Simplex LP solver with Bland's rule"
```

---

## Task 4: Adapt Recipe Selection Engine (`selection.go`) & Core NeoFlow Graph Solver (`flow.go`)

**Files:**
- Modify: `server/internal/plan/selection.go`
- Create: `server/internal/plan/flow.go`
- Create: `server/internal/plan/flow_test.go`

- [ ] **Step 1: Refactor `server/internal/plan/selection.go` cleanly into a reusable `recipeSelector`**

Keep all proven ranking/choice/yield logic from `selection.go` (recycling de-rank, adapter preference, deterministic vs probabilistic output, voltage tier, export order, fake de-rank, missing-input penalty, conditional container returns), decoupled from the old DFS `solver` struct:
- Expose `selectorConfig` (`excluded`, `aboveVoltageTiers`, `adapters`, `base`, `overrides`).
- Methods on `*recipeSelector`:
  - `selectBest(entityID string, avoid map[string]bool) (candidate, int, error)`
  - `listCandidates(entityID string, limit int, avoid map[string]bool) ([]candidate, int, error)` (for `candidatesOnly: true` in `expand.go`)
  - `defaultChoices(r store.RecipeSummary, target string, avoid map[string]bool) ([]dump.RecipeChoice, error)` (for `flow.go` when a node's `ChoiceMap` omits a slot)
- Reuse `VoltageTiers` / `tierRank` from `overclock.go`.
- Also add a small `catalog` interface shared by `flow.go` and `expand.go`:
  ```go
  type catalog interface {
      EntityKinds([]string) (map[string]string, error)
      ProducingRecipeMetadata(string, []string, []string) ([]store.RecipeMetadata, error)
      RecipeSummaries([]string) ([]store.RecipeSummary, error)
      GetRecipeSummary(string) (store.RecipeSummary, error)
      Hydrate(map[string]string, string) (map[string]store.ItemSummary, error)
  }
  ```

- [ ] **Step 2: Write failing unit & golden tests in `server/internal/plan/flow_test.go`**

Test both synthetic graphs (fast, deterministic, runs in CI) and real GTNH 2.9.2 catalog golden scenarios (auto-skipped if snapshot path absent, executed locally against `dcc49ce5-7772-4a77-bf36-2bddff910641`):

```go
package plan

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

// Includes testCatalog implementing catalog (EntityKinds, ProducingRecipeMetadata, RecipeSummaries, GetRecipeSummary, Hydrate)

func TestFlowChemicalLoopAndStartupSeeds(t *testing.T) {
	// Main: 100 acid + 10 ore -> 10 product + 95 dilute (LV 30 EU/t, 20t => 1 run/s)
	// Recovery: 95 dilute -> 95 acid (LV 30 EU/t, 20t => 1 run/s)
	// Catalyst on Main: mold (keep, amount 0 => 1 required)
	// Target: 10 product / s
	// Expected: r_main = 1/s, r_rec = 1/s, net external acid = 5/s, recycled acid = 95/s,
	// cycle edges marked isCycle=true, 1 SCC containing {n1, n2}, catalyst mold=1,
	// startupSeeds contains dilute (recycled=95, netExternal=0, seed=95).
	mainR := mkRecipe("r_main", "gt.recipe.chemicalreactor", "gt5u", "LV", 30, 20,
		[]dump.RecipeInput{
			mkFluidIn("acid", 100),
			mkItemIn("ore", 10),
			{Kind: "item", Choices: []dump.RecipeChoice{{Key: "mold", Amount: 0, Consume: "keep"}}},
		},
		[]dump.RecipeOutput{
			mkOut("product", "item", 10, 10000),
			mkOut("dilute", "fluid", 95, 10000),
		},
	)
	recR := mkRecipe("r_rec", "gt.recipe.distillery", "gt5u", "LV", 30, 20,
		[]dump.RecipeInput{mkFluidIn("dilute", 95)},
		[]dump.RecipeOutput{mkOut("acid", "fluid", 95, 10000)},
	)
	db := &memCatalog{
		kinds: map[string]string{"product": "item", "ore": "item", "acid": "fluid", "dilute": "fluid", "mold": "item"},
		recipes: []store.RecipeSummary{mainR, recR},
	}
	res, err := Solve(db, FlowRequest{
		Mode: "rate", TimeUnit: "s", Objective: "min_eu",
		Targets: []FlowTarget{{EntityID: "product", Amount: 10}},
		Nodes: []FlowNodeInput{
			{ID: "n1", RecipeID: "r_main", Machine: MachineConfig{Preset: "singleblock", VoltageTier: "LV"}},
			{ID: "n2", RecipeID: "r_rec", Machine: MachineConfig{Preset: "singleblock", VoltageTier: "LV"}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "optimal" || len(res.Cycles) != 1 || len(res.Cycles[0].NodeIDs) != 2 {
		t.Fatalf("unexpected status/cycles: %+v", res)
	}
	// Check net external acid == 5 and ore == 10
	ext := map[string]float64{}
	for _, in := range res.RawInputs {
		ext[in.EntityID] = in.Amount
	}
	if !almostEqual(ext["acid"], 5, 1e-6) || !almostEqual(ext["ore"], 10, 1e-6) {
		t.Fatalf("external inputs mismatch: %+v", res.RawInputs)
	}
	if len(res.Catalysts) != 1 || res.Catalysts[0].EntityID != "mold" || res.Catalysts[0].Amount != 1 {
		t.Fatalf("catalysts mismatch: %+v", res.Catalysts)
	}
	// dilute has 0 net external input and 95 recycled -> must appear in StartupSeeds
	if !slices.ContainsFunc(res.StartupSeeds, func(s StartupSeed) bool { return s.EntityID == "dilute" && almostEqual(s.SuggestedSeedAmount, 95, 1e-6) }) {
		t.Fatalf("expected dilute startup seed, got %+v", res.StartupSeeds)
	}
}

func TestFlowBatchModeAndProbabilisticOutputs(t *testing.T) {
	// 50% chance to output 2 => expected 1 per run; target 5 => 5 runs, 100 ticks, 3200 EU
	r := mkRecipe("r_prob", "gt.recipe.centrifuge", "gt5u", "LV", 32, 20,
		[]dump.RecipeInput{mkItemIn("dust", 2)},
		[]dump.RecipeOutput{mkOut("gem", "item", 2, 5000), mkOut("slag", "item", 1, 10000)},
	)
	db := &memCatalog{kinds: map[string]string{"gem": "item", "dust": "item", "slag": "item"}, recipes: []store.RecipeSummary{r}}
	res, err := Solve(db, FlowRequest{
		Mode: "batch",
		Targets: []FlowTarget{{EntityID: "gem", Amount: 5}},
		Nodes: []FlowNodeInput{{ID: "n1", RecipeID: "r_prob", Machine: MachineConfig{VoltageTier: "LV"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !almostEqual(res.Nodes[0].Runs, 5, 1e-6) || !almostEqual(res.Nodes[0].TotalTicks, 100, 1e-6) ||
		!almostEqual(res.Nodes[0].TotalEU, 3200, 1e-6) || !res.Nodes[0].Probabilistic {
		t.Fatalf("batch probabilistic mismatch: %+v", res.Nodes[0])
	}
	if len(res.Byproducts) != 1 || res.Byproducts[0].EntityID != "slag" || !almostEqual(res.Byproducts[0].Amount, 5, 1e-6) {
		t.Fatalf("byproducts mismatch: %+v", res.Byproducts)
	}
}

func TestFlowReverseMaxTargetUnderPowerCap(t *testing.T) {
	// Recipe: 128 EU/t (MV), 20t (1 run/s), 1 steel -> 2 plates.
	// Cap maxTotalEu = 512 EU/t (4 MV machines) => max plates/s = 8.0, achievedScale = 8.0 (for target=1).
	r := mkRecipe("r_bend", "gt.recipe.bender", "gt5u", "MV", 128, 20,
		[]dump.RecipeInput{mkItemIn("steel", 1)},
		[]dump.RecipeOutput{mkOut("plate", "item", 2, 10000)},
	)
	db := &memCatalog{kinds: map[string]string{"steel": "item", "plate": "item"}, recipes: []store.RecipeSummary{r}}
	res, err := Solve(db, FlowRequest{
		Mode: "rate", TimeUnit: "s", Objective: "max_target",
		MaxTotalEU: 512,
		Targets:    []FlowTarget{{EntityID: "plate", Amount: 1}},
		Nodes:      []FlowNodeInput{{ID: "n1", RecipeID: "r_bend", Machine: MachineConfig{VoltageTier: "MV"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "optimal" || !almostEqual(res.AchievedScale, 8.0, 1e-6) || !almostEqual(res.Energy.ActiveEUPerTick, 512, 1e-6) {
		t.Fatalf("reverse solve mismatch: status=%s scale=%.4f eu=%.4f", res.Status, res.AchievedScale, res.Energy.ActiveEUPerTick)
	}
}

func TestFlowConflictingPinsDiagnostic(t *testing.T) {
	r := mkRecipe("r_a", "gt.recipe.bender", "gt5u", "LV", 32, 20,
		[]dump.RecipeInput{mkItemIn("in", 1)},
		[]dump.RecipeOutput{mkOut("out", "item", 1, 10000)},
	)
	db := &memCatalog{kinds: map[string]string{"in": "item", "out": "item"}, recipes: []store.RecipeSummary{r}}
	// Pin 5 machines AND cap maxMachines 2 => infeasible!
	res, err := Solve(db, FlowRequest{
		Mode: "rate", TimeUnit: "s",
		Targets: []FlowTarget{{EntityID: "out", Amount: 1}},
		Nodes:   []FlowNodeInput{{ID: "n1", RecipeID: "r_a", PinMachines: 5, MaxMachines: 2, Machine: MachineConfig{VoltageTier: "LV"}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.Status != "infeasible" || len(res.Diagnostics) == 0 {
		t.Fatalf("expected infeasible with diagnostics, got %+v", res)
	}
}

func TestFlowRealGTNHGoldenCases(t *testing.T) {
	// Runs against local GTNH 2.9.2 snapshot dcc49ce5 when present (skips cleanly in CI without catalog).
	snap := os.Getenv("NEONEI_GOLDEN_CATALOG")
	if snap == "" {
		snap = filepath.Join(os.Getenv("USERPROFILE"), ".gemini", "antigravity", "brain",
			"e46ced1f-e632-4ec1-a319-1fe8e6ba5967", "scratch", "accept-catalog-b3")
	}
	if _, err := os.Stat(filepath.Join(snap, "current.json")); err != nil {
		t.Skipf("local GTNH 2.9.2 catalog not found at %s: %v", snap, err)
	}
	st, err := store.OpenCatalog(snap)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	// Golden 1: EBF Coil Ladder comparison (r_d77fe5487d91a6c8: HV 480 EU/t, 100t, 3000K)
	// Nichrome (3601K) vs HSS-G (5401K) on IV EBF (8192V, +300K hatch bonus):
	// Nichrome eff=3901K -> surplus=901K (1 discount, 0 heat perfect OC)
	// HSS-G eff=5701K -> surplus=2701K (3 discounts, 1 heat perfect OC -> 2x faster & lower EU!)
	ebfRec, err := st.GetRecipeSummary("r_d77fe5487d91a6c8")
	if err != nil {
		t.Fatalf("load golden EBF recipe: %v", err)
	}
	outKey := ebfRec.Outputs[0].Key
	nichrome, err := Solve(st, FlowRequest{
		Mode: "rate", TimeUnit: "s",
		Targets: []FlowTarget{{EntityID: outKey, Amount: 1}},
		Nodes: []FlowNodeInput{{
			ID: "ebf", RecipeID: ebfRec.ID,
			Machine: MachineConfig{Preset: "ebf", VoltageTier: "IV", CoilTier: "nichrome"},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	hssg, err := Solve(st, FlowRequest{
		Mode: "rate", TimeUnit: "s",
		Targets: []FlowTarget{{EntityID: outKey, Amount: 1}},
		Nodes: []FlowNodeInput{{
			ID: "ebf", RecipeID: ebfRec.ID,
			Machine: MachineConfig{Preset: "ebf", VoltageTier: "IV", CoilTier: "hssg"},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !(hssg.Nodes[0].Overclock.DurationTicks < nichrome.Nodes[0].Overclock.DurationTicks &&
		hssg.Energy.ActiveEUPerTick < nichrome.Energy.ActiveEUPerTick) {
		t.Fatalf("HSS-G coil should beat Nichrome in both speed and EU: nichrome=%+v hssg=%+v",
			nichrome.Nodes[0].Overclock, hssg.Nodes[0].Overclock)
	}

	// Golden 2: Power-capped reverse solve (4A IV = 32768 EU/t or 1A IV = 8192 EU/t)
	rev, err := Solve(st, FlowRequest{
		Mode: "rate", TimeUnit: "s", Objective: "max_target",
		MaxTotalEU: 8192,
		Targets:    []FlowTarget{{EntityID: outKey, Amount: 1}},
		Nodes: []FlowNodeInput{{
			ID: "ebf", RecipeID: ebfRec.ID,
			Machine: MachineConfig{Preset: "ebf", VoltageTier: "IV", CoilTier: "hssg"},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if rev.Status != "optimal" || rev.AchievedScale <= 0 || rev.Energy.ActiveEUPerTick > 8192+1e-5 {
		t.Fatalf("golden reverse solve failed: status=%s scale=%.4f eu=%.2f",
			rev.Status, rev.AchievedScale, rev.Energy.ActiveEUPerTick)
	}

	// Golden 3: Real Distillation Tower multi-output recipe
	dtPage, err := st.CategoryRecipes("gt.recipe.distillationtower", "en_US", store.RecipeFilters{}, 1, 5)
	if err != nil || len(dtPage.Recipes) == 0 {
		t.Fatalf("load distillation tower recipes: %v", err)
	}
	var dtRec store.RecipeSummary
	for _, cand := range dtPage.Recipes {
		if len(cand.Outputs) >= 3 {
			dtRec = cand
			break
		}
	}
	if dtRec.ID == "" {
		t.Fatalf("expected multi-output distillation tower recipe")
	}
	dtRes, err := Solve(st, FlowRequest{
		Mode: "rate", TimeUnit: "s",
		Targets: []FlowTarget{{EntityID: dtRec.Outputs[0].Key, Amount: 1000}},
		Nodes: []FlowNodeInput{{
			ID: "dt", RecipeID: dtRec.ID,
			Machine: MachineConfig{Preset: "distillation_tower", VoltageTier: "HV"},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if dtRes.Status != "optimal" || len(dtRes.Byproducts) < 2 {
		t.Fatalf("expected optimal DT solve with >=2 byproducts, got status=%s byproducts=%d",
			dtRes.Status, len(dtRes.Byproducts))
	}

	// Golden 4: PTFE (molten.polytetrafluoroethylene) expansion + LCR solve
	ids, err := st.EntityIDsByKeys([]string{
		"fluid:molten.polytetrafluoroethylene", "fluid:water", "fluid:oxygen",
		"fluid:hydrogen", "fluid:chlorine", "fluid:fluorine", "fluid:methane",
	})
	if err != nil {
		t.Fatal(err)
	}
	ptfeID := ids["fluid:molten.polytetrafluoroethylene"]
	if ptfeID == "" {
		t.Fatalf("PTFE fluid not found in catalog")
	}
	var baseBus []string
	for k, id := range ids {
		if k != "fluid:molten.polytetrafluoroethylene" && id != "" {
			baseBus = append(baseBus, id)
		}
	}
	ptfeExp, err := Expand(st, ExpandRequest{
		Mode: "rate", TimeUnit: "s", Lang: "zh_CN",
		Targets:        []FlowTarget{{EntityID: ptfeID, Amount: 1000}},
		MaxVoltageTier: "IV",
		DefaultPreset:  "lcr",
		BaseBus:        baseBus,
		ExcludeCategories: []string{"gt.recipe.canner"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if ptfeExp.Solution.Status != "optimal" || len(ptfeExp.Graph.Nodes) == 0 {
		t.Fatalf("PTFE expand/solve failed: status=%s nodes=%d", ptfeExp.Solution.Status, len(ptfeExp.Graph.Nodes))
	}
}
```

- [ ] **Step 3: Implement `server/internal/plan/flow.go`**

Implement cleanly with exact adherence to the design spec:
1. **Types**:
   - `FlowTarget { EntityID string, Amount float64 }`
   - `FlowNodeInput { ID, RecipeID string, Machine MachineConfig, ChoiceMap map[int]string, PinMachines float64, MaxMachines float64 }`
   - `FlowRequest { Mode, TimeUnit, Objective, Lang string, Targets []FlowTarget, Nodes []FlowNodeInput, BaseBus []string, MaxTotalEU float64, MaxInputs map[string]float64 }`
   - `FlowPort { Slot int, EntityID, Kind string, PerRun, TotalRate float64, Chance int, Probabilistic bool, Consume string }`
   - `FlowNodeResult { ID, RecipeID, CategoryID, Adapter string, Runs, RunsPerSec, ExactMachines float64, CeilMachines int, ActiveEUPerTick, PeakEUPerTick, AmpsNeeded, TotalTicks, TotalEU float64, Probabilistic bool, Overclock OverclockResult, Inputs []FlowPort, Outputs []FlowPort }`
   - `FlowEdge { ID, FromNodeID, ToNodeID, EntityID, Kind string, Amount float64, Probabilistic, IsCycle bool }`
   - `MaterialFlow { EntityID, Kind string, Amount, RecycledAmount float64, Source string }` (`Source`: `"base_bus" | "open_port" | "deficit"` for `RawInputs`; empty for `Catalysts`/`Byproducts`)
   - `StartupSeed { EntityID, Kind string, SuggestedSeedAmount, RecycledAmount float64, CycleIndex int }`
   - `CycleGroup { Index int, NodeIDs []string, EdgeIDs []string, Entities []string }`
   - `MachineSummary { CategoryID, Adapter, Preset, VoltageTier string, ExactMachines float64, CeilMachines int, Runs, ActiveEUPerTick, PeakEUPerTick, AmpsNeeded, TotalTicks, TotalEU float64 }`
   - `EnergySummary { ActiveEUPerTick, PeakEUPerTick, TotalEU float64, ByTier []TierEnergySummary }`
   - `TierEnergySummary { VoltageTier string, MachineVoltage int64, ActiveEUPerTick, PeakEUPerTick, AmpsNeeded float64, CeilMachines int }`
   - `Diagnostic { Severity, Code, NodeID, EntityID, Message string }`
   - `FlowResult { Status, Mode, TimeUnit, Objective string, AchievedScale float64, Targets []FlowTarget, Nodes []FlowNodeResult, Edges []FlowEdge, Cycles []CycleGroup, RawInputs, Catalysts, Byproducts []MaterialFlow, StartupSeeds []StartupSeed, Machines []MachineSummary, Energy EnergySummary, Diagnostics []Diagnostic, Entities map[string]store.ItemSummary }`
2. **Validation (`ErrInvalid` / `store.ErrNotFound`)**:
   - `Mode` defaults `"rate"` (`"rate"` or `"batch"`).
   - `TimeUnit` defaults `"s"` (`"t"`, `"s"`, `"m"`).
   - `Objective` defaults `"min_eu"` (`"min_eu"`, `"min_machines"`, `"min_raw"`, `"max_target"`).
   - `len(Targets) >= 1`, each `EntityID != ""` and `0 < Amount <= 1e9`, no duplicate target entity IDs (or merge duplicates cleanly — prefer rejecting blank/non-positive and summing or rejecting duplicate target IDs; rejecting duplicates keeps API crystal clear). Verify all target entity IDs exist in catalog (`store.ErrNotFound` if missing).
   - `len(Nodes) <= 256` (`maxFlowNodes = 256`), unique non-empty `ID`, valid `RecipeID` loaded via `RecipeSummaries` (`ErrInvalid` if unknown recipe ID), `PinMachines >= 0`, `MaxMachines >= 0`, `MaxTotalEU >= 0`, all `MaxInputs` values `>= 0`.
   - Validate `Machine.VoltageTier` if non-empty (`tierRank >= 0`), `Machine.OCMode` if non-empty (`standard`/`perfect`/`none`), `Machine.CoilTier` if non-empty (`LookupCoil`), `Machine.Preset` if non-empty (`LookupPreset`).
   - If `Objective == "max_target"`, require at least one upper bound (`MaxTotalEU > 0 || len(MaxInputs) > 0 || any node with PinMachines > 0 || MaxMachines > 0`) — otherwise return `ErrInvalid("max_target requires maxTotalEu, maxInputs, pinMachines, or maxMachines")`.
3. **Node recipe inspection & OC calculation**:
   - Extract `RecipePhysics`, apply default preset via `DefaultPresetForCategory(r.Category)` if `node.Machine.Preset == ""`.
   - Call `CalculateOverclock(phys, cfg)`. Emit `underpowered` / `insufficient_heat` diagnostics if flagged.
   - Determine chosen stack per input slot (`ChoiceMap[slot]` if valid key in slot choices, otherwise `recipeSelector.choose`). Separate `consume == "keep"` into catalysts (`max(1, amount)` per entity) and build `inMap[entity]`, `outMap[entity]` (including `choice.Returns` with `returnChance(choice)`).
4. **LP Matrix Construction & Solve**:
   - Entities universe = sorted union of all targets, node inputs, node outputs, `MaxInputs` keys.
   - Standard objectives (`min_eu`, `min_machines`, `min_raw`):
     - Variables: `r[0..N-1]`, `u[0..E-1]`, `w[0..E-1]`.
     - Conservation rows: $\sum_i (\text{out}_{i,k} - \text{in}_{i,k}) r_i + u_k - w_k = T_k$.
     - Node pin/cap rows, `MaxTotalEU` row, `MaxInputs` rows.
     - Weights per design spec Section 4.3:
       - `u_k`: `1e6` if `hasProducer[k] && !baseBus[k]`; else `100.0` (`min_raw`) or `10.0` (others).
       - `w_k`: `1e-3`.
       - `r_i`:
         - `min_eu`: in rate mode `euPerRunRate = oc.EUPerTick / (oc.RunsPerSec1 * unitSec)` normalized by `/ 1000.0 + 1e-4` (so `u_k = 10` still dominates unless EU is huge? Wait: be careful! If an IV recipe draws `8192 EU/t` and raw input `u_k` has cost `10`, then `8192 / 1000 = 8.192` vs `10`: recycling `1000 mB` of acid has `u_k` cost `10 * 1000 = 10,000`, whereas 1 run of a recovery machine costs `8.192`! Even better, normalize `r_i` cost by `1e-4 * euCost` or keep `u_k` at `10.0` (open) / `1e7` (internal deficit) and `r_i` at `euPerTick / (runsPerSec1 * unitSec) * 1e-5 + 1e-5` so recycling ALWAYS beats importing while `min_eu` strictly orders competing recipes by exact EU/t!). Let's verify that math:
           - Suppose recovery takes 1 HV machine (`512 EU/t` = `512 * 1e-5 = 0.00512`) to recover 1 item (`u_k` cost = `10.0`): `0.00512 << 10.0`, so recovery ALWAYS wins over importing even for a 1-item recovery at LuV (`32768 * 1e-5 = 0.327 < 10.0`)!
           - Meanwhile between two recipes producing the same item (same `u_k`), `min_eu` compares `r_A * eu_A * 1e-5` vs `r_B * eu_B * 1e-5` cleanly and strictly picks the lower-EU route!
           - And for `min_machines`: `r_i` weight = `1 / (runsPerSec1 * unitSec) * 1e-3 + 1e-5`.
           - And for `min_raw`: `u_k` (external) = `100.0`, `r_i` = `1e-4`.
   - Reverse `max_target` two-stage lexicographic solve:
     - Stage 1: Variables `r[0..N-1]`, `u[0..E-1]`, `w[0..E-1]`, `lambda`.
       - Conservation rows: $\sum_i (\text{out}_{i,k} - \text{in}_{i,k}) r_i + \text{allowImport}(k)\cdot u_k - w_k - T_k \lambda = 0$, where `allowImport(k)` is `false` if `T_k > 0` OR (`hasProducer[k] && !baseBus[k]`)! That guarantees Stage 1 CANNOT cheat by importing the target or un-supplied intermediates.
       - Objective: minimize `-lambda`.
       - If `LPOptimal` and `lambda > 1e-9`: run Stage 2 with scaled targets `T'_k = lambda * T_k` and objective `"min_eu"` (with `AchievedScale = lambda`) to get clean zero-waste machine & recycling balance!
       - If `LPUnbounded`: return `Status: "unbounded"` with diagnostic `unbounded_max_target`.
       - If `LPInfeasible`: return `Status: "infeasible"` with diagnostic `infeasible_constraints`.
5. **Edge Allocation, Tarjan SCC, Startup Seeds, Summaries**:
   - Allocate internal producer flows to internal consumer demands greedily in deterministic sorted node-ID order, producing `FlowEdge` records.
   - Run Tarjan's SCC over nodes using active edges (`Amount > 1e-9`). Mark edges with `scc[from] == scc[to]` (or self-loop `from == to`) as `IsCycle = true`.
   - Compute `recycledAmount[k]` = sum of cycle-edge flows of entity `k`.
   - Emit `StartupSeeds` for any entity `k` flowing on a cycle edge where `recycledAmount[k] > 1e-9 && netExternalInput[k] <= 1e-6` (`SuggestedSeedAmount` = max single-run input of `k` across nodes in that SCC).
   - Emit `deficit` diagnostic for any `u_k > 1e-7` where `hasProducer[k] && !baseBus[k]`.
   - Aggregate `Machines` (grouped by `categoryId, adapter, preset, voltageTier`) and `Energy` (total active/peak EU/t, total batch EU, plus `ByTier` hatch amperage breakdown).
   - Hydrate all referenced entity IDs in a single `db.Hydrate(refs, req.Lang)` call.

- [ ] **Step 4: Run `flow_test.go` (including real GTNH golden tests!)**

(Note: `TestFlowRealGTNHGoldenCases` calls `Expand` for Golden 4; implement Task 5 `expand.go` before running Golden 4, OR temporarily run `-run "TestFlowChemical|TestFlowBatch|TestFlowReverse|TestFlowConflicting"` first to verify `flow.go` in isolation!)

```powershell
go test -v ./internal/plan -run "TestFlowChemical|TestFlowBatch|TestFlowReverse|TestFlowConflicting"
```
Expected: ALL PASS.

- [ ] **Step 5: Commit `selection.go` + `flow.go` + unit tests**

```powershell
git add server/internal/plan/selection.go server/internal/plan/flow.go server/internal/plan/flow_test.go
git commit -m "plan: implement NeoFlow LP conservation solver, edge allocation, and Tarjan SCC"
```

---

## Task 5: Progressive Auto-Expansion (`expand.go`) & Legacy Removal

**Files:**
- Create: `server/internal/plan/expand.go`
- Create: `server/internal/plan/expand_test.go`
- Delete: `server/internal/plan/plan.go`
- Delete: `server/internal/plan/plan_test.go`

- [ ] **Step 1: Write failing tests in `server/internal/plan/expand_test.go`**

Test every feature of `expand.go`:
1. BFS auto-expansion from scratch with **node deduplication by `recipeId`** (two branches needing `steel` reuse ONE `steel` node; a downstream node consuming a co-product of an already-placed Distillation Tower reuses that DT node instead of creating a duplicate!).
2. Auto-expansion of a chemical loop (e.g. `A -> B + C`, `B -> A`) terminates cleanly without infinite recursion and solves the loop algebraically via `Solve()`.
3. Single open-port expansion (`Nodes` already populated + `ExpandEntityID` + optional `RecipeID`) adds exactly one producer node and re-solves.
4. `CandidatesOnly: true` returns ranked `CandidateRecipe` entries with precomputed `OverclockResult`, respecting `MaxVoltageTier`, `ExcludeCategories`, `PreferAdapters`, and `Fake` de-ranking.
5. `BaseBus` stops expansion; `MaxDepth` & `MaxNodes` set `Truncated: true` cleanly without error; `Overrides` force specific recipes; invalid inputs return `ErrInvalid`, unknown targets return `store.ErrNotFound`.

- [ ] **Step 2: Run test to verify failure**

```powershell
go test ./internal/plan -run TestExpand
```
Expected: FAIL (undefined `Expand`).

- [ ] **Step 3: Implement `server/internal/plan/expand.go`**

Key data structures and algorithm:
```go
type ExpandRequest struct {
	Mode              string            `json:"mode,omitempty"`
	TimeUnit          string            `json:"timeUnit,omitempty"`
	Objective         string            `json:"objective,omitempty"`
	Lang              string            `json:"lang,omitempty"`
	Targets           []FlowTarget      `json:"targets,omitempty"`
	// Shorthand single-target convenience (also used by MCP / simple callers):
	Target            string            `json:"target,omitempty"`
	Amount            float64           `json:"amount,omitempty"`
	Nodes             []FlowNodeInput   `json:"nodes,omitempty"`
	ExpandEntityID    string            `json:"expandEntityId,omitempty"`
	RecipeID          string            `json:"recipeId,omitempty"`
	CandidatesOnly    bool              `json:"candidatesOnly,omitempty"`
	CandidateLimit    int               `json:"candidateLimit,omitempty"`
	MaxDepth          *int              `json:"maxDepth,omitempty"`
	MaxNodes          *int              `json:"maxNodes,omitempty"`
	MaxVoltageTier    string            `json:"maxVoltageTier,omitempty"`
	DefaultPreset     string            `json:"defaultPreset,omitempty"`
	DefaultCoil       string            `json:"defaultCoil,omitempty"`
	PreferAdapters    []string          `json:"preferAdapters,omitempty"`
	ExcludeCategories []string          `json:"excludeCategories,omitempty"`
	BaseBus           []string          `json:"baseBus,omitempty"`
	Overrides         map[string]string `json:"overrides,omitempty"`
	MaxTotalEU        float64           `json:"maxTotalEu,omitempty"`
	MaxInputs         map[string]float64 `json:"maxInputs,omitempty"`
}

type CandidateRecipe struct {
	RecipeID      string          `json:"recipeId"`
	CategoryID    string          `json:"categoryId"`
	Adapter       string          `json:"adapter"`
	NetYield      float64         `json:"netYield"`
	Probabilistic bool            `json:"probabilistic"`
	Fake          bool            `json:"fake,omitempty"`
	VoltageTier   *string         `json:"voltageTier"`
	EUPerTick     *int64          `json:"euPerTick"`
	DurationTicks *int64          `json:"durationTicks"`
	Overclock     OverclockResult `json:"overclock"`
	Recipe        store.RecipeSummary `json:"recipe"`
}

type ExpandResult struct {
	Truncated  bool                         `json:"truncated"`
	Graph      FlowRequest                  `json:"graph"`
	Solution   *FlowResult                  `json:"solution,omitempty"`
	Candidates []CandidateRecipe            `json:"candidates,omitempty"`
	TotalCandidates int                     `json:"totalCandidates,omitempty"`
	Entities   map[string]store.ItemSummary `json:"entities,omitempty"`
}
```

Key deduplication & termination rules in `Expand`:
- Normalize shorthand `Target` (+ `Amount`, default `1`) into `Targets` when `len(Targets) == 0 && Target != ""`.
- Default `maxDepth = 6` (`1..12`), `maxNodes = 64` (`1..256`).
- Track:
  - `nodeByRecipe map[string]string` (maps `recipeID -> nodeID` to prevent duplicate recipe nodes).
  - `producedBy map[string]string` (maps `entityID -> nodeID` for EVERY output/return of already-placed nodes, unless overridden explicitly — prevents duplicating upstream nodes when a co-product is already produced in the graph!).
  - `expanded map[string]bool` (entities already processed by BFS queue).
- Default machine config for auto-placed nodes:
  - `preset = req.DefaultPreset` if non-empty, else `DefaultPresetForCategory(r.Category)`
  - `voltageTier`: if `req.MaxVoltageTier != ""`, use `req.MaxVoltageTier` (or recipe's tier if `DefaultPreset` has no cap); else recipe's own `VoltageTier` (so auto-expanded nodes run at natural recipe voltage when `MaxVoltageTier == ""`, or overclock up to `MaxVoltageTier` when specified!).
  - `coilTier = req.DefaultCoil` (if empty, `CalculateOverclock` auto-picks minimum valid coil for EBF recipes).
- **Single open-port mode** (`ExpandEntityID != ""`):
  - If `CandidatesOnly == true`: query `selector.listCandidates(req.ExpandEntityID, limit, nil)`, precompute `CalculateOverclock` for each candidate, hydrate all referenced entities, return `ExpandResult{Candidates, TotalCandidates, Entities}` (no solve needed!).
  - Otherwise: pick `req.RecipeID` (validating it produces `req.ExpandEntityID` with positive yield) or `selector.selectBest`, append node to `req.Nodes` (reusing if `recipeId` already present), run `Solve(db, graph)`, and return `{Graph, Solution}`.
- **Full BFS mode**:
  - Seed BFS queue with all target entities at depth 0.
  - Pop `(entityID, depth)`: skip if `baseBus[entityID]` or `expanded[entityID]` or already produced by an existing node in `producedBy` (except when `overrides[entityID]` explicitly demands a specific recipe not yet in `nodeByRecipe`).
  - If `depth >= maxDepth` or `len(nodes) >= maxNodes`: set `truncated = true`, continue.
  - Select best recipe via `selector.selectBest`; if `yield <= 0`, leave as open port (raw input).
  - If `nodeByRecipe[r.ID]` already exists: mark `producedBy[entityID] = existingID`, do NOT add duplicate node.
  - Otherwise append `FlowNodeInput{ID: fmt.Sprintf("n%d", len(nodes)+1), RecipeID: r.ID, Machine: ...}`, register all outputs/returns in `producedBy`, and enqueue all consumed inputs `(choice.Key, depth+1)`.
  - Finally call `Solve(db, graph)` and return `&ExpandResult{Truncated: truncated, Graph: graph, Solution: sol}`.

- [ ] **Step 4: Delete legacy `server/internal/plan/plan.go` and `server/internal/plan/plan_test.go`**

Remove both legacy files cleanly (since `plan` package now exposes NeoFlow `Presets`, `CalculateOverclock`, `SolveLP`, `Solve`, `Expand`).

- [ ] **Step 5: Run full `plan` package test suite (including all 4 real GTNH 2.9.2 golden tests!)**

```powershell
go test -v ./internal/plan
```
Expected: ALL PASS (including `TestFlowRealGTNHGoldenCases`).

- [ ] **Step 6: Commit**

```powershell
git add -A server/internal/plan
git commit -m "plan: implement NeoFlow progressive auto-expansion and remove legacy DFS planner"
```

---

## Task 6: HTTP API Routes (`/api/v1/flow/*`) & Docs

**Files:**
- Create: `server/internal/api/flow.go`
- Delete: `server/internal/api/plan.go`
- Modify: `server/internal/api/api.go`
- Modify: `server/internal/api/api_test.go`
- Modify: `server/internal/api/web_test.go`
- Modify: `docs/api.md`

- [ ] **Step 1: Create `server/internal/api/flow.go` and update `server/internal/api/api.go`**

In `server/internal/api/flow.go`:
- `flowPresets(w, r, q)` (`GET /api/v1/flow/presets?lang=...`): calls `plan.Presets(h.store, q.Get("lang"))` and writes JSON with standard catalog ETag/caching (`h.writeJSON`).
- `flowExpand(w, r)` (`POST /api/v1/flow/expand`): sets `Cache-Control: no-store`, rejects non-POST with `405` + `Allow: POST, OPTIONS`, decodes up to `256 KiB` strict JSON (`DisallowUnknownFields`, single object) into `plan.ExpandRequest`, calls `plan.Expand(h.store, *req)`, maps `plan.ErrInvalid` → `400 invalid_query`, `store.ErrNotFound` → `404 not_found`.
- `flowSolve(w, r)` (`POST /api/v1/flow/solve`): same strict `256 KiB` JSON decode into `plan.FlowRequest`, calls `plan.Solve(h.store, *req)`, maps `plan.ErrInvalid` → `400 invalid_query`, `store.ErrNotFound` → `404 not_found`.

In `server/internal/api/api.go`:
- Replace `mux.HandleFunc("/api/v1/plan", h.plan)` with:
  ```go
  get("/api/v1/flow/presets", h.flowPresets)
  mux.HandleFunc("/api/v1/flow/expand", h.flowExpand)
  mux.HandleFunc("/api/v1/flow/solve", h.flowSolve)
  ```
- In the `OPTIONS` CORS preflight handler:
  ```go
  if r.URL.Path == "/api/v1/flow/expand" || r.URL.Path == "/api/v1/flow/solve" {
      allow = "POST, OPTIONS"
  }
  ```
- Delete `server/internal/api/plan.go`.

- [ ] **Step 2: Update `server/internal/api/api_test.go` and `server/internal/api/web_test.go`**

- Replace `TestBatch1PlanHTTP` in `api_test.go` with `TestNeoFlowHTTP`:
  - `GET /api/v1/flow/presets?lang=zh_CN` returns voltage tiers, 15 coils, 7 machine presets, base buses, ETag `304` on `If-None-Match`.
  - `POST /api/v1/flow/expand` expands steel plate in `rate` mode (`s`) and `batch` mode, respects `maxVoltageTier`, `excludeCategories`, `overrides`, `candidatesOnly: true`, returns `Cache-Control: no-store`, hydrated `zh_CN` entities.
  - `POST /api/v1/flow/solve` solves an explicit graph with custom machine preset/tier and returns exact edges, machine counts, energy summary.
  - Error cases: malformed JSON, unknown field, trailing value, missing target, invalid mode/timeUnit/objective/voltageTier/coilTier, unknown entity (`404`), oversized body (`> 256 KiB`), `405` on `GET /api/v1/flow/expand` & `GET /api/v1/flow/solve`, `204` + `Allow: POST, OPTIONS` on `OPTIONS`, and `404` on removed `/api/v1/plan`.
- Update `TestWebHandlerCatalogPassthrough` in `web_test.go`: replace `/api/v1/plan` entries with `GET /api/v1/flow/presets`, `POST /api/v1/flow/expand`, `OPTIONS /api/v1/flow/expand`, `POST /api/v1/flow/solve`, `OPTIONS /api/v1/flow/solve`.

- [ ] **Step 3: Update `docs/api.md`**

Replace the `POST /api/v1/plan` section with `NeoFlow Endpoints` (`GET /api/v1/flow/presets`, `POST /api/v1/flow/expand`, `POST /api/v1/flow/solve`) and update the MCP table entry for `neonei_plan`.

- [ ] **Step 4: Run `api` package tests**

```powershell
go test -v ./internal/api -run "TestNeoFlowHTTP|TestWebHandler"
go test ./internal/api
```
Expected: ALL PASS.

- [ ] **Step 5: Commit**

```powershell
git add -A server/internal/api docs/api.md
git commit -m "api: expose NeoFlow /api/v1/flow/{presets,expand,solve} endpoints"
```

---

## Task 7: Upgrade `neonei-mcp` (`neonei_plan` → NeoFlow)

**Files:**
- Modify: `server/internal/mcp/tools.go`
- Modify: `server/internal/mcp/http.go`
- Modify: `server/internal/mcp/mcp_test.go`

- [ ] **Step 1: Update `server/internal/mcp/mcp_test.go` first with the new NeoFlow `neonei_plan` payload**

Update `TestStdioLifecycleAndToolHTTP` so `neonei_plan` posts to `/api/v1/flow/expand` with NeoFlow parameters (`mode`, `timeUnit`, `objective`, `target`, `amount`, `maxVoltageTier`, `defaultPreset`, `defaultCoil`, `baseBus`, `maxTotalEu`, `overrides`, `lang`, etc.) and verify `tools/list` schema for `neonei_plan`.

- [ ] **Step 2: Run MCP test to verify failure**

```powershell
go test ./internal/mcp
```
Expected: FAIL (still hits `/api/v1/plan` and rejects new NeoFlow fields).

- [ ] **Step 3: Update `server/internal/mcp/tools.go` and `server/internal/mcp/http.go`**

In `server/internal/mcp/tools.go`:
- Extend `schema.accepts()` cleanly to support:
  - `case bool:` → `return s.Type == "boolean"`
  - `case map[string]any:` → if `s.Properties != nil`, validate `Required` keys and each key's property schema; else if `s.Additional != nil`, validate every value against `s.Additional`.
- Update `neonei_plan` tool definition:
  - Description: `"Plan a GTNH production flow graph with NeoFlow LP conservation, overclocking, recycling loops, and machine/EU budgets."`
  - Properties:
    - `target`: `entity` (optional if `targets` provided)
    - `amount`: `number`
    - `targets`: array of object `{ entityId: entity (required), amount: number (required) }`
    - `mode`: enum `["rate", "batch"]`
    - `timeUnit`: enum `["t", "s", "m"]`
    - `objective`: enum `["min_eu", "min_machines", "min_raw", "max_target"]`
    - `lang`: `lang`
    - `maxDepth`: `integer`
    - `maxNodes`: `integer`
    - `maxVoltageTier`: `str`
    - `defaultPreset`: `str`
    - `defaultCoil`: `str`
    - `preferAdapters`: `list`
    - `excludeCategories`: `list`
    - `baseBus`: `list`
    - `overrides`: object with `Additional: &str`
    - `maxTotalEu`: `number`
    - `maxInputs`: object with `Additional: &number`
  - Validate in `tool.validate`: for `neonei_plan`, require either non-empty `target` or non-empty `targets`.

In `server/internal/mcp/http.go`:
- Change `case "neonei_plan":` from `path + "/plan"` to `method, path = http.MethodPost, path+"/flow/expand"`.

- [ ] **Step 4: Run full Go backend verification (`go vet` + `go test ./...`)**

```powershell
go vet ./...
go test ./...
```
Expected: ALL packages (`api`, `compile`, `dump`, `mcp`, `plan`, `store`) PASS with 0 warnings.

- [ ] **Step 5: Commit**

```powershell
git add server/internal/mcp
git commit -m "mcp: upgrade neonei_plan to NeoFlow /api/v1/flow/expand"
```

---

## Task 8: Lightweight Frontend Compatibility Pass (`web/` Stays 100% Green)

> Goal: Keep `web/` compiling, passing all Vitest tests, building cleanly, and working end-to-end against `/api/v1/flow/expand` with `web/src <= 42` files, setting up a rock-solid foundation for the upcoming NeoFlow interactive Grasshopper pixel canvas milestone.

**Files:**
- Modify: `web/src/api/types.ts`
- Modify: `web/src/api/client.ts`
- Modify: `web/src/views/planner.ts`
- Modify: `web/src/views/PlanTreeNode.tsx`
- Modify: `web/src/views/PlannerView.tsx`
- Modify: `web/src/i18n.ts`
- Modify: `web/src/w2.test.ts`

- [ ] **Step 1: Update `web/src/api/types.ts` & `web/src/api/client.ts`**

- Replace `PlanRequest`, `PlanNode`, `PlanMaterial`, `PlanMachine`, `PlanResult` with exact TypeScript mirrors of NeoFlow's JSON contract:
  - `FlowMode = 'rate' | 'batch'`, `FlowTimeUnit = 't' | 's' | 'm'`, `FlowObjective = 'min_eu' | 'min_machines' | 'min_raw' | 'max_target'`
  - `MachineConfig`, `OverclockResult`, `FlowTarget`, `FlowNodeInput`, `FlowRequest`, `FlowExpandRequest`
  - `FlowPort`, `FlowNodeResult`, `FlowEdge`, `MaterialFlow`, `StartupSeed`, `CycleGroup`, `MachineSummary`, `TierEnergySummary`, `EnergySummary`, `FlowDiagnostic`, `FlowResult`, `CandidateRecipe`, `FlowExpandResponse`, `FlowPresetsResponse`.
- In `web/src/api/client.ts`:
  - Generalize `request()` body parameter from `PlanRequest` to `unknown`.
  - Replace `api.plan` with:
    - `flowPresets: (lang: string, signal?: AbortSignal) => request<FlowPresetsResponse>('/flow/presets', { lang }, signal)`
    - `flowExpand: (body: FlowExpandRequest, signal?: AbortSignal) => request<FlowExpandResponse>('/flow/expand', undefined, signal, body, 'no-store')`
    - `flowSolve: (body: FlowRequest, signal?: AbortSignal) => request<FlowResult>('/flow/solve', undefined, signal, body, 'no-store')`

- [ ] **Step 2: Update `web/src/views/planner.ts`, `PlanTreeNode.tsx`, `PlannerView.tsx`, and `web/src/i18n.ts`**

- `web/src/views/planner.ts`:
  - `PlanOptions`: `{ mode: FlowMode; timeUnit: FlowTimeUnit; amount: number; maxVoltageTier: VoltageTier | ''; maxDepth: number; maxNodes: number; objective: FlowObjective }`
  - `defaultPlanOptions`: `{ mode: 'rate', timeUnit: 's', amount: 1, maxVoltageTier: '', maxDepth: 6, maxNodes: 64, objective: 'min_eu' }`
  - `PlanChoices`: `{ overrides: Record<string, string>; baseBus: string[] }`
  - `makePlanRequest(target, lang, options, choices): FlowExpandRequest`
  - Preserve `setRecipeOverride`, `toggleBaseItem`, `fitsVoltage`, `hasPositiveYield`.
- `web/src/views/PlanTreeNode.tsx`:
  - Keep `MachineName` and `RecipePicker` (updated to take `entityId` & current `recipeId`), and render each solved `FlowNodeResult` cleanly: output item/fluid badge, machine category & OC voltage badge, `exactMachines` / `ceilMachines` (in rate mode) or `totalTicks` / `totalEU` (in batch mode), `activeEuPerTick` / `peakEuPerTick`, recipe switcher button, base-bus toggle for open/intermediate entities, and cycle badge when participating in a cycle.
- `web/src/views/PlannerView.tsx`:
  - Add clean Mode (`Rate` / `Batch`), Time Unit (`t` / `s` / `m`), and Objective (`Min EU` / `Min Machines` / `Min Raw`) selectors to the existing `plan-controls` form.
  - Call `api.flowExpand(request, signal)`.
  - Render `solution.nodes`, `solution.cycles` / `solution.startupSeeds` / `solution.diagnostics` alerts when present, energy banner (`activeEuPerTick`, `peakEuPerTick`, per-tier amps), and the existing 4-tab Summary (`rawInputs` with shopping-list checkboxes + recycled amount note, `catalysts`, `byproducts`, `machines` with exact/ceil machine counts & active EU/t).
  - Export full `{ graph, solution }` JSON.
- `web/src/i18n.ts`: add bilingual EN/ZH keys (`flowMode`, `rateMode`, `batchMode`, `timeUnit`, `perTick`, `perSecond`, `perMinute`, `objective`, `minEu`, `minMachines`, `minRaw`, `cyclesDetected`, `startupSeeds`, `activeEu`, `peakEu`, `exactMachines`, `recycled`, `openPort`, `baseBus`).

- [ ] **Step 3: Update `web/src/w2.test.ts`**

Update the `production plan requests` describe block to assert `makePlanRequest` builds a valid `FlowExpandRequest` (with `mode`, `timeUnit`, `objective`, `baseBus`, `overrides`), and verify `fitsVoltage` & `hasPositiveYield`.

- [ ] **Step 4: Run full frontend & backend verification suite**

In `E:\codex\NEI\NeoNEI\web`:
```powershell
npx.cmd tsc --noEmit
npx.cmd vitest run
npm.cmd run build
(Get-ChildItem -Recurse -File src).Count
```
In `E:\codex\NEI\NeoNEI\server`:
```powershell
$env:CGO_ENABLED='0'
go vet ./...
go test ./...
```
Expected:
- `tsc --noEmit`: 0 errors
- `vitest run`: ALL PASS
- `vite build`: PASS
- `web/src` file count: `<= 42`
- `go vet ./...` & `go test ./...` with `CGO_ENABLED=0`: ALL PASS (including real GTNH 2.9.2 golden tests)
- `server/go.mod`: still only 2 direct dependencies.

- [ ] **Step 5: Commit**

```powershell
git add web/src
git commit -m "web: adapt PlannerView and API client to NeoFlow /api/v1/flow endpoints"
```

---

## Self-Check Against Design Spec

- [x] Exact GTNH 2.9.2 `OverclockCalculator` + `HeatingCoilLevel` + `ParallelHelper` clamping + 32 EU/t LV floor + sub-tick throughput (Task 2).
- [x] Pure-Go zero-dep Two-Phase Simplex with Bland's rule, degenerate artificial cleanup, and `10_000` iteration cap (Task 3).
- [x] Conservation LP for multi-output, recycling loops, catalysts, probabilistic outputs, `rate` & `batch`, `pinMachines`/`maxMachines`/`maxTotalEu`/`maxInputs`, two-stage lexicographic `max_target`, Tarjan SCC cycles & `startupSeeds` (Task 4).
- [x] Progressive BFS auto-expansion with `recipeId`/co-product deduplication, single open-port expansion, and `candidatesOnly` OC previews (Task 5).
- [x] Clean removal of legacy `plan.go`, `api/plan.go`, `/api/v1/plan` (Tasks 5–6).
- [x] `GET /api/v1/flow/presets`, `POST /api/v1/flow/expand`, `POST /api/v1/flow/solve` + `docs/api.md` + `neonei-mcp` upgrade (Tasks 6–7).
- [x] Real GTNH 2.9.2 golden tests (EBF coil ladder, Distillation Tower, 4A IV reverse solve, PTFE) + `web/` compatibility pass keeping `web/src <= 42` (Tasks 4, 8).
