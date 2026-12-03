# Production packaging and administrator handoff

## Runtime and platform contract

Use Node `>=24.15.0 <25`; `.nvmrc`, CI and the image select 24.21.0.
The locked Angular/Nest CLI dependencies require `^24.15.0` on the Node 24
line (or newer supported Node 22 patches/26); the old unbounded README Node 22+
and unrelated `.nvmrc` patch were not a reproducible contract. The original
packaging slice changed only root lock engine metadata. The separately approved
advisory remediation below changes narrowly scoped dependency resolutions.

The approved cached base is
`node@sha256:3d27e5c11e5786e309ec3e03f93ae536eb36e6e5eb3714d5eb3300a36157add0`,
Linux/arm64, Node 24.21.0. The package smoke explicitly checks that platform.
CI uses an ARM Linux runner for the same pin; hosted execution is separate
from local evidence. No amd64, different host kernel, production host or
cross-platform compatibility is established. An administrator needing another
architecture must commission and validate an appropriate immutable base; do not
silently substitute a floating tag or emulate and claim native proof.

## Build and artifact boundary

In a clean, disposable checkout with the pinned base already cached:

    docker image inspect node@sha256:3d27e5c11e5786e309ec3e03f93ae536eb36e6e5eb3714d5eb3300a36157add0 --format '{{.Os}}/{{.Architecture}}'
    DOCKER_BUILDKIT=0 docker build --pull=false --no-cache --platform=linux/arm64 -t gotx-api:local-candidate .

The legacy builder uses only the cached base, avoiding BuildKit metadata pulls.
It is deprecated; this is a bounded cache-only local mechanism, not a recommendation
to disable organization-wide BuildKit policies. A future builder migration needs
its own no-pull verification. npm registry access for locked packages is required.
No image pull or host/global dependency installation is needed. Only disposable
build layers receive installs. Do not run installs against shared node_modules.

The first install includes build tools with `HUSKY=0`; the second is a clean
`npm ci --omit=dev --ignore-scripts`, not a prune of a development tree.
Skipping production scripts avoids invoking the root `prepare=husky` without
shipping Husky; the current runtime works without dependency install scripts.
This must be revalidated if dependencies change. npm's informational
`@apollo/protobufjs` install-script warning is retained in build evidence; no
allow-list/security override or package update is made.

`.dockerignore` denies everything except the Dockerfile, package/lock/compiler
configuration and non-test TypeScript source. It does not send env files, SQL,
SQLite, dumps, Git/private state, test fixtures, generated schema or shared
node_modules. Final `/app` contains only `dist`, `node_modules` and `package.json`.
Source/test/dev-only lock entries are absent; the non-root `node` user can run
with a read-only filesystem and no writable temporary mount. Application files
remain root-owned. No database credentials are present in the image. The pinned
full Node distribution is retained as approved, not represented as a slim or
OS-vulnerability-scanned base. Intermediate build cache is disposable and must
not be published as the runtime artifact. Never use broad image/cache pruning
on a shared Docker daemon.

Schema generation is in memory except explicit `NODE_ENV=local`, which writes
`src/schema.gql`. Production still disables IDE/introspection even if tools are
requested. Existing API privacy, exact string-ID, publication, guardrail and
lifecycle contracts remain unchanged. `HOST` defaults to loopback for direct
Node execution; the container deliberately binds `0.0.0.0` internally. Compose
publishes only on host loopback for an administrator-owned HTTPS proxy. Successful
startup logs `Service listening` only after binding; it does not claim DB readiness.
Use `/health/ready`, not the startup message or `/health/live`, to check the DB.

## Executable local rehearsal

Prerequisites: supported Node and existing project dependencies, Docker with
Compose v2, cached Node pin above and cached
`postgres@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea`.

    npm test
    npm run lint
    npm run typecheck
    npm run test:e2e
    npm run build
    npm run test:package
    git diff --check

`test:package` builds the compiled test helper, validates Compose with synthetic
variables and `--env-file /dev/null`, then makes a fresh `--no-cache` production
image. It checks actual non-root UID, read-only write denial, exact `/app`
inventory and absence of every dev-only lock path. It uses the existing owned
synthetic PostgreSQL helper: only the fixture admin seeds/reset data; the API
connects as the SELECT-only `api_reader`. It creates a unique disposable bridge
network connecting only its new containers and loopback ephemeral HTTP ports.
An internal-only Docker network does not publish HTTP ports on the tested daemon;
the isolated bridge is used instead. No existing network or DB service is touched.

