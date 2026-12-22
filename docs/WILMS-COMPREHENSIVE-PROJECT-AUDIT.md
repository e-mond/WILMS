# WILMS — Comprehensive Project Status, Security & Implementation Audit

**Audit Date:** 22 December 2026  
**Target Repository:** `WILMS` (Women’s Interest-Free Loan Management System)  
**Audited Revision:** Branch `main`, Commit `63d012d3` (`Merge pull request #248 from e-mond/feature/registration-business-info-ghana`), Version `1.8.1`  
**Audit Scope:** Full-stack engineering, functional completeness, financial data integrity, security (OWASP Top 10 / ASVS), integrations, UI/UX, document generation, performance, testing, and documentation-vs-code parity.  
**Audit Mode:** Read-only inspection and non-invasive verification. No application source code, database records, or Git history were modified.

---

## A. Executive Summary

WILMS (`v1.8.1`) is a substantial, feature-rich monorepo application (Next.js 14, React 18, TypeScript, Express-over-serverless domain package, Drizzle ORM, Neon PostgreSQL) covering borrower registration, group formation, interest-free loan origination and disbursement, weekly collections, cash reconciliation, expenses, multi-channel notifications, executive reporting, and export generation.

However, **treating WILMS as a live financial operations system**, an independent, evidence-based audit reveals that while core transaction paths (loan creation/disbursement, weekly payment allocation, payment reversal, reconciliation submission/review, borrower update requests) have strong transactional and RBAC foundations, **several critical security, data-integrity, and reporting defects exist** alongside unverified live external integrations.

### Assessment by Dimension

| Dimension | Assessment | Summary of Evidence |
|---|---|---|
| **Overall Implementation Maturity** | **Mature Core / Uneven Edges** | Core lending, collections, reconciliation, and borrower update workflows are genuinely implemented end-to-end. However, several analytics/dashboard widgets, search scopes, DOCX exports, and BullMQ infrastructure are incomplete, hardcoded, or dead code. |
| **Security Posture** | **High Risk (Needs Remediation)** | Confirmed vulnerabilities include a fail-open serverless `WILMS_SESSION_SECRET` placeholder fallback, upload IDOR allowing any `COLLECTOR`/`REGISTRATION_OFFICER`/`APPROVER`/`AUDITOR` to read and delete other users' profile photos and borrower KYC files, audit-log injection by read-only `AUDITOR`, actor spoofing in group routes, client-only logout without server-side session revocation, and 4 auth rate limiters bypassing Redis. |
| **Functional Reliability** | **Moderate-High (with Gaps)** | Server-enforced pesewa arithmetic, `FOR UPDATE` pool locking, optimistic locking, and idempotency keys protect disbursements and payments. Conversely, borrower registration lacks server-side duplicate `phone`/ID/blacklist enforcement and max-length validation on `POST /borrowers`, and several dashboard/report metrics are mathematically broken or hardcoded (e.g., `expectedPesewas = collectedPesewas` yielding 100% collection rate in analytics). |
| **Code Quality & Architecture** | **Good** | Clean monorepo separation (`@wilms/frontend`, `@wilms/domain`, `@wilms/shared-*`), strict TypeScript (`0` type errors), `0` ESLint errors (`1` hook warning). Some duplicated logic (two incompatible `normalizeGhanaPhone` functions, inconsistent timezone handling). |
| **Testing Maturity** | **High Unit Volume / Mocked Frontend** | `109` domain test files (`400` tests) and `207` frontend test files (`666` tests) pass, **but** frontend Vitest aliases `@/services/index.ts` to `services/index.development.ts` (mocked) and domain tests pass even with `DATABASE_URL=''` via in-memory fallbacks. Live PostgreSQL, E2E Playwright, and external provider integrations were not verified in this environment. |
| **Production Readiness** | **Not Ready (Conditions Required)** | **Not ready for unrestricted live financial operations** until P0 security vulnerabilities (serverless session secret fail-open, upload IDOR/deletion, logout revocation, Redis auth rate limiters, registration server validation/uniqueness) and P1 financial reporting defects are resolved. |

### Top 10 Most Important Findings

