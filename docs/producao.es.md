# Producción: en tu propio servidor

[English](producao.en.md) · [Português](producao.md) · **Español**

Esta guía pone Hipocampo en un servidor Linux con Docker (un VPS, por ejemplo) para que tus agentes accedan a la memoria desde cualquier computadora. Si solo lo vas a usar en tu computadora, sigue `docs/instalacao.es.md`.

## Requisitos

- Linux x86_64 o ARM64 con Docker y Docker Compose v2.
- Git, para descargar y actualizar el código.
- Para HTTPS: dos nombres de dominio (por ejemplo `mcp.tudominio.com` y `panel.tudominio.com`) apuntando a la IP del servidor, y los puertos 80 y 443 libres.

## Instalar

```sh
git clone <dirección de este repositorio> hipocampo
cd hipocampo
node scripts/configure.mjs        # crea el .env con contraseñas nuevas, MEMORY_LANGUAGE y TZ (--language=es, en o pt para elegir el idioma); sin Node, copia .env.example y complétalo
```

`configure.mjs` guarda la zona horaria del servidor, que suele ser UTC. Para que el curador corra de madrugada en tu horario, cambia `TZ` en el `.env` por tu zona (por ejemplo `TZ=America/Mexico_City`).

Para activar HTTPS, completa los dos dominios en el `.env` y marca la cookie del panel como segura:

```sh
APP_DOMAIN=mcp.tudominio.com
DASHBOARD_DOMAIN=panel.tudominio.com
DASHBOARD_COOKIE_SECURE=true
```

Después publica:

```sh
./deploy/deploy.sh
```

`deploy.sh` construye las imágenes, levanta los servicios, espera el `/health` y anota la versión en `deploys.log`. Con los dos dominios completos, activa el perfil `https`, que levanta un Caddy en los puertos 80 y 443 y pide los certificados de Let's Encrypt por su cuenta. El MCP queda en `https://mcp.tudominio.com/mcp` y el panel en `https://panel.tudominio.com`.

En la primera búsqueda se descarga el modelo BGE-M3 (unos 600 MB) y se carga; hasta entonces `/health` muestra `modelReady=false`, lo cual es normal.

### Ya tengo un proxy en el servidor

Si otro programa ya usa los puertos 80 y 443 (otro Caddy, Nginx, Traefik), deja `APP_DOMAIN` y `DASHBOARD_DOMAIN` vacíos y apunta tu proxy a:

- `127.0.0.1:3001`: API y MCP. Desactiva el búfer y la compresión en esta ruta: el MCP usa respuestas en flujo (`text/event-stream`), y con gzip el proxy retiene el flujo y los clientes se quedan sin respuesta. En Caddy, `reverse_proxy 127.0.0.1:3001 { flush_interval -1 }` sin `encode`.
- `127.0.0.1:3002`: panel (puede tener compresión).

Si el proxy corre en un contenedor en su propia red Docker, pon la app y el panel en esa red con un `compose.override.yaml` en la raíz (queda fuera de git, y `deploy.sh` lo suma solo):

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

## Actualizar

```sh
git pull
./deploy/deploy.sh
```

La base solo gana tablas y columnas nuevas (nunca pierde), así que volver a una versión anterior con `git checkout <versión>` y `./deploy/deploy.sh` sigue funcionando. Aun así, exporta una copia antes de actualizar.

## Copia de seguridad

Por defecto la copia es manual, desde el panel: **Backup > Exportar backup** descarga un archivo `.dump` con toda la base (memorias, vectores, fragmentos e historial). Guárdalo fuera del servidor. La pantalla Salud avisa cuando no hay una copia reciente.

Para restaurar, usa **Backup > Restaurar backup**: envía el `.dump`, revisa el resumen y confirma con "Restaurar ahora". Se reemplazan todos los datos en una sola transacción; si falla, nada cambia. Exporta la copia actual antes de restaurar una antigua.

### Copia automática (opcional)

`deploy/backup.sh` genera el mismo archivo que el panel, lo revisa con `pg_restore --list` y guarda los más recientes en `backups/` (variables `BACKUP_DIR` y `BACKUP_KEEP`, por defecto 7). Para ejecutarlo todos los días a las 3:30 con cron:

```sh
echo '30 3 * * * root /ruta/a/hipocampo/deploy/backup.sh >> /var/log/hipocampo-backup.log 2>&1' | sudo tee /etc/cron.d/hipocampo-backup
```

Una copia en el mismo servidor no sobrevive a la pérdida del servidor. Lleva la carpeta `backups/` a otro lugar con la herramienta que prefieras (rclone, restic, snapshots del proveedor).

O envíala a un Silo (proyecto open source silo-backups), que guarda el historial fuera del servidor: con `BACKUP_URL` y `BACKUP_TOKEN` en el `.env`, `backup.sh` sube cada archivo en partes (reintentando si se cae la conexión) y solo borra la copia local cuando el Silo la confirma. Si el envío falla, el archivo queda en `backups/` y el script termina con error, que aparece en el log. Los últimos backups pasan a guardarse en el Silo.

Restaurar por línea de comandos en una base vacía:

```sh
docker exec -i $(docker compose -f compose.prod.yaml ps -q postgres) pg_restore -U hipocampo -d knowledge --no-owner --no-privileges --no-comments < archivo.dump
```

## Seguridad

- Nunca ejecutes `docker compose down -v`: el `-v` borra el volumen `postgres-data`, donde están las memorias. El volumen `models-data` es solo la caché del modelo y se puede recrear.
- El `.env` guarda las contraseñas y la clave del MCP: dale permiso 600 y mantenlo fuera de git.
- Firewall: abre solo 22, 80 y 443. Los puertos 3001, 3002 y 5432 no quedan expuestos (Postgres no publica puerto, y la app y el panel escuchan solo en `127.0.0.1`). Atención: los puertos publicados por Docker pasan por fuera de UFW, por eso el compose ya los fija en `127.0.0.1`.
- Sin HTTPS, accede por un túnel SSH: `ssh -L 3001:127.0.0.1:3001 -L 3002:127.0.0.1:3002 usuario@servidor`.
