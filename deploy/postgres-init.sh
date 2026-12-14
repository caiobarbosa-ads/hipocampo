#!/bin/sh
# Runs once, when the postgres-data volume is created. The app and the dashboard connect as
# "hipocampo", which owns the database but is not a superuser: a crafted backup restored from
# the dashboard cannot run server programs or read files. Only the superuser can install
# pgvector, so it is installed here, before the app's first start.
set -eu
if [ -z "${HIPOCAMPO_DB_PASSWORD:-}" ]; then
  echo "HIPOCAMPO_DB_PASSWORD is empty: the app will connect as the superuser from DATABASE_URL."
  exit 0
fi
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v pw="$HIPOCAMPO_DB_PASSWORD" -v db="$POSTGRES_DB" <<'SQL'
CREATE EXTENSION IF NOT EXISTS vector;
CREATE ROLE hipocampo LOGIN PASSWORD :'pw';
-- Owner of the database, so also of its public schema (pg_database_owner).
ALTER DATABASE :"db" OWNER TO hipocampo;
SQL
