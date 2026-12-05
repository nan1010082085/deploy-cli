# SSH 隧道

## 工作原理

SSH 隧道通过 SSH 连接在本地创建端口转发，等同于：

```bash
ssh -L localPort:remoteHost:remotePort user@server
```

数据流：

```
你的电脑 (Chat2DB) → localhost:3306 → SSH 隧道 → 服务器 → 127.0.0.1:3306 (数据库)
```

## 使用场景

- **数据库连接**：Chat2DB/DBeaver 通过隧道连接远程 MySQL/PostgreSQL
- **Redis 管理**：Redis Desktop Manager 连接远程 Redis
- **内部服务**：访问服务器上仅监听 127.0.0.1 的服务

## 配置

隧道在 `~/.deploy-cli/config.json` 的 `servers` + `tunnels` 中声明：

```json
{
  "servers": [
    {
      "name": "prod-web",
      "host": "example.com",
      "port": 22,
      "username": "ubuntu",
      "privateKey": "~/.ssh/id_rsa"
    }
  ],
  "tunnels": [
    {
      "name": "MySQL",
      "server": "prod-web",
      "localPort": 3306,
      "remoteHost": "127.0.0.1",
      "remotePort": 3306,
      "autoStart": false
    },
    {
      "name": "Redis",
      "server": "prod-web",
      "localPort": 6379,
      "remoteHost": "127.0.0.1",
      "remotePort": 6379,
      "autoStart": true
    }
  ]
}
```

字段说明见 [配置说明](./config.md)。**编辑路径就是 `config.json` 文件本身**（TUI 内无配置编辑面板）；保存即生效，切到 Tunnels 面板即见新增隧道。

## TUI 操作

TUI 面板 5（Tunnels）管理隧道：

```
╭──────────────────────────────────────────────╮
│ 5. Tunnels 隧道                              │
│   NAME        LOCAL      REMOTE     STATUS   │
│ > MySQL       :3306   →  127.0.0.1:3306  ○   │
│   Redis       :6379   →  127.0.0.1:6379  ●   │
╰──────────────────────────────────────────────╯
```

| 按键 | 功能 |
|------|------|
| `j`/`k` | 上下选择隧道 |
| `s` | 启动选中的隧道（直执行） |
| `x` | 停止选中的隧道（**确认后执行**——会中断在用连接） |
| `a` | 启动全部隧道（直执行） |

状态符号：`●` 已连接 / `○` 未连接 / `✗` 错误（行内可见错误原因）。

## 自动启动与退出清理

- **autoStart**：隧道的 `autoStart: true` 时，TUI 启动即自动连接（单个失败记错误日志后继续，不阻断其余）
- **退出清理**：按 `q` 退出 TUI 时自动停全部隧道（在途部署/脚本会先弹确认）；隧道配置在会话内可改——操作时自动重读配置

## 连接数据库

1. 启动隧道：在 Tunnels 面板选中 MySQL，按 `s`，状态变为 `●` 即已连接
2. 在 Chat2DB 中配置：主机 `localhost`、端口 `3306`、用户名/密码为数据库凭据

## 故障排查

- **端口被占用**：确保本地端口未被其他程序占用
- **SSH 连接失败**：检查 `servers` 配置（host/port/用户名）与网络；私钥路径支持 `~` 展开
- **连接超时**：SSH 握手 10s 超时、整体 12s 超时，超时记错误行并断开（不留悬挂连接）
- **权限问题**：确保私钥文件权限正确（600）
