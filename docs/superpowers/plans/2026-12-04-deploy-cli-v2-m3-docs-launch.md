# deploy-cli v2 · M3（文档站迁移 + README + 收尾）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (preserved method) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** 文档体系收尾——README 全量重写、VitePress 文档站更新并迁移到独立域名 `deploy-cli.pyflow.icu`（R7 实况：共享 conf 为 pyflow，不存在 schema-platform）、旧 `/deploy-cli/` 路径迁移清理、npm 元数据修正；DNS 就绪后执行 ACME 真实签发补验轮。

**Architecture:** M2 完成后 CLI/TUI 功能全量稳定（文档以实现为准——终审 Minor#9：勿照抄 spec 6.3 草图）。文档站=static 型项目 dogfood：`deploy/deploy-docs.sh` 重写为 Mac 侧构建+rsync，服务器侧由 deploy-cli 自己生成 server block（`deploy-cli nginx apply`）。执行方法沿用 subagent-driven。

**Tech Stack:** VitePress（docs/）、bash 脚本、deploy-cli 自身（dogfood）。

**Spec:** `docs/superpowers/specs/2026-12-03-deploy-cli-v2-design.md` §7；R7（nginx 实况）/R6（acme.sh 已装 /root/.acme.sh）/终审 Recommendation 5（DNS 补验轮 checklist）。

## Global Constraints

- 同 M2 计划 Global Constraints（包名/依赖白名单/发版纪律/中文文案/禁碰既有服务）。
- **文档以实现为准**：CLI 子命令/flag/退出码逐一对照实现写（`nginx apply|remove|list`、`ps --project`、`deploy --yes`、`--version`；M2 终态：`--legacy-tui` 已删、`--tui-next` 保留预览入口）。README 必写（M2 终审 Rec 3）：servers/tunnels 编辑路径=`config.json`（ConfigPanel 已退役）、`tui`/`--tui-next` 去留结论。
- 共享 conf 禁碰红线照旧；文档站 server block 文件恒 `deploy-cli-*.conf`。
- DNS 补验轮前置=用户在 DNSPod 加 A 记录（deploy-cli-test→101.42.90.95 或泛解析）——**该任务可独立挂起等用户**，不阻塞其余任务。

## Review Focus

1. 文档-实现一致性：README/docs 中每个命令/示例可执行且输出与描述一致（评审逐条对照）。
2. 迁移安全：旧 `/deploy-cli/` location 清理只动 pyflow conf 中本项目自己的段（动手前备份、diff GUARD）；新 server block 独立文件。
3. deploy-docs.sh 幂等可重跑：重复执行不重复插配置、失败可回退。
4. ACME 补验轮 checklist 完整执行并留输出（真实签发/证书实存断言/续期钩子/清理）。

---

### Task 1: 留 M3 递延清理批（M2 终审 triage 落地）

**Files:**
- Modify: `src/tui/composables/{useDeployRun,useTunnels,useScripts,useHealth}.ts`、`src/tui/components/{StatusPanel,ConfirmModal}.vue`、`src/core/nginx.ts`、`src/api.ts`、`src/core/project.ts`、`package.json`、若干 tests
- Test: 各对应 tests/，每条 ≥1 回归测试

**修复清单（M2 终审 triage「留 M3」代码项，逐条修+测；标注可选项允许跳过并记录）：**
1. `useDeployRun.lines` 补 LOGS_LIMIT 同款上限（Rec 5）
2. `q` 退出在途任务走 ConfirmModal 确认（Rec 4，复用现成闸——deploy/脚本在途时提示）
3. `core/nginx.ts` guardedRestore 裸 console.error → 可注入 sink（对齐 T2#4 loadConfig 模式，缺省 console）
4. StatusPanel 只读列表接入 useListWindow（窗口化，键位面不动）
5. ConfirmModal 弹窗 message wrap/截断提示（超长容器名=安全核对内容，不允许静默截断——至少尾部省略+全名可滚动或 wrap）
6. `package.json` exports 补 `"./package.json"` 兜底
7. `api.ts` 补导出 loadConfig/saveConfig（API 面自洽）
8. `removeSite` 成功路径末尾 unlinkSync(bak) 纳入守护（guardedRestore 同款）
9. T3#5 saveConfig 失败半成品提示 + 覆盖护栏 field 分类改 'path'
10. 测试类小批：T3#6 compose/static cwd 零残留断言、T6#2 compose 型逐字 parity 用例、T5#4 useHealth 抛错分支 seq 判定、health fakeDocker 注释、ps.test mkdtemp 清理、T4#3 粘贴语义注释补全、T7#1 报告计数笔误修正（docs 文件）
11. （可选低优先）LIST_VIEWPORT_ROWS 自适应极矮终端；T5#3 日志跟随停止键

