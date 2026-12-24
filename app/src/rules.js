import { msg } from "./messages.js";
import { MEMORY_LANGUAGE } from "./lang.js";

// The global rules sheet: the text every session starts with, whatever the project. The hook
// (knowledge-rules.mjs) delivers it and the dashboard shows it, so what is on screen is what agents read.
// Claude Code caps each hook text at 10,000 characters: past that the agent gets only a short preview.
export const LIMIT = 9900;
// How each rule travels is a tag on the memory; without one it stays in search only.
export const MODE_TAGS = { whole: "sempre", title: "sempre-titulo", none: null };
export const modeOf = (tags = []) => (tags.includes(MODE_TAGS.whole) ? "whole" : tags.includes(MODE_TAGS.title) ? "title" : "none");
const RESERVE = 200; // the "there are more" line

// Pure: whole rules in order; one that does not fit goes as a title, before the title-only ones;
// titles that do not fit are counted in the text. Each rule comes back with what was really sent.
export function buildSheet(rules) {
  const say = (key, params) => msg(key, params, MEMORY_LANGUAGE);
  const wholeHead = say("rules.whole"), titleHead = `\n\n${say("rules.titles")}`;
  let used = wholeHead.length + titleHead.length + RESERVE, want = used;
  const out = rules.map((r) => ({ ...r, mode: modeOf(r.tags), sent: "none", size: 0 }));
  const fit = (rule, text, sent) => {
    if (used + text.length > LIMIT) return "";
    used += text.length;
    Object.assign(rule, { sent, size: text.length });
    return text;
  };
  const oneLine = (r) => r.title.replace(/\s+/g, " ");
  let whole = "", titles = "", missing = 0;
  for (const r of out.filter((r) => r.mode === "whole")) {
    const text = `\n\n### ${oneLine(r)} (${r.id.slice(0, 8)})\n${r.content}`;
    want += text.length;
    whole += fit(r, text, "whole");
  }
  const byTitle = [...out.filter((r) => r.mode === "whole" && r.sent === "none"), ...out.filter((r) => r.mode === "title")];
  for (const r of byTitle) {
    const line = fit(r, `\n- ${r.id.slice(0, 8)} · ${oneLine(r)}`, "title");
    if (line) titles += line; else missing++;
  }
  const text = [whole && wholeHead + whole, titles && titleHead + titles, missing && `\n\n${say("rules.missing", { n: missing })}`].filter(Boolean).join("").trim();
  return { limit: LIMIT, size: text.length, want, missing, text, rules: out };
}
