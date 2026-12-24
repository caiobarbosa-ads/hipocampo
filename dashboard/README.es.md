# Hipocampo: panel

[English](README.md) · [Português](README.pt-BR.md) · **Español**

Para instalar el proyecto completo en una base nueva, empieza por el [README principal](../README.es.md).
Incluye PostgreSQL, la API de embeddings y el panel en `compose.local.yaml`.

## Arquitectura del frontend

HTML, CSS y JavaScript nativos servidos por Express, sin React, TypeScript ni bundler.
Las fuentes y los scripts son locales, sin CDN. La API REST/MCP, BGE-M3 y PostgreSQL/pgvector
siguen en servicios separados.

| Archivo | Función |
|---|---|
| `src/dashboard.html` | Estructura base: inicio de sesión, encabezado con la navegación (cajón lateral en pantallas angostas), cajón del editor, paleta y aviso |
| `src/app.js` | Rutas por hash, pantallas, editor, paleta, atajos y llamadas a la API |
| `src/i18n.js` | Idiomas del panel (pt, es, en): diccionario, elección del idioma y pedido de instalación |
| `src/app.css` | Tokens, fuentes, diseño y componentes de las pantallas |
| `src/index.js` | Servidor Express, autenticación y API del panel |

## Pantallas

La búsqueda está en el MCP y en la API (`/api/search`); el panel no la llama.

- **Memorias** (`#/memorias`, pantalla de inicio, y `#/memorias/<id>`): lista con filtros (texto, proyecto, tipo,
  estado, orden), exportación de la selección en JSON o Markdown y el lector al lado: editar,
  confirmar que sigue vigente (`verified: true`), archivar o reactivar, **Sustituida por…** (la
  paleta elige la vigente), relacionadas por vector, detalles e historial de versiones.
- **Reglas globales** (`#/regras`): cómo llega cada regla del proyecto `global` a los agentes al empezar la
  sesión (entera, solo el título o no enviar), el espacio usado y el texto exacto que recibe el agente.
- **Salud** (`#/saude`): puntuación de salud; cola de curaduría en pestañas por problema y por
  proyecto (abrir, mantener una de dos duplicadas, confirmar); curador automático (modelo,
  horario, última ejecución, **Ejecutar ahora**); sistema (API, latencia, modelo de vectores,
  reranker, fragmentos pendientes, **Generar vectores faltantes**); y el aviso de copia reciente.
- **Backup** (`#/backup`): exportar la base completa y restaurar un archivo `.dump` (detalles más abajo).
- **Instalación** (`#/instalacao`): pedido listo para pegar en Claude Code, Codex o
  Antigravity y el botón **Copiar clave**, para conectar una computadora nueva a la memoria.

El editor se abre en un cajón lateral (tipos fijos con explicación, resumen, etiquetas, importancia, origen y
metadatos). Ctrl S guarda, y Esc pide confirmación antes de descartar texto. La paleta Ctrl K encuentra
pantallas, acciones y memorias por título. Atajos: `1`, `2` y `3` cambian de pantalla, `N` crea una memoria y
`/` enfoca la búsqueda; no se activan mientras escribes.

## Idiomas

El panel habla portugués, español e inglés. En la primera visita sigue el idioma del navegador
(portugués si no es ninguno de los tres); la elección del pie de página se guarda en `localStorage`
(`hipocampo.lang`). Los textos en portugués son las claves del diccionario en `src/i18n.js`;
`tests/i18n.spec.js` falla si algún texto del panel queda sin traducir. El idioma del panel es
independiente de `MEMORY_LANGUAGE`, que define el idioma de las memorias.

## Aspecto visual

El panel sigue el Manual de marca de los Proyectos abiertos: tema claro, página paper (`#f5f5f7`),
tarjetas blancas sin borde con la sombra suave de tarjeta (`0 24px 60px rgba(0,0,0,.06)`), texto
ink y texto secundario dim, color reservado para el estado (`#30a46c`, `#f5a524`, `#e5484d`) y siempre con ícono o
punto y palabra, nunca con el color por sí mismo. Inter Tight 400/500/600 en el texto e IBM Plex Mono en los datos
(`src/assets/fonts`, OFL); espaciado en base 4; contenido de 1200 px con márgenes de 24 a 112 px;
radios de 4/12/24/28 y botones en forma de píldora.

Cada pantalla abre con una etiqueta de sección, un título grande (40 a 72 px) terminado en punto y una línea de
apoyo en dim. La navegación de 56 px es de vidrio paper al 72% (el único backdrop-filter), con el mosaico
del Hipocampo, los enlaces centrados, la búsqueda (Ctrl K) y un único botón principal, **Nueva memoria**;
el estado y Salir están en el pie de página. Hasta 960 px de ancho, la navegación se vuelve una hoja completa que se abre desde el menú.
Memorias: lista sin tarjeta, filtros en píldora, lector con el contenido en una tarjeta. Salud: mosaico
con la puntuación destacada. Editor en un cajón blanco. Inicio de sesión como portada, con el mosaico y el título
centrados. El mosaico (un cuadrado ink con el ícono `brain` de Lucide) es también el favicon
(`src/assets/icon`, ISC). Botones de 44 px (56 en el inicio de sesión), campos de 48 px, foco de 2 px,
contraste AA. Movimiento suave de entrada; el movimiento reducido lo desactiva todo.

