# Hipocampo

[![CI](../../actions/workflows/ci.yml/badge.svg?branch=main)](../../actions/workflows/ci.yml?query=branch%3Amain)

[English](README.md) · [Português](README.pt-BR.md) · **Español**

Memoria de largo plazo para agentes de IA. Claude Code, Codex y Antigravity guardan y consultan la misma memoria por MCP, y así continúan un trabajo entre sesiones y entre agentes. Funciona en tu computadora o en tu servidor, y las memorias se quedan contigo.

![La pantalla Memorias: una búsqueda y la memoria que abrió](docs/img/es-readme.png)

## Qué incluye

- **Servidor MCP y API** (`app/`): guarda las memorias en PostgreSQL con pgvector y busca por significado y por texto a la vez. Los vectores se calculan en tu propia computadora (modelo BGE-M3), sin enviar nada afuera.
- **Panel web** (`dashboard/`): pantallas Memorias, Reglas globales, Salud, Backup e Instalación, en portugués, español e inglés.
- **Integración con los agentes** (`integrations/claude-code/`): hooks que traen las memorias adecuadas a la conversación y reglas que enseñan al agente a escribir buenas memorias.
- **Curador automático**: cada noche archiva lo que venció y ordena memorias grandes o mal escritas, sin borrar nunca nada.

Cada instalación empieza vacía y genera sus propias contraseñas. Este repositorio no trae memorias, base de datos ni credenciales de nadie.

## Qué tan bien encuentra las memorias

En cada push, el CI instala Hipocampo desde cero y graba 101 memorias ficticias en inglés, portugués y español: una tienda en línea y su código, una panadería, una huerta comunitaria, un club de astronomía y, en un segundo proyecto, una clínica dental con temas parecidos. Después hace 201 preguntas escritas con palabras distintas de las memorias y comprueba si la memoria correcta aparece entre los tres primeros resultados. 25 de las preguntas no tienen respuesta en ninguna memoria, para comprobar que los hooks se quedan en silencio. Esta ronda usó el reranker local, sin clave de Claude Haiku:

| Tipo de pregunta | Preguntas | Primer resultado | Top 3 |
|---|---:|---:|---:|
| Mismo sentido, otras palabras | 53 | 89% | 92% |
| Un detalle del texto | 18 | 94% | 94% |
| Solo algunas palabras clave | 15 | 100% | 100% |
| Un identificador del código, como `ERR_STOCK_LOCK` | 20 | 100% | 100% |
| Memoria actual, no la que reemplazó | 11 | 100% | 100% |
| Pregunta en otro idioma | 33 | 82% | 88% |
| Sin acentos | 11 | 100% | 100% |
| Otro proyecto trata el mismo tema | 15 | 93% | 100% |
| **Todas con respuesta** | **176** | **92%** | **95%** |

Con 176 preguntas, el acierto real en el top 3 está entre 91% y 97% (intervalo de confianza del 95%). Una memoria reemplazada nunca salió primera. En las 25 preguntas sin respuesta, los hooks (nota 0,6 o más) se quedaron en silencio 21 veces y, en las que tienen respuesta, mostraron la memoria correcta en el 60%. El punto débil es la pregunta en un idioma para una memoria escrita en otro. Las preguntas y las memorias están en [scripts/search-quality.json](scripts/search-quality.json). Para medirlo en tu computadora, ejecuta `node scripts/search-quality.mjs` en una instalación desechable, porque graba las memorias ficticias en la base de datos.

## Instalar en tu computadora

Requisitos: Docker con Docker Compose v2, Node.js 22 o superior y unos 10 GB de disco libres.

```sh
node scripts/configure.mjs
docker compose -f compose.local.yaml up -d --build
```

`configure.mjs` crea el `.env` con contraseñas aleatorias (nunca sobrescribe uno existente). Usa el idioma y la zona horaria de tu computadora; para elegir otro idioma, ejecuta `node scripts/configure.mjs --language=es` (o `en`, o `pt`).

Después abre http://localhost:3002 y entra con el `DASHBOARD_PASSWORD` del `.env`. La API y el MCP están en http://localhost:3001. En la primera escritura o búsqueda se descarga el modelo BGE-M3 (unos 600 MB), así que la primera respuesta puede tardar algunos minutos.

