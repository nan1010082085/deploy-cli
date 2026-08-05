# 快速开始

## 安装

```bash
# 克隆项目
git clone https://github.com/nan1010082085/deploy-cli.git
cd deploy-cli

# 安装依赖
npm install

# 开发模式 (HMR)
npm run dev

# 生产构建
npm run build

# 运行
npm start
```

## 首次运行

运行 `npm start` 后，程序会自动创建配置文件：

```
~/.deploy-cli/config.json
```

## 界面预览

```
 Deploy CLI                             2 servers · 3 projects · [n]ew [r]escan
┌──────────────────────────────┐ ┌─────────────────────────────────────────────┐
│                              │ │ Output                                      │
│ Tunnels                      │ │ 09:40:39   Deploy CLI 已启动                │
│ ○ MySQL :3306 ->             │ │ 09:40:39   配置: 2 服务器, 2 隧道, 3 项目   │
│         127.0.0.1:3306       │ │ 09:40:39  按 [n] 添加配置, [r] 重新扫描,    │
│ ○ Redis :6379 ->             │ │           [p] 传参执行                      │
│         127.0.0.1:6379       │ │ 09:40:39   扫描完成: 3 个项目, 14 个脚本    │
│                              │ │                                             │
│ [s]tart [x]stop [a]ll        │ │                                             │
│                              │ │                                             │
└──────────────────────────────┘ │                                             │
                                 │                                             │
┌──────────────────────────────┐ │                                             │
│                              │ │                                             │
│ Deploy                       │ │                                             │
│ ▸ schema-platform/deploy.sh  │ │                                             │
│   portal/deploy.sh           │ │                                             │
│                              │ │                                             │
└──────────────────────────────┘ └─────────────────────────────────────────────┘
 0 tunnels running │ focus: tunnels │ [Tab] switch [n]ew [r]escan [q] quit
```

## 基本操作

1. **添加配置** - 按 `n` 键打开配置面板
2. **启动隧道** - 在 Tunnels 面板选中隧道，按 `s`
3. **执行部署** - 在 Deploy 面板选中脚本，按 `Enter`
4. **切换面板** - 按 `Tab` 或数字键 `1`/`2`/`3`
5. **退出** - 按 `q` 或 `Esc`
