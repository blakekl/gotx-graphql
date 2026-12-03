# GOTX GraphQL API

A high-performance, read-only GraphQL API built with **NestJS**, **Node.js**, and **Apollo** on top of **PostgreSQL 16**, migrated from a legacy SQLite application.

## Overview

This service exposes read-only GraphQL queries for browsing games, users, nominations, completions, themes, and aggregated club statistics. All database access uses parameterized queries against PostgreSQL and maps `snake_case` database columns to `camelCase` GraphQL fields.

### Key Modules

- **Games (`src/games`)**: Lookup individual games by ID (`game`) or query nominated games, winners, and runner-ups (`gamesByNomination`).
- **Users (`src/users`)**: Lookup user profiles and point totals by ID (`user`).
- **Nominations (`src/nominations`)**: Query raw nominations (`nominations`) and rich joined nomination details (`nominationData`, `nominationDataByGameId`, `nominationDataByUserId`).
- **Completions (`src/completions`)**: Query completion history by user (`completionsByUserId`), including game titles, theme/nomination context, dates, and `rpgAchievements`.
- **Themes (`src/themes`)**: Browse theme status (`themesWithStatus`), current category winners (`currentWinners`), full theme lineups (`themeDetailWithCategories`), theme winners (`themeWinners`), ordered historical year-category definitions (`themeYearCategories`), and GotY date summaries/breakdowns (`gotyThemesByYear`, `gotyThemesForYear`).
- **Stats (`src/stats`)**: Leaderboards, completion counts, nomination counts, win rates/ranks, era/category breakdowns, and time-to-beat aggregations.

## Prerequisites

- **Node.js 24** (`>=24.15.0 <25`; `.nvmrc` pins 24.21.0)
- **PostgreSQL 16** with the `public` schema populated (`games`, `users`, `nominations`, `completions`, `themes`)
- **npm** (or your preferred Node package manager)

## Environment Variables

For deliberate local development, create `.env.local` with the required DB settings,
explicit `DB_TLS_MODE` and approved credentials (`NODE_ENV=local`). Production and
an unset `NODE_ENV` load `.env` from the working directory; injected process
variables take precedence. `NODE_ENV=test` ignores all env files.
See [database lifecycle and operator runbook](docs/database-lifecycle.md) for all
validated settings, bounds, health routes and the mandatory effective-privilege
audit. A dedicated SELECT-only login is the permission boundary; a read-only
transaction default alone is not sufficient. Live TLS/network/CA approval and
production provisioning remain separate deployment gates.

## Installation & Running

```bash
# Install the locked dependencies (use the Node version in .nvmrc)
npm ci

# Run in development mode (watch mode + auto schema generation)
npm run start:dev

# Build for production
npm run build

# Run production build
npm run start:prod
```

Once running, the GraphQL endpoint is available at:

```text
http://localhost:4000/graphql
```

List queries return pages, not complete datasets: default limit 100, max 500,
offset max 100000. Drain all pages before random selection or chart/history use.
See [API guardrails](docs/api-guardrails.md) for traversal, CORS, safe errors,
request budgets, rate admission and explicit local developer-tool configuration.

## Example Queries

### Single Game & User Lookup

```graphql
query GameAndUser($gameId: Int!, $userId: Int!) {
  game(id: $gameId) {
    id
    title
    year
    systems
    genres
    timeToBeat
  }
  user(id: $userId) {
    id
    name
    earnedPoints
  }
}
```

### Filtered Nomination Game Lists

```graphql
query NominationLists {
  retrobits: gamesByNomination(nominationType: "retro") {
    id
    title
    year
  }
  winningGotm: gamesByNomination(nominationType: "gotm", winner: true) {
    id
    title
    year
  }
  gotmRunnerups: gamesByNomination(nominationType: "gotm", winner: false) {
    id
    title
    year
  }
}
```

### Stats & User Rankings

```graphql
query ClubStats {
  mostCompletedGames(nominationType: "gotm") {
    title
    completions
  }
  avgNominationsBeforeWin
  nominationSuccessPercentByUser {
    rank
    name
    earnedPoints
    successRate
    nominations
    wins
  }
}
```

## Testing without production data

Run `npm test`, `npm run lint`, `npm run typecheck`, `npm run test:e2e` and `npm run build`
sequentially. Fastify e2e tests create only an isolated, disposable synthetic
PostgreSQL container; no `.env`, restored dump or running API is required.
Docker and the pinned installed PostgreSQL image are prerequisites, and local
tests never pull images. Each invocation owns a unique container.
Use the supported Node 24 runtime for the executable typed-operation examples. See [API contracts](docs/api-contracts.md) for setup, isolation and the external-ID contract, and [query parity](docs/query-parity.md) for all frontend export mappings, historical categories and safe argument/date contracts.

`npm run test:package` additionally performs a fresh lockfile-based container build,
inspects production dependency exclusion and exercises the read-only non-root
artifact, readiness, representative GraphQL data, restart and standalone Compose
rollback with synthetic data only. It requires Docker Compose and the cached
pinned Node image as well as PostgreSQL. It never pulls images locally.
See [production packaging and administrator handoff](docs/production-packaging.md)
for prerequisites, exact commands, architecture limits and deployment gates.

## Schema & Explorer Notes

- Code-first GraphQL generates the schema in memory in production/test/default mode; only explicit `NODE_ENV=local` writes `src/schema.gql` for local tooling. No source tree or writable application directory is required in production.
- Adding `description` options to `@ObjectType`, `@Field`, `@Query`, and `@Args` decorators surfaces documentation directly inside GraphQL explorers and **Apollo Sandbox**.
- GraphiQL/introspection require explicit local/test tools opt-in; production keeps them disabled. Cross-origin clients require an exact configured origin, never wildcard CORS.

## Database & Data Notes

- **PostgreSQL Migration**: Legacy SQLite functions and types were ported to PostgreSQL idioms (such as `winner = true` booleans, `ARRAY_AGG` / `text[]` arrays for `systems` and `genres`, `TO_CHAR` / `EXTRACT`, and safe regex checks before casting `games.year` strings to integers).
- **Sparse Flags**: Some fields (such as `completions.rpg_achievements`) are present in the schema and exposed in GraphQL even when sparsely populated in historical data.
