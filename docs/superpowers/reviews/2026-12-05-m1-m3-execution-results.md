# deploy-cli v2 · M1-M3 逐模块「执行与结果」终版总表

> 来源：M3-T5 终版报告 §五（vitest list 实数口径）；评审逐单元复核吻合。2026-12-05。

## 五、M1-M3 逐模块「执行与结果」总表

计数口径：`npx vitest list` 实数（367 = core 176 + cli 64 + entry 4 + tui 123）；实测出处标注 M1 验收/M2-T8（①-⑦）/M2 修复轮（0.14.1/0.14.2）/M3-T1/T3/本轮 T5。

### core（8 单元）

| 单元 | 交付物 | 执行验证方式 | 结果 |
|---|---|---|---|
| core/config | loadConfig/saveConfig/expandPath + 路径归一 | 单测 8 | 绿；服务器 config 读写实测（M2-T8 ② 向导注册/复原） |
| core/deploy | 部署流水线 7 步（R10 post/失败即停）+ scripts 节 + 步骤超时 | 单测 18（deploy 17 + timeouts 1） | 绿；M2-T8 ② 三型部署步骤条实测（image 全绿/compose 含 build/static 正确跳过） |
| core/docker | DockerApi（ps/logs/compose/restart/stop/remove force） | 单测 15 | 绿；M2-T8 ⑤ R18 force 删运行中容器一次过、② compose up/down 实测 |
| core/exec | 命令执行面（Runner/ExecError） | 单测 12 | 绿（脚本执行/部署底层复用） |
| core/health | 项目健康聚合（containers/http/nginx，R14 services） | 单测 17 | 绿；M2-T8 `status` 三型绿 + 负例（缺 deploy.yaml 降级）实测 |
| core/nginx | 站点 apply/remove/list + 通配/回滚 + M3-T1 removeSite 守护/guardedRestore sink | 单测 47 | 绿；M2-T8 ② ×3 落位 + 清理 ×3 + `nginx -t` ok；M3-T3/M3-T5 dogfood 站点 conf 实管 |
| core/project | 托管目录 + createManagedProject + compose 闸 + 覆盖护栏 | 单测 44 | 绿；M2-T8 ② 三型落盘/注册/注销实测；M3-T3 幂等注册分支实测 |
| core/tunnel | createTunnelManager（连接/转发/状态机/事件） | 单测 15 | 绿；M2-T8 ③ 本地真起停 + SSH 横幅 43 字节贯通 |

### cli（入口 + 7 子命令 + --version）

| 单元 | 交付物 | 执行验证方式 | 结果 |
|---|---|---|---|
| cli 入口/USAGE | 命令分发、USAGE 全表、`-h/--help`、退出码 0/1 | 单测 2（usage 1 + index 注册 1）+ entry 4 | 绿；M2-T8 ⑥ 本地+服务器四路径实测（无参/`--tui-next`/`--legacy-tui`/拼错） |
| doctor | 环境自检六项（Node/docker/daemon/nginx/目录/证书工具） | 单测 8 | 绿；**M3-T5 服务器实测 6/6 ✓ exit 0** |
| ps | `--all`/`--project`（services 口径 + 归属 label 防 decoy） | 单测 9 | 绿；M2-T8 ② status 对照 + **M3-T5 服务器烟测 19+ 容器正常** |
| logs | 行输出/`--tail`/`--follow`/stream 标签路由（M2-T2 #3） | 单测 5 | 绿（本轮只读烟测未含 logs 实跑；服务器实测口径在 M1 验收） |
| project | list/add/remove（注册表 + 错误面） | 单测 15 | 绿；M2-T8 ② 注册/注销 + M3-T3 幂等注册实测 |
| nginx | apply/remove/list（`--no-ssl`、slug 护栏） | 单测 11 | 绿；M2-T8 ② 落位/清理 + M3-T3/T5 `nginx list` 恒一实测 |
| deploy | `<project> [--yes] [--no-nginx]` 流水线驱动 | 单测 8 | 绿；M2-T8 ② 三型部署实测 |
| status | 健康聚合表（NAME/CONTAINERS/HTTP/NGINX） | 单测 6 | 绿；M2-T8 ② 三型 status 实测 |
| `--version`/`-V` | 版本输出 | 随 usage/entry 锚 | 绿；每版钉版实测（最新 M3-T5：1.0.0） |

### entry

| 单元 | 交付物 | 执行验证方式 | 结果 |
|---|---|---|---|
| entry | resolveEntry/runEntry（F12 终态：`'tui'｜'cli'`） | 单测 4（含 `--legacy-tui` 退出 1 闭环） | 绿；M2-T8 ⑥ 四路径本地+服务器实测 |

