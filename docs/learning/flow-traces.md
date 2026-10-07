# Flow Traces

## Flow: Cost Ingestion Happy Path
1. src/app/page.tsx — user triggers ingestion workflow from dashboard context (future UI action).
2. src/hooks/useAllocationRuns.ts — `apiFetch()` pattern demonstrates authenticated API calls.
3. src/app/api/cost-line-items/route.ts — `POST` route handler.
4. src/lib/middleware/withAuth.ts — authenticates via `requireSession()`.
5. src/lib/middleware/withRole.ts — enforces `ingestCosts` permission.
6. src/lib/validation/costSchemas.ts — `ingestCostPayloadSchema.parse()` validates line items.
7. src/services/ingestionService.ts — `ingestCostLineItems()`, normalizes and maps payload.
8. src/repositories/costLineItemRepository.ts — `createManyCostLineItems()` persists tenant-scoped records.
9. Returns 201 with { insertedCount, source }

## Flow: Allocation Run Async Workflow
1. src/components/dashboard/AllocationRunPanel.tsx — user clicks "Run Allocation", calls mutation.
2. src/hooks/useAllocationRuns.ts — `useTriggerAllocationRun()` fires POST `/api/allocation-runs`.
3. src/app/api/allocation-runs/route.ts — route handler validates month and enqueues run.
4. src/lib/middleware/withAuth.ts — validates session.
5. src/lib/middleware/withRole.ts — checks `runAllocation` permission.
6. src/lib/validation/allocationSchemas.ts — `createAllocationRunSchema.parse()`.
7. src/services/allocationRunService.ts — `createRunAndQueue()` creates run + enqueues job.
8. src/repositories/allocationRunRepository.ts — `createAllocationRun()` inserts PENDING run.
9. src/lib/queue/allocationQueue.ts — `enqueueAllocationRun()` invokes registered worker.
10. src/services/allocationRunService.ts — `processQueuedAllocationRun()` transitions RUNNING/COMPLETED.
11. src/services/allocationEngineService.ts — `computeAllocationResults()` computes chargeback rows.
12. src/repositories/allocationRunRepository.ts — `replaceAllocationResults()` writes transactionally.
13. Returns 202 with queued run metadata.

## Flow: Permission Rejection (Viewer Cannot Run Allocation)
1. src/components/dashboard/AllocationRunPanel.tsx — user attempts run action.
2. src/hooks/useAllocationRuns.ts — sends POST request to `/api/allocation-runs`.
3. src/app/api/allocation-runs/route.ts — protected route receives request.
4. src/lib/middleware/withAuth.ts — session resolves authenticated VIEWER.
5. src/lib/middleware/withRole.ts — `assertPermission("VIEWER", "runAllocation")` throws `ForbiddenError`.
6. src/lib/http/response.ts — `toErrorResponse()` maps to 403.
7. Returns 403 with { error: { code: "FORBIDDEN" } }

## Flow: Invalid Run Transition Rejection
1. src/services/allocationRunService.ts — `transitionRunStatus()` attempts state change.
2. src/repositories/allocationRunRepository.ts — `getAllocationRunById()` loads current status.
3. src/services/allocationRunService.ts — `assertValidRunTransition()` checks transition map.
4. src/lib/http/errors.ts — `ValidationError` constructed for illegal transition.
5. src/services/allocationRunService.ts — caller catches error and marks run FAILED where appropriate.
6. src/repositories/allocationRunRepository.ts — `updateAllocationRunStatus()` writes terminal failure when needed.
7. Returns failure status path without allowing illegal state rewind.

## Flow: Chargeback Report Read
1. src/app/page.tsx — dashboard mounts and loads report hook.
2. src/hooks/useChargebackReport.ts — fires GET `/api/reports/chargeback`.
3. src/app/api/reports/chargeback/route.ts — route handler.
4. src/lib/middleware/withAuth.ts — authenticates user.
5. src/lib/middleware/withRole.ts — enforces `readReports`.
6. src/services/reportService.ts — `getChargebackReport()` composes financial response.
7. src/repositories/reportRepository.ts — `findLatestCompletedRunForMonth()` and allocation aggregates.
8. src/repositories/costLineItemRepository.ts — `aggregateCostByService()` grouped spend.
9. src/repositories/budgetRepository.ts — `listBudgetsByMonth()` for budget context.
10. Returns 200 with report payload consumed by `src/components/dashboard/CostSummaryCards.tsx`.

## Corrections to the flows above

**Cost Ingestion, steps 1-2.** No UI calls the ingestion endpoint. `src/app/page.tsx` renders three components (`:29-31`), none of which posts cost line items, and no hook targets `/api/cost-line-items` (grep across `src/hooks/`). Step 1 already says "future UI action"; read steps 1-2 as "an API client such as curl". The real trace starts at step 3.

**Allocation Run Async Workflow, order.** Middleware runs *before* the handler, not after it (see `../architecture/request-lifecycle.md`), and steps 9-12 happen after the 202 has been sent, in a `setTimeout` callback (`src/lib/queue/allocationQueue.ts:21-28`).

**Invalid Run Transition Rejection, steps 4-7.** `assertValidRunTransition()` throws `ValidationError` (`src/services/allocationRunService.ts:31`), which `transitionRunStatus()` does not catch. Inside the worker, the `catch` at `:102-113` writes `FAILED` directly with `updateAllocationRunStatus()` - it does not consult the transition map, which is how a `PENDING` or `RUNNING` run always reaches a terminal state. Nothing is "returned": the worker has no caller waiting on it. The flow is not reachable from HTTP at all today, because the only callers of `transitionRunStatus()` are inside the worker (`:90` and `:98`).

