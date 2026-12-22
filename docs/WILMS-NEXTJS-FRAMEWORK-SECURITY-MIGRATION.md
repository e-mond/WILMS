# WILMS — Dedicated Next.js Framework Security Migration

**Version:** `1.8.1`  
**Branch:** `fix/wilms-nextjs-framework-security`  
**Base:** `origin/main` (`63d012d35a3648eac684cf913bb7f0a59fdc0ad4`)  
**Previous Framework:** `next@14.2.35`, `eslint-config-next@14.2.18`, `react@18.3.1`, `react-dom@18.3.1`  
**Target Framework:** `next@15.5.31`, `eslint-config-next@15.5.31`, `react@18.3.1`, `react-dom@18.3.1`

---

## 1. Migration Target Comparison (Next.js 15.5.x vs 16.x)

| Area | Next.js `15.5.31` (`backport`) | Next.js `16.5.3` (`latest`) |
|---|---|---|
| **Security advisory coverage** | Resolves all 26 Next.js `14.2.35` advisories (3 critical, 10 high, 11 moderate, 2 low; highest vulnerable range `<=15.5.28`). Only internal `postcss` moderate remains (`via: ['postcss']`). | Also resolves all 26 Next.js `14.2.35` advisories. |
| **React compatibility** | Supports `react@^18.2.0 \|\| ^19.0.0` — works with existing `react@18.3.1` and `react-dom@18.3.1` with zero React upgrade risk. | Supports `react@^18.2.0 \|\| ^19.0.0`, but ecosystem tooling and ESLint rules increasingly assume React 19 / ESLint 9. |
| **API migration effort** | Requires async `cookies()`, `params`, and `searchParams` in App Router routes/pages, plus moving `experimental.serverComponentsExternalPackages` / `outputFileTracingIncludes` to top-level config. | Same async App Router changes, plus `next lint` removal (requires ESLint CLI migration) and middleware/Turbopack shifts. |
| **Middleware compatibility** | Preserves `src/middleware.ts` and Edge/request flow directly. | Introduces `proxy` conventions and stricter build defaults. |
| **Webpack / Vercel compatibility** | Preserves Webpack as the default `next build` bundler, keeping `@wilms/domain` `extensionAlias`, `externals`, and `shouldUseMockServices()` intact. | Turbopack becomes default for `next build`, requiring explicit Webpack/Turbopack build reconfiguration. |
| **Recommended target** | **Selected (`15.5.31`)** — least disruptive supported release that resolves all Next.js critical/high advisories. | Deferred — unnecessary compatibility and build-pipeline risk. |

---

## 2. Security Advisories Resolved

Upgrading `next` from `14.2.35` to `15.5.31` (and `eslint-config-next` from `14.2.18` to `15.5.31`) resolves all 26 Next.js advisories affecting `14.2.35`, including:
- **Critical (3):** `GHSA-p293-qw3h-jr36` (`<15.5.24`), `GHSA-2xp9-vwfh-vxw4` (`<15.5.24`), `GHSA-2464-fhr4-w9xw` (`<=15.5.27`)
- **High (10):** `GHSA-h25m-26qc-wcjf`, `GHSA-q4gf-8mx6-v5v3`, `GHSA-8h8q-6873-q5fj`, `GHSA-c4j6-fc7j-m34r`, `GHSA-36qx-fr4f-26g5`, `GHSA-m99w-x7hq-7vfj`, `GHSA-89xv-2m56-2m9x`, `GHSA-p9j2-gv94-2wf4`, `GHSA-p3m5-59mp-jv5r` (plus `eslint-config-next` / `@next/eslint-plugin-next` high findings)
- **Moderate / Low (13):** `GHSA-9g9p-9gw9-jx7f`, `GHSA-ggv3-7p47-pfv8`, `GHSA-3x4c-7xq6-9pq8`, `GHSA-3g8h-86w9-wvmq`, `GHSA-ffhc-5mcf-pf4q`, `GHSA-vfv6-92ff-j949`, `GHSA-gx5p-jg67-6x7h`, `GHSA-h64f-5h5j-jqjh`, `GHSA-wfc6-r584-vfw7`, `GHSA-68g3-v927-f742`, `GHSA-4633-3j49-mh5q`, `GHSA-4c39-4ccg-62r3`, `GHSA-955p-x3mx-jcvp`, `GHSA-pc58-hwjq-p385` (`<=15.5.28`)

---

## 3. Breaking Changes & Code Adjustments

