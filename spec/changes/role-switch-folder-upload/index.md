# Index: role-switch-folder-upload

Requirement source: 用户当前消息，2026-11-02

## Requirements

- R-1: “主要要可以切换管理员和商家，做个那种大部分网站那种切换” | source: 用户当前消息
- R-2: “给我加功能，在商家后台服装要可以文件夹上传” | source: 用户当前消息

## Assets

- A-1: `apps/admin/src/views/Shell.vue` 的角色菜单与顶栏账号区 | use: extend
  | impact: 现有管理员和商家都通过该壳层显示菜单、主题、账号名和退出操作；移动端抽屉菜单复用同一 `menus` 数据。
- A-2: `apps/admin/src/views/Login.vue` 与 `apps/admin/src/router.js` 的双角色登录入口 | use: reuse
  | impact: 登录路由按 `/admin`、`/merchant` 分开，路由守卫依据 `account.role` 限制访问。
- A-3: `apps/admin/src/views/merchant/Garments.vue` 的单张服饰上传弹窗 | use: extend
  | impact: 当前表单负责图片预览、服饰字段校验、单张提交、格位刷新和训练状态展示。
- A-4: `apps/server/src/routes/merchantGarments.js` 的 `POST /api/merchant/garments` 接口 | use: reuse
  | impact: 服务端按登录商家取 `merchant_id`，校验图片文件头和服饰字段，写入审核期记录，并调用格位、审计和 Xmax 转存逻辑。
- A-5: `apps/admin/src/api.js` 的 `apiUpload` 与 `apps/server/src/lib/garments.js` 的字段校验 | use: reuse
  | impact: 上传请求已有进度、取消、错误转换和服务端字段规则；文件夹上传应继续沿用这些约束。

## Exemplars

- E-1: 角色切换入口 → `apps/admin/src/views/Shell.vue` 现有账号 / 退出区域与 `apps/admin/src/views/Login.vue` 的角色登录入口
- E-2: 文件夹上传交互 → `apps/admin/src/views/admin/Ads.vue` 的上传弹窗、进度和取消处理

## Carriers

- C-1: 当前角色显示与角色切换 → `store.account.role`、`logout()`、`router` 的 `/admin` 与 `/merchant` 路由 | reuse — no new carrier
- C-2: 服饰目录图片 → 浏览器 `webkitdirectory` 文件选择结果，再逐张复用 `POST /api/merchant/garments` 的 `image` 字段 | reuse — no new endpoint
- C-3: 文件夹批量状态 → 现有上传弹窗的本地响应式状态和 `apiUpload` 进度回调 | extend — no database carrier
- C-4: 每张服饰名称 → 现有 `title` multipart 字段；默认从图片文件名去掉扩展名 | reuse — no new database field
- C-5: 单张大小、图片类型、格位和审核状态 → 现有 `MAX_IMAGE_BYTES`、`detectImage`、`slotUsage`、`garment.status` | reuse — no new carrier
- C-6: 上传后的逐张审计 → 现有 `garment.upload` 审计动作 | reuse — no new audit type
