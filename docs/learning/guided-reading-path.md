# Guided Reading Path

## Step 1 — src/lib/auth/roles.ts
**Why read this:** It defines the permission vocabulary that all protected endpoints rely on.
**What to look for:** How named permissions map to concrete roles in `ROLE_MATRIX`.
**What to trace:** Called by `src/lib/middleware/withRole.ts`; consumed by API routes in `src/app/api/**/route.ts`.
**What a junior would likely miss:** Changing a permission name here without updating route usage creates broken authorization checks.

## Step 2 — src/lib/auth/session.ts
**Why read this:** This is the trust boundary for identity and tenant resolution.
**What to look for:** `requireSession()` deriving role and tenant from DB, not headers.
**What to trace:** Called by `src/lib/middleware/withAuth.ts`; calls `src/repositories/userRepository.ts`.
**What a junior would likely miss:** Accepting `tenantId` from request headers would enable privilege escalation.

## Step 3 — src/lib/middleware/withRole.ts
**Why read this:** Centralized authorization keeps route files thin and reviewable.
**What to look for:** `assertPermission()` and `withRole()` composition over `withAuth()`.
**What to trace:** Called by every API route except `src/app/api/auth/me/route.ts`, which uses `withAuth` directly; calls `src/lib/middleware/withAuth.ts` and `src/lib/auth/roles.ts`. Read line 3 carefully: the `**/` in its header comment ends the comment early, so this file does not currently parse (see `../architecture/README.md`).
**What a junior would likely miss:** Copy-pasting role literals in each route instead of policy names.

## Step 4 — src/lib/validation/costSchemas.ts
**Why read this:** It demonstrates a strict validation boundary at API ingress.
**What to look for:** `ingestCostPayloadSchema` line-item constraints and bounded array size.
**What to trace:** Called by `src/app/api/cost-line-items/route.ts`; parsed payload is passed to `src/services/ingestionService.ts`.
**What a junior would likely miss:** Validating top-level fields only and letting invalid line items through.

## Step 5 — src/repositories/costLineItemRepository.ts
**Why read this:** It shows tenant-scoped query design and aggregate reads.
**What to look for:** Mandatory `tenantId` filters in `findMany` and `groupBy` queries.
**What to trace:** Called by `src/services/ingestionService.ts`, `src/services/reportService.ts`, and `src/services/anomalyService.ts`.
**What a junior would likely miss:** Using `findUnique`/`groupBy` without tenant constraints.

## Step 6 — src/services/allocationEngineService.ts
**Why read this:** This is the chargeback allocation algorithm.
**What to look for:** Rule matching by tags, weight validation, and fallback allocation behavior.
**What to trace:** Called by `src/services/allocationRunService.ts`; calls rule and cost repositories.
**What a junior would likely miss:** Not handling unmatched costs, leading to under-reported allocated totals.

## Step 7 — src/services/allocationRunService.ts
**Why read this:** It models status transitions and async orchestration.
**What to look for:** `assertValidRunTransition()` and `processQueuedAllocationRun()`.
**What to trace:** Called by `src/app/api/allocation-runs/route.ts` and queue worker; calls allocation repositories and engine service.
**What a junior would likely miss:** Allowing invalid status rewinds (e.g., `COMPLETED -> RUNNING`).

## Step 8 — src/lib/queue/allocationQueue.ts
**Why read this:** It demonstrates async job abstraction with a replaceable queue boundary.
**What to look for:** `registerAllocationWorker()` and `enqueueAllocationRun()`.
**What to trace:** Called by `src/services/allocationRunService.ts`; calls registered worker callback.
**What a junior would likely miss:** Assuming in-memory queue durability across process restarts.

## Step 9 — src/repositories/allocationRunRepository.ts
**Why read this:** It encapsulates state persistence and result transaction handling.
**What to look for:** Tenant-aware run lookup and transactional `replaceAllocationResults()`.
**What to trace:** Called by `src/services/allocationRunService.ts`; calls Prisma transaction APIs.
**What a junior would likely miss:** Updating run rows by id only instead of id + tenant scope.

## Step 10 — src/services/reportService.ts
**Why read this:** It composes multiple repositories into a stable reporting contract.
**What to look for:** Behavior when no completed allocation run exists for a month.
**What to trace:** Called by `src/app/api/reports/chargeback/route.ts`; calls report/cost/budget repositories.
**What a junior would likely miss:** Treating missing run data as zero instead of explicit "NO_COMPLETED_RUN" status.

## Step 11 — src/services/anomalyService.ts
**Why read this:** It shows domain logic for operational alerts based on spend trends.
**What to look for:** Per-service average calculation and threshold-based severity assignment.
**What to trace:** Called by `src/app/api/anomalies/route.ts`; calls cost and anomaly repositories.
**What a junior would likely miss:** Running anomaly computations in components rather than backend services.

## Step 12 — src/app/api/allocation-runs/route.ts
**Why read this:** It shows the complete route boundary for async workflow kickoff.
**What to look for:** Validation before service invocation and 202 response semantics.
**What to trace:** Called by `src/hooks/useAllocationRuns.ts`; calls middleware + `createRunAndQueue`.
**What a junior would likely miss:** Returning success as if the allocation work already finished.

## Step 13 — src/hooks/useAllocationRuns.ts
**Why read this:** It demonstrates React Query integration with mutation invalidation.
**What to look for:** Mutation path, query key strategy, and cache invalidations.
**What to trace:** Called by `src/components/dashboard/AllocationRunPanel.tsx`; calls `/api/allocation-runs`.
**What a junior would likely miss:** Failing to invalidate report data after triggering a run.

