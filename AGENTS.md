<!-- kh:begin maintained by kamioj-harness; replaced as a whole block on upgrade; put project-specific rules outside this block -->
## How we work (kamioj-harness)

- First step of every task that may change files (edit, rename, fix, feature, migration, refactor), before any search
  or edit: call `kh_skill("kh-start")` and follow the playbook it routes to. A new task later in the conversation gets
  a new route and its playbook; if `kh-start` or the active playbook has left your context (after a compaction), re-read
  it before starting the next Phase or task. Default `kh-start` runs solo (no autonomous subagents); invoke
  `/kh-workflow` when you want the full multi-agent delegation and independent-review workflow. A subagent whose
  kickoff names `worker.md` reads that instead; a `kh-agent` also reads kh-start. Only a pure question skips it. (Some
  clients, Codex among them, do not show MCP server instructions, so this line is the trigger there.)
- The working rules and the situation table come from the kamioj-harness (kh) MCP server: its instructions, and its
  skills read with `kh_skill(name)` (supporting files with `kh_skill_file`). kh skills are not copied into this repo.
- If the kh MCP server is not connected or its token (`KH_MCP_TOKEN`) is missing or rejected, tell the owner once
  (「kh MCP 没连上，先只按项目自己的规矩做」) and follow this project's own rules only.
- This project's own rules win over kh: this file outside the block, `.agents/skills/`, and its lint rules.
- Run `python scripts/check-lint.py --ci` before pushing. Baselines may only shrink: fix the code, do not add exemptions or rebuild the baseline.
- `.claude/skills/` is generated; do not edit it by hand. After changing `.agents/skills/`, run `python scripts/lint/lintctl.py claude-skills`.
<!-- kh:end -->

# AGENTS.md

shanshang: 闪裳Live · 广告机实时试穿运营系统. 总后台（平台管理端）+ 分后台（商家客户端）+ 设备前台（广告机顾客端）。 - 文档入口：`docs/README.md` - 分支：`main` 稳定版 / `dev` 集成 / `feature/*` 开发，合入 `dev` 一律走 PR.

## Tech stack

- Frontend (apps/admin): Vue 3.5.44, TypeScript, vite; UI library: element-plus; state: (not detected)
- Languages: JavaScript (175), TypeScript (148), Vue (93), Python (76), Shell (51), SQL (34), Kotlin (22)
- Added by subagent: Monorepo without a root package.json: apps/admin (Vue 3.5 + Vite + element-plus), apps/device (Vite, no UI framework), apps/server (Fastify 5 + better-sqlite3), apps/android (Kotlin/Gradle), packages/shared (source: ls apps packages; apps/server/package.json:16-21; .kh/init/facts.json stacks.vue).
- Added by subagent: Server runs TypeScript directly via Node's built-in type stripping, no build step; requires Node >=22.18, local is v22.22.0 (source: apps/server/package.json:7-8; apps/server/src/app.js:18; node -v).
- Added by subagent: All three tsconfigs are noEmit + allowImportingTsExtensions, so imports keep the .ts/.js extension; admin and server are strict (source: apps/admin/tsconfig.json:6-8; apps/server/tsconfig.json:6-8; apps/device/tsconfig.json:8-9).
- Added by subagent: Tests: server uses node:test (npm test = node --test test/*.test.js, 63 files) and packages/shared uses node --test; admin/device have no test script (source: apps/server/package.json scripts; packages/shared/package.json scripts; ls apps/server/test).
- Added by subagent: No type-check script exists although vue-tsc and typescript are devDependencies (source: apps/admin/package.json:22-24; apps/server/package.json:26; scripts of apps/*/package.json).
- Added by subagent: Release build runs npm ci && npm run build per app and installs server deps on the host (source: deploy/scripts/build.sh:8,45).
- Added by subagent: Server config fails fast on invalid env values and defaults to 127.0.0.1:8300; payment/voice/xmax keys come from .env (source: apps/server/src/config.js:14,26,100-101; apps/server/.env.example).
- Added by subagent: Schema changes are numbered SQL migrations; the latest is 034_sponsor_hours_training.sql (source: ls apps/server/src/migrations).

## Hard constraints

- Contracts: API fields shared by server and admin/device, types in `packages/shared/src`, SQL migrations in `apps/server/src/migrations/`, and published docs. When one changes, update every caller in the same change and say so in the commit message. Never edit a migration that has already shipped; add a new numbered one.
- Decisions live in `docs/` and `spec/` (each change's requirements and design in `spec/changes/<change>/`). Do not write approaches that conflict with them; if one must change, say so first.
- Ask the owner first, never do on your own: push to GitHub, force-push, deploy, delete data or touch the production database or production config, message customers.
- Before changing a feature that writes data (garment upload and review, points and recharge, billing, device management), state the impact first.
- Do not commit secrets, `.env`, or generated logs and evidence files.

## Testing

- Any server change: `cd apps/server && npm test` must be fully green before it counts as done.
- Core logic (points, payments and orders, try-on sessions, billing) gets its tests written first.
- Frontend changes: at least `npm run build` passes in the changed app (`apps/admin` or `apps/device`).
- How to verify: lint and type check on changed files, `python scripts/check-lint.py --ci`, and walk a real path with `shanshang-verify`.

## Replies

- Chinese, conversational, conclusion first then the evidence, few technical terms.

## Project routing

| Situation | Read first |
|---|---|
| Creating or changing pages, components, API calls, styles | `shanshang-frontend` |
| Build, test, push, release, CI is red | `shanshang-build` |
| Verifying a change, reproducing a problem, before saying "done" | `shanshang-verify` |

## Build and release

```bash
cd apps/admin && npm run dev       # Frontend dev (apps/admin)
cd apps/admin && npm run build     # Frontend build (apps/admin)
cd apps/admin && npm run preview   # Frontend preview (apps/admin)
cd apps/server && npm test         # Server tests (node:test)
```

- No pre-push hook and no CI yet: run `python scripts/check-lint.py --ci` yourself before every push.
- Release steps are in `shanshang-build`.

## Project notes

- Server: new files are TypeScript (`.ts`, run directly by Node's type stripping); existing `.js` files need not be migrated when touched.

## Repeated mistakes

- Build output not under the app base (Git Bash path conversion, blank page in production): picked in `.kh/init/mistakes.md`, to be landed by `kh-rule`; until then see `shanshang-build` (Pitfalls already hit).

## Where to look

- Skills: `.agents/skills/` (read natively by Codex); `.claude/skills/` is a generated entry for Claude Code, do not edit it by hand.
- Check catalog: `docs/LINT-CATALOG.md`; gate config: `scripts/lint/lint.json`.
