# WILMS — Baseline Dependency Security Remediation

**Version:** `1.8.1`  
**Branch:** `fix/wilms-baseline-dependency-security`  
**Base:** `origin/main` (`63d012d35a3648eac684cf913bb7f0a59fdc0ad4`)  
**Environment Verified:** Node.js `v24.18.0`, npm `11.16.0` (Windows)

---

## 1. Initial Vulnerability Summary

Before remediation, `npm audit --json` on `origin/main` reported **52 total advisories**:
- **Critical:** 7 (`proxy-addr`, `cross-spawn`, `shell-quote`, `vite`, `vitest`, `tinypool`, `next`)
- **High:** 24
- **Moderate:** 21
- **Low:** 0

The GitHub Actions `security` job (`.github/workflows/ci.yml`) executes `npm audit --audit-level=critical` across the full dependency tree (both runtime dependencies and `devDependencies`), which blocked downstream PRs including Phase 1 PR `#249` (`feat/wilms-phase-1-p0-remediation`).

---

## 2. Targeted Packages, Paths & Resolved Versions

| Package | Initial Version | Resolved Version | Scope | Dependency Path | Status |
|---|---|---|---|---|---|
| `proxy-addr` | `2.0.7` | `2.0.8` | Runtime (`dev=false`) | `express` (`~2.0.7`) → `proxy-addr` | **Resolved** |
| `cross-spawn` | `7.0.6` | `7.1.2` | Dev/CI (`dev=true`) | `eslint` (`^7.0.2`), `foreground-child` (`^7.0.6`) → `cross-spawn` | **Resolved** |
| `shell-quote` | `1.8.4` | `1.12.0` | Dev/CLI (`dev=true`) | `gel` (`^1.8.1`) → `shell-quote` | **Resolved** |
| `vitest` | `3.2.6` / `3.2.7` | `4.1.12` | Dev/Test (`dev=true`) | Direct `devDependency` in `@wilms/frontend` and `@wilms/domain` | **Resolved** |
| `tinypool` | `1.1.1` | Removed | Dev/Test (`dev=true`) | Previously transitive under `vitest@3.2.x`; not used by `vitest@4.1.12` | **Resolved** |
| `vite` | `5.4.21` | `8.4.5` | Dev/Test (`dev=true`) | Transitive under `vitest@4.1.12` and `@vitejs/plugin-react@5.2.0` | **Resolved** |
| `next` | `14.2.35` | `14.2.35` (unchanged) | Runtime (`dev=false`) | Direct `dependency` in `@wilms/frontend` | **Excluded (Deferred)** |

### Advisory Identifiers Resolved
- **`proxy-addr` (`2.0.7` → `2.0.8`):** `GHSA-jqcg-44mw-7w3h` (IP spoofing via IPv4-mapped IPv6 trust subnet).
- **`cross-spawn` (`7.0.6` → `7.1.2`):** `GHSA-ghv9-86vm-4v8m`, `GHSA-m6qr-m48x-3xhh`, `GHSA-w3gc-668g-rf8f`.
- **`shell-quote` (`1.8.4` → `1.12.0`):** `GHSA-395f-4hp3-45gv`, `GHSA-pqg4-j6r4-53mv`.
- **`vitest` (`3.2.6`/`3.2.7` → `4.1.12`, `@vitest/mocker@4.1.12`):** `GHSA-82fw-gwwq-j7x9`.
- **`tinypool` (`1.1.1` → removed):** `GHSA-5gmw-xhrv-c9v3`, `GHSA-85c8-ppgw-ccpr`.
- **`vite` (`5.4.21` → `8.4.5`):** `GHSA-4w7w-66w2-5vf9`, `GHSA-v6wh-96g9-6wx3`, `GHSA-698v-4r3x-3vcv`, `GHSA-r825-w8mm-5pxw`, `GHSA-587h-7wmj-h5pm`, `GHSA-9jrq-w75r-8gcw`, `GHSA-rq7h-c2jc-7f22`, `GHSA-fx2h-pf6j-xcff`, `GHSA-p4f5-76q4-ffq7`.

---

## 3. Changes Made & Compatibility Adjustments

