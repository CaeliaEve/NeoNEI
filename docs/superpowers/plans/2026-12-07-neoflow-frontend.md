# NeoFlow Studio Frontend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` (recommended) or `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver **NeoFlow Studio** on branch `feat/neoflow` — a standalone, full-viewport (`100dvh`), Grasshopper-inspired parametric node-flow workbench in NeoNEI's authentic Minecraft/GTNH pixel-bevel aesthetic (Dark + Classic MC dual themes, zero new npm dependencies), backed by `/api/v1/flow/{presets,expand,solve}` and `GET /api/v1/recipes/{id}`.

**Architecture:**
- Pure data & projection layer (`web/src/flow/types.ts`, `flowStore.ts`, `flowLayout.ts`) strictly separated from React UI so multi-project storage, Undo/Redo, Cluster net-flow projection, Tarjan-aware DAG layering, bypass/cycle SVG wire routing, and `fitView` bounding-box math are 100% unit-testable in Vitest.
- Interactive pure-React + SVG canvas (`FlowCanvas.tsx`, `FlowNodeCard.tsx`) with pan/zoom, `8px` grid-snapped node dragging, Shift-click / marquee multi-select, animated dashed Tarjan SCC feedback arcs, and interactive Minimap.
- Deep GTNH 2.9.2 inspector (`FlowInspector.tsx`), `candidatesOnly` ranked port/recipe picker & item search modal (`FlowPortPicker.tsx`), and collapsible 4-tab Industrial Balance Sheet (`FlowBalanceDrawer.tsx`).
- Standalone `100dvh` page shell in `App.tsx` when `route.name === 'plan'` with top Studio Bar (`← 返回图鉴`, project tabs, Era Base Bus selector, `rate`/`batch`, `min_eu`/`min_machines`/`min_raw`/`max_target`, Undo/Redo, JSON import/export, theme toggle), retiring legacy `planner.ts` & `PlanTreeNode.tsx`.

**Tech Stack:** React 19, TypeScript 5.9, Vite 7, Vitest 4, pure CSS using `web/src/styles/tokens.css` (zero new npm packages).

**Design Spec:** `docs/superpowers/specs/2026-12-07-neoflow-frontend-design.md`

---

## File Map

