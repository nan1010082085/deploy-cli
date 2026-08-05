# 配置说明

配置文件位置：`~/.deploy-cli/config.json`

## 配置结构

```json
{
  "servers": [],
  "tunnels": [],
  "projects": []
}
```

## 服务器 (servers)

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
  ]
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| name | string | ✅ | 服务器名称，用于引用 |
| host | string | ✅ | 主机地址 |
| port | number | ❌ | SSH 端口，默认 22 |
| username | string | ❌ | 用户名，默认 root |
| privateKey | string | ❌ | 私钥路径，支持 `~` |
| password | string | ❌ | 密码（与 privateKey 二选一） |

## 隧道 (tunnels)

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
    }
  ]
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| name | string | ✅ | 隧道名称 |
| server | string | ✅ | 服务器名称（引用 servers[].name） |
| localPort | number | ✅ | 本地端口 |
| remoteHost | string | ❌ | 远程主机，默认 127.0.0.1 |
| remotePort | number | ✅ | 远程端口 |
| autoStart | boolean | ❌ | 启动时自动连接，默认 false |

## 项目 (projects)

```json
{
  "projects": [
    {
      "name": "my-app",
      "path": "~/work/my-app",
      "deployDir": "deploy",
      "server": "prod-web"
    }
  ]
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| name | string | ✅ | 项目名称 |
| path | string | ✅ | 本地项目路径，支持 `~` |
| deployDir | string | ❌ | 部署脚本目录，默认 "deploy" |
| server | string | ❌ | 关联服务器（信息展示用） |

## TUI 内配置

按 `n` 键打开配置面板，可交互式添加服务器、隧道、项目。

配置变更后自动保存到 `~/.deploy-cli/config.json`。
