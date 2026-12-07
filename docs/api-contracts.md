# Testing the public API

Use Node 24.21.0 (supported range `>=24.15.0 <25`), installed project dependencies, Docker, and the locally installed image
`postgres@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea`.
No running API, `.env` or restored database is needed.

    npm test
    npm run lint
    npm run test:e2e
    npm run build
    npm run test:package
    npm exec --no -- tsc --noEmit --incremental false -p tsconfig.json
    git diff --check

Unit tests isolate mapper behavior. The e2e command builds once, then uses Node's
built-in test runner for focused tests of the compiled AppModule, Fastify HTTP
injection, GraphQL and real PostgreSQL. Run a focused scenario after building:

    node --test --test-name-pattern='external identifiers' test/api-contract.mjs

Category, validation and typed consumer scenarios can be selected with
`--test-name-pattern='categories|category|invalid internal|fractional success|typed consumer'`.
The complete export/argument/DTO inventory and deliberate normalized-schema
adaptations live in [query parity](query-parity.md). `test/public-operations.ts`
contains executable variable-based frontend operation examples (no client library):
the normal typecheck checks their types, and the HTTP suite executes them using
Node's built-in erasable TypeScript support. A consumer transport must reject
GraphQL errors before returning typed data; these are not generated client types.

The suite owns one uniquely named disposable database; tests run serially and
commit a TRUNCATE before each scenario so the app's separate pool sees the reset.
Plain fixture functions arrange a small public example or, only for publication
tests, a date/winner/program matrix. An explicit query inventory detects drift.
Error cases route a real PostgreSQL division-by-zero failure through the app's
query helper; this is controlled statement injection, not a network-outage test.

The lifecycle helper uses `--pull=never --rm`, tmpfs storage, test-only trust-auth
credentials and an ephemeral loopback port (never host 5432). Teardown ends the
application and fixture pools and stops only the acquired container ID. Focused
setup/assertion failure tests inspect actual pool shutdown and container absence;
ordinary HTTP injection never opens a listener. `test/lifecycle.mjs` and
`test/database-lifecycle.mjs` additionally exercise actual pool saturation,
statement/client timeout ordering, fixture-owned role outage/recovery and
read-only privileges; a compiled production child owns an ephemeral listener
for readiness/SIGTERM/cleanup checks. Compiled-process tests use synthetic files
in owned OS temporary directories to check default/production `.env`, local
`.env.local`, injected-variable precedence, missing-required failures and test-mode
file isolation. `.env.production` remains ignored. No private `.local` directory
is required. The e2e wrapper streams native stdout/stderr even on failure. See the
[lifecycle/operator runbook](database-lifecycle.md) for configuration, least
privilege audits and deployment limitations. This does not guarantee cleanup after
SIGKILL or a host/Docker failure. CI additionally cleans containers carrying its
unique run label, provisions the pinned image, and uses synthetic data only.

### Fixture SQL startup readiness

The fixture retries `SELECT 1` against a monotonic 15-second startup deadline,
not a fixed connection-attempt count. Fast resets previously exhausted 50
attempts after roughly five seconds of retry delays even when time remained for
startup. Fifty slow connection failures could instead each consume the full
one-second connection timeout in addition to retry delays. A
controlled virtual-clock regression demonstrates that retry-budget defect; it
does not establish why PostgreSQL was unavailable in a historical hosted run.
Retained hosted connection-reset/termination errors alone cannot distinguish
server initialization, networking or other startup failures.

Only successful SQL before the deadline admits setup. TCP acceptance and a
running container are not readiness. Each probe has a client query timeout of
at most one second (also capped to the remaining allowance); connection
acquisition retains its one-second pool timeout. An in-flight acquisition/read
can overrun the deadline by up to those driver bounds plus scheduling overhead;
late success is rejected and no further probe is started. Exhaustion includes
the budget, attempt count and exact last driver error as `cause`. Schema, seed
and application queries are outside this startup retry helper and still fail
normally. The existing finally cleanup removes the exact owned container on
setup failure.

After building, run the focused controls with:

    node --test --test-concurrency=1 test/synthetic-postgres-readiness.test.mjs test/synthetic-postgres-startup.test.mjs test/synthetic-postgres-cleanup.test.mjs

These controls also run in `npm run test:e2e`: virtual-clock immediate/eventual
SQL success and deadline cases, real pg connection resets through an owned
loopback proxy followed by actual PostgreSQL SQL success, an accepted-but-stalled
TCP handshake, setup-failure cleanup, and bounded exact-container removal. The
proxy/reset and stalled-handshake cases are controlled fault injection, not
reproduction of the historical hosted environment. The correction changes no
production package inputs or runtime database retry policy; fresh hosted checks
on a reviewed published candidate remain a separate gate.

Rails owns the canonical schema in `gotx_bot/db/schema.rb`, version
`2026_07_19_053030`. This API has no executable migrations. The single DDL block in
`test/synthetic-postgres.mjs` is a query-test subset checked against that source:
it retains queried types but omits Rails timestamps, defaults, indexes and
unqueried tables. It does not prove full schema/migration compatibility.

## Request and result bounds

[API guardrails](api-guardrails.md) documents all validated settings, the complete
list-root pagination contract and its offset-ceiling failure, safe error shapes,
rate/proxy limitations and measured consumer operation costs. `npm run
test:guardrails` runs the focused pagination/HTTP/adversarial suites; ordinary
`npm run test:e2e` includes them too. Small mapper/config/consumer tests run in
`npm test`. Explicit test/local tools are enabled only inside the synthetic helper;
the production policy remains closed. Annual categoryTitles stays complete with
no nested paging arguments. Live chunked-body/concurrent-request checks own and
close their ephemeral loopback listeners in finally.

## External identifier representation

`screenscraperId`, `igdbId` and `winnerScreenscraperId` now use built-in GraphQL
`ID`: JSON values are exact decimal strings or null, not numbers. Database bigint
text passes through the mappers without numeric conversion, including values
above JavaScript's safe-integer range. Consumers must treat these as opaque
strings. Internal record IDs and query arguments remain GraphQL Int.

Publication and member privacy rules: [public boundary](public-dashboard-boundary.md).
A production-backup smoke check is optional, local only, and requires a genuinely
read-only DB account. It is not part of the automated suite; do not restore dumps,
read member data or provide production credentials to CI.
