# 汉邦接入：积分代付、每日休眠、训练等待可调 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让被代付商家（汉邦）的服饰扣代付方积分、与代付方服饰同屏显示，设备可按台设置每日休眠，国内训练等待可在平台和商家两级调整。

**Architecture:** 迁移 034 给 `merchant` 加代付方和训练覆盖字段，给 `device` 加休眠时段。服务端在服饰可见性、设备范围、扣费三处统一改用 `payerOf`，被代付商家的后台接口和其设备接口一律不下发余额；训练等待集中到新的 `lib/trainWindow.js`；休眠时段随心跳下发，设备网页用一个纯函数判断时段并显示全黑休眠层。

**Tech Stack:** Fastify + better-sqlite3（`apps/server`，node:test），Vue 3 + Element Plus（`apps/admin`），Vite + TypeScript（`apps/device`）。

**Spec:** `docs/superpowers/specs/2026-12-11-hanbang-sponsor-hours-design.md`

## Global Constraints

- 迁移编号 `034_sponsor_hours_training.sql`；试穿模型设计的迁移顺延为 035。
- 没有代付方的商家，扣费、可见性和积分显示必须与现状逐字节一致（现有测试不改即通过）。
- 时间一律按北京时间 `HH:MM`，格式正则 `^([01][0-9]|2[0-3]):[0-5][0-9]$`。
- 训练分钟为整数 1–240，最短 ≤ 最长；平台默认 50 / 70。
- 错误码：`PAYER_INVALID`(400)、`PAYER_CHAIN`(409)、`POINTS_SPONSORED`(409)、`SLEEP_WINDOW_INVALID`(400)。
- 代付方余额只在总后台可见：被代付商家的商家后台接口和绑定它的设备接口，都不返回余额、`balanceAfter`、隐藏状态、低积分提醒和代付方名称。
- 海外版分支（`effectiveUiMode === 'overseas'`）行为不变。
- 不提交、不推送 git（工作区有大量未提交的已上线改动，沿用既往做法）；每个任务结束记录改动文件清单。

## Review Focus

- 跨午夜时段 21:00–08:00：07:59 在休眠、08:00 恢复、20:59 正常、21:00 休眠；`from == to` 被拒。→ Task 6、Task 7
- 顾客正在试穿时到达 21:00：本次会话不被打断，回到待机后才黑屏。→ Task 7
- 代付方余额低于隐藏阈值或代付方被停用：汉邦的服饰和演示商家的服饰一起隐藏，试穿校验同样拒绝。→ Task 1
- 代付链：已给别人代付的商家不能再设代付方，被代付商家不能成为别人的代付方，也不能设自己为代付方。→ Task 4
- 余额泄露：汉邦账号和宿迁设备从任何接口（积分页、首页、流水与导出、心跳、结算响应、设备积分看板）都拿不到演示商家的余额、余额列或隐藏状态。→ Task 2、Task 3

---

### Task 1: 迁移与代付核心（可见性 + 扣费）

**Files:**
- Create: `apps/server/src/migrations/034_sponsor_hours_training.sql`（内容见 spec「数据」）
- Modify: `apps/server/src/lib/points.js`（新增函数）
- Modify: `apps/server/src/lib/garments.js:36-120`（`deviceGarments`、`findVisibleDeviceGarment`、`findVisibleGarmentByRefUrl`）
- Modify: `apps/server/src/routes/deviceSnapshots.js:60-70`（`findVisibleGarment` 语句）
- Modify: `apps/server/src/lib/rtCapability.ts:396-425`（`settleTryonSessionRow`）
- Test: `apps/server/test/pointsSponsor.test.js`

