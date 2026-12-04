# deploy-cli v2 · M3（文档站迁移 + README + 收尾）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (preserved method) or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** 文档体系收尾——README 全量重写、VitePress 文档站更新并迁移到独立域名 `deploy-cli.pyflow.icu`（R7 实况：共享 conf 为 pyflow，不存在 schema-platform）、旧 `/deploy-cli/` 路径迁移清理、npm 元数据修正；DNS 就绪后执行 ACME 真实签发补验轮。

**Architecture:** M2 完成后 CLI/TUI 功能全量稳定（文档以实现为准——终审 Minor#9：勿照抄 spec 6.3 草图）。文档站=static 型项目 dogfood：`deploy/deploy-docs.sh` 重写为 Mac 侧构建+rsync，服务器侧由 deploy-cli 自己生成 server block（`deploy-cli nginx apply`）。执行方法沿用 subagent-driven。

**Tech Stack:** VitePress（docs/）、bash 脚本、deploy-cli 自身（dogfood）。

**Spec:** `docs/superpowers/specs/2026-12-03-deploy-cli-v2-design.md` §7；R7（nginx 实况）/R6（acme.sh 已装 /root/.acme.sh）/终审 Recommendation 5（DNS 补验轮 checklist）。

## Global Constraints

- 同 M2 计划 Global Constraints（包名/依赖白名单/发版纪律/中文文案/禁碰既有服务）。
- **文档以实现为准**：CLI 子命令/flag/退出码逐一对照实现写（`nginx apply|remove|list`、`ps --project`、`deploy --yes`、`--version`、`--tui-next`/`--legacy-tui` 最终态由 M2 Task 8 定）。
- 共享 conf 禁碰红线照旧；文档站 server block 文件恒 `deploy-cli-*.conf`。
- DNS 补验轮前置=用户在 DNSPod 加 A 记录（deploy-cli-test→101.42.90.95 或泛解析）——**该任务可独立挂起等用户**，不阻塞其余任务。

## Review Focus

1. 文档-实现一致性：README/docs 中每个命令/示例可执行且输出与描述一致（评审逐条对照）。
2. 迁移安全：旧 `/deploy-cli/` location 清理只动 pyflow conf 中本项目自己的段（动手前备份、diff GUARD）；新 server block 独立文件。
3. deploy-docs.sh 幂等可重跑：重复执行不重复插配置、失败可回退。
4. ACME 补验轮 checklist 完整执行并留输出（真实签发/证书实存断言/续期钩子/清理）。

---

### Task 1: README + 文档站内容全量重写

**Files:**
- Modify: `README.md`、`docs/guide/{index,config,deploy,shortcuts}.md`（`tunnels.md` 更新为新 TUI 写法）、`docs/.vitepress/config.ts`（title/description/sidebar 对齐最终功能 + `srcExclude: ['superpowers/**']`）、`package.json`（description 改「部署 CLI：Docker/nginx/项目部署的终端 TUI 与 CLI」类准确描述）
- Test: 文档-实现一致性核对表（评审用）：每个命令一行 `--help` 实际输出摘录对照

- [ ] **Step 1:** 对照实现盘点命令面（子命令/flag/退出码/配置文件 deploy.yaml 全字段），产出一致性核对表
- [ ] **Step 2:** 按核对表重写 README（安装/快速开始/子命令/deploy.yaml 参考/TUI 快捷键/托管目录说明）与 docs/guide/*；VitePress config 更新；package.json description
- [ ] **Step 3:** `npm run docs:build` 过；commit + 发版 1.0.0-rc.1（文档+元数据，随 Task 3 终版定）
- [ ] **Step 4:** 报告（核对表入报告）

### Task 2: deploy-docs.sh 重写 + 文档站迁移上线

**Files:**
- Modify: `deploy/deploy-docs.sh`（Mac 构建+rsync → 服务器 `deploy-cli nginx apply docs-site`（deploy.yaml static 型、domain `deploy-cli.pyflow.icu`、ssl 按补验轮节奏）→ 验证）
- Create: 服务器侧文档站项目（`/home/ubuntu/deploy-cli-docs/` 或托管目录，deploy.yaml 注册——dogfood static 型）

- [ ] **Step 1:** 服务器现状勘察（只读）：pyflow conf 中旧 `/deploy-cli/` location 是否存在、`docs-site` 域名 DNS（`deploy-cli.pyflow.icu` 泛解析应已覆盖——R6 用户确认过泛解析或可加记录，实测 dig）
- [ ] **Step 2:** 重写脚本（幂等：重复跑不重复注册/不重复写 conf；失败输出含 stderr 摘要）
- [ ] **Step 3:** 上线执行：构建→rsync→`nginx apply`→curl `https://deploy-cli.pyflow.icu/` 200（ssl 视补验轮：未签发前 http 200 + 443 待补）→ **迁移清理**：备份 pyflow conf → 删除其中本项目旧 `/deploy-cli/` location（仅本项目段）→ `nginx -t`+reload → GUARD diff（其余段逐字节一致）
- [ ] **Step 4:** commit + 发版 1.0.0-rc.2 + 报告（勘察实录/脚本幂等证据/GUARD 输出）

### Task 3: ACME 真实签发补验轮 + 1.0.0 终版

**前置**：用户 DNS A 记录已加（`dig deploy-cli-test.pyflow.icu` 解析到 101.42.90.95）。**未就绪则本任务挂起（BLOCKED-on-DNS），Task 4 照做。**

- [ ] **Step 1:** 补验 checklist（终审 Rec.5）：acme.sh 真实签发（R6 口径，默认 CA letsencrypt）→ https 200 → **证书实存断言**（T4#4：certPath 实存或 `--installcert`，ECDSA `_ecc` 路径处理）→ 续期钩子验证（reload 钩子触发一次）→ 清理（测试证书吊销/删除、conf 删除、`project remove`）
- [ ] **Step 2:** doctor acme 探测口径统一验证（M2 Task 2 已修——此处真机复核 doctor 与 requestCert 一致）
- [ ] **Step 3:** commit + 发版 **1.0.0**（终版）+ 服务器钉版全量回归（doctor/ps/deploy --help/status/nginx list --version）
- [ ] **Step 4:** 报告（checklist 逐项输出）

### Task 4: M3 收尾

- [ ] **Step 1:** 文档站最终验证（guide 各页 200、`srcExclude` 生效——`superpowers/` 不出现在站点）
- [ ] **Step 2:** 全套 `vitest`/`typecheck`/`build`/`docs:build` 绿
- [ ] **Step 3:** 终版报告：M1-M3 逐模块「执行与结果」总表 + 遗留清单（若有）→ 交用户走分支收尾（merge/PR 菜单）

**M3 完成判定：** README/docs 与实现一致、文档站独立域名上线且旧路径清理完成（GUARD）、DNS 就绪则补验轮全过、1.0.0 发布装机、逐模块执行与结果总表交付。
