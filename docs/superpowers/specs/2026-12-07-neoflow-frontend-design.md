# NeoFlow Studio Frontend Design Specification

Date: 2026-12-07
Branch: `feat/neoflow`
Scope: Replace NeoNEI's temporary list-based `PlannerView` with **NeoFlow Studio** — a dedicated, full-viewport (`100dvh`), Grasshopper-inspired parametric node-flow workbench in authentic Minecraft/GTNH pixel-bevel aesthetics, backed directly by NeoFlow's `/api/v1/flow/{presets,expand,solve}` APIs with zero new npm dependencies.

> Out of scope for this spec: backend LP/overclock changes (already implemented and verified on `feat/neoflow`), `neonei-mcp` full-catalog expansion (Sub-project B), and Angelica TESR exporter passes (Sub-project C).

---

## 1. Visual Language & Approved Layout

Validated against interactive prototype `neoflow_studio_preview.html` (Dark & Classic MC dual themes):

1. **Standalone Full-Viewport Page (`/plan`)**:
   - When `route.name === 'plan'`, `App.tsx` renders `NeoFlowStudio` directly as a dedicated `100dvh × 100vw` studio shell instead of squeezing it inside the 3-column catalog workbench (`SidebarLeft` / `ItemBrowser`).
   - All existing entry points keep working seamlessly: `[P]` hotkey on any item in the catalog, the `NeoFlow` nav tab, and direct URL `/plan?target=<entityId>&lang=<lang>`.
   - Top Studio Bar includes `← 返回图鉴` (navigates cleanly back to `/`), `Ctrl+K` catalog search, theme toggle (Dark / Classic MC), and locale integration.
2. **Authentic NeoNEI Pixel Chrome**:
   - Strictly inherits `web/src/styles/tokens.css` variables (`--panel`, `--paper`, `--dark-paper`, `--bevel-hi`, `--bevel-lo`, `--slot`, `--gold`, `--accent`) across both Classic MC (`#c6c6c6`) and Dark (`#373439`) themes.
   - Sharp `border-radius: 0` everywhere, crisp 2px pixel bevel borders, GTNH voltage badges (`ULV..MAX`), and real catalog item/fluid sprites (`ItemSprite` / `ItemSlot` with animated sprite support and NeoNEI `McTooltip` hover integration).
3. **4-Zone Studio Layout**:
   - **Row 1 — Top Studio Bar (`40px`, single-line `nowrap`)**: `← 返回图鉴` | `NeoFlow Studio` brand pill | multi-project tabs (`+ 新产线`, rename/delete) | `+ 搜索添加目标/节点` | `⧉ 打包/展开 Cluster` | `⊞ 一键整理` | Undo/Redo | JSON 导入/导出 | 主题切换.
   - **Row 2 — Parametric Solver Strip (`36px`)**: `稳态产率 (rate)` / `固定批次 (batch)` segmented toggle | time unit (`t` / `s` / `m`) | optimization objective (`min_eu` / `min_machines` / `min_raw` / `max_target`) + conditional power-cap input (`maxTotalEu` when `max_target` active) | Era Base Bus preset selector (`LV..ZPM`, loaded from `GET /api/v1/flow/presets`) | live right-aligned readout (`Active EU/t`, `Peak EU/t`, `↻ N 化学回流环` or `● LP OPTIMAL`).
   - **Middle Workspace (Flex 1)**:
     - **Infinite Blueprint Canvas** (`flex: 1`): pan (drag empty space / middle mouse), zoom (wheel centered on cursor + `+/-/%` HUD + automatic bounding-box `fitView()`), left-to-right layered graph with left **Base Bus / Open-Port** terminal cards, middle **Compact Pixel Battery Cards**, and right **Target Output** terminal cards; orthogonal hybrid SVG wires (solid item wires, colored fluid pipes, top/bottom bypass rails for long-span wires, animated dashed amber/orange feedback arcs for Tarjan SCC cycles); bottom-left legend strip; bottom-right interactive Minimap.
     - **Right Inspector Drawer (`308px`, collapsible, zero horizontal overflow)**: deep GTNH 2.9.2 overclock & node editor for the selected node, terminal, or Cluster.
   - **Bottom Drawer — Collapsible Industrial Balance Sheet**: 4 tabs:
     1. `原料与采购清单` (raw inputs with interactive shopping-list checkboxes persisted per project, net external amount, `↻` recycled amount column, and `母线直供` / `敞口原料` / `缺口` badges + one-click `标为母线` / `展开` actions)
     2. `机器与分档电流` (grouped `machines` summary + per-tier `energy.byTier` hatch amperage breakdown)
     3. `副产物 / 催化剂` (excess byproducts + non-consumed `consume: "keep"` catalysts)
     4. `启动种子 & 诊断` (`startupSeeds` for closed loops + `underpowered` / `insufficient_heat` / `deficit` / `infeasible_constraints` diagnostics with click-to-focus node)