**Interfaces:**
- Produces: `pointsPayerId(db, merchantId: number): number`（无代付方返回自身）
- Produces: `garments.js` 导出常量 `PAYER_JOIN_SQL`（`JOIN merchant pm ON pm.account_id = COALESCE(m.points_payer_id, m.account_id) JOIN account pa ON pa.id = pm.account_id`）和 `DEVICE_SCOPE_SQL`（`(? IS NULL OR g.merchant_id = ? OR g.merchant_id = (SELECT points_payer_id FROM merchant WHERE account_id = ?))`）；三个可见性函数签名不变，`merchantId` 参数现在表示「设备商家」。

- [ ] **Step 1: 写失败测试**（沿用 `test/devicePower.test.js` 的建库、建商家、建设备 helper）

```js
test('代付：汉邦服饰扣演示商家积分，流水记服饰与代付备注', ...)
  // demo(余额 500) 代付 hanbang；设备绑 hanbang；对 hanbang 的服饰结算 60s 分段
  assert.equal(ledger.merchant_id, demo.id); assert.equal(ledger.garment_id, hanbangGarment.id);
  assert.equal(ledger.note, '代付·汉邦'); assert.equal(balanceOf(hanbang), 0);
test('代付：绑定 hanbang 的设备同时看到 hanbang 与 demo 的服饰', ...)
  assert.deepEqual(deviceGarments(db, t, hanbang.id).map(g => g.merchantId).sort(), [demo.id, hanbang.id].sort());
test('代付：代付方余额低于隐藏阈值或被停用时两边服饰都隐藏', ...)
  assert.equal(deviceGarments(db, t, hanbang.id).length, 0);
  assert.equal(findVisibleDeviceGarment(db, t, hanbangGarment.id, hanbang.id), undefined);
test('代付：解除后新扣费回到服饰商家，余额 0 时其服饰隐藏，历史流水不动', ...)
test('无代付：设备只看自己商家的服饰，其他商家服饰不可见', ...)
```

- [ ] **Step 2: 运行确认失败**

Run: `cd apps/server && node --test test/pointsSponsor.test.js`
Expected: FAIL（`points_payer_id` 列不存在 / `pointsPayerId` 未导出）

- [ ] **Step 3: 实现** 迁移 034、`pointsPayerId`；三个可见性查询和 `deviceSnapshots` 的语句把 `m.balance_milli >= ?` 换成 `pm.balance_milli >= ? AND pa.status = 'approved'`，商家过滤换成 `DEVICE_SCOPE_SQL`（参数顺序为 设备商家 ×3）；`settleTryonSessionRow` 的 `appendEntry` 用 `pointsPayerId(db, row.active_merchant_id)` 作 `merchantId`，两者不同时 `note` 写 `代付·${品牌名}`，`merchantExists` 改查代付方。

- [ ] **Step 4: 运行通过**

Run: `cd apps/server && node --test test/pointsSponsor.test.js test/points.test.js test/stats.test.js`
Expected: 全部 PASS

- [ ] **Step 5: 记录改动文件清单**

### Task 2: 设备侧范围与积分显示

**Files:**
- Modify: `apps/server/src/lib/points.js:140-170`（`scopeMerchantId` 归属校验）
- Modify: `apps/server/src/routes/deviceEvents.js:53`、`apps/server/src/routes/device.js:104,218,248,253`、`apps/server/src/routes/devicePoints.ts:21-38`
- Modify: `apps/device/src/pointsApi.ts`（`balance` 允许 `null`，`balanceAfter` 可缺省）、`apps/device/src/views/pointsDashboard`（余额为 `null` 时隐藏余额卡、余额列和充值码）
- Test: `apps/server/test/pointsSponsor.test.js`

**Interfaces:**
- Consumes: `pointsPayerId`（Task 1）
- Produces: `inDeviceScope(db, scopeMerchantId: number | null, garmentMerchantId: number): boolean`（`points.js` 导出）
- Produces: `pointsSnapshotForDevice(db, deviceMerchantId: number | null)`，返回结构同 `pointsSnapshot`；设备商家被代付时 `balance: null`、`lowPointsAlert: false`，否则与 `pointsSnapshot` 相同。

