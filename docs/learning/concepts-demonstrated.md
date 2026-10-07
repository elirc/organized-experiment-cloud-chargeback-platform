# Concepts Demonstrated

## Service Layer
Where to look: `src/services/reportService.ts` — `getChargebackReport()` composes multiple repositories and shapes a report contract.
Also see: `src/services/allocationRunService.ts` for workflow orchestration and state transitions.
Risk if wrong: Business rules spread into route handlers, making behavior inconsistent and hard to test.

## Repository Pattern
Where to look: `src/repositories/costLineItemRepository.ts` — tenant-scoped persistence and aggregation queries.
Also see: `src/repositories/allocationRunRepository.ts` for transactional writes.
Risk if wrong: Database logic gets duplicated with inconsistent tenant filters.

## Zod Validation Boundary
Where to look: `src/lib/validation/costSchemas.ts` — `ingestCostPayloadSchema` enforces nested line-item shape.
Also see: `src/app/api/cost-line-items/route.ts` where `.parse()` is executed before service calls.
Risk if wrong: Bad vendor payloads corrupt financial data and surface as downstream reporting bugs.

## Auth Session Flow
Where to look: `src/lib/auth/session.ts` — `requireSession()` resolves identity and tenant from DB.
Also see: `src/lib/middleware/withAuth.ts` for middleware integration and error mapping.
Risk if wrong: Spoofed tenant/role context allows privilege escalation.

## Role-Based Access Control
Where to look: `src/lib/middleware/withRole.ts` — `assertPermission()` enforces policy names.
Also see: `src/lib/auth/roles.ts` for central role matrix.
Risk if wrong: Unauthorized users can execute allocation runs or modify budgets/rules.

## Status/State Transitions
Where to look: `src/services/allocationRunService.ts` — `VALID_RUN_TRANSITIONS` and `assertValidRunTransition()`.
Also see: `tests/state/allocation-run-transition.test.ts` for rejection coverage.
Risk if wrong: Run lifecycle becomes non-auditable and operational dashboards become misleading.

## Auditability via Run Snapshots
Where to look: `src/repositories/allocationRunRepository.ts` — `createAllocationRun()` and `replaceAllocationResults()`.
Also see: `src/services/reportService.ts` selecting latest completed run.
Risk if wrong: Reports cannot be reconciled back to a specific allocation execution.

## Background Job Design
Where to look: `src/lib/queue/allocationQueue.ts` — enqueue/register boundary for async processing.
Also see: `src/services/allocationRunService.ts` `processQueuedAllocationRun()` worker.
Risk if wrong: Synchronous heavy work causes API timeouts and partial updates.

## Multi-Tenancy Isolation
Where to look: `src/repositories/reportRepository.ts` — groupBy queries include `tenantId` in `where`.
Also see: `src/repositories/costLineItemRepository.ts` and `src/repositories/allocationRunRepository.ts` for scoped reads/writes.
Risk if wrong: Cross-tenant financial data leaks and regulatory/compliance exposure.

## Forecasting Placeholder Model
Where to look: `src/services/forecastService.ts` — `generateForecastForMonth()` with persisted snapshot.
Also see: `src/repositories/forecastRepository.ts` for replacement semantics.
Risk if wrong: Forecast outputs are unstable, duplicated, or not reproducible month-over-month.

---

# The concepts in the code, quoted and checked

Each section below quotes the shipped code and says how the claim was verified: **executed** (sliced from the file by line range and run with `node --experimental-strip-types --test`; 13 tests, all passing) or **read**.

## Middleware composition (higher-order functions)

`src/lib/middleware/withRole.ts:24-33`:

```ts
export function withRole(
  permission: PermissionName,
  handler: (request: NextRequest, auth: AuthContext) => Promise<NextResponse>
) {
  return withAuth(async (request, auth) => {
    // Keep authorization at middleware boundary so service functions stay pure and reusable.
    assertPermission(auth.role, permission);
    return handler(request, auth);
  });
}
```

This is plain function composition: `withRole(p, h)` is `withAuth(h')` where `h'` checks `p` then calls `h`. There is no framework middleware involved (no `middleware.ts`), which is why each route file must remember to wrap its export. Every route does (read: all 12 exports are `withRole(...)` or, for `/api/auth/me`, `withAuth(...)`).

Note the claim in the comment, "service functions stay pure": the services take `tenantId` (a string), not the `AuthContext`, except `createRunAndQueue(auth, ...)` (`src/services/allocationRunService.ts:63`), which needs `auth.userId` for `initiatedByUserId`.

## Zod validation boundary - and the query strings it does not cover

Bodies are validated; query strings are not. `src/lib/validation/reportSchemas.ts:9-12` defines `monthQuerySchema`, and its header says report, anomaly, and forecast routes use it - grep finds no importer. Those routes read `monthStart` raw (`src/app/api/reports/chargeback/route.ts:17`) and rely on `toUtcMonthWindow()` to reject garbage (`src/lib/time/month.ts:13-15`). **Executed:** `toUtcMonthWindow("not-a-date")` throws a 422 `ValidationError`, so invalid months are still rejected - just by a different layer than the docs suggest. `limit`/`offset` on `/api/cost-line-items` are not validated by anything (`src/app/api/cost-line-items/route.ts:27-28`).

What the body schemas do enforce, read from `src/lib/validation/costSchemas.ts:9-25`: provider in `aws|azure|gcp`, `amount` positive, `currency` exactly 3 chars, `tags` a string-to-string record, at most 5000 line items per request. What they do not: that `projectId` exists in the caller's tenant, or that `usageDate` falls in any particular range.

## Tenant isolation - reads vs references

