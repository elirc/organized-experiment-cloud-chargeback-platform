# Domain Model

```mermaid
erDiagram
  Tenant ||--o{ User : has
  Tenant ||--o{ Team : has
  Tenant ||--o{ Project : has
  Team ||--o{ Project : owns
  Tenant ||--o{ CostLineItem : owns
  Project ||--o{ CostLineItem : maps
  Tenant ||--o{ AllocationRule : owns
  Tenant ||--o{ AllocationRun : owns
  AllocationRun ||--o{ AllocationResult : produces
  CostLineItem ||--o{ AllocationResult : allocates
  Team ||--o{ AllocationResult : receives
  Project ||--o{ AllocationResult : receives
  Tenant ||--o{ Budget : owns
  Tenant ||--o{ Anomaly : owns
  CostLineItem ||--o{ Anomaly : flags
  Tenant ||--o{ Forecast : owns
```

## Entity Ownership Map

- `Tenant`
  - Schema/model: `prisma/schema.prisma` (`model Tenant`)
  - Primary service owner: `src/services/allocationRunService.ts` (`createRunAndQueue`, `processQueuedAllocationRun`)
- `User`
  - Schema/model: `prisma/schema.prisma` (`model User`)
  - Primary service owner: `src/lib/auth/session.ts` (`requireSession`)
- `Team`
  - Schema/model: `prisma/schema.prisma` (`model Team`)
  - Primary service owner: `src/services/allocationRuleService.ts` (rule targeting by `targetTeamId`)
- `Project`
  - Schema/model: `prisma/schema.prisma` (`model Project`)
  - Primary service owner: `src/services/allocationEngineService.ts` (fallback project allocation)
- `CostLineItem`
  - Schema/model: `prisma/schema.prisma` (`model CostLineItem`)
  - Primary service owner: `src/services/ingestionService.ts` (`ingestCostLineItems`)
- `AllocationRule`
  - Schema/model: `prisma/schema.prisma` (`model AllocationRule`)
  - Primary service owner: `src/services/allocationRuleService.ts` (`createRule`, `listRules`)
- `AllocationRun`
  - Schema/model: `prisma/schema.prisma` (`model AllocationRun`)
  - Primary service owner: `src/services/allocationRunService.ts` (`assertValidRunTransition`, `processQueuedAllocationRun`)
- `AllocationResult`
  - Schema/model: `prisma/schema.prisma` (`model AllocationResult`)
  - Primary service owner: `src/services/allocationEngineService.ts` (`computeAllocationResults`)
- `Budget`
  - Schema/model: `prisma/schema.prisma` (`model Budget`)
  - Primary service owner: `src/services/budgetService.ts` (`createBudgetEntry`, `getBudgetsForMonth`)
- `Anomaly`
  - Schema/model: `prisma/schema.prisma` (`model Anomaly`)
  - Primary service owner: `src/services/anomalyService.ts` (`detectAnomaliesForMonth`)
- `Forecast`
  - Schema/model: `prisma/schema.prisma` (`model Forecast`)
  - Primary service owner: `src/services/forecastService.ts` (`generateForecastForMonth`)

## Relations the diagram leaves out

The ER diagram above omits four optional relations that matter for isolation (all read from `prisma/schema.prisma`):

```mermaid
erDiagram
  Team ||--o{ AllocationRule : "targetTeamId (optional)"
  Project ||--o{ AllocationRule : "targetProjectId (optional)"
  Team ||--o{ Budget : "teamId (optional)"
  Project ||--o{ Budget : "projectId (optional)"
```

`AllocationRule.team`/`.project` are declared at `schema.prisma:148-149`, `Budget.team`/`.project` at `:207-208`. Like every relation in the schema, they reference `id` alone - not `(tenantId, id)` - which is why a rule or budget can point at another tenant's team (see `auth-and-permissions.md`). There is also no `AllocationRun -> User` relation: `initiatedByUserId` (`:161`) is a plain string with no foreign key.

## Line map