- [ ] **Step 1: 写失败测试**

```js
test('代付：设备上报 demo 服饰的试穿事件被接受，第三方商家的被拒', ...)
test('代付：心跳、结算响应、设备积分看板都不返回余额', ...)
  // demo 余额 4，低于低积分提醒线
  assert.equal(heartbeat.json().pointsBalance, null); assert.equal(heartbeat.json().lowPointsAlert, false);
  assert.equal(settle.json().balance, null); assert.equal(settle.json().lowPointsAlert, false);
  assert.equal(dashboard.json().balance, null); assert.equal(dashboard.json().hidden, false);
  assert.ok(dashboard.json().items.every((i) => !('balanceAfter' in i)));
test('代付：设备积分看板记录按代付方 + 本设备查询', ...)
test('无代付：心跳和看板的余额字段与现状一致', ...)
```

- [ ] **Step 2: 运行确认失败** — `cd apps/server && node --test test/pointsSponsor.test.js`，Expected: 新增的前 3 条 FAIL
- [ ] **Step 3: 实现** 归属校验改用 `inDeviceScope`；`queryLedger`、`consumptionSummary` 的商家参数改为 `pointsPayerId(db, device.merchant_id)`；心跳和两处结算响应改用 `pointsSnapshotForDevice`；设备积分看板被代付时 `balance: null`、`hidden: false`、记录去掉 `balanceAfter`；设备网页放宽 `pointsApi.ts` 校验，看板在 `balance === null` 时隐藏余额卡、余额列和充值码（低积分弹窗已按 `null` 关闭）。
- [ ] **Step 4: 运行通过** — `cd apps/server && node --test test/pointsSponsor.test.js test/devicePoints*.test.js test/device*.test.js` + `python manage.py typecheck` + `python manage.py build device`，Expected: PASS、exit 0
- [ ] **Step 5: 记录改动文件清单**

### Task 3: 被代付商家后台隐藏余额与充值拦截

**Files:**
- Modify: `apps/server/src/routes/merchant.js:54,100-126` 及充值下单路由（积分页、流水与导出、充值）
- Modify: `apps/server/src/lib/points.js`（新增函数）
- Modify: `apps/admin/src/api/points.ts`、`apps/admin/src/views/merchant/Points.vue`、`apps/admin/src/views/merchant/Home.vue`、`apps/admin/src/views/merchant/MerchantSettings.vue`、`apps/admin/src/components/points/ConsumptionTable.vue`（海外 `OverseasPoints.vue` 不动）
- Test: `apps/server/test/pointsSponsor.test.js`

**Interfaces:**
- Produces: `consumptionSummaryByGarmentOwner(db, ownerId: number, now: number)`，返回结构与 `consumptionSummary` 相同，只统计 `garment.merchant_id = ownerId` 的 `TRYON_CONSUME`。
- Produces: 被代付时 `GET /merchant/points` 返回 `{ sponsored: true, balance: null, balanceMilli: null, usageMs, summary }`，不含 `hideThreshold`、`hidden`、`lowPointsWarnThreshold`、`lowPointsAlert`，`usageMs`/`summary` 为自己服饰的消耗；商家流水与导出只列自己服饰的 `TRYON_CONSUME`，不含 `balanceAfter`。未被代付时多 `sponsored: false`，其余与现状一致。

- [ ] **Step 1: 写失败测试**

```js
test('被代付商家：积分页不含任何余额字段，只有自己服饰消耗', ...)
  assert.equal(body.sponsored, true); assert.equal(body.balance, null);
  for (const k of ['hideThreshold', 'hidden', 'lowPointsAlert', 'lowPointsWarnThreshold']) assert.ok(!(k in body));
  assert.equal(JSON.stringify(body).includes('平台演示商家'), false);
test('被代付商家：流水与导出只有自己服饰的试穿消耗，且没有余额列', ...)
test('被代付商家：充值套餐与下单返回 409 POINTS_SPONSORED', ...)
test('普通商家：积分页 sponsored 为 false，其余结构不变', ...)
```

