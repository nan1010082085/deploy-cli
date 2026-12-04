# deploy-cli v2 · M2（模块审查优化 + TUI）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended method, preserved from M1) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ①逐模块审查 core/cli 全部模块的细节、执行与结果并做结构优化；②清掉终审 triage 留 M2 的递延修复与 typecheck 门禁；③重建 vue-tui 六面板 TUI（含三类项目创建向导、托管目录落地 spec 反目标），隧道/deploy 脚本能力不回退。

**Architecture:** M1 已稳定（0.6.2，143 测试，core/cli 逐任务评审+终审通过）。M2 先清理后建设：Task 1-3 在 core/cli 上做审查、修复、托管目录；Task 4-8 重建 TUI 层（`src/tui/`，组件只吃 ViewModel，经 composables 调 core），功能等价确认后删除 v0.1.0 旧 UI 文件。每任务延续 M1 纪律：TDD→发版→服务器装**钉版**实测→清理。

**Tech Stack:** 同 M1（TS strict、vitest、tsdown、vue3 + @vue-tui/*）；新增 `"typecheck": "tsc --noEmit"` 门禁（**运行时依赖白名单不变，devDeps 可加**）。

**Spec:** `docs/superpowers/specs/2026-12-03-deploy-cli-v2-design.md`（§6.2 架构、§6.4 TUI 面板、§2 反目标）；M1 终审报告与 R1-R12 裁定为本计划输入（要点已固化进下文）。

**执行方法（用户已定，保留）：** subagent-driven-development（每任务新实现者+独立评审+修复轮，最后整分支终审）。

## Global Constraints

- 包名 `@dongnanyang/deploy-cli`，bin `deploy-cli`；`files` 仅 `dist/`、`bin/`、`README.md`。
- 运行时依赖白名单：`vue`、`@vue-tui/*`、`ssh2`、`yaml`；**不得新增运行时依赖**（devDeps 不限）。
- 每任务收尾序列：测试全绿 → `npm run typecheck` 绿 → semver **minor** bump → `npm publish` → 服务器装**显式钉版**（`npm i -g @dongnanyang/deploy-cli@<版本> --registry=https://registry.npmjs.org`，装后 `npm ls -g` 核对——`@latest` 有缓存钉旧版坑）→ 服务器验收（TUI 任务用 CLI 对照+tmux 冒烟）→ 清理 `deploy-cli-test-*`。
- CLI/TUI 输出文案中文；失败信息含命令原文与 stderr 摘要（`stderrSummary` 口径）。
- 测试资源前缀 `deploy-cli-test-`；服务器禁碰既有项目/容器/共享 conf（pyflow、salary-flow、antibot.conf）。
- **承诺核对（终审 Recommendation 2，每任务 dispatch 前必做）**：控制者核对上一任务报告的「承诺/遗留」条目是否落进下一任务 brief，防 dispatch 承诺无声蒸发。
- v0.1.0 功能不回退红线：TUI 重建期间及完成后，隧道开关/部署脚本执行/`q` 退出/无参启动必须可用。

## Review Focus

1. **UI 与 core 边界**（spec 反目标）：`src/tui/` 组件不得直接 spawn/读写系统——一切经 composables→core；评审查 import 面。
2. **功能不回退**：旧 TUI 的隧道/脚本能力在新 TUI 等价可用（Task 8 专项验收）。
3. **托管目录护栏**（spec 反目标落地）：向导/`createManagedProject` 只写 `~/.deploy-cli/projects/<name>/`，绝不写用户目录（Task 3 测试断言路径）。
4. **递延修复不改语义**：每项修复带回归测试锁定前后行为边界（Task 2）。
5. **typecheck 门禁真实生效**：`tsc --noEmit` 全仓零错（含修 v0.1.0 预存在报错），并入收尾序列（Task 1）。

---

### Task 1: 模块逐一审查 + typecheck 门禁

**Files:**
- Create: `docs/superpowers/reviews/2026-12-04-m2-module-audit.md`（审查报告，入库）
- Modify: `package.json`（script `"typecheck": "tsc --noEmit"`、devDep `@types/node`）、`src/lib/tunnel.ts`/`src/main.ts`（仅修 tsc 报错，不改行为）
- Test: 无新增（本任务不改行为）；验证=typecheck 绿 + 既有 143 测试绿

**Interfaces:**
- Consumes: M1 全部（src/core/exec|config|docker|project|nginx|deploy|health、src/cli/*）
- Produces: **审查报告**（每模块一节：职责/接口/调用方/执行路径/测试覆盖/发现分级 C/I/m/建议）；typecheck 门禁（后续任务收尾序列依赖）；Task 2/3 的输入=报告中标「随批修」与「结构性」的条目。

- [ ] **Step 1: 逐模块审查并写报告** — 模块清单（8+1）：`core/exec`、`core/config`、`core/docker`、`core/project`、`core/nginx`、`core/deploy`、`core/health`、`cli/（index+6 命令）`、`bin`。每模块：读实现+测试，走读关键执行路径，记录发现（file:line、severity、why）。**报告必须含「执行与结果」核对**：每条对外承诺（接口签名/失败语义/超时档位/护栏）与实现、测试三方一致才记 ✅，否则记发现。已知项勿重复发现（终审已裁）：stderrSummary [emerg] 局限、hasComposeMarker 信任头行、nginx SHORT 档无单测、T3#4 核心层 resolve——这四条直接写入 Task 2 清单。
- [ ] **Step 2: 修 tsc 报错开通门禁** — `npx tsc --noEmit` 现存 v0.1.0 预存在报错（tunnel.ts/main.ts，bin.ts 已修）：以最小改动修至零错（不改行为）；`package.json` 加 `"typecheck": "tsc --noEmit"` 与 devDep `@types/node`（TS 严格承诺落地）。
- [ ] **Step 3: 验证** — `npm run typecheck` 零错；`npx vitest run` 143 绿；`npm run build` 过。
- [ ] **Step 4: commit + 发版 0.7.0 + 服务器钉版验收** — 钉版装 0.7.0 后 `deploy-cli doctor` 全绿 + `deploy-cli ps | head -3` 正常。
- [ ] **Step 5: 报告** — 任务报告附审查报告路径与「承诺核对」结论（报告中标注的 Task 2/3 条目是否齐全）。

### Task 2: 递延修复批（终审 triage 留 M2 清单）

**Files:**
- Modify: `src/core/exec.ts`、`src/core/docker.ts`、`src/core/nginx.ts`、`src/core/project.ts`、`src/core/deploy.ts`、`src/core/health.ts`、`src/cli/commands/{ps,logs,status,nginx,doctor}.ts`
- Test: 各对应 tests/ 文件，每条修复 ≥1 回归测试

**Interfaces:**
- Consumes: Task 1 报告的「随批修」条目 + M1 终审 triage 清单
- Produces: 修复后的同名接口（**签名不变**）；`stderrSummary` 匹配集扩为 `/error|fatal|failed|emerg|alert|crit/i`。

**修复清单（逐条照做，每条=改+测）：**
1. `stderrSummary` 匹配集并入 `emerg|alert|crit`（Task 1 报告已知项）
2. `execFailure`/`execFailureMessage` 若仍有重复壳，统一走 `stderrSummary`+同文案模板（结构性，随审查报告）
3. `adaptOnLine` 丢 stream 标签：stderr 行路由到 error sink（T2#2）
4. `loadConfig` 首建裸 console.log → 可注入 log sink（缺省 console 不变）（T2#3）
5. `project list` ERROR 列折叠多行（`replace(/\s+/g,' ')` 或取首行）（T3#1）
6. `nginx remove` 拒绝 `-` 开头参数、识别 `-h/--help`；slug 正则收紧 `^[a-z0-9][a-z0-9-]*$`（T4#3）
7. `requestCert` 入参 domain 复用 `DOMAIN_RE` 校验（T4 requestCert 项）
8. `writeSite` 写盘段（rename/symlink）纳入同一 try/rollback（终审 Minor#7）
9. `addProject` 核心层 `resolve(dir)` 归一（T3#4 收口）
10. `status` 单项目异常按行降级（标错行、继续）（T5#5）
11. `status` NGINX 列断言改精确值（T5#2，测试修）
12. static 型 `deploy.build` 静默忽略 → warn 提示改用 pre 钩子 + USAGE 注明（T5#1）
13. `deploy-cli --version` 输出版本号（终审 Minor#9 一半；配合 `package.json` version 读取）
14. `findProjectContainers` 的 `all:true` 语义修正为可选（ps/status 口径一致，Task 1 报告「结构性」条目）

- [ ] **Step 1:** 按清单逐条写失败测试→修→通过（TDD；顺序按文件分组减少切换）
- [ ] **Step 2:** 全套 `npx vitest run` + `npm run typecheck` + build 绿
- [ ] **Step 3:** commit + 发版 0.8.0 + 服务器钉版验收（doctor/ps/nginx list/--version/`deploy-cli status` 对既有项目只读跑通）
- [ ] **Step 4:** 报告（每条：改动/测试/输出 + 承诺核对）

### Task 3: 托管目录 + 向导 API + 容器归属 label 化

**Files:**
- Modify: `src/core/project.ts`、`src/core/health.ts`、`src/core/types.ts`
- Test: `tests/core/project.test.ts`、`tests/core/health.test.ts`

**Interfaces:**
- Consumes: Task 2 后的 project/health
- Produces（Task 6 向导依赖）:
```ts
// src/core/project.ts
export function managedRoot(): string                       // ~/.deploy-cli/projects
export function managedDir(name: string): string            // 校验 name /^[a-z0-9][a-z0-9-]*$/
export function createManagedProject(input: {
  name: string; type: ProjectType; image?: string; ports?: string[]; volumes?: string[];
  env?: Record<string,string>; root?: string;
  nginx?: { domain: string; upstream?: string; ssl: 'none'|'acme' };
}): { dir: string; config: DeployYaml }                     // 目录+deploy.yaml+image 型 compose 落托管目录，自动注册
```
- `generateCompose` 输出加 labels：`deploy-cli.project: <name>`（compose 服务级 labels）
- `containerBelongsToProject` 优先匹配 label `deploy-cli.project=<name>`，无 label 回退精确名匹配（容器归属同名碰撞根治——M1 台账遗留）

- [ ] **Step 1:** 失败测试：`createManagedProject` 三类各一（image 型断言文件全部落在 `managedDir` 内、**绝不落 cwd**）；非法 name 拒绝；label 渲染断言；归属匹配 label 优先/名称回退/同名段碰撞用例（`happy-app-1` vs `app`）
- [ ] **Step 2:** 实现（signature 逐字）
- [ ] **Step 3:** 全套绿 + typecheck + build；commit + 发版 0.9.0 + 服务器钉版验收（`createManagedProject` 经 CLI 不暴露——用 node -e 调 API 在服务器建 `deploy-cli-test` 项目→`project list`→remove→清目录）
- [ ] **Step 4:** 报告 + 承诺核对（向导 API 签名原样交 Task 6）

### Task 4: TUI 骨架 + 日志接线 + 旧 TUI 并存切换

**Files:**
- Create: `src/tui/main.ts`、`src/tui/App.vue`、`src/tui/composables/{useLogs,useKeymap}.ts`、`src/tui/components/{StatusBar,OutputPanel}.vue`
- Modify: `src/bin.ts`（**仅**新增 `--tui-next` 预览入口→`./tui/main.js`；默认入口仍旧 TUI——功能不回退红线，切默认在 Task 7）；`tsdown.config.ts`（entry 增 `src/tui/main.ts`）
- Test: `tests/tui/smoke.test.ts`（渲染冒烟：App 挂载输出含面板骨架；keymap 分发单测）

**Interfaces:**
- Consumes: core 全部（经 composables）
- Produces: `useLogs()` 全局日志 store（core 事件→响应式列表，stderr 行走 error 级——Task 2 #3 的 sink 归宿）；六面板布局壳（占位面板先渲染 header/footer）；键位路由 `1-6` 切面板、`q` 退出、`?` 帮助。

- [ ] **Step 1:** 失败测试（骨架渲染/键位路由/useLogs 分级）
- [ ] **Step 2:** 实现骨架（vue-tui 组件只吃 ViewModel；**禁止组件 import child_process/fs**——Review Focus 1）
- [ ] **Step 3:** tmux 冒烟：`deploy-cli --tui-next` 渲染骨架、`1-6` 切换、`q` 退出 0；`deploy-cli`（无参）仍进旧界面（红线核对）
- [ ] **Step 4:** 全套绿+typecheck+build；commit + 发版 0.10.0 + 服务器钉版 tmux 冒烟
- [ ] **Step 5:** 报告 + 承诺核对

### Task 5: Projects / Containers / Status 面板

**Files:**
- Create: `src/tui/components/{ProjectsPanel,ContainersPanel,StatusPanel,ConfirmModal}.vue`、`src/tui/composables/{useProjects,useContainers,useHealth}.ts`
- Test: `tests/tui/panels.test.ts`

**Interfaces:**
- Consumes: `listProjects`/`loadProject`、`DockerApi`、`checkProjectHealth`
- Produces: 三个面板组件（props=ViewModel，emit=动作事件）；ConfirmModal（破坏性动作二次确认——spec §6.3）。

- [ ] **Step 1:** 失败测试（面板渲染字段/动作事件/确认流）
- [ ] **Step 2:** 实现（Projects：列表+动作入口；Containers：列表+日志跟随+restart/stop（确认后）；Status：CONTAINERS/HTTP/NGINX 聚合，单行错误降级——Task 2 #10 的 UI 面）
- [ ] **Step 3:** tmux 冒烟 + 服务器钉版实测（Containers 面板对既有容器只读展示、`deploy-cli-test-echo` 容器动作验证后删）
- [ ] **Step 4:** 全套绿+typecheck+build；commit + 发版 0.11.0
- [ ] **Step 5:** 报告 + 承诺核对

### Task 6: 创建向导 + Deploy 面板

**Files:**
- Create: `src/tui/components/{WizardPanel,DeployPanel}.vue`、`src/tui/composables/{useWizard,useDeployRun}.ts`
- Test: `tests/tui/wizard.test.ts`、`tests/tui/deploy.test.ts`

**Interfaces:**
- Consumes: `createManagedProject`（Task 3）、`runDeploy`（DeployEvent 流——R10 含 post）
- Produces: 向导（三步：选类型→填输入→预览生成物→确认落盘；**输出路径恒托管目录**）；Deploy 面板（步骤条 update→pre→build→up→nginx→health→post 实时状态+日志流）。

- [ ] **Step 1:** 失败测试（向导三类输入流/非法输入拒绝/预览内容；Deploy 步骤事件映射/失败即停显示）
- [ ] **Step 2:** 实现
- [ ] **Step 3:** tmux 冒烟（键盘走完向导生成 `deploy-cli-test` 项目→Deploy 面板跑 ssl:none 部署→服务器钉版实测 E2E→清理）；端口冲突避让沿用 R11 口径（先 ss 查空闲）
- [ ] **Step 4:** 全套绿+typecheck+build；commit + 发版 0.12.0
- [ ] **Step 5:** 报告 + 承诺核对

### Task 7: Tunnels/脚本面板迁移 + 旧 UI 退役

**Files:**
- Create: `src/tui/components/{TunnelsPanel,ScriptsPanel}.vue`、`src/tui/composables/{useTunnels,useScripts}.ts`、`src/core/tunnel.ts`（自 `src/lib/tunnel.ts` 迁移+测试）
- Modify: `src/bin.ts`（本任务执行默认入口切换：无参→新 TUI；`--legacy-tui` 临时保留至 Task 8 终验）
- Delete: `src/components/`、`src/composables/`、`src/main.ts`、`src/lib/`（功能等价确认后）
- Test: `tests/core/tunnel.test.ts`、`tests/tui/tunnels.test.ts`

**Interfaces:**
- Consumes: v0.1.0 tunnel/deploy-runner 逻辑（迁移非重写）
- Produces: `core/tunnel.ts`（`createTunnelManager(config)`：start/stop/events，签名迁移时定）；Tunnels 面板（start/stop/autoStart，事件日志）；Scripts 面板（扫描 `deploy/` 目录执行——v0.1.0 deploy-runner 并入）。

- [ ] **Step 1:** 失败测试（tunnel 管理器状态机；面板渲染）
- [ ] **Step 2:** 迁移实现（行为等价为先）
- [ ] **Step 3:** 功能不回退验收（Review Focus 2）：隧道 start/stop/自动启动、脚本执行、`q` 退出逐项过；旧文件删除后全套测试仍绿
- [ ] **Step 4:** commit + 发版 0.13.0 + 服务器钉版冒烟
- [ ] **Step 5:** 报告 + 承诺核对（确认无「旧 UI 才有」的能力残留）

### Task 8: M2 收尾验收 + 快捷键/帮助完善

**Files:**
- Modify: `src/tui/`（帮助面板/状态栏/快捷键统一）、`README.md`（TUI 截图段/快捷键表——M3 全量文档前的最小更新）
- Test: `tests/tui/help.test.ts`；验收=全清单脚本化

- [ ] **Step 1:** 帮助（`?`）与状态栏完善；快捷键表与实际一致
- [ ] **Step 2:** **M2 验收清单**（逐项脚本化并在报告贴输出）：①六大面板渲染 ②向导三类项目全链路（服务器 E2E，R11 口径）③隧道开关 ④脚本执行 ⑤破坏性确认弹窗 ⑥`--legacy-tui` 退役决定（能力无残留则同版删除该开关并记报告）⑦typecheck/vitest/build 全绿
- [ ] **Step 3:** commit + 发版 0.14.0 + 服务器钉版全清单验收 + 清理 `deploy-cli-test-*`
- [ ] **Step 4:** 报告（逐模块「执行与结果」总表——回应任务目标措辞；遗留清单交 M3：DNS 补验轮/文档站迁移/README 全量/--version 已在 T2）

**M2 完成判定：** 审查报告入库、typecheck 门禁、递延清单清零（triage 留 M2 项）、托管目录落地、六面板 TUI 全链路实测、旧 UI 退役无回退、每模块执行与结果总表交付。M3（文档站迁移 `deploy-cli.pyflow.icu`、README/文档全量、迁移清理、DNS 补验轮）另行出计划执行。