1. **[P0 / Critical Security]** Serverless `WILMS_SESSION_SECRET` falls back to a hardcoded public string (`'wilms-build-placeholder-secret-do-not-use'`) without aborting (`packages/domain/src/config/env.ts:11-21`, `packages/domain/src/http/fetch-handler.ts:24-34`).
2. **[P0 / Critical Security]** Upload IDOR and arbitrary deletion: any `COLLECTOR`, `REGISTRATION_OFFICER`, `APPROVER`, or `AUDITOR` can read and delete any user's `profile-photo` or any borrower's KYC document via `POST /uploads/:id/delete` (`packages/domain/src/modules/uploads/routes.ts:48-61, 207-218`).
3. **[P0 / High Integrity]** `POST /borrowers` (`registerBorrower`) does not enforce duplicate `phone`, duplicate `(idType, idNumber)`, `BLACKLISTED` status, or requiredness/max-length constraints (`businessAddress <= 30`, `businessPremisesNumber <= 30`) on the server or via DB unique constraints (`packages/domain/src/modules/borrowers/service.ts:480-599`, `packages/domain/src/db/schema/borrowers.ts`).
4. **[P0 / High Security]** `POST /api/auth/logout` only clears the browser cookie and does not invalidate the session server-side (`apps/frontend/src/app/api/auth/logout/route.ts:5-14`).
5. **[P0 / High Security]** `AUDITOR` (intended read-only) can inject arbitrary audit log entries via `POST /audit` (`packages/domain/src/modules/audit/routes.ts:12-27`), and group mutation routes accept spoofable `req.body.actorUserId` (`packages/domain/src/modules/groups/routes.ts:97, 147, 165, 198`).
6. **[P1 / High Security]** Four sensitive auth rate limiters (`forgotPasswordLimiter`, `resetPasswordLimiter`, `otpVerifyLimiter`, `/auth/accept-invitation`) use in-memory `express-rate-limit` instead of the Redis-backed limiter, rendering them ineffective across Vercel serverless instances (`packages/domain/src/modules/auth/routes.ts:74-100, 224-233`).
7. **[P1 / High Functional]** `DashboardCollectionSummary` hardcodes `expectedPesewas = collectedPesewas` (`packages/domain/src/modules/analytics/service.ts:94, 124`), always reporting a 100% collection rate; `CollectorPerformance` hardcodes `missedBorrowers` to `0` or `1` and divides all-time collections by 1-week expected dues (`packages/domain/src/domain/reports/collector-performance.ts:27-31`, `packages/domain/src/modules/dashboard/service.ts:127-147`).
8. **[P1 / High Functional]** Super Admin Dashboard "Expenses" card mislabels Approved Year/Month/Week totals as **"Submitted"**, **"Approved"**, and **"Pending"**, and the "Collections" card mixes weekly Expected with all-time Collected (`apps/frontend/src/features/super-admin-dashboard/components/SuperAdminDashboard.tsx:505-550`, `packages/domain/src/modules/dashboard/financial-overview.ts:205-247`).
9. **[P1 / High Functional]** PAR30/PAR60/PAR90 definitions in Intelligence are mathematically wrong (`par60` is `days8to30`, a subset of `par30`), and `overdueAmountPesewas` ignores `ACTIVE` loans with missed weeks (`packages/domain/src/modules/intelligence/service.ts:123-128`, `financial-overview.ts:158-160`).
10. **[P1 / High Security & Privacy]** Cloudinary KYC photos/documents use standard public delivery URLs rather than authenticated/signed delivery (`packages/domain/src/infrastructure/uploads/cloudinary-provider.ts:62-68`), and Next.js Edge middleware decodes `wilms_session` without verifying the HMAC signature (`apps/frontend/src/lib/auth/session.ts:15-48`).

---

## B. Project Status

### Git & Repository State

| Item | Verified Value |
|---|---|
| **Branch** | `main` (up to date with `origin/main`) |
| **Latest Commit** | `63d012d3` — `Merge pull request #248 from e-mond/feature/registration-business-info-ghana` |
| **Latest Tag** | `v1.8.1` |
| **Declared Version** | `1.8.1` across root `package.json`, `apps/frontend/package.json`, `apps/backend/package.json`, `packages/domain/package.json`, `VERSION.md`, and `CHANGELOG.md` |
| **Working Tree** | **Dirty** — 11 modified tracked files (`apps/backend/package.json`, `apps/frontend/production-frontend-prompt.md`, `docs/AGENTS.md`, `docs/architecture/ai-workflow-rules.md`, `docs/architecture/architecture.md`, `docs/engineering/cloudinary-setup.md`, `docs/operations/production-runbook.md`, `documentation/offline/OFFLINE_DEVICE_MATRIX.md`, `package.json`, `packages/domain/package.json`, `packages/domain/src/db/seed/reset-keep-users.ts`) and 4 untracked paths (`docs/operations/data-reset-and-cloudinary-cleanup.md`, `packages/domain/src/ops/`, `packages/domain/src/tests/ops/cloudinary-cleanup.test.ts`, `packages/domain/src/tests/ops/data-reset.test.ts`). |
| **Tracked `.env` files** | Only `.env.example` templates are git-tracked; `.env.local` and `.env.production` exist locally and are gitignored. |

### Technology Stack (Verified)

- **Monorepo:** npm workspaces (`apps/*`, `packages/*`) + Turborepo (`turbo.json`)
- **Runtime:** Node.js `22.x` engine declared (`v24.18.0` installed locally)
- **Frontend (`@wilms/frontend`):** Next.js `14.2.35`, React `18.3.1`, TypeScript `5.6.3`, Tailwind CSS `3.4.13`, TanStack Query `5.59.0`, Zustand `5.0.0`, React Hook Form `7.53.0`, Zod `3.23.8`, `lucide-react`, `framer-motion`
- **Backend / Domain (`@wilms/domain`, `@wilms/api`):** Express `4.21.2` adapted for Next.js Route Handlers (`fetch-handler.ts`) and standalone Node (`apps/backend`), Drizzle ORM `0.38.4`, `@neondatabase/serverless` `1.1.0`, `bcryptjs`/`bcrypt` `6.0.0`, `helmet` `8.2.0`, `express-rate-limit` `8.5.2`, `ioredis` `5.11.1`, `bullmq` `5.80.8` (unused in runtime)
- **Shared Packages:** `@wilms/shared-contracts`, `@wilms/shared-rbac`, `@wilms/shared-types`, `@wilms/shared-utils`, `@wilms/shared-validation`
- **Integrations:** Cloudinary `2.10.0`, Nodemailer `9.0.1`/`9.0.3` + Resend, SMS (`arkesel`, `twilio`, `smsnotifygh`), `web-push` `3.6.7`, PDF/DOCX/Excel (`jspdf` `4.2.1`, `jspdf-autotable` `5.0.8`, `docx` `9.7.1`, `exceljs` `4.4.0`)
- **Deployment & CI/CD:** Vercel (`vercel.json` with Next.js + `0 6 * * *` cron), GitHub Actions (`.github/workflows/ci.yml`, `deploy-production.yml`, `deploy-staging.yml`, `apply-database-migrations.yml`, `notification-scheduler.yml`), plus legacy/alternative `Dockerfile`, `railway.toml`, `render.yaml`
- **Migrations:** `48` SQL migrations in `packages/domain/src/db/migrations/` (`0000_init.sql` – `0047_max_guarantor_guarantees.sql`); `verify:migrations` reports `48` journal entries, `47` applied with `watermark_status: ok` and schema probe `ok`.

