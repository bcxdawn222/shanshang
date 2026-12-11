# Design: role-switch-folder-upload

## Architecture

```mermaid
flowchart LR
  U[后台用户] --> S[后台壳层]
  S --> R[角色登录路由]
  R --> A[现有会话与角色守卫]
  U --> G[商家服饰页面]
  G --> F[目录选择与批量队列]
  F --> P[现有单张上传接口]
  P --> D[现有格位、审计、审核和媒体存储]
```

## Interfaces

- 角色切换
  - Input: 目标角色 `admin | merchant`
  - Behavior: 调用现有退出接口，清理前端账号状态，跳转到 `/<targetRole>/login`
  - Invariants: 不改变账号数据库中的 `role`；未重新登录前不能访问目标角色页面

- 单张服饰上传（复用现有接口）
  - Method/path: `POST /api/merchant/garments`
  - Input: multipart 字段 `title`、`gender`、`setType`、`categoryId`、`colorId`、`sceneIds`、`discountText`、`shopLocation`，文件字段 `image`
  - Output: `201 { garment, slots }`
  - Errors: 现有 `BAD_REQUEST`、`UNSUPPORTED_MEDIA`、`FILE_TOO_LARGE`、`SLOT_FULL`、`MERCHANT_NOT_APPROVED`
  - Invariants: 每个文件最多生成一条服饰；失败文件不影响已成功文件

## Data Model

- 不新增数据库表、字段或接口。
- 每张图片继续写入现有 `garment` 记录，使用现有 `title`、`image_key`、审核状态、格位和 `garment.upload` 审计。
- 文件夹路径只用于浏览器选择和界面展示，不保存到数据库。

## Key Decisions

- Problem: 如果批量上传一次提交很多文件，其中一个文件格式错误或格位不足，整批请求会变成一个难以恢复的失败，用户无法知道哪些衣服已经成功。
  Solution: 每张图片单独调用现有上传接口，队列实时记录成功、失败和待处理文件；服务端现有事务继续负责单张记录的一致性。
  Cost: 文件数量越多，完成时间越长，并会产生多次上传请求。
  Why not the alternatives: 多文件新接口需要新增失败回滚语义；只选文件夹不上传无法满足需求。

- Problem: 如果每张图片都要求重新填写性别、类型、品类和颜色，导入几十张服饰会重复操作。
  Solution: 一次填写共享字段，文件名作为每张服饰的默认标题；提交前展示文件清单，用户可以移除不需要的文件。
  Cost: 同一文件夹内属性不同的服饰需要拆成多批上传。
  Why not the alternatives: 逐张填写准确但操作成本过高；只取第一张不满足文件夹上传。

## Migration / Compatibility

- 不需要数据库迁移。
- 既有单张上传接口和单张表单继续可用。
- 角色切换只增加前端入口，服务端角色守卫和会话格式保持不变。
