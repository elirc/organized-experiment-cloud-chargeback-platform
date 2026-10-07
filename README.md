# Cloud Cost Allocation and Chargeback Platform

Production-style learning project for backend-oriented full-stack engineering.

## Stack
- Next.js + React + TypeScript
- PostgreSQL + Prisma
- Tailwind
- Zod
- React Query
- REST APIs

## Core Features
- Cloud cost line-item ingestion (`POST /api/cost-line-items`)
- Tenant-scoped allocation rules and async allocation runs
- Chargeback report snapshots
- Budget tracking
- Anomaly detection (refresh-on-demand)
- Forecast generation (placeholder model)

## Quick Start
1. Install dependencies:
```bash
npm install
```
2. Create a `.env` file. (Correction: earlier versions of this README said `cp .env.example .env`, but no `.env.example` is tracked in this repository.) The code reads two variables: `DATABASE_URL` (`prisma/schema.prisma:12`) and `NEXT_PUBLIC_DEMO_USER_ID` (`src/lib/http/client.ts:7`):
```bash
DATABASE_URL="postgresql://USER:PASSWORD@localhost:5432/chargeback"
NEXT_PUBLIC_DEMO_USER_ID="<filled in after step 3>"
```
3. Run Prisma setup:
```bash
npm run prisma:generate
npm run prisma:migrate
npm run prisma:seed
```
4. Set frontend demo user header id (from seed output) in `.env`:
```bash
NEXT_PUBLIC_DEMO_USER_ID="<seeded-admin-user-id>"
```
5. Start app:
```bash
npm run dev
```

## Key Docs
- Architecture: `docs/architecture/`
- Learning traces: `docs/learning/`

## Known blocker: three files do not parse

`src/lib/http/errors.ts`, `src/lib/middleware/withRole.ts`, and `src/types/domain.ts` each open with a `/** ... */` header comment that mentions the path `src/app/api/**/route.ts` (line 3 in each file). The `*/` inside `**/` closes the comment early, and the rest of the line becomes code. Node 22.16's built-in TypeScript stripper rejects all three files with `Expected ';', '}' or <eof>`; every JS/TS parser applies the same comment rule. Because every API route imports `withRole` (or, for `/api/auth/me`, `withAuth` -> `session.ts` -> `errors.ts`), the API cannot load until those three comment lines are reworded (for example `src/app/api/<route>/route.ts`). Details and the exact check that was run: `docs/architecture/README.md`.

## What the seed gives you

`prisma/seed.ts` creates two tenants (`tenant_acme`, `tenant_beta`) but only **one user**: the Acme `PLATFORM_ADMIN` (`seed.ts:18-29`), whose generated id is printed at the end (`seed.ts:130`). All seeded cost data is dated March 2026 (`seed.ts:62`, `:74`, `:85`), while the dashboard defaults to the *current* UTC month (`src/app/page.tsx:10-16`), so a freshly seeded dashboard shows `NO_COMPLETED_RUN` and $0.00 unless the current month is March 2026. To exercise the permission-rejection paths you need to add a `VIEWER` user yourself.

The seed is not fully re-runnable: tenants, the user, the team, and the project are upserts, but the allocation rule, budget, and anomaly are plain `create` calls (`seed.ts:95`, `:107`, `:119`), and `createMany(... skipDuplicates: true)` cannot skip anything because cost line items have generated ids and no natural unique key (`prisma/schema.prisma:112-134`). Each re-run adds another rule, budget, anomaly, and three more cost rows.

## Tests

Four Vitest tests in four files under `tests/` (`npm test` -> `vitest run`). They were not run while writing the docs (no `node_modules`). Two of them import modules that fail to parse (see above), so expect `tests/permissions/allocation-run-permission.test.ts` and `tests/state/allocation-run-transition.test.ts` to fail at import until the comment lines are fixed. See `docs/learning/testing-rationale.md`.
