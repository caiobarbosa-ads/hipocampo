# Hipocampo: servidor (API e MCP)

[English](README.md) · **Português** · [Español](README.es.md)

API REST e servidor MCP do Hipocampo, com embeddings locais BGE-M3.

- sem OpenAI API para embeddings
- multilíngue
- 1024 dimensões
- PostgreSQL + pgvector
- busca híbrida vetor + full-text
- MCP remoto protegido por Bearer Token

## Ferramentas MCP

| Ferramenta | Uso |
| --- | --- |
| `knowledge_search` | Busca híbrida (significado, texto e as palavras-chave e perguntas de cada memória) com filtros de projeto, tipo e globais. Cada resultado traz `rerank_score` e `links`. |
| `knowledge_get` | Registro completo pelo id inteiro ou pelos 8 primeiros caracteres (como as memórias citam umas às outras), com `links`. |
| `knowledge_list` | Lista sem consulta, por atualização, importância ou criação, com trecho de 280 caracteres. Ideal para retomar um projeto. |
| `knowledge_related` | Primeiro as ligações explícitas (cita, é citada, substitui, foi substituída; campo `relation`), depois as memórias mais parecidas pelo significado (`relation: "parecida"`). |
| `knowledge_write` | Grava uma memória com tipo, `summary` e `tags`. Se houver vizinha com similaridade ≥ 0,88 no mesmo projeto, não grava e responde `action: "needs_decision"` com as candidatas; o agente reenvia com `decision` (`update:<id>`, `supersede:<id>`, `create` ou `noop`). Devolve `warnings` do lint. |
| `knowledge_update` | Atualiza só os campos enviados (detalhes abaixo); `verified: true` registra que a memória foi conferida. |
| `knowledge_state` | Lê ou grava o estado do projeto (uma memória `estado` por projeto, sobrescrita). Sem `content`, devolve o estado e as memórias essenciais. |
| `knowledge_review` | Fila de curadoria com motivo e ação sugerida (detalhes abaixo). |

Clientes MCP precisam reconectar para enxergar ferramentas novas. `GET /api/state/:project`
devolve o mesmo que `knowledge_state` sem `content`, para scripts e para o hook do Claude Code
(veja `integrations/claude-code`).

`knowledge_search` aceita `home` (o projeto de quem busca): todos os projetos continuam na
busca, mas os do `home` ganham um bônus pequeno (`HOME_BOOST` em `src/search.js`, decide só
empates) e os resultados de outro projeto vêm com `other_project: true`. `project` continua
restringindo a um projeto e ao global. Por padrão o MCP devolve resultados curtos (id curto,
título, resumo, trecho de até 600 caracteres, `score`); `detail: "full"` traz o registro
inteiro com `links`. O servidor manda `instructions` na conexão MCP (regras de uso, que o
Claude Code põe no prompt de sistema). Nomes de projeto são normalizados (minúsculas, sem
acento, hífen no lugar de espaço) na gravação, na busca e no estado; `PROJECT_ALIASES`
(`antigo=novo,outro=novo`, no `.env`) junta nomes que os agentes inventaram para um projeto
existente, e gravar num projeto que ainda não existe devolve o aviso `new_project` com os
parecidos.

`/api/search` aceita também `fast: true` (1 voto do reranker, 25 candidatos, sem reescrita e
orçamento de `FAST_BUDGET_MS`, padrão 10000 ms; passou disso, volta na ordem RRF), `compact: true`
e `origin: "hook"`, que grava a busca no registro como `source = hook`, com o `home`.

## Organização contínua da memória

Quem escreve e organiza no dia a dia são os agentes. Na gravação, o servidor
aplica regras fixas (`src/quality.js`) e devolve candidatas para decisão
(`src/memory.js`), no estilo de memórias de agente como Mem0, Zep e Letta. O
modelo de linguagem (Claude Haiku, seção abaixo) entra só na busca e no curador
noturno.

- **Tipos fechados:** `regra`, `decisao`, `fato`, `armadilha`, `estado` e
  `episodio`. Os tipos antigos continuam aceitos como apelidos (`decision` vira
  `decisao`, `bug` vira `armadilha` etc.) e aparecem na fila como "tipo antigo".
- **Colunas de qualidade:** `summary`, `tags`, `valid_from`,
  `verified_at`, `expires_at` (episódios vencem em 45 dias), `retrieval_count`
  e `last_retrieved_at`.
