#!/usr/bin/env bash
# 一键准备本地 OCR 环境：建 venv → 装依赖 → 自检
# 用法：bash tools/setup-ocr.sh
set -euo pipefail

cd "$(dirname "$0")/.."
VENV=".venv"

say() { printf '\033[1;34m[setup]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[setup]\033[0m %s\n' "$*" >&2; exit 1; }

# 1. 找 Python（3.9+）
PY=""
for c in python3.12 python3.11 python3.10 python3.9 python3 python; do
  if command -v "$c" >/dev/null 2>&1; then
    if "$c" -c 'import sys; sys.exit(0 if sys.version_info >= (3,9) else 1)' 2>/dev/null; then
      PY="$c"; break
    fi
  fi
done
[ -n "$PY" ] || die "找不到 Python 3.9+。请先安装 Python：https://www.python.org/downloads/"
say "使用 $($PY --version 2>&1)"

# 2. 建 venv
if [ ! -d "$VENV" ]; then
  say "创建虚拟环境 $VENV ..."
  "$PY" -m venv "$VENV" || die "创建 venv 失败（Debian/Ubuntu 可能需要：sudo apt install python3-venv）"
else
  say "复用已有虚拟环境 $VENV"
fi

# 3. 装依赖
say "安装依赖（约 350 MB；opencv/onnxruntime 是 ddddocr 的传递依赖，无法裁剪）..."
"$VENV/bin/python" -m pip install --upgrade pip --quiet
"$VENV/bin/python" -m pip install -r requirements.txt --quiet

# 4. 自检
say "自检 ..."
"$VENV/bin/python" - <<'PY'
import sys
try:
    import ddddocr
except Exception as e:
    sys.exit('  ✗ ddddocr 导入失败: %s' % e)
print('  ✓ ddddocr', getattr(ddddocr, '__version__', 'ok'))
PY

cat <<'EOF'

──────────────────────────────────────────────
 环境就绪。启动服务：

   bash tools/start-ocr.sh

 然后在脚本面板 ⚙ →「验证码识别」里：
   识别方式 = 本地优先 → 回落大模型
   本地 OCR 地址 = http://127.0.0.1:8000/ocr

 面板会显示本地服务状态（绿点=已连接）。
──────────────────────────────────────────────
EOF
