# Deploy CLI

部署 CLI：Docker/nginx/项目部署的终端 TUI 与 CLI。

以 `deploy.yaml` 为项目声明，一条命令跑完部署流水线（git pull → 钩子 → 构建 → 容器 → nginx → 健康检查），配套六面板终端 TUI 管项目/容器/隧道/日志。

## 功能

- **部署流水线**：`update(git pull) → pre 钩子 → build → up → nginx → health → post 钩子`，失败即停，逐步输出
- **nginx 站点托管**：按 `deploy.yaml` 生成 `deploy-cli-<slug>.conf` 并启用，`nginx -t` 校验失败自动回滚；支持 acme.sh / certbot 签发 HTTPS 证书
- **项目类型**：`compose`（现有 Compose 项目）/ `image`（现成镜像，自动生成 docker-compose.yml）/ `static`（nginx root 静态站）
- **六面板 TUI**：Projects / Containers / Deploy / Status / Tunnels / Output，创建向导一键建托管项目
- **容器管理**：列容器、跟随日志、重启/停止/删除（确认闸后执行）
- **SSH 隧道**：本地端口转发（等同 `ssh -L`），Chat2DB/DBeaver 等工具直连 `localhost:port`，`autoStart` 自动连接，退出自动清理
- **部署脚本**：扫描项目 `deploy/` 目录下 `*.sh`，脚本浮层空参/传参执行（确认后运行）
- **环境自检**：`deploy-cli doctor` 检查 Node/Docker/nginx/证书工具/目录权限

## 安装

```bash
npm i -g @dongnanyang/deploy-cli
deploy-cli --version
```

要求 Node.js >= 20；Docker 与 nginx 按需（`deploy-cli doctor` 可自检，证书工具 acme.sh / certbot 缺失仅警告）。

## 快速开始

```bash
# 1. 环境自检
deploy-cli doctor

# 2. 准备项目：在项目根目录写 deploy.yaml（参考下文「deploy.yaml 参考」）
#    或启动 TUI 后按 n 用创建向导一键建托管项目

# 3. 注册项目（读取 <path>/deploy.yaml 进注册表）
deploy-cli project add ~/my-app

# 4. 部署（流水线逐步输出）
deploy-cli deploy my-app

# 5. 启动交互式 TUI（六面板）
deploy-cli
```

## CLI 子命令

| 命令 | 用途 | 示例 |
|------|------|------|
| `deploy-cli` | 启动交互式 TUI（`tui` / `--tui-next` 同义） | `deploy-cli` |
| `deploy-cli doctor` | 环境自检（无参数） | `deploy-cli doctor` |
| `deploy-cli ps [--all] [--project <项目名>]` | 列出容器（`--all` 含已停止） | `deploy-cli ps --project my-app` |
| `deploy-cli logs <容器名> [--tail <行数>] [--follow]` | 查看容器日志 | `deploy-cli logs my-app --tail 50` |
| `deploy-cli project <list\|add\|remove>` | 项目注册表管理 | `deploy-cli project add ~/my-app` |
| `deploy-cli nginx <apply\|remove\|list>` | 站点配置管理 | `deploy-cli nginx apply my-app` |
| `deploy-cli deploy <project> [--yes] [--no-nginx]` | 执行部署流水线 | `deploy-cli deploy my-app --yes` |
| `deploy-cli status [project]` | 项目健康状态聚合 | `deploy-cli status` |
| `deploy-cli --version` / `-V` | 输出版本号 | `deploy-cli --version` |

各子命令 `-h` / `--help` 输出用法与示例（`doctor` 除外，直接执行自检）。

### 退出码

| 码 | 语义 |
|----|------|
| `0` | 命令成功（含 `--help`、`--version`；`status` 表已输出即 0，健康与否看表内 FAIL/✗ 行；`doctor` 无失败项即 0，警告不影响） |
| `1` | 命令失败（未知命令/参数、项目未注册、配置损坏、部署失败、`doctor` 存在失败项等） |