- [ ] **Step 2: 运行确认失败**，Expected: 4 条 FAIL
- [ ] **Step 3: 实现** 路由与函数；前端在 `sponsored` 为真时：积分页只显示「试穿积分由平台统一结算」和消耗统计，隐藏余额、低积分提醒和充值入口；流水表隐藏「余额」列；首页「积分余额」显示「平台结算」，去掉「积分充值」按钮和充值待办；设置菜单「积分充值与流水」改为「试穿消耗」。
- [ ] **Step 4: 运行通过** — `cd apps/server && node --test test/pointsSponsor.test.js test/merchant*.test.js`，以及 `python manage.py typecheck`，Expected: PASS、exit 0
- [ ] **Step 5: 记录改动文件清单**

### Task 4: 总后台编辑商家（品牌名、代付方、训练覆盖）

**Files:**
- Modify: `apps/server/src/routes/admin.js`（在 `/admin/merchants/:id/*` 路由旁新增 PATCH）
- Modify: 商家列表视图（`apps/admin/src/views/admin/` 下渲染商家列表、含「重置密码」按钮的页面）与 `apps/admin/src/views/admin/AuditLogs.vue`（动作名 `merchant.update` →「编辑商家」）
- Test: `apps/server/test/adminMerchantEdit.test.js`

**Interfaces:**
- Produces: `PATCH /admin/merchants/:id`，body 见 spec「接口」，返回 `{ merchant }`（现有商家视图，加 `pointsPayerId`、`trainMinutes: {min,max} | null`）；商家列表接口同样带这两个字段。

- [ ] **Step 1: 写失败测试**

```js
test('改品牌名并写审计，before/after 正确', ...)
test('设代付方：自己→400 PAYER_INVALID；未审核→400；代付方已被代付→409 PAYER_CHAIN；本商家正给别人代付→409 PAYER_CHAIN', ...)
test('trainMinutes：{40,40} 通过；{50,40}→400；{0,10}→400；null 清除覆盖', ...)
test('商家账号调用返回 403；空 body 返回 400', ...)
```

- [ ] **Step 2: 运行确认失败** — `cd apps/server && node --test test/adminMerchantEdit.test.js`
- [ ] **Step 3: 实现** 路由（单事务，校验顺序按测试）与编辑对话框（代付方下拉只列 `points_payer_id IS NULL` 且已审核、不是自己的商家）。
- [ ] **Step 4: 运行通过** — 同上命令 + `python manage.py typecheck`
- [ ] **Step 5: 记录改动文件清单**

### Task 5: 训练等待两级可调

**Files:**
- Create: `apps/server/src/lib/trainWindow.js`
- Modify: `apps/server/src/routes/merchantGarments.js:178-182`（国内分支）、`apps/server/src/lib/garments.js:13-14`（删除常量或改为默认值导出）
- Modify: `apps/server/src/routes/admin.js:444-470` 与 `apps/server/src/lib/settings.js`（两项新设置）、`apps/admin/src/views/admin/Settings.vue`
- Test: `apps/server/test/trainWindow.test.js`

**Interfaces:**
- Produces: `domesticTrainWindow(db, merchantId: number): { minMs: number, maxMs: number }`

- [ ] **Step 1: 写失败测试**

```js
test('默认 50–70 分钟', () => assert.deepEqual(domesticTrainWindow(db, m), { minMs: 3_000_000, maxMs: 4_200_000 }));
test('商家覆盖 40–40 → available_at = created_at + 2_400_000', ...) // 上传接口实测
test('平台改为 30–45 后未覆盖商家用新值；PUT settings 最短>最长返回 400', ...)
test('海外商家仍用 overseas_train_* 设置', ...)
```

