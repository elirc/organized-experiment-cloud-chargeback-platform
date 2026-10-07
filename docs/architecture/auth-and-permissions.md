# Auth and Permissions

Session is verified in `src/lib/auth/session.ts` (`requireSession`, lines 12-32), and the role check fires in `src/lib/middleware/withRole.ts` (`assertPermission`, lines 15-22) before the request reaches business handlers. (Line ranges corrected in this pass; they previously read "around 12-30" and "around 15-24".)

> **Before you rely on any of this:** `withRole.ts` and the error classes it throws (`src/lib/http/errors.ts`) currently fail to parse because their header comments contain `**/`. See `README.md` in this folder. The behaviour below is what the code says once those comment lines are fixed.

## Auth Flow

- The request enters route handlers such as `src/app/api/allocation-runs/route.ts`.
- `withRole("runAllocation", ...)` wraps handlers and internally calls `withAuth` in `src/lib/middleware/withAuth.ts`.
- `withAuth` resolves identity via `requireSession` (`src/lib/auth/session.ts`) using the `x-user-id` header and database lookup in `src/repositories/userRepository.ts`.
- On failure, `toErrorResponse` in `src/lib/http/response.ts` maps auth/permission errors to 401/403 JSON responses.

## RBAC Matrix

Role rules are centralized in `src/lib/auth/roles.ts` (`ROLE_MATRIX`).

- `runAllocation`: `PLATFORM_ADMIN`, `FINOPS_ANALYST`
- `manageRules`: `PLATFORM_ADMIN`, `FINOPS_ANALYST`
- `manageBudgets`: `PLATFORM_ADMIN`, `FINOPS_ANALYST`, `TEAM_MANAGER`
- `ingestCosts`: `PLATFORM_ADMIN`, `FINOPS_ANALYST`
- `readReports`: all roles including `VIEWER`
- `readAnomalies`: `PLATFORM_ADMIN`, `FINOPS_ANALYST`, `TEAM_MANAGER`
- `readForecasts`: all roles including `VIEWER`

## Multi-Tenant Isolation

Tenant isolation is first-class and enforced in repositories.

- Example read isolation: `src/repositories/costLineItemRepository.ts` (`listCostLineItemsByMonth`) scopes by `where: { tenantId, usageDate ... }`.
- Example state lookup isolation: `src/repositories/allocationRunRepository.ts` (`getAllocationRunById`) uses `findFirst` with both `id` and `tenantId`.
- Example aggregate isolation: `src/repositories/reportRepository.ts` (`aggregateAllocationByProject`) includes `tenantId` in `groupBy.where`.

Every tenant-scoped query includes an inline comment in repository files explaining why that scope exists.

## Permission Rejection Example

A `VIEWER` hitting `POST /api/allocation-runs` fails in `src/lib/middleware/withRole.ts` before `src/services/allocationRunService.ts` runs. This behavior is unit-tested in `tests/permissions/allocation-run-permission.test.ts`.

## The code, quoted

The whole authentication step is `requireSession()` (`src/lib/auth/session.ts:12-32`):

```ts
export async function requireSession(request: NextRequest): Promise<AuthContext> {
  const userId = request.headers.get("x-user-id");

  if (!userId) {
    throw new UnauthorizedError("Missing x-user-id header");
  }

  const user = await findUserById(userId);
  if (!user) {
    throw new UnauthorizedError("Invalid user session");
  }
```

and the whole authorization step is `assertPermission()` (`src/lib/middleware/withRole.ts:15-22`):

```ts
export function assertPermission(role: Role, permission: PermissionName) {
  const allowedRoles = ROLE_MATRIX[permission];

  // ⚠️ SENIOR NOTE: deny-by-default matters; undefined permission entries should never be treated as allow.
  if (!allowedRoles.includes(role)) {
    throw new ForbiddenError(`Role ${role} cannot perform ${permission}`);
  }
}
```

`withRole()` (`withRole.ts:24-33`) composes the two: it returns `withAuth(async (request, auth) => { assertPermission(auth.role, permission); return handler(request, auth); })`, and `withAuth()` (`src/lib/middleware/withAuth.ts:18-28`) wraps everything in one `try/catch` that hands any error to `toErrorResponse()` (`src/lib/http/response.ts:11-47`).

### What "derived from the DB, not headers" does and does not mean

