# shanshang verification map

The maintained source for verifying what users of shanshang can see and do. Read this index before driving the app,
then use the matching feature file as the recipe. The format is the contract below (more detail in the kh skill
file `kh-verify` / `feature-map.md`, from the kh MCP server).

## Baseline preconditions

- Start with `python scripts/dev/verify.py up`; require `python scripts/dev/verify.py doctor` to pass.
- Never drive an instance this run did not start or check with doctor.
- Seed data every recipe assumes: [TODO] (accounts, master data, and how to restore it).

## Driving conventions

- Start every recipe from the baseline state unless its preconditions say otherwise.
- Prefer stable handles: ARIA roles and names, `data-*` attributes, API paths, prompt strings. Never coordinates,
  generated CSS classes or DOM position.
- Treat every command as literal; keep quoted names and flags unchanged. Secrets come from `.env` as `${VAR}`.
- Undo what a recipe creates (delete the created rows or files), but keep the evidence.
- [TODO] the base URL, how to log in, and the tool that drives the UI.

## Proof and skip reporting

- Capture the user action and the resulting state, not only the final screen.
- UI proof includes an ARIA snapshot and a screenshot with the app identity visible. CLI proof includes the command,
  stdout, stderr, and exit code. Record the feature ID and entry point used with every artifact.
- Drive the real user path, not internal setters or test-only endpoints. Verify side effects (files, rows, messages)
  alongside what is visible. For a dry-run or test mode, verify what it actually skips by observing.
- API and CLI proof is kept with `verify.py evidence <feature> -- <command>`: one file per run,
  `NN-command.txt`, with the command, time and exit code, then `--- stdout` and `--- stderr` sections.
- A mutation is confirmed through a second, read-only view of the stored value.
- Report an unreachable path with the command tried and the unmet precondition.
- Never report a skipped entry point as verified through a different path. A proof that drives one convenient entry
  point is incomplete when the map lists others.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph on what the user sees, then exactly four H2 sections in
this order: `Sub-features`, `How to get to it (user's view)`, `Driving it` (starts with `Preconditions:`), `Gotchas`.

## Features

Scope: server, admin and device. The Android shell (`apps/android`) is out of scope; verify it by hand when it changes.

- Device try-on with points deduction: apps/device/src/views/tryon.js + routes/devicePoints.ts [TODO: write its file and link it here (kh-verify Build)]
- Garment upload and review: /merchant/garments, /admin/garments (routes/merchantGarments.js, routes/adminGarments.js) [TODO: write its file and link it here (kh-verify Build)]
- Points and recharge: /merchant/points, /admin/points (routes/recharge.ts, routes/adminPoints.js) [TODO: write its file and link it here (kh-verify Build)]
- Body-pose size recommendation: device views/bodySizing.ts + /merchant/size-charts (routes/sizeCharts.ts) [TODO: write its file and link it here (kh-verify Build)]
- Device management: /admin/devices, /merchant/devices (routes/device.js, routes/devicePower.js) [TODO: write its file and link it here (kh-verify Build)]
