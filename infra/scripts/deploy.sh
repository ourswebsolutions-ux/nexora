#!/usr/bin/env bash
# First installation and every update of NEXORA on a VPS. Run from the repository on the server:
#   infra/scripts/deploy.sh
# 1. checks the settings  2. builds the new images  3. backs up the current data (when there is any)
# 4. applies database migrations (never resets data)  5. restarts api and worker, and the rest when
#    changed  6. waits until everything is healthy and the public address answers.
# Data is never deleted: volumes stay, and `down -v` is never used.
TARGET=vps
source "$(dirname "$0")/lib.sh"
require_env NEXORA_DOMAIN MYSQL_ROOT_PASSWORD MYSQL_PASSWORD NEXORA_MASTER_KEY INTERNAL_TOKEN
domain="$(env_value NEXORA_DOMAIN)"
[ "$domain" != nexora.example.com ] || die "Set NEXORA_DOMAIN in $ENV_FILE to your own domain."
[ "$(env_value NEXORA_MASTER_KEY | wc -c)" -ge 41 ] || die "NEXORA_MASTER_KEY must be base64 of 32 random bytes (openssl rand -base64 32)."

say "1/5 Checking the domain"
if command -v getent >/dev/null && ! getent hosts "$domain" >/dev/null; then
  die "$domain doesn't resolve yet. Point its DNS A (and AAAA) record at this server, wait a few minutes, then run this again."
fi

version="$(git -C "$DOCKER_DIR/../.." describe --tags --always --dirty 2>/dev/null || date -u +%Y%m%d%H%M)"
say "2/5 Building version $version"
for image in nexora-server nexora-web nexora-backup; do
  docker image inspect "$image:latest" >/dev/null 2>&1 && docker tag "$image:latest" "$image:previous"
done
compose build --pull

say "3/5 Backing up the current data"
if [ -n "$(compose ps -q mysql 2>/dev/null)" ]; then
  compose up -d mysql
  wait_healthy mysql 180 || die "MySQL didn't become healthy. Nothing was changed. See: ${DC[*]} -p $PROJECT logs mysql"
  backup_now predeploy || die "The backup before the update failed, so nothing was changed. See the message above."
else
  echo "First installation: nothing to back up yet."
fi

say "4/5 Starting (migrations run first; the api waits for them)"
compose up -d --remove-orphans
say "5/5 Waiting until everything is healthy"
wait_healthy api 240 || { compose logs --tail 50 migrate api; die "The api didn't become healthy. The data backup from step 3 is in the backup folder; see docs/DEPLOYMENT.md \"If an update fails\"."; }
wait_healthy worker 240 || say "The worker isn't healthy yet. Check in a few minutes: infra/scripts/status.sh"
for i in $(seq 1 20); do
  if curl -fsS --max-time 10 "https://$domain/api/v1/health" >/dev/null 2>&1; then
    say "NEXORA $version is running at https://$domain"
    exit 0
  fi
  sleep 6
done
die "Everything runs, but https://$domain doesn't answer yet. Caddy may still be getting the certificate: check ports 80/443 and see ${DC[*]} -p $PROJECT logs caddy"