Reads: every repository read filters `tenantId` (read: all 8 repository files). Writes: tenant id comes from the session, never the body - `ingestCostLineItems(auth.tenantId, payload)` (`src/app/api/cost-line-items/route.ts:20`). References: not checked. See `../architecture/auth-and-permissions.md` for the cross-tenant `targetTeamId`/`projectId` finding.

The repository functions accept an injectable client - `client: CostLineItemClient = db` (`src/repositories/costLineItemRepository.ts:11` and `:29`) - which is what lets the isolation test pass a fake. Only this one repository does it; the other seven import `db` directly.

## Allocation engine (executed)

The core of `computeAllocationResults()` (`src/services/allocationEngineService.ts:43-54`):

```ts
  for (const costItem of costItems) {
    const tags = (costItem.tags ?? {}) as Record<string, unknown>;
    const matchingRules = rules.filter((rule) => tagsMatch(rule.matchTagKey, rule.matchTagValue, tags));

    const weightSum = matchingRules.reduce((sum, rule) => sum + Number(rule.weightPercent), 0);

    if (weightSum > 100.0001) {
      // Guard at runtime because invalid rule combinations can still happen after independent rule edits.
      throw new ConflictError(
        `Allocation rule configuration exceeds 100% for cost item ${costItem.id}`
      );
    }
```

Executed results (lines 22-25 and 38-104 sliced into a scratch module):

| Scenario | Result |
| --- | --- |
| Seed: 2 Acme items, 1 rule at 100% | 2 rows, totals equal (3600.2) |
| 1 item, 1 matching rule at 60% | 1 row of 660; 440 unallocated; `unmatchedLineItems: 0` |
| 1 item with no matching rule and no `projectId` | 0 rows; `unmatchedLineItems: 1` |
| 2 matching rules at 70% + 40% | throws 409 - fails the **whole run**, not just that item |
| 100.00 at 33.33 / 33.33 / 33.34 | rows 33.33, 33.33, 33.34 |
| 0.10 at 33.33 | row `allocatedAmount: 0.03333` (unrounded float) |
| 2 active rules, none matching | `matchedRules: 2` - the field counts loaded rules |

The guard is per cost item, and one bad item aborts the run. A rule set can be valid for every item seen so far and fail next month when a new tag combination appears.

## Anomaly detection (executed)

`src/services/anomalyService.ts:30-41`:

```ts
  for (const item of costItems) {
    const values = byService.get(item.service) ?? [];
    const average = values.reduce((sum, n) => sum + n, 0) / Math.max(values.length, 1);
    const actual = Number(item.amount);

    // ⚠️ SENIOR NOTE: threshold tuning should be externalized over time to avoid hard-coded alert fatigue.
    if (actual <= average * 1.5) {
      continue;
    }

    const ratio = actual / Math.max(average, 0.01);
    const severity: "LOW" | "MEDIUM" | "HIGH" = ratio > 2.5 ? "HIGH" : ratio > 2 ? "MEDIUM" : "LOW";
```

The file header calls this "rolling monthly averages" (`:2`) and the message says "historical average" (`:49`). The code averages only the requested month's items for that service (`byService` is built from `costItems` of one month, `:15-19`), *including the item being tested*. Consequences, executed:

- One item per service: average equals the item, never flagged. With the seed's one EC2 and one RDS row, refresh detects nothing.
- Two items: the ratio `actual / average` is at most 2 (when the other item is near zero), so `MEDIUM` (> 2) and `HIGH` (> 2.5) are impossible. Executed with amounts 1 and 1,000,000: one anomaly, `LOW`.
- `HIGH` needs at least three items in a service. Executed with 1, 1, 100: one `HIGH`.

Mathematically, the largest possible ratio for n items is n, so the severity bands are really "how many items does this service have".

## Background job (executed)

`src/lib/queue/allocationQueue.ts:13-29` is a module-level variable plus `setTimeout`. Executed against the real file:

- A job enqueued while no worker is registered is dropped without error (`:22-24`).
- `registerAllocationWorker()` replaces the previous worker (`:16`); there is exactly one worker per process.

Not executed but visible in the code: `await worker(job)` inside a `setTimeout` callback (`:27`) has no `catch`. `processQueuedAllocationRun()` catches its own errors, but if the *failure handler's* `updateAllocationRunStatus()` itself throws (say, the database is down), the rejection is unhandled, which on Node 15+ crashes the process by default.

## State machine (executed)

All 16 (from, to) pairs of `VALID_RUN_TRANSITIONS` (`src/services/allocationRunService.ts:20-25`) were checked: 4 allowed, 12 rejected with a 422, including same-state pairs. See `../architecture/domain-model.md` for the diagram and the at-least-once caveat.

## Concept checks (Goal + Check)

1. **Junior - Goal:** find where tenant id enters a write. **Check:** from `auth.tenantId` in the route (for example `src/app/api/budgets/route.ts:26`), never from the request body - `createBudgetSchema` has no `tenantId` field (`src/lib/validation/budgetSchemas.ts:9-17`).
2. **Junior - Goal:** predict anomaly output for three EC2 items of 100, 100, 400. **Check:** average 200, only 400 exceeds 300, ratio 2.0 -> `LOW` (2.0 is not `> 2`). This exact case is in the scratch suite and passes.
3. **Mid - Goal:** make anomaly detection use a real baseline. **Check:** the average comes from prior months' items for the same service (excluding the current item), and the single-item case can be flagged.
4. **Mid - Goal:** wire `monthQuerySchema` into the three GET routes. **Check:** `?monthStart=2026-03-01` (no time) returns 422 from Zod with `details`, not from `month.ts`.
5. **Senior - Goal:** decide the engine's policy for partial weights. **Check:** a written rule ("remainder falls back to `projectId`, else to an explicit UNALLOCATED bucket") and a summary field that makes the remainder visible.