### Verification Command Results (Run During Audit)

| Command | Result | Scope & Caveats |
|---|---|---|
| `npm.cmd run type-check` | **PASS** | `tsc --noEmit` on `@wilms/frontend` (`tsconfig.json` + `tsconfig.test.json`) and `@wilms/domain` |
| `npm.cmd run lint` | **PASS (1 warning)** | `next lint` (`OperationsReassignmentPanel.tsx:91` `react-hooks/exhaustive-deps` warning) |
| `npm.cmd run verify:version` | **PASS** | All `package.json` files and `CHANGELOG.md` match `1.8.1` |
| `npm.cmd run verify:mock-guard` | **PASS** | No forbidden mock imports in `apps/frontend/src/features/` |
| `npm.cmd run verify:api-integrity` | **PASS** | `241` frontend `apiClient` calls matched against `293` backend routes (`59` orphan backend routes) |
| `npm.cmd run verify:api-coverage` | **PASS** | `85` Next.js pages, `0` placeholder hits |
| `npm.cmd run verify:migrations` | **PASS** | `48` journal entries, `watermark_status: ok`, schema probe `ok` |
| `$env:DATABASE_URL=''; npm.cmd run test -w @wilms/domain` | **PASS** | `109` files, `400` tests passed (in-memory fallbacks used where `DATABASE_URL` absent) |
| `npm.cmd run test` (`@wilms/frontend`) | **PASS** | Shard 1: `104` files / `314` tests; Shard 2: `103` files / `352` tests (Total: `207` files, `666` tests; uses `services/index.development.ts` mock alias) |
| `npm.cmd run build` | **PASS (with warnings)** | Next.js `14.2.35` production build succeeded (`OperationsReassignmentPanel.tsx:91` hook warning; Windows case-casing warnings in `nodemailer`; heavy pages 550–623 kB First Load JS) |

---

## C. Feature Implementation Matrix