- **Lint na gravação:** recusa acima de 6.000 caracteres e avisa sobre memória
  longa, palavras grudadas, frases que envelhecem fora de episódio/estado, falta
  de data absoluta e vários assuntos na mesma memória.
- **Contexto nos trechos:** cada trecho é indexado com o cabeçalho
  `projeto · tipo · título — resumo [tags]` (Contextual Retrieval sem LLM).
  Mudar esses campos reindexa os trechos.
- **Ordenação:** sobre o RRF e o reranker entra um peso pequeno. Regras,
  decisões e armadilhas sobem um pouco, a importância conta, episódios descem e
  episódios vencidos descem bastante. Os resultados trazem `age_days`, `stale`
  (sem confirmação há 90 dias) e `expired`.
- **Fila de curadoria** (`knowledge_review` e `GET /api/review`): memórias
  grandes ou com vários assuntos, palavras grudadas, frases que envelhecem,
  duplicatas (≥ 0,9), possíveis contradições (≥ 0,8 com números ou versões
  diferentes), tipo antigo, episódio vencido, sem confirmação há 90 dias, nunca
  usada em 60 dias, sem vetor e mais de um estado por projeto. O painel mostra a
  fila em **Saúde da memória**.
- O painel (`POST /api/knowledge`) nunca é bloqueado pela decisão: a pessoa
  já vê as parecidas. As regras que o instalador entrega aos agentes estão em
  [integrations/claude-code/regras-knowledge.md](../integrations/claude-code/regras-knowledge.md)
  (e nas versões `.es.md` e `.en.md`).

## Claude Haiku (opcional)

Sem chave, tudo funciona com modelos locais. Com `ANTHROPIC_API_KEY` configurada (a sua
própria chave, no `.env` do servidor, nunca no código), o Claude Haiku 5.5 (`src/haiku.js`,
SDK oficial `@anthropic-ai/sdk`) faz o trabalho de linguagem, e as chamadas são cobradas na
sua conta da Anthropic:

- **Reranker:** relê de uma vez os `RERANK_CANDIDATES` melhores (padrão 25) e dá nota de 0 a 10
  a cada um. O
  reranker local não é carregado (libera cerca de 1 GB de RAM).
  `RERANKER=local` volta ao bge-reranker e `RERANKER=off` desliga.
  Cada candidato chega inteiro (até 2.600 caracteres) e começa com
  `projeto · tipo · título — resumo`, para o modelo separar projetos de nome parecido.
  A API não aceita `temperature` nesses modelos, então a ordem varia um pouco entre
  rodadas, e uma lista longa favorece quem aparece primeiro. O padrão
  é `RERANK_VOTES=3`: três chamadas em paralelo, cada uma lendo os candidatos numa
  ordem diferente, com a média das notas (Korikov et al., EMNLP 2025). O tempo fica
  quase igual e o custo triplica; `RERANK_VOTES=1` volta a uma chamada (o máximo é 5). `RERANK_LLM_MODEL` troca o modelo só do reranker (por
  exemplo `claude-sonnet-5-5`, cerca de 20 vezes mais caro); meça antes de mudar.
- **Contexto dos trechos (Contextual Retrieval):** uma chamada por memória escreve uma
  frase que situa cada trecho na memória inteira. A frase entra no vetor e no índice
  textual do trecho. `CONTEXTUAL_CHUNKS=off` desliga.
- **Palavras-chave e perguntas:** uma chamada por memória escreve
  de 8 a 20 palavras-chave (sinônimos, siglas por extenso, nomes em inglês) e de 3 a 6
  perguntas que ela responde (técnica doc2query, "key expansion" do LongMemEval). O
  texto fica na tabela derivada `knowledge_keys`, nunca na memória, e entra na busca
  como um terceiro sinal do RRF (por significado) e como mais uma unidade do índice
  textual. Resolve perguntas feitas com outras palavras, como "revisão de qualidade"
  para uma memória que só diz "QA". É gerado em segundo plano depois dos trechos e
  refeito quando o texto muda. `KEY_EXPANSION=off` desliga; `/health` mostra
  `keysPending`.
