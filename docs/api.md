# NeoNEI REST API v1

The default base URL is `http://127.0.0.1:3002`. All routes are read-only. Use the `id` returned by a list endpoint for detail requests and recipe lookup. URL-encode each path parameter and query value.

| GET route | Query parameters | Response |
| --- | --- | --- |
| `/api/v1/health` | — | `{status: "ok", catalogId}` |
| `/api/v1/meta` | — | Catalog ID, environment, default and available locales, mod counts, catalog counts, and diagnostic count |
| `/api/v1/items` | `q`, `lang`, `kind`, `mod`, `ore`, `group`, `sort`, `page`, `limit` | `{total, page, limit, items}` |
| `/api/v1/items/{id}` | `lang` | Item or fluid detail, including `recipeSummary: {produceCount, useCount}`, locale, tooltip, ores, linked domains, and icon coordinates when available |
| `/api/v1/items/{id}/recipes` | `direction`, `category`, `adapter`, `voltageTier`, `lang`, `page`, `limit` | `{categories, total, page, limit, recipes, entities}` |
| `/api/v1/recipes/{id}` | `lang` | Recipe detail with its category and referenced entities |
| `/api/v1/categories` | `lang` | `{categories}` |
| `/api/v1/categories/{id}/recipes` | `adapter`, `voltageTier`, `lang`, `page`, `limit` | `{category, total, page, limit, recipes, entities}` |
| `/api/v1/domains` | — | `{"domains": [{"domain": "gt_materials", "count": 123}]}`; one entry per populated domain, ordered by `domain ASC` |
| `/api/v1/domains/{domain}` | `q`, `item`, `lang`, `page`, `limit` | `{domain, total, page, limit, records}` |
| `/api/v1/domains/{domain}/{id}` | `lang` | Domain record with `data`, `linkedItems`, and `entities` |
| `/assets/atlases/{file}` | — | PNG atlas. Filename must be `atlas-` followed by at least three digits and `.png`, for example `atlas-000.png`. |

- `lang` is a locale such as `en_US` or `zh_CN`. Localized fields fall back to the catalog default, then another available translation, then the registry name or ID. Domain lists show names from the dump; `lang` localizes linked entities in domain detail responses.
- Item `q` matches names (including Chinese and pinyin), registry keys, and ore names. `kind` is `all` (default), `item`, or `fluid`; `mod`, `ore`, and `group` are exact filters.
- Item `sort` accepts `relevance`, `nei`, or empty (automatic). Searches default to `relevance`: exact display names, exact pinyin or initials, name/pinyin prefixes, then other matches; ties use shorter names, items before fluids, NEI order, then ID. `sort=nei` uses items before fluids, NEI order, then ID. Without a nonblank `q`, all sort choices use NEI order. Other values return `400 invalid_query`.
- Item `recipeSummary` counts distinct recipes that produce or use the entity, across all categories and adapters. Returned containers count as produced items; repeated slots/choices do not inflate counts. A recipe can count once in each direction. Items with no recipes have two zero counts.
- Recipe `direction` is `produce`, `use`, or empty for both. `category` filters item recipes by category ID. `adapter` is an exact, case-sensitive ID (for example `gt5u`, `tc4`, or `generic`); empty means all, unknown IDs yield no matches, and whitespace is invalid. `voltageTier` is empty for all or one of `ULV`, `LV`, `MV`, `HV`, `EV`, `IV`, `LuV`, `ZPM`, `UV`, `UHV`, `UEV`, `UIV`, `UMV`, `UXV`, `MAX` (case-sensitive). A tier filter excludes recipes with no voltage tier. Filters combine with AND; invalid tiers return `400 invalid_query`.
- Item recipe category counts include the direction, adapter, and tier filters before applying `category`. Results contain each recipe once even when it both produces and uses the item. Category recipe responses contain the localized `category` (whose `recipeCount` is the unfiltered category count), filtered `total`, and recipes ordered by export order then recipe ID. Unknown categories return `404 not_found`; known empty categories return an empty list. `entities` maps recipe and catalyst reference IDs to localized item or fluid summaries.
- Domain `q` matches a case-insensitive substring of the name, ID, or search text, including Chinese pinyin and initials generated during compilation. For example, `钢锭` matches `gangding` or `gd`; ASCII case is ignored. `%` and `_` are literal characters, not wildcards. `item` filters by a linked entity ID and combines with `q`. Domain names depend on the dump, including `gt_materials`, `gt_circuits`, `tc4_aspects`, `tc4_research`, `genetics_species`, `genetics_mutations`, `gt_oreveins`, and `structures`. `/api/v1/domains` returns `{"domains": []}` when there are no domain records.
- `page` defaults to `1` and must be a positive integer. `limit` defaults to `60` for items, `20` for recipes, and `40` for domain records. It must be between `1` and `200` for items or between `1` and `100` for the other lists. `total` counts matches before pagination.

JSON responses use `Content-Type: application/json; charset=utf-8` and `Cache-Control: public, max-age=60`. PNG responses use `Content-Type: image/png`, `X-Content-Type-Options: nosniff`, and `Cache-Control: public, max-age=31536000, immutable`. Both use the quoted catalog ID as the `ETag`. A matching `If-None-Match` on a valid resource returns `304` with no body. Weak tags, comma-separated tags, and `*` are supported. Include a catalog ID query parameter in atlas URLs (for example, `?catalog=<catalogId>`) to avoid reusing a cached atlas after switching snapshots.

All responses allow any origin via `Access-Control-Allow-Origin: *`. `OPTIONS` returns `204`; the CORS methods are `GET, OPTIONS` and the allowed request headers are `Content-Type, If-None-Match`.

Errors use `{"error":{"code":"not_found","message":"Resource not found."}}`. Status codes are `400 invalid_query` (invalid parameters or atlas filename), `404 not_found`, `405 method_not_allowed`, and `500 internal_error`.
