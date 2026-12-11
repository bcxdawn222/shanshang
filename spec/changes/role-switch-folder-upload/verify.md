# Verification ledger: role-switch-folder-upload

## Round 0 (stage: propose)

Panel: manual reuse + fidelity review; subagent critique is unavailable because the project instructions prohibit creating or dispatching subagents.

| ID | Lens | Finding | Status |
|---|---|---|---|
| V-1 | reuse | 角色切换和文件夹上传均可复用现有路由、退出接口、单张上传接口和上传进度工具，不需要新增服务端接口或依赖。 | fixed(r0) |
| V-2 | fidelity | 需求要求切换管理员与商家、文件夹上传；提案覆盖登录后入口、登录页入口和批量服饰导入，未扩展为管理员代入或 Xmax 账户转充。 | fixed(r0) |

## Round 1（阶段：实现与部署后的主智能体自检）

执行者：同一主智能体。用户明确禁止创建、恢复或委派子智能体，因此没有独立验证者；下述记录为自检和工具实测证据。

| ID | 检查 | 结果 |
|---|---|---|
| V-3 | R-1：管理员与商家登录入口、顶栏菜单、双向切换和会话失效 | 通过；切换后 `auth/me` 返回401，商家访问管理员接口返回403 |
| V-4 | 退出失败处理 | 模拟退出接口503后保留原登录态并显示错误；不假装退出成功 |
| V-5 | R-2：目录及子目录、过滤、移除文件、默认名称、共享属性和逐张上传 | 通过；两张实际图片通过本地真实API写入隔离数据库，状态为reviewing |
| V-6 | 部分失败 | 伪装成JPG的损坏文件被真实API拒绝；队列显示成功1、失败1、待上传1；继续仅提交待上传文件 |
| V-7 | 主动停止与单张回归 | 通过；延迟真实请求后点击停止，当前图片完成，后续保持待上传；继续不重复成功记录；单张仍可上传 |
| V-8 | 页面压力与文案 | 28张子目录图片及格位不足提示、长文件名、空列表；检查1440、390、320像素视口截图 |
| V-9 | 表单和窄屏修正 | 修正切换角色／上传方式时的提前必填报错，以及新增身份菜单在320像素下造成的顶栏溢出；复验通过 |
| V-10 | 最终构建和类型检查 | 通过；仅有现有Element Plus大文件体积提示，不影响构建 |
| V-11 | 线上发布和只读复核 | 通过；公网入口与本地构建一致，Login/Shell/Garments所有相关资源SHA256一致，API健康，服务active |

### 执行证据

- `python scripts/manage.py test auth.test.js garments.test.js`，退出码0，25项通过。日志：`D:\Desktop\赛博换装\shanshang\logs\test-20261102-141729.log`。
- `python scripts/manage.py test`，退出码0，122项通过、0失败、0跳过。日志：`D:\Desktop\赛博换装\shanshang\logs\test-20261102-142315.log`。
- `python scripts/manage.py typecheck`，退出码0。日志：`D:\Desktop\赛博换装\shanshang\logs\typecheck-20261102-144101.log`。
- `python scripts/manage.py build admin`，退出码0。日志：`D:\Desktop\赛博换装\shanshang\logs\build-20261102-144107.log`。
- `python scripts/manage.py role-ui-check`，退出码0，6组浏览器流程通过、0未处理页面错误。日志：`D:\Desktop\赛博换装\shanshang\logs\role-ui-check-20261102-144101.log`。
- `python scripts/deploy_admin.py root@47.116.6.0 --expected-release 20261102-132849-adad2d4`，退出码0。日志：`D:\Desktop\赛博换装\shanshang\logs\deploy-admin-20261102-144523-role-upload.log`。
- `python scripts/manage.py online-ui-check`，退出码0。日志：`D:\Desktop\赛博换装\shanshang\logs\online-ui-check-20261102-144551.log`。
- 本机Playwright使用已有工作区依赖，通过`PLAYWRIGHT_MODULE_PATH`指定；没有新增项目依赖。
- 截图映射：`D:\Desktop\赛博换装\shanshang\spec\changes\role-switch-folder-upload\screens.md`。

### 发布结果与限制

- 当前线上版本：`/opt/shanshang/releases/20261102-144523-role-upload`。
- 上一版本保留：`/opt/shanshang/releases/20261102-132849-adad2d4`。
- 仅更新后台静态资源；沿用线上原有后端与设备文件，不重启服务、不迁移数据库。保留上一版本静态资源，便于已打开页面继续加载。
- 第一次发布因Windows文本管道把LF转换为CRLF而失败，线上current仍指向旧版、服务active；改用UTF-8字节流后重试成功。失败时生成的临时软链已核实目标并移除。
- 公网登录入口和资源可用，不等于使用生产账号完成了上传验收；本批没有向生产商家写入测试服饰。真实Xmax存储和训练、支付、设备摄像头仍按各自既有验收范围处理。
- 没有新增权限、接口、数据库表或商业收费配置。切换身份需要对应角色账号重新登录。
