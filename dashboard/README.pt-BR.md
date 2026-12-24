# Hipocampo: painel

[English](README.md) · **Português** · [Español](README.es.md)

Para instalar o projeto completo em uma base nova, comece pelo [README principal](../README.pt-BR.md).
Ele inclui o PostgreSQL, a API de embeddings e o painel em `compose.local.yaml`.

## Arquitetura do frontend

HTML, CSS e JavaScript nativos servidos por Express, sem React, TypeScript nem bundler.
Fontes e scripts são locais, sem CDN. API REST/MCP, BGE-M3 e PostgreSQL/pgvector
continuam em serviços separados.

| Arquivo | Papel |
|---|---|
| `src/dashboard.html` | Casca: login, cabeçalho com a navegação (gaveta lateral em telas estreitas), gaveta do editor, paleta e aviso |
| `src/app.js` | Rotas por hash, telas, editor, paleta, atalhos e chamadas à API |
| `src/i18n.js` | Idiomas do painel (pt, es, en): dicionário, escolha do idioma e pedido de instalação |
| `src/app.css` | Tokens, fontes, layout e componentes das telas |
| `src/index.js` | Servidor Express, autenticação e API do painel |

## Telas

A busca fica no MCP e na API (`/api/search`); o painel não a chama.

- **Memórias** (`#/memorias`, tela inicial, e `#/memorias/<id>`): lista com filtros (texto, projeto, tipo,
  situação, ordem), exportação do recorte em JSON ou Markdown e o leitor ao lado: editar,
  confirmar que vale (`verified: true`), arquivar ou reativar, **Substituída por…** (a
  paleta escolhe a vigente), relacionadas por vetor, detalhes e histórico de versões.
- **Regras globais** (`#/regras`): como cada regra do projeto `global` chega aos agentes no início da
  sessão (inteira, só o título ou não enviar), o espaço usado e o texto exato que o agente recebe.
- **Saúde** (`#/saude`): nota de saúde, fila de curadoria em abas por problema e por
  projeto (abrir, manter uma de duas duplicatas, confirmar), curador automático (modelo,
  agenda, última execução, **Rodar agora**) e sistema (API, latência, modelo de vetores,
  reranker, trechos pendentes, **Gerar vetores faltantes**) e o aviso de backup recente.
- **Backup** (`#/backup`): exportar o banco inteiro e restaurar um arquivo `.dump` (detalhes abaixo).
- **Instalação** (`#/instalacao`): pedido pronto para colar no Claude Code, no Codex ou no
  Antigravity e botão **Copiar chave**, para conectar um computador novo à memória.

Editor em gaveta lateral (tipos fixos com explicação, resumo, tags, importância, origem e
metadata), Ctrl S salva e Esc pede confirmação antes de descartar texto. Paleta Ctrl K para
telas, ações e memórias por título. Atalhos: `1`, `2` e `3` trocam de tela, `N` cria memória e
`/` foca a busca; não disparam enquanto se digita.

## Idiomas

O painel fala português, espanhol e inglês. Na primeira visita segue o idioma do navegador
(português se não for nenhum dos três); a escolha no rodapé fica no `localStorage`
(`hipocampo.lang`). Os textos em português são as chaves do dicionário em `src/i18n.js`;
`tests/i18n.spec.js` falha se algum texto do painel ficar sem tradução. O idioma do painel é
independente do `MEMORY_LANGUAGE`, que define o idioma das memórias.

## Visual

O painel segue o Manual de marca dos Projetos abertos: tema claro, página paper (`#f5f5f7`),
cartões brancos sem borda com a sombra suave de cartão (`0 24px 60px rgba(0,0,0,.06)`), texto
ink e apoio dim, cor só para estado (`#30a46c`, `#f5a524`, `#e5484d`) e sempre com ícone ou
ponto e palavra, nunca só cor. Inter Tight 400/500/600 no texto e IBM Plex Mono nos dados
(`src/assets/fonts`, OFL); espaços em base 4; conteúdo de 1200 px com margem de 24 a 112 px;
raios 4/12/24/28 e botões em pílula.

Toda tela abre com rótulo de seção, título grande (40 a 72 px) terminado em ponto e linha de
apoio em dim. Navegação de 56 px em vidro paper a 72% (o único backdrop-filter) com o ladrilho
do Hipocampo, os links centralizados, a busca (Ctrl K) e um só botão principal, **Nova memória**;
status e Sair ficam no rodapé. Até 960 px a navegação vira folha cheia aberta pelo menu.
Memórias: lista sem cartão, filtros em pílula, leitor com o conteúdo num cartão. Saúde: mosaico
com a nota em destaque. Editor em gaveta branca. Login em capa com o ladrilho e o título
centralizados. O ladrilho (quadrado ink com o ícone `brain` do Lucide) é também o favicon
(`src/assets/icon`, ISC). Botões de 44 px (56 no login), campos de 48 px, foco de 2 px,
contraste AA. Movimento suave de entrada; movimento reduzido desliga tudo.

