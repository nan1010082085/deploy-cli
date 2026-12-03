# deploy-cli v2 · M1（core + CLI）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付 deploy-cli v2 的 core 层与非交互 CLI 子命令（doctor/ps/logs/project/nginx/deploy/status），在 pyflow.icu 服务器实测容器检查、项目部署、nginx 自动配置、状态检查链路。

**Architecture:** 新代码全部进 `src/core/`（纯逻辑，零 TUI 依赖）与 `src/cli/`（子命令）；`bin/deploy-cli.js` 经 `src/bin.ts` 分发：无参数走现有 v0.1.0 TUI（**M1 期间不删不改** `src/components/`、`src/composables/`、`src/main.ts`，仅 `src/lib/config.ts` 兼容 re-export），有参数走 CLI。所有系统操作经 `run()` shell-out，测试注入 fake Runner。

**Tech Stack:** TypeScript（strict）、Node >= 20、vitest（`tests/**/*.test.ts`）、tsdown 多入口构建、`yaml` 包（唯一新增运行时依赖）。

**Spec:** `docs/superpowers/specs/2026-12-03-deploy-cli-v2-design.md`（本计划= M1；M2 TUI、M3 文档收尾在 M1 落地后另出计划）

**范围裁定（计划作者定）：** M1 不动现有 TUI，`deploy-cli` 无参启动仍是 v0.1.0 隧道/脚本界面；`AppConfig.projects` 向后兼容（`deployDir?`/`server?` 保留可选）。发版序列 0.2.0 → 0.6.0，每任务一版。

## Global Constraints

- 包名 `@dongnanyang/deploy-cli`，bin 名 `deploy-cli`；`files` 仅 `dist/`、`bin/`、`README.md`。
- 运行时依赖白名单：`vue`、`@vue-tui/*`、`ssh2`、`yaml`；不得新增其他运行时依赖（devDeps 不限）。
- 每任务收尾固定序列：测试全绿 → semver **minor** bump → `npm publish` → `ssh root@pyflow.icu 'npm i -g @dongnanyang/deploy-cli@latest'` → 服务器验收 → **清理 `deploy-cli-test-*` 资源**（容器/conf/目录/证书）→ 各步独立确认输出。
- 服务器禁碰：`schema-platform` 等既有 conf、既有容器与站点；nginx 只读写 `deploy-cli-*.conf`（及对应 sites-enabled 软链）。
- CLI 输出文案中文；失败信息含命令原文与 stderr 摘要。
- `run()` 约定：非零退出码**不抛**（返回 `ExecResult`）；仅 spawn 失败（ENOENT）与超时抛 `ExecError`。
- 测试资源前缀 `deploy-cli-test-`，一律经 `ssh root@pyflow.icu` 验收。

## Review Focus

最容易咬人、常规测试不覆盖的失败场景，已绑定到任务测试：

1. **`nginx -t` 失败必须回滚**：不 reload、恢复旧 conf、报错含 stderr——运行站点一坏就是事故（Task 4 `applySite` 失败路径测试）。
2. **nginx 命名空间护栏**：conf 文件名前缀由 nginx 模块强制添加（调用方无法生成非 `deploy-cli-*.conf` 文件）；slug 含 `/`、`..`、大写必须拒绝——防误删共享 conf（Task 4 护栏测试）。
3. **部署流水线失败即停**：某步失败后后续步骤（尤其 nginx reload）绝不执行，事件含 `fail`（Task 5 流水线测试）。
4. **deploy.yaml 非法输入**：缺 `type`/`image`/`root`、类型写错时抛 `ProjectConfigError` 且信息指明字段（Task 3 校验测试）。
5. **exec 流式鲁棒性**：超时、无结尾换行、逐行回调不丢行不乱序（Task 1 `run()` 测试）。

---

### Task 1: 入口分发 + exec + config + doctor

**Files:**
- Create: `src/core/exec.ts`、`src/core/config.ts`、`src/bin.ts`、`src/cli/index.ts`、`src/cli/commands/doctor.ts`
- Modify: `bin/deploy-cli.js`（→ `import '../dist/bin.js'`）、`tsdown.config.ts`（entry 增 `'src/bin.ts'`）、`package.json`（devDep `vitest`、script `"test": "vitest run"`）、`src/lib/config.ts`（→ `export * from '../core/config'`）
- Test: `tests/core/exec.test.ts`、`tests/core/config.test.ts`、`tests/cli/doctor.test.ts`

