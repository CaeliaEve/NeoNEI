# NeoNEI REST API v1

The default base URL is `http://127.0.0.1:3002`. All routes are read-only. Use the `id` returned by a list endpoint for detail requests and recipe lookup. URL-encode each path parameter and query value.

`neonei serve --reload-interval 2s` polls `current.json` for new snapshots (`0` disables polling). It verifies each replacement before serving it, keeps in-flight requests on their original snapshot, and continues serving the previous snapshot if verification fails. Check `/api/v1/health` or the `ETag` to identify the snapshot serving a request. Recompile existing snapshots from their original v1 dumps when upgrading to the animation and visibility schema.

`neonei serve --web-dir <dist-dir>` hosts a built frontend on the same origin as the API. The directory must contain `index.html` or startup fails. With the flag omitted, the server tries `web/dist` under the working directory, then `../web/dist` relative to the executable, and serves only the catalog API if neither contains `index.html`. Set `--web-dir=none` or `--web-dir=` to disable hosting. API and atlas routes are unchanged; missing frontend routes without a file extension load `index.html`, while missing files such as `/missing.js` return `404`.

| GET route | Query parameters | Response |
| --- | --- | --- |
| `/api/v1/health` | — | `{status: "ok", catalogId}` |
| `/api/v1/meta` | — | Catalog ID, environment, default and available locales, mod counts, catalog counts, and diagnostic count |
| `/api/v1/items` | `q`, `lang`, `kind`, `mod`, `ore`, `exclude`, `group`, `sort`, `page`, `limit` | `{total, page, limit, items}` |
| `/api/v1/items/{id}` | `lang` | Item or fluid detail, including `recipeSummary: {produceCount, useCount}`, locale, tooltip, ores, linked domains, and icon coordinates when available |
| `/api/v1/items/{id}/recipes` | `direction`, `category`, `adapter`, `voltageTier`, `minVoltageTier`, `maxVoltageTier`, `circuit`, `special`, `lang`, `page`, `limit` | `{categories, total, page, limit, recipes, entities}` |
| `/api/v1/recipes/{id}` | `lang` | Recipe detail with its category and referenced entities |
| `/api/v1/categories` | `lang` | `{categories}` |
| `/api/v1/categories/{id}/recipes` | `adapter`, `voltageTier`, `minVoltageTier`, `maxVoltageTier`, `circuit`, `special`, `lang`, `page`, `limit` | `{category, total, page, limit, recipes, entities}` |
| `/api/v1/search` | `q` (required), `lang`, `limit` | `{query, limit, items: {total, items}, fluids: {total, items}, categories: {total, categories}, domains: {total, records}}` |
| `/api/v1/ores` | `q`, `page`, `limit` | `{page, limit, total, ores: [{ore, count}]}` |
| `/api/v1/ores/{ore}` | `lang`, `page`, `limit` | `{ore, page, limit, total, items}` |
| `/api/v1/groups` | `q`, `lang`, `page`, `limit` | `{page, limit, total, groups: [{key, order, memberCount, representative}]}` |
| `/api/v1/groups/{groupKey}` | `lang`, `page`, `limit` | `{group, page, limit, total, items}` |
| `/api/v1/domains` | — | `{"domains": [{"domain": "gt_materials", "count": 123}]}`; one entry per populated domain, ordered by `domain ASC` |
| `/api/v1/domains/{domain}` | `q`, `item`, `lang`, `page`, `limit` | `{domain, total, page, limit, records}` |
| `/api/v1/domains/{domain}/{id}` | `lang` | Domain record with `data`, `linkedItems`, and `entities` |
| `/assets/atlases/{file}` | — | PNG atlas. Filename must be `atlas-` followed by at least three digits and `.png`, for example `atlas-000.png`. |

