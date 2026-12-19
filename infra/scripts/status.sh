#!/usr/bin/env bash
# What runs, whether it is healthy, and the last backup. Settings → System in NEXORA shows the same.
#   infra/scripts/status.sh             TARGET=local infra/scripts/status.sh
source "$(dirname "$0")/lib.sh"
compose ps
if [ "$TARGET" = vps ] && [ -f "$ENV_FILE" ]; then
  url="https://$(env_value NEXORA_DOMAIN)/api/v1/health"
else
  port="$( [ -f "$ENV_FILE" ] && env_value NEXORA_LOCAL_PORT || true)"
  url="http://127.0.0.1:${port:-4000}/api/v1/health"
fi
if curl -fsS --max-time 10 "$url" >/dev/null 2>&1; then say "Answers: $url"; else say "Doesn't answer: $url"; fi
bdir="$( [ -f "$ENV_FILE" ] && env_value BACKUP_DIR || true)"
[ -z "$bdir" ] && { [ "$TARGET" = vps ] && bdir=/var/backups/nexora || bdir="$DOCKER_DIR/backups"; }
last="$(ls -1t "$bdir"/daily/nexora-*.sql.gz "$bdir"/daily/nexora-*.sql.gz.age 2>/dev/null | head -n 1 || true)"
[ -n "$last" ] && say "Last backup: $(basename "$last")" || say "No backup found in $bdir/daily"
