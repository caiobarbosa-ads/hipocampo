# Contributing

[Português](#português) · [Español](#español)

Thank you for helping. Keep changes small and focused, one subject per pull request.

1. Read [AGENTS.md](AGENTS.md): it holds the project rules for people and AI agents alike.
2. New logic comes with a test. Never make a test pass by loosening it.
3. A text shown to people exists in English, Portuguese and Spanish: change all three (`app/src/messages.js`, `app/src/mcp-text.js`, `dashboard/src/i18n.js` and the `README*.md` files).
4. Schema changes in `app/src/schema.js` only add tables and columns, never drop them.
5. Run `node scripts/verificar.mjs` and send the change only when it ends with `GATE OPEN`.

Never put passwords, tokens, keys or real memories in commits, issues or pull requests. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Português

Mudanças pequenas e focadas, um assunto por pull request. Leia o [AGENTS.md](AGENTS.md), traga um teste para lógica nova, mude os textos nos três idiomas, só acrescente ao esquema do banco e rode `node scripts/verificar.mjs` até terminar com `GATE OPEN`. Nunca ponha senhas, tokens, chaves ou memórias reais em commits, issues ou pull requests; vulnerabilidades vão pelo [SECURITY.md](SECURITY.md#português).

## Español

Cambios pequeños y enfocados, un tema por pull request. Lee el [AGENTS.md](AGENTS.md), incluye una prueba para la lógica nueva, cambia los textos en los tres idiomas, solo añade al esquema de la base de datos y ejecuta `node scripts/verificar.mjs` hasta que termine con `GATE OPEN`. Nunca pongas contraseñas, tokens, claves ni memorias reales en commits, issues ni pull requests; las vulnerabilidades van por el [SECURITY.md](SECURITY.md#español).
