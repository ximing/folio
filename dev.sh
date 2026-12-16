#!/usr/bin/env bash
# Start local dev: build workspace libraries + migrate + API :3026 + worker + web :5197
# Usage:
#   ./dev.sh          前台启动（Ctrl+C 或退出时自动清理全部子进程）
#   ./dev.sh stop     停止残留的 dev 进程
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

PID_FILE="${TMPDIR:-/tmp}/folio-dev.pids"
LOG_DIR="${TMPDIR:-/tmp}/folio-dev-logs"
CHILD_PIDS=()
CLEANED_UP=0

need() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "缺少命令：$1" >&2
    exit 1
  }
}

port_in_use() {
  local port="$1"
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1
  else
    nc -z 127.0.0.1 "$port" >/dev/null 2>&1
  fi
}

healthy() {
  curl --noproxy '*' -fsS -o /dev/null --max-time 2 "$1" 2>/dev/null
}

kill_tree() {
  local pid="$1"
  local sig="${2:-TERM}"
  local children=""
  children="$(pgrep -P "$pid" 2>/dev/null || true)"
  for c in $children; do
    kill_tree "$c" "$sig"
  done
  kill "-$sig" "$pid" 2>/dev/null || true
}

find_dev_pids() {
  pgrep -f \
    "pnpm --filter @folio/(server dev|server worker|web dev)|$ROOT/apps/(server|web).*(tsx|vite)|$ROOT/node_modules/.*tsx.*src/(index|worker)\.ts|$ROOT/node_modules/.*esbuild.*--service" \
    2>/dev/null || true
}

stop_from_pid_file() {
  if [[ -f "$PID_FILE" ]]; then
    while read -r pid; do
      [[ -z "$pid" ]] && continue
      kill_tree "$pid" TERM
    done < "$PID_FILE"
    rm -f "$PID_FILE"
  fi
}

kill_existing() {
  stop_from_pid_file
  local pids=""
  pids="$(find_dev_pids)"
  if [[ -n "$pids" ]]; then
    echo "停止已有 dev 进程：$(echo "$pids" | tr '\n' ' ')"
    # shellcheck disable=SC2086
    kill $pids 2>/dev/null || true
    for _ in $(seq 1 10); do
      pids="$(find_dev_pids)"
      [[ -z "$pids" ]] && break
      sleep 0.5
    done
    if [[ -n "$pids" ]]; then
      # shellcheck disable=SC2086
      kill -9 $pids 2>/dev/null || true
    fi
  fi

  local port listeners=""
  for port in 3026 5197; do
    if port_in_use "$port"; then
      listeners="$(lsof -nP -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null | sort -u || true)"
      if [[ -n "$listeners" ]]; then
        echo "端口 $port 仍被占用，强制结束：$(echo "$listeners" | tr '\n' ' ')"
        # shellcheck disable=SC2086
        kill -9 $listeners 2>/dev/null || true
        sleep 0.5
      fi
    fi
  done
}

cleanup() {
  if [[ "$CLEANED_UP" -eq 1 ]]; then
    return
  fi
  CLEANED_UP=1
  trap - EXIT INT TERM
  if [[ ${#CHILD_PIDS[@]} -gt 0 ]]; then
    echo ""
    echo "正在停止 Folio 本地开发进程…"
    for pid in "${CHILD_PIDS[@]}"; do
      kill_tree "$pid" TERM
    done
    sleep 0.5
    for pid in "${CHILD_PIDS[@]}"; do
      kill_tree "$pid" KILL
    done
  fi
  rm -f "$PID_FILE"
}

if [[ "${1:-}" == "stop" ]]; then
  kill_existing
  echo "已停止 Folio API / worker / Web"
  exit 0
fi

if [[ $# -gt 0 ]]; then
  echo "未知参数：$1（支持 stop）" >&2
  exit 1
fi

need pnpm
need curl

if [[ ! -f apps/server/.env ]]; then
  echo "缺少 apps/server/.env，请先配置数据库、JWT/Cookie 密钥及 S3/存储参数。" >&2
  exit 1
fi

kill_existing

echo "构建共享包…"
pnpm --filter @folio/dto build
pnpm --filter @folio/source-engine build
pnpm --filter @folio/api-client build

echo "执行数据库迁移检查…"
pnpm --filter @folio/server migrate

mkdir -p "$LOG_DIR"
: > "$PID_FILE"

trap cleanup EXIT INT TERM

start_one() {
  local name="$1"
  shift
  echo "启动 ${name}…"
  "$@" >"${LOG_DIR}/${name}.log" 2>&1 &
  local pid=$!
  CHILD_PIDS+=("$pid")
  echo "$pid" >> "$PID_FILE"
}

if port_in_use 3026; then
  echo "端口 3026 已被占用，请先释放该端口。" >&2
  exit 1
fi
if port_in_use 5197; then
  echo "端口 5197 已被占用，请先释放该端口。" >&2
  exit 1
fi

start_one server pnpm --filter @folio/server dev
start_one worker pnpm --filter @folio/server worker
start_one web pnpm --filter @folio/web dev

api_ok=0
web_ok=0
for _ in $(seq 1 60); do
  if healthy http://127.0.0.1:3026/health; then
    api_ok=1
  fi
  if healthy http://127.0.0.1:5197/; then
    web_ok=1
  fi
  if [[ "$api_ok" == 1 && "$web_ok" == 1 ]]; then
    break
  fi
  sleep 1
done

if [[ "$api_ok" != 1 ]]; then
  echo "API 未就绪，请检查日志：$LOG_DIR/server.log" >&2
  tail -n 40 "$LOG_DIR/server.log" 2>/dev/null || true
  exit 1
fi
if [[ "$web_ok" != 1 ]]; then
  echo "Web 未就绪，请检查日志：$LOG_DIR/web.log" >&2
  tail -n 40 "$LOG_DIR/web.log" 2>/dev/null || true
  exit 1
fi

cat <<EOF

Folio 开发环境已就绪
  Web     http://localhost:5197（/api 与 /health 代理到 :3026）
  API     http://localhost:3026/health
  Worker  已启动（轮询同步任务）
  日志    $LOG_DIR
  停止    按 Ctrl+C，或在另一终端执行 $ROOT/dev.sh stop

EOF

wait "${CHILD_PIDS[@]}"
