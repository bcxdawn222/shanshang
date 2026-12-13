---
name: shanshang-verify
description: How to run shanshang like a user and leave evidence: environment, credentials, start and doctor through scripts/dev/verify.py, the feature map with a recipe per feature, cleanup. Use it before saying "done", when verifying a change, when reproducing a problem (kh-start's prove-it-works points here), or on a new machine.
---

# Verify shanshang

> **Draft**: filled in from detected facts; the rest is marked [TODO]. Before relying on it, run `kh-verify` (Build):
> it completes this skill, `scripts/verify/control.json` and the feature map, and runs start -> doctor -> one feature
> -> evidence -> cleanup end to end. It removes this note only after that run passes.

Keep this skill true as the app changes: when a step here is wrong or a feature is missing, fix it in the same change
(`kh-start/references/evidence.md`). A full check of every feature is `kh-verify` (Audit).

## Environment [TODO]

What a new machine needs before the first start, written as steps someone else can follow. Detected clues:

- Toolchain clues: apps/android/gradlew, apps/admin: vite (npm)
- Containers: not detected
- Local config files: not detected
- Database migrations: apps/server/src/migrations/; seed / schema files: apps/server/src/migrations/001_init.sql
- Devices: Android app (emulator / device, adb)
- Setup docs: docs/04-部署运维/反AI诱捕层部署与验证.md, docs/04-部署运维/安卓广告机Kiosk部署与DeviceOwner指南.md, docs/04-部署运维/服务器与部署.md, docs/04-部署运维/部署手册.md

Fill in, each with the command that checks it:
- Toolchain: versions and where they are installed (JDK, build tool, Node, IDE-only builders such as HBuilderX). [TODO]
- Database: which instance is used for testing (local container, shared test server), and how to get the schema and
  seed data onto an empty one. [TODO]
- External services: for each (third-party APIs, message queues, SMS, payment), use a test account or a stub, and which. [TODO]
- Devices: emulator or device, how it is started and connected (for example `adb connect`), read from env vars, not hard-coded. [TODO]
- Parallel copies: ports and database names per worktree come from `.env`, so two lines of work do not hit the same instance. [TODO]

## Credentials

Verification needs real connection settings and test accounts. They live in `.env` at the project root, never in git,
skills or scripts; `.env.example` (keys only, no values) is committed so the next person knows what is needed.

1. **Look before asking.** Existing credential sources detected in this project (key names only):

   - `apps/server/.env.example`: ADMIN_PASSWORD, ADMIN_PORTAL_URL, ADMIN_USERNAME, HOST, PAYMENT_FACTORY_API_KEY, PAYMENT_FACTORY_NOTIFY_URL, PAYMENT_OVERSEAS_API_KEY, PAYMENT_OVERSEAS_NOTIFY_URL, PUBLIC_BASE_URL, SEED_DEMO_PASSWORD, SEED_DEMO_USERNAME, WECHAT_NOTIFY_URL
   - `deploy/server.env.example`: ADMIN_PASSWORD, ADMIN_USERNAME, ALLOW_LEGACY_RT_TOKEN, DEVTOOL_BYPASS_SECRET, HOST, PUBLIC_BASE_URL, VOICE_AGENT_API_KEY, VOICE_AGENT_ASR_API_KEY, VOICE_AGENT_ASR_BASE_URL, VOICE_AGENT_BASE_URL, VOICE_AGENT_TTS_API_KEY, VOICE_AGENT_TTS_BASE_URL

   Also check setup docs and the local config files above. For each value you need and find, ask the owner only to
   confirm it, one short list: 「测试库用 .env 里的 XXX_TEST_DB_*，对吗？」 (show the file and key, never the value).
2. **Ask only for what is missing**, in one message: each key, what it is for, and where it will be stored
   (「放在项目根目录的 .env，已被 git 忽略」). Owners usually provide them.
3. **Store**: write the values to `.env`; make sure it is ignored (`git check-ignore -q .env`, otherwise add `.env` to
   `.gitignore`); add the keys without values to `.env.example`. Scripts read them from the environment or `.env`.
4. **Not provided**: mark that step 「需要人工接入」 here and in your report, verify everything that does not need it,
   and say exactly what was not verified. Do not guess, borrow other credentials, or skip silently.
5. **Never use production credentials for verification.** If only production ones exist, stop and ask the owner.
   Never echo secret values back in replies or logs.

## Start, doctor, stop

The services and checks are in `scripts/verify/control.json`; the commands are the same in every project:

```bash
python scripts/dev/verify.py up          # start what is not running; waits for each ready signal; safe to rerun
python scripts/dev/verify.py doctor      # read-only: worth driving? run it first, and again after anything surprising
python scripts/dev/verify.py down        # stops only what up started; evidence stays
```

Detected start commands (drafted into `control.json`):

- The project's own start / health / smoke scripts (read these before trusting the guesses below): scripts/preview_original.py, scripts/preview_original.sh
- Frontend (apps/admin): `npm run dev`

Detected doctor checks:

- Frontend (apps/admin): the dev server URL renders [TODO: add it to control.json doctor]

Migrations and seed data needed from an empty database: [TODO].

## Driving the app [TODO]

What drives it: browser automation (prefer existing Playwright/Cypress), HTTP requests, or the command line. Write the
real base URL, login step and tools here; each feature's recipe is in its map file.

## Evidence

- `python scripts/dev/verify.py evidence <feature> -- <command>` keeps one file per run in
  `.kh/tmp/evidence/<date>-<feature>/` (git-ignored): `NN-command.txt` with the command, time, exit code, then
  `--- stdout` and `--- stderr` sections. It prints only the sizes and the path; read the parts you need (`--echo`
  prints it all). Screenshots and exports go in the folder it prints.
- On a shared target (staging), a result counts only if the target runs your commit: a doctor check with
  `"commit": true` checks that. Without your commit there, the result is not evidence for your change.
- Proof rules are in `features/README.md` (Proof and skip reporting).

## Scripts

- One-off scripts and logs for a single check: `.kh/tmp/`; never committed.
- Checks worth running again: [TODO] the folder for kept verification scripts (for example `scripts/verify/`).
  No hard-coded machine paths, devices or accounts: read them from `.env` or arguments, and list each script here
  with the command that runs it.

## Feature map

`features/README.md` lists one file per feature: how a user gets there, how to drive it, what result proves it, and
gotchas. Read the index before driving the app, then follow the matching file.