---

## 2. Architecture & File Layout (`web/src/flow/`)

Zero new npm dependencies (pure React 19 + TypeScript + SVG + CSS). Replacing legacy `web/src/views/planner.ts` and `web/src/views/PlanTreeNode.tsx` keeps the frontend modular at **~47 files** total in `web/src/`:

| Action | File | Responsibility |
| :--- | :--- | :--- |
| Create | `web/src/flow/types.ts` | Frontend studio state models: `FlowProject`, `ClusterDef`, `NodePos`, `CanvasViewport`, `VisualNode`, `VisualEdge`, `ProjectedGraph`, `HistoryEntry`. |
| Create | `web/src/flow/flowStore.ts` | Pure state reducers & `localStorage` persistence (`neonei.flow.v1`): multi-project CRUD, Undo/Redo stack (cap 50), node parameter mutations, Cluster create/toggle/dissolve, shopping-list check state, JSON import/export validation. |
| Create | `web/src/flow/flowLayout.ts` | Pure-function graph projection & layout engine: Cluster projection (aggregates member nodes & hides internal edges while exposing net external ports & internal cycle indicator), Tarjan-aware topological layering (`left terminals -> recipe layers -> right targets`), bypass rail assignment for cross-layer wires, deterministic orthogonal/cycle SVG path generation, and bounding-box `fitView` calculation. |
| Create | `web/src/flow/FlowNodeCard.tsx` | Renders Terminal cards (Base Bus / Open-Port Raw / Target), Compact Pixel Battery Recipe cards (with real `ItemSprite`, GT `VoltageBadge`, inline quick voltage/coil selector, cycle/diagnostic chips, clickable amber open-port pins), and folded Cluster cards (double-click to unfold). |
| Create | `web/src/flow/FlowCanvas.tsx` | Interactive pan/zoom viewport, grid snapping node drag (`8px`), Shift+click multi-select & marquee box selection, SVG wire layer with rate chips & hover highlight, floating zoom HUD, legend, and Minimap (click minimap to pan). |
| Create | `web/src/flow/FlowInspector.tsx` | Right `308px` collapsible drawer: machine preset selector (`singleblock`, `lcr`, `ebf`, `mebf`, `distillation_tower`, `assembly_line`, `gtpp_multi`), voltage tier (`ULV..MAX`), amperage, heating coil ladder (with live effective K & required K indicator), parallel, speed multiplier, EU discount, `pinMachines` / `maxMachines`, OreDict slot `choiceMap` picker, target amount editor, `maxInputs` cap editor, and node actions (`切换配方`, `展开/解散 Cluster`, `移除节点`). |
| Create | `web/src/flow/FlowPortPicker.tsx` | Modal dialog powered by `POST /api/v1/flow/expand` (`candidatesOnly: true`, `candidateLimit: 24`): lists ranked producing recipes with precomputed GTNH `OverclockResult` previews (EU/t, ticks, overclocks, heat status, net yield), plus one-click `标为母线 (Base Bus)` and recipe-switching support. Also supports item/fluid search modal (`api.items`) to add new targets or standalone nodes. |
| Create | `web/src/flow/FlowBalanceDrawer.tsx` | Collapsible bottom Industrial Balance Sheet with 4 keyboard-accessible tabs, shopping-list checkboxes, recycled flow indicators, per-tier energy hatch amperage summary, and click-to-focus diagnostics/startup seeds. |
| Create | `web/src/flow/flow.css` | Dedicated NeoFlow Studio stylesheet strictly using `tokens.css` variables, `border-radius: 0`, pixel bevels, dashed cycle animation, responsive narrow-screen fallback (`<= 960px`), and light/dark contrast overrides. |
| Modify | `web/src/views/PlannerView.tsx` | Thin orchestrator hosting `NeoFlowStudio`: loads `api.flowPresets(lang)`, manages active project & debounced `api.flowSolve` / `api.flowExpand` requests with `AbortController` race cancellation, handles `/plan?target=<id>` query ingestion, keyboard shortcuts (`Ctrl+Z`/`Ctrl+Y`/`Delete`/`F`/`Escape`), and connects Studio Bar + `FlowCanvas` + `FlowInspector` + `FlowBalanceDrawer` + `FlowPortPicker`. |
| Modify | `web/src/App.tsx` | Render `<PlannerView key={catalogId} />` in standalone full-viewport mode when `route.name === 'plan'` (bypassing the 3-column `.workspace` grid while preserving `GlobalSearch`, `SettingsDialog`, `McTooltip`, and theme/catalog context). |
| Modify | `web/src/i18n.ts` | Add concise EN/ZH strings for NeoFlow Studio controls, Cluster actions, Inspector labels, Balance Drawer columns, and keyboard hints. |
| Delete | `web/src/views/planner.ts` | Replaced cleanly by `web/src/flow/flowStore.ts`. |
| Delete | `web/src/views/PlanTreeNode.tsx` | Replaced cleanly by `web/src/flow/FlowNodeCard.tsx` and `web/src/flow/FlowPortPicker.tsx`. |
| Modify | `web/src/w2.test.ts` | Replace legacy planner helper tests with comprehensive NeoFlow Studio unit & SSR tests (store reducers, Undo/Redo, Cluster net-flow projection, layered layout & `fitView`, `PlannerView` SSR render). |

