# deploy-cli v2 设计文档（部署 CLI 重开发）

日期：2026-12-03
状态：待批准
调研报告：见本目录同日 OSS 调研附录（结论已浓缩进 §3）

## 1. 意图与为什么

deploy-cli 现状（v0.1.0）是一个本地 vue-tui 工具：SSH 隧道管理 + 扫描项目 `deploy/` 目录跑部署脚本。用户需要把它重开发为**装在服务器上即可管理全部项目运维**的部署 CLI：

- 看得到 Docker 容器与健康状态；
- 按项目、按输入创建容器、更新、部署、重启；
- 自动为项目配置 nginx（含 SSL）；
- 自动更新项目文件、重启服务；
- 检查服务/容器状态；
- 全程 vue-tui 终端界面，同时保留非交互子命令便于脚本化。

**为什么重写而不是扩展**：现有代码是原型级（UI 与逻辑耦合、无测试），而目标是六大功能域 + 持续发版实测的长期工具。竞品调研确认了差异化空位：lazydocker 只管本机 Docker，Coolify/Dokploy 是 Web 平台，NginxProxyManager 只管 nginx——「TUI 里把 项目→compose→nginx→SSL→健康检查 一条链收进终端」没人占。这就是 deploy-cli v2 的位置。

## 2. 目标 / 非目标 / 反目标

### 目标（v1 必须交付）

1. **容器检查**：容器列表（全部/按项目）、运行状态、日志跟随、基础资源信息。
2. **项目→容器**：TUI 向导按项目创建/更新/部署/重启容器（三类项目，见 §6.1）。
3. **nginx 自动配置**：按项目生成独立 conf 文件、`nginx -t` 校验、reload、可选 ACME 证书。
4. **更新与重启**：项目文件更新（git pull / rsync / none）→ build → up -d → 健康检查的显式流水线。
5. **状态检查**：容器状态 + HTTP 健康探测 + nginx 配置状态聚合面板；`doctor` 环境自检。
6. **vue-tui 界面** + **非交互 CLI 子命令**双入口。
7. 保留现有 **SSH 隧道**面板与 **deploy/ 脚本执行**（作为项目动作/独立面板）。

### 非目标（明确不做）

- Web UI、Swarm/K8s、多租户、多服务器命令执行（执行模型已定为仅服务器本地）；
- 自研 ACME 协议（委托 acme.sh/certbot）；
- Traefik / nginx-proxy 等反向代理层（直接管理 nginx conf 文件）；
- 监控告警体系（仅健康状态展示，不做时序/告警）。

### 反目标（做到即失败）

- **破坏已有项目**：任何测试、任何默认行为不得影响服务器上已有容器/站点（如 schema-platform）；
- **改共享 nginx conf**：只允许创建/删除 deploy-cli 自己命名空间的 conf 文件，禁止编辑既有 conf；
- **绑架项目文件**：源码型（compose）项目的 compose 文件归源码所有、deploy-cli 只读；仅 image/static 这类无源码项目由 deploy-cli 在托管目录 `~/.deploy-cli/projects/<name>/` 生成并管理（属 deploy-cli 命名空间，非「绑架」）；
- **UI 与业务耦合**：TUI 组件不得直接 spawn 进程/读写系统，一律经 core 层 ViewModel。

## 3. 竞品调研结论（浓缩）

| 领域 | 代表 | 借鉴 | 不做 |
|------|------|------|------|
| Docker TUI | lazydocker 53k★、Dockge 25k★ | 面板布局/日志跟随/compose 服务树；file-based 不绑架 compose；实时进度流输出 | 不模仿其纯本机局限 |
| 部署平台 | Coolify 67k★、Dokploy 39k★、CapRover 15k★、Dokku 32k★ | 「资源模型→模板渲染 nginx→ACME 签发续期→reload」统一链路；「域名→证书→路由」三步模型；no lock-in | 不做 Web 平台/agent |
| nginx 自动化 | nginx-proxy、acme-companion、NginxProxyManager | 模板渲染 → `nginx -t` → reload 闭环；证书落盘+续期+reload 钩子分工；ACME 选 acme.sh（48k★，DNS API 最全） | 不自研 ACME、不挂 docker.sock |
| 部署流水线 | Deployer 11k★、Capistrano 13k★ | 显式步骤、失败即停、实时日志、可回滚（回滚留 v2） | 不做 releases/current 零停机（v1 简化为原地更新） |
| TUI 生态 | vue-termui、Ink 40k★、OpenTUI | 保留 @vue-tui（用户指定）；**UI 与 core 严格隔离**，日后可换底层 | 不引入 blessed（停更） |