## Step 14 — prisma/schema.prisma
**Why read this:** It captures tenant boundaries and state model in database design.
**What to look for:** Tenant-owned models, indexes, and enum-backed status fields.
**What to trace:** Used by all repositories through Prisma client; mirrored by service-level assumptions.
**What a junior would likely miss:** Missing tenant composite constraints and indexes needed for isolation and performance.

## Step 0 (added) - read the three broken header comments first

Before step 1, open `src/lib/http/errors.ts`, `src/lib/middleware/withRole.ts`, and `src/types/domain.ts` and look at line 3 of each. All three contain `src/app/api/**/route.ts` inside a `/** ... */` block. A block comment ends at the first `*/`, so the comment stops at `**/` and the rest is parsed as code. This was confirmed by running each file through Node 22.16's built-in TypeScript stripper; only these three files in the repo fail. Fixing the wording is a three-line change and unblocks every route.

## Reading budget, by line range

| Step | File | Read | File length |
| --- | --- | --- | --- |
| 0 | the three files above | line 3 of each | - |
| 1 | `src/lib/auth/roles.ts` | 9-20 | 20 |
| 2 | `src/lib/auth/session.ts` | 12-32 | 32 |
| 3 | `src/lib/middleware/withRole.ts` + `withAuth.ts` | 15-33 + 18-28 | 33 + 28 |
| 4 | `src/lib/validation/costSchemas.ts` | 9-25 | 27 |
| 5 | `src/repositories/costLineItemRepository.ts` | all | 103 |
| 6 | `src/services/allocationEngineService.ts` | 22-105 | 105 |
| 7 | `src/services/allocationRunService.ts` | all | 116 |
| 8 | `src/lib/queue/allocationQueue.ts` | 7-29 | 29 |
| 9 | `src/repositories/allocationRunRepository.ts` | 56-103 | 118 |
| 10 | `src/services/reportService.ts` | 16-51 | 51 |
| 11 | `src/services/anomalyService.ts` | 11-56 | 61 |
| 12 | `src/app/api/allocation-runs/route.ts` | 12-29 | 29 |
| 13 | `src/hooks/useAllocationRuns.ts` | 10-33 | 33 |
| 14 | `prisma/schema.prisma` | 112-194 (cost, rule, run, result) | 246 |

The listed spans come to under 1,000 lines (the files themselves total about 1,030) - the whole backend in two sittings.

## What to look for, in the code

**Step 2** - read the return statement, not just the lookup (`src/lib/auth/session.ts:25-31`):

```ts
  return {
    userId: user.id,
    tenantId: user.tenantId,
    role: user.role,
    email: user.email,
    name: user.name
  };
```

Every downstream tenant filter uses `auth.tenantId` from here. Nothing else in the request can change it.

**Step 7** - the module's last line is a side effect (`src/services/allocationRunService.ts:116`):

```ts
registerAllocationWorker(processQueuedAllocationRun);
```

The worker exists because some route imported this module. In this codebase that is always true before any enqueue, since enqueueing happens inside the same module.

**Step 10** - the "no run" branch keeps raw spend but empties the allocation views (`src/services/reportService.ts:25-35`): `byService: serviceSpend`, `byTeam: []`, `byProject: []`. A consumer that sums `byTeam` gets 0 for a month that has spend, which is why `runStatus: "NO_COMPLETED_RUN"` must be checked first. `CostSummaryCards` shows the status next to the totals (`src/components/dashboard/CostSummaryCards.tsx:31`), which is the minimum.

## Exercise ladder (Goal + Check)

**Junior (steps 0-5)**

1. **Goal:** find every place a role name appears as a string literal outside `roles.ts`. **Check:** grep finds none in `src/app/api/` or `src/services/`; the only other literals are in `tests/permissions/allocation-run-permission.test.ts:8` and the seed (`prisma/seed.ts:26`, via `Role.PLATFORM_ADMIN`).
2. **Goal:** load `roles.ts` without installing anything. **Check:** from the repo root, `node --experimental-strip-types -e "import('./src/lib/auth/roles.ts').then(m => console.log(Object.keys(m.ROLE_MATRIX).length))"` prints `7`. It works because the file's only import is `import type`. Try the same with `errors.ts` and watch it fail on line 3.
3. **Goal:** name the query in `costLineItemRepository.ts` that the isolation test covers and the two it does not. **Check:** covered: `listCostLineItemsByMonth` (`:36-55`); not covered: `listAllCostLineItemsByMonth` (`:57-72`), `aggregateCostByService` (`:74-103`).

**Mid (steps 6-11)**

4. **Goal:** list the three ways a cost item's dollars can end up unallocated. **Check:** (a) no matching rule and no `projectId`; (b) matching rules summing to less than 100%; (c) the whole run fails because some other item's rules exceed 100%.
5. **Goal:** explain the gap between "run COMPLETED" and "report shows it". **Check:** run month stored raw (`allocationRunService.ts:66`) vs equality lookup on the normalised month (`reportRepository.ts:14`).
6. **Goal:** find a GET that writes. **Check:** `GET /api/anomalies?refresh=true` and `GET /api/forecasts?refresh=true`.

**Senior (steps 12-14)**

7. **Goal:** list every schema change needed to make cross-tenant references impossible at the database. **Check:** composite uniques on `Team(tenantId, id)` and `Project(tenantId, id)`, and composite foreign keys from `AllocationRule`, `Budget`, `CostLineItem`, and `AllocationResult`.
8. **Goal:** write the "definition of done" for replacing the in-process queue. **Check:** it covers durability, at-least-once delivery, idempotent processing (`COMPLETED` runs ignore redelivery), and how `PENDING` runs orphaned by a crash are detected.
