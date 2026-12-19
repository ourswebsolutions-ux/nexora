#!/usr/bin/env bash
# NEXORA on this computer (local mode). Runs only while the computer is on and awake.
#   infra/scripts/local.sh start | stop | status | logs | backup
# The first start creates infra/docker/.env.local with new random secrets (readable by you only).
# Keep a copy of NEXORA_MASTER_KEY from that file somewhere safe: without it, saved keys in a backup
# can't be read.
TARGET=local
source "$(dirname "$0")/lib.sh"
port="$( [ -f "$ENV_FILE" ] && env_value NEXORA_LOCAL_PORT || true)"; port="${port:-4000}"
rand() { head -c "$1" /dev/urandom | base64 | tr -d '\n'; }
hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }

case "${1:-}" in
  start)
    if [ ! -f "$ENV_FILE" ]; then
      umask 077
      cat > "$ENV_FILE" <<ENV
# Local mode settings, created $(date -u +%Y-%m-%d). Keep this file private and NEXORA_MASTER_KEY backed up.
MYSQL_ROOT_PASSWORD=$(hex 24)
MYSQL_PASSWORD=$(hex 24)
NEXORA_MASTER_KEY=$(rand 32)
INTERNAL_TOKEN=$(hex 32)
NEXORA_LOCAL_PORT=4000
BACKUP_TIME=12:00
ENV
      say "Created $ENV_FILE with new secrets."
    fi
    require_env MYSQL_ROOT_PASSWORD MYSQL_PASSWORD NEXORA_MASTER_KEY INTERNAL_TOKEN
    compose up -d --build
    wait_healthy api 300 || { compose logs --tail 50 migrate api; die "NEXORA didn't start. See the messages above."; }
    say "NEXORA runs at http://127.0.0.1:$port (this computer only). It stops when the computer sleeps or shuts down."
    ;;
  stop)
    compose stop
    say "Stopped. Your data stays; start again with: infra/scripts/local.sh start"
    ;;
  status)
    compose ps
    curl -fsS --max-time 5 "http://127.0.0.1:$port/api/v1/health" >/dev/null 2>&1 && say "NEXORA answers at http://127.0.0.1:$port" || say "NEXORA doesn't answer at http://127.0.0.1:$port"
    ;;
  logs) compose logs --tail 100 -f "${@:2}" ;;
  backup) backup_now manual ;;
  *) echo "usage: $0 start | stop | status | logs [service] | backup" >&2; exit 1 ;;
esac
