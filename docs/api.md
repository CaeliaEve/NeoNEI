# NeoNEI REST API v1

The default base URL is `http://127.0.0.1:3002`. All routes are read-only. Use the `id` returned by a list endpoint for detail requests and recipe lookup. URL-encode each path parameter and query value.

| GET route | Query parameters | Response |
| --- | --- | --- |
| `/api/v1/health` | — | `{status: "ok", catalogId}` |
| `/api/v1/meta` | — | Catalog ID, environment, default and available locales, mod counts, catalog counts, and diagnostic count |
| `/api/v1/items` | `q`, `lang`, `kind`, `mod`, `ore`, `group`, `sort`, `page`, `limit` | `{total, page, limit, items}` |
| `/api/v1/items/{id}` | `lang` | Item or fluid detail, including locale, tooltip, ores, linked domains, and icon coordinates when available |
| `/api/v1/items/{id}/recipes` | `direction`, `category`, `lang`, `page`, `limit` | `{categories, total, page, limit, recipes, entities}` |
| `/api/v1/recipes/{id}` | `lang` | Recipe detail with its category and referenced entities |
| `/api/v1/categories` | `lang` | `{categories}` |
| `/api/v1/domains/{domain}` | `q`, `item`, `lang`, `page`, `limit` | `{domain, total, page, limit, records}` |
| `/api/v1/domains/{domain}/{id}` | `lang` | Domain record with `data`, `linkedItems`, and `entities` |
| `/assets/atlases/{file}` | — | PNG atlas. Filename must be `atlas-` followed by at least three digits and `.png`, for example `atlas-000.png`. |

- `lang` is a locale such as `en_US` or `zh_CN`. Localized fields fall back to the catalog default, then another available translation, then the registry name or ID. Domain lists show names from the dump; `lang` localizes linked entities in domain detail responses.
- Item `q` matches names (including Chinese and pinyin), registry keys, and ore names. `kind` is `all` (default), `item`, or `fluid`; `mod`, `ore`, and `group` are exact filters.
- Item `sort` accepts `relevance`, `nei`, or empty (automatic). Searches default to `relevance`: exact display names, exact pinyin or initials, name/pinyin prefixes, then other matches; ties use shorter names, items before fluids, NEI order, then ID. `sort=nei` uses items before fluids, NEI order, then ID. Without a nonblank `q`, all sort choices use NEI order. Other values return `400 invalid_query`.
- Recipe `direction` is `produce`, `use`, or empty for both. `category` filters recipes by category ID. Category counts cover the selected direction before the category filter. `entities` maps reference IDs to item or fluid summaries.
- Domain `q` matches a substring of the name, ID, or search text. `item` filters by a linked entity ID. Domain names depend on the dump, for example `gt_materials` and `gt_circuits`.
- `page` defaults to `1` and must be a positive integer. `limit` defaults to `60` for items, `20` for recipes, and `40` for domain records. It must be between `1` and `200` for items or between `1` and `100` for the other lists. `total` counts matches before pagination.

JSON responses use `Content-Type: application/json; charset=utf-8` and `Cache-Control: public, max-age=60`. PNG responses use `Content-Type: image/png`, `X-Content-Type-Options: nosniff`, and `Cache-Control: public, max-age=31536000, immutable`. Both use the quoted catalog ID as the `ETag`. A matching `If-None-Match` on a valid resource returns `304` with no body. Weak tags, comma-separated tags, and `*` are supported. Include a catalog ID query parameter in atlas URLs (for example, `?catalog=<catalogId>`) to avoid reusing a cached atlas after switching snapshots.

All responses allow any origin via `Access-Control-Allow-Origin: *`. `OPTIONS` returns `204`; the CORS methods are `GET, OPTIONS` and the allowed request headers are `Content-Type, If-None-Match`.

Errors use `{"error":{"code":"not_found","message":"Resource not found."}}`. Status codes are `400 invalid_query` (invalid parameters or atlas filename), `404 not_found`, `405 method_not_allowed`, and `500 internal_error`.
