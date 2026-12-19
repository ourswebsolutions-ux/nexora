#!/usr/bin/env bash
# A backup right now (both databases and the media), next to the nightly ones.
#   infra/scripts/backup.sh            the VPS stack
#   TARGET=local infra/scripts/backup.sh
# Backups are in BACKUP_DIR (VPS default /var/backups/nexora; local: infra/docker/backups).
# Copy them off the server regularly; a backup on the same disk doesn't survive a lost server.
source "$(dirname "$0")/lib.sh"
require_env MYSQL_ROOT_PASSWORD
backup_now manual
