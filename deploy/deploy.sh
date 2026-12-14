#!/usr/bin/env bash
# Builds and starts the production stack (compose.prod.yaml) from this checkout.
# Usage on the server, from anywhere: ./deploy/deploy.sh   (guide: docs/producao.md)
# The .env lives in the repository root (created by node scripts/configure.mjs) and is never versioned.
set -euo pipefail

ROOT=$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)
ENV_FILE=${ENV_FILE:-$ROOT/.env}
cd "$ROOT"

[ -f "$ENV_FILE" ] || { echo "Missing $ENV_FILE: run node scripts/configure.mjs first" >&2; exit 1; }
export GIT_COMMIT
GIT_COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo local)

# Both domains filled in .env: start the built-in Caddy (HTTPS on ports 80 and 443).
profiles=()
if grep -qE '^APP_DOMAIN=.+' "$ENV_FILE" && grep -qE '^DASHBOARD_DOMAIN=.+' "$ENV_FILE"; then
  profiles=(--profile https)
  # Behind the built-in HTTPS the session cookie is Secure, unless .env says otherwise.
  grep -qE '^DASHBOARD_COOKIE_SECURE=.+' "$ENV_FILE" || export DASHBOARD_COOKIE_SECURE=true
fi

# Optional server-only tweaks (for example joining another proxy's Docker network), kept out of git.
files=(-f compose.prod.yaml)
[ -f compose.override.yaml ] && files+=(-f compose.override.yaml)

compose() { docker compose "${files[@]}" --env-file "$ENV_FILE" "${profiles[@]}" "$@"; }

echo "Deploying $GIT_COMMIT ${profiles[*]:-(no https)}"
compose build --pull
compose up -d --remove-orphans

echo -n "Waiting for the app /health"
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:3001/health >/dev/null 2>&1; then echo " ok"; break; fi
  echo -n "."; sleep 3
done
if ! curl -fsS http://127.0.0.1:3001/health; then
  echo; echo "The app did not answer /health in 3 minutes:" >&2
  compose ps; compose logs --tail 100 app
  exit 1
fi
echo
curl -fsS -o /dev/null -w "dashboard /health: %{http_code}\n" http://127.0.0.1:3002/health || true

compose ps
docker image prune -f --filter "until=168h" >/dev/null
echo "$(date -Is) $GIT_COMMIT" >> deploys.log