- [ ] **Step 2: 运行确认失败** — `cd apps/server && node --test test/trainWindow.test.js`
- [ ] **Step 3: 实现**；平台设置页加「国内训练等待」两个数字框（1–240）。
- [ ] **Step 4: 运行通过** — 同上 + `node --test test/merchantGarments*.test.js` + `python manage.py typecheck`
- [ ] **Step 5: 记录改动文件清单**

### Task 6: 休眠时段后端与电源对话框

**Files:**
- Modify: `apps/server/src/lib/devicePower.js:17-24`（`powerScheduleBody`）、`apps/server/src/routes/devicePower.js:34-100`、`apps/server/src/routes/device.js:115-120`（心跳）
- Modify: `apps/admin/src/components/devices/DevicePowerDialog.vue`、`apps/admin/src/api/devicePower.ts`
- Test: `apps/server/test/devicePower.test.js`

**Interfaces:**
- Produces: 电源状态视图和心跳都带 `sleepWindow: { from: string, to: string } | null`；`normalizeSleepWindow(from, to): {from,to} | null`（`lib/devicePower.js` 导出）。

- [ ] **Step 1: 写失败测试**

```js
test('设置休眠 21:00–08:00：心跳返回 sleepWindow，审计记录', ...)
test('from==to、只给一项、格式错误 → 400 SLEEP_WINDOW_INVALID', ...)
test('只改 sleepWindow 不影响 powerOffAt；只改 powerOffAt 不影响 sleepWindow', ...)
test('商家只能设自己的设备，他人设备 403', ...)
```

- [ ] **Step 2: 运行确认失败** — `cd apps/server && node --test test/devicePower.test.js`
- [ ] **Step 3: 实现**；对话框加「每日休眠」开关和两个时间选择，带 spec 中的提示文案。
- [ ] **Step 4: 运行通过** — 同上 + `python manage.py typecheck`
- [ ] **Step 5: 记录改动文件清单**

### Task 7: 设备网页休眠层

**Files:**
- Create: `apps/device/src/afterHours.ts`、`apps/device/src/afterHours.test.ts`
- Modify: `apps/device/src/powerControl.ts:136-150`（心跳处理里转交 `sleepWindow` 和 `serverOffset`）
- Modify: `apps/device/src/session.js`（导出会话状态）
- Modify: 待机广告播放器（`apps/device/src/views/` 中 `class: 'player'` 所在模块）、`apps/device/src/views/cameraWarmup.ts`（监听休眠事件）

**Interfaces:**
- Produces: `inSleepWindow(nowBeijingMinutes: number, from: string, to: string): boolean`（纯函数，无 DOM 依赖）
- Produces: `applySleepWindow(win: {from,to} | null, serverOffsetMs: number): void`；每 30 秒重算一次，状态变化时派发 `window` 事件 `shanshang:after-hours`，`detail: { sleeping: boolean }`
- Produces: `session.js` 导出 `hasActiveDeviceSession(): boolean`

- [ ] **Step 1: 写失败测试**

```ts
test('跨午夜 21:00–08:00', () => {
  assert.equal(inSleepWindow(20*60+59, '21:00', '08:00'), false);
  assert.equal(inSleepWindow(21*60, '21:00', '08:00'), true);
  assert.equal(inSleepWindow(7*60+59, '21:00', '08:00'), true);
  assert.equal(inSleepWindow(8*60, '21:00', '08:00'), false);
});
test('同日 12:00–13:30', () => { assert.equal(inSleepWindow(12*60, '12:00', '13:30'), true); assert.equal(inSleepWindow(13*60+30, '12:00', '13:30'), false); });
```

