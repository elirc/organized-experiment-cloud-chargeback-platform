# Architecture Overview

This project is a multi-tenant infrastructure cost allocation and chargeback platform built with Next.js App Router and a layered backend (`route -> middleware -> validation -> service -> repository -> Prisma`).

## Top-Level Folder Map

- `prisma/`
  - Database schema and seed data.
  - Example files: `prisma/schema.prisma`, `prisma/seed.ts`.
- `src/app/`
  - UI pages and REST API route handlers.
  - Example files: `src/app/page.tsx`, `src/app/api/allocation-runs/route.ts`.
- `src/lib/`
  - Cross-cutting infrastructure (auth, middleware, validation, queue, HTTP utilities).
  - Example files: `src/lib/middleware/withRole.ts`, `src/lib/validation/costSchemas.ts`.
- `src/services/`
  - Business logic and orchestration.
  - Example files: `src/services/allocationRunService.ts`, `src/services/reportService.ts`.
- `src/repositories/`
  - Tenant-scoped database access.
  - Example files: `src/repositories/costLineItemRepository.ts`, `src/repositories/reportRepository.ts`.
- `src/hooks/` and `src/components/`
  - React Query hooks and dashboard components.
  - Example files: `src/hooks/useChargebackReport.ts`, `src/components/dashboard/AllocationRunPanel.tsx`.
- `tests/`
  - Focused tests for RBAC, validation, state transitions, and tenant isolation.
  - Example files: `tests/permissions/allocation-run-permission.test.ts`, `tests/isolation/cost-repository-isolation.test.ts`.
- `docs/`
  - Architecture and learning guides anchored to concrete code paths.

## Layering Rule

1. `src/app/api/**/route.ts` accepts HTTP request.
2. `src/lib/middleware/withAuth.ts` + `src/lib/middleware/withRole.ts` enforces identity and RBAC.
3. `src/lib/validation/*.ts` enforces payload/query boundary.
4. `src/services/*.ts` applies business rules and workflow/state logic.
5. `src/repositories/*.ts` performs tenant-scoped Prisma queries.
6. Prisma models in `prisma/schema.prisma` persist data in PostgreSQL.

## Scope and honesty cap

These guides were expanded about 3.2x overall (4,400 -> ~14,300 words by `wc -w` across all tracked `.md` files), not 5-7x. The thin originals did reach that range - the four architecture docs grew roughly 5-7x each - but the already-long learning docs (`build-journal.md`, `guided-reading-path.md`, `load-bearing-files.md`) grew about 2x, because the repository is 75 tracked files, of which `src/`, `tests/`, and `prisma/` hold 2,383 lines (`wc -l`): 8 route files, 8 services, 8 repositories, and 4 one-assertion tests. Going further would mean narrating the same 8 routes repeatedly. This pass also converted stray Windows-1252 bytes (em dashes and curly quotes that rendered as `�`) in five learning/architecture docs to UTF-8. Every file:line in the expanded sections was checked against the source; code quotes are copied verbatim. "Executed" means run with `node --experimental-strip-types --test` (Node 22.16) in a scratch folder outside the repo; "not run: needs deps" means the code imports `next`, `zod`, `@prisma/client`, or `vitest`, and no `node_modules` exists.

## Size and shape, counted

| Layer | Files | Notes |
| --- | --- | --- |
| `src/app/api/**/route.ts` | 8 | 12 handlers: `GET`+`POST` on allocation-rules, allocation-runs, budgets, cost-line-items; `GET` on anomalies, auth/me, forecasts, reports/chargeback |
| `src/lib/middleware/` | 2 | `withAuth.ts` (28 lines), `withRole.ts` (33 lines) |
| `src/services/` | 8 | `allocationRunService.ts` (116 lines) and `allocationEngineService.ts` (105 lines) carry the logic |
| `src/repositories/` | 8 | every read except `findUserById` (`src/repositories/userRepository.ts:9-14`) takes `tenantId` as its first argument |
| `src/hooks/` + `src/components/` | 3 + 3 | one page, `src/app/page.tsx` |
| `tests/` | 4 | one `it(...)` each |

## Blocking finding: three files do not parse

This is the most important thing to know before running anything. Line 3 of each of these files is inside a `/** ... */` header comment and contains the glob `src/app/api/**/route.ts`:

- `src/lib/http/errors.ts:3` - `* What calls it: Middleware and route handlers throughout \`src/app/api/**/route.ts\`.`
- `src/lib/middleware/withRole.ts:3` - `* What calls it: Every protected route in \`src/app/api/**/route.ts\`.`
- `src/types/domain.ts:3` - `* What calls it: Middleware (\`src/lib/middleware/withAuth.ts\`), services (\`src/services/*.ts\`), and routes (\`src/app/api/**/route.ts\`).`

A block comment ends at the first `*/`, which here is inside `**/`. What follows (`route.ts\`.` and the remaining comment lines) is parsed as code and is a syntax error.

**Executed:** every tracked `.ts` file in the repo was passed through `stripTypeScriptTypes()` from `node:module` (Node 22.16's built-in, SWC-based TypeScript stripper). Exactly these three failed, each with `Expected ';', '}' or <eof>`. The scratch test suite re-asserts this list. The same check over the other two experiment repos in this family found no such failures.

**Consequences (derived from the import graph, not run):**

- Every route file imports `withRole` (seven of eight) or `withAuth` (`src/app/api/auth/me/route.ts:8`). `withAuth` imports `session.ts`, which imports `errors.ts` (`src/lib/auth/session.ts:8`). So no API route can load.
- `src/types/domain.ts` is imported with `import type` everywhere, which bundlers erase without reading the file, so it breaks type-checking (`tsc`, `next build`) rather than runtime.
- Tests: see `../learning/testing-rationale.md` - two of the four import a broken file.

The fix is a one-line wording change in each file (for example `src/app/api/<route>/route.ts`). It is not applied here because these guides only edit documentation.

## Verified findings index

| # | Finding | Evidence | Detailed in |
| --- | --- | --- | --- |
| 1 | Three files fail to parse (above) | `errors.ts:3`, `withRole.ts:3`, `types/domain.ts:3` | this file |
| 2 | A run created with a mid-month `monthStart` is never found by the report | stored raw at `src/services/allocationRunService.ts:66`; report matches by equality on the normalised month at `src/repositories/reportRepository.ts:14` | `request-lifecycle.md` |
| 3 | Anomalies are stored with `detectedAt = now()` but listed by `detectedAt` within the *requested* month, so refreshing a past month returns nothing | `prisma/schema.prisma:223`; `src/repositories/anomalyRepository.ts:36-39` | `domain-model.md` |
| 4 | Cross-tenant references: team/project ids in rules, budgets, and ingested costs are never checked against the caller's tenant, and the related rows are returned via `include` | `src/services/allocationRuleService.ts:26-27`; `src/repositories/allocationRuleRepository.ts:25-28`; `src/repositories/budgetRepository.ts:38-41` | `auth-and-permissions.md` |
| 5 | Rules totalling less than 100% leave the remainder unallocated without reporting it | `src/services/allocationEngineService.ts:47-92` (executed) | `../learning/concepts-demonstrated.md` |
| 6 | Anomaly "historical average" is the same-month average including the item itself; with one item per service nothing is ever flagged, and with two the severity can never exceed LOW | `src/services/anomalyService.ts:15-51` (executed) | `../learning/concepts-demonstrated.md` |
| 7 | `refresh=true` on anomalies inserts duplicates every call | `anomalyService.ts:53`; `anomalyRepository.ts:20-29` (no delete or unique key) | `../learning/flow-traces.md` |
| 8 | A typo'd permission name throws `TypeError` (500), not 403 | `src/lib/middleware/withRole.ts:16-19` (executed against the real `ROLE_MATRIX`) | `auth-and-permissions.md` |
| 9 | The budget service comment promises month normalisation that the code does not do | `src/services/budgetService.ts:12` vs `:18` | `../learning/load-bearing-files.md` |
| 10 | Jobs enqueued before the worker registers are dropped; only one worker can exist | `src/lib/queue/allocationQueue.ts:13-29` (executed) | `../learning/concepts-demonstrated.md` |

## What was executed for this pass

13 tests, 13 passing, run with `node --experimental-strip-types --test`:

- loaded **directly**: `src/lib/auth/roles.ts` (type-only imports) and `src/lib/queue/allocationQueue.ts` (no imports);
- **sliced by line range at test time** (so the shipped text is what runs), with a stand-in for the unparseable `errors.ts`: `withRole.ts:15-22`, `allocationRunService.ts:20-33`, `month.ts:10-22`, `allocationEngineService.ts:22-25` and `:38-104`, `anomalyService.ts:15-51`;
- the parse check described above.

The four Vitest tests were not run: needs deps.