| Feature | Status | Evidence | Issues | Recommendation |
|---|---|---|---|---|
| **Auth & Session Core** | **Partially implemented** | `packages/domain/src/modules/auth/routes.ts`, `authenticate.ts` | Fail-open serverless `WILMS_SESSION_SECRET`; client-only logout; `failedLoginLockoutAttempts` unused; `INVITED` users can call APIs; Edge middleware skips HMAC verify | Fail closed on missing secret; add `/auth/logout` server revocation; enforce lockout & `ACTIVE` status; verify HMAC in Edge middleware |
| **RBAC & Permissions** | **Implemented with Gaps** | `packages/shared-rbac/`, `require-permission.ts`, `borrowers/access.ts` | Upload IDOR (`uploads/routes.ts:48-61,207-218`); `AUDITOR` can `POST /audit`; `actorUserId` spoofable in `groups/routes.ts` | Scope upload read/delete to owner/admin; restrict `POST /audit` to internal/system; derive `actorUserId` strictly from `req.session` |
| **Borrower Registration (2.3)** | **Remediated (Phase 1 P0)** | `registration.schema.ts`, `borrower-id.schema.ts`, `borrowers/service.ts`, `0048_borrower_registration_uniqueness.sql` | **Original finding:** server `POST /borrowers` lacked duplicate/blacklist/length enforcement. **Phase 1 fix:** Enforced full server-side validation, duplicate/blacklist checks with advisory/in-memory locks, `409`/`422` mapping, and safe conditional migration `0048`. | Apply migration `0048` in staging/production via controlled workflow |
| **Loan Management (2.4)** | **Fully implemented** | `loans/service.ts`, `lifecycle.ts`, `calculations.ts` | Interest-free, pesewa divisibility, admin-fee gate, `FOR UPDATE` pool lock, optimistic locking. Minor: `borrowerHasOpenLoan` checked outside tx without partial unique index | Add partial unique index on `loans(borrower_id)` for open statuses and move check inside transaction |
| **Collections & Repayments (2.5)** | **Fully implemented** | `payments/service.ts`, `allocation.ts`, `payment-reversal.service.ts` | Server-enforced weekly-only, no advance/partial/overpayment, GPS required, immutable payments + atomic reversal. Offline payments queue for approver review | Document offline queue localStorage vs IndexedDB split; keep manual review gate |
| **Reconciliation (2.6)** | **Fully implemented** | `reconciliation/service.ts`, `financial-reconciliations.ts` | DB unique `(collector_user_id, reconciliation_date)`, self-review blocked, ops snapshot. No explicit "cash-sheet age" field | Add explicit cash-sheet age metric if required by ops |
| **Borrower Updates (2.7)** | **Fully implemented** | `borrower-updates/routes.ts`, `borrower-updates/service.ts` | No direct borrower `PATCH` route; collector request -> officer/admin review; self-approval blocked; audited | Retain current separation of duties |
| **Dashboard & Reporting (2.8)** | **Partially implemented / Broken metrics** | `analytics/service.ts`, `financial-overview.ts`, `collector-performance.ts` | `expectedPesewas = collectedPesewas` (100% rate); Expenses card mislabels; Collector rate divides all-time/1-week; PAR60=8–30d; Search omits 5 declared entities; Reports Hub metadata stubbed | Fix `analytics` expected dues, Expenses card labels, Collector rate window, PAR buckets, and overdue calculation |
| **Expenses (2.9)** | **Fully implemented** | `expenses/routes.ts`, `expenses/service.ts` | Real DB + `ledger_entries` posting, self-approval blocked, RBAC scoped. No edit/delete endpoints for pending expenses | Add edit/soft-delete for `PENDING` expenses by submitter if operationally needed |
| **Notifications & Cron (4)** | **Implemented with Gaps** | `event-dispatch.ts`, `payment-notifications.ts`, `authorize-cron.ts` | 13 stages wired; `CRON_SECRET` timing-safe. Gaps: `dispatchSms` lacks dedupe; `payment-notifications` lacks retry; no distributed cron lock; BullMQ unused | Add distributed cron lock, unify retry+dedupe helper, normalize phone in `ops-notifications.ts` |
| **Document & PDF Export (6)** | **Partially implemented** | `pdf-engine.ts`, `docx-engine.ts`, `registration-agreement-docx.ts` | Unawaited async `downloadWilmsPdf`; DOCX omits photos, signatures, logo, A4 size; Borrower profile PDF omits photo & `idType`; `html2canvas` slices photos across pages | Await PDF downloads, align DOCX/PDF templates with A4 + photos/signatures, replace `window.open` receipt print |

---

## D. Security Findings