## 4. 方案对比（构建路线）

| 路线 | 内容 | 代价 | 结论 |
|------|------|------|------|
| A. 減进扩展 | 在 v0.1.0 上继续加面板 | 快，但原型代码难测难维护 | 否 |
| **B. 分层重写+双入口** | core 纯逻辑层 / TUI 层 / CLI 子命令 | 首版工作量最大 | **用户已选定** |
| C. 配置驱动薄壳 | deploy.yaml+shell 模板，TUI 只触发 | 向导体验差、状态聚合难 | 否 |

**选择 B 的理由**：符合「重新开发」定位；core 可单测，匹配「每次发版后服务器实测」节奏；子命令可进 cron/脚本；将来换 TUI 底层不动业务。

## 5. 已定决策（用户拍板或已确认口径）

| 决策点 | 结论 | 来源 |
|--------|------|------|
| 执行模型 | **仅服务器本地**：CLI 装服务器上，直接操作本机 docker/nginx/git（child_process shell-out）；ssh2 仅保留隧道 | 用户选定 |
| 构建路线 | B. 分层重写 + 双入口 | 用户选定 |
| Docker 访问 | shell-out 调 docker CLI（不引 dockerode），错误输出直接展示 | 拟定（调研支持） |
| nginx | 内置模板生成**独立 conf 文件**（`sites-available/deploy-cli-<项目>.conf`），`nginx -t` 后 reload；不碰共享 conf | 拟定（用户工作区规则支持） |
| SSL | 委托 acme.sh（优先）/ certbot，不自研 | 拟定（调研支持） |
| 项目描述 | `deploy.yaml`（配置即代码，随项目走）+ `~/.deploy-cli/config.json`（servers/tunnels/项目注册） | 拟定 |
| TUI 框架 | 继续 @vue-tui，组件只吃 ViewModel | 用户指定 vue-tui |
| 隧道/deploy脚本 | 保留，隧道为独立面板，脚本执行并入项目动作 | 拟定（用户默认未反对） |
| 项目发现 | **注册制**：config.json `projects` 存路径，创建向导自动注册，另有 `deploy-cli project add/remove`；不做全局扫描 | builder 评审裁定（作者裁定） |
| update 语义 | v1 = `git-pull \| none` + 自定义钩子；rsync/开发机推送不进内置流水线（deploy-docs.sh 类场景由钩子/脚本承载） | builder 评审裁定（作者裁定） |
| 托管目录 | 无源码项目（image/static）文件放 `~/.deploy-cli/projects/<name>/` | builder 评审裁定（作者裁定） |
| 隧道语义 | CLI 可装在任意机器；docker/nginx/deploy 功能作用于「运行它的机器」本机；隧道保持 v0.1.0「本机→远程」转发语义（开发机装 CLI 仍可用来连库） | 拟定（依据执行模型） |
| 服务器实测 | 实现者直接 SSH 到服务器执行安装与测试（用户任务中已授权「在我的服务器上安装该cli并测试」） | 用户授权（任务给定） |
| nginx 隔离 | **方案 b：换子域名**——文档站与项目站点均为独立 server block conf 文件，文档站迁 `deploy-cli.pyflow.icu`，完全不碰共享 conf；迁移时一次性删除共享 conf 中本项目旧 `/deploy-cli/` location 段（只删自己的段），旧 URL 失效（用户已接受） | 用户选定（builder 评审） |
| ACME 验收 | DNS 有泛解析/可加记录：用 `deploy-cli-test.pyflow.icu` 跑真实签发验收 | 用户选定（builder 评审） |