Armadilha já resolvida: um `onclick` em arrow function que devolve `false` (por exemplo
`(e) => e.target === fundo && fechar()`) cancela a ação padrão do clique; dentro da gaveta
isso impedia marcar os botões de opção. Use chaves e `if`.

## API e segurança

Atualize app e dashboard juntos: a listagem retorna `{ items, total }`, a busca retorna
`{ results, strategy, durationMs, timings }`.

- Lê e lista direto do mesmo PostgreSQL/pgvector.
- Criação e edição passam pela API do servidor do Hipocampo para recalcular os embeddings BGE-M3.
- Fila de curadoria, curador e buscas recentes (tela Saúde) usam a API do servidor do Hipocampo.
- Exclusão é direta no PostgreSQL.
- Backup: `POST /dashboard/api/backup/export` gera `pg_dump -Fc` do banco inteiro
  num temporário, confere com `pg_restore --list` e baixa como `hipocampo_AAAAMMDD_HHMMSS.dump`,
  o mesmo arquivo que o `deploy/backup.sh` opcional gera. `POST /dashboard/api/backup/validate`
  recebe o arquivo (corpo binário), confere o cabeçalho `PGDMP`, exige a tabela
  `knowledge_entries` e devolve o resumo e um token válido por 30 minutos.
  `POST /dashboard/api/backup/restore` com `{ token, confirm: "RESTAURAR" }` troca 100% dos
  dados numa única transação do `psql` (apaga e recria o schema `public` e carrega o dump);
  qualquer erro desfaz tudo. A imagem instala `postgresql17-client`; o temporário é apagado ao
  fim, ao cancelar, depois de 30 minutos e na subida do processo. O resumo conta registros e
  ativas no arquivo e no banco ("120 registros (95 ativas)"): a tela Memórias abre filtrada nas ativas, o
  backup leva também as substituídas e arquivadas. Teste a restauração só num banco
  descartável, nunca no banco em uso: o MCP de todos os agentes usa este banco.

Escritas em `/dashboard` com cabeçalho `Origin` de outro host recebem 403; o login bloqueia
por 10 minutos após 8 senhas erradas do mesmo IP; respostas levam `nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` com câmera, microfone e
localização bloqueados e `Content-Security-Policy` (`src/security.js`: só
scripts, fontes e requisições da própria origem, estilos inline permitidos, `frame-ancestors
'none'`); o `X-Powered-By` do Express foi desligado no painel e no app. Os testes de tela servem
a página com a mesma CSP e falham se ela bloquear algo. Atrás de proxy, mantenha o `Host` original ou envie
`X-Forwarded-Host`; caso contrário, a verificação de origem recusa as escritas.

## Testes

`npm ci`, `npx playwright install chromium firefox`, `npm test`. `tests/app.spec.js` cobre
login, Memórias, editor, saúde, backup, instalação, idiomas, paleta, atalhos e celular (também no Firefox) com API
simulada; `search.spec.js` e `memory.spec.js` testam o ranking e a memória
4.0 em PGlite com pgvector; `assets.spec.js` sobe o servidor de produção. Nenhum teste acessa
dados de produção nem carrega o BGE-M3. O login usa `DASHBOARD_PASSWORD`, não a chave MCP.
Os prints dos testes usam dados fictícios e levam uma faixa "AMOSTRA · dados fictícios" acima da imagem, sem cobrir a tela
(`tests/sample-shot.js`, que compõe a faixa depois do print).

## Variáveis

- PORT=3000
- DATABASE_URL=mesma conexão do servidor do Hipocampo
- KNOWLEDGE_SERVER_URL=http://app:3000 (se o serviço atual se chama `app` no mesmo projeto)
- MCP_API_KEY=mesma chave já usada pelo servidor do Hipocampo
- DASHBOARD_PASSWORD=senha exclusiva do painel
- TZ=UTC (opcional; fuso da atividade diária e do nome dos backups, em nome IANA como America/Mexico_City; UTC se inválido)

## Deploy separado

Caso hospede o dashboard separadamente, use esta pasta como contexto de build.
Configure o mesmo banco e chave MCP do seu próprio servidor do Hipocampo e uma senha
exclusiva para o painel. Em HTTPS, defina `DASHBOARD_COOKIE_SECURE=true`.
Para instalação local, siga o README principal em vez de publicar serviços separados.