| Action | Path | Responsibility |
| :--- | :--- | :--- |
| Create | `web/src/flow/types.ts` | Studio data types (`FlowProject`, `ClusterDef`, `NodePos`, `CanvasViewport`, `VisualNode`, `VisualEdge`, `ProjectedGraph`, `StudioStorage`). |
| Create | `web/src/flow/flowStore.ts` | Pure state reducers, `localStorage` persistence (`neonei.flow.v1`), multi-project CRUD, Undo/Redo (cap 50), node OC/pin/cap/choiceMap mutations, Cluster create/toggle/dissolve, shopping-list check state, JSON import/export validation. |
| Create | `web/src/flow/flowLayout.ts` | Cluster net-flow projection (hiding internal edges, aggregating machines/EU/external ports & cycle flag), Tarjan SCC condensed DAG layering (`col 0` Base Bus / Open Ports → `1..L` recipe/cluster layers → `L+1` Targets / Byproducts), bypass rail & cycle return arc SVG path generator, `fitView` bounding-box solver. |
| Create | `web/src/flow/flow.css` | Authentic NeoNEI pixel-bevel styles (`border-radius: 0`), blueprint grid, dual-theme Classic MC & Dark variables, zero inspector horizontal overflow, cycle dash animation, narrow-screen fallback (`<= 960px`). |
| Create | `web/src/flow/FlowNodeCard.tsx` | Renders Terminal cards (Base Bus, Open Ports with clickable `+` expansion, Target Output, Byproducts), Compact Pixel Battery Recipe cards (real `ItemSprite`, `VoltageBadge`, inline quick voltage/coil controls, exact/ceil machines, active EU/t, cycle & diagnostic chips), and folded Cluster cards (double-click to unfold). |
| Create | `web/src/flow/FlowCanvas.tsx` | Infinite blueprint pan/zoom viewport, `8px` snap node dragging, Shift+click & marquee box selection, SVG wire layer with flow-rate pills & hover highlight, zoom HUD, legend strip, interactive Minimap. |
| Create | `web/src/flow/FlowInspector.tsx` | Right `308px` collapsible GTNH 2.9.2 inspector: machine preset, voltage tier, amperage, coil ladder (with live effective K vs required K), parallel, speed/EU multipliers, pin/max machines, on-demand `api.recipe()` OreDict `choiceMap` selector, target amount & `maxInputs` editor, Cluster & node actions. |
| Create | `web/src/flow/FlowPortPicker.tsx` | Open-port / recipe-switch modal backed by `api.flowExpand({ expandEntityId, candidatesOnly: true })` showing ranked producers with precomputed OC previews + one-click `标为母线`, plus catalog item/fluid search modal (`api.items`) for adding targets/nodes. |
| Create | `web/src/flow/FlowBalanceDrawer.tsx` | Collapsible bottom 4-tab Industrial Balance Sheet (raw inputs shopping list + recycled flow + one-click base-bus/expand actions; machines & per-tier hatch amperage; byproducts & catalysts; startup seeds & click-to-focus diagnostics). |
| Modify | `web/src/views/PlannerView.tsx` | Full `NeoFlowStudio` orchestrator: loads `api.flowPresets(lang)`, manages projects + Undo/Redo + debounced `api.flowSolve` / `api.flowExpand` with `AbortController` + monotonic `requestSeq`, handles `/plan?target=` ingestion & keyboard shortcuts (`Ctrl+Z`/`Ctrl+Y`/`Delete`/`F`/`Escape`). |
| Modify | `web/src/App.tsx` | Render `<PlannerView key={catalogId} dark={dark} setDark={setDark} />` in standalone full-viewport mode when `route.name === 'plan'` while keeping `GlobalSearch`, `SettingsDialog`, `McTooltip`. |
| Modify | `web/src/main.tsx` | Import `./flow/flow.css`. |
| Modify | `web/src/i18n.ts` | Add concise EN/ZH translations for all NeoFlow Studio controls, inspector fields, Cluster labels, balance sheet columns, and shortcuts. |
| Delete | `web/src/views/planner.ts` | Replaced by `web/src/flow/flowStore.ts`. |
| Delete | `web/src/views/PlanTreeNode.tsx` | Replaced by `web/src/flow/FlowNodeCard.tsx` & `FlowPortPicker.tsx`. |
| Modify | `web/src/w2.test.ts` | Update planner tests to thoroughly cover `flowStore`, `flowLayout`, Cluster projection, `fitView`, and `PlannerView` SSR rendering. |

---

## Stage F1: Pure Data Store, Layout Engine & Styles

- [ ] **Task 1.1: Create `web/src/flow/types.ts`**
  Define `NodePos`, `ClusterDef`, `FlowProject` (id, name, graph `FlowRequest`, expandPrefs `{ maxDepth, maxNodes, maxVoltageTier, defaultPreset, defaultCoil, excludeCategories, preferAdapters, overrides }`, clusters, positions, checkedRaw, updatedAt), `StudioState` (projects, activeId, past/future history per active project), `VisualPort`, `VisualNode` (`kind: 'bus' | 'open_raw' | 'recipe' | 'cluster' | 'target' | 'byproduct'`), `VisualEdge`, `ProjectedGraph`, and `CanvasViewport`.

