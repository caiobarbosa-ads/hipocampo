# Instalação local, MCP e manutenção

[English](instalacao.en.md) · **Português** · [Español](instalacao.es.md)

Detalhes que o [README](../README.pt-BR.md) resume. A instalação local usa `compose.local.yaml` (projeto `hipocampo-local`).

## Requisitos

- Docker com Docker Compose v2 funcionando. No Windows/macOS, Docker Desktop com containers Linux.
- Node.js 22 ou superior para o configurador; os serviços rodam em containers.
- Internet na primeira instalação para baixar imagens, dependências e o modelo BGE-M3.
- Espaço livre para imagens e modelo. Como ponto de partida, reserve 10 GB de disco e 8 GB de RAM para o Docker; o consumo depende da máquina e da base. Não é necessário ter GPU ou chave da OpenAI.

Você pode abrir esta pasta no Codex ou no Claude Code e enviar:

> Leia README.pt-BR.md e AGENTS.md. Ajude-me a instalar este projeto localmente usando compose.local.yaml. Verifique os pré-requisitos, gere minhas próprias credenciais, inicie os serviços e valide o painel e uma memória de teste. Preserve qualquer instalação existente e não exponha minhas senhas no chat.

## Endereços locais

| Serviço | Endereço local |
| --- | --- |
| Painel | http://localhost:3002 |
| Saúde do painel | http://localhost:3002/health |
| Saúde da API | http://localhost:3001/health |
| MCP Streamable HTTP | http://localhost:3001/mcp |

O banco não publica porta no computador. API e painel ficam vinculados a `127.0.0.1` no Compose local; um cliente remoto não consegue acessar esse endereço.

## Primeira memória

No painel, use **Nova memória**, preencha título e conteúdo fictícios e salve. A primeira gravação ou busca baixa e carrega o modelo BGE-M3 e pode demorar vários minutos. Se o painel informar timeout, acompanhe os logs e verifique se a memória foi criada antes de repetir.

```sh
docker compose -f compose.local.yaml logs --tail=100 app
```

`modelReady: false` em `/health` antes do primeiro uso é esperado: o modelo carrega sob demanda.

## Conectar um assistente por MCP

Use um cliente compatível com **Streamable HTTP**, URL `http://localhost:3001/mcp` e cabeçalho `Authorization: Bearer <MCP_API_KEY do seu .env>`. A chave MCP é diferente da senha de login do painel. O cliente deve rodar na mesma máquina ou ter acesso de rede configurado conscientemente; `localhost` dentro de outro container aponta para aquele container. Guarde a chave no mecanismo de segredos do cliente; não cole em repositórios ou conversas.

`node integrations/claude-code/install.mjs` instala (ou atualiza) cinco hooks no Claude Code, no Codex e no Antigravity que existirem na máquina (ou só nos nomeados: `claude`, `codex`, `antigravity`), guardando a versão anterior de cada arquivo ao lado. Claude Code: `~/.claude/hooks` e `settings.json`. Codex: `~/.codex/hooks` e `hooks.json`; abra o Codex, rode `/hooks` e confie neles uma vez. Antigravity: `~/.gemini/config/hooks` e `hooks.json` (chave `knowledge`); como ele não tem evento por mensagem, a busca roda no `PreInvocation` só quando a mensagem do usuário muda.

- **SessionStart** (também depois de `/compact` e `/clear`): diz ao agente qual é o projeto dele e coloca o estado e as memórias essenciais no contexto.
- **SessionStart, regras globais**: num texto separado, entrega as regras globais escolhidas na tela **Regras globais** do painel. O Claude Code corta cada hook em 10.000 caracteres, e com dois textos as regras nunca tiram o espaço do estado do projeto.
- **SubagentStart**: passa o projeto e os essenciais aos subagentes.
- **UserPromptSubmit**: a cada mensagem, faz a busca rápida (`fast`, `compact`, `home` = projeto) e mostra até 3 memórias com nota ≥ 0,6 (`KNOWLEDGE_HOOK_MIN_SCORE`) ou, com o reranker local, o primeiro resultado quando ele fica muito à frente do segundo (`KNOWLEDGE_HOOK_MIN_LEAD`, 8), sem repetir na mesma sessão; não mostra nada se o servidor passar de 4 s.
- **Stop**: se a sessão mudou arquivos ou fez commit sem gravar `knowledge_state` com `content`, pede uma vez para gravar onde parou.

Os hooks leem a chave da variável de ambiente `KNOWLEDGE_MCP_TOKEN` (nunca de arquivo), o endereço de `KNOWLEDGE_URL` (no Codex e no Antigravity o instalador grava `--url=` no comando) e o projeto de um arquivo `.knowledge-project` na raiz do repositório ou, sem ele, do nome da pasta. Sem chave ou com o servidor fora, não fazem nada. Testes: `node --test integrations/claude-code/hooks.test.mjs`.