| ID | Severity | Vulnerability | Location | Evidence | Impact | Recommendation |
|---|---|---|---|---|---|---|
| **SEC-01** | **Critical** | Fail-open hardcoded `WILMS_SESSION_SECRET` fallback in serverless runtime | `packages/domain/src/config/env.ts:11-21`, `packages/domain/src/http/fetch-handler.ts:24-34` | `resolveSessionSecret()` returns `'wilms-build-placeholder-secret-do-not-use'` when `VERCEL === '1'` or `WILMS_RUNTIME === 'serverless'`; `bootstrapOnce()` only logs `envReport.errors` and does not abort. | Anyone knowing the public placeholder string can forge valid HMAC session cookies for any `SUPER_ADMIN` if `WILMS_SESSION_SECRET` is missing in Vercel. | **Remediated (Phase 1):** Removed placeholder; `getRuntimeSessionSecret()` and `fetch-handler.ts` fail closed at runtime. See `docs/WILMS-P0-SECURITY-REMEDIATION.md`. |
| **SEC-02** | **Critical** | Upload IDOR & arbitrary file deletion across roles | `packages/domain/src/modules/uploads/routes.ts:48-61, 207-218` | `assertUploadAccess()` grants read and `POST /uploads/:id/delete` access to any caller with `REGISTER_BORROWERS`, `ACCESS_APPROVER_PORTAL`, or `ACCESS_AUDITOR_PORTAL` across `profile-photo`, `borrower-photo`, `guarantor-photo`, and `document`. | Any `COLLECTOR`, `REGISTRATION_OFFICER`, `APPROVER`, or `AUDITOR` can read and permanently delete any user's profile photo or any borrower's KYC documents by ID. | **Remediated (Phase 1):** Enforced owner/role-scoped read & delete checks and `profile-photo` isolation. See `docs/WILMS-P0-SECURITY-REMEDIATION.md`. |
| **SEC-03** | **High** | Logout does not invalidate session server-side | `apps/frontend/src/app/api/auth/logout/route.ts:5-14`, `packages/domain/src/modules/auth/session.service.ts:28-49` | `POST /api/auth/logout` only deletes the browser cookie; no backend `/auth/logout` call increments `sessionVersion`. | Stolen cookies or `Bearer` tokens remain valid for up to 24 hours after user logout. | **Remediated (Phase 1):** Added `POST /auth/logout` and wired `/api/auth/logout` to revoke sessions server-side. See `docs/WILMS-P0-SECURITY-REMEDIATION.md`. |
| **SEC-04** | **High** | Read-only `AUDITOR` can inject audit log entries | `packages/domain/src/modules/audit/routes.ts:12-27`, `packages/shared-rbac/src/role-permissions.ts:34` | `POST /audit` checks `requirePermission(PERMISSION.VIEW_AUDIT_LOG)`, which `AUDITOR` holds. | An Auditor can fabricate arbitrary audit records (`action`, `targetEntityId`, `reason`), undermining forensic integrity. | **Remediated (Phase 1):** Restricted `POST /audit` to `ACCESS_ADMIN_PORTAL` with Zod validation. See `docs/WILMS-P0-SECURITY-REMEDIATION.md`. |
| **SEC-05** | **High** | Actor ID spoofing in group mutations | `packages/domain/src/modules/groups/routes.ts:97, 147, 165, 198` | `reassign-collector`, `add-member`, `transfer-member`, and `payment-day` accept `req.body.actorUserId ?? req.session!.userId`. | Authorized callers can attribute group mutations and audit trails to another user ID. | **Remediated (Phase 1):** Derived `actorUserId` and `registeredByOfficerId` strictly from authenticated session. See `docs/WILMS-P0-SECURITY-REMEDIATION.md`. |
| **SEC-06** | **High** | Auth rate limiters bypass Redis store (in-memory only) | `packages/domain/src/modules/auth/routes.ts:74-100, 224-233` | `forgotPasswordLimiter`, `resetPasswordLimiter`, `otpVerifyLimiter`, and `/auth/accept-invitation` use `rateLimit({...})` directly instead of `createAuthRateLimiter`. | On Vercel serverless, each cold instance has an independent counter, enabling brute-force OTP/reset/invitation attacks. | Migrate all 4 limiters to `createAuthRateLimiter` from `api-rate-limit.ts`. |
| **SEC-07** | **High** | `INVITED` users can invoke business APIs before onboarding | `packages/domain/src/modules/auth/session.service.ts:51-91` | `assertSessionActive()` blocks `SUSPENDED` and `deletedAt`, but permits `status === 'INVITED'`. | An invited user with a token can bypass onboarding (`/complete-profile`) and call protected API endpoints directly. | Block `INVITED` users in `assertSessionActive()` for all non-onboarding endpoints. |
| **SEC-08** | **Medium** | Next.js Edge middleware trusts unsigned `wilms_session` cookie | `apps/frontend/src/lib/auth/session.ts:15-48`, `apps/frontend/src/lib/auth/middleware.ts:29-31` | `decodeSessionPayload()` base64-decodes the payload without verifying the HMAC signature. | Crafting a fake cookie bypasses Next.js route-level redirects (and any SSR page reading `getServerSession()` without an API call). | Verify HMAC-SHA256 using Web Crypto (`crypto.subtle`) in Edge middleware and `getServerSession()`. |
| **SEC-09** | **Medium** | Account / invitation status enumeration on login & password reset | `packages/domain/src/modules/auth/routes.ts:318-323`, `password-reset.service.ts:40-55` | `POST /auth/login` checks `assertInvitationStillValid(user)` before password verification; `requestPasswordReset` throws `422` after 5 requests only for active users. | Attackers can enumerate valid/expired-invite and active email addresses. | Verify credentials before checking invitation expiry; enforce reset rate limits uniformly by IP/email key regardless of user existence. |
| **SEC-10** | **Medium** | Public Cloudinary delivery URLs for KYC documents | `packages/domain/src/infrastructure/uploads/cloudinary-provider.ts:62-68` | Generates unauthenticated `res.cloudinary.com` delivery URLs (`type: 'upload'`). | Anyone possessing a Cloudinary URL can view borrower passport photos and ID documents without authentication. | Use Cloudinary `type: 'authenticated'` with short-lived signed URLs proxied/issued only after RBAC checks. |
| **SEC-11** | **Medium** | Weak CSP (`'unsafe-inline' 'unsafe-eval'`, broad `https:`) | `apps/frontend/next.config.mjs:75-100` | `script-src` allows `'unsafe-inline' 'unsafe-eval'`; `img-src`/`connect-src` allow any `https:`. | Reduces defense-in-depth against XSS and data exfiltration. | Adopt nonce-based CSP and restrict `img-src`/`connect-src` to explicit Cloudinary/API domains. |
| **SEC-12** | **Medium** | Non-constant-time secret comparisons & minor HTML injection | `apps/frontend/src/app/api/mail/send/route.ts:14`, `webhooks/routes.ts:81`, `api/mail/gmail/route.ts:139` | Uses `===`/`!==` on `x-wilms-mail-secret` and `MAIL_WEBHOOK_SECRET`; interpolates unescaped `session.displayName` into test email HTML. | Timing side-channel on internal mail/webhook secrets; minor HTML injection in admin test email. | Use `crypto.timingSafeEqual` on hashed/equal-length buffers; escape `displayName`. |
| **SEC-13** | **Low** | `failedLoginLockoutAttempts` setting unimplemented | `packages/domain/src/modules/settings/service.ts:104` | Setting exists in schema/UI, but is never read in `auth/routes.ts`. | Account-level failed-login lockout does not occur. | Implement per-account failed-attempt tracking and temporary lockout in `POST /auth/login`. |

---

## E. Functional Bugs

1. **Duplicate / Blacklisted / Invalid Borrower Registration Accepted by `POST /borrowers`**  
   - **Location:** `packages/domain/src/modules/borrowers/service.ts:480-599`, `packages/domain/src/db/schema/borrowers.ts`  
   - **Behaviour:** `registerBorrower()` only validates `idType`/`idNumber`, `guarantorIdType`/`guarantorIdNumber`, and guarantor eligibility. Direct API calls can submit duplicate phone numbers, duplicate Voter IDs, blacklisted borrowers, empty `fullName`/`photoUploadId`, or `businessAddress`/`businessPremisesNumber` exceeding 30 characters.  
   - **Fix:** Validate full registration payload with shared Zod rules on the server, run duplicate phone/ID and blacklist checks inside `registerBorrower`, and add DB unique constraints.

