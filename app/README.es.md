# Hipocampo: servidor (API y MCP)

[English](README.md) · [Português](README.pt-BR.md) · **Español**

API REST y servidor MCP de Hipocampo, con embeddings locales BGE-M3.

- sin la API de OpenAI para embeddings
- multilingüe
- 1024 dimensiones
- PostgreSQL + pgvector
- búsqueda híbrida vectorial + texto completo
- MCP remoto protegido por Bearer Token

## Herramientas MCP

| Herramienta | Uso |
| --- | --- |
| `knowledge_search` | Búsqueda híbrida (significado, texto y las palabras clave y preguntas de cada memoria) con filtros de proyecto, tipo y globales. Cada resultado trae `rerank_score` y `links`. |
| `knowledge_get` | Registro completo por el id entero o por sus 8 primeros caracteres (así se citan las memorias entre sí), con `links`. |
| `knowledge_list` | Lista sin consulta, por actualización, importancia o creación, con un extracto de 280 caracteres. Ideal para retomar un proyecto. |
| `knowledge_related` | Primero los vínculos explícitos (cita, es citada, reemplaza, fue reemplazada; campo `relation`) y después las memorias más parecidas por significado (`relation: "parecida"`). |
| `knowledge_write` | Guarda una memoria con tipo, `summary` y `tags`. Si hay una vecina con similitud ≥ 0,88 en el mismo proyecto, no guarda nada y responde `action: "needs_decision"` con las candidatas; el agente la reenvía con `decision` (`update:<id>`, `supersede:<id>`, `create` o `noop`). Devuelve los `warnings` del lint. |
| `knowledge_update` | Actualiza solo los campos enviados (detalles más abajo); `verified: true` registra que la memoria se revisó. |
| `knowledge_state` | Lee o guarda el estado del proyecto (una memoria `estado` por proyecto, que se sobrescribe). Sin `content`, devuelve el estado y las memorias esenciales. |
| `knowledge_review` | Cola de curaduría con el motivo y la acción sugerida (detalles más abajo). |

Los clientes MCP tienen que reconectarse para ver herramientas nuevas. `GET /api/state/:project`
devuelve lo mismo que `knowledge_state` sin `content`, para scripts y para el hook de Claude Code
(mira `integrations/claude-code`).

`knowledge_search` acepta `home` (el proyecto de quien busca): todos los proyectos siguen en la
búsqueda, pero los de `home` reciben una pequeña ventaja (`HOME_BOOST` en `src/search.js`, que solo
desempata) y los resultados de otro proyecto llegan con `other_project: true`. `project` sigue
limitando la búsqueda a un proyecto y a las memorias globales. Por defecto, el MCP devuelve resultados cortos (id corto,
título, resumen, un extracto de hasta 600 caracteres, `score`); `detail: "full"` trae el registro
entero con `links`. El servidor envía `instructions` al conectarse por MCP (reglas de uso, que
Claude Code pone en el prompt de sistema). Los nombres de proyecto se normalizan (minúsculas, sin
acentos, guion en lugar de espacio) al guardar, al buscar y en el estado; `PROJECT_ALIASES`
(`antigo=novo,outro=novo`, en el `.env`) une los nombres que los agentes inventaron para un proyecto
existente, y guardar en un proyecto que todavía no existe devuelve el aviso `new_project` con los
nombres parecidos.

`/api/search` también acepta `fast: true` (1 voto del reranker, 25 candidatos, sin reescritura y con
un presupuesto de `FAST_BUDGET_MS`, 10000 ms por defecto; si lo supera, responde en el orden RRF), `compact: true`
y `origin: "hook"`, que registra la búsqueda como `source = hook`, junto con el `home`.

## Organización continua de la memoria

Los agentes son los que escriben y organizan en el día a día. Al guardar, el servidor
aplica reglas fijas (`src/quality.js`) y devuelve candidatas para decidir
(`src/memory.js`), al estilo de las memorias para agentes como Mem0, Zep y Letta. El
modelo de lenguaje (Claude Haiku, sección siguiente) interviene únicamente en la búsqueda y en el curador
nocturno.

