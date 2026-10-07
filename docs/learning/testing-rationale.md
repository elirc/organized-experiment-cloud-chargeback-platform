# Testing Rationale

## Test: `rejects VIEWER from triggering allocation`
File: `tests/permissions/allocation-run-permission.test.ts`

Why this matters in production:
- This verifies that read-only roles cannot trigger mutating, high-impact workflows (`runAllocation`).
- It directly protects against privilege escalation bugs introduced during policy refactors.

What a fuller production suite would add:
- Route-level integration tests for `POST /api/allocation-runs` returning 403 with real middleware wiring.
- Matrix tests over every permission in `ROLE_MATRIX` to detect accidental access broadening.

## Test: `rejects line items with non-positive amount`
File: `tests/validation/cost-schema.test.ts`

Why this matters in production:
- Financial systems are only as trustworthy as ingress validation.
- Rejecting invalid amounts catches malformed vendor exports before they contaminate historical reports.

What a fuller production suite would add:
- Boundary tests for max payload size, malformed date strings, and missing nested tags.
- Contract tests for API responses (422 payload shape and error details).

## Test: `rejects COMPLETED -> RUNNING transition`
File: `tests/state/allocation-run-transition.test.ts`

Why this matters in production:
- Allocation runs are audit records; illegal state rewinds break operational and financial trust.
- This test guards the state machine from accidental transition-map regressions.

What a fuller production suite would add:
- Transition table tests covering all valid and invalid edges.
- Integration tests ensuring failed worker executions always end in terminal `FAILED` status.

## Test: `always applies tenantId filter in monthly list query`
File: `tests/isolation/cost-repository-isolation.test.ts`

Why this matters in production:
- Cross-tenant data leakage is a critical security failure for finance data.
- This test ensures repository code keeps tenant isolation in place even after query refactors.

What a fuller production suite would add:
- End-to-end tests with two seeded tenants proving one tenant cannot read another tenant's cost/report records.
- Static analysis or shared repository helper tests to enforce tenant scoping conventions project-wide.

## The suite, counted, and what it needs to run

Four `it(...)` cases in four files, run by `vitest run` with `globals: true` and the `@` alias (`vitest.config.ts:4-15`). None was run while writing these docs: no `node_modules`. The import graph, read file by file, predicts the following once dependencies are installed:

| Test file | Imports | Prediction |
| --- | --- | --- |
| `tests/permissions/allocation-run-permission.test.ts` | `@/lib/middleware/withRole`, `@/lib/http/errors` | **fails at import**: both files have the `**/` comment bug (line 3) |
| `tests/state/allocation-run-transition.test.ts` | `@/services/allocationRunService` -> `@/lib/http/errors` | **fails at import** for the same reason |
| `tests/validation/cost-schema.test.ts` | `@/lib/validation/costSchemas` (Zod only) | should pass |
| `tests/isolation/cost-repository-isolation.test.ts` | `@/repositories/costLineItemRepository` -> `@/lib/db` | should pass if `prisma generate` has run, because `db.ts` constructs `new PrismaClient()` at import (`src/lib/db.ts:14`) even though the test injects a fake client |

The prediction for the first two rests on an executed fact (the three files fail Node's TypeScript stripper with `Expected ';', '}' or <eof>`) plus the assumption that Vitest's esbuild transform applies the same comment rule, which every JavaScript parser does. Not run: needs deps.

## What each test actually proves

**Permission test** (`tests/permissions/allocation-run-permission.test.ts:6-9`) calls `assertPermission("VIEWER", "runAllocation")` directly. It proves the matrix entry, not the route: it would still pass if `src/app/api/allocation-runs/route.ts:17` were changed to `withRole("readReports", ...)`. The executed scratch version of this check also showed that an unknown permission name throws `TypeError`, not `ForbiddenError`.

**Validation test** (`tests/validation/cost-schema.test.ts:5-23`) sends `amount: 0` and expects `parse` to throw. `z.number().positive()` (`src/lib/validation/costSchemas.ts:15`) rejects 0, so the test is meaningful. It uses `.toThrow()` with no error type, so it would also pass if the payload failed for an unrelated reason (for example a typo in `cloudProvider`). Asserting on the Zod issue path (`lineItems.0.amount`) would pin it.