- **Reescrita da busca:** quando a melhor nota do reranker fica
  abaixo de `QUERY_REWRITE_BELOW` (padrão 0,9), sinal de que nada achado responde com clareza, o
  Haiku escreve até 3 outras formas da pergunta (sinônimos e siglas, o conceito ou a
  ferramenta procurada e uma afirmação como a memória estaria escrita), os candidatos
  de cada uma se juntam aos primeiros e tudo é relido contra a pergunta original. A
  segunda leitura só substitui a primeira se achar algo melhor. Cada reescrita
  acrescenta cerca de 3 a 5 s à busca.
- **Por que esses padrões:** numa avaliação com 38 perguntas reais e 3 rodadas alternadas,
  2 votos, 15 candidatos e reescrita abaixo de 0,6 deram Top1 85%, Top3 96% e MRR 0,90
  em 2,4 s; 3 votos, 25 candidatos e reescrita abaixo de 0,9 juntos deram Top1 91%, Top3
  100% e MRR 0,95 em 3,7 s. Cada ajuste sozinho mudava pouco; o ganho veio da combinação.
  Os padrões priorizam qualidade, não custo. Para gastar menos, use `RERANK_VOTES=1`,
  `RERANK_CANDIDATES=15` ou `QUERY_REWRITE=off`, e meça na sua base com `npm run eval`.
  `timings.rewrites` e `timings.rewriteUsed` mostram o que aconteceu em cada busca.
- **Curador:** usa o Haiku com esforço alto no lugar de um LLM local (`CURATOR_LLM_URL`, opcional). Divide uma memória
  de cerca de 10 mil caracteres em cerca de 30 a 140 s, em vez de mais de 8 minutos, e
  trata até 40 memórias por noite. Quando a trava recusa, o Haiku recebe a lista do que
  faltou e tem uma segunda chance.
- **Reserva:** se a API cair, a busca responde na ordem RRF, os trechos novos são
  indexados só com o cabeçalho e ganham o contexto depois, e o curador faz só a
  manutenção sem modelo. A `/health` mostra `haiku` (chamadas, falhas, tokens,
  último erro).
- **Privacidade:** o texto das memórias consultadas ou curadas passa pela API da
  Anthropic. Os embeddings continuam locais (BGE-M3).

## Curador automático

Mantém a memória organizada de dentro do servidor, sem depender de agente externo
(`src/curator.js`). Roda todo dia às `CURATOR_HOUR` (padrão 3h, no fuso da variável
`TZ`), ou pelo botão **Rodar agora** na tela Saúde do painel (`POST /api/curator/run`).

1. **Manutenção sem modelo:** arquiva episódios vencidos, converte tipos antigos,
   cria resumos que faltam e junta memórias com texto idêntico (substitui a mais velha).
2. **Trabalho do modelo** (Claude Haiku 5.5 com `ANTHROPIC_API_KEY`): transforma o que
   continua valendo nos episódios vencidos em até 3 memórias (regra, decisão, fato ou armadilha,
   com `source` apontando para o episódio; lição que a memória já tem é pulada), separa palavras
   grudadas, tira frases que envelhecem para o estado do projeto e divide memórias
   grandes ou com vários assuntos. Sem a chave, o curador faz só a manutenção sem
   modelo, a não ser que `CURATOR_LLM_URL` aponte para um servidor próprio compatível
   com a API da OpenAI (por exemplo, llama.cpp).
3. **Travas determinísticas:** nada do modelo é aplicado se faltar algum número, versão,
   data, caminho, link, nome de variável ou identificador do original; se uma lição trouxer
   um dado que o episódio não tem, mais de 30% de palavras novas ou texto que pareça uma ordem
   para o agente; se as partes
   encolherem para menos de 40%; se alguma parte falhar no lint; ou, na correção de
   palavras grudadas, se mudar qualquer coisa além das palavras apontadas. Recusas ficam
   registradas e a memória só é tentada de novo depois de 7 dias. Na correção de palavras
   grudadas o modelo também aponta as que são nomes de código (`naAgencia`, `NaN`): essas
   ficam como estão e vão para `metadata.nomes_de_codigo`, que o lint passa a respeitar.
4. O estado de cada projeto (tipo `estado`) nunca é dividido nem reescrito pelo
   curador: ele é sobrescrito a cada sessão por `knowledge_state` e, dividido, o
   projeto ficaria sem estado (`skipTask` em `src/curator.js`). Pelo mesmo motivo o lint não marca "vários assuntos" no estado.