- **Tipos cerrados:** `regra`, `decisao`, `fato`, `armadilha`, `estado` y
  `episodio`. Los tipos antiguos se siguen aceptando como alias (`decision` pasa a
  `decisao`, `bug` pasa a `armadilha`, etc.) y aparecen en la cola como "tipo antiguo".
- **Columnas de calidad:** `summary`, `tags`, `valid_from`,
  `verified_at`, `expires_at` (los episodios vencen a los 45 días), `retrieval_count`
  y `last_retrieved_at`.
- **Lint al guardar:** rechaza lo que pase de 6.000 caracteres y avisa sobre memorias
  largas, palabras pegadas, frases que envejecen fuera de un episodio o estado, falta
  de fechas absolutas y varios temas en la misma memoria.
- **Contexto en los fragmentos:** cada fragmento se indexa con el encabezado
  `projeto · tipo · título — resumo [tags]` (Contextual Retrieval sin LLM).
  Cambiar esos campos vuelve a indexar los fragmentos.
- **Orden:** sobre el RRF y el reranker se aplica un peso pequeño. Las reglas,
  decisiones y trampas suben un poco, la importancia cuenta, los episodios bajan y
  los episodios vencidos bajan bastante. Los resultados traen `age_days`, `stale`
  (sin confirmar hace 90 días) y `expired`.
- **Cola de curaduría** (`knowledge_review` y `GET /api/review`): memorias
  grandes o con varios temas, palabras pegadas, frases que envejecen,
  duplicados (≥ 0,9), posibles contradicciones (≥ 0,8 con números o versiones
  distintos), tipo antiguo, episodio vencido, sin confirmar hace 90 días, nunca
  usada en 60 días, sin vector y más de un estado por proyecto. El panel muestra la
  cola en **Salud de la memoria**.
- El panel (`POST /api/knowledge`) nunca queda bloqueado por la decisión: la persona
  ya ve las memorias parecidas. Las reglas que el instalador entrega a los agentes están en
  [integrations/claude-code/regras-knowledge.es.md](../integrations/claude-code/regras-knowledge.es.md)
  (y en las versiones `.md` y `.en.md`).

## Claude Haiku (opcional)

Sin clave, todo funciona con modelos locales. Con `ANTHROPIC_API_KEY` configurada (tu
propia clave, en el `.env` del servidor, nunca en el código), Claude Haiku 5.5 (`src/haiku.js`,
SDK oficial `@anthropic-ai/sdk`) hace el trabajo de lenguaje, y las llamadas se cobran en
tu cuenta de Anthropic:

- **Reranker:** vuelve a leer de una vez los mejores `RERANK_CANDIDATES` (25 por defecto) y le da a cada uno una nota de 0 a 10.
  El
  reranker local no se carga (libera alrededor de 1 GB de RAM).
  `RERANKER=local` vuelve a bge-reranker y `RERANKER=off` lo desactiva.
  Cada candidato llega entero (hasta 2.600 caracteres) y empieza con
  `projeto · tipo · título — resumo`, para que el modelo distinga proyectos con nombres parecidos.
  La API no acepta `temperature` en estos modelos, así que el orden varía un poco entre
  ejecuciones, y una lista larga favorece a los que aparecen primero. El valor por defecto
  es `RERANK_VOTES=3`: tres llamadas en paralelo, cada una con los candidatos en un
  orden distinto, y se promedian las notas (Korikov et al., EMNLP 2025). El tiempo queda
  casi igual y el costo se triplica; `RERANK_VOTES=1` vuelve a una sola llamada (el máximo es 5). `RERANK_LLM_MODEL` cambia el modelo solo del reranker (por
  ejemplo `claude-sonnet-5-5`, unas 20 veces más caro); mide antes de cambiarlo.