2. **Analytics `DashboardCollectionSummary` Always Reports 100% Collection Rate**  
   - **Location:** `packages/domain/src/modules/analytics/service.ts:94, 124`  
   - **Behaviour:** `const expectedPesewas = collectedPesewas;` forces `expected === collected`, making `collectionRatePercent` always `100%` (or `0%` when 0).  
   - **Fix:** Compute `expectedPesewas` from `loan_schedules` due within the selected period.

3. **Super Admin Dashboard Expenses & Collections Cards Misrepresent Data**  
   - **Location:** `apps/frontend/src/features/super-admin-dashboard/components/SuperAdminDashboard.tsx:505-550`, `packages/domain/src/modules/dashboard/financial-overview.ts:205-247`  
   - **Behaviour:** Expenses card displays approved Year/Month/Week totals labeled as `Submitted`, `Approved`, and `Pending`. Collections card pairs this week's `Expected` with all-time `Collected`.  
   - **Fix:** Query actual `PENDING`/`SUBMITTED`/`APPROVED` expense counts/totals, and align Collections `Expected` and `Collected` to the same period.

4. **Collector Performance Rate Divides All-Time Collected by 1-Week Expected**  
   - **Location:** `packages/domain/src/modules/dashboard/service.ts:127-147`, `packages/domain/src/modules/collectors/service.ts:318-323`, `packages/domain/src/domain/reports/collector-performance.ts:27-31`  
   - **Behaviour:** Produces inflated rates (>100% clamped or skewed) and hardcodes `missedBorrowers: rate < 100 ? 1 : 0`.  
   - **Fix:** Match numerator and denominator timeframes and compute `missedBorrowers` and `reconciliationVariancePesewas` from `loan_schedules` and `financial_reconciliations`.

5. **PAR30 / PAR60 / PAR90 & Overdue Amount Misdefinitions**  
   - **Location:** `packages/domain/src/modules/intelligence/service.ts:123-128`, `packages/domain/src/modules/dashboard/financial-overview.ts:158-160`  
   - **Behaviour:** `par60` is assigned `days8to30` (subset of `par30`), `par90` is `days31plus`, and `overdueAmountPesewas` ignores `ACTIVE` loans with missed instalments.  
   - **Fix:** Align PAR buckets to standard microfinance definitions (`PAR>1`, `PAR>30`, `PAR>60`, `PAR>90`) and sum overdue balances from `ACTIVE` loans with past-due unpaid weeks.

6. **Unawaited Async PDF Downloads & Broken `CollectorShell` Mobile E2E Selector**  
   - **Location:** `apps/frontend/src/features/export/hooks/useWilmsExport.ts:37`, `apps/frontend/src/features/borrower-management/components/BorrowerProfileActions.tsx:117`, `apps/frontend/src/layouts/OfficeShell.tsx:70`  
   - **Behaviour:** `downloadWilmsPdf(...)` is not awaited, clearing loading state immediately and dropping async errors. `OfficeShell` passes `bottomNavigation={undefined}`, breaking `collector-shell.spec.ts:9`.  
   - **Fix:** `await downloadWilmsPdf(...)` with `try/finally`, and align `collector-shell.spec.ts` with the mobile drawer navigation.

---

## F. Inconsistencies (Cross-Module Matrix)

| Data / Feature | Module A | Module B | Module C | Finding |
|---|---|---|---|---|
| **Ghana Phone Normalization** | `apps/frontend/src/utils/normalize-phone.ts:1-13` (strips `233`/`0` to 9 digits) | `packages/domain/src/infrastructure/sms/smsnotifygh-adapter.ts:4-13` (prepends `233` to 12 digits) | `ops-notifications.ts:232` (no normalization) | Identical function name `normalizeGhanaPhone` with opposite output formats; `ops-notifications.ts` sends unnormalized numbers. |
| **Borrower Validation** | `registration.schema.ts` (strict requiredness, 30-char limits, 10-digit Voter ID) | `borrowers/service.ts:480-599` (only ID & guarantor checks) | `db/schema/borrowers.ts` (no unique phone/ID constraints) | Frontend rules are not enforced on the API or database layer. |
| **Date / Timezone** | `reconciliation/weekday.ts:11` (`Africa/Accra` UTC+0) | `analytics/service.ts:29-68` & `expenses/service.ts:378-383` (host local time) | `DashboardReconciliationSummary.tsx:14-21` (browser local time) | Non-UTC servers or non-UTC browsers shift daily/monthly boundaries. |
| **Collection Rate** | `financial-overview.ts:195` (weekly / weekly) | `collectors/service.ts:318-323` (all-time / 1-week) | `analytics/service.ts:124` (always 100%) | Three modules report three incompatible collection rates. |
| **Password Min Length Message** | `password-policy.ts:5` (`>= 10` chars) | `auth/routes.ts:103` (`>= 10` chars) | `auth/routes.ts:404` (error message says `"at least 8 characters"`) | Stale validation message in `auth/routes.ts:404`. |
| **Document Content (PDF vs DOCX)** | `registration-agreement-print.ts` (logo, photos, signatures, A4) | `registration-agreement-docx.ts` (no logo, no photos, no signatures, US Letter) | `borrower-profile-document.ts` (omits `idType` and passport photo) | Exported DOCX and Borrower Profile PDF omit key KYC fields and photos. |
| **Documentation Version** | `VERSION.md`, `package.json`, `CHANGELOG.md` (`1.8.1`) | `README.md:75` (`package.json files (1.8.0)`) | `docs/` (multiple `v1.8.0` certification claims) | `README.md` contains stale `1.8.0` reference and overstates production readiness. |

