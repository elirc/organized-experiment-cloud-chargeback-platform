# Request Lifecycle

Request: Trigger allocation run for March 2026
1. src/app/api/allocation-runs/route.ts — `POST` handler parses `createAllocationRunSchema` payload.
2. src/lib/middleware/withAuth.ts — resolves session by calling `requireSession`.
3. src/lib/middleware/withRole.ts — checks `runAllocation` permission against `ROLE_MATRIX`.
4. src/lib/validation/allocationSchemas.ts — `createAllocationRunSchema.parse()` validates `monthStart`.
5. src/services/allocationRunService.ts — `createRunAndQueue()` creates `AllocationRun` and enqueues job.
6. src/repositories/allocationRunRepository.ts — `createAllocationRun()` inserts run with `PENDING` status.
7. src/lib/queue/allocationQueue.ts — `enqueueAllocationRun()` executes async worker callback.
8. src/services/allocationRunService.ts — `processQueuedAllocationRun()` transitions status and stores results.
9. src/services/allocationEngineService.ts — `computeAllocationResults()` applies rules to cost items.
10. src/repositories/allocationRunRepository.ts — `replaceAllocationResults()` writes allocation outputs in a transaction.
11. Returns 202 with { item: AllocationRun, message: "Allocation run queued" }

Request: Fetch monthly chargeback report
1. src/app/api/reports/chargeback/route.ts — `GET` extracts `monthStart` query.
2. src/lib/middleware/withAuth.ts — authenticates request and injects `auth` context.
3. src/lib/middleware/withRole.ts — enforces `readReports` permission.
4. src/services/reportService.ts — `getChargebackReport()` orchestrates spend, budget, and allocation snapshot reads.
5. src/repositories/reportRepository.ts — `findLatestCompletedRunForMonth()` fetches completed run snapshot.
6. src/repositories/costLineItemRepository.ts — `aggregateCostByService()` returns grouped raw spend.
7. src/repositories/budgetRepository.ts — `listBudgetsByMonth()` loads budget targets.
8. src/repositories/reportRepository.ts — `aggregateAllocationByTeam()` and `aggregateAllocationByProject()` compute chargeback totals.
9. Returns 200 with { monthStart, runStatus, byService, byTeam, byProject, budgets }

Request: Unauthorized role attempts allocation execution (rejection path)
1. src/app/api/allocation-runs/route.ts — `POST` route receives request.
2. src/lib/middleware/withAuth.ts — session resolves successfully.
3. src/lib/middleware/withRole.ts — `assertPermission()` rejects role not in `runAllocation` policy.
4. src/lib/http/response.ts — `toErrorResponse()` maps `ForbiddenError` to HTTP 403.
5. Returns 403 with { error: { code: "FORBIDDEN", message: ... } }

Request: Invalid cost ingestion payload (rejection path)
1. src/app/api/cost-line-items/route.ts — `POST` route starts request.
2. src/lib/middleware/withAuth.ts — verifies session.
3. src/lib/middleware/withRole.ts — checks `ingestCosts` permission.
4. src/lib/validation/costSchemas.ts — `ingestCostPayloadSchema.parse()` throws on invalid line item.
5. src/lib/http/response.ts — maps `ZodError` to HTTP 422 response.
6. Returns 422 with { error: { code: "VALIDATION_ERROR", details: ... } }

## Corrections to the traces above

**Execution order.** The first trace lists "POST handler parses payload" as step 1 and the middleware as steps 2-3. The code runs in the opposite order: the exported `POST` *is* the middleware. `withRole("runAllocation", handler)` (`src/app/api/allocation-runs/route.ts:17`) returns `withAuth(...)` (`src/lib/middleware/withRole.ts:28`), which calls `requireSession()` first (`src/lib/middleware/withAuth.ts:21`), then `assertPermission()` (`withRole.ts:30`), and only then the handler body that calls `createAllocationRunSchema.parse()` (`allocation-runs/route.ts:19`). Practical consequence: an unauthenticated request with a bad body gets 401, an unauthorised one gets 403, and only an authorised one can get 422.

**What happens before and after the 202.** Steps 7-10 of the first trace do not happen inside the request. `enqueueAllocationRun()` schedules the worker with `setTimeout(..., 5)` (`src/lib/queue/allocationQueue.ts:21-28`) and returns immediately; the route returns 202 with a `PENDING` run (`src/repositories/allocationRunRepository.ts:36-43`). `processQueuedAllocationRun()` runs about 5 ms later in the same Node process, after the response.

