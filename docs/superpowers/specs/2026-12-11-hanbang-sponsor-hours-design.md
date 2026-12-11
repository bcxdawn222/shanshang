# 汉邦接入：积分代付、每日休眠、训练等待可调 设计

- 日期：2026-12-11
- 状态：待用户审阅
- 关联：`2026-12-10-tryon-model-admin-design.md`（试穿模型选项，独立实施；其迁移编号顺延为 035）

## 背景

宿迁现场对面是瑞信的办公室，设备夜里亮屏、放广告会吓到人。需要设备晚上 21:00 停、早上 08:00 恢复，且每台设备能单独管理。

汉邦用商家后台自己上传服饰，等待训练 40 分钟后上架；汉邦不自己充值，试穿扣平台演示商家的积分；宿迁的设备上汉邦的服饰和我们演示商家的服饰一起显示。

## 现状（2026-12-11 核对）

- 试穿扣费按服饰所属商家扣（`rtCapability.ts` 的 `active_merchant_id = garment.merchant_id`），服饰是否显示看服饰所属商家余额是否不低于隐藏阈值。设备绑定的商家只决定显示哪个商家的服饰。
- 国内新服饰等待时间写死 50–70 分钟随机（`garments.js` 的 `REVIEW_DELAY_MIN_MS / MAX_MS`），海外版可在后台调。
- 电源：Windows 外壳支持立即关机、重启和每日定时关机（`device.power_off_at`）；安卓外壳只支持重启（需 Device Owner），没有关机和息屏接口。两种外壳都不能自己开机。
- 线上商家 `suqian01`（宿迁合作商家，id 3）已审核，0 积分、0 件服饰、未绑设备。演示商家 id 2。
- 总后台没有修改商家品牌名的接口。

## 需求

- R1 每台设备可单独设置每日休眠时段（北京时间 `HH:MM`–`HH:MM`，允许跨午夜，如 21:00–08:00）。总后台可设所有设备，商家后台可设自己的设备。
- R2 休眠时段内设备网页全黑：停广告和声音、释放摄像头、不能试穿；到点自动恢复。正在使用的顾客不被打断，会话结束回到待机后再进入休眠。设备在休眠时段内开机或刷新，直接进入休眠。
- R3 Windows 设备原有的每日定时关机保持可用、互不影响。早上开机靠主机 BIOS 定时开机，现场设置，不在代码范围。
- R4 商家可设「积分代付方」：该商家服饰的试穿扣代付方积分；服饰是否显示看代付方余额；被代付商家不能充值。代付方余额只在总后台可见：被代付商家的后台和绑定它的设备都不显示任何余额、余额列、低积分提醒或「余额不足已暂停展示」状态，也不显示代付方名称，只显示自己服饰的试穿消耗。
- R5 绑定到被代付商家的设备，同时显示本商家和代付方的服饰。
- R6 新上传服饰的训练等待：国内平台默认 50–70 分钟，可在「平台设置」调整；每个商家可单独设置最短和最长时间（汉邦设 40–40）。海外版逻辑不变，已上传的服饰不受影响。
- R7 总后台可修改商家品牌名。
- R8 以上修改都写审计日志。
- R9 代付方（演示商家）余额偏低时，总后台工作台顶部提醒：余额不高于平台「低积分提醒线」时黄色提醒，低于「展示阈值」时红色提醒，并说明被代付的商家（如汉邦）服饰已下架。提醒线为 0 时只在低于展示阈值时提醒。只针对有被代付商家的代付方。

## 不做

- 安卓真正息屏和定时开机（需要新 APK，后续再评估）。
- 多级代付（代付方自己不能再被代付）。
- 修改已上传服饰的等待时间。
- 海外版界面。

## 数据（迁移 `034_sponsor_hours_training.sql`）

```sql
ALTER TABLE merchant ADD COLUMN points_payer_id INTEGER REFERENCES merchant(account_id);
ALTER TABLE merchant ADD COLUMN train_min_minutes INTEGER CHECK (train_min_minutes IS NULL OR train_min_minutes BETWEEN 1 AND 240);
ALTER TABLE merchant ADD COLUMN train_max_minutes INTEGER CHECK (train_max_minutes IS NULL OR train_max_minutes BETWEEN 1 AND 240);
ALTER TABLE device ADD COLUMN sleep_from TEXT CHECK (sleep_from IS NULL OR sleep_from GLOB '[0-2][0-9]:[0-5][0-9]');
ALTER TABLE device ADD COLUMN sleep_to TEXT CHECK (sleep_to IS NULL OR sleep_to GLOB '[0-2][0-9]:[0-5][0-9]');
INSERT OR IGNORE INTO setting (key, value, updated_at) VALUES
  ('domestic_train_min_minutes', '50', 0), ('domestic_train_max_minutes', '70', 0);
```

全部可为空或有默认值，旧代码可直接使用迁移后的数据库。

## 规则