**Interfaces:**
- Consumes: 无
- Produces（后续全部任务依赖）:
```ts
// src/core/exec.ts
export interface ExecResult { code: number; stdout: string; stderr: string }
export interface ExecOptions {
  cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number;
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void;
}
export type Runner = (cmd: string, args: string[], opts?: ExecOptions) => Promise<ExecResult>
export async function run(cmd: string, args: string[], opts?: ExecOptions): Promise<ExecResult>
export class ExecError extends Error { readonly result: ExecResult }
// src/core/config.ts
export function loadConfig(): AppConfig   // AppConfig 来自 ../types（v0.1.0 结构，projects 元素 ProjectConfig）
export function saveConfig(config: AppConfig): void
export function expandPath(p: string): string
export const CONFIG_PATH: string
// src/cli/index.ts
export async function main(argv: string[]): Promise<number>  // 返回退出码
```

- [ ] **Step 1: 写失败测试 `tests/core/exec.test.ts`**（用例名即行为）
  - `run 捕获退出码与输出`：`run('node',['-e','process.exit(3)'])` → `code===3` 不抛；`console.log("hi")` → `stdout.trim()==='hi'`
  - `onLine 按行回调且不丢行`：5 行输出 → 5 次回调、顺序一致
  - `无结尾换行的输出在结束时补发`：输出 `abc` → 收到 `'abc'`
  - `超时抛 ExecError 且杀掉子进程`：`setTimeout(()=>{},60000)` + `timeoutMs:200` → rejects `ExecError`，`result.stderr` 含 `timeout`
  - `spawn 不存在的命令抛 ExecError`
- [ ] **Step 2: 跑测试确认失败** — `npx vitest run tests/core/exec.test.ts` → FAIL（模块不存在）
- [ ] **Step 3: 实现 `src/core/exec.ts`** — `spawn` + 分流按 `\n` 切行缓冲、结束 flush 残行；超时 SIGTERM→3s 宽限→SIGKILL，抛 `ExecError('timeout: <cmd> <args>', result)`；ENOENT 同样包装
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 命令 → PASS
- [ ] **Step 5: 写失败测试 `tests/core/config.test.ts`**
  - `loadConfig 无文件时创建默认`：tmp HOME → `{servers:[],tunnels:[],projects:[]}` 且落盘 `~/.deploy-cli/config.json`
  - `save/load 往返保留 projects 注册`：`projects:[{name:'x',path:'/tmp/x'}]` 读回一致；`deployDir`/`server` 可缺省
  - `expandPath 展开 ~`：`expandPath('~/a')` 以 homedir 开头
- [ ] **Step 6: 跑测试确认失败** — `npx vitest run tests/core/config.test.ts` → FAIL
- [ ] **Step 7: 实现 `src/core/config.ts` 并改 `src/lib/config.ts` 为 re-export** — 逻辑从 v0.1.0 迁移（路径同 `~/.deploy-cli/config.json`）
- [ ] **Step 8: 跑测试确认通过** → PASS
- [ ] **Step 9: 写失败测试 `tests/cli/doctor.test.ts`**（依赖可注入 fake Runner）
  - `缺 docker 时退出码 1 且提示`：`docker --version` ENOENT → `code===1`、输出含 `docker`
  - `齐全时退出码 0`：docker/nginx 可查、sites-available 可写、无 acme/certbot → `code===0` 且含警告行
- [ ] **Step 10: 跑测试确认失败** — `npx vitest run tests/cli/doctor.test.ts` → FAIL
- [ ] **Step 11: 实现 doctor 与入口分发** — `src/cli/commands/doctor.ts` 检查项与判定：Node>=20、`docker --version`+`docker info`、`nginx -v`、sites-available 可写、acme.sh/certbot（缺→仅警告，不降退出码）。`src/bin.ts`：argv 空或 `tui` → `import('./main.js')`；否则 `import('./cli/index.js').then(m=>m.main(argv))` 结果写 `process.exitCode`。`src/cli/index.ts` 手写 argv 分发（本任务仅 `doctor`，未知子命令打用法返回 1）
- [ ] **Step 12: 跑测试确认通过**
- [ ] **Step 13: 构建 + 本地烟测** — `npm run build && node bin/deploy-cli.js doctor` 出检查表；`node bin/deploy-cli.js` 仍进旧 TUI（`q` 退出无报错）
- [ ] **Step 14: commit**
  `git add -A && git commit -m "feat: core 执行器/配置层与 doctor 命令（M1-T1）"`
