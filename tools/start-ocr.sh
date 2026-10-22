#!/usr/bin/env bash
# 启动本地 OCR 服务（自动使用 tools/setup-ocr.sh 建好的 .venv）
# 用法：bash tools/start-ocr.sh [端口]
#   TZH_OCR_TOKEN=xxx bash tools/start-ocr.sh     # 同时开启本地鉴权
set -euo pipefail

cd "$(dirname "$0")/.."
PORT="${1:-8000}"

if [ -x ".venv/bin/python" ]; then
  PY=".venv/bin/python"
elif command -v python3 >/dev/null 2>&1 && python3 -c 'import ddddocr' 2>/dev/null; then
  PY="python3"
else
  cat >&2 <<'EOF'
未找到可用的 OCR 环境。先执行一次：

   bash tools/setup-ocr.sh
EOF
  exit 1
fi

if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "端口 $PORT 已被占用（本地 OCR 可能已经在跑）：" >&2
  echo "  http://127.0.0.1:$PORT/health" >&2
  exit 1
fi

echo "启动本地 OCR：http://127.0.0.1:$PORT/ocr"
echo "保持此终端开启；Ctrl+C 停止。"
exec "$PY" tools/ocr-server.py "$PORT"