Una trampa ya resuelta: un `onclick` con una arrow function que devuelve `false` (por ejemplo
`(e) => e.target === fundo && fechar()`) cancela la acción predeterminada del clic; dentro del cajón
esto impedía marcar los botones de opción. Usa llaves e `if`.

## API y seguridad

Actualiza la app y el panel a la vez: el listado devuelve `{ items, total }` y la búsqueda devuelve
`{ results, strategy, durationMs, timings }`.

- Lee y lista directamente del mismo PostgreSQL/pgvector.
- La creación y la edición pasan por la API del servidor de Hipocampo para recalcular los embeddings BGE-M3.
- La cola de curaduría, el curador y las búsquedas recientes (pantalla Salud) usan la API del servidor de Hipocampo.
- La eliminación es directa en PostgreSQL.
- Backup: `POST /dashboard/api/backup/export` genera un `pg_dump -Fc` de la base completa
  en un archivo temporal, lo revisa con `pg_restore --list` y lo descarga como `hipocampo_AAAAMMDD_HHMMSS.dump`,
  el mismo archivo que genera el `deploy/backup.sh` opcional. `POST /dashboard/api/backup/validate`
  recibe el archivo (cuerpo binario), revisa el encabezado `PGDMP`, exige la tabla
  `knowledge_entries` y devuelve el resumen y un token válido por 30 minutos.
  `POST /dashboard/api/backup/restore` con `{ token, confirm: "RESTAURAR" }` reemplaza el 100% de los
  datos en una única transacción de `psql` (borra y vuelve a crear el schema `public` y carga el dump);
  cualquier error lo deshace todo. La imagen instala `postgresql17-client`; el temporal se borra al
  terminar, al cancelar, después de 30 minutos y al arrancar el proceso. El resumen cuenta registros y
  memorias activas en el archivo y en la base ("120 registros (95 activas)"): la pantalla Memorias se abre filtrada en las activas, y la
  copia también incluye las sustituidas y las archivadas. Prueba la restauración únicamente en una base
  desechable, nunca en la que está en uso: el MCP de todos los agentes usa esta base.

Las escrituras en `/dashboard` con un encabezado `Origin` de otro host reciben 403; el inicio de sesión se bloquea
por 10 minutos después de 8 contraseñas incorrectas desde la misma IP; las respuestas llevan `nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy`, una `Permissions-Policy` que bloquea cámara, micrófono y
ubicación, y una `Content-Security-Policy` (`src/security.js`: únicamente
scripts, fuentes y solicitudes del mismo origen, estilos inline permitidos, `frame-ancestors
'none'`); el `X-Powered-By` de Express está desactivado en el panel y en la app. Las pruebas de pantalla sirven
la página con la misma CSP y fallan si esta bloquea algo. Detrás de un proxy, mantén el `Host` original o envía
`X-Forwarded-Host`; de lo contrario, la verificación de origen rechaza las escrituras.

## Pruebas

`npm ci`, `npx playwright install chromium firefox`, `npm test`. `tests/app.spec.js` cubre
inicio de sesión, Memorias, editor, salud, backup, instalación, idiomas, paleta, atajos y celular (también en Firefox) con una API
simulada; `search.spec.js` y `memory.spec.js` prueban el ranking y la memoria
4.0 en PGlite con pgvector; `assets.spec.js` levanta el servidor de producción. Ninguna prueba accede a
datos de producción ni carga BGE-M3. El inicio de sesión usa `DASHBOARD_PASSWORD`, no la clave MCP.
Las capturas de las pruebas usan datos ficticios y llevan una franja `AMOSTRA · dados fictícios` ("muestra · datos ficticios") sobre la imagen, sin tapar la pantalla
(`tests/sample-shot.js`, que agrega la franja después de la captura).

## Variables

- PORT=3000
- DATABASE_URL=la misma conexión del servidor de Hipocampo
- KNOWLEDGE_SERVER_URL=http://app:3000 (si el servicio actual se llama `app` en el mismo proyecto)
- MCP_API_KEY=la misma clave que ya usa el servidor de Hipocampo
- DASHBOARD_PASSWORD=una contraseña exclusiva del panel
- TZ=UTC (opcional; zona horaria de la actividad diaria y del nombre de las copias, como nombre IANA, por ejemplo America/Mexico_City; UTC si no es válida)

## Despliegue separado

Si alojas el panel por separado, usa esta carpeta como contexto de build.
Configura la misma base y la misma clave MCP de tu propio servidor de Hipocampo, y una contraseña
exclusiva para el panel. Con HTTPS, define `DASHBOARD_COOKIE_SECURE=true`.
Para una instalación local, sigue el README principal en lugar de publicar servicios separados.