- [ ] **Step 15: 发版** — `npm version 0.2.0 && npm publish`
- [ ] **Step 16: 服务器验收** — `ssh root@pyflow.icu 'npm i -g @dongnanyang/deploy-cli@latest && deploy-cli doctor'` → docker/nginx ✓、exit 0。纯只读，无资源清理

---

### Task 2: docker 模块 + ps/logs 命令

**Files:**
- Create: `src/core/docker.ts`、`src/cli/commands/ps.ts`、`src/cli/commands/logs.ts`
- Modify: `src/cli/index.ts`（注册 `ps`/`logs`）
- Test: `tests/core/docker.test.ts`、`tests/cli/ps.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `Runner`/`run`/`ExecError`/`main`
- Produces（Task 5、M2 依赖）:
```ts
// src/core/docker.ts
export interface ContainerInfo { id: string; name: string; image: string; state: string; status: string; ports: string }
export interface DockerApi {
  listContainers(o?: { all?: boolean; name?: string }): Promise<ContainerInfo[]>
  logs(idOrName: string, o?: { tail?: number; follow?: boolean; onLine?: (l: string) => void }): Promise<ExecResult>
  composeUp(cwd: string, composeFile: string, o?: { build?: boolean; onLine?: (l: string) => void }): Promise<ExecResult>
  composeDown(cwd: string, composeFile: string, o?: { onLine?: (l: string) => void }): Promise<ExecResult>
  composeBuild(cwd: string, composeFile: string, o?: { onLine?: (l: string) => void }): Promise<ExecResult>
  restart(idOrName: string): Promise<ExecResult>
  stop(idOrName: string): Promise<ExecResult>
  remove(idOrName: string, o?: { force?: boolean }): Promise<ExecResult>
}
export function createDocker(runner: Runner = run): DockerApi
```

- [ ] **Step 1: 写失败测试 `tests/core/docker.test.ts`**（fake Runner 记录调用、返回罐头输出）
  - `listContainers 解析 docker ps json 行`：两行 `{"Id":"a1","Names":"n1","Image":"img","State":"running","Status":"Up 2 hours","Ports":"0.0.0.0:80->80/tcp"}` → 2 项、字段映射正确
  - `all/name 参数透传`：args 含 `-a` 与 `--filter name=x`
  - `logs tail/follow 透传且 onLine 流式`
  - `composeUp 带 -f 与可选 --build`
- [ ] **Step 2: 跑测试确认失败** — `npx vitest run tests/core/docker.test.ts` → FAIL
- [ ] **Step 3: 实现 `src/core/docker.ts`** — `listContainers` 调 `docker ps [--all] [--filter name=<n>] --format '{{json .}}'` 逐行 `JSON.parse` 映射；其余 shell-out `docker logs/compose -f <composeFile> ...`（cwd=项目目录）
- [ ] **Step 4: 跑测试确认通过**
- [ ] **Step 5: 写失败测试 `tests/cli/ps.test.ts`**
  - `ps 输出 NAME\tIMAGE\tSTATE\tPORTS 行`；`--project` 经注册表解析后按 name 过滤
  - `logs <name> 行输出到 stdout`；`--tail N`/`--follow` 解析透传
- [ ] **Step 6: 跑测试确认失败** → FAIL
- [ ] **Step 7: 实现 `src/cli/commands/ps.ts`/`logs.ts` 并注册子命令**（用法文本含示例）
- [ ] **Step 8: 跑测试确认通过**
- [ ] **Step 9: 构建 + 全量测试 + commit**
  `npm run build && npx vitest run && git add -A && git commit -m "feat: docker 模块与 ps/logs 命令（M1-T2）"`
- [ ] **Step 10: 发版** — `npm version 0.3.0 && npm publish`
- [ ] **Step 11: 服务器验收 + 清理**（ps/logs 对既有容器只读）
  ```bash
  ssh root@pyflow.icu 'npm i -g @dongnanyang/deploy-cli@latest \
    && docker run -d --name deploy-cli-test-echo nginx:alpine \
    && deploy-cli ps | grep deploy-cli-test-echo \
    && deploy-cli logs deploy-cli-test-echo --tail 5 \
    && docker rm -f deploy-cli-test-echo'
  ```
  Expected: grep 命中、日志有输出、容器已删

---

### Task 3: deploy.yaml + 注册表 + project 命令

**Files:**
- Create: `src/core/types.ts`、`src/core/project.ts`、`src/cli/commands/project.ts`
- Modify: `src/cli/index.ts`（注册 `project`）、`package.json`（运行时依赖 `yaml`）
- Test: `tests/core/project.test.ts`

**Interfaces:**
- Consumes: Task 1 `loadConfig`/`saveConfig`/`AppConfig`
- Produces（Task 4/5、M2 依赖）:
```ts
// src/core/types.ts
export type ProjectType = 'compose' | 'image' | 'static'
export interface DeployYaml {
  name: string; type: ProjectType;
  composeFile?: string; services?: string[];        // compose 型（composeFile 缺省 'docker-compose.yml'）
  image?: string; ports?: string[]; volumes?: string[]; env?: Record<string, string>;  // image 型
  root?: string;                                     // static 型
  nginx?: { domain: string; upstream?: string; ssl: 'none' | 'acme' | 'custom' };
  deploy?: { update: 'git-pull' | 'none'; build?: string; pre?: string[]; post?: string[] };
  healthUrl?: string;
}
// src/core/project.ts
export class ProjectConfigError extends Error { readonly field?: string }
export function loadProject(dir: string): DeployYaml        // 读 <dir>/deploy.yaml，失败抛 ProjectConfigError
export function saveProject(dir: string, d: DeployYaml): void
export interface RegisteredProject { name: string; path: string; config: DeployYaml | null; error?: string }
export function listProjects(cfg: AppConfig): RegisteredProject[]   // 坏配置降级 {config:null,error}，不中断
export function addProject(cfg: AppConfig, dir: string): AppConfig  // 读 deploy.yaml 取 name，写回 cfg.projects
export function removeProject(cfg: AppConfig, name: string): AppConfig
export function generateCompose(d: DeployYaml): string      // image 型 → docker-compose.yml 文本
```

- [ ] **Step 1: 写失败测试 `tests/core/project.test.ts`**
  - `loadProject 解析完整 yaml`：compose/image/static 三类样例各一、字段映射正确
  - `缺 type 抛 ProjectConfigError 且 field==='type'`；`image 型缺 image`、`static 型缺 root` 同理
  - `type 拼错（如 'Docker'）抛错并列出合法值`
  - `generateCompose 渲染 image 型`：含 image/ports/volumes/environment 键（compose 服务级键名为 `environment`，非 `env`；R8 口径修正）
  - `listProjects 对坏项目降级`：一好一坏 → 两项，坏项 `config===null` 含 `error`
  - `addProject/removeProject 往返`：tmp 目录 → add 后 `cfg.projects` 含 {name,path} → remove 后为空
- [ ] **Step 2: 跑测试确认失败** — `npx vitest run tests/core/project.test.ts` → FAIL
- [ ] **Step 3: 实现 `src/core/project.ts`** — `yaml` 包 parse/stringify；校验顺序：name → type 合法性 → 类型必填字段 → `nginx.domain` 非空
- [ ] **Step 4: 跑测试确认通过**
- [ ] **Step 5: 实现 `src/cli/commands/project.ts` 并注册** — `list`（NAME/PATH/TYPE/ERROR 表）、`add <path>`、`remove <name>`，中文输出
- [ ] **Step 6: 构建 + 全量测试 + commit**
  `npm run build && npx vitest run && git add -A && git commit -m "feat: deploy.yaml 项目模型与 project 命令（M1-T3）"`
- [ ] **Step 7: 发版** — `npm version 0.4.0 && npm publish`
- [ ] **Step 8: 服务器验收 + 清理**
  ```bash
  ssh root@pyflow.icu 'npm i -g @dongnanyang/deploy-cli@latest \
    && mkdir -p ~/deploy-cli-test-proj && printf "name: deploy-cli-test\ntype: image\nimage: nginx:alpine\nports: [\"127.0.0.1:18080:80\"]\n" > ~/deploy-cli-test-proj/deploy.yaml \
    && deploy-cli project add ~/deploy-cli-test-proj && deploy-cli project list \
    && deploy-cli project remove deploy-cli-test && rm -rf ~/deploy-cli-test-proj'
  ```
  Expected: list 出现 deploy-cli-test、remove 后消失、目录已删

---

### Task 4: nginx 模块 + nginx 命令 + ACME

**Files:**
- Create: `src/core/nginx.ts`、`src/cli/commands/nginx.ts`
- Modify: `src/cli/index.ts`（注册 `nginx`）
- Test: `tests/core/nginx.test.ts`

**Interfaces:**
- Consumes: Task 1 `Runner`/`run`/`ExecError`；Task 3 `loadProject`/`RegisteredProject`
- Produces（Task 5、M2 依赖）:
```ts
// src/core/nginx.ts
export interface NginxSiteSpec {
  slug: string;                    // 必须 /^[a-z0-9-]+$/（不含路径字符）
  serverName: string;
  root?: string;                   // static 型
  upstream?: string;               // 代理型，如 127.0.0.1:3000
  ssl: 'none' | 'acme' | 'custom';
  certPath?: string; keyPath?: string;   // ssl==='custom' 必填
}
export interface NginxApi {
  applySite(spec: NginxSiteSpec): Promise<void>
  removeSite(slug: string): Promise<void>
  listSites(): Promise<string[]>
  requestCert(domain: string): Promise<{ tool: 'acme.sh' | 'certbot'; certPath: string; keyPath: string }>
}
export function renderServerBlock(spec: NginxSiteSpec): string
export function createNginx(runner: Runner = run, paths?: { sitesAvailable: string; sitesEnabled?: string }): NginxApi
```
**命名空间约定（照抄）：** conf 文件名恒为 `deploy-cli-<slug>.conf`（前缀由模块拼接，调用方无法绕过）；测试项目 `deploy-cli-test` 的 slug 即 `deploy-cli-test`，落盘 `deploy-cli-deploy-cli-test.conf`（双前缀仅测试项目如此，属预期）。

- [ ] **Step 1: 写失败测试 `tests/core/nginx.test.ts`**
  - `renderServerBlock 静态型`：含 `server_name`/`root`/`listen 80`；`代理型`：含 `proxy_pass http://<upstream>` 与 Host/X-Real-IP 头；`ssl!=='none'`：含 `listen 443 ssl` 与证书路径
  - `applySite 成功序`：fake Runner 调用序列 = 写文件 → 建软链 → `nginx -t` → `nginx -s reload`
  - `nginx -t 失败时回滚`：fake 令 `nginx -t` code 1 → rejects `ExecError`（含 stderr）、**未调用 reload**、既有站点恢复 `.bak` 内容、新建站点文件被删除
  - `护栏：文件名恒带 deploy-cli- 前缀`：`applySite({slug:'x',...})` 写盘路径 = `.../deploy-cli-x.conf`；`slug` 含 `/`、`..`、大写 → 抛错且无任何写/删调用；`removeSite('schema-platform')` 实际删除的路径是 `deploy-cli-schema-platform.conf`（永不触碰 `schema-platform.conf`）
  - `removeSite 成功序`：删 conf+软链 → `nginx -t` → reload
  - `requestCert 优先 acme.sh`：两者都在 → 调 acme.sh 系命令，返回 `/root/.acme.sh/<domain>/` 下 certPath/keyPath