**Parallel reads.** In the report trace, steps 5-7 are one `Promise.all` (`src/services/reportService.ts:19-23`), and step 8's two aggregates are a second `Promise.all` (`:37-40`), run only if a completed run exists.

## Line anchors

| Step | File:lines |
| --- | --- |
| auth middleware | `src/lib/middleware/withAuth.ts:18-28` |
| session lookup | `src/lib/auth/session.ts:12-32` -> `src/repositories/userRepository.ts:9-14` |
| role check | `src/lib/middleware/withRole.ts:15-33` |
| error mapping | `src/lib/http/response.ts:11-47` |
| run route | `src/app/api/allocation-runs/route.ts:17-29` |
| run create + enqueue | `src/services/allocationRunService.ts:63-78` |
| worker | `src/services/allocationRunService.ts:84-114`, registered at `:116` |
| engine | `src/services/allocationEngineService.ts:27-105` |
| result replace (transaction) | `src/repositories/allocationRunRepository.ts:83-103` |
| report route | `src/app/api/reports/chargeback/route.ts:16-22` |
| report service | `src/services/reportService.ts:16-51` |
| latest completed run | `src/repositories/reportRepository.ts:9-19` |
| ingestion route | `src/app/api/cost-line-items/route.ts:17-23` |
| ingestion schema | `src/lib/validation/costSchemas.ts:9-25` |

## Error mapping

`toErrorResponse()` is the only place failure statuses are decided:

| Thrown | Status | Code | Typical source |
| --- | --- | --- | --- |
| `UnauthorizedError` | 401 | `UNAUTHORIZED` | `session.ts:16`, `:21` |
| `ForbiddenError` | 403 | `FORBIDDEN` | `withRole.ts:20` |
| `NotFoundError` | 404 | `NOT_FOUND` | `allocationRunService.ts:44` (worker only - never reaches HTTP) |
| `ConflictError` | 409 | `CONFLICT` | `allocationEngineService.ts:51-53` (worker only) |
| `ValidationError` | **422** | `VALIDATION_ERROR` | `src/lib/time/month.ts:14`, `allocationRunService.ts:31`, `allocationRuleService.ts:17` |
| `ZodError` | **422** | `VALIDATION_ERROR` + `details` | any `.parse()` in a route |
| anything else | 500 | `INTERNAL_SERVER_ERROR` | Prisma errors, malformed JSON bodies, `TypeError` |

Two codes never reach a client: the worker runs after the response, so its `NotFoundError`/`ConflictError` end up only in `AllocationRun.failureReason` (`allocationRunService.ts:103-112`). If you are debugging "why did my run fail", read that column, not HTTP logs.

## Finding - mid-month `monthStart` creates runs the report can never find

Three lines decide this:

1. `createRunAndQueue()` stores the client's string as-is: `monthStart: new Date(monthStartIso)` (`src/services/allocationRunService.ts:66`). The schema only requires an ISO datetime (`src/lib/validation/allocationSchemas.ts:25-27`).
2. The engine normalises it: `toUtcMonthWindow(monthStartIso)` (`src/services/allocationEngineService.ts:32`), so the run *computes* the right month.
3. The report looks for the run by **equality** on the normalised month start: `where: { tenantId, monthStart, status: "COMPLETED" }` (`src/repositories/reportRepository.ts:11-16`), with `monthStart = window.monthStart` (`src/services/reportService.ts:20`).

**Executed** (`toUtcMonthWindow` sliced from `src/lib/time/month.ts:10-22`): `"2026-03-15T23:30:00.000Z"` normalises to `2026-03-01T00:00:00.000Z`, and the raw `new Date("2026-03-15T00:00:00.000Z")` is a different instant. So `POST /api/allocation-runs` with `{ "monthStart": "2026-03-15T00:00:00.000Z" }` completes successfully and its results are never shown; the report keeps answering `NO_COMPLETED_RUN`. The dashboard is not affected because it always sends the first of the month (`src/app/page.tsx:10-13`) - API clients and scripts are.

The same raw-date pattern exists in `createBudgetEntry()` (`src/services/budgetService.ts:18`), but budgets are read with a range (`src/repositories/budgetRepository.ts:33-36`), so a mid-month budget is still found.

