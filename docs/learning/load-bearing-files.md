# Load-Bearing Files

## src/lib/middleware/withRole.ts
- What it does: Central RBAC enforcement via `assertPermission()` and `withRole()`.
- What calls it: All protected route handlers in `src/app/api/**/route.ts`.
- What it calls: `src/lib/auth/roles.ts`, `src/lib/middleware/withAuth.ts`.
- What would break or become insecure if wrong: Unauthorized users could execute allocation runs, rule writes, or budget changes.
- What a junior engineer would likely miswrite here: Hardcoding role checks in routes instead of permission policy names.

## src/lib/auth/session.ts
- What it does: Authenticates requests and hydrates `AuthContext` with authoritative tenant/role fields.
- What calls it: `src/lib/middleware/withAuth.ts`.
- What it calls: `src/repositories/userRepository.ts`.
- What would break or become insecure if wrong: Tenant spoofing and role escalation if user context is derived from headers.
- What a junior engineer would likely miswrite here: Trusting request payload role/tenant metadata.

## src/services/allocationRunService.ts
- What it does: Owns run lifecycle and status machine (`PENDING -> RUNNING -> COMPLETED/FAILED`).
- What calls it: `src/app/api/allocation-runs/route.ts` and queue callback registration.
- What it calls: `src/lib/queue/allocationQueue.ts`, `src/services/allocationEngineService.ts`, `src/repositories/allocationRunRepository.ts`.
- What would break or become insecure if wrong: Runs get stuck or rewind illegally, breaking auditability and report trust.
- What a junior engineer would likely miswrite here: Updating status directly without transition validation.

## src/services/allocationEngineService.ts
- What it does: Applies allocation rules to monthly cost items and computes output rows.
- What calls it: `src/services/allocationRunService.ts`.
- What it calls: `src/repositories/costLineItemRepository.ts`, `src/repositories/allocationRuleRepository.ts`, `src/lib/time/month.ts`.
- What would break or become insecure if wrong: Chargeback totals become mathematically incorrect (over/under allocation).
- What a junior engineer would likely miswrite here: Ignoring weights above 100% or dropping unmatched costs silently.

## src/repositories/costLineItemRepository.ts
- What it does: Persists and reads cost line items with explicit tenant scoping.
- What calls it: Ingestion, report, anomaly, and forecast services.
- What it calls: Prisma `costLineItem` and `groupBy` operations.
- What would break or become insecure if wrong: Cross-tenant spend leak in listings or service-level aggregates.
- What a junior engineer would likely miswrite here: Missing tenant filter in `groupBy` query.

## src/repositories/allocationRunRepository.ts
- What it does: Persists run status and transactional allocation results.
- What calls it: `src/services/allocationRunService.ts`.
- What it calls: Prisma `allocationRun`, `allocationResult`, and transaction APIs.
- What would break or become insecure if wrong: One tenant could read or mutate another tenant's runs/results.
- What a junior engineer would likely miswrite here: Using `findUnique` by id instead of tenant-aware lookup.

## src/services/reportService.ts
- What it does: Composes run snapshot, raw service spend, and budgets into chargeback output.
- What calls it: `src/app/api/reports/chargeback/route.ts`.
- What it calls: `src/repositories/reportRepository.ts`, `src/repositories/costLineItemRepository.ts`, `src/repositories/budgetRepository.ts`.
- What would break or become insecure if wrong: Finance teams may act on stale or mixed-scope data.
- What a junior engineer would likely miswrite here: Assuming report is valid even without a completed run.

## src/lib/validation/costSchemas.ts
- What it does: Enforces ingestion payload correctness at the API boundary.
- What calls it: `src/app/api/cost-line-items/route.ts`.
- What it calls: Zod runtime validators.
- What would break or become insecure if wrong: Invalid or malicious payloads could corrupt cost datasets.
- What a junior engineer would likely miswrite here: Omitting nested line-item constraints.

## prisma/schema.prisma
- What it does: Defines tenant-owned relational model, status enums, and indexes.
- What calls it: Prisma Client generation used by all repositories.
- What it calls: PostgreSQL datasource configuration.
- What would break or become insecure if wrong: Data shape drift, poor query performance, and weak isolation constraints.
- What a junior engineer would likely miswrite here: Missing composite uniqueness and tenant-focused indexes.