---

## 3. Data Flow & Solver Synchronization

1. **Bootstrap & Presets**:
   - On mount (or locale/catalog change), fetch `GET /api/v1/flow/presets?lang=<lang>` once (cached by browser ETag).
   - Load saved `FlowProject[]` from `localStorage` (`neonei.flow.v1`), scoped/validated against current `catalogId` (if catalog changes, keep project recipes/targets and re-solve cleanly on demand).
   - If URL has `?target=<id>`:
     - If an existing project has that single target and is unmodified, activate it; otherwise create a new tab (or fill the current empty tab) and immediately trigger `POST /api/v1/flow/expand`.
2. **Exact `expand` vs `solve` Boundary**:
   - **Use `POST /api/v1/flow/expand`** ONLY when adding topology:
     - Initial target auto-expansion (`target` + `amount` + `baseBus` + `maxVoltageTier` + `defaultPreset`)
     - Clicking an Open Port (`nodes: currentGraph.nodes`, `expandEntityId`, chosen `recipeId`, `overrides`)
     - Opening the port/recipe picker (`candidatesOnly: true`, `expandEntityId`)
   - **Use `POST /api/v1/flow/solve`** for ALL parametric & editing updates (debounced `120ms` for text/number inputs, immediate for selects/buttons):
     - Changing `mode`, `timeUnit`, `objective`, `maxTotalEu`, `maxInputs`, `baseBus`
     - Editing any node's `machine` (preset, voltageTier, amperage, coilTier, parallel, speedMultiplier, eutDiscount), `pinMachines`, `maxMachines`, `choiceMap`, or `recipeId`
     - Editing target amounts, adding/removing targets, or deleting nodes
   - **OreDict Slot Alternatives (`choiceMap`)**: When a recipe node is selected in `FlowInspector`, fetch `GET /api/v1/recipes/{recipeId}?lang=<lang>` (ETag-cached via `api.recipe`) on demand so multi-choice input slots display all valid OreDict/alternative stacks with localized names & icons; picking an alternative updates `node.choiceMap[slot]` and triggers `api.flowSolve`.
   - Every async request uses an `AbortController` + monotonic `requestSeq` guard so rapid voltage/coil clicking NEVER applies stale responses out of order.
3. **Cluster Projection (Zero Backend Coupling)**:
   - A `ClusterDef` stores `{ id, name, nodeIds, collapsed }`.
   - The underlying `graph.nodes` sent to `/api/v1/flow/solve` ALWAYS remains the full un-folded graph — guaranteeing exact LP conservation and Tarjan SCC detection even inside collapsed Clusters.
   - `projectGraph(graph, solution, clusters)` computes visual nodes and visual edges:
     - When `cluster.collapsed === true`, member nodes are replaced by one `VisualNode` (`kind: 'cluster'`) whose `exactMachines`, `ceilMachines`, `activeEuPerTick`, and `peakEuPerTick` are summed across active members, `inCycle` is true if any internal or boundary edge has `isCycle: true`, internal edges (`from ∈ C && to ∈ C`) are hidden, and external edges entering/leaving `C` are aggregated per entity ID onto the Cluster's external input/output ports.
     - Double-clicking a Cluster card or clicking `展开 Cluster` toggles `collapsed = false` instantly with zero HTTP call.

---

## 4. Layout & Wire Routing Rules (`flowLayout.ts`)