5. Originais são substituídas, nunca apagadas. O histórico fica em
   `knowledge_curator_runs` e aparece em `GET /api/curator` e no painel.

| Variável | Padrão | Uso |
| --- | --- | --- |
| `CURATOR` | `on` | `off` desliga o curador. |
| `CURATOR_LLM_URL` | vazio | Só é usado sem `ANTHROPIC_API_KEY`: endpoint próprio compatível com OpenAI. Vazio: só a manutenção sem modelo. |
| `CURATOR_HOUR` | `3` | Hora em que roda, no fuso `TZ`. |
| `TZ` | `UTC` | Fuso do curador, da atividade diária do painel e do nome dos backups (nome IANA, como `America/Mexico_City`). Nome inválido vira UTC. |
| `CURATOR_MAX_TASKS` | `40` com Haiku, `8` sem | Memórias tratadas pelo modelo por noite (até 200). |
| `CURATOR_MAX_MINUTES` | `150` | Tempo máximo por noite. |

## Manutenção de vetores

`POST /api/maintenance/embed-missing` com `{ "limit": 5 }` calcula vetores para
memórias que ficaram sem embedding (por exemplo, gravadas quando o modelo estava
indisponível). Processa em lotes, prioriza importância, não altera `updated_at`
e desiste de um registro editado durante o cálculo. A resposta informa
`repaired`, `skipped` e `remaining`. O painel usa esse endpoint no botão
**Gerar vetores faltantes**.

## Como a busca funciona

1. **Trechos.** Cada memória também é guardada em trechos de alguns parágrafos
   (~900 caracteres, cortados em fim de frase, repetindo a última frase do
   trecho anterior), cada um com vetor BGE-M3 próprio, na tabela
   `knowledge_chunks`. Um fato no meio de uma memória longa deixa de ser diluído
   pelo resto do texto. Os trechos dependem só do título e do conteúdo: mudar
   projeto, status ou metadata não os recalcula.
2. **Busca híbrida.** A consulta compara significado (vetor da pergunta contra os
   trechos e contra a memória inteira) e palavras (qualquer termo relevante, sem
   acento, com prefixos: "decisao" encontra "decisão" e "backups" encontra
   "backup"). Cada memória é representada pelo seu melhor trecho, e as listas (junto com
   as palavras-chave do Haiku, quando existem) são fundidas por Reciprocal Rank Fusion (k=60).
3. **Reranker.** Os melhores candidatos são relidos junto com a pergunta e
   ganham a ordem final. Com `ANTHROPIC_API_KEY`, quem relê é o Claude Haiku
   (25 candidatos, seção acima); sem a chave, um cross-encoder local
   (bge-reranker-v2-m3) relê os 8 primeiros. Se ele falhar, vale a ordem RRF.
4. **Resposta.** Cada resultado traz a memória completa e, em `passage`, o trecho
   que respondeu; `rerank_score` é a nota do reranker (0 a 1) e `score` continua
   sendo o RRF. Memórias com status diferente de `active` não aparecem.

Memórias ainda sem trechos (logo após o deploy, ou se o modelo estava fora) são
buscadas pelo texto inteiro até a indexação terminar. Ao subir, o servidor
carrega o BGE-M3, gera os trechos pendentes em segundo plano, aquece o reranker
e revisa pendências a cada 10 minutos. `/health` mostra `chunksPending`,
`rerankerReady` e `searchStrategy`.

### Variáveis da busca

