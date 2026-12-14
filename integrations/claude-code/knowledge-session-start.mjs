#!/usr/bin/env node
// Claude Code SessionStart and SubagentStart hook: tells the agent which project it is in and puts
// the project's knowledge_state (where the work stopped, plus its most important rules, decisions and
// pitfalls) into the context, so it starts with the shared memory instead of having to ask for it.
// SessionStart also runs after /compact and /clear, which is when an agent forgets its project.
// Subagents get the project and the essentials only (the state is the main agent's business).
// Install with: node integrations/claude-code/install.mjs
import { KEY, readInput, projectSlug, remoteSlug, api, output } from "./knowledge-lib.mjs";

const MAX_STATE = 6000;
const MAX_RULE = 2000;
const day = (iso) => (iso ? String(iso).slice(0, 10) : "");

async function main() {
  if (!KEY) return;
  const input = readInput();
  const event = input.hook_event_name || "SessionStart";
  const folder = projectSlug(input.cwd || process.cwd());
  if (!folder) return;

  const remote = remoteSlug(input.cwd || process.cwd());
  const memoryState = await api(`/api/state/${encodeURIComponent(folder)}${remote ? `?remote=${encodeURIComponent(remote)}` : ""}`);
  // The server maps a folder named unlike its project (sistema-de-atendimento-padaria -> sistema-padaria).
  const project = memoryState?.project || folder;
  const { state, essentials = [], always = [] } = memoryState || {};
  const lines = [
    `Projeto desta sessão na memória compartilhada (MCP knowledge): "${project}". Use home: "${project}" no knowledge_search (todos os projetos aparecem; o seu vem primeiro) e project: "${project}" no knowledge_state e no knowledge_write.`,
  ];
  if (event === "SessionStart" && always.length) {
    lines.push("", "## Regras globais para toda sessão, em qualquer projeto (siga sempre)");
    for (const r of always) lines.push("", `### ${r.title} (${r.id.slice(0, 8)})`, r.content.length > MAX_RULE ? `${r.content.slice(0, MAX_RULE)} […]` : r.content);
  }
  if (event === "SessionStart" && state) {
    const content = state.content.length > MAX_STATE ? `${state.content.slice(0, MAX_STATE)}
[…cortado; knowledge_get ${state.id.slice(0, 8)} traz o resto]` : state.content;
    lines.push("", `## Estado atual (atualizado em ${day(state.updated_at)}, id ${state.id.slice(0, 8)})`, content);
  } else if (event === "SessionStart" && memoryState) {
    lines.push("", "Este projeto ainda não tem estado gravado.");
  }
  if (essentials.length) {
    lines.push("", "## Essenciais do projeto (abra com knowledge_get pelo id curto)");
    for (const e of essentials) lines.push(`- [${e.type}] ${e.id.slice(0, 8)} · ${e.title}${e.summary ? ` — ${e.summary}` : ""}`);
  }
  if (event === "SessionStart") {
    lines.push("", `Antes de decidir algo que dependa de contexto anterior, use knowledge_search. No fim da sessão ou num marco, grave onde parou com knowledge_state (project "${project}", content).`);
  }
  output(event, lines.join("\n"));
}

main().catch(() => { /* never block the session */ });
