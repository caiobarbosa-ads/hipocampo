import { test, expect } from "@playwright/test";
import fs from "node:fs";
import { DICT, pickLang, translate } from "../src/i18n.js";

const read = (f) => fs.readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
const unescape = (s) => JSON.parse(`"${s}"`);

// Every Portuguese text the panel passes to t() or marks with data-t / data-t-attrs.
function usedKeys() {
  const app = read("app.js"), html = read("dashboard.html");
  const keys = new Set();
  for (const m of app.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) keys.add(unescape(m[1]));
  // The two halves of a ternary inside t(cond ? "a" : "b").
  for (const m of app.matchAll(/\bt\([^"()]*\?\s*"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) keys.add(unescape(m[1])).add(unescape(m[2]));
  for (const m of html.matchAll(/<[^>]*\bdata-t\b[^>]*>([^<]+)</g)) keys.add(m[1].trim());
  for (const m of html.matchAll(/<[^>]*\bdata-t-attrs="([^"]+)"[^>]*>/g))
    for (const a of m[1].split(" ")) keys.add(m[0].match(new RegExp(`\\s${a}="([^"]*)"`))[1]);
  keys.delete("");
  return [...keys];
}
const holes = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test("every panel text has an English and a Spanish translation with the same placeholders", () => {
  const keys = usedKeys();
  expect(keys.length).toBeGreaterThan(250);
  for (const lang of ["en", "es"]) {
    expect(keys.filter((k) => !Object.hasOwn(DICT[lang], k)), lang).toEqual([]);
    for (const [k, v] of Object.entries(DICT[lang])) expect(holes(v), `${lang}: ${k}`).toEqual(holes(k));
  }
  expect(Object.keys(DICT.es).sort()).toEqual(Object.keys(DICT.en).sort());
});

test("language choice: saved first, then the browser, then Portuguese", () => {
  expect(pickLang("en", ["es-ES"])).toBe("en");
  expect(pickLang(null, ["fr-FR", "es-MX", "en"])).toBe("es");
  expect(pickLang("xx", ["de"])).toBe("pt");
  expect(pickLang(null, [])).toBe("pt");
});

test("server messages are translated even with a value inside", () => {
  expect(translate("en", "Muitas tentativas. Aguarde 3 min e tente novamente.")).toBe("Too many attempts. Wait 3 min and try again.");
  expect(translate("es", "pg_dump não está instalado no painel.")).toBe("pg_dump no está instalado en el panel.");
  expect(translate("en", "Aguarde: restauração em andamento.")).toBe("Wait: a restore is in progress.");
  expect(translate("en", "{n} registros", { n: "5" })).toBe("5 records");
  expect(translate("pt", "{n} registros", { n: "5" })).toBe("5 registros");
  expect(translate("en", "texto sem tradução")).toBe("texto sem tradução");
});