Stage 4 of the build journal says role and tenant come from the database, not from request headers. That is true for **role and tenant**: `requireSession()` returns `user.tenantId` and `user.role` from the row (`session.ts:25-31`). It is not true for **identity**: the user id itself is a plain, unsigned request header (`session.ts:13`), and the browser sends whatever `NEXT_PUBLIC_DEMO_USER_ID` was baked into the bundle (`src/lib/http/client.ts:7` and `:31`). Anyone who learns a user id can act as that user, with that user's tenant and role. The comment at `client.ts:30` says as much ("this placeholder header simulates session auth"). So the protection is against *escalating* a known identity, not against *impersonating* one. Ids are `cuid()`s (`prisma/schema.prisma:58`), which makes guessing hard but is not authentication.

## RBAC matrix, executed

`src/lib/auth/roles.ts` imports only a type, so it was loaded directly with `node --experimental-strip-types`. Assertions that passed:

- 7 permissions exist.
- `VIEWER` appears in exactly two: `readReports`, `readForecasts`.
- `TEAM_MANAGER` appears in exactly four: `manageBudgets`, `readReports`, `readAnomalies`, `readForecasts`.

Route-by-route, from reading each route file:

| Route | Method | Permission | Roles allowed |
| --- | --- | --- | --- |
| `/api/allocation-rules` | GET | `readReports` (`src/app/api/allocation-rules/route.ts:12`) | all four |
| `/api/allocation-rules` | POST | `manageRules` (`:17`) | ADMIN, FINOPS |
| `/api/allocation-runs` | GET | `readReports` (`src/app/api/allocation-runs/route.ts:12`) | all four |
| `/api/allocation-runs` | POST | `runAllocation` (`:17`) | ADMIN, FINOPS |
| `/api/anomalies` | GET | `readAnomalies` (`src/app/api/anomalies/route.ts:16`) | ADMIN, FINOPS, TEAM_MANAGER |
| `/api/auth/me` | GET | none - `withAuth` only (`src/app/api/auth/me/route.ts:10`) | any authenticated user |
| `/api/budgets` | GET | `readReports` (`src/app/api/budgets/route.ts:17`) | all four |
| `/api/budgets` | POST | `manageBudgets` (`:23`) | ADMIN, FINOPS, TEAM_MANAGER |
| `/api/cost-line-items` | POST | `ingestCosts` (`src/app/api/cost-line-items/route.ts:17`) | ADMIN, FINOPS |
| `/api/cost-line-items` | GET | `readReports` (`:25`) | all four |
| `/api/forecasts` | GET | `readForecasts` (`src/app/api/forecasts/route.ts:16`) | all four |
| `/api/reports/chargeback` | GET | `readReports` (`src/app/api/reports/chargeback/route.ts:16`) | all four |

Two things the table makes visible:

1. **GET can write.** `GET /api/anomalies?refresh=true` inserts anomaly rows (`src/app/api/anomalies/route.ts:21-23` -> `src/services/anomalyService.ts:53`), and `GET /api/forecasts?refresh=true` deletes and recreates the forecast (`src/app/api/forecasts/route.ts:21-23` -> `src/repositories/forecastRepository.ts:19-31`). The forecast write is therefore available to `VIEWER` under a *read* permission. The route header (`forecasts/route.ts:5`) says writes are gated "to reporting roles" - `readForecasts` includes every role.
2. **`TEAM_MANAGER` can write any budget in the tenant.** The route's own note says ownership checks are missing (`src/app/api/budgets/route.ts:24`); nothing ties a manager to a team.

### Finding - a misspelt permission is a 500, not a 403

The senior note in `assertPermission()` says undefined permission entries "should never be treated as allow". They are not - but they are not a clean deny either. **Executed** (the function body sliced from `withRole.ts:15-22`, with the real `ROLE_MATRIX`): `assertPermission("PLATFORM_ADMIN", "runAlocation")` throws `TypeError` (`allowedRoles` is `undefined`, so `.includes` fails). `toErrorResponse()` maps non-`AppError` errors to `500 INTERNAL_SERVER_ERROR` (`response.ts:38-46`). TypeScript's `PermissionName` type prevents this at compile time for literal strings, so it only bites dynamic callers.

## Finding - tenant isolation covers queries, not foreign keys

The repository layer filters every read by `tenantId`. What it never checks is that ids *supplied by the client* belong to the caller's tenant:

