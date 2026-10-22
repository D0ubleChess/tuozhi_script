#!/usr/bin/env bash
# 取回 PolyForm Strict 1.0.0 官方原文并生成 LICENSE
#
# 为什么用脚本而不是直接内置文本：许可证必须与官方逐字一致，
# 手抄或转录都可能引入改变授权范围的偏差。此脚本会校验下载内容。
#
# 用法：
#   COPYRIGHT_HOLDER="你的名字" bash tools/fetch-license.sh
# 若已设置 git 的 user.name，可省略 COPYRIGHT_HOLDER：
#   bash tools/fetch-license.sh
set -euo pipefail

cd "$(dirname "$0")/.."

URL="https://polyformproject.org/licenses/strict/1.0.0.txt"
OUT="LICENSE"
MARKER="PolyForm Strict License 1.0.0"

HOLDER="${COPYRIGHT_HOLDER:-$(git config user.name 2>/dev/null || true)}"
if [ -z "$HOLDER" ]; then
  cat >&2 <<'EOF'
请指定版权署名，例如：

   COPYRIGHT_HOLDER="Your Name" bash tools/fetch-license.sh

（或先设置 git config user.name）
EOF
  exit 1
fi

if [ -f "${OUT}" ] && ! grep -q "${MARKER}" "${OUT}" 2>/dev/null; then
  echo "LICENSE 已存在且不是 ${MARKER}，为避免覆盖已退出。请先自行处理。" >&2
  exit 1
fi

command -v curl >/dev/null 2>&1 || { echo "需要 curl" >&2; exit 1; }

echo "下载 ${URL} ..."
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

if ! curl -fsSL --max-time 30 "$URL" -o "$TMP"; then
  echo "下载失败。请手动访问 ${URL} 复制全文，保存为 LICENSE，并在首行加版权声明。" >&2
  exit 1
fi

if ! grep -q "${MARKER}" "${TMP}"; then
  echo "下载内容中未找到「${MARKER}」，可能地址已变更，已中止。" >&2
  exit 1
fi

{
  printf 'Copyright (c) %s %s\n\n' "$(date +%Y)" "$HOLDER"
  cat "$TMP"
} > "${OUT}"

echo "已生成 ${OUT}（${MARKER}，版权人：${HOLDER}）"
echo "校验：$(wc -l < "${OUT}" | tr -d ' ') 行"