## 6. 设计

### 6.1 项目模型（三类）

| 类型 | 描述 | 容器来源 |
|------|------|---------|
| `compose` | 有 Dockerfile/compose 的源码项目 | `docker compose build && up -d` |
| `image` | 现成镜像（MySQL/Redis 等） | 向导生成 compose 封装（Dockge 式 docker run→compose 转换） |
| `static` | 静态站点 | nginx `root` 直出（不起容器，或可选 nginx 容器） |

**deploy.yaml 草案**（项目根目录，v1 字段以实现为准）：

```yaml
name: my-app
type: compose                # compose | image | static
composeFile: docker-compose.yml
services: [web]              # 参与部署/状态面板的服务
# image 类型：image/ports/volumes/env
# static 类型：root: ./dist
nginx:
  domain: app.example.com
  upstream: 127.0.0.1:3000   # static 类型省略
  ssl: acme                  # none | acme | custom
deploy:
  update: git-pull           # git-pull | none（其他同步场景走 pre/post 自定义钩子）
  build: docker compose build
  pre: []                    # 自定义命令钩子
  post: []
healthUrl: http://127.0.0.1:3000/health
```

### 6.2 架构（三层）

```
src/
  core/        # 纯 TS，零 TUI 依赖，可单测
    exec.ts      # shell-out 执行器：spawn、流式输出回调、超时、退出码
    docker.ts    # docker CLI 封装：ps/inspect/logs/build/up/down/pull/restart/stats
    nginx.ts     # 模板渲染、conf 写入/删除、nginx -t、reload、acme.sh/certbot
    project.ts   # deploy.yaml 解析/生成、项目注册表扫描
    deploy.ts    # 部署流水线状态机：显式步骤、失败即停、进度事件
    health.ts    # 健康聚合：容器状态 + HTTP 探测 + nginx -t
    tunnel.ts    # ssh2 隧道（沿用 v0.1.0 逻辑重构）
    config.ts    # ~/.deploy-cli/config.json
  cli/         # 非交互子命令（argv 解析，产出纯文本/表格）
  tui/         # vue-tui 层
    components/  # 面板组件，只吃 ViewModel
    composables/ # 只调 core，维护响应式状态
    App.vue
```

### 6.3 CLI 子命令（非交互入口）

```
deploy-cli                 # 进入 TUI（默认）
deploy-cli doctor          # 环境自检：docker/nginx/acme.sh/权限
deploy-cli ps [project]    # 容器列表与状态
deploy-cli logs <service> [-f]
deploy-cli deploy <project> [--yes]
deploy-cli nginx <project> [--remove]
deploy-cli status [project]
```

破坏性操作（down/rm/remove nginx）：TUI 需确认弹窗，CLI 需 `--yes`。

### 6.4 TUI 面板

| 面板 | 内容 | 快捷键（沿用 v0.1.0 风格） |
|------|------|--------------------------|
| Projects | 项目列表、创建向导入口、项目动作（部署/重启/打开目录） | `1` |
| Containers | 容器列表（名称/状态/端口/健康）、日志跟随、重启/停止 | `2` |
| Deploy | 流水线步骤状态 + 实时日志流 | `3` |
| Status | 项目健康聚合（容器/HTTP/nginx/证书） | `4` |
| Tunnels | SSH 隧道（v0.1.0 保留） | `5` |
| Output | 全局日志 | `6` |

创建向导（需求「根据项目、输入创建对应容器」）：选类型 → 填输入（镜像/端口/域名/环境变量）→ 生成 `docker-compose.yml` + `.env` + `deploy.yaml` → `up -d` → 写 nginx conf → 健康检查，全程可回看的步骤流。

### 6.5 部署流水线

```
update(git pull) → pre 钩子 → build → up -d → nginx(生成conf→nginx -t→reload→可选签证书) → health check
```

