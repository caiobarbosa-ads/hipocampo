# Production: on your own server

**English** · [Português](producao.md) · [Español](producao.es.md)

This guide puts Hipocampo on a Linux server with Docker (a VPS, for example) so your agents can reach the memory from any computer. To use it only on your computer, follow `docs/instalacao.en.md`.

## Requirements

- Linux x86_64 or ARM64 with Docker and Docker Compose v2.
- Git, to download and update the code.
- For HTTPS: two domain names (for example `mcp.yourdomain.com` and `dashboard.yourdomain.com`) pointing to the server's IP, and ports 80 and 443 free.

## Install

```sh
git clone <this repository URL> hipocampo
cd hipocampo
node scripts/configure.mjs        # creates .env with new passwords, MEMORY_LANGUAGE and TZ (--language=es, en or pt to pick the language); without Node, copy .env.example and fill it in
```

`configure.mjs` saves the server's time zone, which is usually UTC. For the curator to run overnight in your own hours, change `TZ` in `.env` to your time zone (for example `TZ=America/New_York`).

To turn on HTTPS, fill in both domains in `.env` and mark the dashboard cookie as secure:

```sh
APP_DOMAIN=mcp.yourdomain.com
DASHBOARD_DOMAIN=dashboard.yourdomain.com
DASHBOARD_COOKIE_SECURE=true
```

Then deploy:

```sh
./deploy/deploy.sh
```

`deploy.sh` builds the images, starts the services, waits for `/health` and records the version in `deploys.log`. With both domains filled in, it turns on the `https` profile, which starts Caddy on ports 80 and 443 and requests Let's Encrypt certificates by itself. MCP is then at `https://mcp.yourdomain.com/mcp` and the dashboard at `https://dashboard.yourdomain.com`.

On the first search the BGE-M3 model is downloaded (about 600 MB) and loaded; until then `/health` shows `modelReady=false`, which is normal.

### I already have a proxy on the server

If another program already uses ports 80 and 443 (another Caddy, Nginx, Traefik), leave `APP_DOMAIN` and `DASHBOARD_DOMAIN` empty and point your proxy to:

- `127.0.0.1:3001`: API and MCP. Turn off buffering and compression on this route: MCP uses streamed responses (`text/event-stream`), and with gzip the proxy holds the stream back and clients get no answer. In Caddy, `reverse_proxy 127.0.0.1:3001 { flush_interval -1 }` without `encode`.
- `127.0.0.1:3002`: dashboard (compression is fine).

If the proxy runs in a container on its own Docker network, put the app and dashboard on that network with a `compose.override.yaml` at the root (it stays out of git, and `deploy.sh` adds it by itself):

```yaml
services:
  app:
    networks: [default, proxy]
  dashboard:
    networks: [default, proxy]
networks:
  proxy:
    external: true
```

## Update

```sh
git pull
./deploy/deploy.sh
```

The database only gains new tables and columns (it never loses any), so going back to an earlier version with `git checkout <version>` and `./deploy/deploy.sh` keeps working. Even so, export a backup before updating.

## Backup

By default backups are manual, from the dashboard: **Backup > Export backup** downloads a `.dump` file with the whole database (memories, vectors, chunks and history). Keep it off the server. The Health screen warns when there is no recent backup.

To restore, use **Backup > Restore backup**: send the `.dump`, check the summary and confirm with "Restore now". It replaces all the data in a single transaction; if it fails, nothing changes. Export the current backup before restoring an older one.

### Automatic backup (optional)

`deploy/backup.sh` creates the same file as the dashboard, checks it with `pg_restore --list` and keeps the newest ones in `backups/` (variables `BACKUP_DIR` and `BACKUP_KEEP`, default 7). To run it every day at 3:30 with cron:

```sh
echo '30 3 * * * root /path/to/hipocampo/deploy/backup.sh >> /var/log/hipocampo-backup.log 2>&1' | sudo tee /etc/cron.d/hipocampo-backup
```

A copy on the same server does not survive losing the server. Move the `backups/` folder elsewhere with the tool you prefer (rclone, restic, your provider's snapshots).

Or send it to a Silo (open source project silo-backups), which keeps the history off the server: with `BACKUP_URL` and `BACKUP_TOKEN` in `.env`, `backup.sh` uploads each file in chunks (retrying if the connection drops) and deletes the local copy only after the Silo confirms it. If the upload fails, the file stays in `backups/` and the script exits with an error, which shows in the log. The Silo then keeps the latest backups.

Restoring from the command line into an empty database:

```sh
docker exec -i $(docker compose -f compose.prod.yaml ps -q postgres) pg_restore -U hipocampo -d knowledge --no-owner --no-privileges --no-comments < file.dump
```

## Security

- Never run `docker compose down -v`: `-v` deletes the `postgres-data` volume, where the memories live. The `models-data` volume is only the model cache and can be recreated.
- `.env` holds the passwords and the MCP key: give it permission 600 and keep it out of git.
- Firewall: open only 22, 80 and 443. Ports 3001, 3002 and 5432 are not exposed (Postgres publishes no port, and the app and dashboard listen only on `127.0.0.1`). Note: ports published by Docker bypass UFW, which is why the compose file already binds them to `127.0.0.1`.
- Without HTTPS, connect through an SSH tunnel: `ssh -L 3001:127.0.0.1:3001 -L 3002:127.0.0.1:3002 user@server`.
