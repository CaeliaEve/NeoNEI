# NeoFlow Backend Design Specification

Date: 2026-12-07
Scope: Replace NeoNEI's legacy DFS tree planner (`server/internal/plan`, `POST /api/v1/plan`) with **NeoFlow** — a Grasshopper-inspired parametric flow-graph linear programming (LP) solver with exact GTNH 2.9.2 overclock physics, HTTP endpoints, and updated `neonei-mcp` integration.

> Out of scope for this spec: the NeoFlow frontend interactive canvas UI (will build cleanly on top of the API contract defined here in the next phase) and Exporter-side `ProcessingLogic` auto-reflection (deferred to the final pre-v1.0 export pass).

---

## 1. Goals & Architectural Principles

1. **Solve Real GTNH Chemistry & Factory Physics**:
   - Multi-output recipes (e.g., Distillation Tower 1-in / 6-out) without duplicating upstream nodes.
   - Closed chemical recycling loops (e.g., Platinum line, Monazite, PTFE, Sulfuric/Hydrochloric acid loops) solved algebraically so recycled flow and net external makeup are exact.
   - Dual modes: continuous **rate** (`t` / `s` / `m`) and finite **batch** (total quantity).
   - Multi-target graphs, fixed machine pins (`pinMachines`), capacity caps (`maxMachines`), and reverse **max-throughput** solving under power (`maxTotalEu`) or input (`maxInputs`) ceilings.
   - Bit-accurate GTNH 2.9.2 `OverclockCalculator` mechanics (standard 4×/2×, perfect 4×/4×, EBF 900K/1800K coil bonuses, parallels, speed/EU modifiers, 1-tick floor & sub-tick throughput, energy hatch amperage calculation).
2. **Clean Replacement (No Legacy Debt)**:
   - Remove the legacy DFS tree solver (`POST /api/v1/plan`, `plan.Build`, old tree `Node` schema) rather than maintaining two parallel planners.
   - Preserve reusable recipe-selection heuristics in `server/internal/plan/selection.go` (adapted for graph auto-expansion and OreDict input slot ranking).
   - Keep `CGO_ENABLED=0` and zero new Go dependencies (`server/go.mod` remains at 2 direct deps).
3. **Shared Engine for Web UI & MCP**:
   - Both HTTP (`/api/v1/flow/*`) and `neonei-mcp` (`neonei_plan`) call the same `server/internal/plan` NeoFlow solver.

---

## 2. Package Layout (`server/internal/plan/`)

| File | Responsibility |
| :--- | :--- |
| `overclock.go` | Pure GTNH 2.9.2 `OverclockCalculator` port, voltage/coil tables, machine presets, hatch amperage helper, and unit tests (`overclock_test.go`). |
| `simplex.go` | Pure Go Two-Phase Simplex LP solver ($\min c^T x$ s.t. $A x = b,\; x \ge 0$) with Bland's anti-cycling rule, infeasibility/unboundedness diagnostics, and unit tests (`simplex_test.go`). |
| `selection.go` | Catalog-backed recipe ranking, OreDict/choice selection, expected yield computation, and voltage compatibility filtering (evolved from existing `selection.go`). |
| `flow.go` | Graph data model (`FlowRequest`, `FlowResult`, nodes, ports, edges, diagnostics), conservation matrix builder, Tarjan SCC cycle detection, flow-edge allocation, startup/catalyst separation, and solver orchestration (`flow_test.go`). |
| `expand.go` | Progressive upstream auto-expansion from targets or open input ports up to `baseBus`, plus ranked candidate recipe lookup with precomputed overclock previews. |

---

## 3. GTNH 2.9.2 Overclock Physics (`overclock.go`)

Exact formulas verified against `gregtech-5.09.54.277.jar` (`gregtech.api.util.OverclockCalculator` and `gregtech.api.enums.HeatingCoilLevel`):

### 3.1 Voltage & Coil Tables
- **Voltage tiers (`ULV`..`MAX`)**: $V_0 = 8$ (`ULV`), $V_1 = 32$ (`LV`), $V_2 = 128$ (`MV`), ..., $V_t = 8 \cdot 4^t$ (`MAX` = $2{,}147{,}483{,}640$ or $8 \cdot 4^{14}$).
- **Heating coil tiers** (`HeatingCoilLevel.getHeat()`): `ordinal * 900 + 1` from `LV` Cupronickel (`1801K`) through `MAX` Eternal (`13501K`), plus EBF energy-hatch tier bonus `+100K * max(0, machineTier - 2)` when `applyEbfTierHeatBonus` is enabled.

