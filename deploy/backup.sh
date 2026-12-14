#!/usr/bin/env bash
# Optional automatic backup. The default is the dashboard (Backup > Export); use this script only
# if you also want a scheduled copy. It writes the same pg_dump -Fc file the dashboard exports,
# checks it with pg_restore --list and keeps the newest BACKUP_KEEP files in BACKUP_DIR.
# A copy on the same server does not survive losing the server: sync BACKUP_DIR elsewhere
# (rclone, restic, your provider's snapshots...). Scheduling examples in docs/producao.md.
#   BACKUP_DIR   where the files go (default: backups/ in the repository root)
#   BACKUP_KEEP  how many files to keep (default: 7)
#   COMPOSE_FILE compose file of the running stack (default: compose.prod.yaml)
set -euo pipefail

ROOT=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
DIR=${BACKUP_DIR:-$ROOT/backups}
KEEP=${BACKUP_KEEP:-7}
[[ "$KEEP" =~ ^[1-9][0-9]*$ ]] || { echo "$(date -Is) failed: BACKUP_KEEP must be a positive number" >&2; exit 1; }

PG=$(cd "$ROOT" && docker compose -f "${COMPOSE_FILE:-compose.prod.yaml}" ps -q postgres)
[ -n "$PG" ] || { echo "$(date -Is) failed: PostgreSQL is not running" >&2; exit 1; }

mkdir -p "$DIR"
chmod 700 "$DIR"
# Same time zone as the dashboard's file names: TZ from .env, UTC without it.
ZONE=$(sed -n 's/^TZ=//p' "$ROOT/.env" 2>/dev/null | tail -n 1 | tr -d '\r' || true)
NAME="hipocampo_$(TZ=${ZONE:-UTC} date +%Y%m%d_%H%M%S).dump"
TMP="$DIR/.$NAME.part"
trap 'rm -f "$TMP"' EXIT

docker exec "$PG" pg_dump -U postgres -d knowledge -Fc > "$TMP"
docker exec -i "$PG" pg_restore --list < "$TMP" > /dev/null
mv "$TMP" "$DIR/$NAME"
echo "$(date -Is) ok $(du -h "$DIR/$NAME" | cut -f1) $DIR/$NAME"
# Tells the dashboard's Health screen there is a recent backup (best effort: an old schema just misses it).
docker exec "$PG" psql -U postgres -d knowledge -qc "INSERT INTO knowledge_backups (source, bytes) VALUES ('backup.sh', $(stat -c %s "$DIR/$NAME"))" > /dev/null 2>&1 || true

# Only after a good dump: delete the oldest files beyond BACKUP_KEEP.
ls -1t "$DIR"/hipocampo_*.dump | tail -n +$((KEEP + 1)) | xargs -r rm -f --
