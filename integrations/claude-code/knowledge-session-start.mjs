#!/usr/bin/env node
// Claude Code SessionStart and SubagentStart hook: tells the agent which project it is in and puts
// the project's knowledge_state (where the work stopped, plus its most important rules, decisions and
// pitfalls) into the context, so it starts with the shared memory instead of having to ask for it.
// SessionStart also runs after /compact and /clear, which is when an agent forgets its project.
// Subagents get the project and the essentials only (the state is the main agent's business).
// The global rules come in a text of their own (knowledge-rules.mjs).
// Install with: node integrations/claude-code/install.mjs
import { KEY, readInput, projectSlug, remoteSlug, api, output } from "./knowledge-lib.mjs";

// Claude Code caps each hook text at 10,000 characters: past that the agent gets only a 2,000 character preview.
const MAX_TOTAL = 9900;
const STATE_FRAME = 130; // heading and "cut" notice around the state
const MAX_STATE = 6000;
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
  const { state, essentials = [] } = memoryState || {};
  const intro = `Projeto desta sessão na memória compartilhada (MCP knowledge): "${project}". Use home: "${project}" no knowledge_search (todos os projetos aparecem; o seu vem primeiro) e project: "${project}" no knowledge_state e no knowledge_write.`;
  const main = event === "SessionStart";
  const list = essentials.length ? ["", "## Essenciais do projeto (abra com knowledge_get pelo id curto)",
    ...essentials.map((e) => `- [${e.type}] ${e.id.slice(0, 8)} · ${e.title}${e.summary ? ` — ${e.summary}` : ""}`)].join("\n") : "";
  const footer = main ? `\n\nAntes de decidir algo que dependa de contexto anterior, use knowledge_search. No fim da sessão ou num marco, grave onde parou com knowledge_state (project "${project}", content).` : "";

  let where = "";
  if (main && state) {
    const id = state.id.slice(0, 8);
    const room = Math.max(0, Math.min(MAX_STATE, MAX_TOTAL - intro.length - list.length - footer.length - STATE_FRAME));
    const content = state.content.length > room ? `${state.content.slice(0, room)}\n[…cortado; knowledge_get ${id} traz o resto]` : state.content;
    where = `\n\n## Estado atual (atualizado em ${day(state.updated_at)}, id ${id})\n${content}`;
  } else if (main && memoryState) {
    where = "\n\nEste projeto ainda não tem estado gravado.";
  }
  output(event, (intro + where + (list && `\n${list}`) + footer).slice(0, MAX_TOTAL));
}

main().catch(() => { /* never block the session */ });