### PC novo: aba Instalação do painel

Num computador novo basta instalar o Claude Code, o Codex, o Antigravity e o Node.js 22+. Na aba **Instalação** do painel, use **Copiar pedido** e cole o texto em qualquer um dos três. O agente pede para você clicar em **Copiar chave**; a chave vai só para a área de transferência, e ele a grava na variável `KNOWLEDGE_MCP_TOKEN` do usuário sem mostrá-la. Depois ele baixa `install.mjs` de `/api/install/install.mjs` (com o Bearer) e roda `node install.mjs --setup --url=<servidor>`, que:

- baixa os hooks e as regras da memória do mesmo servidor, no idioma de `MEMORY_LANGUAGE`, numa pasta temporária (a imagem da API leva `integrations/claude-code` pelo contexto extra `integrations` do Compose);
- conecta o MCP: Claude Code por `claude mcp add` no escopo do usuário, Codex com `url` e `bearer_token_env_var` no `config.toml`, Antigravity com `mcp-remote` no `mcp_config.json`;
- grava `KNOWLEDGE_URL` no `settings.json` do Claude Code, instala os hooks e acrescenta as regras da memória ao `CLAUDE.md`, ao `AGENTS.md` do Codex e a `rules/knowledge-memory.md` do Antigravity, só se ainda não houver uma seção do MCP `knowledge`;
- testa o servidor. Rodar de novo só atualiza e guarda cópia do que muda.

Rodado à mão num terminal, `node integrations/claude-code/install.mjs --setup` pergunta o endereço e a chave que faltarem. A chave não aparece ao digitar e fica guardada nas variáveis de ambiente do usuário (Windows) ou numa linha `export` do `~/.zshrc` ou `~/.bashrc`.

O endereço do pedido vem de `KNOWLEDGE_PUBLIC_URL` no `.env` (vazio: porta 3001 do mesmo host do painel). No fim, reinicie os três programas e, no Codex, confie nos hooks com `/hooks`.

## Dados e funcionamento

```text
painel → API Node (embeddings BGE-M3) → PostgreSQL + pgvector
   └─────────────────────────────────→ leituras e backup
```

- `app/`: API REST e MCP, BGE-M3 local, vetores de 1024 dimensões, busca textual e vetorial por RRF, reranker (Claude Haiku 5.5 com chave, senão local) e curador diário. Detalhes em [app/README.pt-BR.md](../app/README.pt-BR.md).
- `dashboard/`: painel com as telas **Memórias**, **Saúde**, **Backup** e **Instalação**. Detalhes em [dashboard/README.pt-BR.md](../dashboard/README.pt-BR.md).
- `postgres-data`: volume Docker com suas memórias. É o estado persistente essencial.
- `models-data`: cache Docker dos modelos; pode ser baixado novamente.
- O schema é criado automaticamente na inicialização, só por acréscimo. Uma instalação nova começa vazia.

## Parar e atualizar

```sh
# Parar sem apagar suas memórias
docker compose -f compose.local.yaml down

# Iniciar novamente ou reconstruir após uma atualização
docker compose -f compose.local.yaml up -d --build
```

Não use `down -v` para manutenção: ele remove os volumes e apaga suas memórias. Exporte um backup na tela Backup antes de mudanças importantes. Não altere a senha do PostgreSQL no `.env` esperando que um volume já inicializado seja atualizado automaticamente.

## Problemas comuns

| Sintoma | O que conferir |
| --- | --- |
| Docker não conecta | Abra o Docker Desktop e aguarde o mecanismo iniciar. |
| Porta 3001/3002 ocupada | Ajuste apenas a porta do lado esquerdo do mapeamento em `compose.local.yaml`. |
| Login inválido | Use `DASHBOARD_PASSWORD`, não `MCP_API_KEY`. |
| Modelo demora ou falha | Confira internet, espaço, memória disponível e logs do serviço `app`. |
| Banco não autentica | Confira se o volume já existia e se as credenciais correspondem às usadas na criação. Preserve os dados. |

```sh
docker compose -f compose.local.yaml logs --tail=100 postgres app dashboard
```

## Desenvolvimento e validação

```sh
cd app
npm ci
npm test
cd ../dashboard
npm ci
npx playwright install chromium firefox
npm test
```

Os testes do navegador usam dados fictícios; o ranking usa PostgreSQL/PGlite isolado. Eles não validam o download real do BGE-M3 nem uma implantação em produção. No Linux, o Playwright pode solicitar bibliotecas adicionais do sistema.