- [ ] **Step 2: 运行确认失败** — `cd apps/device && node --test --experimental-strip-types src/afterHours.test.ts`
- [ ] **Step 3: 实现** 判断用服务器时间加 8 小时取分钟；进入休眠须 `hasActiveDeviceSession() === false`，否则 30 秒后再判断；休眠层为全屏黑色，z-index 低于维护设置入口；点触显示 5 秒「休息中，{to} 开始营业」（#555，24px）；播放器收到事件后暂停并静音，恢复时继续；摄像头预热收到事件后释放轨道。
- [ ] **Step 4: 运行通过** — 同上 + `python manage.py typecheck` + `python manage.py build device`；在本地页面把时段设为当前时间前后 2 分钟，手动验证进入、点触提示、试穿中不打断、到点恢复。
- [ ] **Step 5: 记录改动文件清单**

### Task 8: 总后台工作台代付方余额提醒

**Files:**
- Modify: `apps/server/src/lib/points.js`（新增函数）
- Modify: 与总后台「商家余额」列表接口同一个路由文件（新增 GET）
- Modify: `apps/admin/src/views/admin/Dashboard.vue`（顶部提醒，沿用本页「各自加载、失败只影响本块」的写法和 `LoadError`）
- Test: `apps/server/test/sponsorAlerts.test.js`

**Interfaces:**
- Consumes: `merchant.points_payer_id`（Task 1）、`getPointsConfig(db).hideThreshold`、设置项 `low_points_warn_threshold`
- Produces: `sponsorBalanceAlerts(db): Array<{ id: number, brandName: string, balance: number, level: 'low' | 'hidden', lowPointsWarnThreshold: number, hideThreshold: number, sponsored: string[] }>`。只看「至少有一个被代付商家」的代付方；`balance < hideThreshold` 为 `hidden`，否则 `lowPointsWarnThreshold > 0 && balance <= lowPointsWarnThreshold` 为 `low`，其余不列。`sponsored` 为被代付商家品牌名，按 id 升序。
- Produces: `GET /admin/points/sponsor-alerts` → `{ items: sponsorBalanceAlerts(db) }`，仅总后台。

- [ ] **Step 1: 写失败测试**

```js
test('代付方余额高于提醒线：items 为空', ...)
test('余额不高于提醒线：level=low，sponsored=["汉邦"]', ...)
  assert.deepEqual(items[0], { id: demo.id, brandName: '平台演示商家', balance: 20, level: 'low', lowPointsWarnThreshold: 20, hideThreshold: 5, sponsored: ['汉邦'] });
test('余额低于展示阈值：level=hidden', ...)
test('提醒线为 0 且余额不低于展示阈值：items 为空', ...)
test('没有被代付商家的普通商家余额再低也不列', ...)
test('商家账号调用返回 403', ...)
```

- [ ] **Step 2: 运行确认失败** — `cd apps/server && node --test test/sponsorAlerts.test.js`，Expected: 前 5 条 FAIL（404 / 函数未导出）
- [ ] **Step 3: 实现** 函数与路由；工作台在指标卡上方加提醒：`hidden` 用 `type="error"`、`low` 用 `type="warning"`，文案按 spec「界面」逐字，金额用 `fmtPoints`，「去充值」跳 `/admin/points?tab=balances`；`items` 为空时不占位。
- [ ] **Step 4: 运行通过** — 同上命令 + `python manage.py typecheck` + `python manage.py build admin`，Expected: PASS、exit 0
- [ ] **Step 5: 记录改动文件清单**

### Task 9: 文档与全量回归

**Files:**
- Modify: `docs/02-业务设计/` 下积分规则文档（代付规则）、`docs/06-使用说明/` 下设备管理说明（休眠和 BIOS 定时开机）

- [ ] **Step 1:** 补文档，写明「休眠只黑屏、不关机；安卓背光不灭」
- [ ] **Step 2:** `cd apps/server && npm test`，Expected: 全部 PASS，失败数 0
- [ ] **Step 3:** `python manage.py typecheck && python manage.py build admin && python manage.py build device`，Expected: exit 0，构建泄露检查通过
- [ ] **Step 4:** 汇总改动文件清单，等待用户确认后再发布
