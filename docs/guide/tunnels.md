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

- **数据库连接** - Chat2DB/DBeaver 通过隧道连接远程 MySQL/PostgreSQL
- **Redis 管理** - Redis Desktop Manager 连接远程 Redis
- **内部服务** - 访问服务器上仅监听 127.0.0.1 的服务

## 操作

| 按键 | 功能 |
|------|------|
| `s` | 启动选中的隧道 |
| `x` | 停止选中的隧道 |
| `a` | 启动所有隧道 |
| `j`/`k` | 上下选择隧道 |

## 配置示例

```json
{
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

## 连接数据库

1. 启动隧道：在 Tunnels 面板选中 MySQL，按 `s`
2. 状态变为 `●` 表示已连接
3. 在 Chat2DB 中配置：
   - 主机：`localhost`
   - 端口：`3306`
   - 用户名/密码：数据库的用户名密码

## 自动启动

将隧道的 `autoStart` 设为 `true`，CLI 启动时会自动连接该隧道。

## 故障排查

- **端口被占用** - 确保本地端口未被其他程序占用
- **SSH 连接失败** - 检查服务器配置和网络连接
- **权限问题** - 确保私钥文件权限正确（600）