- [ ] **Step 2: 跑测试确认失败** — `npx vitest run tests/core/nginx.test.ts` → FAIL
- [ ] **Step 3: 实现 `src/core/nginx.ts`** — 写盘/回滚流程（照抄）：新内容写 `deploy-cli-<slug>.conf.new` → 旧 conf 备份 `.bak` → `.new` 原子改名 → 建 sites-enabled 软链 → `nginx -t`；失败：恢复 `.bak`（或删新文件）、移除软链、抛 `ExecError`；成功：`nginx -s reload`、清 `.bak`。路径探测：`/etc/nginx/sites-available` 存在用 sites 模式，否则 `conf.d` 模式（无软链）。证书：`ssl==='acme'` 先 `requestCert`（acme.sh `--nginx` 优先 → certbot `--nginx` 兜底 → 都无则抛错提示安装）再渲染含 443 的块
- [ ] **Step 4: 跑测试确认通过**
- [ ] **Step 5: 实现 `src/cli/commands/nginx.ts` 并注册** — `apply <project> [--no-ssl]`（注册表+deploy.yaml 组 `NginxSiteSpec`，slug=项目 name）、`remove <project>`、`list`
- [ ] **Step 6: 构建 + 全量测试 + commit**
  `npm run build && npx vitest run && git add -A && git commit -m "feat: nginx 模板/生命周期与 ACME（M1-T4）"`