- **Contexto de los fragmentos (Contextual Retrieval):** una llamada por memoria escribe una
  frase que ubica cada fragmento dentro de la memoria completa. La frase entra en el vector y en el índice
  de texto del fragmento. `CONTEXTUAL_CHUNKS=off` lo desactiva.
- **Palabras clave y preguntas:** una llamada por memoria escribe
  de 8 a 20 palabras clave (sinónimos, siglas desarrolladas, nombres en inglés) y de 3 a 6
  preguntas que la memoria responde (técnica doc2query, la "key expansion" de LongMemEval). El
  texto queda en la tabla derivada `knowledge_keys`, nunca en la memoria, y entra en la búsqueda
  como una tercera señal del RRF (por significado) y como una unidad más del índice
  de texto. Así se resuelven preguntas hechas con otras palabras, como "revisión de calidad"
  para una memoria que solo dice "QA". Se genera en segundo plano después de los fragmentos y
  se rehace cuando cambia el texto. `KEY_EXPANSION=off` lo desactiva; `/health` muestra
  `keysPending`.
- **Reescritura de la búsqueda:** cuando la mejor nota del reranker queda
  por debajo de `QUERY_REWRITE_BELOW` (0,9 por defecto), señal de que nada de lo encontrado responde con claridad, Haiku
  escribe hasta 3 formas distintas de la pregunta (sinónimos y siglas, el concepto o la
  herramienta buscada y una afirmación tal como estaría escrita la memoria), los candidatos
  de cada una se suman a los primeros y todo se vuelve a leer frente a la pregunta original. La
  segunda lectura reemplaza a la primera únicamente si encuentra algo mejor. Cada reescritura
  agrega entre 3 y 5 s a la búsqueda.
- **Por qué estos valores:** en una evaluación con 38 preguntas reales y 3 ejecuciones alternadas,
  2 votos, 15 candidatos y reescritura por debajo de 0,6 dieron Top1 85%, Top3 96% y MRR 0,90
  en 2,4 s; 3 votos, 25 candidatos y reescritura por debajo de 0,9 juntos dieron Top1 91%, Top3
  100% y MRR 0,95 en 3,7 s. Cada ajuste por separado cambiaba poco; la mejora vino de combinarlos.
  Los valores por defecto priorizan la calidad, no el costo. Para gastar menos, usa `RERANK_VOTES=1`,
  `RERANK_CANDIDATES=15` o `QUERY_REWRITE=off`, y mide en tu propia base con `npm run eval`.
  `timings.rewrites` y `timings.rewriteUsed` muestran qué pasó en cada búsqueda.
- **Curador:** usa Haiku con esfuerzo alto en lugar de un LLM local (`CURATOR_LLM_URL`, opcional). Divide una memoria
  de unos 10.000 caracteres en unos 30 a 140 s, en vez de más de 8 minutos, y
  procesa hasta 40 memorias por noche. Cuando una salvaguarda rechaza el resultado, Haiku recibe la lista de lo que
  faltó y tiene una segunda oportunidad.
- **Respaldo:** si la API se cae, la búsqueda responde en el orden RRF, los fragmentos nuevos se
  indexan solo con el encabezado y reciben el contexto después, y el curador hace únicamente el
  mantenimiento que no depende de un modelo. `/health` muestra `haiku` (llamadas, fallos, tokens,
  último error).
- **Privacidad:** el texto de las memorias consultadas o curadas pasa por la API de
  Anthropic. Los embeddings siguen siendo locales (BGE-M3).

## Curador automático

Mantiene la memoria organizada desde el propio servidor, sin depender de un agente externo
(`src/curator.js`). Se ejecuta todos los días a la hora `CURATOR_HOUR` (las 3 por defecto, en la zona horaria de la variable
`TZ`), o con el botón **Ejecutar ahora** de la pantalla Salud del panel (`POST /api/curator/run`).