## Request: Refresh anomalies (new trace)

1. `src/hooks/useAnomalies.ts:10-24` - query key `["anomalies", monthStart, refresh]`; with `refresh` true it sends `refresh=true`. (The dashboard passes `false`, `src/app/page.tsx:18`, so the UI never triggers detection.)
2. `src/app/api/anomalies/route.ts:16-26` - `readAnomalies` gate; chooses detect vs list on the flag (`:21-23`).
3. `src/services/anomalyService.ts:11-56` - loads **all** of the month's cost items (`listAllCostLineItemsByMonth`, no pagination), groups by service, flags items above 1.5x their service's same-month average.
4. `src/repositories/anomalyRepository.ts:20-29` - `createMany` of every flagged item, with no deduplication.
5. `src/repositories/anomalyRepository.ts:31-46` - lists anomalies whose `detectedAt` falls in the requested month.

Calling it twice inserts every anomaly twice; calling it for a past month returns none of what it inserted (see `domain-model.md`).

## Debugging scenarios

**Symptom:** "Run Allocation" succeeds, the run list shows `PENDING`, and the report still says `NO_COMPLETED_RUN`.
**Where:** `src/hooks/useAllocationRuns.ts:26-31`. **Cause:** the mutation invalidates the runs and report queries immediately after the 202, while the worker is still pending (5 ms timer, then the computation). The refetch races the worker and can easily complete before the worker does (not measured). Nothing polls afterwards, and the provider sets `staleTime: 30_000` with `refetchOnWindowFocus: false` (`src/app/providers.tsx:14-15`), so the page stays stale until reload.

**Symptom:** a run is `FAILED` with `failureReason` "Allocation rule configuration exceeds 100% for cost item ...".
**Where:** `src/services/allocationEngineService.ts:47-54`. **Cause:** two or more active rules match the same tags and their weights sum above 100. Executed with 70% + 40%: throws 409, which the worker converts to `FAILED`.

**Symptom:** a run stays `PENDING` forever.
**Where:** `src/lib/queue/allocationQueue.ts:21-28`. **Cause candidates:** the process restarted between enqueue and the timer (in-memory job lost - the code's own note at `:26`); or the job was enqueued before `registerAllocationWorker()` ran - **executed:** an enqueue with no registered worker is silently dropped. In this codebase the worker registers at import of `allocationRunService.ts` (`:116`), the same module that enqueues, so the second cause needs an unusual import order to happen.

**Symptom:** `GET /api/cost-line-items?limit=abc` returns 500.
**Where:** `src/app/api/cost-line-items/route.ts:27`. **Cause:** `Number("abc")` is `NaN`, passed to Prisma as `take` (`src/repositories/costLineItemRepository.ts:52`). There is no validation and no upper bound on `limit` either.

**Symptom:** report totals differ from the run's `summaryJson.totalAllocatedAmount` by cents.
**Where:** `allocationEngineService.ts:79` and `:91`. **Cause:** the summary sums unrounded floats; the report sums `Decimal(12, 2)` rows.

## Exercises (Goal + Check)

1. **Junior - Goal:** predict the status for `POST /api/allocation-runs` with no `x-user-id` and an empty body. **Check:** 401 - `requireSession()` throws before the body is read.
2. **Junior - Goal:** find where a failed run's reason is stored. **Check:** `AllocationRun.failureReason` (`prisma/schema.prisma:164`), written at `allocationRunService.ts:111`.
3. **Mid - Goal:** fix the mid-month run bug at the right layer. **Check:** `createRunAndQueue()` stores `toUtcMonthWindow(monthStartIso).monthStart`; a run posted with the 15th is found by the report for that month.
4. **Mid - Goal:** make the dashboard notice run completion. **Check:** `useAllocationRuns` polls (`refetchInterval`) while any run is `PENDING` or `RUNNING`, and invalidates the report when a run flips to `COMPLETED`.
5. **Senior - Goal:** design the durable-queue migration. **Check:** your design makes `processQueuedAllocationRun()` idempotent (a redelivered job for a `COMPLETED` run is a no-op, not a `FAILED` overwrite) and explains where `replaceAllocationResults()`'s delete-then-insert transaction (`allocationRunRepository.ts:88-102`) already helps.