### 3.2 `CalculateOverclock(recipe, machine)`
Given recipe `(recipeEUt, baseDurationTicks, recipeHeat, recipeAmperage)` and node `MachineConfig`:
- `maxParallel = max(1, machine.Parallel)`
- `eutModifier = machine.EutDiscount` (default `1.0`)
- `durationModifier = 1.0 / machine.SpeedMultiplier` (default `1.0`)
- `heatSurplus = max(0, effectiveMachineHeat - recipeHeat)`
- `heatDiscountMult = heatDiscount ? 0.95^(heatSurplus / 900) : 1.0`
- `singleParallelEUt = recipeEUt * eutModifier * heatDiscountMult`
- `machineAmps = max(1, machine.Amperage)` (default `1` for singleblock, `2` for standard multiblock)
- `maxAvailableEUt = machineVoltage * machineAmps`
- **Power feasibility & GTNH `ParallelHelper` clamping**:
  - If `recipeEUt > 0 && singleParallelEUt > maxAvailableEUt`, mark node diagnostic `underpowered` (`tiersAbove = -1`, `actualParallel = 1`).
  - Otherwise compute `actualParallel = (singleParallelEUt > 0) ? clamp(floor(maxAvailableEUt / singleParallelEUt), 1, maxParallel) : maxParallel` (matching GTNH `ParallelHelper` so e.g. a 256-parallel Mega EBF on 2A IV smoothly runs 8 parallels instead of failing underpowered).