| Model | Lines | Tenant-related constraints |
| --- | --- | --- |
| `Tenant` | `schema.prisma:40-55` | - |
| `User` | `:57-71` | `@@unique([tenantId, email])`, `@@index([tenantId, role])` |
| `Team` | `:73-89` | `@@unique([tenantId, name])` |
| `Project` | `:91-110` | `@@unique([tenantId, name])` |
| `CostLineItem` | `:112-134` | indexes only: `[tenantId, usageDate]`, `[tenantId, service]` |
| `AllocationRule` | `:136-154` | index `[tenantId, isActive]` |
| `AllocationRun` | `:156-173` | index `[tenantId, monthStart, status]` |
| `AllocationResult` | `:175-194` | index `[tenantId, runId]` |
| `Budget` | `:196-213` | index `[tenantId, monthStart]` |
| `Anomaly` | `:215-231` | index `[tenantId, detectedAt]` |
| `Forecast` | `:233-246` | index `[tenantId, monthStart]` |

Only three models have a unique key beyond `id`. Notably absent: a unique key on cost line items (so re-ingesting the same vendor file doubles spend), on `Forecast(tenantId, monthStart)` (which the repository's own note at `src/repositories/forecastRepository.ts:20` asks for), and on `Budget(tenantId, targetType, teamId|projectId, monthStart)` (which `src/repositories/budgetRepository.ts:23` says is the prerequisite for an upsert).

## Money and percentages

| Field | Type | Where it is computed |
| --- | --- | --- |
| `CostLineItem.amount` | `Decimal(12, 2)` (`:121`) | ingested as a JS number (`src/lib/validation/costSchemas.ts:15`) |
| `AllocationRule.weightPercent` | `Decimal(5, 2)` (`:142`) | validated `> 0` and `<= 100` (`allocationSchemas.ts:14`) |
| `AllocationResult.allocationPercent` / `allocatedAmount` | `Decimal(5, 2)` / `Decimal(12, 2)` (`:182-183`) | `(Number(costItem.amount) * percent) / 100` - a float (`src/services/allocationEngineService.ts:79`) |
| `Budget.amount`, `alertThresholdPct` | `Decimal(12, 2)`, `Decimal(5, 2)` (`:203-204`) | client input |
| `Forecast.*` | `Decimal(12, 2)` (`:237-240`) | `total * 1.08`, `* 0.9`, `* 1.15` (`src/services/forecastService.ts:16-19`) |

Every computation converts `Decimal` to a JS `Number` first (`Number(costItem.amount)`, `Number(rule.weightPercent)`), does float math, and lets Postgres round on insert. **Executed:** with the engine loop sliced from the file, a 0.10 cost at 33.33% produces `allocatedAmount: 0.03333`, which a `Decimal(12, 2)` column would round to 0.03 on insert (rounding by Postgres is inferred from the column type, not run). Summed over many rows, per-row rounding means `sum(allocatedAmount)` in the database can differ from the `totalAllocatedAmount` the engine records in `summaryJson` (computed from unrounded floats, `allocationEngineService.ts:91`). The forecast on the seed's March data, also executed: total 3600.20 -> predicted 3888.22, low 3499.39, high 4471.45.

`AllocationRule.weightPercent` is also the sort key for rule evaluation (`orderBy: [{ weightPercent: "desc" }]`, `src/repositories/allocationRuleRepository.ts:41`), although the engine applies *every* matching rule, so the order affects only result-row order, not amounts.

## The allocation run state machine

`src/services/allocationRunService.ts:20-25`:

```ts
const VALID_RUN_TRANSITIONS: Record<AllocationRunStatus, AllocationRunStatus[]> = {
  PENDING: ["RUNNING", "FAILED"],
  RUNNING: ["COMPLETED", "FAILED"],
  COMPLETED: [],
  FAILED: []
};
```

```mermaid
stateDiagram-v2
  [*] --> PENDING : createAllocationRun
  PENDING --> RUNNING : processQueuedAllocationRun
  RUNNING --> COMPLETED
  PENDING --> FAILED
  RUNNING --> FAILED
```

**Executed:** all 16 (from, to) pairs were tried against `assertValidRunTransition()` sliced from lines 27-33. The four edges above are accepted; the other 12 throw a 422 `ValidationError` - including every same-state pair (`PENDING -> PENDING` etc.), unlike many state machines that treat same-state as a no-op.

One write path skips the machine on purpose: the failure handler calls `updateAllocationRunStatus()` directly with `FAILED` (`allocationRunService.ts:106-112`). That is what guarantees a terminal state, but it also means the handler would overwrite *any* status, including `COMPLETED`, if it ran for a run that was already finished. With the in-process queue each run is enqueued exactly once (`:71-75`), so this cannot happen today; with a durable at-least-once queue (the migration the build journal anticipates), a redelivered job would fail its `PENDING -> RUNNING` transition and then mark a completed run `FAILED`.

## Finding - anomalies are filed under the month they were detected, not the month of the spend

`Anomaly.detectedAt` defaults to `now()` (`schema.prisma:223`); `createAnomalies()` never sets it (`src/repositories/anomalyRepository.ts:20-29`). `listAnomaliesByMonth()` filters on `detectedAt` within the requested month window (`anomalyRepository.ts:36-39`). So:

- `GET /api/anomalies?monthStart=2026-03-01T00:00:00.000Z&refresh=true` run in October analyses March's cost items, inserts the anomalies with an October `detectedAt`, then lists anomalies *detected in March* - and returns none of the ones it just created.
- Those anomalies instead appear when listing the current month, next to anomalies for unrelated months.
- The seeded anomaly (`prisma/seed.ts:119-128`) gets the seed run's timestamp, so it is visible only when the dashboard month equals the month you ran the seed.

*Verified by reading* the three locations cited; not run (needs Prisma). The fix is to filter on the related cost item's `usageDate` (`costItem: { usageDate: { gte, lt } }`) or to store the analysed month on the anomaly.

## The seed, as data

| Record | Id / key | Notable values |
| --- | --- | --- |
| Tenants | `tenant_acme`, `tenant_beta` | `seed.ts:6-16` |
| User | generated cuid | the only user; Acme `PLATFORM_ADMIN`, `admin@acme.dev` (`:18-29`) |
| Team | `team_acme_finops` | cost center `CC-100` |
| Project | `project_acme_observability` | team FinOps, `CC-100-OBS` |
| Cost items | generated | Acme EC2 2500.20 (2026-03-02), Acme RDS 1100.00 (2026-03-03), Beta VM 555.50 (2026-03-04, no project) |
| Rule | generated | `team = FinOps`, 100%, targets both the team and the project (`:95-105`) |
| Budget | generated | Acme project, March 2026, 5000, alert at 90% |
| Anomaly | generated | MEDIUM on the first Acme cost item `findFirstOrThrow` returns (`:118`) - not guaranteed to be the EC2 row, since no `orderBy` is given |

**Executed:** the engine loop on the two Acme rows and the seeded rule yields 2 result rows at 100% each and `totalAllocatedAmount === totalInputAmount === 3600.2`. Because the seeded rule targets *both* a team and a project, each result row carries both ids, so the same dollars appear in the report's `byTeam` and `byProject` arrays - those arrays are two views of one set of rows, not additive.

## Exercises (Goal + Check)

1. **Junior - Goal:** name the three models that have a composite unique key. **Check:** `User`, `Team`, `Project` (`schema.prisma:69`, `:87`, `:108`).
2. **Junior - Goal:** predict `assertValidRunTransition({ from: "FAILED", to: "PENDING" })`. **Check:** throws `Invalid run transition: FAILED -> PENDING` (422) - terminal states have empty arrays.
3. **Mid - Goal:** explain why a March report run in October shows no anomalies after refresh. **Check:** your answer names `detectedAt` default `now()` and the `detectedAt` filter in `anomalyRepository.ts:36-39`.
4. **Mid - Goal:** add a natural key to cost line items. **Check:** a migration with `@@unique([tenantId, cloudProvider, externalResourceId, usageDate, service])` (or your justified variant) and ingestion that reports skipped duplicates; re-running the seed no longer adds rows.
5. **Senior - Goal:** make money math exact. **Check:** the engine computes in integer cents (or Prisma `Decimal`), distributes rounding remainders deterministically, and a test asserts `sum(allocatedAmount) === amount` for a 3-way 33.33/33.33/33.34 split of 0.10.
