---
change: security-billing-architecture-hardening
round: 2
date: 2026-11-30
conclusion: pass
issues: { critical: 0, major: 0, minor: 0, open: 0 }
---

# Verify: security-billing-architecture-hardening

## Findings
| ID | Severity | Location | Finding | Status | Rounds |
|----|----------|----------|---------|--------|--------|
| V-1 | critical | apps/server/src/lib/rtCapability.ts:315-327 | `verifyBeforeEndpoint` does not reject already-closed `tryon_billing_session` rows and `sweepStaleTryonBillingSessions` (`rtCapability.ts:475-489`) closes stale sessions after 45s without calling `forceCloseUpstream`, so subsequent `/relay` and `/heartbeat` calls (e.g. after sending `firstHeartbeatGraceSeconds: 600` allowed by `rtProxy.js:121`) still forward 200 to upstream while `onTryonRelayGarment` (`:424`) and `onTryonHeartbeat` (`:445`) silently skip all `TRYON_CONSUME` billing. | fixed(r2) | r1→r2 |
| V-2 | major | apps/server/src/lib/rtCapability.ts:179-183 | `bindCreatedSession` (`rtCapability.ts:355-360`) never populates `rt_capability.upstream_session_id` for `scope === 'tryon'`, and `revokeDeviceCapabilities` never iterates `openTryons`, so disabling or reassigning a device during an active try-on session fails to send `DELETE /session/:id` to upstream as required by `proposal.md` (`S-C02`) and `design.md §2`. | fixed(r2) | r1→r2 |
| V-3 | major | apps/server/src/routes/device.js:181-187 | In production `authoritative` mode, any legitimate offline-queued segment in `apps/device/src/segments.js:91-99` delayed more than 15 minutes (`RECENT_TRYON_WINDOW_MS`) gets `403 BILLING_MISMATCH`, which `segments.js:98` keeps in `localStorage` and retries indefinitely while repeatedly accruing `billing.tamper` (`score: 40`) security strikes. | fixed(r2) | r1→r2 |
| V-4 | major | scripts/tryon-display-fixture.mjs:417-425 | The `D-V12` `verify:` clause is unmet because no frontend test asserts that the public home screen hides shutdown/restart/Wi-Fi/settings controls, that 5 taps enforces the PIN gate (and rejects wrong PIN), or that re-opening within 10 minutes skips re-entering the PIN. | fixed(r2) | r1→r2 |
| V-5 | major | scripts/ui-home-entry.mjs:67-68 | Affected UI verification scripts `scripts/ui-home-entry.mjs:67-68` and `scripts/ui-tryon-workspace.mjs:22,93` were not updated when the public settings button was removed from `demoHome.js`, and both fail on fresh execution (`AssertionError`: actual `['精选试穿']` / count `1`). | fixed(r2) | r1→r2 |
| V-6 | major | apps/server/src/routes/device.js:188-197 | In `hybrid` mode (explicitly prescribed as the rollout/rollback mode in `proposal.md` Risk 1), `POST /api/device/tryon/segments` and `points.js:126` omit both garment visibility checks (`status='ready'`, `placement='display'`, `available_at<=now`, approved merchant) and RT proxy active-duration bounds required by `proposal.md` (`S-C01`) and `design.md:58`. | fixed(r2) | r1→r2 |
| V-7 | major | apps/server/src/lib/rtCapability.ts:120-127 | Charter Rule 4 / `design.md:64` violation: all three entitlement-revocation callers (`consumer/sessions.ts:38`, `consumer/testAccess.ts:34`, `consumer/orders.ts:57`) omit `log`, turning `log?.warn?.(...)` into a silent no-op on upstream network failure, and non-2xx HTTP responses from `doFetch` are neither checked nor logged. | fixed(r2) | r1→r2 |
| V-8 | minor | apps/device/src/views/deviceSettings.ts:43-47 | Charter Rule 4 minor violation: `saveOfflinePinVerifier` silently swallows `localStorage.setItem` errors without `console.warn`, hiding why offline PIN verification would later fail. | fixed(r2) | r1→r2 |
| V-9 | minor | apps/device/src/views/deviceSettings.ts:386-391 | Charter Rule 2 minor violation: `createDeviceSettings` still constructs and exports the unused `button: trigger` (and `deviceSettings.css:2-12` retains `.device-settings-open`) with zero remaining callers after `demoHome.js` migrated to the 5-tap title gate. | fixed(r2) | r1→r2 |

## Defended (round 2)
- `apps/server/src/lib/rtCapability.ts:121` (`console.warn` fallback when both explicit `log` and `ctx.log` are absent) → authorized by Charter Rule 4 and `design.md §2:64`; production Fastify runtime provides `ctx.log` via `apps/server/src/app.js:96`.
- `apps/server/src/routes/device.js:189,203` (`maxBatchMs = Math.max(MAX_SEGMENT_MS, tryonMaxMinutes * 60_000)` and `proxyUsage.sessions > 0` guard in `hybrid` mode) → authorized by `proposal.md ## Why` (preserve `points.test.js:166` 6-minute segment contract and legacy Windows 1.0.8 non-proxy clients) and `design.md §1:58`.
- `apps/server/src/payments/orders.ts:130,137,231` (`skipCooldown: true` passed by `reconcileStaleOrders`) → resolves round-1 note on wasted `stale_attempts`; bounded by 6h schedule or admin-only route and 20-order batch cap.
- Round-1 defended items (`allowLegacyRtToken`, `cap.upstream_session_id !== null` guard, offline PBKDF2 fallback, PBKDF2 hash & initial PIN `886629`, manual stale-reconcile button placement, `reconcileStaleRecharges` timer error logging) remain valid and unchanged.