1. **Manifests & Lockfile:**
   - `apps/frontend/package.json`: upgraded `next` (`^14.2.35` → `^15.5.31`) and `eslint-config-next` (`14.2.18` → `^15.5.14`), resolving to `15.5.31` while keeping `react@18.3.1` and `react-dom@18.3.1`.
   - `package-lock.json`: regenerated cleanly without `--force`.
2. **Next.js Config (`apps/frontend/next.config.mjs`):**
   - Moved `experimental.serverComponentsExternalPackages` → top-level `serverExternalPackages`.
   - Moved `experimental.outputFileTracingIncludes` → top-level `outputFileTracingIncludes`.
   - Preserved `poweredByHeader: false`, `reactStrictMode: true`, `headers()` (CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`), and `webpack` config.
3. **Async `cookies()` API:**
   - `apps/frontend/src/lib/auth/server-session.ts` (`getServerSession`) and `apps/frontend/src/app/layout.tsx` (`RootLayout`).
   - `apps/frontend/src/lib/auth/csrf-server.ts` (`rejectInvalidCsrf`) and its 8 route callers (`complete-onboarding`, `forgot-password`, `login`, `logout`, `reset-password`, `verify-otp`, `mail/gmail`, `wilms/[...path]`).
   - `apps/frontend/src/app/api/mail/gmail/route.ts` and `apps/frontend/src/app/api/wilms/[...path]/route.ts`.
4. **Async `params` / `searchParams` in App Router Pages & Route Handlers:**
   - Route handlers: `api/wilms/[...path]/route.ts`, `api/t/c/[token]/[linkId]/route.ts`, `api/t/o/[token]/route.ts`.
   - Server pages: `session-expired/page.tsx` (+ `SessionExpiredPage.test.tsx`), `borrowers/[id]/loan/page.tsx`, and 17 dynamic `[id]`/`[phone]`/`[borrowerId]` pages across `(approver)`, `(auditor)`, `(collector)`, `(registration-officer)`, and `(super-admin)`.
   - Client page: `apps/frontend/src/app/capture/[token]/page.tsx` updated to `useParams<{ token: string }>()`.

---

## 4. Verification Results

### Locally Verified (Node `v24.18.0`, npm `11.16.0`)
- **`npm run type-check`:** Passed (`@wilms/frontend` and `@wilms/domain`).
- **`npm run lint`:** Passed (`1` pre-existing warning in `OperationsReassignmentPanel.tsx`).
- **`npm run build`:** Passed (`Next.js 15.5.31`, compiled in `65s`, `77/77` static pages generated, `Middleware` `38.1 kB`).
- **`npm run test -w @wilms/domain` (`DATABASE_URL=""`):** Passed (`107` files, `382` tests).
- **`npm run test` (`@wilms/frontend`):** Passed (`207` files, `666` tests across shards `1/2` and `2/2`, including `middleware.test.ts`, `session.test.ts`, `routes.test.ts`, and `SessionExpiredPage.test.tsx`).
- **Repository, bundle, and performance scripts:** `verify:version` (`1.8.1`), `verify:mock-guard`, `verify:api-integrity`, `verify:api-coverage`, `verify:migrations` (journal integrity `PASS`; DB skipped as `DATABASE_URL` is unset), `bundle:budget-check` (`84.8 KB` JS gzip / `14.9 KB` CSS gzip), and `perf:budget-check` all passed.
- **`npm audit --json`:** `49` total advisories (`23` moderate, `20` high, `6` critical). `next@15.5.31` has **0 critical** and **0 high** advisories (only `postcss` moderate).

### Remaining Advisories (Excluded from Framework Migration)
Because this branch is based on `origin/main` (independent of PR `#250`):
- **6 baseline critical advisories** (`proxy-addr`, `cross-spawn`, `shell-quote`, `tinypool`, `vite`, `vitest`) remain on `main` and are already addressed in PR `#250` (`fix/wilms-baseline-dependency-security`).
- **Unrelated production runtime high/moderate advisories** (`body-parser`, `bullmq`, `cron-parser`, `dompurify`, `drizzle-orm`, `exceljs`, `ip-address`, `nanoid`, `nodemailer`, `qs`, `source-map-js`, `unzipper`, `uuid`, `ws`, `zod`) remain tracked for a separate security-remediation task.

### CI & Vercel Preview
- GitHub Actions (`validate`, `security`) and Vercel Preview deployment results are verified on the PR checks after push. Live production verification against Neon PostgreSQL and authenticated production sessions remains outside the scope of mocked/local unit tests.
