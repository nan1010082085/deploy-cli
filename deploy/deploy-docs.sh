#!/bin/bash
# Deploy CLI 文档站部署脚本（路径模式：挂在 portal 路径 pyflow.icu/deploy-cli/，继承 portal 证书）
# 用法: ./deploy/deploy-docs.sh
# 流程: Mac 构建 VitePress（base=/deploy-cli/）→ rsync 到服务器 → 写自有命名空间 include →
#       共享 conf +1 行 include（护栏）→ 清理子域名残留 → 验证
#
# nginx 管理边界（红线，违反即任务失败）:
#   - 自有命名空间文件 /etc/nginx/includes/deploy-cli.conf 整份由本脚本管理（cmp 幂等写入）
#   - 共享 conf /etc/nginx/sites-available/pyflow 只允许加一行
#     `include /etc/nginx/includes/deploy-cli.conf;`（幂等：已存在跳过；动手前备份 /tmp，
#     改动后 diff 证据必须仅 +1 行；nginx -t 失败还原备份并报错，不 reload）
#   - 其余零触碰：sites-available/salary-flow、conf.d/antibot.conf、includes/ 其余文件
#     脚本前后 sha256 校验逐字节一致，不一致即还原+报错
#
# 幂等（可重复执行）:
#   - conf 恒一份由本脚本管理：内容不变不重写（cmp 判定），内容变更原子覆盖（目标目录内 mktemp + mv，同文件系统 rename）
#   - 共享 conf include 行已存在 → 跳过写入（不重复加行、不 reload）
#   - 子域名残留（conf / 项目注册 / deploy.yaml）已清 → 各自跳过
# 失败输出: 任一步失败打印该步 stderr 摘要（末 20 行）后退出；失败即停可重跑收敛；回退见下
# 回退: 服务器执行
#   sed -i '\|include /etc/nginx/includes/deploy-cli.conf;|d' /etc/nginx/sites-available/pyflow
#   rm -f /etc/nginx/includes/deploy-cli.conf && nginx -t && nginx -s reload
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

SERVER="root@pyflow.icu"
PROJECT_NAME="deploy-cli-docs"
REMOTE_DIR="/home/ubuntu/deploy-cli-docs"
REMOTE_DIST="$REMOTE_DIR/dist"
PATH_BASE="/deploy-cli/"
SHARED_CONF="/etc/nginx/sites-available/pyflow"
INCLUDES_FILE="/etc/nginx/includes/deploy-cli.conf"
INCLUDE_LINE='    include /etc/nginx/includes/deploy-cli.conf;'
INCLUDE_ANCHOR='include /etc/nginx/includes/fde-learning.conf;'
LEGACY_CONF="/etc/nginx/conf.d/deploy-cli-deploy-cli-docs.conf"
DOCS_URL="https://pyflow.icu/deploy-cli/"
LOCAL_DIST="$PROJECT_ROOT/docs/.vitepress/dist"

# ── 工具 ──────────────────────────────────────────────────────────
fail() {
  echo "✗ $*" >&2
  exit 1
}

# run <步骤名> <命令...>：stdout 直通；stderr 捕获，失败时打印 stderr 摘要（末 20 行）并退出
run() {
  local desc="$1"
  shift
  local err code
  err="$(mktemp)"
  if "$@" 2>"$err"; then
    rm -f "$err"
    return 0
  else
    code=$?
    echo "✗ ${desc} 失败（exit ${code}）" >&2
    echo "── stderr 摘要（末 20 行）──" >&2
    tail -n 20 "$err" >&2
    rm -f "$err"
    exit "$code"
  fi
}

# run_remote <步骤名>：stdin 作为远程 bash 脚本执行（环境变量经 ssh 传递），失败同样给 stderr 摘要
run_remote() {
  local desc="$1"
  local err code
  err="$(mktemp)"
  if ssh "$SERVER" \
    "PROJECT_NAME='$PROJECT_NAME' REMOTE_DIR='$REMOTE_DIR' REMOTE_DIST='$REMOTE_DIST' PATH_BASE='$PATH_BASE' SHARED_CONF='$SHARED_CONF' INCLUDES_FILE='$INCLUDES_FILE' INCLUDE_ANCHOR='$INCLUDE_ANCHOR' LEGACY_CONF='$LEGACY_CONF' bash -s" \
    2>"$err"; then
    rm -f "$err"
    return 0
  else
    code=$?
    echo "✗ ${desc} 失败（exit ${code}）" >&2
    echo "── stderr 摘要（末 20 行）──" >&2
    tail -n 20 "$err" >&2
    rm -f "$err"
    exit "$code"
  fi
}