- [ ] **Task 1.2: Create `web/src/flow/flowStore.ts`**
  Implement pure immutable helpers + `localStorage` persistence (`neonei.flow.v1`):
  - `createEmptyProject(name, lang)` / `loadStudioProjects()` / `saveStudioProjects()`
  - `pushHistory(past, snapshot)` (cap 50), `undoProject()`, `redoProject()`
  - `updateNodeMachine(graph, nodeId, patch)`, `updateNodeLimits(graph, nodeId, patch)`, `setNodeChoice(graph, nodeId, slot, key)`, `replaceNodeRecipe(graph, nodeId, recipeId, defaultPreset)`, `removeNodes(graph, clusters, nodeIds)`
  - `toggleBaseBusEntity(graph, entityId)`, `applyBaseBusPreset(graph, entityIds)`, `upsertTarget(graph, entityId, amount)`, `removeTarget(graph, entityId)`, `setInputCap(graph, entityId, cap | null)`
  - `createCluster(clusters, nodeIds, name)`, `toggleClusterCollapsed(clusters, clusterId)`, `dissolveCluster(clusters, clusterId)`
  - `exportProjectJson(project, solution)` & `parseImportedProject(raw)` (strict validation returning `FlowProject | null`).

- [ ] **Task 1.3: Create `web/src/flow/flowLayout.ts`**
  Implement pure graph projection, auto-layering, wire routing, and `fitView`:
  - `projectGraph(graph, solution, clusters, positions)`:
    - Filters collapsed clusters (members present in `solution.nodes`), builds one composite `VisualNode` (`kind: 'cluster'`) aggregating `exactMachines`, `ceilMachines`, `activeEuPerTick`, `peakEuPerTick`, `inCycle`, hiding internal edges (`from ∈ C && to ∈ C`), and aggregating net external inputs/outputs per entity ID.
    - Builds left terminal cards (`bus` for `source === 'base_bus'`, `open_raw` for `source === 'open_port' | 'deficit'`), middle `recipe` / `cluster` cards, and right terminal cards (`target` + optional `byproduct`).
    - Runs Tarjan SCC on active visual recipe/cluster edges to condense cycles before computing longest-path topological column ranks (`1..L`), placing cycle-only recovery nodes cleanly on a lower sub-row beneath the primary path.
    - Column pitch `364px`, vertical spacing `40px` + card height estimate; respects user `positions[id]` overrides.
    - Computes deterministic SVG paths (`buildWirePath(edge, fromPt, toPt, railIndex)`): 3-segment orthogonal elbow for adjacent columns, top bypass rail (`railY`) for skip-column wires (`col(to) > col(from) + 1`), and bottom dashed return arc for cycle feedback edges (`isCycle && toX <= fromX`).
  - `computeFitViewport(nodes, edges, stageW, stageH)`: computes bounding box including bypass rails & cycle arcs and returns `{ panX, panY, scale }` clamped to `[0.35, 1.05]`.

- [ ] **Task 1.4: Create `web/src/flow/flow.css`**
  Implement NeoNEI pixel-bevel studio stylesheet matching `neoflow_studio_preview.html` (Dark & Classic MC dual theme variables from `tokens.css`, `border-radius: 0`, `40px` single-line Studio Bar, `36px` Parametric Bar, `308px` zero-overflow Right Inspector, collapsible Bottom Balance Drawer, dashed cycle animation, responsive `<= 960px` slide-over inspector).

- [ ] **Task 1.5: Verify Stage F1**
  Run `npx.cmd tsc --noEmit` in `web/` and commit Stage F1.

---

## Stage F2: Interactive Blueprint Canvas & Node Battery Cards

- [ ] **Task 2.1: Create `web/src/flow/FlowNodeCard.tsx`**
  Render each `VisualNode` with authentic MC/NEI visuals:
  - Real `ItemSprite` (20px/24px) for primary item/fluid + port items, `VoltageBadge` for GT voltage tier, `McText` for localized names, hover `setSlot` tooltip integration where helpful.
  - Recipe cards: machine category & preset subtitle, `exactMachines (ceilMachines)` + `activeEuPerTick EU/t`, left input ports (amber clickable `.open-port` rows trigger `onOpenPort(entityId)`), right output ports, quick inline voltage tier select (`ULV..MAX`), EBF coil quick select (when `preset === 'ebf' || preset === 'mebf'`), `↻` cycle chip, and diagnostic warning chip (`underpowered` / `insufficient_heat`).
  - Cluster cards: diagonal blueprint bevel border, aggregated machines & EU/t, member count subtitle, double-click to unfold.
  - Terminal cards: Base Bus, Open-Port Raw (each row clickable to expand or mark base), Target Output (shows achieved scale when `max_target` active), and Byproducts.