- [ ] **Step 7: 发版** — `npm version 0.5.0 && npm publish`
- [ ] **Step 8: 服务器验收（含真实证书签发）+ 清理**
  ```bash
  # 备份共享 conf 供事后 diff（禁碰校验）
  ssh root@pyflow.icu 'cp /etc/nginx/sites-available/schema-platform /tmp/schema-platform.bak'
  # 重建测试项目（static 型 + ssl:acme）并签发
  ssh root@pyflow.icu 'npm i -g @dongnanyang/deploy-cli@latest \
    && mkdir -p ~/deploy-cli-test-proj /var/www/deploy-cli-test && echo ok > /var/www/deploy-cli-test/index.html \
    && printf "name: deploy-cli-test\ntype: static\nroot: /var/www/deploy-cli-test\nnginx: { domain: deploy-cli-test.pyflow.icu, ssl: acme }\n" > ~/deploy-cli-test-proj/deploy.yaml \
    && deploy-cli project add ~/deploy-cli-test-proj && deploy-cli nginx apply deploy-cli-test \
    && curl -sk -o /dev/null -w "%{http_code}\\n" https://deploy-cli-test.pyflow.icu/'
  # 清理 + 禁碰校验
  ssh root@pyflow.icu 'deploy-cli nginx remove deploy-cli-test && rm -rf ~/deploy-cli-test-proj /var/www/deploy-cli-test /root/.acme.sh/deploy-cli-test.pyflow.icu* \
    && nginx -t && nginx -s reload && diff /etc/nginx/sites-available/schema-platform /tmp/schema-platform.bak && echo GUARD-OK'
  ```
  Expected: https 200（真实签发）；remove 后 `nginx -T | grep -c 'deploy-cli-'` 为 0；`GUARD-OK`（共享 conf 未变）

