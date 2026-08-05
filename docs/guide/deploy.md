# 部署脚本

## 工作原理

Deploy CLI 自动扫描项目配置的 `deployDir` 目录下的所有 `.sh` 文件，显示在 Deploy 面板中。

```
~/work/my-app/deploy/
├── deploy.sh      ← 自动发现
├── pack.sh        ← 自动发现
├── setup-env.sh   ← 自动发现
└── common.sh      ← 自动发现
```

## 操作

| 按键 | 功能 |
|------|------|
| `Enter` | 执行选中的脚本 |
| `p` | 传参执行（如 `--target editor`） |
| `j`/`k` | 上下选择脚本 |
| `r` | 重新扫描脚本列表 |

## 配置项目

```json
{
  "projects": [
    {
      "name": "schema-platform",
      "path": "~/work/schema-platform",
      "deployDir": "deploy",
      "server": "prod-web"
    }
  ]
}
```

## 传参执行

按 `p` 键后输入参数，参数会传递给 `bash script.sh [args]`：

```
执行: schema-platform/deploy.sh
参数: --target editor --with-nginx_
```

等同于：

```bash
cd ~/work/schema-platform/deploy
bash deploy.sh --target editor --with-nginx
```

## 脚本要求

- 文件扩展名必须是 `.sh`
- 脚本需要有执行权限（`chmod +x script.sh`）
- 脚本的工作目录（cwd）是 `deployDir` 目录

## 执行状态

- `✓` - 上次执行成功
- `✗` - 上次执行失败
- `running...` - 正在执行

## 输出日志

脚本的 stdout 和 stderr 会实时显示在右侧 Output 面板中。