### 常用命令说明

- **`deploy <project>`**：非交互环境（无 TTY）必须加 `--yes` 显式确认；`--no-nginx` 跳过 nginx 步骤。`deploy` 不支持 `--no-ssl`（nginx 步按 `deploy.yaml` 的 `nginx.ssl` 执行），HTTP-only 请用 `deploy-cli nginx apply <project> --no-ssl`
- **`nginx apply <project> [--no-ssl]`**：写入 `deploy-cli-<slug>.conf` 并启用（`nginx -t` 校验 + reload，失败自动回滚）；`--no-ssl` 强制 HTTP
- **`ps --project <项目名>`**：按注册表项目过滤容器（deploy-cli 归属 label + `deploy.yaml` 的 `services` 口径，精确名回退）
- **`status`**：输出 `NAME / CONTAINERS / HTTP / NGINX` 四列（NAME 为行标 + CONTAINERS/HTTP/NGINX 三列聚合：运行中/总数容器、healthUrl 探测、站点 conf 在位）

## deploy.yaml 参考

项目根目录的声明文件，`project add` / 部署 / nginx / 状态均以此为准。`name` 兼作 nginx 站点 slug（仅小写字母、数字与连字符，字母数字开头）。

### 全字段

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `name` | string | ✅ | 项目名，同时用作 nginx 站点 slug（`^[a-z0-9][a-z0-9-]*$`） |
| `type` | string | ✅ | `compose` \| `image` \| `static` |
| `composeFile` | string | ❌ | compose 型 Compose 文件名，默认 `docker-compose.yml` |
| `services` | string[] | ❌ | 参与部署/状态/容器过滤的服务名（如 `[web]`）；缺省=全部。服务名不能为空、不得带首尾空白 |
| `image` | string | image 型 ✅ | 镜像名（如 `nginx:alpine`） |
| `ports` | string[] | ❌ | 端口映射（image 型），如 `["127.0.0.1:18080:80"]` |
| `volumes` | string[] | ❌ | 卷映射（image 型），如 `["./data:/data"]` |
| `env` | object | ❌ | 环境变量（image 型），写入生成 compose 的 `environment` |
| `root` | string | static 型 ✅ | 站点根目录（绝对路径，nginx root 直出） |
| `nginx.domain` | string | 配 nginx 时 ✅ | 域名（`server_name`） |
| `nginx.upstream` | string | compose/image 配 nginx 时 ✅ | 代理目标 `host:port`（如 `127.0.0.1:3000`）；static 型用 `root`，不填 upstream |
| `nginx.ssl` | string | 配 nginx 时 ✅ | `none` \| `acme` \| `custom`（`custom` 为保留值，当前不支持——请用 `acme` 或 `none`） |
| `deploy.update` | string | ❌ | `git-pull` \| `none`；不设=不自动更新 |
| `deploy.build` | string | ❌ | 自定义构建命令（`bash -c` 执行）；static 型忽略并提示 |
| `deploy.pre` | string[] | ❌ | 构建前钩子命令列表（逐条 `bash -c`） |
| `deploy.post` | string[] | ❌ | 上线后钩子（health 步之后执行） |
| `healthUrl` | string | ❌ | 健康探测 URL（HTTP 2xx=通过） |

### 示例

compose 型（现有 Compose 项目）：

```yaml
name: my-app
type: compose
composeFile: docker-compose.yml   # 可省略（默认值）
services: [web]                    # 可省略（=全部）
nginx:
  domain: app.example.com
  upstream: 127.0.0.1:3000
  ssl: acme
deploy:
  update: git-pull
  build: npm run build
  pre: ["cp .env.production .env"]
  post: ["echo deployed"]
healthUrl: http://127.0.0.1:3000/health
```

image 型（现成镜像，自动生成 docker-compose.yml）：