# ── 1. 构建 ──────────────────────────────────────────────────────
echo "=== 1. 构建 VitePress 文档（base=${PATH_BASE}） ==="
cd "$PROJECT_ROOT"
run "npm run docs:build" npm run docs:build
[ -s "$LOCAL_DIST/index.html" ] || fail "构建产物缺失: $LOCAL_DIST/index.html"

# ── 2. 服务器预检 ─────────────────────────────────────────────────
echo
echo "=== 2. 服务器预检 ==="
run "ssh 连接 ${SERVER}" ssh -o ConnectTimeout=10 "$SERVER" true
run_remote "deploy-cli 预检" <<'REMOTE'
set -euo pipefail
command -v deploy-cli >/dev/null 2>&1 || {
  echo "服务器缺少 deploy-cli，请先安装: sudo npm install -g @dongnanyang/deploy-cli" >&2
  exit 1
}
echo "[预检] deploy-cli $(deploy-cli --version)（$(command -v deploy-cli)）"
REMOTE

# ── 3. 同步构建产物 ───────────────────────────────────────────────
echo
echo "=== 3. 同步构建产物到 ${SERVER}:${REMOTE_DIST} ==="
run "创建远端目录" ssh "$SERVER" "mkdir -p '$REMOTE_DIST'"
run "rsync 同步" rsync -az --delete "$LOCAL_DIST/" "$SERVER:$REMOTE_DIST/"

# ── 4. 服务器侧：include 文件 + 共享 conf 一行 include（护栏）+ 子域名残留清理 ──
echo
echo "=== 4. 服务器侧应用 nginx 配置（路径模式） ==="
run_remote "服务器侧部署" <<'REMOTE'
set -euo pipefail

GUARD_DIR="$(mktemp -d /tmp/deploy-cli-guard-XXXXXXXX)"
cleanup_guard() { rm -rf "$GUARD_DIR"; }
trap cleanup_guard EXIT