## Notes (round 2)
- All round-1 notes addressed: `Settings.vue:164` checks `!form.deviceMaintenancePin` before `markClean()`; `orders.ts:231` passes `skipCooldown: true`; `architectureHardening.test.js:58-72` asserts explicit 500-minute batch (50 × 10 min) with unchanged merchant balance (`10_000`); `tryon-display-fixture.mjs:382-385` stubs `debug-bypass/status` and `sec/b`.
- Pre-existing legacy UI test drift (unrelated to this change): `scripts/ui-tryon-workspace.mjs` passes updated line-22 (`count === 1`) and times out at line 29 waiting for superseded `.tryon-stage` (`browse.js` untouched since 2026-11-28).
- `Not in this change` exclusion zones (`deploy/nginx/dedicated-https.conf`, `releaseMigration.test.js`, production WeChat secrets/deploy, consumer state-machine merge / AudioWorklet, parallel spec archiving) remain untouched.
- Three UI screenshots in `spec/changes/security-billing-architecture-hardening/screens/` (`home-public-1080.png`, `pin-gate-error-1080.png`, `settings-unlocked-1080.png`) were visually inspected by the independent verifier and match `screens.md` and `D-V12`.

## Evidence (round 2)
- `ast-grep scan --config C:\Users\22812\.gemini\config\plugins\spec\skills\spec-core\rules\sgconfig.yml <55 changed files>` → exit 0, 0 hits
- `Select-String -Pattern 'DEVLOG' <55 changed files>` → 0 hits
- `Select-String -Pattern 'addJavascriptInterface|JavascriptInterface|_ShanshangNative\b' apps/android/app/src/main/**` → 0 hits
- `node --test test/*.test.js` (cwd `apps/server`) → exit 0, `tests 298, pass 298, fail 0`
- `tsc` (`apps/server`) + `vue-tsc` (`apps/admin`) + `tsc --project apps/device/tsconfig.json` + `py_compile` (11 `scripts/*.py`) → exit 0
- `node --experimental-vm-modules --test scripts/device-identity.test.mjs scripts/kiosk-identity.test.mjs scripts/tryon-errors.test.mjs` → exit 0, `tests 21, pass 21, fail 0`
- `node --test scripts/security-frontend.test.mjs scripts/anti-ai-frontend.test.mjs` → exit 0, `tests 17, pass 17, fail 0`
- `node --experimental-vm-modules --test scripts/voice-agent.test.mjs` → exit 0, `tests 15, pass 15, fail 0`
- `npm.cmd run build` (`apps/admin` & `apps/device`) + `node scripts/ai-guard-assets-check.mjs --app both` → exit 0 (`[ai-guard] 全部通过`)
- `apps/android/gradlew.bat -p apps/android --no-daemon testDebugUnitTest lintRelease --rerun-tasks` → exit 0, `BUILD SUCCESSFUL` (54 actionable tasks)
- `apksigner.bat verify --verbose --print-certs app-release.apk` → exit 0, `Verifies`, `Verified using v2 scheme: true`
- `DEVICE_UI_DIST=1 node scripts/ui-maintenance-pin.mjs` → exit 0 (PASS 1080, PASS 390)
- `DEVICE_UI_DIST=1 node scripts/ui-home-entry.mjs` → exit 0 (PASS 1080x1920, 1440x900, 768x1024, 390x844, 320x740)
- `DEVICE_UI_DIST=1 node scripts/ui-device-wifi.mjs` → exit 0 (PASS 1440, PASS 390)
- `DEVICE_UI_DIST=1 node scripts/ui-device-camera.mjs` → exit 0 (PASS 1440, PASS 390)
- `DEVICE_UI_DIST=1 DEVICE_CONTROLS_CASE=settings node scripts/ui-device-controls.mjs` → exit 0 (PASS browser, client, failure, restart)
- `DEVICE_UI_DIST=1 DEVICE_CONTROLS_CASE=ads node scripts/ui-device-controls.mjs` → exit 0 (PASS 1080, PASS 390)
- `DEVICE_UI_DIST=1 node scripts/ui-tryon-workspace.mjs` → exit 1 at line 29 (updated line 22 passed; pre-existing `.tryon-stage` legacy drift)
- not run: `python scripts/manage.py android-release` full re-signing — no Android source changed since round 1; fresh `gradlew testDebugUnitTest lintRelease` passed and existing post-edit release APK passed `apksigner` V2 verification.
- pending live check: Real Android device WebView runtime roundtrip for `WebViewCompat.addWebMessageListener` (`_ShanshangNativePort`), real WeChat Pay sandbox/live stale-order reconciliation, and physical kiosk touch 5-tap + offline PIN unlock flow.

## Evidence (round 1)
Round 1 (2026-11-30, fail): server 297/297, Android 36/36 + signed V2 APK, typecheck/build/ai-guard green; opened V-1..V-9 across tryon stale/disable close, offline segments 403 retry, D-V12 UI tests, hybrid bounds, and force-close logging.
