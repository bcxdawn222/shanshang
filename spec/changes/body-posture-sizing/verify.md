---
change: body-posture-sizing
round: 0
stage: apply_working_checks
date: 2026-11-30
conclusion: pending_authorization
issues: { critical: 0, major: 0, minor: 0, open: 0 }
---

# Verify: body-posture-sizing

## Findings
| ID | Severity | Location | Finding | Status | Rounds |
|----|----------|----------|---------|--------|--------|

## Independent Audit Status
- Independent `spec-verifier` subagent audit (round 1): **NOT DISPATCHED (awaiting explicit user authorization)** per `spec/rules/AGENTS.md`. Main-agent working checks below are recorded strictly as developer evidence and do not replace independent verification.

## Main-Agent Working Checks (Implementation Evidence)
- `python scripts/manage.py test`: **PASS (309/309 passed, 0 failed)** — covers `apps/server/test/sizingEngine.test.js` (5/5), `apps/server/test/sizingV2.test.js` (3/3), `apps/server/test/sizingI18n.test.js` (3/3), `apps/server/test/points.test.js`, and full legacy regression suite (recorded in task-789 output; zero server/shared code changes after task-789).
- `python scripts/manage.py typecheck`: **PASS (4/4 exit 0)** — server `tsc`, admin `vue-tsc`, device `tsc --project apps/device/tsconfig.json`, and Python `py_compile`, log `logs/typecheck-20261130-230809-064187.log`.
- `python scripts/manage.py build admin device`: **PASS (exit 0, including stealth-gate obfuscator and head-runtime `.gz` precompression)**, log `logs/build-20261130-230818-324959.log`.
- `node scripts/ui-sizing-v2.mjs` (Chromium Playwright against built `apps/device/dist` and `apps/admin/dist`): **PASS (exit 0, 12 screenshots captured and visually inspected — see `screens.md`)**:
  - Default `sizingEnabled=false` hides `体型尺码` tile and loads zero `bodyPose|bodySizing|pose_landmarker` resources.
  - Enabled `sizingEnabled=true` reveals `体型尺码` tile; 5-tap maintenance PIN opens calibration modal; uncalibrated kiosk degrades cleanly to quick height chips; unlinked garment refuses definitive size.
  - Child protection mode hides adult controls, camera buttons, adult styling card, and adult garment recommendations.
  - 1-tap try-on jump carries `.badge-sizing` from volatile memory; `localStorage`/`sessionStorage` remain free of measurements; `pagehide` clears volatile session; passive visits never pre-seed shared session.
  - Outbound `POST /api/device/sizing-events` payloads verified free of `heightCm`, `chest`, and `image`.
  - Bilingual & Overseas Imperial checks: one-tap `#lang-toggle` switches kiosk between Chinese and English (`Style Studio`, `Body & Size`, English body shape + styling advice + `US M` prefix); switching to English auto-switches units to `ft'in"` / `lbs` (`5'5"`, `130 lbs`), with manual `cm·kg` / `ft·in·lbs` toggle inside sizing panel; overseas device configured with `defaultLocale=en, defaultUnit=imperial` boots directly in English & Imperial; Admin Console switches via `.lang-btn` and displays `Locale / Units` (`EN · Imperial`), while Merchant Size Chart Editor supports `US/EU/UK/INTL/CN` size systems and `Imperial (in / lbs)` input with canonical `cm/kg` storage.
- `DEVLOG:` residue scan: **0 matches**.

## Pending Real-Hardware / Field Acceptance Items
- Real USB RGB webcam frame-rate verification (`pose_landmarker_full.task` vs automatic `lite` fallback) on physical Windows Electron / Android WebView pilot kiosks.
- 30–50 subject real-human tape-measure and try-on verification using `pilot-validation-sheet.md` before enabling `device.sizing_enabled = 1` on commercial store devices.