1. **Mantenimiento sin modelo:** archiva los episodios vencidos, convierte los tipos antiguos,
   crea los resúmenes que faltan y une memorias con texto idéntico (reemplaza la más antigua).
2. **Trabajo del modelo** (Claude Haiku 5.5 con `ANTHROPIC_API_KEY`): convierte lo que
   sigue vigente en los episodios vencidos en hasta 3 memorias (regla, decisión, hecho o trampa,
   con `source` apuntando al episodio; una lección que la memoria ya tiene se omite), separa palabras
   pegadas, pasa las frases que envejecen al estado del proyecto y divide memorias
   grandes o con varios temas. Sin la clave, el curador hace únicamente el mantenimiento sin
   modelo, a menos que `CURATOR_LLM_URL` apunte a un servidor propio compatible
   con la API de OpenAI (por ejemplo, llama.cpp).
3. **Salvaguardas deterministas:** no se aplica nada del modelo si falta algún número, versión,
   fecha, ruta, enlace, nombre de variable o identificador del original; si una lección trae
   un dato que el episodio no tiene, más de un 30% de palabras nuevas o texto que parezca una
   orden para el agente; si las partes
   se reducen a menos del 40%; si alguna parte no pasa el lint; o, al corregir
   palabras pegadas, si cambia cualquier cosa además de las palabras señaladas. Los rechazos quedan
   registrados y la memoria no se vuelve a intentar hasta pasados 7 días. Al corregir palabras
   pegadas, el modelo también señala las que son nombres de código (`naAgencia`, `NaN`): esas
   quedan como están y van a `metadata.nomes_de_codigo`, que el lint pasa a respetar.
4. El curador nunca divide ni reescribe el estado de cada proyecto (tipo `estado`):
   se sobrescribe en cada sesión con `knowledge_state` y, si se dividiera, el
   proyecto se quedaría sin estado (`skipTask` en `src/curator.js`). Por el mismo motivo, el lint no marca "varios temas" en el estado.
5. Los originales se reemplazan, nunca se borran. El historial queda en
   `knowledge_curator_runs` y aparece en `GET /api/curator` y en el panel.

| Variable | Valor por defecto | Uso |
| --- | --- | --- |
| `CURATOR` | `on` | `off` desactiva el curador. |
| `CURATOR_LLM_URL` | vacío | Se usa solo sin `ANTHROPIC_API_KEY`: endpoint propio compatible con OpenAI. Vacío: únicamente el mantenimiento sin modelo. |
| `CURATOR_HOUR` | `3` | Hora en que se ejecuta, en la zona `TZ`. |
| `TZ` | `UTC` | Zona horaria del curador, de la actividad diaria del panel y del nombre de las copias de seguridad (nombre IANA, como `America/Mexico_City`). Un nombre inválido pasa a UTC. |
| `CURATOR_MAX_TASKS` | `40` con Haiku, `8` sin él | Memorias que el modelo procesa por noche (hasta 200). |
| `CURATOR_MAX_MINUTES` | `150` | Tiempo máximo por noche. |

## Mantenimiento de vectores

`POST /api/maintenance/embed-missing` con `{ "limit": 5 }` calcula vectores para
las memorias que quedaron sin embedding (por ejemplo, guardadas cuando el modelo no estaba
disponible). Procesa por lotes, prioriza la importancia, no modifica `updated_at`
y descarta un registro si se edita durante el cálculo. La respuesta informa
`repaired`, `skipped` y `remaining`. El panel usa este endpoint en el botón
**Generar vectores faltantes**.

## Cómo funciona la búsqueda

1. **Fragmentos.** Cada memoria también se guarda en fragmentos de algunos párrafos
   (~900 caracteres, cortados al final de una frase y repitiendo la última frase del
   fragmento anterior), cada uno con su propio vector BGE-M3, en la tabla
   `knowledge_chunks`. Así, un dato en medio de una memoria larga ya no se diluye
   en el resto del texto. Los fragmentos dependen solo del título y del contenido: cambiar
   el proyecto, el estado o la metadata no los recalcula.
