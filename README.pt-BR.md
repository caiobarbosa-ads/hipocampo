# Hipocampo

[![CI](../../actions/workflows/ci.yml/badge.svg?branch=main)](../../actions/workflows/ci.yml?query=branch%3Amain)

[English](README.md) · **Português** · [Español](README.es.md)

Memória de longo prazo para agentes de IA. O Claude Code, o Codex e o Antigravity gravam e consultam a mesma memória por MCP, e assim continuam um trabalho entre sessões e entre agentes. Roda no seu computador ou no seu servidor, e as memórias ficam só com você.

![A tela Memórias: uma busca e a memória que ela abriu](docs/img/pt-BR-readme.png)

## O que vem nele

- **Servidor MCP e API** (`app/`): guarda as memórias em PostgreSQL com pgvector e busca por significado e por texto ao mesmo tempo. Os vetores são calculados no próprio computador (modelo BGE-M3), sem enviar nada para fora.
- **Painel web** (`dashboard/`): telas Memórias, Regras globais, Saúde, Backup e Instalação, em português, espanhol e inglês.
- **Integração com os agentes** (`integrations/claude-code/`): hooks que trazem as memórias certas para a conversa e regras que ensinam o agente a gravar bem.
- **Curador automático**: toda madrugada arquiva o que venceu e organiza memórias grandes ou mal escritas, sem nunca apagar nada.

Cada instalação começa vazia e gera as próprias senhas. Este repositório não traz memórias, banco nem credenciais de ninguém.

## Quão bem ele encontra as memórias

A cada push, o CI instala o Hipocampo do zero e grava 101 memórias fictícias em inglês, português e espanhol: uma loja virtual e o código dela, uma padaria, uma horta comunitária, um clube de astronomia e, num segundo projeto, uma clínica odontológica com temas parecidos. Depois faz 201 perguntas escritas com palavras diferentes das memórias e confere se a memória certa aparece entre os três primeiros resultados. 25 das perguntas não têm resposta em nenhuma memória, para conferir se os hooks ficam em silêncio. Esta rodada usou o reranker local, sem chave do Claude Haiku:

| Tipo de pergunta | Perguntas | Primeiro resultado | Top 3 |
|---|---:|---:|---:|
| Mesmo sentido, outras palavras | 53 | 89% | 92% |
| Um detalhe do texto | 18 | 94% | 94% |
| Só algumas palavras-chave | 15 | 100% | 100% |
| Um identificador do código, como `ERR_STOCK_LOCK` | 20 | 100% | 100% |
| Memória atual, não a que ela substituiu | 11 | 100% | 100% |
| Pergunta em outro idioma | 33 | 82% | 88% |
| Sem acentos | 11 | 100% | 100% |
| Outro projeto trata do mesmo assunto | 15 | 93% | 100% |
| **Todas com resposta** | **176** | **92%** | **95%** |

Com 176 perguntas, o acerto real no top 3 fica entre 91% e 97% (intervalo de confiança de 95%). Uma memória substituída nunca veio em primeiro. Nas 25 perguntas sem resposta, os hooks (nota 0,6 ou mais) ficaram em silêncio 21 vezes e, nas que têm resposta, mostraram a memória certa em 60% delas. O ponto fraco é a pergunta num idioma para uma memória escrita em outro. As perguntas e as memórias estão em [scripts/search-quality.json](scripts/search-quality.json). Para medir no seu computador, rode `node scripts/search-quality.mjs` numa instalação descartável, porque ele grava as memórias fictícias no banco.

## Instalar no seu computador

Requisitos: Docker com Docker Compose v2, Node.js 22 ou superior e cerca de 10 GB de disco livres.

```sh
node scripts/configure.mjs
docker compose -f compose.local.yaml up -d --build
```

O `configure.mjs` cria o `.env` com senhas aleatórias (nunca sobrescreve um que já exista). Ele usa o idioma e o fuso horário do seu computador; para escolher outro idioma, rode `node scripts/configure.mjs --language=es` (ou `en`, ou `pt`).

Depois abra http://localhost:3002 e entre com o `DASHBOARD_PASSWORD` do `.env`. A API e o MCP ficam em http://localhost:3001. Na primeira gravação ou busca o modelo BGE-M3 (cerca de 600 MB) é baixado, então a primeira resposta pode demorar alguns minutos.

