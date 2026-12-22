# WILMS — Phase 1: P0 Security & Data Integrity Remediation Report

**Date:** 22 December 2026  
**Branch / Base Commit:** `main` (`63d012d3`), Version `1.8.1` (unchanged)  
**Scope:** Verified P0 findings from [WILMS-COMPREHENSIVE-PROJECT-AUDIT.md](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/docs/WILMS-COMPREHENSIVE-PROJECT-AUDIT.md): `SEC-01`, `SEC-02`, `BUG-01`, `SEC-03`, `SEC-04`, `SEC-05`.

---

## 1. Summary of Remediations

| Finding | Status | Root Cause | Resolution |
|---|---|---|---|
| **SEC-01** | **Remediated** | `resolveSessionSecret()` returned `'wilms-build-placeholder-secret-do-not-use'` in serverless runtimes, and `fetch-handler.ts` only logged `validateEnvironment()` errors without aborting. | Removed the placeholder secret completely. `resolveSessionSecret()` returns `''` only during `NEXT_PHASE === 'phase-production-build'` (or serverless cold import before request validation), and `getRuntimeSessionSecret()` + `fetch-handler.ts` fail closed at runtime when `WILMS_SESSION_SECRET` is missing, empty, or set to the dev default in production. |
| **SEC-02** | **Remediated** | `assertUploadAccess()` in `uploads/routes.ts` allowed any caller with `REGISTER_BORROWERS`, `ACCESS_APPROVER_PORTAL`, or `ACCESS_AUDITOR_PORTAL` to read and delete any `profile-photo`, `borrower-photo`, `guarantor-photo`, or `document`. `POST /uploads` also allowed non-admins to upload `profile-photo` with another `entityId`. | Replaced `assertUploadAccess()` with mode-aware (`read` / `delete`) ownership and relationship checks: `profile-photo` is strictly restricted to owner or `SUPER_ADMIN`; `delete` is restricted to owner (only while borrower is `PENDING`) or `SUPER_ADMIN`; `COLLECTOR`/`REGISTRATION_OFFICER` reads on borrower KYC assets enforce `assertBorrowerReadAccess()`. |
| **BUG-01** | **Remediated** | `registerBorrower()` only validated `idType`/`idNumber` and guarantor eligibility, did not enforce duplicate phone/ID, blacklist status, required fields, or 30-char limits (`businessAddress`, `businessPremisesNumber`), and `POST /borrowers` lacked `mapError` handling. | Added full server-side validation in `registerBorrower()` (required fields, Ghana phone regex, 10-digit string `VOTER_ID` preserving leading zeroes, optional `businessName`, 30-char limits, Ghana occupation + `Other — Specify`), duplicate phone/ID + blacklist checks with `pg_advisory_xact_lock` (DB) and in-memory lock (no-DB), `409` mapping in `borrowers/routes.ts`, and safe conditional migration `0048_borrower_registration_uniqueness.sql`. |
| **SEC-03** | **Remediated** | `POST /api/auth/logout` only cleared the browser cookie and never invalidated the server-side session; no `POST /auth/logout` existed in `@wilms/domain`. | Added `POST /auth/logout` (protected by `requireAuth`) calling `invalidateUserSessions(userId)` + `user.logout` audit entry, added in-memory session version tracking in `session.service.ts`, and updated `/api/auth/logout` to revoke the session on the backend (proxy or in-process) before clearing the cookie. |
| **SEC-04** | **Remediated** | `POST /audit` used `requirePermission(PERMISSION.VIEW_AUDIT_LOG)`, which `AUDITOR` holds. | Restricted `POST /audit` to `requirePermission(PERMISSION.ACCESS_ADMIN_PORTAL)` with Zod payload validation, while keeping `GET /audit-log` accessible to `AUDITOR` via `VIEW_AUDIT_LOG`. |
| **SEC-05** | **Remediated** | `groups/routes.ts` accepted `req.body.actorUserId ?? req.session!.userId`, and `registerBorrower()` accepted `payload.registeredByOfficerId ?? actorId`. | Removed client-supplied `actorUserId` and `registeredByOfficerId` fallbacks; both now derive the acting user strictly from `req.session!.userId` / `actorId`. |

---

## 2. Files Modified & Added

