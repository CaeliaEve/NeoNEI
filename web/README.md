# NeoNEI web

Use Node 20.19+ or 22.12+. From `web/`, run `npm install` and `npm run dev` with `neonei serve` running on `127.0.0.1:3002`. Vite proxies both the catalog API and the atlas URLs. Set `VITE_API_BASE` to an absolute origin when hosting the API separately.

Run `npm run typecheck`, `npm run test`, and `npm run build` before publishing. To serve the build with NeoNEI, pass `--web-dir web/dist` from the repository root, or let the server discover it.

Creative Inventory tabs above the center workbench link to recipe categories, ore dictionary, NEI groups, domain index, and production planner, while the left bookmark rail anchors the NeoNEI home link and bottom **NEI Options** trigger. On narrow screens, **Menu** opens navigation and bookmarks, and **Items** opens the item browser. **Settings** (`,`) controls theme, catalog language, texture animations, recipe columns, browser wheel direction, bottom status-bar auto-hide, and bookmark JSON export/import.

The planner accepts item and fluid targets, supports recipe and base material choices, and exports the request and result as JSON. Multiblock records show a bill of materials and load the interactive 3D preview only when the catalog includes a complete block layout.

Texture frames play outside React. Individual icons share a clock and keep their CSS glint mask aligned with the current frame. The item browser batches icon pixels on one canvas while keeping its links, tooltips, and keyboard controls in the DOM. If the canvas is unavailable, the browser uses individual icons. Turning off texture animations in Settings freezes texture frames and the glint sweep.