- [ ] **Task 2.2: Create `web/src/flow/FlowCanvas.tsx`**
  Render the infinite interactive canvas:
  - Mouse pan on empty canvas / middle-click; wheel zoom anchored toward cursor; `8px` grid-snapped dragging of selected node(s); Shift+click multi-select and Shift+drag (or empty-drag with selection toggle) marquee box selection.
  - Live port coordinate measurement (or deterministic port offset calculation synced with card layout) feeding the SVG wire layer: solid item wires, colored fluid pipes, top bypass rails, animated dashed orange cycle arcs, rate pills, and hover connected-path highlighting.
  - Floating top-left zoom HUD (`+`, `-`, `%` / `fitView`), bottom-left legend strip, and bottom-right interactive Minimap (click to center viewport).

- [ ] **Task 2.3: Verify Stage F2**
  Run `npx.cmd tsc --noEmit` in `web/` and commit Stage F2.

---

## Stage F3: Right Inspector, Open-Port / Search Picker & Bottom Balance Sheet

- [ ] **Task 3.1: Create `web/src/flow/FlowInspector.tsx`**
  Render the `308px` right drawer (`overflow-x: hidden`, `min-width: 0` on all grid fields):
  - When a **recipe node** is selected: machine preset dropdown (from `presets.machines`), voltage tier (`ULV..MAX`), amperage, heating coil dropdown (from `presets.coils`, showing live effective K & required K status when `recipeHeat > 0` or EBF/Mega EBF), parallel, speed multiplier, EU discount, `pinMachines`, `maxMachines`, real-time solved metrics (`exact/ceil`, `ticks`, `subTickBatch`, `active/peak EU/t`, `ampsNeeded`), on-demand `api.recipe(node.recipeId, lang)` OreDict `choiceMap` selectors for multi-choice input slots, and actions (`切换配方`, `移除节点`).
  - When **multiple recipe nodes** are selected: quick `⧉ 打包为 Cluster` action with cluster name input + bulk voltage tier setter + bulk delete.
  - When a **Cluster** is selected: cluster name input, member summary list, `展开 Cluster`, `解散 Cluster`.
  - When a **Terminal** (`target` / `bus` / `open_raw`) is selected: target amount editor & remove target, `maxInputs` supply cap editor, or one-click open-port expand / toggle Base Bus.

