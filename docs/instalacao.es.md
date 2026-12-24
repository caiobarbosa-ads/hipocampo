# Instalación local, MCP y mantenimiento

[English](instalacao.en.md) · [Português](instalacao.md) · **Español**

Detalles que el [README](../README.es.md) resume. La instalación local usa `compose.local.yaml` (proyecto `hipocampo-local`).

## Requisitos

- Docker con Docker Compose v2 funcionando. En Windows y macOS, Docker Desktop con contenedores Linux.
- Node.js 22 o superior para el configurador; los servicios corren en contenedores.
- Internet en la primera instalación, para descargar imágenes, dependencias y el modelo BGE-M3.
- Espacio libre para las imágenes y el modelo. Como punto de partida, reserva 10 GB de disco y 8 GB de RAM para Docker; el consumo depende de la máquina y de la base. No hace falta GPU ni clave de OpenAI.

Puedes abrir esta carpeta en Codex o en Claude Code y enviar:

> Lee README.es.md y AGENTS.md. Ayúdame a instalar este proyecto localmente usando compose.local.yaml. Revisa los requisitos, genera mis propias credenciales, inicia los servicios y valida el panel y una memoria de prueba. Conserva cualquier instalación existente y no expongas mis contraseñas en el chat.

## Direcciones locales

| Servicio | Dirección local |
| --- | --- |
| Panel | http://localhost:3002 |
| Salud del panel | http://localhost:3002/health |
| Salud de la API | http://localhost:3001/health |
| MCP Streamable HTTP | http://localhost:3001/mcp |

La base de datos no publica ningún puerto en la computadora. La API y el panel quedan vinculados a `127.0.0.1` en el Compose local; un cliente remoto no puede acceder a esa dirección.

## Primera memoria

En el panel, usa **Nueva memoria**, completa un título y un contenido ficticios y guarda. La primera escritura o búsqueda descarga y carga el modelo BGE-M3 y puede tardar varios minutos. Si el panel informa un tiempo de espera agotado, sigue los registros y revisa si la memoria se creó antes de repetir.

```sh
docker compose -f compose.local.yaml logs --tail=100 app
```

`modelReady: false` en `/health` antes del primer uso es lo esperado: el modelo se carga bajo demanda.

## Conectar un asistente por MCP

Usa un cliente compatible con **Streamable HTTP**, URL `http://localhost:3001/mcp` y el encabezado `Authorization: Bearer <MCP_API_KEY de tu .env>`. La clave MCP no es la contraseña de acceso al panel. El cliente debe correr en la misma máquina o tener un acceso de red configurado a conciencia; `localhost` dentro de otro contenedor apunta a ese contenedor. Guarda la clave en el mecanismo de secretos del cliente; no la pegues en repositorios ni conversaciones.

`node integrations/claude-code/install.mjs` instala (o actualiza) cinco hooks en Claude Code, Codex y Antigravity, los que existan en la máquina (o solo en los nombrados: `claude`, `codex`, `antigravity`), y guarda la versión anterior de cada archivo al lado. Claude Code: `~/.claude/hooks` y `settings.json`. Codex: `~/.codex/hooks` y `hooks.json`; abre Codex, ejecuta `/hooks` y confía en ellos una vez. Antigravity: `~/.gemini/config/hooks` y `hooks.json` (clave `knowledge`); como no tiene un evento por mensaje, la búsqueda corre en `PreInvocation` solo cuando cambia el mensaje del usuario.

- **SessionStart** (también después de `/compact` y `/clear`): le dice al agente cuál es su proyecto y pone en el contexto el estado y las memorias esenciales.
- **SessionStart, reglas globales**: en un texto aparte, entrega las reglas globales elegidas en la pantalla **Reglas globales** del panel. Claude Code corta cada hook a los 10.000 caracteres, y con dos textos las reglas nunca le quitan espacio al estado del proyecto.
- **SubagentStart**: pasa el proyecto y lo esencial a los subagentes.
- **UserPromptSubmit**: en cada mensaje, hace la búsqueda rápida (`fast`, `compact`, `home` = proyecto) y muestra hasta 3 memorias con nota ≥ 0,6 (`KNOWLEDGE_HOOK_MIN_SCORE`) o, con el reranker local, el primer resultado cuando le saca mucha ventaja al segundo (`KNOWLEDGE_HOOK_MIN_LEAD`, 8), sin repetirlas en la misma sesión; no muestra nada si el servidor tarda más de 4 s.
- **Stop**: si la sesión cambió archivos o hizo commit sin guardar `knowledge_state` con `content`, pide una vez que se guarde dónde quedó el trabajo.