Si prefieres, abre esta carpeta en Claude Code o en Codex y pide: "Lee README.es.md y AGENTS.md y ayúdame a instalar este proyecto localmente." Detalles, direcciones y problemas comunes: [docs/instalacao.es.md](docs/instalacao.es.md).

## Conectar tus agentes

En la pestaña **Instalación** del panel, usa **Copiar petición** y pega el texto en Claude Code, Codex o Antigravity. El agente conecta el MCP, instala los hooks y añade las reglas de la memoria, sin mostrar la clave en la conversación. También se puede hacer a mano: `node integrations/claude-code/install.mjs --setup`. Cómo funciona cada hook: [docs/instalacao.es.md](docs/instalacao.es.md#conectar-un-asistente-por-mcp).

## Idioma y zona horaria

- `MEMORY_LANGUAGE` (`pt`, `es` o `en`): idioma en que se escriben y se curan las memorias, y también el de las reglas que reciben los agentes. Cambiarlo después no traduce las memorias antiguas.
- El idioma del panel es otra elección: sigue al navegador y se cambia en el pie de página.
- `TZ` (nombre IANA, como `America/Mexico_City`): hora del curador, días del gráfico de actividad y nombre de los archivos de copia de seguridad. `configure.mjs` guarda la zona de tu computadora; sin la variable, vale UTC.

## Claude Haiku (opcional)

Sin ninguna clave, todo funciona con modelos locales: la búsqueda se reordena con bge-reranker-v2-m3 y el curador hace solo el mantenimiento que no depende de un modelo.

Con tu propia clave de Anthropic en `ANTHROPIC_API_KEY` del `.env`, Claude Haiku reordena las búsquedas, escribe el contexto y las palabras clave de cada memoria, reescribe búsquedas débiles y divide memorias grandes en el curador. La búsqueda es más precisa, pero:

- las llamadas se cobran en tu cuenta de Anthropic (los valores por defecto priorizan la calidad; para gastar menos, mira [app/README.es.md](app/README.es.md#claude-haiku-opcional));
- el texto de las memorias consultadas o curadas pasa por la API de Anthropic. Los vectores siguen siendo locales.

## Copia de seguridad

La copia es manual, en la pantalla **Backup** del panel: **Exportar backup** descarga un archivo `.dump` con toda la base de datos. Guárdalo fuera de la computadora o del servidor; la pantalla Salud avisa cuando no hay una copia reciente.

Para restaurar, elige el archivo en **Restaurar backup**, revisa el resumen y confirma. Se reemplaza el 100% de los datos en una sola transacción: si falla, nada cambia. Exporta la copia actual antes de restaurar una antigua.

Copia automática con cron y restauración por línea de comandos: [docs/producao.es.md](docs/producao.es.md#copia-de-seguridad).

## Usarlo en un servidor

Para acceder a la misma memoria desde varias computadoras, instálalo en un servidor Linux con HTTPS: [docs/producao.es.md](docs/producao.es.md).

## Seguridad

Cada instalación crea sus propias contraseñas y claves, y el repositorio no trae ninguna. La API y el endpoint MCP exigen una clave; el panel usa una cookie de sesión firmada y una Content Security Policy estricta, y no carga nada de otros sitios. Los archivos Compose local y de producción publican los servicios solo en `127.0.0.1`, y PostgreSQL no publica ningún puerto. Las memorias solo salen de tu servidor si defines `ANTHROPIC_API_KEY`. Detalles, recomendaciones y cómo reportar una vulnerabilidad en privado: [SECURITY.md](SECURITY.md#español).

## Desarrollo

Pruebas: `npm ci` y `npm test` en `app/`; `npm ci`, `npx playwright install chromium firefox webkit` y `npm test` en `dashboard/`. Cómo contribuir: [CONTRIBUTING.md](CONTRIBUTING.md#español). Antes de enviar un cambio, ejecuta `node scripts/verificar.mjs` y envíalo solo si termina con `GATE OPEN`. Detalles técnicos: [app/README.es.md](app/README.es.md) y [dashboard/README.es.md](dashboard/README.es.md).

## Licencia

[MIT](LICENSE). Fuentes Inter Tight e IBM Plex Mono (OFL) e íconos Lucide (ISC): [dashboard/src/assets/ATTRIBUTION.md](dashboard/src/assets/ATTRIBUTION.md).