Se preferir, abra esta pasta no Claude Code ou no Codex e peça: "Leia README.pt-BR.md e AGENTS.md e me ajude a instalar este projeto localmente." Detalhes, endereços e problemas comuns: [docs/instalacao.md](docs/instalacao.md).

## Conectar seus agentes

Na aba **Instalação** do painel, use **Copiar pedido** e cole o texto no Claude Code, no Codex ou no Antigravity. O agente conecta o MCP, instala os hooks e acrescenta as regras da memória, sem mostrar a chave na conversa. Também dá para rodar à mão: `node integrations/claude-code/install.mjs --setup`. Como funciona cada hook: [docs/instalacao.md](docs/instalacao.md#conectar-um-assistente-por-mcp).

## Idioma e fuso horário

- `MEMORY_LANGUAGE` (`pt`, `es` ou `en`): idioma em que as memórias são escritas e curadas e das regras que os agentes recebem. Mudar depois não traduz as memórias antigas.
- O idioma do painel é outra escolha: segue o navegador e pode ser trocado no rodapé.
- `TZ` (nome IANA, como `America/Mexico_City`): hora do curador, dias da atividade e nome dos arquivos de backup. O `configure.mjs` grava o fuso do seu computador; sem a variável, vale UTC.

## Claude Haiku (opcional)

Sem chave nenhuma, tudo funciona com modelos locais: a busca é reordenada pelo bge-reranker-v2-m3 e o curador faz só a manutenção que não depende de modelo.

Com a sua própria chave da Anthropic em `ANTHROPIC_API_KEY` no `.env`, o Claude Haiku reordena as buscas, escreve o contexto e as palavras-chave de cada memória, reescreve buscas fracas e divide memórias grandes no curador. A busca fica mais precisa, mas:

- as chamadas são cobradas na sua conta da Anthropic (os padrões priorizam qualidade; para gastar menos, veja [app/README.pt-BR.md](app/README.pt-BR.md#claude-haiku-opcional));
- o texto das memórias consultadas ou curadas passa pela API da Anthropic. Os vetores continuam locais.

## Backup

O backup é manual, pela tela **Backup** do painel: **Exportar backup** baixa um arquivo `.dump` com o banco inteiro. Guarde-o fora do computador ou do servidor; a tela Saúde avisa quando não há backup recente.

Para restaurar, escolha o arquivo em **Backup > Restaurar backup**, confira o resumo e confirme. A troca é de 100% dos dados, numa transação única: se falhar, nada muda. Exporte o backup atual antes de restaurar um antigo.

Backup automático com cron e restauração pela linha de comando: [docs/producao.md](docs/producao.md#backup).

## Usar num servidor

Para acessar a mesma memória de vários computadores, instale num servidor Linux com HTTPS: [docs/producao.md](docs/producao.md).

## Segurança

Cada instalação cria as próprias senhas e chaves, e o repositório não traz nenhuma. A API e o endpoint MCP exigem uma chave; o painel usa um cookie de sessão assinado e uma Content Security Policy rígida, e não carrega nada de outros sites. Os arquivos Compose local e de produção publicam os serviços só em `127.0.0.1`, e o PostgreSQL não publica porta nenhuma. As memórias só saem do seu servidor se você definir `ANTHROPIC_API_KEY`. Detalhes, recomendações e como relatar uma vulnerabilidade em particular: [SECURITY.md](SECURITY.md#português).

## Desenvolvimento

Testes: `npm ci` e `npm test` em `app/`; `npm ci`, `npx playwright install chromium firefox webkit` e `npm test` em `dashboard/`. Como contribuir: [CONTRIBUTING.md](CONTRIBUTING.md#português). Antes de enviar uma mudança, rode `node scripts/verificar.mjs` e só envie se ele terminar com `GATE OPEN`. Detalhes técnicos: [app/README.pt-BR.md](app/README.pt-BR.md) e [dashboard/README.pt-BR.md](dashboard/README.pt-BR.md).

## Licença

[MIT](LICENSE). Fontes Inter Tight e IBM Plex Mono (OFL) e ícones Lucide (ISC): [dashboard/src/assets/ATTRIBUTION.md](dashboard/src/assets/ATTRIBUTION.md).