---

### Task 5: 部署流水线 + health + deploy/status 命令

**Files:**
- Create: `src/core/deploy.ts`、`src/core/health.ts`、`src/cli/commands/deploy.ts`、`src/cli/commands/status.ts`
- Modify: `src/cli/index.ts`（注册 `deploy`/`status`）
- Test: `tests/core/deploy.test.ts`、`tests/core/health.test.ts`

**Interfaces:**
- Consumes: Task 2 `DockerApi`；Task 3 `DeployYaml`/`loadProject`/`generateCompose`/`listProjects`；Task 4 `NginxApi`/`NginxSiteSpec`
- Produces（M2 依赖）:
```ts
// src/core/deploy.ts
export type StepName = 'update' | 'pre' | 'build' | 'up' | 'nginx' | 'health'
export interface DeployEvent { step: StepName; status: 'start' | 'ok' | 'fail'; line?: string }
export interface DeployOptions {
  cwd: string; onEvent: (e: DeployEvent) => void;
  applyNginx?: boolean;                      // 缺省 true
  runner?: Runner; docker?: DockerApi; nginx?: NginxApi;
}
export interface DeployResult { ok: boolean; failedStep?: StepName }
export async function runDeploy(project: DeployYaml, opts: DeployOptions): Promise<DeployResult>
// src/core/health.ts
export interface HttpProbe { ok: boolean; status?: number; error?: string }
export async function httpProbe(url: string, timeoutMs?: number): Promise<HttpProbe>   // global fetch，默认 5s
export interface ProjectHealth { name: string; containers: ContainerInfo[]; http?: HttpProbe; nginxPresent?: boolean }
export async function checkProjectHealth(project: DeployYaml, opts: { docker?: DockerApi; runner?: Runner }): Promise<ProjectHealth>
```

