// MEMORY_LANGUAGE (pt, es or en): the language memories are written, curated and checked in.
// It is separate from the dashboard's interface language. Changing it later leaves the memories
// already written as they are; new ones and the curator's rewrites follow the new language.
// The model prompts stay in Portuguese (tuned and measured that way); only the language they ask
// the model to write in changes, so `pt` keeps them exactly as before.
export const LANGUAGES = {
  pt: { prompt: "português", curator: "português do Brasil", synonyms: "português e inglês", synonymsIn: "em português e em inglês", locale: "pt-BR" },
  es: { prompt: "espanhol", curator: "espanhol", synonyms: "espanhol e inglês", synonymsIn: "em espanhol e em inglês", locale: "es" },
  // en-CA writes dates as 2026-10-20, which reads the same everywhere.
  en: { prompt: "inglês", curator: "inglês", synonyms: "inglês", synonymsIn: "em inglês", locale: "en-CA" },
};

// "pt-BR", "ES", "english" -> pt, es, en; anything else falls back to pt.
export function memoryLanguage(value) {
  const code = String(value || "").trim().toLowerCase().slice(0, 2);
  return LANGUAGES[code] ? code : "pt";
}

export const MEMORY_LANGUAGE = memoryLanguage(process.env.MEMORY_LANGUAGE);