- 代付方：`payerOf(m) = m.points_payer_id ?? m.account_id`。
- 设置代付方的校验：不能是自己；代付方必须存在、已审核、自己没有代付方；被设置的商家不能正在给别人代付。否则返回 400 `PAYER_INVALID` 或 409 `PAYER_CHAIN`。
- 服饰可见：原条件不变，另加「代付方账号已审核且代付方余额 ≥ 隐藏阈值」。没有代付方时代付方就是自己，等同现状。
- 设备范围：`g.merchant_id = 设备商家` 或 `g.merchant_id = payerOf(设备商家)`。设备列表、热门、短剧、拍照、事件校验、RT 参考图校验统一用这个范围。
- 扣费：流水 `merchant_id = payerOf(服饰商家)`，`garment_id`、`device_id` 照记，`note = '代付·<服饰商家品牌名>'`。没有代付方时与现状完全一致。
- 绑定被代付商家的设备：心跳 `pointsBalance` 为 `null`、`lowPointsAlert` 为 `false`；结算响应 `balance` 为 `null`、`lowPointsAlert` 为 `false`；设备积分看板 `balance` 为 `null`、`hidden` 为 `false`，记录不带 `balanceAfter`，不显示充值码。
- 被代付商家：`GET /merchant/points` 返回 `{ sponsored: true, balance: null, balanceMilli: null, usageMs, summary }`，不含隐藏阈值、隐藏状态、低积分提醒和代付方名称，`usageMs`/`summary` 只统计自己服饰的消耗；商家流水和导出只列自己服饰的试穿消耗，不含余额列；充值相关接口返回 409 `POINTS_SPONSORED`。普通商家多一个 `sponsored: false`，其余不变。
- 训练等待：商家两个字段都有值就用商家的，否则用平台的 `domestic_train_*`；最短必须 ≤ 最长；海外分支不变。
- 休眠：心跳返回 `sleepWindow: { from, to } | null`。`from` 和 `to` 要么都设、要么都不设，且不能相等。设备按服务器时间换算成北京时间判断。

## 接口

- 新增 `PATCH /admin/merchants/:id`，body 为 `{ brandName?: string(1–40), pointsPayerId?: integer | null, trainMinutes?: { min, max } | null }`，至少一项；审计动作 `merchant.update`，记录改前和改后的值。
- 扩展现有电源定时接口（总后台和商家共用）：body 加 `sleepWindow?: { from, to } | null`，`powerOffAt` 改为可选，至少一项；审计动作 `device.power_schedule`，同时记录两项。
- `/admin/settings` 增加 `domesticTrainMinMinutes`、`domesticTrainMaxMinutes`（整数 1–240）。
- 新增 `GET /admin/points/sponsor-alerts`（仅总后台），返回 `{ items: [{ id, brandName, balance, level: 'low' | 'hidden', lowPointsWarnThreshold, hideThreshold, sponsored: string[] }] }`，只列需要提醒的代付方；没有就返回空数组。

## 界面

- 总后台商家列表加「编辑」：品牌名、积分代付方（下拉框，含「不代付」，只列可选商家）、训练等待（「跟随平台」或自定义最短/最长分钟）。
- 总后台「平台设置」：国内训练等待最短/最长分钟。
- 总后台工作台顶部：代付方余额提醒。黄色文案「<代付方> 积分仅剩 <余额>，已低于提醒线 <提醒线>，正在为 <被代付商家> 代付，请尽快充值」；红色文案「<代付方> 积分 <余额> 低于展示阈值 <阈值>，它和 <被代付商家> 的服饰已在设备上下架」。带「去充值」按钮，跳到积分管理的「商家余额」页。接口失败只在提醒位置显示重试，不影响其他卡片。
- 电源对话框（总后台和商家后台共用）：新增「每日休眠」开关和开始/结束时间，并提示：「休眠只黑屏，不关机；Windows 如需夜间关机请另设定时关机，并在主机 BIOS 设置定时开机」。
- 商家后台（被代付时）：积分页只显示「试穿积分由平台统一结算」和自己服饰的消耗，没有余额、低积分提醒和充值入口，流水表去掉「余额」列；首页「积分余额」显示「平台结算」，去掉「积分充值」按钮和充值待办；设置菜单「积分充值与流水」改为「试穿消耗」。
- 设备积分看板（绑定被代付商家时）：不显示余额卡、余额列和充值码，低积分弹窗不出现。
- 设备网页：休眠层全黑。顾客点触时显示 5 秒灰色小字「休息中，<to> 开始营业」。维护设置入口在休眠时仍可打开。

## 上线后操作（不属于代码）

1. 把 `suqian01` 的品牌名改为「汉邦」，重置密码交给汉邦。
2. 汉邦的代付方设为平台演示商家，训练等待设为 40–40 分钟。
3. `宿迁2`（Windows）和 `宿迁安卓2` 改绑汉邦，每台设置休眠 21:00–08:00。
4. 设备「设置 → 刷新页面」。
5. 演示商家余额只能在总后台看。偏低时工作台顶部会提醒；低于展示阈值时，宿迁两台设备上汉邦和演示商家的服饰会一起下架。
