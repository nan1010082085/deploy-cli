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

## 按键

| 键 | 作用 |
|---|---|
| `j`/`k` | 上下选择 |
| `s` | 启动隧道 |
| `x` | 停止隧道 |
| `a` | 启动全部隧道 |
| `Enter` | 执行部署脚本 |
| `Tab` | 切换面板焦点 |
| `1`/`2`/`3` | 跳转到 Tunnels/Deploy/Output |
| `q` | 退出 |