```yaml
name: my-tool
type: image
image: nginx:alpine
ports: ["127.0.0.1:18080:80"]
volumes: ["./data:/data"]
env:
  FOO: bar
nginx:
  domain: tool.example.com
  upstream: 127.0.0.1:18080
  ssl: none
```

static 型（静态站）：

```yaml
name: my-site
type: static
root: /var/www/site
nginx:
  domain: site.example.com
  ssl: acme
```

### 部署流水线

`deploy` 按序执行，失败即停：`update(git pull) → pre 钩子 → build → up → nginx → health → post 钩子`。

- `update`：仅 `deploy.update: git-pull` 时执行（不设/`none` 跳过）
- `build`：compose 型默认 `docker compose build`，有 `deploy.build` 则用自定义命令；image 型仅自定义 build 有意义；static 型跳过（`deploy.build` 被忽略并提示，改用 `deploy.pre`）
- `up`：`docker compose up -d`；image 型每次部署从 `deploy.yaml` 重新生成 `docker-compose.yml`（带 `# generated by deploy-cli — do not edit` 标记头，既有非生成文件拒绝覆盖）
- `nginx`：按 `deploy.yaml` 的 `nginx` 段下发站点配置（`--no-nginx` 跳过）
- `health`：`healthUrl` HTTP 探测 + 非 static 型校验有运行中容器（按 `services` 口径）
- `post`：上线后钩子，`health` 之后执行

## TUI 快捷键

```bash
deploy-cli        # 启动 TUI（tui / --tui-next 同义）
```

| 面板 | 键 | 作用 |
|------|----|------|
| 全局 | `1`-`6` | 切换面板（Projects/Containers/Deploy/Status/Tunnels/Output） |
| 全局 | `?` | 打开/关闭快捷键帮助 |
| 全局 | `q` | 退出（停全部隧道；部署/脚本在途时弹确认） |
| Projects | `j`/`k` | 上下选择 |
| Projects | `n` | 新建项目（创建向导） |
| Projects | `d` | 部署选中项目（切到 Deploy 面板看步骤流） |
| Projects | `r` | 打开脚本浮层（该项目 `deploy/` 目录） |
| Projects | `f` | 刷新 |
| Containers | `j`/`k` | 上下选择 |
| Containers | `l` | 查看容器日志（跟随，输出进 Output） |
| Containers | `r`/`s`/`x` | 重启/停止/删除（均需确认；删除带 force） |
| Containers | `f` | 刷新 |
| Deploy | — | 只读步骤流（Projects 按 `d` 发起） |
| Status | `f` | 刷新 |
| Tunnels | `j`/`k` | 上下选择 |
| Tunnels | `s`/`a` | 启动选中/全部隧道（直执行） |
| Tunnels | `x` | 停止隧道（确认后执行） |
| Output | `g`/`G` | 到顶/底 |
| Output | `↑`/`↓` | 逐行滚动 |
| 脚本浮层 | `Enter`/`p` | 执行（空参/传参，均需 `y` 确认） |
| 脚本浮层 | `f`/`Esc` | 重扫/返回 |
| 创建向导 | `j`/`k`/`Tab` | 移动（输入即编辑） |
| 创建向导 | `Enter`/`c`/`Esc` | 前进/重检 compose/返回 |
| 确认弹窗 | `y`/`Enter`、`n`/`Esc` | 确认、取消（期间 `1`-`6`/`q`/`?` 停用） |

> 快捷键表与实现同源（`src/tui/composables/useKeymap.ts`），TUI 内按 `?` 看内置帮助。

## 托管目录

TUI 创建向导（Projects 按 `n`）在托管目录内一键建项目，适合 image / static 等无源码项目：

