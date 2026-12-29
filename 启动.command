#!/bin/bash
cd "$(dirname "$0")" || exit 1

export PATH="/opt/homebrew/bin:/usr/local/bin:/Library/Frameworks/Python.framework/Versions/Current/bin:$PATH"
export PYTHONUTF8=1

PY=""
for c in python3 python; do
  if command -v "$c" >/dev/null 2>&1; then
    if "$c" -c "import sys; raise SystemExit(0 if sys.version_info >= (3,7) else 1)" >/dev/null 2>&1; then
      PY="$(command -v "$c")"
      break
    fi
  fi
done

if [ -z "$PY" ]; then
  echo ""
  echo "  没有检测到可用的 Python 3.7+。"
  echo "  请先安装： https://www.python.org/downloads/macos/"
  echo "  （或者在终端执行：xcode-select --install）"
  echo ""
  read -r -p "按回车键关闭…"
  exit 1
fi

"$PY" "$(dirname "$0")/启动.py"
echo ""
read -r -p "程序已退出，按回车键关闭…"