- `lang` is a locale such as `en_US` or `zh_CN`. Localized fields fall back to the catalog default, then another available translation, then a name from the dump, registry name, or ID. Domain summaries (also returned in item detail and global search) contain `domain`, `id`, `name`, `plainName` (without Minecraft formatting codes in localized names), `locale`, `tooltip`, and `searchText`. With no translation, both names equal the original dump name, `locale` is `""`, and `tooltip` is `[]`. The domain `data` payload comes from the data export.
- Item counts, browsing, search, and ore member lists omit hidden items. Hidden items still resolve in recipe and domain references and open by ID.
- Items, fluids, and categories can include `iconAnim: {frames: [[x, y], ...], frameTimesMs: [...]}`. All frames use `iconAtlas`, and `iconX` and `iconY` give the static tile. Items with an enchantment glint include `hasEffect: true`.
- Item `q` matches names (including Chinese and pinyin), registry keys, and ore names. `kind` is `all` (default), `item`, or `fluid`; `mod` and `group` are exact filters.
- `ore=ingotSteel` matches the exact, case-sensitive ore dictionary name. With `*`, the pattern is case-insensitive: `ore=ingot*` matches an ore name starting with `ingot`, `ore=*steel*` matches one containing `steel`, and `ore=*` matches any item with at least one ore entry. `%`, `_`, and `\` are literal characters. The `/api/v1/ores/{ore}` route still takes an exact name.
- On `/api/v1/items`, repeat `exclude` or separate terms with commas or whitespace (`exclude=tiny,dust&exclude=crushed`). You can also put exclusions in `q`: `steel -tiny -dust` searches for `steel` and excludes `tiny` and `dust`. An inline exclusion must start a whitespace-delimited token with `-` immediately followed by a letter, digit, or CJK character; `anti-matter` and `t-shirt` are positive search text. Terms match literal substrings, ignoring case, in the registry name or any translation’s plain name, pinyin, or pinyin initials. Exclusions also work without positive text (`q=-crushed`) and apply before counting and paging. Both forms together allow up to 8 distinct terms, each up to 64 runes. Exceeding either limit returns `400 invalid_query`.
- Item `sort` accepts `relevance`, `nei`, or empty (automatic). Searches default to `relevance`: exact display names, exact pinyin or initials, name/pinyin prefixes, then other matches; ties use shorter names, items before fluids, NEI order, then ID. `sort=nei` uses items before fluids, NEI order, then ID. Without positive search text, all sort choices use NEI order. Other values return `400 invalid_query`.
- Item `recipeSummary` counts distinct recipes that produce or use the entity, across all categories and adapters. Returned containers count as produced items; repeated slots/choices do not inflate counts. A recipe can count once in each direction. Items with no recipes have two zero counts.
- Recipe `direction` is `produce`, `use`, or empty for both. `category` filters item recipes by category ID. `adapter` is an exact, case-sensitive ID (for example `gt5u`, `tc4`, `witchery`, or `generic_nei`); empty means all, unknown IDs yield no matches, and whitespace is invalid.
- Both recipe list routes take exact `voltageTier` and inclusive `minVoltageTier` and `maxVoltageTier` filters. The ordered, case-sensitive GregTech tiers are `ULV`, `LV`, `MV`, `HV`, `EV`, `IV`, `LuV`, `ZPM`, `UV`, `UHV`, `UEV`, `UIV`, `UMV`, `UXV`, `MAX`. Empty tier parameters add no constraint. If an exact tier is also given, it must be in the range to match. Any tier filter excludes recipes with no voltage tier. Invalid tier names or a reversed range return `400 invalid_query`.
- `circuit` matches the numeric `properties.circuit` value exactly and must be an integer from `0` to `255` when supplied. `special` accepts one of the values below; empty means all. Invalid values return `400 invalid_query`. All recipe filters combine with AND.
- Item recipe category counts include all filters except `category`. Results contain each recipe once even when it both produces and uses the item. Category recipe responses contain the localized `category` (whose `recipeCount` is the unfiltered category count), filtered `total`, and recipes ordered by export order then recipe ID. Unknown categories return `404 not_found`; known empty categories return an empty list. `entities` maps recipe and catalyst references to localized item or fluid summaries. An unresolved raw item key may fall back by stripping its NBT hash, by wildcard meta `32767`, or to the only meta registered for that item. When resolved, the summary gives the real catalog `id`.
- Domain `q` matches a substring of the name, ID, search text, or any translation’s plain name, pinyin, initials, or tooltip. For example, `电力高炉`, `dianligaolu`, `dlgl`, `Electric Blast Furnace`, and `1000` can all find the same structure. Matching ignores ASCII case and treats `%` and `_` literally. `lang` chooses the displayed translation, and `item` filters by a linked entity ID. `/api/v1/domains` returns `{"domains": []}` when there are no domain records.
- Global search uses the same positive text matching for items and fluids. Categories match ID, plain name, pinyin, and initials; domain matches span all domains. Each group reports its own `total` and returns up to `limit` results. The default is `8` per group, with a range of `1..25`; a missing or blank `q` returns `400 invalid_query`.
- Ore names sort ascending and match `q` by a case-insensitive substring. NEI groups sort by export order then key; `q` matches the group key or the representative’s localized plain name, pinyin, or initials. A representative is an item summary or `null`. Both detail routes page members by NEI order then item ID. An ore with no catalog members or an unknown group returns `404 not_found`; a known empty group returns an empty `items` array.
- `page` defaults to `1` and must be a positive integer. The default `limit` is `60` for items, ores, and groups (range `1..200`), `20` for recipes (range `1..100`), and `40` for domain records (range `1..100`). `total` counts matches before pagination.

| Recipe `special` | Matches when |
| --- | --- |
| `cleanroom` | `properties.cleanroom` is true or `properties.specialValue` is `-200`. |
| `low_gravity` | `properties.low_gravity` is true or `properties.specialValue` is `-100`. |
| `coil` | `properties.coil_heat` is greater than zero. |
| `fusion` | `properties.fusion_threshold` is greater than zero. |
| `fake` | `properties.fake` is true or `1`. |
| `real` | `properties.fake` is absent, null, false, or `0`. |

| GTNH domain | Record and item links |
| --- | --- |
| `cropsnh_crops` | One record per registered crop, linked to seeds, drops, soils and required underblocks. `data` includes biome tags, light bounds when configured, growth requirements, deterministic parent groups and mutation pools. |
| `mobs_drops` | One record per MobsInfo mob key. The record links drops and includes base health, armor, drop amounts per successful roll, Looting and player restrictions, and special conditions. |
| `gt_small_ores` | GregTech small ore records, with links to associated item forms. |
| `tconstruct_materials` | Tinkers' Construct tool materials, with links to associated items. |
| `structures` | Multiblock structures, including StructureLib records with IDs such as `sl:some.mod.TileClass`. |
| `gt_underground_fluids` | One record per configured GregTech dimension. Each entry links its underground fluids and includes configured yields, selection weights and depletion rates. Use `item=<fluid-id>` to find all linked dimensions. |

The new domains use the same locale and pinyin search support as other domains. Their linked items expose the records in `GET /api/v1/items/{id}` under `domains[]`.

Structure detail `data` may include `controllerFacing` (controller orientation), `maxTier` (highest tier), `channels` (entries with `name`, `min`, and `max`), and `variants`. Each variant has `tier`, `dimensions`, `totalBlocks`, `controllerPos`, `blockCounts`, and `voxels`. All variants use the same top-level `palette` and `models` as the base layout. Resolved model quads have `a: [atlas, x, y]` for their texture. Animated quads also provide `af: [[x, y], ...]` on that atlas and `at: [...]` with the matching frame times in milliseconds.

In the drop and underground fluid payloads, integer drop and fluid chances use basis points (`10000` is 100%). MobsInfo modifiers can change the effective chance; GregTech fluid chances are normalized from the configured weights.

The Space Pump and Gas Siphon appear as separate `gt5u` recipe lookups. They include the cached fluid yield and extraction selectors. They are marked `properties.fake` because the NEI displays do not describe a complete machine recipe.

Witchery recipes use `adapter: "witchery"` and set `properties.type` to `oven`, `distillery`, `spinning_wheel`, `kettle`, or `cauldron`. Depending on the machine, properties include altar power, a familiar type or ritual key, a kettle color, and jar and secondary output details. The oven uses its base fume chance; funnels can increase it in game.

## `POST /api/v1/plan`

Send one JSON object up to 64 KiB. The required `target` is a catalog item or fluid ID; an unknown target returns `404 not_found`. For example:

```json
{
  "target": "i_9bbfd975103c8514",
  "amount": 64,
  "lang": "zh_CN",
  "maxDepth": 6,
  "maxNodes": 500,
  "maxVoltageTier": "HV",
  "preferAdapters": ["gt5u", "vanilla_crafting"],
  "excludeCategories": [],
  "baseItems": [],
  "overrides": {}
}
```

- `amount` defaults to `1` when omitted or zero. Other values must be positive and at most `1e9`. `maxDepth` defaults to `6` (range `1..12`, with the root at depth 0); `maxNodes` defaults to `500` (range `1..2000`). `maxVoltageTier` is optional and uses the same tier names as `voltageTier`. Recipes without a tier are eligible under a voltage cap.
- `excludeCategories` and `baseItems` are lists of IDs. A base item is treated as a supplied ingredient. `overrides` maps entity IDs to recipe IDs and bypasses adapter, category, and voltage filters for those entities. An override must produce its entity with positive net yield when used. Invalid fields, values, or overrides return `400 invalid_query`.
- Recipes that produce a positive net yield are ranked by real before fake (`properties.fake: true`), non-recycling category, adapter preference, deterministic before probabilistic output, lower voltage, and export order. Ties favor primary output over secondary output, recipes whose chosen consumed inputs are all in the catalog, fewer input slots, then recipe ID. The default adapter preference is `gt5u`, `vanilla_crafting`, `tc4`, `forestry`, `enderio`, `botania`, `tconstruct`, `avaritia`, `bloodmagic`, `railcraft`, `buildcraft`, `ae2`, `witchery`, `generic_nei`. When choosing between equivalent inputs, the planner prefers non-cyclic choices, then base items, then catalog entries, with ties resolved by key and input order.
- The response contains `target`, `amount`, `root`, `truncated`, `rawInputs`, `catalysts`, `byproducts`, `machines`, and `entities`. Tree nodes contain `entityId`, `amount`, `status`, `children`, and `alternativeCount`. The count is the exact number of indexed producing recipes after category and voltage filters, including the selected recipe and any indexed recipes with nonpositive net yield. An override reports `1`; a node that skips recipe search reports `0`. Crafted nodes also include recipe and machine details, `runs`, `totalTicks`, and `totalEu`. Leaves use status `base`, `raw`, `cycle`, `max_depth`, or `limit` and contribute to `rawInputs`. The depth and node limits set `truncated` when reached; once the node evaluation budget is spent, pending requirements appear as `limit` leaves without further expansion.
- Run counts are fractional expected runs: requested amount divided by probability-weighted output and returns, minus expected consumption of that same entity per run. `rawInputs`, `catalysts`, and `byproducts` are arrays of `{entityId, kind, amount}`. For non-consumed (`consume: "keep"`) catalysts, a zero or negative stack counts as one required unit. This includes GregTech molds and programmed circuits exported with a zero stack. The planner reports the largest required stack for each catalyst and excludes catalysts from consumed inputs. Other outputs and returns are reported separately as byproducts. The estimate does not reuse byproducts as inputs. `machines` groups runs, ticks, energy, and the highest known voltage tier by category and adapter. `entities` maps referenced IDs to localized item or fluid summaries.

JSON responses use `Content-Type: application/json; charset=utf-8`. The plan response uses `Cache-Control: no-store` with no `ETag`; other JSON responses use `Cache-Control: public, max-age=60`. PNG responses use `Content-Type: image/png`, `X-Content-Type-Options: nosniff`, and `Cache-Control: public, max-age=31536000, immutable`. GET responses use the quoted catalog ID as the `ETag`. A matching `If-None-Match` on a valid GET resource returns `304` with no body. Weak tags, comma-separated tags, and `*` are supported. Include a catalog ID query parameter in atlas URLs (for example, `?catalog=<catalogId>`) to avoid reusing a cached atlas after switching snapshots.

All catalog responses allow any origin via `Access-Control-Allow-Origin: *`. `OPTIONS` returns `204`; the CORS methods are `GET, POST, OPTIONS` and the allowed request headers are `Content-Type, If-None-Match`. The plan route accepts `POST` and `OPTIONS`; every other catalog route accepts `GET` and `OPTIONS`.

Errors use `{"error":{"code":"not_found","message":"Resource not found."}}`. Status codes are `400 invalid_query` (invalid parameters or atlas filename), `404 not_found`, `405 method_not_allowed`, and `500 internal_error`.

## MCP stdio

Run `neonei-mcp [--api http://127.0.0.1:3002] [--timeout 30s] [--exporter-dir <directory>]` as a stdio server. It uses one JSON-RPC 2.0 message per line and supports MCP protocol versions `2025-03-26` and `2024-11-05`. Tool results return the HTTP response as JSON text; upstream failures set the MCP result's `isError` flag.

| Tool | Arguments |
| --- | --- |
| `neonei_meta` | None |
| `neonei_search` | `q` (required), `lang`, `limit` |
| `neonei_item` | `id` (required), `lang` |
| `neonei_recipes` | `id` (required), `direction`, `category`, `adapter`, `voltageTier`, `lang`, `page`, `limit` |
| `neonei_domain` | Omit `domain` for the inventory. Pass `domain` with optional `q`, `lang`, `page`, `limit` to browse. Pass `domain` and `id`, with optional `lang`, for one record. |
| `neonei_plan` | Same JSON fields as `POST /api/v1/plan` |
| `exporter_status` | None; requires `--exporter-dir` |
| `exporter_export` | `mode` (`data`, `all`, `locale`, or `icons`), optional `handlers`; requires `--exporter-dir` |
| `exporter_job` | Optional job `id`, otherwise the latest job; requires `--exporter-dir` |

Exporter tools read the current loopback port and bearer token from `<exporter-dir>/connection.json` on each call. They appear only when `--exporter-dir` is configured.