---

## G. Missing and Incomplete Features

- **Not Implemented:**
  - Account lockout enforcement for `failedLoginLockoutAttempts` (`settings/service.ts:104`).
  - `gpsVerificationEnabled`, `sessionTimeoutMinutes`, `ipAllowlist`, and `allowLoanRollovers` enforcement in domain paths.
  - Real GhanaPost GPS reverse-geocoding (explicitly documented as placeholder in `VERSION.md`).
  - Automatic financial debit/transfer to guarantors or group members on default (notifications + eligibility penalties only).
  - Edit/delete endpoints for `PENDING` expenses (`expenses/routes.ts`).
  - `notifyLoanClosed`, `notifyLoanDefault`, `notifyCollectionReminder` callers (`event-dispatch.ts`).
- **Partially Implemented / Stubbed:**
  - `Search WILMS` (`search/service.ts:45-58`): declares `LOAN_POOL`, `RISK_FLAG`, `REPORT`, `PAYMENT`, `AUDIT_LOG` in `entitiesForRole()`, but `globalSearch()` only queries `BORROWER`, `GROUP`, `COLLECTOR`, `USER`.
  - `Reports Hub` (`/reports/hub`, `reports/routes.ts:154-164`): returns hardcoded empty `scheduledReports: []`, `recentExports: []`, and synthetic `lastComplianceExport`.
  - `Collector Portal Dashboard` (`collector-portal/service.ts:404-406`): hardcodes `streakDays`, `weeklyTrendPercent: 0`, and `alerts: []`.
  - `BullMQ / IORedis Queue` (`bullmq-queue.ts`, `queue/index.ts`): implemented, but `enqueueJob()` and `startQueueWorkers()` are never called; all jobs run in-process.
- **Unverified (Requires External Environment):**
  - Live Neon PostgreSQL migration/query execution under production load.
  - Live SMS (`Arkesel`, `Twilio`, `SmsNotifyGH`), Email (`Gmail SMTP` / `Resend`), Cloudinary upload/cleanup, and Web Push delivery.
  - Playwright E2E and `@axe-core/playwright` accessibility suites against a running server.

---

## H. Performance and Architecture

1. **Silent 2,000-Row Truncation:** `listBorrowers()` and `listPayments()` default to `MAX_UNPAGINATED_LIST_ROWS = 2000` (`list-pagination.ts:4`). Callers such as `checkPhone`, `checkId`, `checkBlacklist`, `guarantor-eligibility`, `dashboard/service.ts`, `search/service.ts`, and `loans/service.ts:900` will silently miss records once the database exceeds 2,000 borrowers or payments.
2. **N+1 Database Queries:**
   - `buildAgingAnalysisReport()` (`enterprise/service.ts:1151-1152`) queries `listScheduleWeeks(loan.id)` per active loan.
   - `listEligibleBorrowers()` (`loans/service.ts:903-907`) queries `borrowerHasOpenLoan(borrower.id)` per borrower.
   - `payment-scheduler.service.ts:121-226` queries borrower, collector, schedule weeks (twice), and holidays inside the active-loan loop.
3. **Missing Database Indexes:** `loans(external_status)`, `borrowers(registered_at DESC, id DESC)`, `expenses(status, expense_date)`, `notifications(user_id, created_at DESC)`, and `audit_entries(created_at DESC)`.
4. **Missing External HTTP Timeouts:** `ResendMailProvider`, `ArkeselSmsProvider`, `SmsNotifyGhProvider`, `TwilioSmsProvider`, and `CloudinaryProvider.readBuffer` call `fetch()` without `AbortSignal.timeout(...)`, risking hung serverless invocations.
5. **Concurrent Cron Execution:** `/api/cron/notifications` has no distributed lock; overlapping triggers can race on `applyMissedWeekMarking`.

---

## I. Testing Gaps