- [ ] **Task 3.2: Create `web/src/flow/FlowPortPicker.tsx`**
  Two clean modal modes using native `<dialog>` (matching NeoNEI's `GlobalSearch` / `SettingsDialog` pattern):
  - **Port / Recipe Candidate Picker**: calls `api.flowExpand({ expandEntityId, candidatesOnly: true, candidateLimit: 24, maxVoltageTier, defaultPreset, defaultCoil, lang })`, displays ranked `CandidateRecipe` cards with `ItemSprite` inputs/outputs, GT `VoltageBadge`, precomputed `OverclockResult` (`euPerTick`, `durationTicks`, `overclocks`, `underpowered`/`insufficientHeat`), net yield, `+ 加入画布` / `切换为此配方` button, and `⏚ 标为母线 (Base Bus)` button.
  - **Catalog Item/Fluid Search Picker**: debounced `api.items({ q, mod, lang, sort: 'relevance', limit: 20 })` to add a new target or expand a new material into the active project.

- [ ] **Task 3.3: Create `web/src/flow/FlowBalanceDrawer.tsx`**
  Collapsible bottom drawer with 4 keyboard-navigable tabs (`rawInputs`, `machines`, `byproducts`, `diagnostics`):
  - `rawInputs`: shopping-list checkboxes (persisted in `project.checkedRaw`), item/fluid `ItemSlot`, net external amount, `↻` recycled column, source tag (`母线直供` / `敞口原料` / `缺口`), and inline `展开` / `母线` toggle buttons.
  - `machines`: grouped `MachineSummary` table + compact per-tier `energy.byTier` hatch amperage chips (`IV: 1.24A`, `HV: 0.5A`).
  - `byproducts`: excess byproducts + non-consumed `catalysts` in clearly labeled rows.
  - `diagnostics`: `startupSeeds` table + solver `diagnostics` list where clicking a diagnostic with `nodeId` selects & pans to that node on the canvas.

- [ ] **Task 3.4: Verify Stage F3**
  Run `npx.cmd tsc --noEmit` in `web/` and commit Stage F3.

---

## Stage F4: Studio Wiring, Standalone Route, Tests & Live GTNH Browser QA

- [ ] **Task 4.1: Upgrade `web/src/views/PlannerView.tsx`, `App.tsx`, `main.tsx`, `i18n.ts` and remove legacy `planner.ts` & `PlanTreeNode.tsx`**
  - In `App.tsx`: when `route.name === 'plan'`, render `<PlannerView key={catalogId} dark={dark} setDark={setDark} />` directly (full `100dvh` standalone page without `.workspace` 3-column shell) alongside `GlobalSearch`, `SettingsDialog`, `McTooltip`.
  - In `main.tsx`: import `./flow/flow.css`.
  - In `PlannerView.tsx`: assemble full `NeoFlowStudio` (Top Studio Bar, Parametric Bar with `maxTotalEu` input when `max_target` active, `FlowCanvas`, `FlowInspector`, `FlowBalanceDrawer`, `FlowPortPicker`), wire debounced `api.flowSolve` & `api.flowExpand` with `AbortController` + `requestSeq`, `/plan?target=<id>` auto-expand, keyboard shortcuts, and JSON export/import.
  - Update `web/src/i18n.ts` with all EN/ZH NeoFlow Studio strings.
  - Delete `web/src/views/planner.ts` and `web/src/views/PlanTreeNode.tsx`.

- [ ] **Task 4.2: Comprehensive Vitest Unit & SSR Tests in `web/src/w2.test.ts`**
  - Test `flowStore` reducers: multi-project CRUD, Undo/Redo cap & state restoration, node OC/limit/choiceMap edits, Cluster pack/toggle/dissolve, JSON export & import validation (accept valid, reject malformed).
  - Test `flowLayout`: Tarjan SCC condensed layering on cyclic graph, Cluster projection aggregating machines/EU and hiding internal edges while exposing net external ports & internal cycle flag, bypass rail & cycle feedback SVG paths, `computeFitViewport`.
  - Test `PlannerView` SSR render in both `zh_CN` and `en_US` verifying standalone studio shell, mode/objective controls, and zero crashes.

- [ ] **Task 4.3: Full Build, Automated Tests & Real GTNH 2.9.2 (`dcc49ce5`) Live Browser QA**
  - Run `npx.cmd tsc --noEmit`, `npx.cmd vitest run`, `npm.cmd run build` in `web/`, and `CGO_ENABLED=0 go test ./...` in `server/`.
  - Launch ephemeral `neonei` binary serving `dcc49ce5` + freshly built `web/dist`, run headless Chromium visual & functional QA (`1440×900`):
    - Navigate via `[P]` / `/plan?target=f_25dbb3a7b030682c` (PTFE), verify full-viewport studio, real sprites, cycle highlight, live voltage tweak (`solve`), Open Port `candidatesOnly` modal, Cluster fold/unfold, Balance Drawer shopping-list check, Dark & Classic MC dual theme, zero Inspector horizontal scrollbar, zero console/network errors.
  - Commit Stage F4 and push `feat/neoflow`!