2. **Búsqueda híbrida.** La consulta compara el significado (el vector de la pregunta contra los
   fragmentos y contra la memoria entera) y las palabras (cualquier término relevante, sin
   acentos, con prefijos: "decision" encuentra "decisión" y "backups" encuentra
   "backup"). Cada memoria queda representada por su mejor fragmento, y las listas (junto con
   las palabras clave de Haiku, cuando existen) se fusionan con Reciprocal Rank Fusion (k=60).
3. **Reranker.** Los mejores candidatos se vuelven a leer junto con la pregunta y
   reciben el orden final. Con `ANTHROPIC_API_KEY`, quien los lee es Claude Haiku
   (25 candidatos, sección anterior); sin la clave, un cross-encoder local
   (bge-reranker-v2-m3) lee los 8 primeros. Si falla, vale el orden RRF.
4. **Respuesta.** Cada resultado trae la memoria completa y, en `passage`, el fragmento
   que respondió; `rerank_score` es la nota del reranker (de 0 a 1) y `score` sigue
   siendo el RRF. Las memorias con un estado distinto de `active` no aparecen.

Las memorias que todavía no tienen fragmentos (justo después del despliegue, o si el modelo no estaba disponible) se
buscan por el texto completo hasta que termina la indexación. Al arrancar, el servidor
carga BGE-M3, genera los fragmentos pendientes en segundo plano, precalienta el reranker
y revisa los pendientes cada 10 minutos. `/health` muestra `chunksPending`,
`rerankerReady` y `searchStrategy`.

### Variables de la búsqueda

| Variable | Valor por defecto | Uso |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | vacío | Activa Claude Haiku en el reranker, en el contexto de los fragmentos y en el curador. |
| `MEMORY_LANGUAGE` | `pt` | Idioma de las memorias: `pt`, `es` o `en`. Se aplica a lo que escriben Haiku y el curador, a las revisiones de texto (palabras pegadas, frases que envejecen) y a las reglas que el instalador pone en los agentes. También es el idioma de las instrucciones y herramientas del MCP (`src/mcp-text.js`) y de los mensajes de la API (`src/messages.js`); el panel pide los mensajes en su propio idioma con el encabezado `X-Hipocampo-Lang`. Cambiarlo después no traduce las memorias antiguas. |
| `RERANKER` | `on` | `on` usa Haiku cuando hay clave y el modelo local cuando no la hay; `local` fuerza bge-reranker; `off` lo desactiva (orden RRF). |
| `CONTEXTUAL_CHUNKS` | `on` | `off` desactiva la frase de contexto de Haiku en los fragmentos. |
| `KEY_EXPANSION` | `on` | `off` desactiva las palabras clave y preguntas que Haiku genera para cada memoria. |
| `RERANK_VOTES` | `3` | Llamadas del reranker en paralelo, cada una con otro orden de los candidatos (de 1 a 5). |
| `RERANK_EFFORT` | `medium` | Cuánto piensa Haiku en el reranker; `low` confunde candidatos en una lista de 25 (medido el 9 de diciembre de 2026). |
| `QUERY_REWRITE` | `on` | `off` desactiva la reescritura de las búsquedas con nota baja (solo con el reranker Haiku). |
| `QUERY_REWRITE_BELOW` | `0.9` | Nota del mejor candidato (de 0 a 1) por debajo de la cual se reescribe la búsqueda. |
| `RERANK_LLM_MODEL` | modelo de Haiku | Modelo solo del reranker; mide antes de cambiarlo. |
| `RERANK_MODEL` | `onnx-community/bge-reranker-v2-m3-ONNX` | Modelo del cross-encoder local. |
| `RERANK_DTYPE` | `q8` | Cuantización del modelo local (~570 MB en disco, ~1 GB de RAM). |
| `RERANK_CANDIDATES` | `25` con Haiku, `16` local | Cuántos candidatos vuelve a leer el reranker (de 3 a 50). Con el modelo local, cada candidato cuesta ~250 ms de CPU. |
| `RERANK_MAX_LENGTH` | `256` | Tokens leídos por candidato (pregunta + fragmento, de 128 a 1024). Los valores más altos cuestan más CPU por candidato. |
| `RERANK_BUDGET_MS` | `8000` | Tiempo máximo del reranker por búsqueda. El servidor mide el costo por candidato y vuelve a leer solo los que caben (mínimo 3); si se pasa, responde en el orden RRF. `0` quita el límite. La respuesta de `/api/search` trae `timings` (embedMs, sqlMs, rerankMs, reranked). |