**State test** (`tests/state/allocation-run-transition.test.ts:5-13`) checks one of the 12 forbidden pairs. The executed scratch suite checks all 16 pairs; adding that table to Vitest is a five-line loop.

**Isolation test** (`tests/isolation/cost-repository-isolation.test.ts:5-27`) injects a fake `costLineItem.findMany` and asserts `where.tenantId === "tenant_A"`. It covers one of the three read functions in that repository (`listCostLineItemsByMonth`, `src/repositories/costLineItemRepository.ts:36-55`), and none of the other seven repositories, which import `db` directly and therefore cannot take a fake client without module mocking.

## What is not tested, ranked

Every row is a code path verified by reading; the "executed" column marks behaviour that the scratch suite confirmed.

| # | Missing test | Code | Executed in scratch? |
| --- | --- | --- | --- |
| 1 | Every source file parses | `src/lib/http/errors.ts:3`, `withRole.ts:3`, `types/domain.ts:3` | yes - 3 failures |
| 2 | Report finds a run created with a mid-month date | `allocationRunService.ts:66`, `reportRepository.ts:14` | month normalisation only |
| 3 | Rule referencing another tenant's team is rejected | `allocationRuleService.ts:26-27` | no (needs DB) |
| 4 | Engine: partial weights, unmatched without project, >100% | `allocationEngineService.ts:43-92` | yes |
| 5 | Anomaly detection on realistic data | `anomalyService.ts:15-51` | yes - shows the same-month-average limits |
| 6 | Anomalies listed for the analysed month | `anomalyRepository.ts:36-39` | no (needs DB) |
| 7 | Worker marks run `FAILED` on engine error | `allocationRunService.ts:102-113` | no |
| 8 | `GET ...?refresh=true` is not idempotent | `anomalyRepository.ts:20-29` | no |
| 9 | Full RBAC matrix (7 permissions x 4 roles) | `src/lib/auth/roles.ts:9-17` | partially - VIEWER and TEAM_MANAGER rows |

## The scratch harness, reproducibly

The checks behind the "executed" claims in these docs used three techniques:

1. **Direct import** of files whose imports are all type-only or absent: `src/lib/auth/roles.ts`, `src/lib/queue/allocationQueue.ts`.
2. **Line-range slicing** at test time: the test reads the source file, takes lines N-M, writes them into a temporary module with a stand-in for `errors.ts` (which cannot be imported because it does not parse), and imports that. Because the text is read at run time, a moved or edited line breaks the check instead of silently testing stale code.
3. **Parse check:** `stripTypeScriptTypes()` from `node:module` over every tracked `.ts` file.

Run: `node --experimental-strip-types --test` -> **13 tests, 13 pass, 0 fail.**

## Exercises (Goal + Check)

1. **Junior - Goal:** make the validation test specific. **Check:** it asserts the error's issue path is `["lineItems", 0, "amount"]`; changing `cloudProvider` to `"oracle"` in the payload makes it fail.
2. **Junior - Goal:** add a "VIEWER can read reports" positive case. **Check:** `expect(() => assertPermission("VIEWER", "readReports")).not.toThrow()`.
3. **Mid - Goal:** write missing test #4 in Vitest. **Check:** mock `listActiveAllocationRules` and `listAllCostLineItemsByMonth` with `vi.mock`, and assert the 660/440 split and the 409 on 70% + 40%.
4. **Mid - Goal:** add a parse smoke test. **Check:** a test that imports every module under `src/lib` and `src/services` fails today on `errors.ts` and passes after the comment fix.
5. **Senior - Goal:** design the two-tenant integration test the original rationale asks for. **Check:** it seeds tenants A and B with overlapping team names, creates a rule in B targeting A's team id, and asserts both the rejection (after the fix) and that no response body ever contains a row with A's `tenantId`.