- `effectiveRecipeEUt = singleParallelEUt * actualParallel`
- `machineEUt = machineVoltage * (amperageOC ? machineAmps : min(machineAmps, actualParallel))`
- **Heat feasibility check**: if `recipeHeat > 0 && effectiveMachineHeat < recipeHeat`, mark node diagnostic `insufficient_heat`.
- **Tier delta (`getTiersAbove`)**:
  $$\text{tiersAbove} = \left\lfloor \log_4\!\left(\frac{\text{round}(\text{machineEUt}\cdot 100)}{\max(3200,\; \text{round}(\text{effectiveRecipeEUt}\cdot 100))}\right) \right\rfloor$$
  (Preserves GTNH's `32 EU/t` LV floor so ULV recipes treat LV as base tier `0`.)
- **Overclock count**:
  - If `ocMode == "none"` or `recipeEUt <= 0`: `overclocks = 0`, `euPerTick = ceil(effectiveRecipeEUt)`, `durationTicks = max(1, ceil(baseDurationTicks * durationModifier))`.
  - Otherwise:
    - `overclocks = max(0, tiersAbove)`
    - When `!amperageOC`: cap by `max(1, log4ceil(machineVoltage/8)) - max(1, log4ceil(recipeEUt/8))`.
    - `perfectHeatOCs = heatOC ? min(overclocks, heatSurplus / 1800) : 0`
    - `regularOCs = overclocks - perfectHeatOCs`
    - `eutInc = 4.0`, `durDec = (ocMode == "perfect") ? 4.0 : 2.0`
    - `euPerTick = ceil(effectiveRecipeEUt * eutInc^overclocks)`
    - `rawTicks = (baseDurationTicks * durationModifier) / (4.0^perfectHeatOCs * durDec^regularOCs)`
    - `durationTicks = max(1, floor(rawTicks))`
    - `subTickBatch = (rawTicks < 1.0 && allowSubTick) ? (1.0 / rawTicks) : 1.0` (continuous throughput multiplier for sub-tick capable multis; `1.0` for standard singleblocks).
- **Effective throughput of 1 machine**:
  $$\text{runsPerSec}_1 = \frac{20.0 \cdot \text{actualParallel} \cdot \text{subTickBatch}}{\text{durationTicks}}$$
- **Required machines, power & batch totals for solved node run quantity $r_i$**:
  - In `rate` mode ($r_i$ = recipe runs per second, converted from `timeUnit`):
    - `exactMachines = r_i / runsPerSec_1`
    - `ceilMachines = ceil(exactMachines - 1e-9)`
    - `activeEuPerTick = exactMachines * euPerTick` (average steady-state power)
    - `peakEuPerTick = ceilMachines * euPerTick` (power needed if all placed machines run concurrently)
    - `ampsNeeded = activeEuPerTick / machineVoltage`
  - In `batch` mode ($r_i$ = total recipe runs for the finite batch):
    - `batchCycles = r_i / (actualParallel * subTickBatch)`
    - `totalTicks = batchCycles * durationTicks` (1-machine wall time; divided by `pinMachines` if pinned)
    - `totalEu = totalTicks * euPerTick`

### 3.3 Built-in GTNH 2.9.2 Machine Presets (`GET /api/v1/flow/presets`)
1. `singleblock` — Standard `4×/2×`, `parallel=1`, `amperage=1`, `allowSubTick=false`.
2. `lcr` — Large Chemical Reactor: `ocMode="perfect"` (`4×/4×`), `parallel=1`, `amperage=2`, `allowSubTick=true`.
3. `ebf` — Electric Blast Furnace: `ocMode="standard"`, `heatOC=true`, `heatDiscount=true`, `applyEbfTierHeatBonus=true`, `amperage=2`.
4. `mebf` — Mega EBF: same coil rules as `ebf` + `parallel=256`, `amperage=2`, `amperageOC=true`, `allowSubTick=true`.
5. `distillation_tower` — Standard `4×/2×`, `amperage=2`, `allowSubTick=true`.
6. `assembly_line` — `ocMode="standard"`, `amperage=2`, `allowSubTick=false`.
7. `gtpp_multi` — Generic GT++ multi template (`ocMode="standard"`, customizable `parallel`, `speedMultiplier`, `eutDiscount`, `amperageOC=true`, `allowSubTick=true`).
8. Era Base Bus presets (`LV`, `MV`, `HV`, `EV`, `IV`, `LuV`, `ZPM`): curated item/fluid registry keys (`minecraft:water` / `fluid:water`, `fluid:oxygen`, `fluid:hydrogen`, `fluid:nitrogen`, `fluid:chlorine`, `fluid:sulfuricacid`, base metal ingots/dusts, etc.) resolved against the active catalog's actual entity IDs.

---

## 4. Linear Flow-Graph Conservation & Simplex Solver (`simplex.go`, `flow.go`)

### 4.1 Decision Variables
- $r_i \ge 0$: run rate of recipe node $i$ (recipe runs per `timeUnit` in `rate` mode; total recipe runs in `batch` mode).
- $u_k \ge 0$: net external input (supply / open-port deficit) of entity $k$.
- $w_k \ge 0$: net excess / voided byproduct of entity $k$.
- $\lambda \ge 0$ (only when `objective == "max_target"`): uniform scale multiplier applied to all targets $T_k$.

### 4.2 Conservation & Optional Constraints
For each entity $k$ referenced by any target, node input, or node output:
$$\sum_{i} (\text{out}_{i,k} - \text{in}_{i,k}) \cdot r_i + u_k - w_k = T_k \quad (\text{or } \lambda T_k \text{ in reverse mode})$$

Where:
- **Expected quantities**: `in_{i,k}` uses the chosen input stack for slot $s$ (`choiceMap[s]` or ranked default from `selection.go`); `consume == "keep"` stacks are excluded from `in_{i,k}` and collected into `catalysts`. Container `returns` are added to `out_{i,k}` (`amount * chance / 10000`).
- **Probabilistic outputs**: `out_{i,k} += amount * chance / 10000`; any port with `0 < chance < 10000` sets `probabilistic: true`.
- **Node capacity constraints**:
  - `pinMachines > 0`: adds equality $r_i = \text{pinMachines} \cdot \text{runsPerSec}_{1,i}$.
  - `maxMachines > 0`: adds inequality $r_i \le \text{maxMachines} \cdot \text{runsPerSec}_{1,i}$.
- **Global constraints**:
  - `maxTotalEu > 0`: adds $\sum_i (\text{euPerRun}_i \cdot r_i) \le \text{maxTotalEu}$ (in rate mode: $\sum_i \text{euPerTick}_i \cdot \text{exactMachines}_i \le \text{maxTotalEu}$).
  - `maxInputs[k]`: adds $u_k \le \text{maxInputs}[k]$.

### 4.3 Objective Weights (Guaranteeing Recycling & Meaningful Solutions)
| Variable | Role | Objective Weight |
| :--- | :--- | :--- |
| $u_k$ where $k$ has a producer node in the graph AND $k \notin \text{baseBus}$ | Forced deficit / bottleneck fallback | Huge penalty $M = 10^6$ (forces internal production & recycling first; if still $> 0$, emits `deficit` diagnostic) |
| $u_k$ where $k \in \text{baseBus}$ or $k$ has no producer node | External raw input / open port | Moderate weight $10.0$ (or `100.0` in `min_raw`) so recycling a byproduct is ALWAYS preferred over importing |
| $w_k$ (surplus byproduct) | Excess output / voidable slack | Tiny weight $10^{-3}$ (prevents infeasibility on Distillation Tower & multi-output recipes while discouraging wasteful over-production) |
| $r_i$ (recipe run rate) | Primary optimization metric | `min_eu`: $\text{euPerTick}_i / \text{runsPerSec}_{1,i}$ (normalized); `min_machines`: $1 / \text{runsPerSec}_{1,i}$; `min_raw`: $10^{-2}$ |
| $\lambda$ (`max_target` mode) | Reverse throughput maximization | Minimize $-\lambda$ (subject to upper bounds `maxTotalEu` / `maxInputs` / `maxMachines` / `pinMachines`) |

### 4.4 Two-Phase Simplex Implementation (`simplex.go`)
- Pure Go `float64` tableau with Phase I artificial variables (to find a basic feasible solution or prove infeasibility cleanly) and Phase II optimization with **Bland's rule** (guarantees zero cycling on degenerate GTNH multi-output chemical systems) and pivot tolerance `1e-9`.
- Complexity: GTNH flow graphs have typically `5..250` nodes and `10..400` entities — solves in **`< 2 ms`** in Go!
- Guardrails: hard limits `maxNodes = 256`, `maxPivotIterations = 10_000` so pathological requests can never stall the server.

### 4.5 Edge Allocation, Cycle Detection & Startup Seeds
Once $r_i, u_k, w_k$ are solved:
1. For each entity $k$, compute producer supplies $P_{i,k} = \text{out}_{i,k} \cdot r_i$ and consumer demands $D_{j,k} = \text{in}_{j,k} \cdot r_j$.
2. Match internal producers to internal consumers first (greedy deterministic order by node ID; self-loops handled explicitly) to emit concrete **Flow Edges** `{ id, fromNodeId, toNodeId, entityId, kind, amount, probabilistic, isCycle }`.
3. Remaining demand comes from `externalInputs` (`source: "base_bus" | "open_port" | "deficit"`). Remaining supply goes to `targets` first, then `byproducts`.
4. Run **Tarjan's Strongly Connected Components (SCC)** on active edges (`amount > 1e-9`):
   - Edges whose endpoints lie in the same SCC (or self-loop) get `isCycle: true`.
   - For each entity $k$ flowing across a cycle edge, report `recycledAmount` alongside `netExternalInput`; if `recycledAmount > 0` and `netExternalInput <= 1e-6`, emit a `startupSeeds` entry (`entityId`, `suggestedSeedAmount` = max single-run input across nodes in the cycle) so the player knows what to prime the loop with.

---

## 5. Progressive Auto-Expansion (`expand.go`)

`POST /api/v1/flow/expand` supports two operations with one clean handler:
1. **Expand from scratch** (`targets`, `baseBus`, `maxVoltageTier`, `maxDepth`, `maxNodes`):
   - Breadth-first expansion starting from `targets`: for each unresolved entity $k \notin \text{baseBus}$, pick the best producer recipe via `selection.go` (respecting `maxVoltageTier`, `preferAdapters`, `excludeCategories`, `overrides`).
   - **Deduplication by `recipeId`**: if two branches pick the same recipe (or an already-placed recipe already produces $k$ as a co-product / byproduct!), **reuse the existing node instead of duplicating it!** This automatically forms the true DAG / cycle graph for Distillation Towers and chemical loops.
   - Immediately runs `Solve()` on the expanded graph and returns `{ graph, solution }` in a single round-trip!
2. **Expand a single open port on an existing graph** (`nodes` already present + `expandEntityId` + optional `recipeId`):
   - Inserts the chosen (or top-ranked) producer node for `expandEntityId` (or returns ranked `candidates` with pre-calculated `OverclockPreview` when `candidatesOnly: true`), re-solves, and returns the updated `{ graph, solution }`.

---

## 6. HTTP API & MCP Integration

### 6.1 HTTP Routes (`server/internal/api/flow.go`, replacing `plan.go`)
- `GET /api/v1/flow/presets?lang=zh_CN` — machine OC presets, heating coil table, era Base Bus presets (hydrated with active catalog entity IDs & localized names).
- `POST /api/v1/flow/expand` — auto-expand target(s) or open port into a flow graph + initial LP solve (also supports `candidatesOnly: true` for clicking an open port in the UI).
- `POST /api/v1/flow/solve` — solve an arbitrary edited `FlowRequest` graph (returns full node stats, flow edges, cycles, raw inputs, catalysts, startup seeds, byproducts, machine summary, energy summary, diagnostics, and hydrated `entities`).
- Remove legacy `/api/v1/plan` route and update `docs/api.md`, `api_test.go`, `web_test.go`.

### 6.2 `neonei-mcp` Upgrade (`server/internal/mcp/`)
- Update `neonei_plan` tool to back onto `POST /api/v1/flow/expand` (with `mode`, `timeUnit`, `targets`/`target`, `maxVoltageTier`, `baseBus`, `objective`, `maxTotalEu`, and optional explicit `nodes`) so AI assistants immediately gain rate/batch planning, overclocking, and chemical loop balancing!
- Keep full MCP expansion (OreDict, Groups, Categories, advanced search) cleanly scoped as follow-up Sub-project B, while ensuring `neonei-mcp` compiles and passes all tests right now with zero breakage.

### 6.3 Temporary Frontend Compatibility During Backend-First Milestone
- Since the user chose **Backend First, NeoFlow Frontend Canvas next**, keep `web/` compiling cleanly with `tsc` + `vitest` + `vite build`:
  - Update `web/src/api/client.ts` & `web/src/api/types.ts` with the new `/api/v1/flow/*` types & client methods.
  - Adapt the existing `PlannerView.tsx` lightly to call `/api/v1/flow/expand` & `/api/v1/flow/solve` (rendering the solved rate/machines/cycles/totals cleanly in the existing table/list shell) until we replace it with the full NeoFlow interactive Grasshopper canvas in the next phase — ensuring the live web app never breaks at any commit!

---

## 7. Verification Strategy & Real GTNH Golden Tests

1. **Unit Tests (`overclock_test.go`)**:
   - Exact assertions matching GTNH 2.9.2 `OverclockCalculator`: ULV 8 EU/t in LV machine (0 OC floor), standard 4×/2× OC, LCR 4×/4× perfect OC, EBF coil +900K (5% EU discount) & +1800K (heat perfect OC upgrade) & HV+ hatch heat bonus, 1-tick clamp + sub-tick throughput, underpowered & insufficient-heat diagnostics.
2. **Unit Tests (`simplex_test.go`)**:
   - 1-in / 6-out Distillation Tower conservation with surplus slack;
   - Coupled A↔B chemical loop with 95% recycling + 5% makeup;
   - Multi-producer competition (`min_eu` vs `min_machines` vs `min_raw`);
   - Reverse `max_target` mode capped by `maxTotalEu` and `maxInputs`;
   - Infeasible conflicting pins & net-negative cycle detection (clean error/diagnostics, zero panic or infinite loop).
3. **Real GTNH 2.9.2 Catalog Integration Tests (`flow_test.go`)**:
   - Run against our live `dcc49ce5/catalog.db` (skipped cleanly if snapshot absent in CI, mandatory locally):
     - **Golden Case 1 — PTFE (`聚四氟乙烯`) 1000 mB/s** in HV/IV LCR with Acid/Chlorine recycling;
     - **Golden Case 2 — Distillation Tower (`蒸馏塔`)** multi-output with shared downstream consumption & excess byproducts;
     - **Golden Case 3 — EBF Titanium / Tungstensteel** with Cupronickel vs Nichrome vs HSS-G coil heat discounts & perfect heat OCs;
     - **Golden Case 4 — Power-capped Reverse Solve (`maxTotalEu = 8192 EU/t` = 4A IV)** computing exact maximum achievable output rate.
4. **Full Regression Suite**:
   - `go vet ./...`, `go test ./...` (including `api`, `plan`, `mcp`, `store`, `compile`), `tsc --noEmit`, `vitest run`, `vite build`.