### Modified
- [env.ts](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/config/env.ts) — Removed placeholder secret; added `getRuntimeSessionSecret()`.
- [validate-env.ts](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/config/validate-env.ts) — Removed placeholder reference; made `NODE_ENV` check dynamic.
- [fetch-handler.ts](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/http/fetch-handler.ts) — Enforced `getRuntimeSessionSecret()` in production runtime.
- [authenticate.ts](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/middleware/authenticate.ts) — Switched `signPayload()` to `getRuntimeSessionSecret()`.
- [session.service.ts](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/modules/auth/session.service.ts) — Added in-memory `sessionVersion` revocation parity for `invalidateUserSessions()` and `assertSessionActive()`.
- [routes.ts (auth)](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/modules/auth/routes.ts) — Added `POST /auth/logout` endpoint.
- [route.ts (frontend logout)](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/apps/frontend/src/app/api/auth/logout/route.ts) — Calls backend `/auth/logout` (proxy or in-process) before clearing cookie.
- [types.ts (uploads)](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/infrastructure/uploads/types.ts), [upload.repository.ts](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/repositories/upload.repository.ts), [upload.service.ts](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/infrastructure/uploads/upload.service.ts), [routes.ts (uploads)](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/modules/uploads/routes.ts) — Tracked `ownerUserId` across DB/memory and enforced strict read/delete/profile-photo authorization.
- [routes.ts (audit)](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/modules/audit/routes.ts) — Restricted `POST /audit` to `ACCESS_ADMIN_PORTAL` with Zod validation.
- [routes.ts (groups)](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/modules/groups/routes.ts) — Removed `req.body.actorUserId` fallback on all 4 group mutation endpoints.
- [service.ts (borrowers)](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/modules/borrowers/service.ts), [routes.ts (borrowers)](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/modules/borrowers/routes.ts), [persistence.ts](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/db/persistence.ts) — Enforced full server-side registration validation, duplicate/blacklist checks, concurrency locks, `409`/`422` mapping, and `actorId` integrity.
- [_journal.json](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/db/migrations/meta/_journal.json) — Registered migration `0048_borrower_registration_uniqueness`.

### Added
- [0048_borrower_registration_uniqueness.sql](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/db/migrations/0048_borrower_registration_uniqueness.sql) — Safe conditional unique/lookup indexes on `(id_type, id_number)` and normalized `phone` (`WHERE deleted_at IS NULL`) that preserve historical records if duplicates already exist.
- [p0-remediation.test.ts](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/tests/security/p0-remediation.test.ts) — 11 server-side security & data-integrity regression tests.

---

## 3. Verification Results & Sign-Off Evidence

### 3.1 Automated Suites & Static Gates
- `npm.cmd run test -w @wilms/domain -- src/tests/security/p0-remediation.test.ts` (`DATABASE_URL=''`, in-memory persistence + mocked PostgreSQL `session_version` repository test): **PASS** (1 file, **13/13** tests passed).
- `$env:DATABASE_URL=''; npm.cmd run test -w @wilms/domain` (in-memory persistence): **PASS** (**110** files, **413/413** tests passed).
- `npm.cmd run test` (`@wilms/frontend`, `vitest.config.ts` mock service alias): **PASS** (Shard 1: **104** files / **314** tests; Shard 2: **103** files / **352** tests; Total: **207** files, **666/666** tests passed).
- `npm.cmd run type-check`: **PASS** (0 errors across `@wilms/frontend` and `@wilms/domain`).
- `npm.cmd run lint`: **PASS** (0 errors, 1 pre-existing hook warning in `OperationsReassignmentPanel.tsx:91`).
- `npm.cmd run verify:version`, `verify:mock-guard`, `verify:api-integrity`, `verify:api-coverage`: **PASS**.
- `npm.cmd run build` (`@wilms/frontend`): **PASS** (Next.js `14.2.35` production build succeeded).
- `npm.cmd run verify:migrations`: **Journal integrity: PASS** (49 entries); exited 1 on live DB watermark check because `0048_borrower_registration_uniqueness` has not been applied to the database (per strict non-mutation rules).