- [ ] **Step 1: 写失败测试 `tests/core/deploy.test.ts`**（fake docker/nginx/runner）
  - `成功流完整事件序`：update(`git pull`)→pre→build→up→nginx→health 各有 `start`/`ok`，`result.ok===true`
  - `build 失败即停`：build code 1 → `failedStep==='build'`、**up/nginx/health 未调用**、事件含 build `fail`
  - `update:'none' 跳过 update`；`static 型跳过 build/up`；`applyNginx:false 或无 nginx 配置跳过 nginx`
  - `healthUrl 探测失败 → ok:false, failedStep:'health'`（容器仍在，仅流水线判失败）
- [ ] **Step 2: 跑测试确认失败** — `npx vitest run tests/core/deploy.test.ts` → FAIL
- [ ] **Step 3: 实现 `src/core/deploy.ts`** — 步骤口径：`update`=`git -C <cwd> pull`（非 git 目录→fail 提示改 `update: none`）；`pre`/`post` 逐条 `run('bash',['-c',cmd])`；`build`=`deploy.build` 自定义命令或 `docker compose build`；`up`=`composeUp`（image 型先 `generateCompose` 落盘再 up）；`nginx`=组 `NginxSiteSpec`（slug=项目 name）调 `applySite`；`health`=`httpProbe(healthUrl)`+容器状态
- [ ] **Step 4: 跑测试确认通过**
- [ ] **Step 5: 写失败测试 `tests/core/health.test.ts`**（本地 `node:http` 临时服务）
  - `httpProbe 200 → ok:true,status:200`；`连接拒绝 → ok:false,error 含 ECONNREFUSED`；`挂起服务+1s 超时 → ok:false 含 timeout`
- [ ] **Step 6: 跑测试确认失败** → FAIL
- [ ] **Step 7: 实现 `src/core/health.ts` + `src/cli/commands/deploy.ts`/`status.ts` 并注册** — `deploy <project> [--yes] [--no-nginx]`：非 TTY 且无 `--yes` → 拒绝并提示；`status [project]`：聚合 `checkProjectHealth`，表格列 CONTAINERS/HTTP/NGINX
- [ ] **Step 8: 跑测试确认通过**
- [ ] **Step 9: 构建 + 全量测试 + commit**
  `npm run build && npx vitest run && git add -A && git commit -m "feat: 部署流水线/健康检查与 deploy/status 命令（M1-T5）"`
- [ ] **Step 10: 发版** — `npm version 0.6.0 && npm publish`
- [ ] **Step 11: 服务器端到端验收 + 清理**（image 型全链路，`ssl:none`——证书链路已在 T4 验收）
  ```bash
  ssh root@pyflow.icu 'npm i -g @dongnanyang/deploy-cli@latest \
    && mkdir -p ~/deploy-cli-test-proj && printf "name: deploy-cli-test\ntype: image\nimage: nginx:alpine\nports: [\"127.0.0.1:18080:80\"]\nnginx: { domain: deploy-cli-test.pyflow.icu, upstream: 127.0.0.1:18080, ssl: none }\nhealthUrl: http://127.0.0.1:18080/\n" > ~/deploy-cli-test-proj/deploy.yaml \
    && deploy-cli project add ~/deploy-cli-test-proj && deploy-cli deploy deploy-cli-test --yes \
    && deploy-cli status deploy-cli-test && curl -s -o /dev/null -w "%{http_code}\\n" http://deploy-cli-test.pyflow.icu/'
  ssh root@pyflow.icu 'deploy-cli nginx remove deploy-cli-test && cd ~/deploy-cli-test-proj && docker compose down && rm -rf ~/deploy-cli-test-proj && nginx -t && nginx -s reload \
    && docker ps -a | grep deploy-cli-test; test $? -eq 1 && echo CLEAN-OK'
  ```
  Expected: deploy 各步 ✓、status 三列绿、curl 200；`CLEAN-OK`（无 `deploy-cli-test` 容器残留、conf 已删）

**M1 完成判定：** 功能 1（容器检查）、3（nginx 自动配置）、5（状态检查）与功能 2 的命令行部分在服务器以 v0.6.0 实测通过；`deploy-cli --help` 用法完整；旧 TUI 无回归。功能 2 的向导体验与功能 6（TUI 全面板）在 M2 计划完成。
