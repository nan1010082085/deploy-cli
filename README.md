# Deploy CLI

本地 TUI 工具，管理 SSH 隧道和部署脚本。

## 功能

- **SSH 隧道** - 在本地开启端口转发，Chat2DB/DBeaver 等工具直连 `localhost:port`
- **部署脚本** - 自动扫描项目的 `deploy/` 目录，一键执行部署脚本
- **实时日志** - 隧道事件和部署输出实时显示

## 技术栈

- [vue-tui](https://github.com/vuejs-ai/vue-tui) - Vue 3 终端 UI 框架
- [ssh2](https://github.com/mscdex/ssh2) - SSH 客户端
- Vite HMR 开发 + tsdown 生产构建

## 安装

```bash
npm i -g @dongnanyang/deploy-cli
deploy-cli        # 启动交互式 TUI
```

## 快速开始

```bash
npm install
npm run dev      # 开发模式 (HMR)
npm run build    # 生产构建
npm start        # 运行生产构建
```

## 配置

编辑 `~/.deploy-cli/config.json`:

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

## TUI 快捷键

| 面板 | 键 | 作用 |
|---|---|---|
| 全局 | `1`-`6` | 切换面板（Projects/Containers/Deploy/Status/Tunnels/Output） |
| 全局 | `?` | 打开/关闭快捷键帮助 |
| 全局 | `q` | 退出（停全部隧道） |
| Projects | `j`/`k` | 上下选择 |
| Projects | `n` | 新建项目（创建向导） |
| Projects | `d` | 部署选中项目 |
| Projects | `r` | 打开脚本浮层（该项目 `deploy/` 目录） |
| Projects | `f` | 刷新 |
| Containers | `j`/`k` | 上下选择 |
| Containers | `l` | 查看容器日志（跟随） |
| Containers | `r`/`s`/`x` | 重启/停止/删除（确认后执行，删除带 force） |
| Containers | `f` | 刷新 |
| Deploy | — | 只读步骤流（Projects 按 `d` 发起） |
| Status | `f` | 刷新 |
| Tunnels | `j`/`k` | 上下选择 |
| Tunnels | `s`/`a` | 启动选中/全部隧道 |
| Tunnels | `x` | 停止隧道（确认） |
| Output | `g`/`G` | 到顶/底 |
| Output | `↑`/`↓` | 逐行滚动 |
| 脚本浮层 | `Enter`/`p` | 执行（空参/传参，均需 `y` 确认） |
| 脚本浮层 | `f`/`Esc` | 重扫/返回 |
| 创建向导 | `Enter`/`c`/`Esc` | 前进/重检 compose/返回 |
| 确认弹窗 | `y`/`Enter`、`n`/`Esc` | 确认、取消（期间全局键停用） |

> 快捷键表与实现同源（`src/tui/composables/useKeymap.ts`），完整表见 TUI 内 `?` 帮助。