# —— 护栏基线：受保护文件（salary-flow / antibot.conf / 其余 includes）前后 sha256 必须一致 ——
snapshot_protected() {
  { sha256sum /etc/nginx/sites-available/salary-flow /etc/nginx/conf.d/antibot.conf \
      /etc/nginx/includes/*.conf 2>/dev/null || true; } \
    | grep -v 'includes/deploy-cli\.conf$' | sort -k2
}
snapshot_protected > "$GUARD_DIR/protected.before"

# —— 自有命名空间 include 文件：内容不变不重写（cmp 判定）；内容变更原子覆盖 ——
# 临时文件建在目标目录内（同文件系统 rename 原子），消跨文件系统 mv 的非原子截断窗口
tmp="$(mktemp "$(dirname "$INCLUDES_FILE")/.deploy-cli.conf.XXXXXX")"
cat > "$tmp" <<CONF
# ==================== Deploy CLI ====================

location ${PATH_BASE} {
    alias ${REMOTE_DIST}/;
    try_files \$uri \$uri/ ${PATH_BASE}index.html;
}
CONF
conf_changed=0
if [ -f "$INCLUDES_FILE" ] && cmp -s "$tmp" "$INCLUDES_FILE"; then
  echo "[include] ${INCLUDES_FILE} 内容无变化，跳过写入"
  rm -f "$tmp"
else
  cp "$INCLUDES_FILE" "$GUARD_DIR/includes-deploy-cli.conf.bak" 2>/dev/null || true
  mv "$tmp" "$INCLUDES_FILE"
  conf_changed=1
  echo "[include] 已写入 ${INCLUDES_FILE}"
fi

# —— 共享 conf：只加一行 include（幂等跳过；备份→改→diff 仅 +1 行→不满足即还原）——
if grep -qF "include /etc/nginx/includes/deploy-cli.conf;" "$SHARED_CONF"; then
  echo "[共享 conf] include 行已存在，跳过写入（不重复加行）"
else
  grep -qF "$INCLUDE_ANCHOR" "$SHARED_CONF" || {
    echo "共享 conf 缺少插入锚点（${INCLUDE_ANCHOR}）；为避免误插，未做任何修改" >&2
    exit 1
  }
  cp "$SHARED_CONF" "$GUARD_DIR/pyflow.bak"
  # 目标目录内 mktemp + mv（同文件系统 rename 原子）；mktemp 落 600，恢复 conf 原 644 位
  tmp_shared="$(mktemp "$(dirname "$SHARED_CONF")/.pyflow.XXXXXX")"
  awk -v anchor="$INCLUDE_ANCHOR" -v line="    include /etc/nginx/includes/deploy-cli.conf;" \
    '{print} index($0, anchor) && !done {print line; done=1}' \
    "$SHARED_CONF" > "$tmp_shared"
  chmod 644 "$tmp_shared"
  mv "$tmp_shared" "$SHARED_CONF"

  added="$(diff "$GUARD_DIR/pyflow.bak" "$SHARED_CONF" | grep -c '^>' || true)"
  removed="$(diff "$GUARD_DIR/pyflow.bak" "$SHARED_CONF" | grep -c '^<' || true)"
  if [ "$added" != "1" ] || [ "$removed" != "0" ] \
    || [ "$(grep -cF 'include /etc/nginx/includes/deploy-cli.conf;' "$SHARED_CONF")" != "1" ]; then
    echo "GUARD 失败：共享 conf 改动不是「仅 +1 行 include」（added=${added} removed=${removed}），还原备份" >&2
    cp "$GUARD_DIR/pyflow.bak" "$SHARED_CONF"
    exit 1
  fi
  conf_changed=1
  echo "[共享 conf] 已加 1 行 include（GUARD 通过：仅 +1 行）："
  diff "$GUARD_DIR/pyflow.bak" "$SHARED_CONF" || true
fi

# —— 护栏复核：受保护文件必须逐字节一致 ——
snapshot_protected > "$GUARD_DIR/protected.after"
if ! cmp -s "$GUARD_DIR/protected.before" "$GUARD_DIR/protected.after"; then
  echo "GUARD 失败：受保护文件（salary-flow / antibot.conf / 其余 includes）发生预期外变化，还原并退出" >&2
  diff "$GUARD_DIR/protected.before" "$GUARD_DIR/protected.after" || true
  [ -f "$GUARD_DIR/pyflow.bak" ] && cp "$GUARD_DIR/pyflow.bak" "$SHARED_CONF"
  [ -f "$GUARD_DIR/includes-deploy-cli.conf.bak" ] && cp "$GUARD_DIR/includes-deploy-cli.conf.bak" "$INCLUDES_FILE"
  exit 1
fi
echo "[GUARD] 受保护文件前后 sha256 一致（salary-flow / antibot.conf / 其余 includes 零触碰）"

# —— nginx -t + reload（仅改动时）；-t 失败还原备份并报错，不 reload ——
if [ "$conf_changed" = "1" ]; then
  if nginx -t; then
    nginx -s reload
    echo "[nginx] 配置已生效（nginx -t 通过 + reload）"
  else
    echo "nginx -t 失败，还原备份，不 reload" >&2
    [ -f "$GUARD_DIR/pyflow.bak" ] && cp "$GUARD_DIR/pyflow.bak" "$SHARED_CONF"
    [ -f "$GUARD_DIR/includes-deploy-cli.conf.bak" ] && cp "$GUARD_DIR/includes-deploy-cli.conf.bak" "$INCLUDES_FILE"
    exit 1
  fi
else
  echo "[nginx] 配置无改动，跳过 reload"
fi

# —— 子域名死残留清理（无 DNS；自有命名空间，幂等）——
if [ -f "$LEGACY_CONF" ]; then
  deploy-cli nginx remove "$PROJECT_NAME"
  echo "[清理] 已删除子域名 server block（deploy-cli nginx remove ${PROJECT_NAME}）"
else
  echo "[清理] 子域名 conf 不存在，跳过 nginx remove"
fi
if deploy-cli project list | awk -F'\t' -v n="$PROJECT_NAME" '$1==n {found=1} END {exit !found}'; then
  deploy-cli project remove "$PROJECT_NAME"
  echo "[清理] 已注销项目注册（deploy-cli project remove ${PROJECT_NAME}）"
else
  echo "[清理] 项目未注册，跳过 project remove"
fi
if [ -f "$REMOTE_DIR/deploy.yaml" ]; then
  rm -f "$REMOTE_DIR/deploy.yaml"
  echo "[清理] 已删除 dogfood 残留 $REMOTE_DIR/deploy.yaml（路径模式不依赖 deploy.yaml）"
else
  echo "[清理] deploy.yaml 不存在，跳过"
fi
REMOTE

# ── 5. 验证 ──────────────────────────────────────────────────────
echo
echo "=== 5. 验证 ==="
run_remote "回环验证" <<'REMOTE'
set -euo pipefail
# HTTP 80 全站 301→HTTPS 为 portal 既有语义（文档站继承），断言重定向目标为 https 路径
loc80="$(curl -s -o /dev/null -w '%{redirect_url}' -H "Host: pyflow.icu" "http://127.0.0.1${PATH_BASE}")"
code80="$(curl -s -o /dev/null -w '%{http_code}' -H "Host: pyflow.icu" "http://127.0.0.1${PATH_BASE}")"
echo "[回环] Host: pyflow.icu http://127.0.0.1${PATH_BASE} -> ${code80}（${loc80}）"
[ "$code80" = "301" ] || { echo "HTTP 入口语义异常: 期望 301，实际 ${code80}" >&2; exit 1; }
case "$loc80" in
  "https://pyflow.icu${PATH_BASE}"*) : ;;
  *) echo "HTTP 重定向目标异常: ${loc80}" >&2; exit 1 ;;
esac
# 回环 443（--resolve 127.0.0.1）：真实服务路径，严格 TLS 验书；遍历远端 dist 全部页面（各页 200）
pages="$(find "$REMOTE_DIST" -name '*.html' | sort)"
[ -n "$pages" ] || { echo "远端无页面文件: $REMOTE_DIST" >&2; exit 1; }
for f in $pages; do
  rel="${f#"$REMOTE_DIST"/}"
  case "$rel" in
    index.html) path="${PATH_BASE}" ;;
    */index.html) path="${PATH_BASE}${rel%index.html}" ;;
    *) path="${PATH_BASE}${rel}" ;;
  esac
  code="$(curl -s -o /dev/null -w '%{http_code}' --resolve pyflow.icu:443:127.0.0.1 "https://pyflow.icu${path}")"
  echo "[回环] https://pyflow.icu${path} -> ${code}"
  [ "$code" = "200" ] || { echo "回环验证失败: ${path} 返回 ${code}" >&2; exit 1; }
