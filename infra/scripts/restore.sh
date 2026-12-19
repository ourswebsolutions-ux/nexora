#!/usr/bin/env bash
# Restores a backup: both databases and the media, REPLACING the current data.
#   infra/scripts/restore.sh 20261215T031500Z          (the stamp in the backup file names)
#   TARGET=local infra/scripts/restore.sh <stamp>
# Steps: asks for confirmation → backs up the current data first ("prerestore") → stops api and
# worker → restores → starts them again (migrations newer than the backup are applied on start).
# The backup must come from the same NEXORA_MASTER_KEY, or saved API keys can't be read.
# Encrypted backups (.age): AGE_IDENTITY=/path/to/nexora-backup.key infra/scripts/restore.sh <stamp>
source "$(dirname "$0")/lib.sh"
stamp="${1:?usage: restore.sh <stamp>, e.g. 20261215T031500Z}"
require_env MYSQL_ROOT_PASSWORD
age_args=()
if [ -n "${AGE_IDENTITY:-}" ]; then
  [ -r "$AGE_IDENTITY" ] || die "Can't read the age key file $AGE_IDENTITY."
  age_args=(-v "$(cd "$(dirname "$AGE_IDENTITY")" && pwd)/$(basename "$AGE_IDENTITY"):/run/nexora-age-key:ro" -e AGE_IDENTITY_FILE=/run/nexora-age-key)
fi
read -r -p "This REPLACES all current NEXORA data with the backup $stamp. Type RESTORE to continue: " answer
[ "$answer" = RESTORE ] || die "Cancelled. Nothing was changed."
say "Backing up the current data first"
backup_now prerestore || die "The safety backup failed, so nothing was restored."
say "Stopping the api and the worker"
compose stop api worker
say "Restoring $stamp"
if ! compose run --rm --no-deps "${age_args[@]}" backup nexora-restore "$stamp"; then
  compose start api worker || true
  die "The restore failed. The api and worker were started again; the safety backup is labelled prerestore."
fi
say "Starting again"
compose up -d
wait_healthy api 240 || die "The api didn't become healthy after the restore. See: ${DC[*]} -p $PROJECT logs api"
say "Restored $stamp."
