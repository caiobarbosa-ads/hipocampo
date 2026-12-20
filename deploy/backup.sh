#!/usr/bin/env bash
# Optional automatic backup. The default is the dashboard (Backup > Export); use this script only
# if you also want a scheduled copy. It writes the same pg_dump -Fc file the dashboard exports,
# checks it with pg_restore --list and keeps the newest BACKUP_KEEP files in BACKUP_DIR.
# A copy on the same server does not survive losing the server: sync BACKUP_DIR elsewhere
# (rclone, restic, your provider's snapshots...) or send it to a Silo (below).
# Scheduling examples in docs/producao.md.
#   BACKUP_DIR   where the files go (default: backups/ in the repository root)
#   BACKUP_KEEP  how many files to keep (default: 7)
#   COMPOSE_FILE compose file of the running stack (default: compose.prod.yaml)
#   BACKUP_URL, BACKUP_TOKEN  optional, also read from .env: send each file to a Silo
#                (open source project silo-backups), which keeps the history, and delete
#                the local file once the Silo confirms it. A failed upload keeps the file.
set -euo pipefail

ROOT=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
DIR=${BACKUP_DIR:-$ROOT/backups}
KEEP=${BACKUP_KEEP:-7}
[[ "$KEEP" =~ ^[1-9][0-9]*$ ]] || { echo "$(date -Is) failed: BACKUP_KEEP must be a positive number" >&2; exit 1; }

# Last value of a variable in .env (empty when missing).
env_value() { sed -n "s/^$1=//p" "$ROOT/.env" 2>/dev/null | tail -n 1 | tr -d '\r' || true; }
export BACKUP_URL=${BACKUP_URL:-$(env_value BACKUP_URL)}
export BACKUP_TOKEN=${BACKUP_TOKEN:-$(env_value BACKUP_TOKEN)}
if [ -n "$BACKUP_URL" ] && [ -z "$BACKUP_TOKEN" ]; then echo "$(date -Is) failed: BACKUP_URL is set but BACKUP_TOKEN is empty" >&2; exit 1; fi

COMPOSE=(docker compose -f "${COMPOSE_FILE:-compose.prod.yaml}")
PG=$(cd "$ROOT" && "${COMPOSE[@]}" ps -q postgres)
[ -n "$PG" ] || { echo "$(date -Is) failed: PostgreSQL is not running" >&2; exit 1; }
echo "$(date -Is) start"

mkdir -p "$DIR"
chmod 700 "$DIR"
# Same time zone as the dashboard's file names: TZ from .env, UTC without it.
ZONE=$(env_value TZ)
NAME="hipocampo_$(TZ=${ZONE:-UTC} date +%Y%m%d_%H%M%S).dump"
TMP="$DIR/.$NAME.part"
trap 'rm -f "$TMP"' EXIT

docker exec "$PG" pg_dump -U postgres -d knowledge -Fc > "$TMP"
docker exec -i "$PG" pg_restore --list < "$TMP" > /dev/null
mv "$TMP" "$DIR/$NAME"
echo "$(date -Is) ok $(du -h "$DIR/$NAME" | cut -f1) $DIR/$NAME"
# Tells the dashboard's Health screen there is a recent backup (best effort: an old schema just misses it).
docker exec "$PG" psql -U postgres -d knowledge -qc "INSERT INTO knowledge_backups (source, bytes) VALUES ('backup.sh', $(stat -c %s "$DIR/$NAME"))" > /dev/null 2>&1 || true

if [ -n "$BACKUP_URL" ]; then
  # The host may have no Node: the uploader runs in a throwaway container of the app image.
  # The token goes through the environment, never argv, so it stays out of the process list.
  # silo-upload.mjs retries network errors itself, waiting longer each time.
  IMAGE=$(docker inspect -f '{{.Config.Image}}' "$(cd "$ROOT" && "${COMPOSE[@]}" ps -q app)")
  echo "$(date -Is) sending to $BACKUP_URL"
  if docker run --rm --user "$(id -u):$(id -g)" -e BACKUP_URL -e BACKUP_TOKEN \
      -v "$ROOT/deploy/silo-upload.mjs:/silo/silo-upload.mjs:ro" -v "$DIR/$NAME:/silo/$NAME:ro" \
      --entrypoint node "$IMAGE" /silo/silo-upload.mjs "/silo/$NAME" | tr '\r' '\n' | tail -n 1; then
    rm -f "$DIR/$NAME"
    echo "$(date -Is) sent, local file deleted"
  else
    echo "$(date -Is) failed: upload to $BACKUP_URL, file kept in $DIR/$NAME" >&2
    exit 1
  fi
fi

# Only after a good dump: delete the oldest files beyond BACKUP_KEEP.
# After an upload the folder can be empty, and ls then fails.
{ ls -1t "$DIR"/hipocampo_*.dump 2>/dev/null || true; } | tail -n +$((KEEP + 1)) | xargs -r rm -f --
