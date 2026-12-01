#!/usr/bin/env bash
# ============================================================
# msa.sh - engine launcher (Linux / macOS), equal to msa.cmd
# Usage: bash msa.sh <subcommand> [options...]
#        or: chmod +x msa.sh && ./msa.sh <subcommand> [options...]
# Flow: detect OS -> bundled Node (per platform) -> system Node
#       -> node_modules check (auto npm install) -> run CLI
# ============================================================
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PKG_DIR="$(cd "$SCRIPT_DIR/.." && pwd)" # 包根（rules/ layout/ runtime/ 所在）
CLI="$SCRIPT_DIR/src/cli.js"
RUNTIME_DIR="$PKG_DIR/runtime"

# ---- 1) Detect OS ----
OS_UNAME="$(uname -s 2>/dev/null || echo unknown)"
case "$OS_UNAME" in
  Linux)  OS_NAME="linux" ;;
  Darwin) OS_NAME="mac" ;;
  *)      OS_NAME="unknown" ;;
esac

# ---- 2) Node: MSA_NODE env > bundled (per platform) > system PATH ----
NODE_BIN=""
if [ -n "${MSA_NODE:-}" ] && [ -x "${MSA_NODE}" ]; then
  NODE_BIN="$MSA_NODE"
else
  CANDIDATES=()
  case "$OS_NAME" in
    linux) CANDIDATES=("$RUNTIME_DIR/node-linux/bin/node" "$RUNTIME_DIR/node/bin/node") ;;
    mac)   CANDIDATES=("$RUNTIME_DIR/node-mac/bin/node" "$RUNTIME_DIR/node/bin/node") ;;
    *)     CANDIDATES=("$RUNTIME_DIR/node-linux/bin/node" "$RUNTIME_DIR/node-mac/bin/node" "$RUNTIME_DIR/node/bin/node") ;;
  esac
  for cand in "${CANDIDATES[@]}"; do
    if [ -x "$cand" ]; then NODE_BIN="$cand"; break; fi
  done
fi

if [ -z "$NODE_BIN" ]; then
  if command -v node >/dev/null 2>&1; then
    NODE_BIN="$(command -v node)"
    echo "[msa] 内置 Node（$OS_NAME）缺失，已回退系统 Node：$NODE_BIN"
  else
    echo "[msa] 错误：未找到内置 Node，且系统 PATH 中没有 node。" >&2
    echo "  - Linux/macOS：把 Node 18+ 发行版解压到 runtime/node-linux/ 或 runtime/node-mac/（bin/node）" >&2
    echo "  - 或安装系统 Node >= 18.19 后重试" >&2
    echo "  - 或用环境变量指定：MSA_NODE=/path/to/node bash msa.sh ..." >&2
    exit 1
  fi
fi

# ---- 3) Version check (>= 18, warn only) ----
NODE_MAJOR="$("$NODE_BIN" -e 'process.stdout.write(String(Number(process.versions.node.split(".")[0])))' 2>/dev/null || echo 0)"
if [ "${NODE_MAJOR:-0}" -lt 18 ] 2>/dev/null; then
  echo "[msa] 警告：Node $("$NODE_BIN" -v 2>/dev/null) 低于要求 18.19，引擎可能出错" >&2
fi

# ---- 4) node_modules: install if any dependency missing ----
NEED_INSTALL=0
for pkg in commander exceljs jszip; do
  [ -d "$SCRIPT_DIR/node_modules/$pkg" ] || NEED_INSTALL=1
done

if [ "$NEED_INSTALL" = "1" ]; then
  echo "[msa] node_modules 不完整，正在安装依赖..."
  # install-deps.mjs 自带兜底：安装失败时查镜像可用版本，改写 package.json 后重试
  "$NODE_BIN" "$SCRIPT_DIR/install-deps.mjs" || {
    echo "[msa] 错误：依赖安装失败，请查看上方输出。" >&2
    exit 1
  }
fi

# ---- 5) Run CLI ----
if [ "$#" -eq 0 ]; then
  echo "Usage: bash msa.sh <subcommand> [options...]"
  echo "Example: bash msa.sh audit --input PATH/file.docx"
  echo "Example: bash msa.sh report --cache-dir PATH/cache"
  exit 1
fi
exec "$NODE_BIN" "$CLI" "$@"