- `createRule()` passes `input.targetTeamId` / `input.targetProjectId` straight through (`src/services/allocationRuleService.ts:26-27`). The validation only requires one of them to be a non-empty string (`src/lib/validation/allocationSchemas.ts:15-23`).
- `createBudgetEntry()` passes `input.teamId` / `input.projectId` (`src/services/budgetService.ts:16-17`).
- `ingestCostLineItems()` passes each `item.projectId` (`src/services/ingestionService.ts:16`).

The schema relations are single-column (`team Team? @relation(fields: [targetTeamId], references: [id])`, `prisma/schema.prisma:148`), so the database accepts any existing team or project id from any tenant. Then the reads leak it back: `listAllocationRules()` and `createAllocationRule()` `include: { team: true, project: true }` (`src/repositories/allocationRuleRepository.ts:25-28`, `:48-51`), and `listBudgetsByMonth()` does the same (`src/repositories/budgetRepository.ts:38-41`). A FinOps analyst in tenant B who creates a rule targeting `team_acme_finops` receives Acme's team row (name, cost center) in the 201 response. The seed uses readable fixed ids for exactly these rows (`prisma/seed.ts:32-35`, `:43-46`), so the ids are not secret in a demo database.

A cost line item ingested by tenant B with Acme's `projectId` would also be allocated to that project by the engine's fallback path (`src/services/allocationEngineService.ts:61-71`), though the resulting rows carry tenant B's `tenantId`, so Acme's reports do not see them.

*Verified by reading* the services, repositories, and schema lines cited. Not run (needs Prisma and a database).

Fix shape: composite relations (`@@unique([tenantId, id])` on `Team`/`Project` and `fields: [tenantId, targetTeamId]` on the referencing side), or a service-level existence check `findFirst({ where: { id, tenantId } })` before create.

## Debugging scenarios

**Symptom:** every request from the dashboard returns `401 Invalid user session`.
**Where:** `src/lib/http/client.ts:7`. **Cause:** `NEXT_PUBLIC_DEMO_USER_ID` was not set at build/dev-start time, so the header is the literal `"replace_with_seed_user_id"`, which `findUserById()` (`src/repositories/userRepository.ts:9-14`) cannot find. `NEXT_PUBLIC_*` values are inlined when the bundle is built - restart `next dev` after editing `.env`.

**Symptom:** `401 Missing x-user-id header` from curl.
**Where:** `session.ts:13-17`. **Cause:** the header name is exactly `x-user-id`; there is no cookie fallback.

**Symptom:** a VIEWER sees "No anomalies for this month." even when anomalies exist.
**Where:** `src/app/page.tsx:31` passes only `isLoading` and `data?.items` to `AnomalyTable`; the query's `error` is dropped. **Cause:** `readAnomalies` excludes VIEWER (`roles.ts:15`), the API returns 403, and the table renders its empty state. `CostSummaryCards` does show errors (`src/components/dashboard/CostSummaryCards.tsx:20-22`), so the two panels behave differently for the same 403.

**Symptom:** every route returns a Next.js module/compile error, not JSON.
**Where:** `src/lib/http/errors.ts:3`, `withRole.ts:3`. **Cause:** the `**/` comment issue - see `README.md` in this folder.

## Exercises (Goal + Check)

1. **Junior - Goal:** list which roles can trigger an allocation run and where that is decided. **Check:** `PLATFORM_ADMIN`, `FINOPS_ANALYST`; `src/lib/auth/roles.ts:10`, enforced by `src/app/api/allocation-runs/route.ts:17`.
2. **Junior - Goal:** find the one route that authenticates but does not authorize. **Check:** `src/app/api/auth/me/route.ts:10` uses `withAuth`, not `withRole`.
3. **Mid - Goal:** make `GET ...?refresh=true` impossible for read-only roles. **Check:** move regeneration to `POST` with a write permission; `VIEWER` gets 403 on regeneration and 200 on reads.
4. **Mid - Goal:** close the cross-tenant reference for rules. **Check:** creating a rule with another tenant's `targetTeamId` returns 404 or 422 and inserts nothing; `include` never returns a row whose `tenantId` differs from the caller's.
5. **Senior - Goal:** replace header identity with a signed session. **Check:** a request with a forged `x-user-id` and no valid cookie or token is rejected with 401; the tests keep a way to authenticate (a test-only signer, not an unsigned header).
6. **Senior - Goal:** make permission names un-typo-able at runtime. **Check:** `assertPermission` throws `ForbiddenError` (403) for unknown names, and a matrix test iterates every `ROLE_MATRIX` key x every `Role` value.