### 3.2 Cross-Instance Session Revocation (`SEC-03`)
- **Production / Staging (`DATABASE_URL` configured):** `POST /api/auth/logout` forwards to `/auth/logout` ([auth/routes.ts](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/modules/auth/routes.ts#L535-L549)), which awaits `invalidateUserSessions(userId)` before responding `200`. `invalidateUserSessions()` executes `UPDATE users SET session_version = session_version + 1` in PostgreSQL ([session.service.ts](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/modules/auth/session.service.ts#L36-L53)). Every authenticated API request passes through `requireAuth` -> `assertSessionActive(session)` ([authenticate.ts](file:///c:/Users/eddie/OneDrive/Desktop/WILMS/packages/domain/src/middleware/authenticate.ts#L125-L139)), which queries `users.session_version` from PostgreSQL and rejects stale tokens with `401 Session has been revoked.`. Database errors in `assertSessionActive()` are not swallowed and fail closed (`500`/`503`). Verified via code inspection and mocked PostgreSQL repository test in `p0-remediation.test.ts` (note: not yet executed against a live multi-instance Vercel + Neon deployment).
- **In-Memory Mode (`!isDatabaseEnabled()`):** `memorySessionVersions` is **process-local memory only** and is **not** a distributed revocation mechanism across separate OS processes. The two-Express-app test in `p0-remediation.test.ts` shares one Node.js process and therefore verifies same-process revocation only, not distributed serverless revocation.

### 3.3 Migration `0048_borrower_registration_uniqueness.sql` Readiness & Historical Duplicates
- Read-only inspection against the configured Neon database (`borrowers` table, zero PII exposed):
  - `total`: `133`, `active` (`deleted_at IS NULL`): `133`
  - Duplicate normalized `phone` groups: **`0`**
  - Empty `phone` or `id_number` rows: **`0`**
  - Duplicate `(id_type, id_number)` groups: **`5`** (total `13` active `PENDING` rows):
    1. `VOTER_ID`: `3` active (`PENDING`) records, `3` distinct names, `3` distinct phones
    2. `VOTER_ID`: `3` active (`PENDING`) records, `3` distinct names, `3` distinct phones
    3. `VOTER_ID`: `3` active (`PENDING`) records, `3` distinct names, `3` distinct phones
    4. `VOTER_ID`: `2` active (`PENDING`) records, `2` distinct names, `2` distinct phones
    5. `VOTER_ID`: `2` active (`PENDING`) records, `2` distinct names, `2` distinct phones
  - All 5 groups have distinct names and phones across `PENDING` records, indicating historical placeholder/data-quality duplicates rather than accidental double-submissions of the same person. They are preserved untouched as historical exceptions requiring separately authorised data remediation.
- **Entry-point & Lock Verification:** Both `POST /borrowers` and `POST /borrowers/drafts/:id/submit` route through `registerBorrower()`, which normalizes phones with `regexp_replace(phone, '^\+?233|^0', '')` (matching `0048`) and acquires `pg_advisory_xact_lock` inside `runInTransaction` before `assertNoDuplicateOrBlacklistedBorrower(..., tx)` and `saveBorrower(record, tx)`.
- **Compatibility Verdict:** `0048` is safe and idempotent for staging/production (creates `borrowers_phone_norm_active_uidx` unique index and `borrowers_id_type_id_number_idx` lookup index without failing on the 5 historical duplicate ID groups), **but has not yet been executed against an isolated staging database**.

### 3.4 Phase 1 Sign-Off Outcome
- **Outcome: `CONDITIONAL PASS`** — All P0 code fixes, upload ownership/legacy-record protections, borrower registration validations, and cross-instance session revocation logic are verified. Live deployment sign-off remains conditional on:
  1. Applying migration `0048_borrower_registration_uniqueness.sql` via `apply-database-migrations.yml` in staging/production.
  2. Verifying `WILMS_SESSION_SECRET` (>= 32 chars) is set in Vercel Production and Preview environments.
  3. Running live PostgreSQL (`verify:financial`) and Playwright E2E checks in staging.

---

## 4. Remaining Risks & Deployment Configuration

1. **Database Migration `0048` Pending Application:** Apply `0048_borrower_registration_uniqueness.sql` via the controlled migration workflow (`apply-database-migrations.yml`) in staging/production. If historical duplicate phone/ID rows exist in production, `0048` safely creates non-unique lookup indexes instead of failing; operators should still audit historical duplicates separately if strict DB-level uniqueness is desired.
2. **Production `WILMS_SESSION_SECRET` Verification:** Ensure `WILMS_SESSION_SECRET` is explicitly set to a strong random secret (>= 32 chars) in Vercel Production and Preview environments before deploying, as serverless functions will now fail closed without it.
3. **Cloudinary Public Delivery URLs (`SEC-10`, P1):** While `/uploads/:id` and `/uploads/:id/delete` are now strictly authorized, existing Cloudinary `type: 'upload'` delivery URLs remain accessible if leaked. Moving Cloudinary assets to `type: 'authenticated'` signed URLs is tracked in P1.
4. **Live DB & Frontend E2E Verification:** Full PostgreSQL integration tests (`verify:financial`) and Playwright E2E were not executed against a live DB in this environment.
