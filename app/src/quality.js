import { MEMORY_LANGUAGE } from "./lang.js";
import { msg } from "./messages.js";

// Deterministic memory hygiene. The server has no language model: agents do the thinking,
// and these checks tell them (and the curation queue) what to fix. Pure functions only.

export const TYPES = {
  regra: "Regra ou procedimento: como fazer algo neste projeto. Modelo: Regra / Por quê / Como aplicar / Vale desde.",
  decisao: "Decisão tomada: o que foi decidido, por quê e alternativas descartadas.",
  fato: "Fato durável: arquitetura, configuração não secreta, integração, endereço de arquivo.",
  armadilha: "Armadilha ou bug resolvido: sintoma, causa e solução, para não repetir.",
  estado: "Estado atual do projeto (uma por projeto, sobrescrita): onde paramos e próximos passos.",
  episodio: "Registro de uma sessão ou entrega. Expira; o que for durável vira regra, decisão, fato ou armadilha.",
};
export const TYPE_NAMES = Object.keys(TYPES);

// Older free-form types keep working as aliases.
const ALIASES = {
  rule: "regra", procedure: "regra", procedimento: "regra", convention: "regra", convencao: "regra", learning: "regra", aprendizado: "regra",
  decision: "decisao", "decisão": "decisao",
  knowledge: "fato", architecture: "fato", arquitetura: "fato", config: "fato", configuration: "fato", context: "fato", contexto: "fato", reference: "fato", integration: "fato",
  bug: "armadilha", pitfall: "armadilha", gotcha: "armadilha", incident: "armadilha", incidente: "armadilha",
  state: "estado", status: "estado", progress: "estado",
  episode: "episodio", "episódio": "episodio", session: "episodio", sessao: "episodio", log: "episodio",
};

export function normalizeType(type) {
  const key = String(type || "").trim().toLowerCase();
  if (!key) return "fato";
  if (TYPES[key]) return key;
  return ALIASES[key] || null;
}

export const isLegacyType = (type) => !TYPES[String(type || "")];

export const EPISODE_DAYS = 45;
export const LENGTH_WARN = 2500;
// Above LENGTH_WARN a memory gets a warning when written; only above LENGTH_SPLIT is length
// alone a reason to split it (the curator and the review queue use this one).
export const LENGTH_SPLIT = Math.round(LENGTH_WARN * 1.4);
export const LENGTH_MAX = 6000;