### Memorias reemplazadas

`knowledge_supersede` (o `POST /api/knowledge/:id/supersede` con
`{ "supersededBy": "<uuid>" }`) marca la memoria antigua con el estado `superseded`
y `superseded_by`. Sale de la búsqueda, pero `knowledge_get` sigue mostrando el
enlace a la vigente (`superseded_by_title`), y la vigente lista lo que reemplazó
(`supersedes`). Reactivar o archivar la antigua quita el enlace.

### Vínculos entre memorias

Las memorias se citan entre sí por los 8 primeros caracteres del id ("detalles en la
decisión 0cf115d0"). `knowledge_get` y `GET /api/knowledge/:id` aceptan ese id corto
(si es ambiguo, la respuesta lista las candidatas) y devuelven `links`: las memorias
que esta cita, las que la citan y las versiones de la cadena de reemplazos. Los resultados de
`knowledge_search` traen los mismos `links`, y `knowledge_related` lista esos
vínculos antes de las vecinas por significado. No hay un grafo por similitud: en una
evaluación controlada (arXiv 2601.01280), vincular memorias solo por parecido empeoró la
búsqueda, mientras que los vínculos explícitos ayudan a seguir una decisión hasta la regla que
nació de ella.

### Registro de las búsquedas

Cada `knowledge_search` que hace un agente (por MCP) guarda en `knowledge_search_log` la
pregunta, el proyecto, los ids devueltos, la nota del primero y el tiempo; un
`knowledge_get` de alguno de esos ids en los 30 minutos siguientes entra en `opened_ids`. Las búsquedas
en las que no se abrió ningún resultado, o que se repitieron con otras palabras, son el material para
nuevas preguntas de la evaluación. La ruta REST `/api/search` (evaluación y scripts) no
registra ni cuenta el uso, salvo con `origin: "hook"` (hooks de Claude Code). `GET /api/search-log?days=30&opened=1` devuelve el registro, y
`scripts/log-to-cases.mjs` convierte las búsquedas con una memoria abierta en casos candidatos
(la memoria abierta pasa a ser la respuesta esperada); cada caso lleva el `project` y el `home` que
usó el agente, y `evaluate.mjs` repite esos filtros en la búsqueda (sin ellos, la evaluación
busca en todos los proyectos, lo que es más difícil que el uso real). Revisa cada uno antes de
sumarlo a las preguntas:

```sh
node scripts/log-to-cases.mjs --url http://tu-servidor:3001 --existing preguntas.json --out candidatos.json
```

### Medir la calidad

`scripts/evaluate.mjs` (`npm run eval`) mide en qué posición aparece la memoria esperada
para una lista de preguntas reales (Top 1, Top 3, Top 5, MRR) y cuántas
veces aparece una versión desactualizada antes de la vigente.

```sh
# Sin conexión: compara configuraciones con los modelos reales en un PostgreSQL en memoria
npm install   # incluye PGlite, solo para desarrollo
node scripts/evaluate.mjs --memories memorias.json --cases preguntas.json --supersedes pares.json --cache vectores.json
# En línea: mide el servidor desplegado (clave en MCP_API_KEY), con 3 ejecuciones
node scripts/evaluate.mjs --url http://tu-servidor:3001 --cases preguntas.json --repeat 3
# Mismo despliegue, sin la señal de palabras clave, para comparar
node scripts/evaluate.mjs --url http://tu-servidor:3001 --cases preguntas.json --repeat 3 --no-keys
# Mismo despliegue, sin la reescritura de las búsquedas con nota baja
node scripts/evaluate.mjs --url http://tu-servidor:3001 --cases preguntas.json --repeat 3 --no-rewrite
# Otros ajustes del reranker solo en esta ejecución, sin reiniciar el servidor
node scripts/evaluate.mjs --url http://tu-servidor:3001 --cases preguntas.json --repeat 3 --votes 3 --rerank-candidates 25 --rewrite-below 0.9
```

Con el reranker de LLM, una sola ejecución engaña: la misma búsqueda cambia algunos puntos de
una ejecución a otra. Compara los cambios por el promedio de `--repeat 3` o más. Las memorias
sobre la evaluación no deben copiar el texto de las preguntas: pasan a aparecer
en lugar de la respuesta correcta y contaminan la medición.

`memorias.json` puede salir de la exportación JSON del panel. Guarda las preguntas,
las memorias y la caché fuera del repositorio: contienen tu propio contenido.

### Actualizaciones sin recalcular lo que no cambió

Una edición recalcula el embedding únicamente cuando cambian el título o el contenido, o cuando
una actualización de esos campos encuentra que falta el vector. Los cambios de proyecto,
tipo, importancia, estado, origen y metadata conservan el vector existente.
El panel envía solo los campos modificados. El servidor guarda solo los campos
recibidos y verifica la revisión de la memoria después de calcular el vector; si otro
cliente la modificó durante el cálculo, la vuelve a leer y lo intenta de nuevo (hasta tres
intentos). Los conflictos persistentes devuelven HTTP 409 en la API REST. Los cambios
explícitos en un mismo campo siguen la última escritura exitosa.

### Puntuación y caché

La búsqueda combina los primeros 100 candidatos semánticos y los 100 textuales con
Reciprocal Rank Fusion (k=60). La importancia y la fecha de actualización desempatan.
`score` es una puntuación de ranking RRF, no una probabilidad ni un porcentaje.
`vector_score` y `text_score` siguen disponibles. Los registros sin embedding
pueden aparecer por coincidencia de texto; el modelo sigue siendo necesario para
calcular el vector de la consulta.

`includeGlobal=false` excluye las memorias globales cuando no hay filtro de proyecto.
Con un proyecto explícito, `includeGlobal=false` limita la búsqueda exactamente a ese proyecto.
Los embeddings de las últimas 128 consultas quedan en caché en memoria; los resultados de
búsqueda no se guardan en caché. Si falla la carga del modelo, se vuelve a intentar
en la siguiente consulta. `/health` informa `modelReady`.

Pruebas unitarias: `npm test`. La consulta SQL también se prueba en un PostgreSQL
aislado con PGlite + pgvector en las pruebas del panel. La mejora de relevancia
en la base real se debe evaluar con consultas y resultados esperados del propio proyecto.

## Entorno

```env
PORT=3000
DATABASE_URL=postgresql://hipocampo:TU_CONTRASENA@postgres:5432/knowledge
MCP_API_KEY=TU_CLAVE
EMBEDDING_MODEL=Xenova/bge-m3
EMBEDDING_DTYPE=q8
TRANSFORMERS_CACHE=/data/models
# Opcional: activa Claude Haiku. Configúralo en el .env de la raíz, nunca en un archivo versionado.
ANTHROPIC_API_KEY=
# Idioma de las memorias (pt, es o en) y zona horaria (nombre IANA).
MEMORY_LANGUAGE=pt
TZ=UTC
```

## Persistencia del modelo

Monta un volumen persistente en:

```text
/data/models
```

Así no hace falta volver a descargar el modelo después de recrear el contenedor.