1. **`apps/frontend/package.json`:**
   - Upgraded `vitest` from `3.2.6` to `^4.1.12` and `@vitest/coverage-v8` from `^3.2.6` to `^4.1.12`.
   - Upgraded `@vitejs/plugin-react` from `4.3.2` to `^5.2.0` so its `vite` peer dependency (`^4.2.0 || ^5.0.0 || ^6.0.0 || ^7.0.0 || ^8.0.0`) aligns with `vitest@4.1.12` (`vite@^6.0.0 || ^7.0.0 || ^8.0.0`) and avoids retaining a duplicate vulnerable `vite@5.4.21` at the workspace root.
2. **`packages/domain/package.json`:**
   - Upgraded `vitest` from `^3.2.6` to `^4.1.12` and `@vitest/coverage-v8` from `^3.2.6` to `^4.1.12`.
3. **`package-lock.json`:**
   - Regenerated cleanly with npm `11.16.0` (`npm install`, `npm update proxy-addr cross-spawn shell-quote`, `npm update vite`).
   - Verified via direct lockfile inspection (as `npm ls`/`npm explain` hit a known npm Arborist workspace-link bug on Windows) that no duplicate vulnerable versions of `proxy-addr`, `cross-spawn`, `shell-quote`, `vite`, `vitest`, or `tinypool` remain.
4. **CI Security Gate:**
   - `.github/workflows/ci.yml` was **not** modified; `npm audit --audit-level=critical` remains intact.

---

## 4. Verification Results

- **`npm audit --json`:** `40` total advisories (`0` low, `17` moderate, `22` high, `1` critical). Critical count dropped from **7 to 1** (`next@14.2.35` only).
- **`npm audit --audit-level=critical`:** Exits `1` **solely** due to the excluded `next@14.2.35` advisories.
- **`npm run type-check`:** Passed (`@wilms/frontend` and `@wilms/domain`).
- **`npm run test -w @wilms/domain` (`DATABASE_URL=""`):** Passed — `107` test files, `382` tests passed under Vitest `v4.1.12`.
- **`npm run test` (`@wilms/frontend`):** Passed — Shard 1/2 (`104` files, `314` tests) and Shard 2/2 (`103` files, `352` tests), totaling `207` test files and `666` tests passed under Vitest `v4.1.12`.
- **`npm run lint`:** Passed (`1` pre-existing `react-hooks/exhaustive-deps` warning in `OperationsReassignmentPanel.tsx`).
- **`npm run build`:** Passed (`next build` compiled successfully and generated `77/77` static pages; an earlier build attempt hit a transient `next/font/google` fetch error, which succeeded cleanly on re-run).
- **Repository verification scripts:** `verify:version` (`1.8.1`), `verify:mock-guard`, `verify:api-integrity`, `verify:api-coverage`, and `verify:migrations` (journal integrity `PASS`; DB skipped as `DATABASE_URL` is unset) all passed.

---

## 5. Remaining Advisories & Next.js Framework Upgrade Risk

- **Remaining critical advisory (`next@14.2.35`, `dev=false`):** 26 critical advisories remain on `next@14.2.35` (range `<=16.3.0-preview.10`, patched in `next@15.5.29+` / `16.5.3`). Because Next.js 14 → 15/16 introduces breaking changes (React compatibility, async `cookies()`/`headers()`/`params` APIs, caching defaults, and `eslint-config-next` alignment), it was explicitly excluded from this PR.
- **Impact on CI & PR `#249`:** While `next@14.2.35` remains unpatched, `npm audit --audit-level=critical` will continue to exit `1` on CI.

### Recommended Follow-Up Actions
1. Review and merge this PR (`fix/wilms-baseline-dependency-security`) to eliminate all 6 non-Next.js critical advisories (`proxy-addr`, `cross-spawn`, `shell-quote`, `vite`, `vitest`, `tinypool`).
2. Schedule a dedicated **Next.js Framework Upgrade PR** (`next` 14 → 15.5.x/16.x + `eslint-config-next` + React/async request API compatibility audit and full E2E verification) to resolve the final critical blocker before merging PR `#249`.
3. Separately triage the remaining `22` high and `17` moderate advisories (such as `ws`, `qs`, `sharp`, `brace-expansion`, `bullmq`, `exceljs`, `zod`, `@playwright/test`).
