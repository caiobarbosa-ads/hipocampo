#!/usr/bin/env node
// Claude Code Stop hook: when the session changed files or committed and did not save where it
// stopped (knowledge_state with content), asks the agent once to save before finishing.
// Once per session: after the reminder, the agent decides (a trivial change needs nothing).
import fs from "node:fs";
import { KEY, readInput, projectSlug, readSession, writeSession, sessionWork, keepGoing } from "./knowledge-lib.mjs";

async function main() {
  if (!KEY) return;
  const input = readInput();
  if (input.stop_hook_active || !input.transcript_path) return;
  const session = readSession(input.session_id);
  if (session.askedToSave) return;
  // In pieces: transcripts pass 500 MB, more than one string can hold. Not readline: it also breaks at U+2028, which JSON leaves raw.
  let changed = false, saved = false, rest = "";
  const read = (line) => {
    if (!line.includes('"tool_use"') && !line.includes("_call")) return;
    const work = sessionWork([line]);
    changed ||= work.changed;
    saved ||= work.saved;
  };
  try {
    for await (const chunk of fs.createReadStream(input.transcript_path, { encoding: "utf8", highWaterMark: 1 << 20 })) {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      lines.forEach(read);
      if (saved) return;
    }
  } catch { return; }
  read(rest);
  if (!changed || saved) return;
  writeSession(input.session_id, { ...session, askedToSave: true });
  const project = projectSlug(input.cwd || process.cwd());
  keepGoing(`Antes de encerrar: esta sessão mudou arquivos e ainda não gravou onde parou na memória compartilhada. Grave com knowledge_state (project "${project}", content: onde parou, o que está publicado ou pendente e os próximos passos) e, se surgiu regra, decisão, fato ou armadilha nova que continua valendo, com knowledge_write. Se a mudança foi trivial e não há nada a registrar, apenas encerre. Este lembrete aparece uma vez por sessão.`);
}

main().catch(() => { /* never block the session */ });
