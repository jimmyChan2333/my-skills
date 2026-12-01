#!/usr/bin/env bash
# ── Linux / macOS 入口（与 pda.cmd 等价）─────────────────────────
# 用法：bash pda.sh <subcommand> [options...]
#   或：chmod +x pda.sh && ./pda.sh <subcommand> [options...]
# Node 解析顺序：① 包内内置（按平台匹配）→ ② 环境 PATH 中的 node
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
SKILL_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
CLI="$SCRIPT_DIR/src/cli.js"

OS="$(uname -s)"        # Linux / Darwin
ARCH="$(uname -m)"      # x86_64 / aarch64 ...
echo "[pda] platform: $OS $ARCH" >&2

NODE_EXE=""
# ⓪ 环境变量强制指定（优先级最高）
if [ -n "${PSA_NODE:-}" ] && [ -x "$PSA_NODE" ]; then
  NODE_EXE="$PSA_NODE"
  echo "[pda] 使用 PSA_NODE 指定的 Node：$NODE_EXE" >&2
fi
# ① 平台匹配的内置 Node（随包分发时放入以下位置之一）
if [ -z "$NODE_EXE" ]; then
for cand in \
  "$SKILL_DIR/runtime/node-$OS-$ARCH/bin/node" \
  "$SKILL_DIR/runtime/node-linux/bin/node" \
  "$SKILL_DIR/runtime/node-linux-$ARCH/node" \
  "$SKILL_DIR/runtime/node/bin/node"; do
  if [ -x "$cand" ] && [ "${cand##*.}" != "exe" ]; then
    NODE_EXE="$cand"
    break
  fi
done
fi

# ② 环境 node
if [ -z "$NODE_EXE" ]; then
  if command -v node >/dev/null 2>&1; then
    NODE_EXE="$(command -v node)"
    echo "[pda] 未找到内置 Node，使用环境 Node：$NODE_EXE" >&2
  else
    echo "[pda] 未找到内置 Node，且环境中无 node 命令。" >&2
    echo "请安装 Node.js 18+，或将 Linux 版 node 放入 runtime/node-linux/bin/node" >&2
    exit 1
  fi
fi

# ③ Node 版本告警（>=18 仅告警不阻断）
"$NODE_EXE" -e 'var m=Number(process.versions.node.split(".")[0]);if(m<18)console.error("[pda] WARN: Node "+process.versions.node+" < 18.19, engine may fail")' || true

# ④ node_modules：缺任一依赖时自动安装（install-deps.mjs 内网自动降级默认开启；
#    关闭设 PSA_DISABLE_VERSION_FALLBACK=1；镜像源用 PSA_REGISTRY 指定）
NEED_INSTALL=0
for pkg in commander exceljs jszip; do
  [ -d "$SCRIPT_DIR/node_modules/$pkg" ] || NEED_INSTALL=1
done
if [ "$NEED_INSTALL" = "1" ]; then
  echo "[pda] node_modules 不完整，正在安装依赖..." >&2
  "$NODE_EXE" "$SCRIPT_DIR/install-deps.mjs" || {
    echo "[pda] 错误：依赖安装失败，请查看上方输出。" >&2
    exit 1
  }
fi

if [ $# -eq 0 ]; then
  echo "Usage: bash pda.sh <subcommand> [options...]"
  echo "Example: pda.sh audit --input PATH/file.docx --profile P"
  echo "Example: pda.sh report --cache-dir PATH/cache"
  exit 1
fi

exec "$NODE_EXE" "$CLI" "$@"
