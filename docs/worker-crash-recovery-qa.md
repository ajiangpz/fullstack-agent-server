# Worker crash recovery QA

## Scope

The 2026-12-28 recovery test used isolated PostgreSQL 16.16 and Redis 7.0.15, two real Nest workers, and the built-in mock AI provider. No live model credentials were used. Worker 1 claimed a synthetic task and was terminated abruptly. The test-only task lease was shortened to 95 seconds (production remains five minutes), retaining BullMQ's normal stalled-job check. Worker 2 received and delayed the same job until lease expiry, then completed it.

Observed result: one assistant message, two DB acquisition attempts, zero business retries, conversation no longer busy. A separate production-built Next.js Chromium workflow logged in, submitted once, rendered the response, and reloaded successfully; it did not simulate the worker crash in the browser.

The crash exposed a stale RUNNING step even though the task completed. On successful lease acquisition only, the same database transaction now marks abandoned RUNNING steps as FAILED and records their completion time and failure cause. Step events are published after the transaction.

## Reproduction

Use isolated synthetic services, never a production database or queue. Start PostgreSQL and Redis from the supplied Docker Compose services, configure local connection settings and the mock provider, generate Prisma, deploy migrations, and build. Start one worker, create an authenticated synthetic conversation/task and wait for PROCESSING plus a RUNNING step. Abruptly stop that worker, then start the second. Wait for the original job to be redelivered and the DB lease to expire. For a shortened test-only lease, update only the synthetic task in the isolated database using UTC semantics.

Assertions: same BullMQ job identity; COMPLETED task; one assistant message; conversation no longer busy; abandoned RUNNING step becomes FAILED with completion time and interrupted-execution message; no RUNNING trace rows remain.

Focused unit regression: `npm test -- --runInBand task-lease.service.spec.ts`. Full backend verification: `npm test -- --runInBand` and `npm run build` after generating Prisma.

## Verification boundary

Before the trace fix, real worker-crash recovery and the independent browser workflow passed. After the trace fix, backend Jest passed 109 tests across 24 suites and Nest build passed. The final real crash rerun of the trace-fixed code was interrupted by an environment reset and remains outstanding. Original screenshots and full logs were lost; they are not included. This test is not evidence of production stress capacity or exactly-once execution of arbitrary external tools.