**Chargeback Report Read, step 10.** `CostSummaryCards` uses only `runStatus`, `byService`, and `byTeam` (`src/components/dashboard/CostSummaryCards.tsx:5-11`). `byProject` and `budgets` are fetched and typed in the hook (`src/hooks/useChargebackReport.ts:20-21`) but rendered nowhere.

## Line anchors

| Flow | Key lines |
| --- | --- |
| Cost ingestion | route `src/app/api/cost-line-items/route.ts:17-23`; schema `src/lib/validation/costSchemas.ts:9-25`; service `src/services/ingestionService.ts:12-34`; repo `src/repositories/costLineItemRepository.ts:27-34` |
| Allocation run | button `src/components/dashboard/AllocationRunPanel.tsx:16-22`; hook `src/hooks/useAllocationRuns.ts:17-33`; route `src/app/api/allocation-runs/route.ts:17-29`; service `src/services/allocationRunService.ts:63-78`, `:84-114`; engine `src/services/allocationEngineService.ts:27-105`; repo `src/repositories/allocationRunRepository.ts:83-103` |
| Permission rejection | `src/lib/middleware/withRole.ts:15-22`; `src/lib/http/response.ts:11-22` |
| Invalid transition | `src/services/allocationRunService.ts:20-61` |
| Report read | hook `src/hooks/useChargebackReport.ts:10-26`; route `src/app/api/reports/chargeback/route.ts:16-22`; service `src/services/reportService.ts:16-51`; repos `src/repositories/reportRepository.ts:9-57`, `costLineItemRepository.ts:74-103`, `budgetRepository.ts:28-43` |

## Flow: What the engine does with the seed data (executed)

The engine's loop (`src/services/allocationEngineService.ts:38-104`) was sliced from the file and run on rows shaped like the two seeded Acme cost items and the seeded rule:

1. `tagsMatch("team", "FinOps", tags)` (`:22-25`) is true for both items - the seed tags are `{ team: "FinOps", project: "Observability Platform", env: "prod" }` (`prisma/seed.ts:65`, `:77`).
2. `weightSum` = 100 for each item, which passes the `> 100.0001` guard (`:47-54`).
3. Each item produces one row: `allocationPercent: 100`, `allocatedAmount` equal to the item amount (`:77-92`), with *both* `allocatedTeamId` and `allocatedProjectId` set because the seeded rule targets both (`prisma/seed.ts:102-103`).
4. Summary: `evaluatedLineItems: 2`, `totalInputAmount: 3600.2`, `totalAllocatedAmount: 3600.2`, `unmatchedLineItems: 0`.

The Beta tenant's VM row never enters this computation: the engine loads cost items with `listAllCostLineItemsByMonth(tenantId, window)` (`:34`), and the run's `tenantId` comes from the caller's session.

## Flow: A rule set that does not add up to 100% (executed)

Same loop, one cost item of 1100.00, one matching rule at 60%:

1. `weightSum` is 60 - below the guard, so no error.
2. One result row of 660 (`:79`).
3. The loop `continue`s to the next item. The remaining 440 is not allocated anywhere, and because the item *did* match a rule, `unmatchedCount` is not incremented (`:58-59` only count items with zero matches).
4. The only trace is in `summaryJson`: `totalInputAmount - totalAllocatedAmount = 440`.

The fallback-to-project path (`:61-72`) runs only for items with **no** matching rule. A cost item with no matching rule and no `projectId` (like the Beta VM row) produces no result rows at all - executed: 0 rows, `unmatchedLineItems: 1`, `totalAllocatedAmount: 0`. Executed in the same test: `matchedRules` in the summary is `rules.length` (`:99`), i.e. the number of *active rules loaded*, not the number that matched - 2 active rules, 0 matches, `matchedRules: 2`.

## Flow: Who can see "Run Allocation"

`AllocationRunPanel` renders the button for everyone (`src/components/dashboard/AllocationRunPanel.tsx:16-22`); there is no role check in the UI and no `/api/auth/me` call in any hook (the route header at `src/app/api/auth/me/route.ts:3` names `src/hooks/useCurrentSession.ts`, which does not exist). A VIEWER who clicks it gets a 403 from `withRole`. The mutation has no `onError`, and the panel never reads `runMutation.error`, so the click appears to do nothing.

## Exercises (Goal + Check)

1. **Junior - Goal:** trace a `POST /api/cost-line-items` with curl and name every file it touches. **Check:** route -> `withRole.ts` -> `withAuth.ts` -> `session.ts` -> `userRepository.ts` -> `roles.ts` -> `costSchemas.ts` -> `ingestionService.ts` -> `costLineItemRepository.ts` -> `db.ts`; errors exit through `response.ts`.
2. **Junior - Goal:** say which tenant's data a run computes over. **Check:** `auth.tenantId` from the user row (`session.ts:27`), passed through `createRunAndQueue()` into the job (`allocationRunService.ts:72`).
3. **Mid - Goal:** reproduce the 60% leak in the existing test style. **Check:** a Vitest test with a mocked rule repository asserting `results[0].allocatedAmount === 660` and the summary gap; then decide whether the remainder should fall back to `costItem.projectId`.
4. **Mid - Goal:** surface the 403 on "Run Allocation". **Check:** the panel shows the server message (`Role VIEWER cannot perform runAllocation`) after a VIEWER click.
5. **Senior - Goal:** decide what `byTeam` and `byProject` mean when one result row carries both ids. **Check:** a one-paragraph contract plus a report test that proves totals are not double-counted by any consumer.
