---
name: shanshang-build
description: How to build, test, push, and release shanshang: local commands, which checks must pass before pushing, where CI is, where it releases to, how to roll back. Read this skill first whenever you build, run tests, push, release, or look into why CI is red (for the general approach see kh-start's shipping and gate-red playbooks).
---

# shanshang build and release

## Local commands

```bash
cd apps/admin && npm run dev       # Frontend dev (apps/admin)
cd apps/admin && npm run build     # Frontend build (apps/admin)
cd apps/admin && npm run preview   # Frontend preview (apps/admin)
cd apps/device && npm run build    # Device build (apps/device)
cd apps/server && npm run dev      # Server dev (reads apps/server/.env)
cd apps/server && npm test         # Server tests (node:test)
cd packages/shared && npm test     # Shared package tests
```

Type checks (all three were at 0 errors at initialization; any error blocks):

```bash
cd apps/admin && npx --no-install vue-tsc --noEmit -p tsconfig.json
cd apps/server && npx --no-install tsc --noEmit -p tsconfig.json
# apps/device has no typescript of its own; use the server's
node apps/server/node_modules/typescript/bin/tsc --noEmit -p apps/device/tsconfig.json
```

Before pushing (and pushing itself needs the owner's yes):

```bash
python scripts/check-lint.py --ci
```

plus the three type checks above and `npm test` in `apps/server` when server code changed.

## CI

- No CI yet. The local checks above are the gate; do not push if any is red.

## Release

- Scripts: `deploy/scripts/build.sh` (build), `deploy/scripts/deploy.sh` (deploy), `scripts/deploy_admin.sh|.py`, `scripts/deploy_consumer.sh|.py`, `scripts/deploy_subscription.sh|.py`, `scripts/deploy_subscription_remote.sh`. Runbooks: `docs/04-部署运维/部署手册.md`, `docs/04-部署运维/服务器与部署.md`.
- `deploy/scripts/build.sh` must finish with its output-path self-check passing; never bypass or weaken that check.
- Every deploy needs the owner's yes first. After a release, confirm it is really running with `shanshang-verify`.
- Rollback: `git revert` the change and redeploy, after asking the owner.

## Pitfalls already hit

- Blank page in production after building on Windows: Git Bash rewrites env values starting with `/` (`ADMIN_BASE=/sl/admin/` became `/Program Files/Git/sl/admin/`), so built asset paths miss the base. `build.sh` exports `MSYS_NO_PATHCONV=1` / `MSYS2_ENV_CONV_EXCL='*'` and self-checks every `src`/`href` in `dist/index.html` and `Program Files` in `dist/assets`. Keep both; if you add an app or entry, extend the self-check (2f07117968, b3160b7e64).