- 位置：`~/.deploy-cli/projects/<name>/`，`name` 与 nginx 站点 slug 同形状（`^[a-z0-9][a-z0-9-]*$`）
- 落盘：生成 `deploy.yaml` 并自动注册进 `config.json`（建好即可 `project list` / `deploy`）
- **image 型**：额外生成 `docker-compose.yml`（带 `# generated by deploy-cli — do not edit` 标记头 + 归属 label）；每次部署以 `deploy.yaml` 为准重新生成
- **compose 型**：compose 文件归用户自备——向导在完成前检查 `docker-compose.yml` 就位（`c` 键重检），缺文件不放行
- **覆盖护栏**：目录内已有 `deploy.yaml` 一律拒绝覆盖；已有无标记头的 `docker-compose.yml` 拒绝覆盖（防绑架项目文件）；文件绝不写当前目录

已有源码项目用 `deploy-cli project add <path>` 注册即可，不必放托管目录。

## 配置文件

注册表与隧道/服务器配置在 `~/.deploy-cli/config.json`：

```json
{
  "servers": [
    {
      "name": "prod",
      "host": "example.com",
      "port": 22,
      "username": "ubuntu",
      "privateKey": "~/.ssh/id_rsa"
    }
  ],
  "tunnels": [
    {
      "name": "MySQL",
      "server": "prod",
      "localPort": 3306,
      "remoteHost": "127.0.0.1",
      "remotePort": 3306,
      "autoStart": false
    }
  ],
  "projects": [
    {
      "name": "my-app",
      "path": "~/work/my-app",
      "deployDir": "deploy",
      "server": "prod"
    }
  ]
}
```

- **servers / tunnels 的编辑路径就是 `config.json`**（TUI 内无配置编辑面板——旧 ConfigPanel 已退役）。改完保存即生效：隧道操作时自动重读配置，TUI 切到 Tunnels 面板即见新增隧道
- **projects** 由 `deploy-cli project add / remove` 或 TUI 创建向导维护（手工编辑亦可）；`deployDir` 可省略（默认 `deploy`）
- 首次读取配置时自动创建默认配置（空注册表）

## TUI 入口

| 入口 | 行为 |
|------|------|
| `deploy-cli`（无参） | 启动 TUI（默认） |
| `deploy-cli tui` | 同上 |
| `deploy-cli --tui-next` | 兼容别名，与缺省/`tui` 同义（1.0.0 定稿：保留为兼容入口，历史脚本不受影响；新用法直接 `deploy-cli`） |
| 其余 argv | 走 CLI 子命令；拼错/废弃开关报「未知命令」退出 1，不误进 TUI |

## 文档站

完整文档站（本 README 的展开版）：`http://deploy-cli.pyflow.icu/`，源文件在 `docs/`（VitePress）。

> **SSL 待补**：文档站（`deploy-cli.pyflow.icu`）与测试域（`deploy-cli-test.pyflow.icu`）的 HTTPS/ACME 签发待 DNS 就绪后补验。前置 DNS A 记录（DNSPod，均指向服务器 `101.42.90.95`）：
>
> - `deploy-cli.pyflow.icu` → `101.42.90.95`
> - `deploy-cli-test.pyflow.icu` → `101.42.90.95`
>
> DNS 就绪后补验 checklist：真实签发 / 证书实存断言（ECDSA `_ecc` 路径）/ 续期钩子 / 清理 / `doctor` acme 口径复核（见 M3 计划 Task 4）。当前文档站仅 HTTP（`nginx.ssl: none`）。

## 开发

```bash
npm install
npm run dev          # 开发模式 (HMR)
npm run build        # 生产构建（tsdown）
npm test             # vitest 全套
npm run typecheck    # tsc --noEmit
npm run docs:dev     # 文档站开发
npm run docs:build   # 文档站构建
```

技术栈：[vue-tui](https://github.com/vuejs-ai/vue-tui)（Vue 3 终端 UI）+ [ssh2](https://github.com/mscdex/ssh2) + Vite HMR 开发 / tsdown 生产构建。
