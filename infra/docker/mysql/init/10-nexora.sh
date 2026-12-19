#!/bin/bash
# Runs once, when the MySQL volume is first created. The image has already created
# $MYSQL_DATABASE (nexora) and $MYSQL_USER with access to it.
set -euo pipefail
mysql -uroot -p"$MYSQL_ROOT_PASSWORD" <<SQL
CREATE DATABASE IF NOT EXISTS nexora_jobs CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
GRANT ALL PRIVILEGES ON nexora_jobs.* TO '${MYSQL_USER}'@'%';
SQL
if [ "${NEXORA_DEV:-0}" = "1" ]; then
  # Development only: let the app user create scratch databases for tests (nexora_t_*) and
  # Prisma's shadow database for `prisma migrate dev`.
  mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -e "GRANT ALL PRIVILEGES ON \`nexora%\`.* TO '${MYSQL_USER}'@'%';"
fi
mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -e "FLUSH PRIVILEGES;"
