#!/usr/bin/env node
// Claude Code UserPromptSubmit hook: searches the shared memory with each message (fast mode,
// own project first, every project searchable) and shows the agent the few memories that clearly
// answer, so consulting the memory does not depend on the agent remembering to.
// Shows nothing for short messages, slash commands, system notices, weak matches or a slow server (past ~4 s),
// and never repeats a memory already shown in the same session.
import { KEY, readInput, projectSlug, remoteSlug, api, output, readSession, writeSession, promptPrint, pick, render } from "./knowledge-lib.mjs";

const MIN_CHARS = 12;

async function main() {
  if (!KEY) return;
  const input = readInput();
  const prompt = String(input.prompt || "").trim();
  // "<" opens system messages such as task notifications: not something the person asked.
  if (prompt.length < MIN_CHARS || prompt.startsWith("/") || prompt.startsWith("<")) return;
  const session = readSession(input.session_id);
  const print = promptPrint(prompt);
  if (session.lastPrompt === print) return; // Antigravity calls this before every model call of a turn.
  writeSession(input.session_id, { ...session, lastPrompt: print });
  const project = projectSlug(input.cwd || process.cwd());
  const found = await api("/api/search", {
    body: { query: prompt.slice(0, 500), home: project, homeRemote: remoteSlug(input.cwd || process.cwd()) || undefined, fast: true, compact: true, limit: 5, origin: "hook" },
    ms: 4000,
  });
  const seen = session.shown || [];
  const chosen = pick(found?.results, seen);
  if (!chosen.length) return;
  writeSession(input.session_id, { ...session, lastPrompt: print, shown: [...seen, ...chosen.map((r) => r.id)].slice(-200) });
  output("UserPromptSubmit", render(project, chosen));
}

main().catch(() => { /* never block the prompt */ });
