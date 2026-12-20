# Produção: no seu próprio servidor

[English](producao.en.md) · **Português** · [Español](producao.es.md)

Este guia põe o Hipocampo num servidor Linux com Docker (uma VPS, por exemplo) para que os seus agentes acessem a memória de qualquer computador. Para usar só no seu computador, siga o `docs/instalacao.md`.

## Requisitos

- Linux x86_64 ou ARM64 com Docker e Docker Compose v2.
- Git, para baixar e atualizar o código.
- Para HTTPS: dois nomes de domínio (por exemplo `mcp.seudominio.com` e `painel.seudominio.com`) apontando para o IP do servidor, e as portas 80 e 443 livres.

## Instalar

```sh
git clone <endereço deste repositório> hipocampo
cd hipocampo
node scripts/configure.mjs        # cria o .env com senhas novas, MEMORY_LANGUAGE e TZ (--language=es ou en para outro idioma); sem Node, copie o .env.example e preencha
```

O `configure.mjs` grava o fuso do servidor, que costuma ser UTC. Para o curador rodar de madrugada no seu horário, troque `TZ` no `.env` pelo seu fuso (por exemplo `TZ=America/Sao_Paulo`).

Para ligar o HTTPS, preencha no `.env` os dois domínios e marque o cookie do painel como seguro:

```sh
APP_DOMAIN=mcp.seudominio.com
DASHBOARD_DOMAIN=painel.seudominio.com
DASHBOARD_COOKIE_SECURE=true
```

Depois publique:

```sh
./deploy/deploy.sh
```

O `deploy.sh` constrói as imagens, sobe os serviços, espera o `/health` e anota a versão em `deploys.log`. Com os dois domínios preenchidos, ele liga o perfil `https`, que sobe um Caddy nas portas 80 e 443 e pede os certificados do Let's Encrypt sozinho. O MCP fica em `https://mcp.seudominio.com/mcp` e o painel em `https://painel.seudominio.com`.

Na primeira busca o modelo BGE-M3 é baixado (cerca de 600 MB) e carregado; até lá o `/health` mostra `modelReady=false`, o que é normal.

### Já tenho um proxy no servidor

Se outro programa já usa as portas 80 e 443 (outro Caddy, Nginx, Traefik), deixe `APP_DOMAIN` e `DASHBOARD_DOMAIN` vazios e aponte o seu proxy para:

- `127.0.0.1:3001`: API e MCP. Desligue o buffer e a compressão nessa rota: o MCP usa respostas em fluxo (`text/event-stream`), e com gzip o proxy segura o fluxo e os clientes ficam sem resposta. No Caddy, `reverse_proxy 127.0.0.1:3001 { flush_interval -1 }` sem `encode`.
- `127.0.0.1:3002`: painel (pode ter compressão).

Se o proxy roda em container numa rede Docker própria, ponha app e painel nessa rede com um `compose.override.yaml` na raiz (fica fora do git, e o `deploy.sh` o soma sozinho):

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

## Atualizar

```sh
git pull
./deploy/deploy.sh
```

O banco só ganha tabelas e colunas novas (nunca perde), então voltar para uma versão anterior com `git checkout <versão>` e `./deploy/deploy.sh` continua funcionando. Mesmo assim, exporte um backup antes de atualizar.

## Backup

Por padrão o backup é manual, pelo painel: **Backup > Exportar backup** baixa um arquivo `.dump` com o banco inteiro (memórias, vetores, trechos e histórico). Guarde-o fora do servidor. A tela Saúde avisa quando não há backup recente.

Para restaurar, use **Backup > Restaurar backup**: envie o `.dump`, confira o resumo e confirme em "Restaurar agora". A troca é de todos os dados, numa transação única; se falhar, nada muda. Exporte o backup atual antes de restaurar um antigo.

### Backup automático (opcional)

O `deploy/backup.sh` gera o mesmo arquivo do painel, confere com `pg_restore --list` e guarda os mais recentes em `backups/` (variáveis `BACKUP_DIR` e `BACKUP_KEEP`, padrão 7). Para rodar todo dia às 3h30 com o cron:

```sh
echo '30 3 * * * root /caminho/para/hipocampo/deploy/backup.sh >> /var/log/hipocampo-backup.log 2>&1' | sudo tee /etc/cron.d/hipocampo-backup
```

Uma cópia no mesmo servidor não sobrevive à perda do servidor. Leve a pasta `backups/` para outro lugar com a ferramenta que preferir (rclone, restic, snapshots do provedor).

Ou envie para um Silo (projeto open source silo-backups), que guarda o histórico fora do servidor: com `BACKUP_URL` e `BACKUP_TOKEN` no `.env`, o `backup.sh` envia cada arquivo em pedaços (tentando de novo se a conexão cair) e só apaga a cópia local depois que o Silo confirma. Se o envio falhar, o arquivo fica em `backups/` e o script termina com erro, que aparece no log. Quem guarda os últimos backups passa a ser o Silo.

Restaurar pela linha de comando num banco vazio:

```sh
docker exec -i $(docker compose -f compose.prod.yaml ps -q postgres) pg_restore -U hipocampo -d knowledge --no-owner --no-privileges --no-comments < arquivo.dump
```

## Segurança

- Nunca rode `docker compose down -v`: o `-v` apaga o volume `postgres-data`, onde ficam as memórias. O volume `models-data` é só cache do modelo e pode ser recriado.
- O `.env` guarda as senhas e a chave do MCP: deixe-o com permissão 600 e fora do git.
- Firewall: libere só 22, 80 e 443. As portas 3001, 3002 e 5432 não ficam expostas (o Postgres não publica porta e app e painel escutam só em `127.0.0.1`). Atenção: as portas publicadas pelo Docker passam por fora do UFW, por isso o compose já as prende em `127.0.0.1`.
- Sem HTTPS, acesse por túnel SSH: `ssh -L 3001:127.0.0.1:3001 -L 3002:127.0.0.1:3002 usuario@servidor`.
