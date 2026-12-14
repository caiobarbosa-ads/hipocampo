# Security

[Português](#português) · [Español](#español)

## Reporting a vulnerability

Please do not open a public issue. Use **Security > Report a vulnerability** on this repository (GitHub private vulnerability reporting). Include what you found, how to reproduce it and which version or commit you tested. You will get an answer as soon as possible; fixes are published with a note in the release.

Only the latest version on the `main` branch receives security fixes.

## How an installation is protected

- Every installation creates its own secrets (`node scripts/configure.mjs`): database passwords, API key and dashboard password, 64 random hexadecimal characters each. Nothing is shared between installations and the repository holds no credentials.
- The API and the MCP endpoint require `Authorization: Bearer <MCP_API_KEY>`, compared in constant time. Only `/health` answers without the key, and then only says whether the service and the database are up.
- The dashboard uses a signed session cookie (HttpOnly, SameSite, valid for 12 hours, `Secure` when `DASHBOARD_COOKIE_SECURE=true`), refuses writes coming from other sites and limits wrong passwords per address and in total.
- The dashboard sends a strict Content Security Policy and loads no external scripts, fonts or images.
- `compose.local.yaml` and `compose.prod.yaml` publish the app and the dashboard only on `127.0.0.1`; PostgreSQL publishes no port. The app and dashboard containers run as an unprivileged user, and connect to the database as `hipocampo`, which owns the Hipocampo data but is not a superuser (`deploy/postgres-init.sh`).
- Memories are sent outside your server only if you set `ANTHROPIC_API_KEY`: then the Claude Haiku model reads them to rerank, index and curate. Without the key everything runs locally.

## Recommendations

- Expose the server only through HTTPS (`docs/producao.en.md`). Behind HTTPS, set `DASHBOARD_COOKIE_SECURE=true` (the deploy script does it for you when it starts its own Caddy).
- `compose.yaml` is meant for hosting platforms that put their own HTTPS proxy in front; do not publish its ports directly on the internet.
- Never store passwords, tokens or keys in memories: agents read memories back into their context.
- To change a key, edit `.env`, run the deploy again and update the clients (`MCP_API_KEY` in each agent, the dashboard password in your password manager).
- Export a backup from the dashboard (Backup > Export) regularly and keep it somewhere safe: it contains every memory.
- Restore only backups you exported yourself. A backup file also carries database commands, which run with the permissions of the `hipocampo` database user: they can change your memories, but cannot run programs or read files on the server.

## Português

Não abra uma issue pública. Use **Security > Report a vulnerability** neste repositório (relato privado do GitHub), dizendo o que encontrou, como reproduzir e a versão ou o commit testado. Só a versão mais recente do `main` recebe correções. Para proteger a sua instalação: publique só por HTTPS (`docs/producao.md`) com `DASHBOARD_COOKIE_SECURE=true`, não exponha as portas do `compose.yaml` direto na internet, nunca guarde senhas ou chaves nas memórias, exporte backups com regularidade e só restaure backups que você mesmo exportou.

## Español

No abras un issue público. Usa **Security > Report a vulnerability** en este repositorio (reporte privado de GitHub), indicando qué encontraste, cómo reproducirlo y la versión o el commit probado. Solo la versión más reciente de `main` recibe correcciones. Para proteger tu instalación: publícala solo por HTTPS (`docs/producao.es.md`) con `DASHBOARD_COOKIE_SECURE=true`, no expongas los puertos de `compose.yaml` directamente en internet, nunca guardes contraseñas ni claves en las memorias, exporta copias de seguridad con regularidad y restaura solo las que tú mismo exportaste.