1. **Deterministic Auto-Layering**:
   - Assign columns left-to-right:
     - Column `0`: Left terminal cards (**Base Bus** card grouping `source === 'base_bus'` inputs; **Open Ports / Raw** card grouping `source === 'open_port' | 'deficit'` inputs, each row directly clickable to open `FlowPortPicker`).
     - Columns `1..L`: Recipe & collapsed Cluster nodes ordered by longest-path topological rank on the condensed DAG (Tarjan SCCs collapsed during rank calculation so cycles never break ordering; cycle feedback nodes placed on a lower sub-row beneath the main forward path).
     - Column `L+1`: Right terminal card (**Target Outputs** showing target amounts & achieved scale under `max_target`, plus **Byproducts** summary card when excess outputs exist).
   - Generous column pitch (`360px` center-to-center / `>= 104px` clear gap between `256px` cards) so wire rate labels never collide with card borders.
   - User-dragged coordinates (`project.positions[nodeId]`) override auto-layout coordinates; `⊞ 一键整理` clears `positions` and calls `fitView()`.
2. **SVG Orthogonal + Bypass Wire Routing**:
   - Adjacent-column forward edges (`col(to) === col(from) + 1`): clean 3-segment orthogonal elbow (`M ax,ay H midX V by H bx`).
   - Multi-column skip edges (`col(to) > col(from) + 1`): route along dedicated horizontal top bypass channels (`railY` stacked above column tops) so wires never pass behind intermediate cards.
   - Cycle feedback edges (`edge.isCycle && toX <= fromX`): route along dedicated lower return channels underneath the SCC with dashed animated stroke (`stroke-dasharray: 8 5`) and orange/amber highlight.
   - Hovering a wire or node highlights connected upstream/downstream edges and dims unrelated wires cleanly.
3. **Auto-Fit Viewport (`fitView`)**:
   - Computes exact bounding box across all visible nodes + bypass rails + cycle arcs, fits into `#stage` with padding (`scale ∈ [0.35, 1.05]`), invoked automatically on initial solve, project tab switch, Cluster fold/unfold, and `⊞ 一键整理` / `F` key.

---

## 5. Error Handling, Edge Cases & Accessibility

- **Infeasible / Unbounded / Iteration-Limit States**: Canvas remains fully interactive (never blanks out!), displays top-of-canvas diagnostic banner with error details, highlights conflicting nodes (`conflicting_machine_limits`, `underpowered`, `insufficient_heat`), and lets the user fix pins/caps/coils immediately.
- **Empty State**: When `/plan` opens with no `?target` and no saved projects, displays a clean NeoNEI quick-start card with item/fluid search input + one-click GTNH Era Base Bus selector.
- **Keyboard Shortcuts** (ignored when typing inside inputs/selects):
  - `Ctrl+Z` / `Ctrl+Shift+Z` (or `Ctrl+Y`): Undo / Redo graph edits
  - `F` or `0`: Fit canvas to view
  - `Delete` / `Backspace`: Remove selected recipe node(s)
  - `Escape`: Close picker modal or clear selection
- **Responsive Narrow Viewport (`<= 960px`)**: Right Inspector switches to an on-demand slide-over drawer (`⚙ 检视器` toggle button in Studio Bar) so canvas remains usable on laptops/tablets.

---

## 6. Verification Strategy

1. **Automated Vitest Suite (`web/src/w2.test.ts`)**:
   - `flowStore.ts`: project CRUD, Undo/Redo stack boundaries, node OC & pin/cap edits, Cluster pack/unfold/dissolve, JSON export/import validation.
   - `flowLayout.ts`: DAG + Tarjan SCC layering determinism, Cluster net-input/net-output aggregation & internal-edge hiding, bypass rail & cycle arc path generation, `fitView` math.
   - `PlannerView` SSR render test confirming full-viewport studio shell, controls, and localization in both `zh_CN` and `en_US`.
2. **Build & Type Safety**:
   - `npx.cmd tsc --noEmit` (0 errors), `npx.cmd vitest run` (100% pass), `npm.cmd run build` (clean Vite bundle, zero new deps in `web/package.json`).
3. **Live Browser End-to-End QA against Real GTNH 2.9.2 Catalog (`dcc49ce5`)**:
   - Launch `neonei serve --catalog ... --web-dir web/dist` on an ephemeral port and verify in headless Chromium:
     - `[P]` hotkey navigation from catalog item → standalone `/plan?target=...`
     - PTFE `1000 mB/s` auto-expansion + Tarjan SCC cycle highlight + live voltage tier edit (`solve`) + Open Port `candidatesOnly` recipe modal + Cluster fold/unfold
     - EBF Titanium (`r_d77fe5487d91a6c8`) Nichrome vs HSS-G coil switch + `max_target` `8192 EU/t` (`8.29/s`) reverse solve
     - Dark & Classic MC dual theme check, zero Inspector horizontal scrollbar, zero console/network errors.