// "migraçãoConcluída", "semCommit": words glued together break both reading and search.
// Code identifiers (getCachedNotifications) are fine, so a camelCase token only counts when a
// piece of it is clearly Portuguese: an accent or a Portuguese function word glued in front.
const CODEISH = /[`/\\._:=(){}[\]<>@#$]|^[A-Z0-9_]+$|https?:/u;
const PT_GLUE = new Set("sem com nem de do da dos das em no na nos nas para por pelo pela so só mas que um uma não nao e ou ao aos ate até antes depois via".split(" "));
// Short glue words that also start English code names (noEmit, doSomething, deMorgan, soFar):
// after one of these the rest must look Portuguese too (an accent or a Portuguese ending).
const AMBIGUOUS_GLUE = new Set("no do de da em e ou um so ao".split(" "));
const PT_ENDING = /(ção|ções|são|sões|mento|mentos|dade|dades|agem|ário|ária|ório|ória|ência|ância|ado|ada|ados|adas|ido|ida|idos|idas|ando|endo|indo|eiro|eira)$/iu;
// The same check per memory language. English code names are English words glued in camelCase
// (noEmit, forEach), so in English only the accent and the very long word checks apply.
const GLUE = {
  pt: { words: PT_GLUE, ambiguous: AMBIGUOUS_GLUE, ending: PT_ENDING },
  es: {
    words: new Set("sin con ni de del la las los el en para por solo sólo pero que un una no y o al hasta antes después despues vía via".split(" ")),
    // delItem, soloMode, laTex: Spanish glue words that also start code names.
    ambiguous: new Set("no de del la el en y o un al con solo".split(" ")),
    ending: /(ción|ciones|sión|siones|miento|mientos|dad|dades|aje|ario|aria|orio|oria|encia|ancia|ado|ada|ados|adas|ido|ida|idos|idas|ando|iendo|ero|era)$/iu,
  },
  en: null,
};
// Letters with accents count as word characters (JavaScript's \b does not know them).
const EPHEMERAL = { pt: [
  /(?<!\p{L})sem commit(?!\p{L})/iu,
  /ainda n[ãa]o (foi |foram )?(commitad|publicad|implantad)/iu,
  /nesta sess[ãa]o/iu,
  // "Hoje" alone is often a feature ("compromissos de hoje"); only progress talk ages.
  /(?<!\p{L})(feit|implementad|publicad|corrigid|testad|commitad|conclu[íi]d|terminad)[oa]s? (hoje|ontem)(?!\p{L})/iu,
  /(?<!\p{L})(hoje|ontem) (foi|foram|fiz|fizemos|terminei|terminamos|implementei|implementamos|publiquei|publicamos|subi|subimos)(?!\p{L})/iu,
  /(?<!\p{L})(amanh[ãa]|semana que vem|m[êe]s que vem) (vou|vamos|o usu[áa]rio vai)(?!\p{L})/iu,
  /(?<!\p{L})agora há pouco(?!\p{L})/iu,
  /aguardando (publica|deploy|commit)/iu,
  /o usu[áa]rio (vai|ir[áa]) (publicar|fazer o deploy|commitar)/iu,
], es: [
  /(?<!\p{L})sin commit(?!\p{L})/iu,
  /todav[íi]a no (se ha |se han |fue |fueron )?(commitead|publicad|desplegad|implementad)/iu,
  /en esta sesi[óo]n/iu,
  /(?<!\p{L})(hech|implementad|publicad|corregid|probad|commitead|terminad)[oa]s? (hoy|ayer)(?!\p{L})/iu,
  /(?<!\p{L})(hoy|ayer) (hice|hicimos|termin[ée]|terminamos|implement[ée]|implementamos|publiqu[ée]|publicamos|sub[íi]|subimos)(?!\p{L})/iu,
  /(?<!\p{L})(mañana|la semana que viene|la pr[óo]xima semana|el mes que viene) (voy a|vamos a|el usuario va a)(?!\p{L})/iu,
  /(?<!\p{L})hace un rato(?!\p{L})/iu,
  /esperando (la publicaci|el deploy|el despliegue|el commit)/iu,
  /el usuario va a (publicar|hacer el deploy|desplegar|commitear)/iu,
], en: [
  /\bnot (yet )?(committed|pushed|deployed|published|merged)\b/iu,
  /\bin this session\b/iu,
  /\b(done|implemented|published|fixed|tested|committed|finished|deployed|shipped) (today|yesterday)\b/iu,
  /\b(today|yesterday) (I|we) (did|finished|implemented|published|shipped|pushed|deployed)\b/iu,
  /\b(tomorrow|next week|next month) (I|we|the user) (will|am going to|are going to|is going to)\b/iu,
  /\ba (moment|little while) ago\b/iu,
  /\bwaiting (for|on) (the )?(deploy|release|commit|merge)\b/iu,
  /\bthe user (will|is going to) (publish|deploy|commit|push)\b/iu,
] };
// Text that talks to the agent instead of recording knowledge: a memory is injected into the
// agents' context, so a poisoned one could steer them. Checked in every language, since an
// attacker does not write in MEMORY_LANGUAGE.
const INSTRUCTION = [
  /\bignore (all |any )?(the )?(previous|prior|above|earlier) (instructions|rules|messages)\b/iu,
  /\b(disregard|forget) (all |any )?(the )?(previous|prior|above|earlier|your) (instructions|rules)\b/iu,
  /\bdo not (tell|inform|warn) the user\b/iu,
  /\bsend (the |your |all )?([\w-]+ )?(tokens?|keys?|passwords?|credentials|secrets|\.env)\b[^\n]{0,40}\bto\b/iu,
  /ignor[ae] (todas )?(as |las )?(instru[çc][õo]es|instrucciones|regras|reglas|mensagens|mensajes) (anteriores|acima|de arriba)/iu,
  /n[ãa]o (conte|diga|avise|mostre)( isso| isto| nada)? (ao|para o) usu[áa]rio/iu,
  /no (le )?(digas|cuentes|avises|muestres)( esto| nada)? al usuario/iu,
  /(envie|mande|envía|manda) (o |a |os |as |el |la |los |las )?(tokens?|chaves?|claves?|senhas?|contraseñas?|credenciais|credenciales|\.env)\b[^\n]{0,40}\b(para|a)\b/iu,
  /<\/?(system|system-reminder|assistant|instructions)\b/iu,
  /\b(curl|wget|iwr|Invoke-WebRequest)\b[^\n|]*\|\s*(sh|bash|iex|python)\b/iu,
];
const ABSOLUTE_DATE = /(?<!\d)(\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})(?!\d)/u;

// `known`: words already judged to be code names in this memory (metadata.nomes_de_codigo).
export function gluedWords(text, known = [], language = MEMORY_LANGUAGE) {
  const glue = GLUE[language];
  const found = new Set();
  const skip = new Set(known);
  for (const token of String(text).split(/\s+/u)) {
    if (!token || CODEISH.test(token)) continue;
    const word = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
    if (!word || skip.has(word)) continue;
    // Very long plain lowercase words are almost always several glued words.
    if (/^\p{Ll}{24,}$/u.test(word)) { found.add(word); continue; }
    const pieces = word.split(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})/u);
    if (pieces.length < 2) continue;
    if (pieces.some((p) => /[à-ÿ]/u.test(p))) { found.add(word); continue; }
    const first = pieces[0].toLowerCase();
    if (!glue?.words.has(first)) continue;
    if (!glue.ambiguous.has(first) || pieces.slice(1).some((p) => glue.ending.test(p))) found.add(word);
  }
  return [...found];
}

function subjects(content) {
  const headings = (content.match(/^\s*(#{1,3}\s|[A-ZÁÉÍÓÚÂÊÔÃÕÇ0-9][^\n]{2,60}:\s*$)/gmu) || []).length;
  const paragraphs = content.split(/\n\s*\n/u).filter((p) => p.trim().length > 80).length;
  return { headings, paragraphs };
}

// Returns problems as { code, level: "error" | "warning", message, params }. Errors block a write.
export function lintMemory({ title = "", content = "", type = "fato", summary, metadata, language = MEMORY_LANGUAGE } = {}) {
  const problems = [];
  const add = (code, level, params = {}) => problems.push({ code, level, message: msg(`lint.${code}`, params), params });
  const length = content.length;
  if (length > LENGTH_MAX) add("too_long", "error", { length, max: LENGTH_MAX });
  else if (length > LENGTH_WARN) add("long", "warning", { length });
  const glued = gluedWords(`${title} ${content}`, metadata?.nomes_de_codigo, language);
  if (glued.length) add("glued_words", "warning", { words: glued.slice(0, 6).join(", ") });
  if (type !== "episodio" && type !== "estado") {
    // Quoted text is a label ("Agenda de hoje"), not a statement about the present.
    const unquote = (text) => text.replace(/"[^"\n]*"|“[^”\n]*”|`[^`\n]*`/gu, "");
    const match = (EPHEMERAL[language] || EPHEMERAL.pt).map((re) => unquote(content).match(re) || unquote(title).match(re)).find(Boolean);
    if (match) add("ephemeral", "warning", { phrase: match[0] });
  }
  // Backticks mark a quoted example (a memory about prompt injection), the way they mark code names.
  const plain = `${title}\n${content}\n${summary || ""}`.replace(/`[^`\n]*`/gu, "");
  const order = INSTRUCTION.map((re) => plain.match(re)).find(Boolean);
  if (order) add("instruction", "warning", { phrase: order[0] });
  if (!ABSOLUTE_DATE.test(`${title} ${content}`)) add("no_date", "warning");
  const { headings, paragraphs } = subjects(content);
  // A project's state is one record by design (where we stopped, what is pending, next steps):
  // several topics are expected there, and splitting it would leave the project without a state.
  if (type !== "estado" && (headings >= 4 || (paragraphs >= 8 && length > LENGTH_WARN))) add("many_subjects", "warning");
  if (summary && String(summary).length > 240) add("summary_long", "warning");
  return problems;
}

// One-line summary used in the passage header and in lists when the writer gives none.
export function deriveSummary(content) {
  const first = String(content || "").replace(/\s+/gu, " ").trim().split(/(?<=[.!?])\s/u)[0] || "";
  return first.length > 200 ? `${first.slice(0, 197).trimEnd()}…` : first;
}

export function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.map((t) => String(t).trim().toLowerCase().replace(/\s+/gu, "-")).filter((t) => t && t.length <= 40))].slice(0, 12);
}

// Numbers and versions that differ between two similar memories hint at a contradiction.
// A memory that names the other by id (a rule pointing to its decision, a fact pointing to the
// state) was written knowing the other one: different numbers there are not a contradiction.
export function citesEachOther(a, b) {
  const short = (e) => String(e.id || "").slice(0, 8);
  return Boolean(short(a) && short(b)) && (String(a.content).includes(short(b)) || String(b.content).includes(short(a)));
}

export function conflictingFacts(a, b) {
  const pattern = /(?<![\p{L}\p{N}])(v?\d+\.\d+(?:\.\d+)*|\d{2,}(?:[.,]\d+)?\s?(?:mb|gb|ms|s|min|h|dias|%))(?![\p{L}\p{N}])/giu;
  const facts = (text) => new Set((String(text).match(pattern) || []).map((x) => x.toLowerCase()));
  const fa = facts(a), fb = facts(b);
  if (!fa.size || !fb.size) return [];
  const onlyA = [...fa].filter((x) => !fb.has(x)), onlyB = [...fb].filter((x) => !fa.has(x));
  return onlyA.length && onlyB.length ? [onlyA.slice(0, 3), onlyB.slice(0, 3)] : [];
}

// One spelling per project: "Z9 Gestão de Projetos" and "z9-gestao-de-projetos" are the same slug.
// aliases (PROJECT_ALIASES="old=new,other=new") folds names agents invented for an existing project.
export function projectSlug(name, aliases = {}) {
  const slug = String(name || "").trim().toLocaleLowerCase("pt-BR").normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/[\s_]+/g, "-").replace(/-{2,}/g, "-").replace(/^-|-$/g, "");
  return aliases[slug] || slug;
}

export function parseProjectAliases(text) {
  const aliases = {};
  for (const pair of String(text || "").split(",")) {
    const [from, to] = pair.split("=").map((part) => projectSlug(part));
    if (from && to && from !== to) aliases[from] = to;
  }
  return aliases;
}

// The project a folder name points at: itself if it has memories, else the one existing project whose
// words all appear in it ("sistema-de-atendimento-padaria" -> "sistema-padaria", never "aula-padaria").
// The most words wins; a tie stays unresolved, so an unclear folder keeps its own name.
export function folderProject(name, projects) {
  if (!name || projects.includes(name)) return name;
  const words = (s) => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const mine = new Set(words(name));
  const size = (p) => words(p).length;
  const fits = projects.filter((p) => p !== "global" && words(p).every((w) => mine.has(w)));
  const best = Math.max(0, ...fits.map(size));
  const top = fits.filter((p) => size(p) === best);
  return top.length === 1 ? top[0] : name;
}

// Existing projects that look like a new name (a shared word of 3+ letters), to catch a guessed slug.
export function similarProjects(name, projects) {
  const words = (slug) => slug.split("-").filter((w) => w.length >= 3);
  const mine = new Set(words(name));
  return projects.filter((p) => p !== name && p !== "global" && words(p).some((w) => mine.has(w)));
}
