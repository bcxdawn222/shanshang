---
name: shanshang-frontend
description: How to write the shanshang frontend (Vue / TypeScript): where pages and components go, naming, UI library, state management, API calls, script commands. Read this skill first whenever you create or change a page, component, API call, or style, or when frontend lint or type check is red.
---

# shanshang frontend

> Skeleton generated at initialization. "Detected" is fact that was counted; items marked [CONFIRM] are for the owner to decide. Anything a machine can check goes to `kh-rule` to become a check (an ESLint rule or a check-lint module).

## Detected

- `apps/admin`: Vue 3.5.44, TypeScript, vite, package manager npm; UI library: element-plus; state: (not detected); HTTP: (not detected); 93 `.vue` files, mostly named PascalCase; existing gates: vue-tsc
  - Directories under `src/` (file count): views (51), components (47), composables (7), api (5)
- Added by subagent: Admin pages are views/admin/*.vue (platform) and views/merchant/*.vue (merchant), lazy-loaded from router.js with meta.title (source: apps/admin/src/router.js:14-69).
- Added by subagent: Admin components are grouped by domain under components/<domain>/ with PascalCase .vue names (source: git log c4acac7 --name-only; .kh/init/facts.json stacks.vue.component_naming).
- Added by subagent: All admin HTTP goes through api.js (API base from BASE_URL, timeouts, ApiError); typed domain modules in src/api/*.ts import { api } and validate responses with api/contracts.ts (source: apps/admin/src/api.js:1-6,18; apps/admin/src/api/points.ts:1-2).
- Added by subagent: Admin also has older top-level typed API modules (merchantApi.ts, rechargeApi.ts, consumerApi.ts, subscriptionApi.ts) next to src/api/ (source: ls apps/admin/src).
- Added by subagent: Admin list pages reuse composables useListQuery.js, useCsvExport.js and useDirtyGuard.js (source: ls apps/admin/src/composables).
- Added by subagent: Device is framework-free: router.js keeps a page stack of { render(root, nav) => cleanup }, pages are views/*.ts|js, and the try-on page relies on cleanup to close the session (source: apps/device/src/router.js:2-6,21-29).
- Added by subagent: Device HTTP goes through api.js (VITE_DEVICE_API_BASE, prepareDeviceRequest, stored device identity) (source: apps/device/src/api.js:2,16,31).

## Placement and naming

- Admin pages: `apps/admin/src/views/admin/` (platform) or `views/merchant/` (merchant), registered lazily in `router.js` with `meta.title`.
- Admin components: `components/<domain>/`, PascalCase `.vue` file names.
- New admin API calls: `src/api/<domain>.ts`; do not add new top-level `*Api.ts` modules (the existing `merchantApi.ts`, `rechargeApi.ts`, `consumerApi.ts`, `subscriptionApi.ts` stay as they are).
- Device: no framework; pages are `apps/device/src/views/*` exporting a `render(root, nav)` that returns a cleanup.
- No banned naming patterns yet.

## Components and styles [CONFIRM]

- Use the UI library's controls whenever they exist; do not hand-write equivalent controls.
- Which existing page is the model for list pages, form pages, and dialogs.
- Style conventions (scoped, variables, no hard-coded colors).

## State and API

- Admin: every request goes through `api.js` (`api`, `ApiError`, timeouts); type and validate responses in `src/api/*.ts` with `api/contracts.ts`. No direct `fetch` in pages or components.
- Device: every request goes through `apps/device/src/api.js` (`prepareDeviceRequest`, stored device identity).
- [CONFIRM] What goes in global state (`store.js`) and what stays in the page; how loading and empty states are shown.

## Commands

```bash
cd apps/admin && npm run dev       # Frontend dev (apps/admin)
cd apps/admin && npm run build     # Frontend build (apps/admin)
cd apps/admin && npm run preview   # Frontend preview (apps/admin)
```

## Tools

- `node scripts/dev/localize-ui.mjs --list <files...>`: 批量检查 Vue 或 TypeScript 界面文案. 用 --preview、--apply 或 --check 加译文 JSON 和文件路径，仅处理 JSON 已列出的文案。.
