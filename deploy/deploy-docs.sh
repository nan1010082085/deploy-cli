#!/bin/bash
# Deploy CLI 文档部署脚本
# 用法: ./deploy/deploy-docs.sh
# 流程: 本地构建 VitePress -> rsync 到服务器 -> 添加 nginx location -> 重载 -> 验证
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
SERVER="root@pyflow.icu"
REMOTE_DIR="/home/ubuntu/deploy-cli"
NGINX_CONF="/etc/nginx/sites-available/schema-platform"

echo "=== 1. 构建 VitePress 文档 ==="
cd "$PROJECT_ROOT/docs"
npx vitepress build

echo
echo "=== 2. 同步到服务器 $REMOTE_DIR ==="
ssh "$SERVER" "mkdir -p $REMOTE_DIR"
rsync -az --delete \
  "$PROJECT_ROOT/docs/.vitepress/dist/" \
  "$SERVER:$REMOTE_DIR/"

echo
echo "=== 3. 检查 nginx 配置 ==="
ssh "$SERVER" bash -s <<REMOTE
set -euo pipefail

# 检查是否已有 deploy-cli location
if grep -q 'location /deploy-cli/' "$NGINX_CONF"; then
  echo 'deploy-cli location 已存在，跳过 nginx 编辑'
else
  echo '添加 deploy-cli location...'
  # 在最后一个 } 之前插入 location 块
  sed -i '/^}$/i\\
    location /deploy-cli/ {\\
        alias /home/ubuntu/deploy-cli/;\\
        try_files \$uri \$uri/ /deploy-cli/index.html;\\
    }' "$NGINX_CONF"
  echo '已添加 deploy-cli location'
fi

echo '=== 4. 校验 nginx 配置 ==='
nginx -t

echo '=== 5. 重载 nginx ==='
nginx -s reload
REMOTE

echo
echo "=== 6. 验证 ==="
code=$(curl -sk -o /dev/null -w "%{http_code}" "https://pyflow.icu/deploy-cli/")
echo "https://pyflow.icu/deploy-cli/ -> $code"
if [ "$code" = "200" ]; then
  echo "✓ 部署成功"
else
  echo "⚠ 返回码非 200，请检查" >&2
  exit 1
fi