- 每步显式、失败即停、输出实时进 Deploy 面板（借鉴 Deployer/Coolify 任务日志流）；
- `deploy/` 目录脚本保留为项目自定义动作入口（如 deploy-docs.sh 类）。

### 6.6 nginx 生命周期与安全边界（方案 b：独立 server block，用户选定）

- **抽象粒度**：每个站点 = 一个完整 server block 文件（`sites-available/deploy-cli-<project>.conf`），**不支持/不需要子路径字段**——文档站迁至 `deploy-cli.pyflow.icu`，项目站点各自域名；重复 server_name 不再出现；
- **零接触共享 conf**：正常运行期完全不读写任何既有 conf；仅迁移期一次性删除共享 `schema-platform` conf 中本项目旧 `/deploy-cli/` location 段（只删自己的段，动手前告知影响范围）；
- 文件命名空间：仅 `deploy-cli-*.conf`，只创建/删除自己的文件（含 sites-enabled 软链管理）；
- 每次变更：渲染 → 写临时文件 → `nginx -t` → 原子替换 → `nginx -s reload`；`nginx -t` 失败则回滚不替换；
- 证书：HTTP-01 为主（80 端口可达即签），检测 acme.sh → certbot → 都没有则提示安装；签发/续期完成后 reload；到期续期复用 acme.sh/certbot 自带 cron。

## 7. 交付与验证要求（用户给定的节奏）

1. **发版纪律**：每个实质改动 → semver bump → `npm publish` → 服务器 `npm i -g @nan1010082085/deploy-cli@latest` → 用最新版验证 → 才算完成。
2. **服务器测试协议**（pyflow.icu）：
   - 实现者直接 SSH（`root@pyflow.icu`，同 deploy-docs.sh 方式）执行安装与测试，用户已授权；
   - 测试用专属资源命名 `deploy-cli-test-*`：测试项目/容器/conf，域名为 `deploy-cli-test.pyflow.icu`（泛解析）；
   - **严禁触碰已有项目**（schema-platform、已有容器、已有 conf）；
   - 每轮测试结束清理：`docker rm -f` 测试容器、吊销/删除测试证书、删除测试 conf 并 reload、删除测试产物；
   - ACME 走真实签发验收（用户已确认 DNS 可行）；
   - 验收覆盖六大功能各一条可执行验证路径。
3. **文档同步**：README（安装/快速开始/子命令/deploy.yaml 参考）+ `docs/guide/*`（VitePress）→ 重新实现 `deploy/deploy-docs.sh`：Mac 侧构建 + rsync，服务器侧由 deploy-cli 自身生成 `deploy-cli.pyflow.icu` 的 conf（dogfood，static 项目示例）；上线后执行迁移清理（删除旧共享 conf 中自己的 location）；VitePress 配置加 `srcExclude` 避免把 `superpowers/` 设计稿发进文档站。
4. **npm 包**：沿用 `@nan1010082085/deploy-cli`，bin `deploy-cli`，`files` 仅 dist/bin/README。

## 8. 留给实现者的

- argv 解析用 commander 还是手写（倾向零依赖手写，子命令少）；
- nginx 模板实现（倾向 TS 模板字符串，零依赖）；
- nginx 路径探测（sites-available vs conf.d、发行版差异）；
- acme.sh / certbot 探测顺序与参数；
- vue-tui 具体组件 API 用法与布局细节；
- 测试框架（倾向 vitest，与 vite 工具链一致；core 层单测 + 服务器实测清单）；
- Node 版本下限（倾向 >= 20；以服务器实际 Node 版本为准）；
- scoped 包发布参数（`--access public` 与否，按既有发布方式核对）。

## 9. 里程碑

1. **M1 core**：exec/docker/nginx/project/deploy/health + CLI 子命令 + doctor；发版并服务器实测容器/部署/nginx 链路。
2. **M2 TUI**：六面板 + 创建向导 + 隧道/脚本保留；发版实测。
3. **M3 收尾**：文档站/README 同步、清理测试、终版发版。
