#!/usr/bin/env node
// SessionStart hook: the global rules sheet, the same in every project. The server builds the text
// (within Claude Code's cap for one hook) from what the owner chose in the dashboard, Global rules screen.
// Install with: node integrations/claude-code/install.mjs
import { KEY, readInput, api, output } from "./knowledge-lib.mjs";

async function main() {
  if (!KEY) return;
  const event = readInput().hook_event_name || "SessionStart";
  output(event, (await api("/api/rules"))?.text);
}

main().catch(() => { /* never block the session */ });