### tui（8 单元 + 集成冒烟）

| 单元 | 交付物 | 执行验证方式 | 结果 |
|---|---|---|---|
| useKeymap+帮助+状态栏 | PANEL_KEY_HINTS/OVERLAY_KEY_HINTS 单一真相、帮助全表、上下文键 | 单测 10（help.test 表-实一致） | 绿；M2-T8 ① 帮助表 80 列渲染实录；M3-T5 逐键对照文档复核 |
| 五面板 + ConfirmModal | Projects/Containers/Status/Output/ConfirmModal + R17/R18/R21 模态闸 + 弹窗出列/铺满（0.14.1/0.14.2） | 单测 30（panels.test） | 绿；M2 修复轮 80x24+20 容器实测（弹窗可读/y/n 精确） |
| Deploy + useDeployRun | T6 流水线步骤条（R10）+ M3-T1 lines 上限（Rec 5） | 单测 8 | 绿；M2-T8 ② 三型步骤条实测 |
| Wizard + useWizard | 三步向导（预览锚定/compose 闸/R19 services+TOCTOU） | 单测 19 | 绿；M2-T8 ② 三类全链路 + compose 闸拦截/重检实测 |
| Tunnels + useTunnels | 面板 5 + T7#3 starting 拦截 | 单测 19 | 绿；M2-T8 ③ 真起停 + SSH 横幅数据面贯通 |
| Scripts + useScripts | R20 浮层 + R21 执行闸 + 传参弹窗出列 | 单测 16 | 绿；M2-T8 ④ 服务器+本地实测 |
| useListWindow 列表视口 | 纯函数窗口 + 四面板窗口化 + StatusPanel 窗口化（M3-T1#4） | 单测 5（viewport.test） | 绿；0.14.1 80x24/20 容器截断提示实测 |
| q 退出确认闸 | M3-T1#2 在途任务 q→ConfirmModal（Rec 4） | 单测 3（quit-confirm.test） | 绿；1.0.0-rc.0 钉版三场景冒烟（M3-T1） |
| tui 集成冒烟 | 六面板装配/R17-R21 模态闸/R20 浮层 | 单测 13（smoke.test） | 绿；M2-T8 无参冒烟 + 1.0.0-rc.0 80x24 三场景（M3-T1） |

### 文档/脚本 + 迁移（M3）

| 单元 | 交付物 | 执行验证方式 | 结果 |
|---|---|---|---|
| README | 全量重写（安装/快速开始/子命令表/退出码/deploy.yaml 全字段/TUI 快捷键/托管目录/config.json 编辑路径（Rec 3）/TUI 入口去留结论）+ SSL 待补注（R27） | M3-T2 逐命令 `--help` 实跑核对表（20+ 行抽查）+ M3-T5 终态抽查 | 绿；与实现逐项一致 |
| docs/guide 五页 | 快速开始/配置说明/部署/SSH 隧道/快捷键（新 TUI 写法） | 同上核对表 + `docs:build` + **M3-T5 线上各页 200 + 内容终态抽查** | 绿 |
| docs 站配置 | `docs/.vitepress/config.ts`：title/description/sidebar 对齐 + `srcExclude: ['superpowers/**']` + base `/` | dist 产物检查（superpowers 0/`/deploy-cli/` 0）+ 线上 `/superpowers/` 404 复证 | 绿 |
| deploy/deploy-docs.sh | Mac 构建 + rsync + 服务器侧 deploy-cli dogfood（static 型 deploy.yaml + `nginx apply`）幂等部署 | `bash -n` + 双跑幂等实录（M3-T3）+ **M3-T5 重跑幂等复证** | 绿 |
| 文档站迁移上线 | `deploy-cli.pyflow.icu` 独立域名（deploy-cli 管理 conf） | 回环 Host 头 200（主证）、外链视 DNS 挂起 | 绿（外链待 DNS） |
| 旧路径清理 | pyflow conf 删本项目 include 一行 + `includes/deploy-cli.conf` 删除 | **GUARD 逐字节 diff**（M3-T3：其余 12 includes + salary-flow/antibot 全一致） | 绿；旧路径 SPA 接管语义正确 |
| 发版/钉版链路 | 1.0.0-rc.0（next）/rc.1（next）/rc.2（next）/**1.0.0（latest）** + 每版服务器钉版烟测 | npm publish + 显式钉版 + doctor/ps/`--version` | 绿（1.0.0 实录见 §四） |

