# 页面截图映射

截图目录：`D:\Desktop\赛博换装\shanshang\spec\changes\role-switch-folder-upload\screens`。

设计依据为现有后台壳层、登录表单、服饰页面与本批设计文档，没有外部视觉原型。截图由主智能体检查，不属于独立审计。相同逻辑页面保留同名截图，重验时覆盖。

| 页面 | 设计依据 | 截图文件（相对上述目录） | 状态 |
|---|---|---|---|
| 登录身份选择 | 现有登录表单 + R-1 | login-desktop.png | 本地桌面，未登录 |
| 管理员身份菜单 | 现有顶栏 + R-1 | admin-switch-desktop.png | 本地桌面，菜单展开 |
| 商家身份菜单 | 现有顶栏 + R-1 | merchant-switch-mobile.png | 本地390像素，菜单展开 |
| 空服饰列表 | 既有格位页面 | garments-empty.png | 本地空列表 |
| 目录选择与移除 | R-2和共享字段方案 | folder-selected-desktop.png | 本地桌面，长文件名 |
| 目录选择与移除 | R-2和共享字段方案 | folder-selected-mobile.png | 本地390像素，长文件名 |
| 批量成功 | 逐张上传结果 | folder-success-mobile.png | 本地390像素，真实API两张成功 |
| 部分失败 | 失败后停止方案 | folder-partial-failure.png | 本地桌面，成功1／失败1／待上传1 |
| 服饰列表 | 既有服饰卡片 | garments-mobile.png | 本地390像素，多记录 |
| 服饰列表 | 既有服饰卡片 | garments-narrow-mobile.png | 本地320像素，多记录 |
| 大量文件 | 滚动队列与格位提示 | folder-many-desktop.png | 本地桌面，28张，子目录 |
| 大量文件 | 滚动队列与格位提示 | folder-many-mobile.png | 本地390像素，28张，表单已滚至属性区域 |
| 线上管理员登录 | 已发布登录页面 | online-admin-login.png | 线上桌面，只读 |
| 线上商家登录 | 已发布登录页面 | online-merchant-login-mobile.png | 线上390像素，只读 |

`check-failure.png`为调试过程中最近一次失败的诊断图，不作为最终验收截图；最终通过证据以上表和验证日志为准。