Healthy checks assert readiness/liveness plus exact GraphQL data (including a
large external ID string and winner/no-winner publication), then check private
field, introspection and IDE denials. The same checks run after restart and after
replacement through the actual standalone Compose file using a saved image tag.
The rollback rehearsal uses two tags for the same validated image bytes; it proves
replacement mechanics, not compatibility with an unknown older release, database
rollback, host proxy or production. The ordinary e2e suite separately retains
real synthetic write/DDL/sequence privilege denials and effective-role checks.

Every invocation has UUID-owned image tags, containers and network; cleanup in
finally stops/removes only those exact resources and asserts their absence.
Build intermediates/cache may remain; no host volumes or database files are
created. Failures retain native diagnostics. Host/Docker/SIGKILL interruption can
prevent finally; an operator may remove only resources proven owned by that
invocation, never prune unrelated services. CI's label-based interrupted-container
cleanup supplements, but does not prove crash-safe teardown of every resource.

For evidence, choose a fresh caller-owned log path for each invocation, e.g.
`.local/verification/<new-run>/package.log` or `.local/review/<new-run>/package.log`.
The runner writes no fixed report path and never overwrites earlier evidence.
Local rehearsal is not live production verification or permission to deploy.

## Administrator-only deployment procedure (not executed by local tests)

1. Approve target architecture/base, exact immutable candidate digest and previous
   known-good digest. Approve secret provisioning, DB private DNS/path and TLS/CA
   policy, HTTPS hostname, proxy routing, allowed origins, trusted proxy addresses,
   operational limits, rollback owner and maintenance/traffic procedure. Do not
   expose PostgreSQL publicly. Rails/bot retain all writes/schema/volume ownership.