Los hooks leen la clave de la variable de entorno `KNOWLEDGE_MCP_TOKEN` (nunca de un archivo), la dirección de `KNOWLEDGE_URL` (en Codex y Antigravity el instalador escribe `--url=` en el comando) y el proyecto de un archivo `.knowledge-project` en la raíz del repositorio o, sin él, del nombre de la carpeta. Sin clave, o con el servidor caído, no hacen nada. Pruebas: `node --test integrations/claude-code/hooks.test.mjs`.

### Computadora nueva: pestaña Instalación del panel

En una computadora nueva basta con instalar Claude Code, Codex, Antigravity y Node.js 22+. En la pestaña **Instalación** del panel, usa **Copiar petición** y pega el texto en cualquiera de los tres. El agente te pide hacer clic en **Copiar clave**; la clave va solo al portapapeles, y el agente la guarda en la variable de usuario `KNOWLEDGE_MCP_TOKEN` sin mostrarla. Después descarga `install.mjs` de `/api/install/install.mjs` (con el Bearer) y ejecuta `node install.mjs --setup --url=<servidor>`, que:

- descarga los hooks y las reglas de la memoria del mismo servidor, en el idioma de `MEMORY_LANGUAGE`, en una carpeta temporal (la imagen de la API lleva `integrations/claude-code` por el contexto extra `integrations` del Compose);
- conecta el MCP: Claude Code con `claude mcp add` en el ámbito del usuario, Codex con `url` y `bearer_token_env_var` en `config.toml`, Antigravity con `mcp-remote` en `mcp_config.json`;
- guarda `KNOWLEDGE_URL` en el `settings.json` de Claude Code, instala los hooks y añade las reglas de la memoria a `CLAUDE.md`, al `AGENTS.md` de Codex y a `rules/knowledge-memory.md` de Antigravity, solo si todavía no hay una sección del MCP `knowledge`;
- prueba el servidor. Ejecutarlo de nuevo solo actualiza y guarda una copia de lo que cambia.

Ejecutado a mano en una terminal, `node integrations/claude-code/install.mjs --setup` pregunta la dirección y la clave que falten. La clave no aparece al escribirla y queda guardada en las variables de entorno del usuario (Windows) o en una línea `export` de `~/.zshrc` o `~/.bashrc`.

La dirección del pedido viene de `KNOWLEDGE_PUBLIC_URL` en el `.env` (vacía: puerto 3001 del mismo host del panel). Al final, reinicia los tres programas y, en Codex, confía en los hooks con `/hooks`.

## Datos y funcionamiento

```text
panel → API Node (embeddings BGE-M3) → PostgreSQL + pgvector
   └──────────────────────────────────→ lecturas y copia de seguridad
```

- `app/`: API REST y MCP, BGE-M3 local, vectores de 1024 dimensiones, búsqueda textual y vectorial unida por RRF, reranker (Claude Haiku con clave; si no, local) y curador diario. Detalles en [app/README.es.md](../app/README.es.md).
- `dashboard/`: panel con las pantallas **Memorias**, **Salud**, **Backup** e **Instalación**. Detalles en [dashboard/README.es.md](../dashboard/README.es.md).
- `postgres-data`: volumen Docker con tus memorias. Es el estado persistente esencial.
- `models-data`: caché Docker de los modelos; se puede descargar de nuevo.
- El esquema se crea automáticamente al iniciar, solo añadiendo. Una instalación nueva empieza vacía.

## Detener y actualizar

```sh
# Detener sin borrar tus memorias
docker compose -f compose.local.yaml down

# Iniciar de nuevo o reconstruir después de una actualización
docker compose -f compose.local.yaml up -d --build
```

No uses `down -v` para mantenimiento: elimina los volúmenes y borra tus memorias. Exporta una copia en la pantalla Backup antes de cambios importantes. No cambies la contraseña de PostgreSQL en el `.env` esperando que un volumen ya inicializado la adopte.

## Problemas comunes

| Síntoma | Qué revisar |
| --- | --- |
| Docker no conecta | Abre Docker Desktop y espera a que el motor inicie. |
| Puerto 3001/3002 ocupado | Cambia solo el puerto del lado izquierdo del mapeo en `compose.local.yaml`. |
| Acceso inválido | Usa `DASHBOARD_PASSWORD`, no `MCP_API_KEY`. |
| El modelo tarda o falla | Revisa internet, espacio, memoria disponible y los registros del servicio `app`. |
| La base no autentica | Revisa si el volumen ya existía y si las credenciales coinciden con las usadas al crearlo. Conserva los datos. |

```sh
docker compose -f compose.local.yaml logs --tail=100 postgres app dashboard
```

## Desarrollo y validación

```sh
cd app
npm ci
npm test
cd ../dashboard
npm ci
npx playwright install chromium firefox
npm test
```

Las pruebas del navegador usan datos ficticios; el ranking usa PostgreSQL/PGlite aislado. No validan la descarga real del BGE-M3 ni un despliegue en producción. En Linux, Playwright puede pedir bibliotecas adicionales del sistema.
