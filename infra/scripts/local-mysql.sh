#!/usr/bin/env bash
# Starts and stops the development MySQL installed in your home folder (no Docker, no sudo).
#
#   npm run db:start      npm run db:stop      npm run db:status
#
# It lives in ~/.local/share/nexora/mysql (change with NEXORA_MYSQL_HOME): server/ is the MySQL 8.4
# program, data/ is the data, my.cnf the settings. It only listens on 127.0.0.1. This script never
# creates or deletes data, and only ever stops the server started from that folder.
set -euo pipefail

HOME_DIR="${NEXORA_MYSQL_HOME:-$HOME/.local/share/nexora/mysql}"
CNF="$HOME_DIR/my.cnf"
MYSQLD="$HOME_DIR/server/bin/mysqld"
PID_FILE="$HOME_DIR/run/mysqld.pid"
LOG="$HOME_DIR/run/mysqld.log"

if [ ! -x "$MYSQLD" ] || [ ! -f "$CNF" ] || [ ! -d "$HOME_DIR/data/mysql" ]; then
  echo "No development MySQL in $HOME_DIR. Use Docker instead (npm run db:up), or see docs/OPERATIONS.md section 2." >&2
  exit 1
fi
PORT="$(sed -n 's/^port=//p' "$CNF")"

# Prints the pid when our own server is running. A stale pid file may name an unrelated program.
running_pid() {
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null)" || return 1
  [ -n "$pid" ] && [ "$(readlink "/proc/$pid/exe" 2>/dev/null)" = "$(readlink -f "$MYSQLD")" ] && echo "$pid"
}

port_open() { (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; }

case "${1:-}" in
  start)
    if pid="$(running_pid)"; then echo "Already running on 127.0.0.1:$PORT (pid $pid)."; exit 0; fi
    if port_open; then echo "Port $PORT is used by another program. Nothing was started." >&2; exit 1; fi
    # --daemonize returns once the server accepts connections, or fails with a non-zero code.
    if ! "$MYSQLD" --defaults-file="$CNF" --daemonize; then
      echo "MySQL did not start. Last lines of $LOG:" >&2
      tail -n 15 "$LOG" >&2 || true
      exit 1
    fi
    echo "MySQL is running on 127.0.0.1:$PORT (pid $(running_pid))."
    ;;
  stop)
    if ! pid="$(running_pid)"; then echo "Not running."; exit 0; fi
    kill -TERM "$pid" # a normal, clean MySQL shutdown
    for _ in $(seq 1 120); do
      running_pid >/dev/null || { echo "Stopped."; exit 0; }
      sleep 0.5
    done
    echo "MySQL is still shutting down (pid $pid). See $LOG." >&2
    exit 1
    ;;
  status)
    if pid="$(running_pid)"; then echo "Running on 127.0.0.1:$PORT (pid $pid)."; else echo "Not running. Start it with: npm run db:start"; exit 1; fi
    ;;
  *)
    echo "Usage: $0 start|stop|status" >&2
    exit 2
    ;;
esac