2. Perform the full [effective privilege audit](database-lifecycle.md#least-privilege-operator-procedure).
   Validate SELECT-only login, memberships, PUBLIC grants, functions/views, TEMP,
   CREATE and sequence access. Read-only transaction defaults alone are insufficient.
   Production audit is read-only; capability denial tests belong in synthetic
   isolation, not production tables. Do not mount Rails/Postgres data into the API.
3. Place only the approved runtime image in the host cache via the administrator's
   approved artifact delivery. Supply `API_IMAGE` as the immutable digest,
   `API_PRIVATE_NETWORK` as the approved existing private network, and validated
   `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_TLS_MODE` through
   the administrator's secret-injection channel. Do not enter credentials in CLI
   arguments, shell history or reports. Optional `DB_TLS_CA` is PEM text in verify
   mode only; leave it unset with disabled TLS. Disabled mode requires explicit
   private-path approval, never automatic fallback.
4. Optional process variables `API_CORS_ORIGINS` and `API_TRUSTED_PROXIES` forward
   only when set. Use exact approved values, not blank strings or wildcards.
   `API_BIND_PORT` defaults to 4000, always on loopback. Do not log the expanded
   Compose config because it contains credentials. The following commands use
   injected process settings, not an implicit repository `.env`:

       docker compose --env-file /dev/null -f compose.yaml -p gotx-api up -d --pull never --no-build
       docker compose --env-file /dev/null -f compose.yaml -p gotx-api ps
       curl --fail-with-body --max-time 10 http://127.0.0.1:4000/health/live
       curl --fail-with-body --max-time 10 http://127.0.0.1:4000/health/ready
       curl --fail-with-body --max-time 10 -H 'content-type: application/json' --data '{"query":"{ healthCheck themesWithStatus { id } }"}' http://127.0.0.1:4000/graphql

   If selecting another loopback port, substitute it in the probe URLs. Stop on
   unhealthy readiness, GraphQL errors, or data mismatching independently selected
   public expectations; HTTP 200 alone is not success. Verify exact candidate,
   production HTTPS/proxy route and winner/no-winner boundaries without creating
   production test records or returning private member fields. Check production
   IDE/introspection denial and sanitized errors. Record redacted evidence.

5. Rehearse restart in approved staging first:

       docker compose --env-file /dev/null -f compose.yaml -p gotx-api restart api

   Repeat readiness and representative-data assertions. Grace period is 35s,
   longer than the configured shutdown upper bound (30s); Compose health check
   failure reports unhealthy, not automatic replacement. The operator must monitor
   and act; restart policy alone is not a readiness controller.

6. For rollback, remove API traffic through the approved proxy procedure, restore
   `API_IMAGE` to the retained known-good immutable digest in the secret/config
   channel, then replace only this service:

       docker compose --env-file /dev/null -f compose.yaml -p gotx-api up -d --pull never --no-build --force-recreate api

   Repeat readiness, exact-data and HTTPS checks before restoring traffic. No
   schema/data rollback is performed; no DB volume exists in this Compose project.
   If the older image is incompatible, keep traffic removed and escalate rather
   than mutate the writer's database. Never use `down -v`, broad network changes
   or shared role revocations as an API rollback shortcut.

Required unclosed gates: named independent code review and behavioral QA of the
same frozen candidate; vulnerability disposition; hosted CI; approved target and
live privilege/network/TLS/proxy/secrets evidence; human publication/deployment
approval and actual production endpoint/query/restart/rollback evidence. A local
package pass cannot close the production story.

## Dependency advisory triage and bounded remediation

Run `npm audit --audit-level=moderate` and separately
`npm audit --omit=dev --audit-level=moderate`; no `audit fix`/upgrade is automatic.
CI fails on moderate-or-higher findings or registry failure, retaining the output
for explicit disposition. Registry unavailability is not a clean audit. Local
2026-12-02 historical results: full audit exit1, 10 vulnerabilities (2 low, 1 moderate,
7 high); production-only audit exit1, 3 high (including transitive parent).

- Runtime `@graphql-tools/utils`: GHSA-c4qx-w738-7hr3, prototype pollution in
  incremental-result merging. Package is shipped. Reachability/exploitability
  is not established by this packaging smoke; disabled introspection is not a fix.
- Runtime `ws`, via `@nestjs/graphql`: GHSA-37g9-w4hg-h9qr, automatic pong memory
  exhaustion. No WebSocket subscriptions are configured, but absence of a route
  is not an advisory waiver or dependency fix.
- Development `minimatch`, including `@nestjs/cli`: GHSA-cf2h-pxjq-68xw,
  GHSA-c859-jr93-m5j4, GHSA-hqmv-qgp3-jx75. Build tooling only, absent in runtime.
- Development `tmp`/`external-editor`/`inquirer`/`@nestjs/mau` and `undici`:
  temporary-path/symlink and transport advisories listed by the full audit.
  These development-only lock paths are excluded from the runtime artifact;
  this does not establish safety when running build/deploy tooling on untrusted input.

The separately approved 2026-12-03 remediation retains all direct dependency
families and uses explicit overrides for the reported paths:

- `@graphql-tools/utils` 12.0.1 → 12.1.0. This also hoists its already-present
  promise-helpers 2.0.2 dependency and removes redundant nested copies. Apollo's
  declared utils range caps below 12.0.2, so this is an intentional override,
  not a claim that all parent constraints already admit the fix. Incremental
  result merging, schema/query contracts and the production package are tested.
- `@nestjs/graphql` keeps 14.2.1, with its pinned `ws` overridden to 8.23.0.
- `@nestjs/cli` keeps 12.0.13, with `minimatch` overridden to 11.0.8; actual CLI
  compilation is exercised, not a replacement of the CLI family.
- `@nestjs/mau` keeps 0.2.9, with `inquirer` 8.2.7 and `undici` 6.29.1.
  The Inquirer patch replaces external-editor with @inquirer/external-editor,
  eliminating the vulnerable tmp chain without forcing tmp across API versions.
  Focused tests exercise CommonJS prompt construction and an offline Undici
  request/JSON response. No deployment command or remote Mau operation is tested.

Fresh full and production-only audits on these locked dependencies both exit0
with zero reported vulnerabilities. This is registry advisory evidence, not an
OS scan, exploitability assessment, vulnerability waiver or future guarantee.
Independent review and QA must renew evidence against the same frozen bytes.
Local Node24 unit/lint/typecheck/build and clean production image checks pass;
the full Node24 e2e attempt fails because the cached Node image lacks the Docker
CLI (`spawnSync docker ENOENT`). The host Node22 supplemental e2e suite passes,
but does not close that supported-runtime full-suite gap. Hosted CI and all
administrator/live production gates above remain unexecuted.