| Variável | Padrão | Uso |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | vazio | Liga o Claude Haiku no reranker, no contexto dos trechos e no curador. |
| `MEMORY_LANGUAGE` | `pt` | Idioma das memórias: `pt`, `es` ou `en`. Vale para o que o Haiku e o curador escrevem, para as checagens de texto (palavras grudadas, frases que envelhecem) e para as regras que o instalador põe nos agentes. É também o idioma das instruções e ferramentas do MCP (`src/mcp-text.js`) e das mensagens da API (`src/messages.js`); o painel pede as mensagens no próprio idioma pelo cabeçalho `X-Hipocampo-Lang`. Mudar depois não traduz as memórias antigas. |
| `RERANKER` | `on` | `on` usa o Haiku quando há chave e o modelo local quando não há; `local` força o bge-reranker; `off` desliga (ordem RRF). |
| `CONTEXTUAL_CHUNKS` | `on` | `off` desliga a frase de contexto do Haiku nos trechos. |
| `KEY_EXPANSION` | `on` | `off` desliga as palavras-chave e perguntas geradas pelo Haiku para cada memória. |
| `RERANK_VOTES` | `3` | Chamadas do reranker em paralelo, cada uma com outra ordem dos candidatos (1 a 5). |
| `RERANK_EFFORT` | `medium` | Quanto o Haiku pensa no reranker; `low` confunde candidatos numa lista de 25 (medido em 09/12/2026). |
| `QUERY_REWRITE` | `on` | `off` desliga a reescrita das buscas com nota baixa (só com o reranker Haiku). |
| `QUERY_REWRITE_BELOW` | `0.9` | Nota do melhor candidato (0 a 1) abaixo da qual a busca é reescrita. |
| `RERANK_LLM_MODEL` | modelo do Haiku | Modelo só do reranker; meça antes de trocar. |
| `RERANK_MODEL` | `onnx-community/bge-reranker-v2-m3-ONNX` | Modelo do cross-encoder local. |
| `RERANK_DTYPE` | `q8` | Quantização do modelo local (~570 MB em disco, ~1 GB de RAM). |
| `RERANK_CANDIDATES` | `25` com Haiku, `16` local | Quantos candidatos o reranker relê (3 a 50). No modelo local, cada candidato custa ~250 ms de CPU. |
| `RERANK_MAX_LENGTH` | `256` | Tokens lidos por candidato (pergunta + trecho, 128 a 1024). Valores maiores custam mais CPU por candidato. |
| `RERANK_BUDGET_MS` | `8000` | Tempo máximo do reranker por busca. O servidor mede o custo por candidato e relê só quantos cabem (mínimo 3); se passar, responde na ordem RRF. `0` desliga o limite. A resposta de `/api/search` traz `timings` (embedMs, sqlMs, rerankMs, reranked). |

### Memórias substituídas

`knowledge_supersede` (ou `POST /api/knowledge/:id/supersede` com
`{ "supersededBy": "<uuid>" }`) marca a memória antiga com status `superseded`
e `superseded_by`. Ela sai da busca, mas `knowledge_get` continua mostrando o
link para a vigente (`superseded_by_title`) e a vigente lista o que substituiu
(`supersedes`). Reativar ou arquivar a antiga remove o link.

### Ligações entre memórias