done
# base 防回退锚：资源必须挂 /deploy-cli/assets/，不得回到域名根 /assets/
html="$(curl -s --resolve pyflow.icu:443:127.0.0.1 "https://pyflow.icu${PATH_BASE}")"
if printf '%s' "$html" | grep -q 'href="/deploy-cli/assets/'; then
  echo "[回环] 资源前缀 href=\"/deploy-cli/assets/…\"（base=/deploy-cli/ 正确）"
else
  echo "文档站资源前缀异常（期望 href=\"/deploy-cli/assets/…\"，base 可能仍为 /）" >&2
  exit 1
fi
REMOTE

# 外链验证：DNS 解析才验 200；未解析挂起等 DNS（不阻塞收口）
resolved="$(dig +short pyflow.icu A | grep -E '^[0-9]+(\.[0-9]+){3}$' | head -n 1 || true)"
if [ -n "$resolved" ]; then
  code="$(curl -s -o /dev/null -w '%{http_code}' "$DOCS_URL")"
  echo "[外链] ${DOCS_URL} -> ${code}"
  [ "$code" = "200" ] || fail "外链验证失败: ${DOCS_URL} 返回 ${code}"
else
  echo "⚠ DNS 未解析：pyflow.icu 外链验证挂起；回环验证已过，不阻塞收口"
fi

echo
echo "✓ 文档站部署完成: ${DOCS_URL}"
echo "  站点 conf: ${INCLUDES_FILE}（deploy-cli 自有命名空间）+ ${SHARED_CONF} 一行 include"
