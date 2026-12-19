# Shared by the NEXORA operator scripts. Sourced, not run.
#   TARGET=vps  → infra/docker/compose.yml       with infra/docker/.env        (project "nexora")
#   TARGET=local → infra/docker/compose.local.yml with infra/docker/.env.local (project "nexora-local")
set -euo pipefail
DOCKER_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../docker" && pwd)"
TARGET="${TARGET:-vps}"
if [ "$TARGET" = local ]; then
  COMPOSE_FILE_="$DOCKER_DIR/compose.local.yml" ENV_FILE="$DOCKER_DIR/.env.local" PROJECT=nexora-local
else
  COMPOSE_FILE_="$DOCKER_DIR/compose.yml" ENV_FILE="$DOCKER_DIR/.env" PROJECT=nexora
fi
# A second, separate instance (e.g. a test run): NEXORA_ENV_FILE=/path/test.env NEXORA_PROJECT=nexora-test
ENV_FILE="${NEXORA_ENV_FILE:-$ENV_FILE}" PROJECT="${NEXORA_PROJECT:-$PROJECT}"

say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

docker info >/dev/null 2>&1 || die "Docker isn't running, or this user may not use it. Start Docker, or run this script with sudo."
if docker compose version >/dev/null 2>&1; then DC=(docker compose); elif command -v docker-compose >/dev/null; then DC=(docker-compose); else die "Docker Compose is not installed."; fi
compose() { "${DC[@]}" -p "$PROJECT" -f "$COMPOSE_FILE_" --env-file "$ENV_FILE" "$@"; }

# Reads one value from the env file without running it as shell code.
env_value() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1; }

require_env() {
  [ -f "$ENV_FILE" ] || die "$ENV_FILE is missing. Copy .env.example and fill it in (docs/DEPLOYMENT.md)."
  if [ "$(stat -c %a "$ENV_FILE" 2>/dev/null || stat -f %Lp "$ENV_FILE")" != 600 ]; then
    chmod 600 "$ENV_FILE" && say "Made $ENV_FILE readable by its owner only."
  fi
  local missing=() k
  for k in "$@"; do [ -n "$(env_value "$k")" ] || missing+=("$k"); done
  [ ${#missing[@]} -eq 0 ] || die "Fill in ${missing[*]} in $ENV_FILE."
}

# Waits until a service reports healthy (or, for one-off services, has finished).
wait_healthy() {
  local service="$1" limit="${2:-180}" waited=0 id state
  while [ "$waited" -lt "$limit" ]; do
    id="$(compose ps -q "$service" 2>/dev/null || true)"
    state="$( [ -n "$id" ] && docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo starting)"
    [ "$state" = healthy ] && return 0
    [ "$state" = unhealthy ] && return 1
    sleep 3; waited=$((waited + 3))
  done
  return 1
}

# A backup through the backup container; fails loudly when it can't be made.
backup_now() {
  local label="${1:-}"
  if [ -n "$(compose ps -q backup 2>/dev/null)" ] && [ "$(docker inspect -f '{{.State.Running}}' "$(compose ps -q backup)")" = true ]; then
    compose exec -T -e BACKUP_LABEL="$label" backup nexora-backup
  else
    compose run --rm --no-deps -e BACKUP_LABEL="$label" backup nexora-backup
  fi
}