## src/lib/http/errors.ts (added)
- What it does: defines `AppError` and five subclasses with status codes 401, 403, 422, 404, 409 (`errors.ts:7-47`).
- What calls it: `session.ts`, `withRole.ts`, `month.ts`, `allocationRunService.ts`, `allocationRuleService.ts`, `allocationEngineService.ts`, and `response.ts` (via `instanceof AppError`).
- What would break if wrong: everything - and today it *is* wrong. Line 3 of its header comment contains `src/app/api/**/route.ts`, whose `*/` closes the comment, so the file does not parse. Confirmed with Node 22.16's TypeScript stripper. Since `session.ts` imports it (`src/lib/auth/session.ts:8`), no route can authenticate.
- What a junior engineer would likely miswrite here: put a glob with `**/` in a JSDoc block. Use `<route>` placeholders, or a `//` line comment, when documenting paths.

## src/lib/http/response.ts (added)
- What it does: `toErrorResponse()` (`response.ts:11-47`) decides every failure status. Zod errors are 422, not 400.
- What calls it: only `withAuth.ts:25`, which wraps every route.
- What would break if wrong: an `instanceof` check that missed `ZodError` would turn every validation failure into a 500; a branch that echoed unknown error messages would leak Prisma internals. Today the fallback is a fixed message (`:38-46`) - and nothing is logged.

## Line anchors for the original entries

| File | Load-bearing lines |
| --- | --- |
| `src/lib/middleware/withRole.ts` | 15-22 (`assertPermission`), 24-33 (`withRole`) |
| `src/lib/auth/session.ts` | 12-32 |
| `src/services/allocationRunService.ts` | 20-33 (state map), 63-78 (create + enqueue), 84-114 (worker), 116 (registration) |
| `src/services/allocationEngineService.ts` | 43-92 (per-item loop) |
| `src/repositories/costLineItemRepository.ts` | 36-55, 57-72, 74-103 (the three reads) |
| `src/repositories/allocationRunRepository.ts` | 56-64 (tenant-scoped lookup), 66-81 (tenant-scoped update), 83-103 (transactional replace) |
| `src/services/reportService.ts` | 25-35 (no-run branch) |
| `src/lib/validation/costSchemas.ts` | 9-25 |
| `prisma/schema.prisma` | 112-194 |

## Corrections to the original entries

- **`src/repositories/allocationRunRepository.ts`, "One tenant could read or mutate another tenant's runs/results".** True for reads and updates by id - `getAllocationRunById()` uses `findFirst` with `{ id, tenantId }` (`:56-64`) and `updateAllocationRunStatus()` uses `updateMany` with the same pair (`:66-81`). But `updateMany` returns a count, and `transitionRunStatus()` ignores it (`src/services/allocationRunService.ts:52-60`); a mis-scoped update would succeed silently with `count: 0` rather than fail.
- **`src/services/allocationEngineService.ts`, "Ignoring weights above 100% or dropping unmatched costs silently".** Weights above 100% are guarded (`:49-54`). Unmatched costs *without* a `projectId` are still dropped - with only a counter in `summaryJson` - and partial weights below 100% drop the remainder without even the counter. Executed; see `concepts-demonstrated.md`.
- **`src/services/budgetService.ts`** (not in the original list) promises something it does not do. Line 12: `// ⚠️ SENIOR NOTE: service-layer month normalization prevents two APIs from storing equivalent months with different timestamps.` Line 18: `monthStart: new Date(input.monthStart),` - no normalization. Budgets are read by month *range* (`src/repositories/budgetRepository.ts:33-36`), so they are still found; the stored timestamps just vary.

## Code that nothing calls

Found by grepping each export across `src/` and `tests/`:

| Export | Defined at | Note |
| --- | --- | --- |
| `monthQuerySchema` | `src/lib/validation/reportSchemas.ts:9` | header says three routes use it; none do |
| `listAllocationResultsByRun` | `src/repositories/allocationRunRepository.ts:105` | the only query that would show per-item results |
| `useCurrentSession` | referenced in `src/app/api/auth/me/route.ts:3` | the hook file does not exist |
| `/api/auth/me` | `src/app/api/auth/me/route.ts:10` | no hook or component calls it |

## Exercises (Goal + Check)

1. **Junior - Goal:** for each file in this list, name one test that would fail if it broke. **Check:** you can name a test only for `withRole.ts`, `allocationRunService.ts` (state map only), `costLineItemRepository.ts` (one query), and `costSchemas.ts`; the rest have none.
2. **Mid - Goal:** make `transitionRunStatus()` notice a zero-row update. **Check:** it throws when `updateMany` returns `{ count: 0 }`.
3. **Senior - Goal:** rank these files by blast radius. **Check:** `errors.ts` is first today (it blocks everything); after the fix, `session.ts` (identity for every request) and the repositories' `tenantId` filters lead.