As memórias citam umas às outras pelos 8 primeiros caracteres do id ("detalhes na
decisão 0cf115d0"). `knowledge_get` e `GET /api/knowledge/:id` aceitam esse id curto
(se ele for ambíguo, a resposta lista as candidatas) e devolvem `links`: as memórias
que esta cita, as que a citam e as versões da cadeia de substituição. Os resultados de
`knowledge_search` trazem os mesmos `links`, e `knowledge_related` lista essas
ligações antes das vizinhas por significado. Não há grafo por similaridade: em
avaliação controlada (arXiv 2601.01280), ligar memórias só por semelhança piorou a
busca, enquanto ligações explícitas ajudam a seguir uma decisão até a regra que dela
nasceu.

### Registro das buscas

Cada `knowledge_search` feito por um agente (via MCP) grava em `knowledge_search_log` a
pergunta, o projeto, os ids devolvidos, a nota do primeiro e o tempo; um
`knowledge_get` de um desses ids nos 30 minutos seguintes entra em `opened_ids`. Buscas
sem nenhum resultado aberto, ou repetidas com outras palavras, são o material para
novas perguntas da avaliação. A rota REST `/api/search` (avaliação e scripts) não
grava nem conta uso, salvo com `origin: "hook"` (hooks do Claude Code). `GET /api/search-log?days=30&opened=1` devolve o registro, e
`scripts/log-to-cases.mjs` transforma as buscas com memória aberta em casos candidatos
(a memória aberta vira a resposta esperada); cada caso leva o `project` e o `home` que o
agente usou, e o `evaluate.mjs` repete esses filtros na busca (sem eles a avaliação
procura em todos os projetos, mais difícil que o uso real). Revise cada um antes de
juntar às perguntas:

```sh
node scripts/log-to-cases.mjs --url http://seu-servidor:3001 --existing perguntas.json --out candidatos.json
```

### Medir a qualidade

`scripts/evaluate.mjs` (`npm run eval`) mede em que posição a memória esperada
aparece para uma lista de perguntas reais (Top 1, Top 3, Top 5, MRR) e quantas
vezes uma versão desatualizada aparece antes da vigente.

```sh
# Offline: compara configurações com os modelos reais em PostgreSQL em memória
npm install   # inclui PGlite, só para desenvolvimento
node scripts/evaluate.mjs --memories memorias.json --cases perguntas.json --supersedes pares.json --cache vetores.json
# Online: mede o servidor implantado (chave em MCP_API_KEY), com 3 rodadas
node scripts/evaluate.mjs --url http://seu-servidor:3001 --cases perguntas.json --repeat 3
# Mesmo deploy, sem o sinal de palavras-chave, para comparar
node scripts/evaluate.mjs --url http://seu-servidor:3001 --cases perguntas.json --repeat 3 --no-keys
# Mesmo deploy, sem a reescrita das buscas com nota baixa
node scripts/evaluate.mjs --url http://seu-servidor:3001 --cases perguntas.json --repeat 3 --no-rewrite
# Outros ajustes do reranker só nesta rodada, sem reiniciar o servidor
node scripts/evaluate.mjs --url http://seu-servidor:3001 --cases perguntas.json --repeat 3 --votes 3 --rerank-candidates 25 --rewrite-below 0.9
```

Com o reranker de LLM, uma rodada só engana: a mesma busca muda alguns pontos de
uma rodada para outra. Compare mudanças pela média de `--repeat 3` ou mais. Memórias
sobre a avaliação não devem copiar o texto das perguntas: elas passam a ser achadas
no lugar da resposta certa e contaminam a medição.

`memorias.json` pode vir da exportação JSON do painel. Guarde perguntas,
memórias e cache fora do repositório: contêm o seu conteúdo.

### Atualizações sem recalcular o que não mudou

A edição recalcula o embedding somente quando título/conteúdo mudam ou quando
uma atualização desses campos encontra um vetor ausente. Alterações em projeto,
tipo, importância, status, origem e metadata preservam o vetor existente.
O painel envia apenas os campos alterados. O servidor grava somente os campos
recebidos e verifica a revisão da memória depois de calcular o vetor; se outro
cliente a alterou durante o cálculo, refaz a leitura e tenta novamente (até três
tentativas). Conflitos persistentes retornam HTTP 409 na API REST. Alterações
explícitas no mesmo campo continuam seguindo a última gravação bem-sucedida.

### Pontuação e cache

A busca combina os primeiros 100 candidatos semânticos e 100 textuais por
Reciprocal Rank Fusion (k=60). Importância e atualização resolvem empates.
`score` é uma pontuação de ranking RRF, não uma probabilidade nem percentual.
`vector_score` e `text_score` continuam disponíveis. Registros sem embedding
podem aparecer pela correspondência textual; o modelo continua necessário para
calcular o vetor da consulta.

`includeGlobal=false` exclui memórias globais quando não há filtro de projeto.
Com projeto explícito, `includeGlobal=false` restringe a busca exatamente a esse projeto.
Embeddings das últimas 128 consultas ficam em cache em memória; resultados de
busca não são armazenados em cache. Falhas no carregamento do modelo permitem
nova tentativa na próxima consulta. `/health` informa `modelReady`.

Teste unitário: `npm test`. A consulta SQL também é exercitada em PostgreSQL
isolado via PGlite + pgvector nos testes do dashboard. A melhora de relevância
na base real deve ser avaliada com consultas e resultados esperados do projeto.

## Ambiente

```env
PORT=3000
DATABASE_URL=postgresql://hipocampo:SUA_SENHA@postgres:5432/knowledge
MCP_API_KEY=SUA_CHAVE
EMBEDDING_MODEL=Xenova/bge-m3
EMBEDDING_DTYPE=q8
TRANSFORMERS_CACHE=/data/models
# Opcional: liga o Claude Haiku. Configure no .env da raiz, nunca em arquivo versionado.
ANTHROPIC_API_KEY=
# Idioma das memórias (pt, es ou en) e fuso horário (nome IANA).
MEMORY_LANGUAGE=pt
TZ=UTC
```

## Persistência do modelo

Monte um volume persistente em:

```text
/data/models
```

Assim o modelo não precisa ser baixado novamente após recriar o container.
