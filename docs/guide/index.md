# 快速开始

Deploy CLI 是部署 CLI：Docker/nginx/项目部署的终端 TUI 与 CLI。以 `deploy.yaml` 为项目声明，一条命令跑完部署流水线，配套六面板终端 TUI 管项目/容器/隧道/日志。

## 安装

```bash
npm i -g @dongnanyang/deploy-cli
deploy-cli --version
```

要求 Node.js >= 20；Docker 与 nginx 按需（`deploy-cli doctor` 可自检，证书工具 acme.sh / certbot 缺失仅警告）。

## 首次运行

```bash
# 环境自检：Node.js / docker / nginx / 站点目录权限 / 证书工具
deploy-cli doctor
```

首次读取配置（启动 TUI 或执行需要注册表的命令）会自动创建默认配置 `~/.deploy-cli/config.json`（空注册表）。

## 快速上手

```bash
# 1. 准备项目：项目根目录写 deploy.yaml（见「配置说明」的 deploy.yaml 参考）
#    或启动 TUI 后按 n 用创建向导一键建托管项目

# 2. 注册项目
deploy-cli project add ~/my-app

# 3. 部署（流水线逐步输出）
deploy-cli deploy my-app

# 4. 启动交互式 TUI
deploy-cli
```

## TUI 界面

`deploy-cli`（无参）启动六面板 TUI：

```
 Deploy CLI                        1 Projects · 2 Containers · 3 Deploy · 4 Status · 5 Tunnels · 6 Output
╭──────────────────────────────────────────────────────────────────────────────────────────────────────╮
│ 1. Projects 项目                                                                                     │
│   NAME              PATH                          TYPE     ERROR                                     │
│ > my-app            /home/ubuntu/work/my-app      compose                                              │
│   my-tool           ~/.deploy-cli/projects/my-…   image                                                │
╰──────────────────────────────────────────────────────────────────────────────────────────────────────╯
 1 Projects│ f 刷新
```

- 数字键 `1`-`6` 切换面板，`?` 打开快捷键帮助，`q` 退出（自动停全部隧道）
- Projects 按 `n` 打开创建向导、`d` 部署、`r` 打开脚本浮层
- 完整键位见 [快捷键](./shortcuts.md)

## CLI 命令总览

| 命令 | 用途 | 详见 |
|------|------|------|
| `deploy-cli` / `tui` / `--tui-next` | 启动交互式 TUI（三者同义） | [快捷键](./shortcuts.md) |
| `deploy-cli doctor` | 环境自检（无参数） | 本页「首次运行」 |
| `deploy-cli ps [--all] [--project <项目名>]` | 列出容器 | [部署](./deploy.md) |
| `deploy-cli logs <容器名> [--tail <行数>] [--follow]` | 查看容器日志 | [部署](./deploy.md) |
| `deploy-cli project <list\|add\|remove>` | 项目注册表管理 | [配置说明](./config.md) |
| `deploy-cli nginx <apply\|remove\|list>` | 站点配置管理 | [部署](./deploy.md) |
| `deploy-cli deploy <project> [--yes] [--no-nginx]` | 执行部署流水线 | [部署](./deploy.md) |
| `deploy-cli status [project]` | 项目健康状态聚合 | [部署](./deploy.md) |
| `deploy-cli --version` / `-V` | 输出版本号 | — |

各子命令 `-h` / `--help` 输出用法与示例（`doctor` 除外，直接执行自检）。

命令成功（exit 0）但 stderr 有输出时（如 `nginx -t` 的提示行），stderr 末几行会以警告级回放，不静默吞掉。

### TUI 入口

| 入口 | 行为 |
|------|------|
| `deploy-cli`（无参） | 启动 TUI（默认） |
| `deploy-cli tui` | 同上 |
| `deploy-cli --tui-next` | 兼容别名，与缺省/`tui` 同义（1.0.0 定稿：保留为兼容入口，历史脚本不受影响；新用法直接 `deploy-cli`） |
| 其余 argv | 走 CLI 子命令；拼错/废弃开关报「未知命令」退出 1，不误进 TUI |

## 退出码

| 码 | 语义 |
|----|------|
| `0` | 命令成功（含 `--help`、`--version`；`status` 表已输出即 0，健康与否看表内 FAIL/✗ 行；`doctor` 无失败项即 0，警告不影响） |
| `1` | 命令失败（未知命令/参数、项目未注册、配置损坏、部署失败、`doctor` 存在失败项等） |