- [ ] **Step 1:** 逐条 TDD（可选项做不动记报告）
- [ ] **Step 2:** 全套绿 + typecheck + build
- [ ] **Step 3:** commit + 发版 **1.0.0-rc.0** + 服务器钉版冒烟 + 报告（清单勾选表+承诺核对）

### Task 2: README + 文档站内容全量重写

**Files:**
- Modify: `README.md`、`docs/guide/{index,config,deploy,shortcuts}.md`（`tunnels.md` 更新为新 TUI 写法）、`docs/.vitepress/config.ts`（title/description/sidebar 对齐最终功能 + `srcExclude: ['superpowers/**']`）、`package.json`（description 改「部署 CLI：Docker/nginx/项目部署的终端 TUI 与 CLI」类准确描述）
- Test: 文档-实现一致性核对表（评审用）：每个命令一行 `--help` 实际输出摘录对照

- [ ] **Step 1:** 对照实现盘点命令面（子命令/flag/退出码/配置文件 deploy.yaml 全字段），产出一致性核对表
- [ ] **Step 2:** 按核对表重写 README（安装/快速开始/子命令/deploy.yaml 参考/TUI 快捷键/托管目录说明）与 docs/guide/*；VitePress config 更新；package.json description
- [ ] **Step 3:** `npm run docs:build` 过；commit + 发版 1.0.0-rc.1（文档+元数据，随 Task 3 终版定）
- [ ] **Step 4:** 报告（核对表入报告）

### Task 3: deploy-docs.sh 重写 + 文档站迁移上线

**Files:**
- Modify: `deploy/deploy-docs.sh`（Mac 构建+rsync → 服务器 `deploy-cli nginx apply docs-site`（deploy.yaml static 型、domain `deploy-cli.pyflow.icu`、ssl 按补验轮节奏）→ 验证）
- Create: 服务器侧文档站项目（`/home/ubuntu/deploy-cli-docs/` 或托管目录，deploy.yaml 注册——dogfood static 型）

- [ ] **Step 1:** 服务器现状勘察（只读）：pyflow conf 中旧 `/deploy-cli/` location 是否存在、`docs-site` 域名 DNS（`deploy-cli.pyflow.icu` 泛解析应已覆盖——R6 用户确认过泛解析或可加记录，实测 dig）
- [ ] **Step 2:** 重写脚本（幂等：重复跑不重复注册/不重复写 conf；失败输出含 stderr 摘要）
- [ ] **Step 3:** 上线执行：构建→rsync→`nginx apply`→curl `https://deploy-cli.pyflow.icu/` 200（ssl 视补验轮：未签发前 http 200 + 443 待补）→ **迁移清理**：备份 pyflow conf → 删除其中本项目旧 `/deploy-cli/` location（仅本项目段）→ `nginx -t`+reload → GUARD diff（其余段逐字节一致）
- [ ] **Step 4:** commit + 发版 1.0.0-rc.2 + 报告（勘察实录/脚本幂等证据/GUARD 输出）

### Task 4: ACME 真实签发补验轮 + 1.0.0 终版

**前置**：用户 DNS A 记录已加（`dig deploy-cli-test.pyflow.icu` 解析到 101.42.90.95）。**未就绪则本任务挂起（BLOCKED-on-DNS），Task 4 照做。**

- [ ] **Step 1:** 补验 checklist（终审 Rec.5）：acme.sh 真实签发（R6 口径，默认 CA letsencrypt）→ https 200 → **证书实存断言**（T4#4：certPath 实存或 `--installcert`，ECDSA `_ecc` 路径处理）→ 续期钩子验证（reload 钩子触发一次）→ 清理（测试证书吊销/删除、conf 删除、`project remove`）
- [ ] **Step 2:** doctor acme 探测口径统一验证（M2 Task 2 已修——此处真机复核 doctor 与 requestCert 一致）
- [ ] **Step 3:** commit + 发版 **1.0.0**（终版）+ 服务器钉版全量回归（doctor/ps/deploy --help/status/nginx list --version）
- [ ] **Step 4:** 报告（checklist 逐项输出）

### Task 5: M3 收尾

- [ ] **Step 1:** 文档站最终验证（guide 各页 200、`srcExclude` 生效——`superpowers/` 不出现在站点）
- [ ] **Step 2:** 全套 `vitest`/`typecheck`/`build`/`docs:build` 绿
- [ ] **Step 3:** 终版报告：M1-M3 逐模块「执行与结果」总表 + 遗留清单（若有）→ 交用户走分支收尾（merge/PR 菜单）

**M3 完成判定：** README/docs 与实现一致、文档站独立域名上线且旧路径清理完成（GUARD）、DNS 就绪则补验轮全过、1.0.0 发布装机、逐模块执行与结果总表交付。
