# Anonymous API guardrails

These are initial process-local engineering bounds, not measured capacity or an
SLA. Configure the deployment origins, proxy topology and TLS separately; none of
these controls authenticates callers. Database pool/statement/client deadlines,
SELECT-only privileges and the public data boundary remain independent defenses.

## Explicit configuration

Numeric values must be positive decimal integers within the maximum (no blank,
sign, fraction, exponent, zero or infinity). Invalid configuration fails startup
with a sanitized diagnostic, before serving traffic.

| Setting             | Default | Maximum |
| ------------------- | ------: | ------: |
| API_BODY_BYTES      |   65536 | 1048576 |
| API_QUERY_BYTES     |   16384 |   65536 |
| API_ALIASES         |      20 |     100 |
| API_DEPTH           |       8 |      20 |
| API_COMPLEXITY      |   10000 |  100000 |
| API_RATE_LIMIT      |     120 |   10000 |
| API_RATE_WINDOW_MS  |   60000 | 3600000 |
| API_RATE_IDENTITIES |   10000 |  100000 |

`API_CORS_ORIGINS` is an optional comma-separated list of exact canonical http(s)
origins, e.g. `https://dashboard.example,http://localhost:5173`. No surrounding
whitespace, wildcard, path, trailing slash, credentials or suffix matching. Missing
configuration grants no cross-origin permission; same-origin/non-browser traffic
still works. CORS allows GET/POST/OPTIONS, content-type only, never credentials.
CORS is not the admission boundary: a denied Origin still consumes rate admission.

`API_DEVELOPMENT_TOOLS=true` enables GraphiQL and introspection only with an explicit
`NODE_ENV=local` or `test`. Missing mode, production and other modes never enable
them, even with this switch. Missing switch disables both in all modes. The only
accepted switch strings are `true` and `false`. Error sanitization is unconditional.

`API_TRUSTED_PROXIES` is an optional comma-separated IP/CIDR allowlist. Missing
configuration uses Fastify `trustProxy=false`; Forwarded, X-Forwarded-For and
X-Real-IP cannot choose a different client identity. No hostname, boolean or hop
count is accepted. Explicit trust uses Fastify's address-chain resolution: ignore
forwarding from an untrusted immediate peer; otherwise walk X-Forwarded-For from
the nearest hop to the first untrusted address. Forwarded/X-Real-IP are not identity
sources. IPv6 spelling and IPv4-mapped addresses are canonicalized before rate
accounting. Trust only your approved immediate proxy networks, never arbitrary
clients; an overly broad allowlist defeats this defense.

## Transport, work and errors

Only canonical `/graphql` GET/POST execute queries. OPTIONS is CORS preflight,
not execution; health routes are separately bounded database probes, not GraphQL
execution paths. HTTP batches, persisted-query extensions/fallback, other methods,
non-JSON POST content and encoded route aliases are refused. GET still uses
Apollo's CSRF defense (e.g. a content-type: application/json header).

Fastify caps actual body bytes, including chunked input, before GraphQL. Query text
is checked in UTF-8 bytes for GET and POST before parsing. Apollo parsing is capped
at 4096 tokens. Document accounting bounds 4096 expanded selection nodes, lexical
selection nesting 32, field depth and repeated alias occurrences, including unused
operations/fragments. Fragment DAG totals are memoized, never exponentially
expanded; cycles are refused. Selected-operation complexity and page arguments
are rechecked for every request, including cached documents and variable changes.
Directives are charged conservatively even when skipped. Multiple named operations
are supported only with valid selection; every definition is structurally bounded.

Complexity charges a scalar as 2 and an object/list as 1 plus its effective maximum
cardinality times child cost. Root lists use validated limit (100 default, 500 max);
fixed year-category metadata uses 4. Complete stored string arrays (systems, genres,
annual categoryTitles) are scalar metadata, charged as one value, not independent
row-query lists. No nested category paging/multiplier is introduced. This preserves
the original GOTY summary and relies on the supported small annual category domain;
it is not a schema-enforced string-array/response-byte bound. Pure introspection in
explicit development-tools mode permits depth 20 for standard TypeRef fragments;
mixed business/introspection documents retain the configured normal depth and all
other document bounds still apply.

The typed Theme operation costs **1635**, Dashboard **1803**, each per 100-row
page. HTTP budget tests prove rejection at one less and acceptance at those costs.
The original unparameterized GOTY summary remains accepted at the default budget.

Responses expose only stable safe messages and codes: GRAPHQL_PARSE_FAILED,
GRAPHQL_VALIDATION_FAILED (including structural-bound validation failures),
BAD_USER_INPUT (safe domain/page messages or generic arguments), QUERY_LIMIT_EXCEEDED
(selected-operation work), BAD_REQUEST, PAYLOAD_TOO_LARGE, RATE_LIMITED and generic
INTERNAL_SERVER_ERROR. SQL, driver details, attacker text, locations, paths,
stacktraces and arbitrary extensions are not forwarded. Transport and readiness
failures are sanitized as well as resolver failures. Errors are not empty datasets.

## Result traversal and limitations

All list roots in the [query inventory](query-parity.md) accept optional `limit`
(default 100, max 500) and `offset` (default 0, max 100000), except fixed
`themeYearCategories` (at most 4 definitions). Explicit null uses the default.
Single-record game/user, health and scalar average are not paginated.
Database LIMIT/OFFSET parameters apply to final ordered rows/groups, never to
aggregate input. Existing primary ordering is retained, with unique row/group
identity tie-breaks; ranks and summary counts are computed before paging.

Drain each list until its page is shorter than the requested limit. A full final
page at the offset ceiling does **not** prove completeness: fail explicitly instead
of using a biased randomizer pool or partial chart/history. `loadTheme` and
`loadDashboard` in test/public-operations.ts demonstrate complete traversal and
throw `Complete dataset exceeds supported pagination range.` at this boundary.
They return only after all lists finish. GraphQL/transport failures must reject the
consumer transport. They are examples, not a frontend migration.

`gotyThemesByYear.categoryTitles` stays a complete distinct non-null title array per
exact date, without arguments, truncation or client traversal. Publication is
applied before aggregation. Date-group root paging does not page that array.

Offset traversal assumes a stable dataset: concurrent Rails writes between pages
can move rows (there is no cross-request snapshot/cursor contract). Result caps
also do not bound all aggregate database scanning/sorting, stored string sizes or
all response bytes. Keep statement/pool deadlines; revisit these constraints if
the supported domain grows. No new schema cap is inferred from observed data.

## Rate admission

One fixed window per canonical derived address, shared GET/POST. Admission mutates
synchronously before body parsing/SQL, so concurrent requests cannot overshoot.
Rejected/saturated identities receive generic 429 and Retry-After (seconds), with
zero SQL. At most API_RATE_IDENTITIES records are retained, with at most 64 entries
examined for expiration per admission; saturation fails closed. Expired windows
are reclaimed without background jobs. OPTIONS/health do not consume this budget.
Restart clears the map and each process/replica has its own independent allowance;
this is not distributed limiting, a global concurrency cap or protection against
all connections/slow clients. Shared proxy/NAT clients can share a budget.

Verification uses synthetic PostgreSQL, real Fastify injection, actual chunked
loopback HTTP and concurrent GET/POST with successful controls. Proxy chain inputs
are controlled injected remote addresses, not a deployed proxy topology. See
[API test guide](api-contracts.md) and [database lifecycle](database-lifecycle.md).