- **Frontend Mock Aliasing (`apps/frontend/vitest.config.ts:69-77`):** Frontend unit tests alias `@/services/index.ts` to `services/index.development.ts` and exclude `src/features/**/components/**`, `src/features/**/hooks/**`, `src/app/**`, and `src/middleware.ts` from coverage thresholds.
- **In-Memory Domain Tests:** Domain Vitest passes with `DATABASE_URL=''`, meaning SQL constraints, Drizzle queries, transactions, and `FOR UPDATE` locking are not exercised by `npm run test -w @wilms/domain` unless `verify:financial` / `cert:*` scripts are run against PostgreSQL.
- **Broken Mobile E2E Expectation:** `apps/frontend/e2e/collector-shell.spec.ts:9` expects `'Collector bottom navigation'`, which `OfficeShell.tsx:70` disables (`bottomNavigation={undefined}`).
- **Recommended Regression Tests:**
  - Server-side `POST /borrowers` rejection of duplicate phone, duplicate Voter ID, blacklisted IDs, and `>30`-char `businessAddress`/`businessPremisesNumber`.
  - Upload IDOR & delete authorization tests across `COLLECTOR`, `REGISTRATION_OFFICER`, `APPROVER`, and `AUDITOR`.
  - Logout token invalidation test verifying `401` after `/api/auth/logout`.
  - `INVITED` user blocked from calling business endpoints.
  - Concurrency test for `POST /loans` preventing two simultaneous `PENDING_APPROVAL` loans for one borrower.
  - Analytics & Dashboard mathematical accuracy tests against seeded `loan_schedules` and `expenses`.

---

## J. Prioritised Remediation Roadmap

| Finding ID | Priority | Affected Module | Recommended Action | Dependencies | Complexity | Verification Criteria |
|---|---|---|---|---|---|---|
| **SEC-01** | **P0** | Auth / Serverless Config | Throw on missing/placeholder `WILMS_SESSION_SECRET` at runtime | None | Low | Serverless request fails closed with 500 when secret is unset |
| **SEC-02** | **P0** | Uploads (`uploads/routes.ts`) | Enforce owner/role-scoped read & delete checks on all upload types | None | Medium | Cross-user `profile-photo` read/delete returns `403` |
| **BUG-01** | **P0** | Borrower Registration | Enforce Zod schema, duplicate phone/ID, blacklist check, & DB unique indexes in `POST /borrowers` | DB migration | Medium | API rejects duplicate/blacklisted/oversized payloads with `409`/`400` |
| **SEC-03** | **P0** | Auth / Session | Add `POST /auth/logout` calling `invalidateUserSessions()` | None | Low | Replaying cookie/Bearer token after logout returns `401` |
| **SEC-04 / SEC-05** | **P0** | Audit & Groups RBAC | Restrict `POST /audit` (block `AUDITOR`); ignore `req.body.actorUserId` in `groups/routes.ts` | None | Low | `AUDITOR` `POST /audit` returns `403`; audit actor matches `req.session.userId` |
| **SEC-06 / SEC-07** | **P1** | Auth Rate Limit & Onboarding | Move 4 auth limiters to `createAuthRateLimiter` (Redis); block `INVITED` users on business APIs | Redis in prod | Low | `INVITED` token gets `403` on `/loans`; Redis keys increment on reset/OTP |
| **SEC-08 / SEC-10** | **P1** | Edge Middleware & Cloudinary | Verify HMAC in Edge middleware; switch KYC uploads to `authenticated` signed URLs | Cloudinary config | Medium | Forged cookie redirected by middleware; raw unsigned URL inaccessible |
| **BUG-02 – BUG-05** | **P1** | Dashboard, Analytics, Intelligence | Fix `analytics` expected dues, Expenses labels, Collector rate window, PAR buckets, and overdue balance | None | Medium | Unit tests confirm exact match against seeded DB schedules & expenses |
| **PERF-01 – PERF-04** | **P2** | Repositories, Scheduler, HTTP | Replace `listBorrowers()` 2000-row scans with SQL queries; batch N+1 queries; add `AbortSignal.timeout`; add DB indexes | DB migration | Medium | Zero full-table `listBorrowers()` scans in duplicate/search paths; all external `fetch` calls have timeouts |
| **DOC-01 / UI-01** | **P2** | Exports & Mobile E2E | `await downloadWilmsPdf`; add photos/A4 to DOCX & Borrower PDF; fix `collector-shell.spec.ts` | None | Medium | All DOCX/PDF exports include photos/ID types; Playwright suite passes |
| **SEC-09 / SEC-11–13** | **P3** | Security Hardening & Docs | Fix login/reset enumeration, tighten CSP, use `timingSafeEqual` for mail/webhook secrets, implement lockout, update `README.md` | None | Medium | CSP audit clean; `README.md` reflects `1.8.1` and actual module status |

---

## K. Production Readiness Assessment

**Verdict: NOT READY** for unrestricted live financial production deployment.

**Supporting Evidence:**
1. **Critical Security Exposure:** A missing `WILMS_SESSION_SECRET` in Vercel silently falls back to a public hardcoded string (`SEC-01`), any field user can read/delete other users' profile photos and KYC documents (`SEC-02`), logout does not revoke tokens server-side (`SEC-03`), and `AUDITOR` can inject audit entries (`SEC-04`).
2. **Data Integrity & Financial Reporting Risks:** `POST /borrowers` does not enforce duplicate/blacklist/length validation on the server (`BUG-01`), `listBorrowers()` silently truncates at 2,000 rows, and core executive/operational metrics (`DashboardCollectionSummary`, Dashboard Expenses card, Collector Performance, PAR60/90) display mathematically incorrect or hardcoded figures (`BUG-02`–`BUG-05`).
3. **Uncommitted Working Tree:** The repository currently has `11` modified files and `4` untracked ops/cleanup files not yet committed or verified in CI.

Once **P0** and **P1** items in Section J are remediated and verified against a real Neon PostgreSQL test database (plus live SMS/Email/Cloudinary smoke tests), WILMS can transition to **Ready with conditions**.
