# Xmax 实时试穿接入

> 文档用途：Xmax 实时换装的接入方式、密钥边界与已验证结论
> 当前状态：历史单机接入实测（2026-10-29）；正式收费、真机及上游停费验收未完成
> 最后更新时间：2026-11-07

2026-11-07最新发布 `20261107-205815-seamless-tryon`：设备前端固定使用 `@xmaxai/web-sdk@1.1.4`。摄像头复制轨道通过 `createExternalVideoStream({videoTrack, videoFormat})` 接入，首次生成以 `Generating` 状态和可播放帧确认显示；连续换衣使用 `restart:false` 更新同一任务条件并保留远端画面，不重新等待首次状态事件。结束调用 `close()`。普通试穿使用 `x2.1`、关闭 `faceRestoration` 和额外美颜；编码优先保帧率，默认 `maximumBitrate:12000`，设备自定义码率映射至新版字段并保留网络自适应。提示词区分上衣、下装和套装，并约束保留原脸、发型和体型，但不能保证头部完全不参与模型生成。角色保持自己的模型和提示词。下文旧SDK调用和2026-10-29计费数据为历史记录，不能当作当前效果或费率。更新说明完整路径为 `D:\Desktop\赛博换装\shanshang\docs\06-使用说明\连续换衣与自然人像调整说明.md`。

## 1. 平台

使用国内站（北京星脉智动），SDK `@xmaxai/sdk`。国际站在大陆不可用。API 地址、密钥通过环境变量配置，不写入仓库。

## 2. 密钥边界

- 永久密钥 `uk-*` 只在服务端环境变量 `XMAX_API_KEY`。
- 设备调用服务端 `POST /api/device/xmax-key` 换取临时密钥 `tk-*`（有效期、积分上限由服务端设定），需设备凭证。
- 永久密钥一旦出现在聊天、日志、截图中，视为泄露，立即吊销重建。

## 3. 试穿流程（已验证）

```
取 tk- → createXmaxClient
→ connectCamera({ model: x2.0, context: { prompt, refImageUrl }, render, autoStart })
→ 换衣：session.set({ prompt, refImageUrl })，不重连
→ 结束：session.disconnect()
```

- 服饰图在服务端上架时预先上传到 Xmax 文件服务，设备直接用 URL。
- 对账：服务端可按 sessionUid 查询会话消耗积分。

## 4. 已知数据

| 项 | 值 | 证据日期 |
|---|---|---|
| 计费 | 约 40 秒 47 积分，≈70 积分/分钟 | 2026-10-29 |
| 换衣不断流 | `session.set` 后 sessionUid 不变 | 2026-10-29 |

## 5. 待验证

- 并发上限、长会话稳定性、断网重连计费规则。

## 6. 2026-11-03公开规则补充

本节为公开文档核查，不是本轮真实会话实测，不覆盖或改写第4节历史数据。

- 国内官方平台：`https://platform.xmaxai.com/`。官方FAQ：`https://platform.xmaxai.com/docs/resources/faq`。
- FAQ明确X2.0、X2.1实时生成按连接时长每秒1个上游积分，连接建立后开始计费；新账号600免费积分。人民币兑换价、实际账户余额及25元/小时条件未核实。
- 当前快速开始示例 `https://platform.xmaxai.com/docs/quick-start` 使用 `@xmaxai/web-sdk`、x2.1，与本项目固定 `@xmaxai/sdk` 1.1.15、x2.0不同；本轮没有升级，不据此认定旧SDK停用或新旧直接兼容。
- 应用页面退出会调用disconnect，但不等待完成。已安装SDK的部分关闭失败会被捕获后正常返回；页面退出或disconnected不能证明服务端已关闭或停止收费。源码核查与12项模拟检查完整路径：`D:\Desktop\赛博换装\shanshang\discuss\platform-gap-review\试穿会话退出核查.md`。
- 第4节约40秒47积分与FAQ不是同条件复验，不确定差异原因；应按同一sessionUid的实际连接、关闭和最终消耗核对，不用平台服饰时长代替上游账单。

正式配置与现场验收说明完整路径：`D:\Desktop\赛博换装\shanshang\docs\04-部署运维\收费上线配置与验收清单.md`；客户TXT完整路径：`D:\Desktop\赛博换装\shanshang\docs\04-部署运维\收费上线配置与验收清单.txt`。本轮没有登录供应商账户、联系第三方、创建密钥或调用付费会话。
