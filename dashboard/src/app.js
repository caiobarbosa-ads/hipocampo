// Hipocampo dashboard: the shared memory's library and health, in the Open Projects design system
// (dark first, onyx cards on void, one primary per screen, colour only for states).
// Screens: Memórias (list + reader + editor), Saúde (curation queue, curator, system) and Backup (export/restore). Plain ES module, no build.

import { t, LANG, LOCALE, LANGS, LANG_NAMES, setLang, INSTALL_PROMPT } from "./i18n.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = new Intl.NumberFormat(LOCALE);
const dateFmt = new Intl.DateTimeFormat(LOCALE, { day: "2-digit", month: "short", year: "numeric" });
const timeFmt = new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" });
const DAY = 86400000;

/* ---------- Icons (grid 24, 1.5 stroke) ---------- */
const PATHS = {
  search: "M11 4.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13Z M16 16l4.5 4.5",
  document: "M6 3h8l4 4v14H6Z M14 3v4h4 M9 12h6 M9 16h6",
  database: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Z M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6 M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  layers: "M12 3l9 5-9 5-9-5Z M3 12.5l9 5 9-5 M3 16.5l9 5 9-5",
  embed: "M7 7h10v10H7Z M10 10h4v4h-4Z M9 3v4 M15 3v4 M9 17v4 M15 17v4 M3 9h4 M3 15h4 M17 9h4 M17 15h4",
  send: "M3.5 11.5L20.5 4l-7.5 17-2.5-7Z M10.5 14L20.5 4",
  spark: "M12 3l1.9 7.1L21 12l-7.1 1.9L12 21l-1.9-7.1L3 12l7.1-1.9Z",
  check: "M5 12.5l4.5 4.5L19 7.5",
  alert: "M12 3.5l9.5 17h-19Z M12 10v4.5 M12 17v1",
  close: "M6 6l12 12 M18 6L6 18",
  external: "M14 4h6v6 M20 4l-9 9 M18 14v6H4V6h6",
  clock: "M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18Z M12 7v5l3.5 2",
  copy: "M8.5 8.5h11v11h-11Z M15.5 8.5v-4h-11v11h4",
  refresh: "M19.5 12a7.5 7.5 0 1 1-2.2-5.3 M19.5 4v4h-4",
  chevron: "M9 5.5l6.5 6.5L9 18.5",
  stop: "M7 7h10v10H7Z",
  filter: "M4 5h16l-6 7.5V19l-4 1.5v-8Z",
  plus: "M12 5v14 M5 12h14",
  edit: "M15 4.5l4.5 4.5L9 19.5H4.5V15Z M12.5 7l4.5 4.5",
  theme: "M12 3a9 9 0 1 1 0 18a9 9 0 1 1 0-18Z M12 3v18 M12 3a9 9 0 0 1 0 18",
  back: "M15 5.5L8.5 12l6.5 6.5",
  menu: "M4 7h16 M4 12h16 M4 17h16",
};
const FILLED = new Set(["spark", "stop"]);
const icon = (name, size = 16) =>
  `<svg class="as-icon${FILLED.has(name) ? " is-filled" : ""}" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[name] || PATHS.spark}"/></svg>`;
const hydrateIcons = (root = document) => $$("[data-icon]", root).forEach((el) => (el.innerHTML = icon(el.dataset.icon, Number(el.dataset.size) || 16)));

/* ---------- Components as HTML strings ---------- */
const CORE_LABEL = { idle: t("Em espera"), thinking: t("Carregando"), speaking: t("Respondendo"), listening: t("Ouvindo") };
// A quiet loading mark: a thin ring that turns while something is being fetched.
function core(state = "idle", size = 120, label) {
  const px = Math.max(20, Math.round(size / 3));
  return `<div class="as-core is-${state}" role="status" aria-live="polite"><span class="as-core-ring" style="--size:${px}px" aria-hidden="true"></span>${label === false ? `<span class="sr-only">${esc(CORE_LABEL[state])}</span>` : `<div class="as-core-label">${esc(label || CORE_LABEL[state])}</div>`}</div>`;
}
function panel(title, body, { meta = "", actions = "", cls = "", flush = false, id = "" } = {}) {
  return `<section class="as-panel ${cls}"${id ? ` id="${id}"` : ""}><header class="as-panel-head"><h3 class="as-panel-title">${esc(title)}</h3><div class="as-panel-side">${meta ? `<span class="as-panel-meta">${meta}</span>` : ""}${actions}</div></header><div class="as-panel-body${flush ? " is-flush" : ""}">${body}</div></section>`;
}
const badge = (text, tone = "neutral", { dot = true, ico = "" } = {}) =>
  `<span class="as-badge as-badge-${tone}">${ico ? icon(ico, 12) : dot ? '<span class="as-badge-dot" aria-hidden="true"></span>' : ""}${esc(text)}</span>`;
function meter(value, label = t("Relevância")) {
  const v = Math.max(0, Math.min(1, Number(value) || 0));
  const on = Math.round(v * 10);
  const level = v >= 0.8 ? "high" : v >= 0.5 ? "mid" : "low";
  const cells = Array.from({ length: 10 }, (_, i) => `<span class="as-rel-seg${i < on ? " is-on" : ""}"></span>`).join("");
  return `<div class="as-rel is-${level}" role="meter" aria-valuemin="0" aria-valuemax="1" aria-valuenow="${v.toFixed(2)}" aria-label="${esc(label)}"><span class="as-rel-bar" aria-hidden="true">${cells}</span><span class="as-rel-value">${v.toFixed(2)}</span></div>`;
}
function metric(label, value, unit = "", foot = "") {
  return `<div class="as-metric${foot ? " is-featured" : ""}"><div class="as-metric-label">${esc(label)}</div><div class="as-metric-value">${value}${unit ? `<span class="as-metric-unit">${esc(unit)}</span>` : ""}</div><div class="as-metric-foot"><span class="as-delta">${foot}</span></div></div>`;
}
const btn = (label, { variant = "secondary", size = "sm", ico = "", attrs = "" } = {}) =>
  `<button type="button" class="as-btn as-btn-${variant} as-btn-${size}" ${attrs}>${ico ? icon(ico, size === "sm" ? 14 : 16) : ""}<span class="as-btn-label">${label}</span></button>`;
/* ---------- Domain vocabulary ---------- */
// The language is fixed for the whole page load (changing it reloads), so labels are translated once here.
const TYPE_LABELS = { regra: t("Regra"), decisao: t("Decisão"), fato: t("Fato"), armadilha: t("Armadilha"), estado: t("Estado"), episodio: t("Episódio") };
const TYPE_HINTS = {
  regra: t("Como fazer: regra, por quê, como aplicar."),
  decisao: t("O que foi decidido e por quê."),
  fato: t("Arquitetura, configuração, integração."),
  armadilha: t("Sintoma, causa e solução."),
  estado: t("Onde o projeto parou. Um por projeto."),
  episodio: t("Registro de sessão. Vence em 45 dias."),
};
const STATUS_LABELS = { active: t("Ativa"), archived: t("Arquivada"), superseded: t("Substituída") };
const ISSUE_LABELS = {
  too_long: t("Grandes demais"), many_subjects: t("Vários assuntos"), duplicate: t("Duplicadas"), many_states: t("Estados repetidos"),
  conflict: t("Contradições"), glued_words: t("Palavras grudadas"), ephemeral: t("Frases que envelhecem"), instruction: t("Parecem ordens"), long: t("Longas"),
  expired_episode: t("Episódios vencidos"), no_vector: t("Sem vetor"), summary_long: t("Resumo longo"), legacy_type: t("Tipo antigo"),
  unverified: t("Sem confirmação"), never_used: t("Nunca usadas"),
};
const SEVERITY = { alta: [t("Alta"), "danger"], media: [t("Média"), "warning"], baixa: [t("Baixa"), "neutral"] };
const typeLabel = (type) => TYPE_LABELS[type] || type || "—";
const ago = (iso) => {
  if (!iso) return "—";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / DAY);
  if (days < 1) return t("hoje");
  if (days === 1) return t("ontem");
  if (days < 30) return t("há {n} dias", { n: days });
  return dateFmt.format(new Date(iso));
};
const day = (iso) => (iso ? dateFmt.format(new Date(iso)) : "—");

/* ---------- State and storage ---------- */
const S = {
  filters: { projects: [], types: [] },
  overview: null,
  system: null,
  route: "",
  lib: { q: "", project: "", type: "", status: "active", order: "updated", items: [], total: 0, selected: "" },
  rules: null,
  health: null,
  curator: null,
  healthKind: "",
  healthProject: "",
  editing: null,
  dirty: false,
  pageAbort: null,
};
const store = {
  get(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {}
  },
};

/* ---------- Network ---------- */
async function api(url, opt = {}) {
  const r = await fetch(url, {
    signal: opt.signal || AbortSignal.timeout(120000),
    ...opt,
    headers: { "Content-Type": "application/json", "X-Hipocampo-Lang": LANG, ...(opt.headers || {}) },
  });
  if (r.status === 401) {
    showLogin();
    const error = new Error(t("Sua sessão expirou. Entre novamente."));
    error.status = 401;
    throw error;
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const error = new Error(t(j.error || r.statusText || "Falha na requisição"));
    error.status = r.status;
    throw error;
  }
  return j;
}
// One signal per screen: leaving the screen cancels what it was still loading.
function pageSignal(timeout = 60000) {
  return AbortSignal.any([S.pageAbort.signal, AbortSignal.timeout(timeout)]);
}
const isAbort = (e) => e?.name === "AbortError" || S.pageAbort?.signal.aborted;

/* ---------- Toast ---------- */
let toastTimer;
function toast(message, { error = false, action } = {}) {
  const el = $("#toast");
  clearTimeout(toastTimer);
  el.className = `toast${error ? " is-error" : ""}`;
  el.innerHTML = `<span class="ico">${icon(error ? "alert" : "check")}</span><span>${esc(message)}</span>${action ? btn(esc(action.label), { variant: "ghost", attrs: 'id="toastAction"' }) : ""}`;
  el.hidden = false;
  if (action) $("#toastAction").onclick = () => {
    el.hidden = true;
    action.run();
  };
  toastTimer = setTimeout(() => (el.hidden = true), action ? 9000 : 5000);
}
const reportError = (e) => !isAbort(e) && e?.status !== 401 && toast(e?.message || String(e), { error: true });

/* ---------- Boot, login, session ---------- */
function showLogin() {
  $("#boot").hidden = true;
  $("#app").hidden = true;
  $("#login").hidden = false;
  closeDrawer(true);
  setTimeout(() => $("#loginKey").focus(), 0);
}
async function boot() {
  $("#bootCore").innerHTML = core("thinking", 96, false);
  $("#bootText").textContent = t("Verificando seu acesso…");
  $("#bootRetry").hidden = true;
  try {
    const r = await fetch("/dashboard/api/session", { signal: AbortSignal.timeout(15000) });
    if (r.status === 401) return showLogin();
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    await startApp();
  } catch {
    $("#bootCore").innerHTML = core("idle", 96, false);
    $("#bootText").textContent = t("Não consegui falar com o painel. Confira a conexão e tente de novo.");
    $("#bootRetry").hidden = false;
  }
}
$("#bootRetry").onclick = boot;
$("#loginForm").onsubmit = async (event) => {
  event.preventDefault();
  const error = $("#loginError");
  error.hidden = true;
  $("#loginKey").removeAttribute("aria-invalid");
  if (!$("#loginKey").value) {
    error.textContent = t("Digite a senha do painel.");
    error.hidden = false;
    $("#loginKey").setAttribute("aria-invalid", "true");
    return $("#loginKey").focus();
  }
  $("#loginBtn").disabled = true;
  try {
    const r = await fetch("/dashboard/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: $("#loginKey").value }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(t(j.error || "Não foi possível entrar."));
    $("#loginKey").value = "";
    $("#login").hidden = true;
    await startApp();
  } catch (e) {
    error.textContent = e.message;
    error.hidden = false;
    $("#loginKey").setAttribute("aria-invalid", "true");
    $("#loginKey").focus();
  } finally {
    $("#loginBtn").disabled = false;
  }
};
async function logout() {
  await fetch("/dashboard/logout", { method: "POST" }).catch(() => {});
  location.hash = "";
  showLogin();
}
$$("[data-logout]").forEach((b) => (b.onclick = logout));

async function startApp() {
  $("#bootText").textContent = t("Carregando a memória…");
  const [filters, overview] = await Promise.all([
    api("/dashboard/api/filters").catch(() => ({ projects: [], types: [] })),
    api("/dashboard/api/overview").catch(() => null),
  ]);
  S.filters = { projects: filters.projects || [], types: filters.types || [] };
  S.overview = overview;
  $("#boot").hidden = true;
  $("#login").hidden = true;
  $("#app").hidden = false;
  hydrateIcons($("#app"));
  hydrateIcons($("#drawerBack"));
  hydrateIcons($("#paletteBack"));
  renderRail();
  refreshSystem();
  loadRules().catch(() => {}); // only the count in the navigation; the screen loads its own and shows errors
  route();
}

/* ---------- Navigation ---------- */
function renderRail() {
  const o = S.overview;
  $("#navCount").textContent = o ? fmt.format(o.active ?? o.total ?? 0) : "";
  renderRailStatus();
}
const projectList = () => (S.overview?.byProject?.length ? S.overview.byProject : S.filters.projects.map((project) => ({ project, count: null })));
function renderRailStatus() {
  const sys = S.system;
  const ok = sys ? sys.ok : null;
  const title = ok === false ? t("API fora do ar") : ok ? t("Online") : t("Verificando");
  const detail = ok === false ? t("busca e gravação indisponíveis") : ok ? `${sys.latencyMs ?? "—"} ms` : t("conferindo a API");
  const tone = ok === false ? "is-bad" : ok ? "is-ok" : "is-wait";
  $("#railStatus").className = `rail-status ${tone}`;
  $("#railStatus").title = `${title}: ${detail}`;
  $("#railStatus").innerHTML = `<span class="status-dot" aria-hidden="true"></span><span class="rail-status-text"><b>${esc(title)}</b><span>${esc(detail)}</span></span>`;
}
async function refreshSystem() {
  try {
    S.system = await api("/dashboard/api/system", { signal: AbortSignal.timeout(8000) });
  } catch {
    S.system = { ok: false };
  }
  renderRailStatus();
}
setInterval(() => !document.hidden && !$("#app").hidden && refreshSystem(), 30000);

/* ---------- Router ---------- */
const ROUTES = { memorias: t("Memórias"), regras: t("Regras globais"), saude: t("Saúde da memória"), backup: t("Backup"), instalacao: t("Instalação") };
const LABELS = { memorias: t("Biblioteca"), regras: t("Todo agente, todo projeto"), saude: t("Curadoria"), backup: t("Dados"), instalacao: t("PC novo") };
const libLead = () => (S.lib.project ? t("Só o projeto {project}, do mais recente ao mais antigo.", { project: S.lib.project }) : t("Tudo o que os agentes guardaram, do mais recente ao mais antigo."));
function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}
window.addEventListener("hashchange", () => route());
function route() {
  if ($("#app").hidden) return;
  const [, name = "memorias", id = ""] = location.hash.match(/^#\/([a-z]+)(?:\/(.+))?$/) || [];
  const page = ROUTES[name] ? name : "memorias";
  const changed = page !== S.route;
  if (changed) {
    S.pageAbort?.abort();
    S.pageAbort = new AbortController();
    $("#pageActions").innerHTML = "";
    $("#pageMeta").textContent = "";
  }
  S.route = page;
  $("#app").dataset.route = page;
  $$(".rail-nav a").forEach((a) => (a.dataset.route === page ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  $("#pageTitle").textContent = ROUTES[page];
  $("#pageLabel").textContent = LABELS[page];
  document.title = `${ROUTES[page]} · Hipocampo`;
  $("#rail").classList.remove("is-open");
  $("#menuBtn").setAttribute("aria-expanded", "false");
  if (page === "memorias") renderLibrary(changed, id ? safeDecode(id) : "");
  if (page === "regras" && changed) renderRules();
  if (page === "saude") renderHealth(true);
  if (page === "backup" && changed) renderBackup();
  if (page === "instalacao" && changed) renderInstall();
  if (changed) $("#main").focus({ preventScroll: true });
}

const fold = (s) => String(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/* ================= Memórias ================= */
let libTimer;
function libQuery(extra = {}) {
  const q = new URLSearchParams();
  const l = { ...S.lib, ...extra };
  for (const k of ["q", "project", "type", "status", "order"]) if (l[k]) q.set(k, l[k]);
  return q;
}
function renderLibrary(fresh, id) {
  if (fresh || !$(".library")) {
    const opt = (values, current, all, labels = {}) => `<option value="">${all}</option>${values.map((v) => `<option value="${esc(v)}"${v === current ? " selected" : ""}>${esc(labels[v] || v)}</option>`).join("")}`;
    $("#main").innerHTML = `<div class="library" id="library">
      <section class="lib-list" aria-label="${t("Lista de memórias")}">
        <div class="lib-filters">
          <div class="as-input-wrap">${icon("search")}<label class="sr-only" for="libQ">${t("Buscar por palavra")}</label><input class="as-input" id="libQ" type="search" placeholder="${t("Filtrar por título ou texto…")}" value="${esc(S.lib.q)}" /></div>
          <label class="sr-only" for="libProject">${t("Projeto")}</label><select class="pill-select" id="libProject">${opt(S.filters.projects, S.lib.project, t("Todos os projetos"))}</select>
          <label class="sr-only" for="libType">${t("Tipo")}</label><select class="pill-select" id="libType">${opt(S.filters.types, S.lib.type, t("Todos os tipos"), TYPE_LABELS)}</select>
          <label class="sr-only" for="libStatus">${t("Situação")}</label><select class="pill-select" id="libStatus">${opt(["active", "archived", "superseded"], S.lib.status, t("Todas as situações"), { active: t("Ativas"), archived: t("Arquivadas"), superseded: t("Substituídas") })}</select>
          <label class="sr-only" for="libOrder">${t("Ordem")}</label><select class="pill-select" id="libOrder"><option value="updated"${S.lib.order === "updated" ? " selected" : ""}>${t("Atualizadas primeiro")}</option><option value="importance"${S.lib.order === "importance" ? " selected" : ""}>${t("Mais importantes")}</option><option value="created"${S.lib.order === "created" ? " selected" : ""}>${t("Criadas primeiro")}</option></select>
        </div>
        <p class="lib-count"><span id="libCount">${t("Carregando…")}</span></p>
        <ul class="lib-items" id="libItems"></ul>
        <div class="lib-more" id="libMore" hidden>${btn(t("Carregar mais"), { attrs: 'id="libMoreBtn"' })}</div>
      </section>
      <section class="reader" id="reader" aria-live="polite"></section>
    </div>`;
    $("#libQ").oninput = (e) => {
      clearTimeout(libTimer);
      libTimer = setTimeout(() => {
        S.lib.q = e.target.value.trim();
        loadLibrary();
      }, 250);
    };
    for (const [elId, key] of [["libProject", "project"], ["libType", "type"], ["libStatus", "status"], ["libOrder", "order"]])
      $(`#${elId}`).onchange = (e) => {
        S.lib[key] = e.target.value;
        loadLibrary();
      };
    $("#libMoreBtn").onclick = () => loadLibrary(true);
    $("#pageActions").innerHTML = `<a class="as-btn as-btn-link" id="exportJson" href="#">${t("Exportar JSON")} <span aria-hidden="true">›</span></a><a class="as-btn as-btn-link" id="exportMd" href="#">${t("Exportar MD")} <span aria-hidden="true">›</span></a>`;
    loadLibrary();
  }
  S.lib.selected = id;
  $("#library").classList.toggle("has-reader", Boolean(id));
  $$(".lib-item").forEach((b) => b.setAttribute("aria-current", String(b.dataset.id === id)));
  loadReader(id);
  $("#pageMeta").textContent = libLead();
}
async function loadLibrary(more = false) {
  const offset = more ? S.lib.items.length : 0;
  const q = libQuery();
  $("#exportJson").href = `/dashboard/api/export?${libQuery({})}&format=json`;
  $("#exportMd").href = `/dashboard/api/export?${libQuery({})}&format=md`;
  q.set("limit", "30");
  q.set("offset", String(offset));
  try {
    const d = await api(`/dashboard/api/knowledge?${q}`, { signal: pageSignal() });
    if (S.route !== "memorias") return;
    S.lib.items = more ? [...S.lib.items, ...(d.items || [])] : d.items || [];
    S.lib.total = d.total || 0;
    renderLibItems();
  } catch (e) {
    if (isAbort(e)) return;
    $("#libItems").innerHTML = `<li class="side-empty">${t("Não foi possível carregar a lista.")} ${esc(e.message)}</li>`;
    $("#libCount").textContent = t("Falha ao carregar");
  }
  $("#pageMeta").textContent = libLead();
}
function renderLibItems() {
  const { items, total } = S.lib;
  $("#libCount").textContent = `${fmt.format(total)} ${total === 1 ? t("memória") : t("memórias")}`;
  $("#libItems").innerHTML = items.length
    ? items
        .map(
          (m) => `<li><button type="button" class="lib-item${m.status !== "active" ? " is-faded" : ""}" data-id="${esc(m.id)}" aria-current="${m.id === S.lib.selected}">
          <b>${esc(m.title)}</b>
          <span class="meta"><span>${esc(m.project)}</span><span>${esc(typeLabel(m.type))}</span><span>${esc(ago(m.updated_at))}</span>${m.status !== "active" ? badge(STATUS_LABELS[m.status] || m.status, "warning", { dot: false }) : ""}</span>
          <p>${esc(m.summary || String(m.content || "").slice(0, 160))}</p></button></li>`,
        )
        .join("")
    : `<li class="side-empty">${t("Nenhuma memória com esses filtros.")}</li>`;
  $("#libMore").hidden = items.length >= total;
  $$(".lib-item").forEach((b) => (b.onclick = () => go(`#/memorias/${encodeURIComponent(b.dataset.id)}`)));
}
async function loadReader(id) {
  const reader = $("#reader");
  if (!id) {
    reader.innerHTML = `<div class="reader-empty"><p><b>${t("Escolha uma memória para ler.")}</b></p><p>${t("Atalhos: / filtra a lista, N cria uma nova.")}</p></div>`;
    return;
  }
  reader.innerHTML = `<div class="reader-empty">${core("thinking", 64, t("Abrindo memória"))}</div>`;
  try {
    const [m, related] = await Promise.all([
      api(`/dashboard/api/knowledge/${encodeURIComponent(id)}`, { signal: pageSignal() }),
      api(`/dashboard/api/knowledge/${encodeURIComponent(id)}/related?limit=6`, { signal: pageSignal() }).catch(() => ({ results: [] })),
    ]);
    if (S.lib.selected !== id || S.route !== "memorias") return;
    renderReader(m, related.results || []);
  } catch (e) {
    if (isAbort(e)) return;
    reader.innerHTML = `<div class="reader-empty">${icon("alert", 28)}<p>${e.status === 404 ? t("Esta memória não existe mais.") : esc(t("Não foi possível abrir: {error}", { error: e.message }))}</p>${btn(t("Voltar à lista"), { attrs: 'id="readerBackErr"' })}</div>`;
    $("#readerBackErr").onclick = () => go("#/memorias");
  }
}
function renderReader(m, related) {
  const verified = m.verified_at || m.updated_at;
  const staleDays = Math.floor((Date.now() - new Date(verified).getTime()) / DAY);
  const expired = m.expires_at && new Date(m.expires_at).getTime() < Date.now();
  const notices = [
    m.superseded_by
      ? `<div class="reader-notice"><span class="ico">${icon("alert")}</span><div>${t("Esta memória foi substituída por {link} e não aparece mais na busca.", { link: `<a href="#/memorias/${encodeURIComponent(m.superseded_by)}">${esc(m.superseded_by_title || t("outra memória"))}</a>` })}</div></div>`
      : "",
    expired ? `<div class="reader-notice"><span class="ico">${icon("clock")}</span><div>${esc(t("Venceu em {date}. Episódios vencidos saem da busca na próxima faxina.", { date: day(m.expires_at) }))}</div></div>` : "",
    !m.superseded_by && m.status === "active" && staleDays > 90 && m.type !== "estado"
      ? `<div class="reader-notice is-info"><span class="ico">${icon("clock")}</span><div>${esc(t("Ninguém confirma esta memória há {n} dias. Se ela continua valendo, confirme; se mudou, edite.", { n: fmt.format(staleDays) }))}</div></div>`
      : "",
  ].join("");
  const facts = [
    ["ID", `<span>${esc(m.id)}</span>`],
    [t("Projeto"), esc(m.project)],
    [t("Tipo"), esc(typeLabel(m.type))],
    [t("Importância"), `${esc(m.importance)}/10`],
    [t("Situação"), esc(STATUS_LABELS[m.status] || m.status)],
    [t("Criada"), esc(day(m.created_at))],
    [t("Atualizada"), esc(day(m.updated_at))],
    [t("Confirmada"), esc(m.verified_at ? day(m.verified_at) : t("nunca"))],
    [t("Vale desde"), esc(m.valid_from ? day(m.valid_from) : "—")],
    [t("Vence"), esc(m.expires_at ? day(m.expires_at) : "—")],
    [t("Consultas"), esc(m.retrieval_count != null ? fmt.format(m.retrieval_count) : "—")],
    [t("Origem"), esc(m.source || "—")],
  ];
  const relList = related.length
    ? `<ul class="links-list">${related.map((r) => `<li><button type="button" data-goto="${esc(r.id)}"><b>${esc(r.title)}</b>${meter(r.similarity, t("Similaridade com {title}", { title: r.title }))}</button></li>`).join("")}</ul>`
    : `<p class="panel-note">${t("Sem vizinhas: a memória ainda não tem vetor ou é única no assunto.")}</p>`;
  const history = [
    ...(m.superseded_by ? [`<li><button type="button" data-goto="${esc(m.superseded_by)}">${icon("chevron", 12)}<b>${esc(m.superseded_by_title || m.superseded_by)}</b><span class="mono">${t("vigente")}</span></button></li>`] : []),
    ...(m.supersedes || []).map((o) => `<li><button type="button" data-goto="${esc(o.id)}">${icon("back", 12)}<b>${esc(o.title)}</b><span class="mono">${esc(day(o.updated_at))}</span></button></li>`),
  ];
  $("#reader").innerHTML = `<article class="reader-inner">
    ${btn(t("Lista"), { variant: "ghost", ico: "back", attrs: 'id="readerBack"' }).replace('class="as-btn ', 'class="reader-back as-btn ')}
    <header class="reader-head">
      <p class="reader-label">${[typeLabel(m.type), m.project, t("importância {n}", { n: m.importance })].map(esc).join(" · ")}${m.status !== "active" ? ` · <span class="is-warn">${esc(STATUS_LABELS[m.status] || m.status)}</span>` : ""}</p>
      <h2>${esc(m.title)}</h2>
      ${m.summary ? `<p class="reader-summary">${esc(m.summary)}</p>` : ""}
      <div class="reader-actions">
        ${btn(t("Editar"), { variant: "secondary", attrs: 'id="rEdit"' })}
        ${m.status === "active" && !m.superseded_by ? btn(t("Confirmar que vale"), { variant: "ghost", attrs: 'id="rVerify"' }) : ""}
        ${!m.superseded_by ? btn(t("Substituída por…"), { variant: "ghost", attrs: 'id="rSupersede"' }) : ""}
        ${m.status === "archived" ? btn(t("Reativar"), { variant: "ghost", attrs: 'id="rActive"' }) : m.status === "active" ? btn(t("Arquivar"), { variant: "ghost", attrs: 'id="rArchive"' }) : ""}
        ${btn(t("Copiar ID"), { variant: "ghost", attrs: 'id="rCopy"' })}
      </div>
    </header>
    ${notices}
    <section class="card reader-body" aria-label="${t("Conteúdo")}"><div class="reader-content">${esc(m.content)}</div><p class="reader-foot">${(m.tags || []).map((tag) => `<span>#${esc(tag)}</span>`).join("")}<span>${t("{n} caracteres", { n: fmt.format(String(m.content || "").length) })}</span></p></section>
    <div class="reader-grid">
      ${panel(t("Relacionadas"), relList, { meta: t("por vetor") })}
      ${panel(t("Detalhes"), `<dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`)}
    </div>
    ${history.length ? panel(t("Histórico de versões"), `<ul class="links-list">${history.join("")}</ul>`) : ""}
  </article>`;
  $("#readerBack").onclick = () => go("#/memorias");
  $("#rEdit").onclick = () => openEditor(m);
  $("#rCopy").onclick = () => navigator.clipboard?.writeText(m.id).then(() => toast(t("ID copiado.")), () => toast(t("O navegador não permitiu copiar."), { error: true }));
  if ($("#rVerify")) $("#rVerify").onclick = (e) => patchMemory(m.id, { verified: true }, t("Confirmada: continua valendo."), e.currentTarget);
  if ($("#rArchive")) $("#rArchive").onclick = (e) => patchMemory(m.id, { status: "archived" }, t("Arquivada. Ela sai da busca, mas continua aqui."), e.currentTarget);
  if ($("#rActive")) $("#rActive").onclick = (e) => patchMemory(m.id, { status: "active" }, t("Reativada."), e.currentTarget);
  if ($("#rSupersede"))
    $("#rSupersede").onclick = () =>
      openPalette({
        pick: true,
        title: t("Qual memória substitui “{title}”?", { title: m.title }),
        exclude: m.id,
        onPick: async (target) => {
          try {
            await api(`/dashboard/api/knowledge/${encodeURIComponent(m.id)}/supersede`, { method: "POST", body: JSON.stringify({ supersededBy: target.id }) });
            toast(t("Substituída por “{title}”. A antiga sai da busca e continua consultável.", { title: target.title }));
            await refreshAfterChange(m.id);
          } catch (e) {
            reportError(e);
          }
        },
      });
  $$("[data-goto]", $("#reader")).forEach((b) => (b.onclick = () => go(`#/memorias/${encodeURIComponent(b.dataset.goto)}`)));
}
async function patchMemory(id, body, message, button) {
  if (button) button.disabled = true;
  try {
    await api(`/dashboard/api/knowledge/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(body) });
    toast(message);
    await refreshAfterChange(id);
  } catch (e) {
    if (button) button.disabled = false;
    reportError(e);
  }
}
async function refreshAfterChange(id) {
  S.overview = await api("/dashboard/api/overview").catch(() => S.overview);
  renderRail();
  if (S.route === "memorias") {
    await loadLibrary();
    if (id && S.lib.selected === id) loadReader(id);
  } else if (S.route === "saude") renderHealth(true);
}
function openMemory(id) {
  go(`#/memorias/${encodeURIComponent(id)}`);
}

/* ================= Regras globais ================= */
// How a rule reaches the agent. The server decides what fits and builds the text (app/src/rules.js).
const RULE_MODES = [
  ["whole", t("Inteira"), t("O agente recebe o texto completo e segue sempre.")],
  ["title", t("Só o título"), t("O agente vê que a regra existe e abre o texto quando o assunto aparecer.")],
  ["none", t("Não enviar"), t("Fica guardada. O agente só encontra se pesquisar.")],
];
const ruleModeLabel = (mode) => RULE_MODES.find(([key]) => key === mode)[1];
const rulesView = { q: "", open: new Set() };
let rulesQueue = Promise.resolve();
function setRules(data) {
  S.rules = data;
  $("#navRules").textContent = fmt.format(data.rules.length);
}
async function loadRules() {
  setRules(await api("/dashboard/api/rules"));
}
async function renderRules() {
  $("#pageMeta").textContent = t("Escolha o que cada agente lê ao começar uma sessão, em qualquer projeto.");
  rulesView.q = "";
  $("#main").innerHTML = `<div class="reader-empty">${core("thinking", 72, t("Lendo as regras globais"))}</div>`;
  try {
    setRules(await api("/dashboard/api/rules", { signal: pageSignal() }));
  } catch (e) {
    if (isAbort(e)) return;
    $("#main").innerHTML = `<div class="reader-empty">${icon("alert", 28)}<p>${esc(t("Não foi possível ler as regras globais: {error}", { error: e.message }))}</p>${btn(t("Tentar de novo"), { attrs: 'id="rulesRetry"' })}</div>`;
    $("#rulesRetry").onclick = renderRules;
    return;
  }
  $("#main").innerHTML = `<section class="rg-space" id="rgSpace" aria-label="${t("Espaço da folha")}"></section>
    <div class="rg-tools"><div class="as-input-wrap rg-search">${icon("search")}<label class="sr-only" for="rgQ">${t("Buscar regra")}</label><input class="as-input" id="rgQ" type="search" placeholder="${esc(t("Buscar entre {n} regras", { n: fmt.format(S.rules.rules.length) }))}" /></div>${btn(t("Ver a folha do agente"), { size: "md", attrs: 'id="rgSheetBtn"' })}</div>
    <div id="rgGroups"></div>
    <dialog class="rg-dlg" id="rgDlg" aria-labelledby="rgDlgTitle"><header><h2 id="rgDlgTitle">${t("A folha que o agente recebe.")}</h2>${btn(t("Fechar"), { attrs: 'id="rgDlgClose"' })}</header><div class="rg-sheet" id="rgSheet" tabindex="0"></div></dialog>`;
  $("#rgQ").oninput = (e) => {
    rulesView.q = e.target.value.trim();
    drawRuleGroups();
  };
  $("#rgSheetBtn").onclick = () => {
    $("#rgSheet").textContent = S.rules.text || t("Vazia: nenhuma regra é enviada.");
    $("#rgDlg").showModal();
  };
  $("#rgDlgClose").onclick = () => $("#rgDlg").close();
  $("#rgGroups").onclick = (e) => {
    const button = e.target.closest("[data-open]");
    if (!button) return;
    const { open: id } = button.dataset;
    rulesView.open.delete(id) || rulesView.open.add(id);
    drawRuleGroups();
    $(`[data-open="${id}"]`).focus({ preventScroll: true });
  };
  $("#rgGroups").onchange = (e) => changeRule(e.target.name, e.target.value);
  drawRules();
}
function drawRules() {
  drawRuleSpace();
  drawRuleGroups();
}
function drawRuleSpace() {
  const { rules, size, want, limit, missing } = S.rules;
  const sent = (kind) => rules.filter((r) => r.sent === kind);
  const whole = sent("whole"), titles = sent("title"), demoted = rules.filter((r) => r.mode === "whole" && r.sent !== "whole");
  const over = demoted.length, used = over ? want : size, pct = Math.round((used / limit) * 100);
  const status = over ? badge(t("Não cabe tudo"), "danger") : pct >= 85 || missing ? badge(t("Quase cheia"), "warning") : badge(t("Cabe com folga"), "success");
  const width = (n) => `style="width:${(n / limit) * 100}%"`;
  const names = demoted.map((r) => r.title).join("; ");
  $("#rgSpace").innerHTML = `<div class="rg-space-top"><div><p class="rg-big">${esc(t("{n}% da folha", { n: fmt.format(pct) }))}</p><p class="rg-dim">${esc(
    over
      ? t("As inteiras somam {n} caracteres e o limite é {limit}.", { n: fmt.format(want), limit: fmt.format(limit) })
      : t("{n} de {limit} caracteres. Esse é o limite do Claude Code para cada folha.", { n: fmt.format(size), limit: fmt.format(limit) }),
  )}</p></div>${status}</div>
    <div class="rg-bar" role="img" aria-label="${esc(t("{n}% da folha", { n: fmt.format(pct) }))}">${whole.map((r) => `<i ${width(r.size)} title="${esc(r.title)}"></i>`).join("")}${titles.length ? `<i class="is-title" ${width(titles.reduce((sum, r) => sum + r.size, 0))}></i>` : ""}</div>
    <div class="rg-key rg-dim"><span>${esc(whole.length === 1 ? t("1 inteira") : t("{n} inteiras", { n: whole.length }))}</span><span class="is-title">${esc(t("{n} só com o título", { n: titles.length }))}</span><span class="is-free">${t("Livre")}</span></div>
    ${over ? `<p class="rg-warn" role="status">${esc(over === 1 ? t("Uma regra inteira não coube e vai só com o título: {names}. Para corrigir, passe alguma regra para “Só o título”.", { names }) : t("{n} regras inteiras não couberam e vão só com o título: {names}. Para corrigir, passe alguma regra para “Só o título”.", { n: over, names }))}</p>` : ""}
    ${missing ? `<p class="rg-warn is-soft" role="status">${esc(missing === 1 ? t("Um título não coube. O agente é avisado de que existe mais uma regra e de como procurar.") : t("{n} títulos não couberam. O agente é avisado de que existem mais {n} regras e de como procurar.", { n: missing }))}</p>` : ""}`;
}
function drawRuleGroups() {
  const q = fold(rulesView.q);
  const seen = S.rules.rules.filter((r) => !q || fold(`${r.title} ${r.summary || ""} ${r.content}`).includes(q));
  const row = (r) => {
    const open = rulesView.open.has(r.id);
    return `<li class="rg-row"><button type="button" class="rg-open" data-open="${r.id}" aria-expanded="${open}">${icon("chevron", 14)}<span><b>${esc(r.title)}</b>${r.summary ? `<small>${esc(r.summary)}</small>` : ""}</span></button>
      <fieldset class="rg-seg" aria-label="${esc(t("Como enviar: {title}", { title: r.title }))}">${RULE_MODES.map(([mode, label]) => `<label><input type="radio" name="${r.id}" value="${mode}"${r.mode === mode ? " checked" : ""} />${label}</label>`).join("")}</fieldset>
      ${open ? `<div class="rg-text"><p>${esc(r.content)}</p><a class="as-btn as-btn-secondary as-btn-sm" href="#/memorias/${r.id}">${t("Abrir para editar")}</a></div>` : ""}</li>`;
  };
  $("#rgGroups").innerHTML = RULE_MODES.map(([mode, label, hint]) => {
    const list = seen.filter((r) => r.mode === mode);
    return `<section class="rg-group" aria-labelledby="rg-${mode}"><h2 class="rg-gh" id="rg-${mode}">${label} <span>${fmt.format(list.length)}</span></h2><p class="rg-dim">${hint}</p>
      ${list.length ? `<ul class="rg-list">${list.map(row).join("")}</ul>` : `<p class="rg-list rg-none">${q ? t("Nada com essa busca aqui.") : t("Nenhuma regra aqui.")}</p>`}</section>`;
  }).join("");
}
// One change at a time: each answer carries the whole sheet, and an old one must not land on top of a newer.
function changeRule(id, mode, undo = true) {
  rulesQueue = rulesQueue.then(async () => {
    const before = S.rules.rules.find((r) => r.id === id)?.mode;
    try {
      setRules(await api(`/dashboard/api/rules/${id}`, { method: "PUT", body: JSON.stringify({ mode }) }));
      toast(t("Agora: {mode}", { mode: ruleModeLabel(mode) }), undo && before ? { action: { label: t("Desfazer"), run: () => changeRule(id, before, false) } } : {});
    } catch (e) {
      reportError(e);
    }
    if (S.route !== "regras" || !$("#rgGroups")) return;
    // Safari does not focus a clicked radio: focus stays on the page around it.
    const at = document.activeElement, focused = at?.name === id || at === document.body || at === $("#main");
    drawRules();
    if (focused) $(`input[name="${id}"]:checked`)?.focus({ preventScroll: true });
  });
}

/* ================= Saúde ================= */
async function renderHealth(load) {
  if (load || !$(".health")) {
    $("#main").innerHTML = `<div class="page-pad"><div class="health" id="health"><div class="reader-empty">${core("thinking", 72, t("Lendo a fila de curadoria"))}</div></div></div>`;
    const q = new URLSearchParams({ limit: "500" });
    if (S.healthProject) q.set("project", S.healthProject);
    try {
      const [review, curator, system, overview, searches, backup] = await Promise.all([
        api(`/dashboard/api/review?${q}`, { signal: pageSignal(30000) }),
        api("/dashboard/api/curator", { signal: pageSignal(15000) }).catch(() => null),
        api("/dashboard/api/system", { signal: pageSignal(8000) }).catch(() => ({ ok: false })),
        api("/dashboard/api/overview", { signal: pageSignal(15000) }).catch(() => S.overview),
        api("/dashboard/api/searches", { signal: pageSignal(15000) }).catch(() => null),
        api("/dashboard/api/backup", { signal: pageSignal(8000) }).catch(() => null),
      ]);
      Object.assign(S, { health: review, curator, system, overview, searches, backup });
      renderRail();
    } catch (e) {
      if (isAbort(e)) return;
      $("#health").innerHTML = `<div class="reader-empty">${icon("alert", 28)}<p>${esc(t("Não foi possível ler a fila de curadoria: {error}", { error: e.message }))}</p>${btn(t("Tentar de novo"), { attrs: 'id="healthRetry"' })}</div>`;
      $("#healthRetry").onclick = () => renderHealth(true);
      return;
    }
  }
  if (S.route !== "saude") return;
  const d = S.health || { issues: [], counts: {}, memories: 0, total: 0 };
  const issues = Array.isArray(d.issues) ? d.issues : [];
  const serious = new Set(issues.filter((i) => i.severity !== "baixa").flatMap((i) => i.ids));
  const score = d.memories ? Math.round(((d.memories - serious.size) / d.memories) * 100) : 100;
  const kind = S.healthKind && d.counts?.[S.healthKind] ? S.healthKind : "";
  const shown = issues.filter((i) => !kind || i.kind === kind);
  $("#navHealth").textContent = d.total ? fmt.format(d.total) : "";
  $("#navHealth").classList.toggle("is-warn", serious.size > 0);
  $("#pageMeta").textContent = d.total
    ? t(d.total === 1 ? "1 item pede atenção. Nada é apagado, só substituído." : "{n} itens pedem atenção. Nada é apagado, só substituído.", { n: fmt.format(d.total) })
    : t("Tudo em ordem. Nada é apagado, só substituído.");
  const kinds = Object.entries(d.counts || {}).sort((a, b) => Object.keys(ISSUE_LABELS).indexOf(a[0]) - Object.keys(ISSUE_LABELS).indexOf(b[0]));
  const tabs = `<div class="as-tabs" role="tablist" aria-label="${t("Filtrar por problema")}">${[["", t("Tudo"), issues.length], ...kinds.map(([k, n]) => [k, ISSUE_LABELS[k] || k, n])]
    .map(([k, label, n]) => `<button type="button" role="tab" class="as-tab" aria-selected="${k === kind}" tabindex="${k === kind ? 0 : -1}" data-kind="${esc(k)}">${esc(label)}<span class="as-tab-count">${fmt.format(n)}</span></button>`)
    .join("")}</div>`;
  const issueCard = (issue) => {
    const [sev, tone] = SEVERITY[issue.severity] || [issue.severity, "neutral"];
    const titles = issue.ids.map((id, i) => `<button type="button" data-open="${esc(id)}">${esc(issue.titles?.[i] || id)}</button>`).join(' <span aria-hidden="true">×</span> ');
    let actions = "";
    if (issue.kind === "duplicate" && issue.ids.length === 2)
      actions += issue.ids.map((id, i) => btn(t("Manter {keep}, substituir {drop}", { keep: i + 1, drop: 2 - i }), { attrs: `data-keep="${esc(id)}" data-drop="${esc(issue.ids[1 - i])}"` })).join("");
    if (issue.kind === "unverified") actions += btn(t("Confirmar que vale"), { attrs: `data-verify="${esc(issue.ids[0])}"` });
    return `<li class="issue"><p class="issue-head"><span class="sev is-${tone}"><span class="as-badge-dot" aria-hidden="true"></span>${esc(sev)}</span><span>${esc(ISSUE_LABELS[issue.kind] || issue.kind)}</span><span>${esc(issue.project)}</span></p><p class="issue-titles">${titles}</p><p class="issue-msg">${esc(issue.message)}</p>${issue.suggestion ? `<p class="issue-fix">${esc(issue.suggestion)}</p>` : ""}${actions ? `<div class="issue-actions">${actions}</div>` : ""}</li>`;
  };
  const queue = `<div class="queue-tools">${tabs}<label class="sr-only" for="healthProject">${t("Projeto")}</label><select id="healthProject"><option value="">${t("Todos os projetos")}</option>${S.filters.projects.map((p) => `<option${p === S.healthProject ? " selected" : ""}>${esc(p)}</option>`).join("")}</select></div>
    ${shown.length ? `<ul class="queue">${shown.map(issueCard).join("")}</ul>` : `<div class="empty"><p><b>${t("Nada para cuidar aqui.")}</b></p><p>${t("As memórias deste recorte estão organizadas.")}</p></div>`}`;
  $("#health").innerHTML = `
    <div class="health-metrics">${metric(t("Saúde"), score, "%", score >= 90 ? t("organizada") : score >= 70 ? t("pede atenção") : t("precisa de faxina"))}${metric(t("Memórias ativas"), fmt.format(d.memories || 0))}${metric(t("Com problema relevante"), fmt.format(serious.size))}${metric(t("Itens na fila"), fmt.format(d.total || 0))}</div>
    <div class="health-grid">
      ${panel(t("Fila de curadoria"), queue, { meta: t("{n} de {total}", { n: fmt.format(shown.length), total: fmt.format(issues.length) }), flush: true })}
      <div class="health-side">${backupPanel(S.backup)}${curatorPanel(S.curator)}${systemPanel()}${panel(t("Como ela se mantém organizada"), `<ol class="panel-note steps"><li>${t("Na gravação, o servidor recusa memórias gigantes, avisa palavras grudadas e frases que envelhecem, e pede decisão quando já existe uma muito parecida.")}</li><li>${t("No dia a dia, os agentes atualizam o estado de cada projeto em vez de gravar diários.")}</li><li>${t("Na faxina, nada é apagado: a versão antiga é substituída e continua consultável.")}</li></ol>`)}</div>
    </div>
    ${searchesPanel(S.searches)}`;
  hydrateIcons($("#health"));
  $$("#health [data-kind]").forEach((b) => (b.onclick = () => ((S.healthKind = b.dataset.kind), renderHealth(false))));
  $("#healthProject").onchange = (e) => {
    S.healthProject = e.target.value;
    S.healthKind = "";
    renderHealth(true);
  };
  $$("#health [data-open]").forEach((b) => (b.onclick = () => openMemory(b.dataset.open)));
  $$("#health [data-verify]").forEach((b) => (b.onclick = () => patchMemory(b.dataset.verify, { verified: true }, t("Confirmada: continua valendo."), b)));
  $$("#health [data-keep]").forEach(
    (b) =>
      (b.onclick = async () => {
        b.disabled = true;
        try {
          await api(`/dashboard/api/knowledge/${encodeURIComponent(b.dataset.drop)}/supersede`, { method: "POST", body: JSON.stringify({ supersededBy: b.dataset.keep }) });
          toast(t("Duplicata substituída: ela sai da busca e continua consultável pela vigente."));
          renderHealth(true);
        } catch (e) {
          b.disabled = false;
          reportError(e);
        }
      }),
  );
  if ($("#curatorRun"))
    $("#curatorRun").onclick = async (e) => {
      e.currentTarget.disabled = true;
      try {
        await api("/dashboard/api/curator/run", { method: "POST", body: "{}" });
        toast(t("Curador iniciado. Ele trabalha uma memória por vez; o resultado aparece aqui quando terminar."));
      } catch (err) {
        reportError(err);
      }
      setTimeout(() => S.route === "saude" && renderHealth(true), 4000);
    };
  if ($("#embedMissing"))
    $("#embedMissing").onclick = async (e) => {
      e.currentTarget.disabled = true;
      try {
        const r = await api("/dashboard/api/maintenance/embed-missing", { method: "POST", body: JSON.stringify({ limit: 5 }), signal: AbortSignal.timeout(180000) });
        toast(t("Vetores gerados: {n}.", { n: fmt.format(r.updated ?? r.count ?? 0) }));
        renderHealth(true);
      } catch (err) {
        e.currentTarget.disabled = false;
        reportError(err);
      }
    };
}
/* ================= Backup ================= */
// One file for everything: Exportar generates a pg_dump -Fc of the whole database (deploy/backup.sh makes the same file);
// Restaurar validates the file, shows the summary and only replaces the data after "Restaurar agora".
const fmt1 = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const bytes = (n) => (n >= 1024 ** 3 ? `${fmt1.format(n / 1024 ** 3)} GB` : n >= 1024 ** 2 ? `${fmt1.format(n / 1024 ** 2)} MB` : `${fmt.format(Math.ceil(n / 1024))} KB`);
// pg_restore prints "2026-11-26 10:49:00 UTC" (or "-03" in another server time zone); shown in the
// browser's time, raw when it is another format.
const dumpDate = (s) => {
  const m = String(s || "").match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) (UTC|GMT|[+-]\d\d(?::?\d\d)?)$/);
  if (!m) return s || "—";
  const zone = /^[+-]/.test(m[3]) ? `${m[3].slice(0, 3)}:${m[3].replace(":", "").slice(3) || "00"}` : "Z";
  const d = new Date(`${m[1]}T${m[2]}${zone}`);
  return Number.isNaN(d.getTime()) ? s : `${dateFmt.format(d)}, ${timeFmt.format(d)}`;
};
// The menu counts active memories; the backup holds every record (superseded and archived too).
const records = (total, active) =>
  total == null ? "—" : active == null ? t("{n} registros", { n: fmt.format(total) }) : t("{n} registros ({active} ativas)", { n: fmt.format(total), active: fmt.format(active) });
function renderBackup() {
  $("#pageMeta").textContent = t("O banco inteiro num arquivo só, para guardar ou restaurar.");
  $("#main").innerHTML = `<div class="page-pad"><div class="backup" id="backup">
    ${panel(t("Exportar backup"), `<p class="panel-note">${t("Baixa um arquivo {file} com o banco inteiro: memórias, vetores, trechos e histórico. Guarde-o fora deste computador ou servidor.", { file: "<code>.dump</code>" })}</p><div class="backup-actions">${btn(t("Exportar backup"), { variant: "secondary", size: "md", attrs: 'id="backupExport"' })}<span class="backup-note" id="backupExportState" role="status" aria-live="polite"></span></div>`)}
    ${panel(t("Restaurar backup"), `<p class="panel-note">${t("Envie um arquivo exportado aqui ou gerado pelo deploy/backup.sh. Primeiro ele é conferido e você vê o resumo; nada muda até você confirmar.")}</p>
      <div class="backup-actions"><label class="as-btn as-btn-secondary as-btn-md backup-file"><span class="as-btn-label">${t("Escolher arquivo…")}</span><input type="file" id="backupFile" accept=".dump,application/octet-stream" /></label><span class="backup-note" id="backupFileState" role="status" aria-live="polite"></span></div>
      <div id="backupSummary"></div>`)}
  </div></div>`;
  $("#backupExport").onclick = exportBackup;
  $("#backupFile").onchange = (e) => e.target.files[0] && validateBackup(e.target.files[0]);
}
/* ---------- Instalação: connect a new PC (Claude Code, Codex, Antigravity) to this memory ---------- */
// The request is a key of the dictionary like any other text; {url} is filled in for each server.
function installPrompt(url) {
  return INSTALL_PROMPT.replaceAll("{url}", url);
}
async function renderInstall() {
  $("#pageMeta").textContent = t("Um pedido para colar no agente do PC novo. Ele instala e conecta a memória.");
  const info = await api("/dashboard/api/install", { signal: S.pageAbort.signal }).catch(() => ({}));
  if (S.route !== "instalacao") return;
  const url = info.url || `${location.protocol}//${location.hostname}:3001`;
  $("#main").innerHTML = `<div class="page-pad"><div class="backup install">
    ${panel(t("1. Pedido de instalação"), `<p class="panel-note">${t("No PC novo, instale só o Claude Code, o Codex, o Antigravity e o Node.js. Abra qualquer um deles, cole este pedido e siga o que ele disser.")}</p>
      <div class="backup-actions">${btn(t("Copiar pedido"), { variant: "secondary", size: "md", ico: "copy", attrs: 'id="installCopy"' })}<span class="backup-note" id="installCopyState" role="status" aria-live="polite"></span></div>
      <pre class="install-prompt" id="installPrompt" tabindex="0" aria-label="${t("Pedido de instalação")}">${esc(installPrompt(url))}</pre>`, { cls: "install-main" })}
    ${panel(t("2. Chave do servidor"), `<p class="panel-note">${t("Quando o agente pedir, clique aqui. A chave vai só para a área de transferência: não aparece na tela nem no chat, e o agente a guarda no PC sem mostrar.")}</p>
      <div class="backup-actions">${btn(t("Copiar chave"), { variant: "secondary", size: "md", attrs: 'id="installKey"' })}<span class="backup-note" id="installKeyState" role="status" aria-live="polite"></span></div>`)}
  </div></div>`;
  // Plain HTTP from another machine has no navigator.clipboard.
  const copy = (text, state, done) => (navigator.clipboard?.writeText(text) ?? Promise.reject()).then(() => { state.textContent = done; }, () => { state.textContent = t("O navegador não permitiu copiar."); });
  $("#installCopy").onclick = () => copy(installPrompt(url), $("#installCopyState"), t("Pedido copiado. Cole no agente do PC novo."));
  $("#installKey").onclick = async () => {
    const state = $("#installKeyState");
    try {
      const { key } = await api("/dashboard/api/install/key", { signal: S.pageAbort.signal });
      await copy(key, state, t("Chave copiada. Responda \"pronto\" ao agente."));
    } catch {
      state.textContent = t("Não consegui buscar a chave. Tente de novo.");
    }
  };
}
async function exportBackup(e) {
  const b = e.currentTarget;
  const state = $("#backupExportState");
  b.disabled = true;
  state.textContent = t("Gerando o backup…");
  try {
    const r = await fetch("/dashboard/api/backup/export", { method: "POST", signal: AbortSignal.timeout(20 * 60000) });
    if (r.status === 401) return showLogin();
    if (!r.ok) throw new Error(t((await r.json().catch(() => ({}))).error || r.statusText));
    const name = (r.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/)?.[1] || "hipocampo.dump";
    const blob = await r.blob();
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    state.textContent = `${name} · ${bytes(blob.size)}`;
  } catch (err) {
    state.textContent = "";
    reportError(err);
  } finally {
    b.disabled = false;
  }
}
async function validateBackup(file) {
  const state = $("#backupFileState");
  const box = $("#backupSummary");
  box.innerHTML = "";
  state.textContent = t("Conferindo {file} ({size})…", { file: file.name, size: bytes(file.size) });
  $("#backupFile").disabled = true;
  try {
    const d = await api("/dashboard/api/backup/validate", {
      method: "POST",
      body: file,
      headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name).slice(0, 200) },
      signal: AbortSignal.timeout(30 * 60000),
    });
    if (S.route !== "backup") return;
    state.textContent = "";
    const s = d.summary;
    const c = d.current || {};
    const row = (k, v) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`;
    box.innerHTML = `<div class="backup-summary">
      <div class="backup-ok">${badge(t("Arquivo válido"), "success", { ico: "check" })}<span>${esc(safeDecode(s.name))}</span></div>
      <dl class="backup-facts">
        ${row(t("No arquivo"), `<b>${records(s.entries, s.activeEntries)}</b>`)}
        ${row(t("No banco agora"), records(c.total, c.active))}
        ${row(t("Gerado em"), esc(dumpDate(s.createdAt)))}
        ${row(t("Tamanho"), bytes(s.size))}
        ${row(t("Tabelas com dados"), fmt.format(s.tables.length))}
        ${row(t("PostgreSQL de origem"), esc(s.serverVersion || "—"))}
      </dl>
      <div class="backup-warn" role="note">${icon("alert")}<p><b>${t("Restaurar troca 100% dos dados.")}</b> ${t("Tudo o que está no banco agora é apagado e substituído pelo conteúdo deste arquivo, inclusive o que os agentes gravaram depois que ele foi gerado. Se quiser poder voltar, exporte o backup atual antes.")} ${t("Só restaure arquivos que você mesmo exportou: um backup também carrega comandos do banco, e um arquivo de outra pessoa pode executá-los.")}</p></div>
      <div class="backup-actions">${btn(t("Restaurar agora"), { variant: "danger", size: "md", attrs: 'id="backupRestore"' })}${btn(t("Cancelar"), { size: "md", attrs: 'id="backupCancel"' })}<span class="backup-note" id="backupRestoreState" role="status" aria-live="polite"></span></div>
    </div>`;
    $("#backupCancel").onclick = () => {
      api("/dashboard/api/backup/cancel", { method: "POST", body: JSON.stringify({ token: d.token }) }).catch(() => {});
      box.innerHTML = "";
      $("#backupFile").value = "";
    };
    $("#backupRestore").onclick = () => restoreBackup(d);
  } catch (err) {
    if (err?.status === 401) return;
    state.textContent = "";
    box.innerHTML = `<div class="backup-warn is-error" role="alert">${icon("alert")}<p><b>${t("Arquivo recusado.")}</b> ${esc(err.message)}</p></div>`;
    $("#backupFile").value = "";
  } finally {
    if ($("#backupFile")) $("#backupFile").disabled = false;
  }
}
const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
async function restoreBackup(d) {
  const s = d.summary;
  if (!confirm(t("Restaurar {file}?\n\nO banco atual ({current}) será trocado inteiro pelo arquivo ({backup}).", { file: safeDecode(s.name), current: records(d.current?.total ?? 0, d.current?.active), backup: records(s.entries, s.activeEntries) }))) return;
  const state = $("#backupRestoreState");
  $$("#backupSummary button, #backupFile").forEach((el) => (el.disabled = true));
  state.textContent = t("Restaurando… não feche esta página.");
  try {
    const r = await api("/dashboard/api/backup/restore", { method: "POST", body: JSON.stringify({ token: d.token, confirm: "RESTAURAR" }), signal: AbortSignal.timeout(30 * 60000) });
    $("#backupSummary").innerHTML = `<div class="backup-done" role="status">${badge(t("Restaurado"), "success", { ico: "check" })}<p>${t("{records} no banco agora ({seconds} s).", { records: records(r.current?.total ?? 0, r.current?.active), seconds: fmt.format(r.seconds) })}</p></div>`;
    $("#backupFile").value = "";
    toast(t("Backup restaurado."));
    S.overview = await api("/dashboard/api/overview").catch(() => S.overview);
    renderRail();
  } catch (err) {
    if (err?.status === 401) return;
    state.textContent = "";
    $("#backupSummary").innerHTML = `<div class="backup-warn is-error" role="alert">${icon("alert")}<p><b>${t("A restauração não foi feita.")}</b> ${esc(err.message)}</p></div>`;
  } finally {
    if ($("#backupFile")) $("#backupFile").disabled = false;
  }
}

// What the memory answered to each message: the hooks' automatic searches and the agents' own.
const SEARCH_SOURCES = { hook: t("automática"), mcp: t("do agente") };
const when = (iso) => new Date(iso).toLocaleString(LOCALE, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
function searchesPanel(data) {
  const list = (data?.results || []).filter((x) => SEARCH_SOURCES[x.source]);
  if (!list.length) return panel(t("Buscas recentes"), `<p class="panel-note">${t("Nenhuma busca de hook ou de agente nos últimos 7 dias.")}</p>`);
  const item = (x) => {
    const opened = new Set(x.opened_ids || []);
    const hits = (x.memories || []).slice(0, 3).map((m) => {
      const other = x.home && m.project !== x.home && m.project !== "global" ? ` · ${esc(m.project)}` : "";
      return `<button type="button" data-open="${esc(m.id)}">${esc(m.title)}${other}${opened.has(m.id) ? ` · ${t("aberta")}` : ""}</button>`;
    }).join(" ");
    const score = x.top_score == null ? t("sem nota") : t("melhor nota {score}", { score: fmt.format(Math.round(x.top_score * 100) / 100) });
    return `<li class="search"><p class="issue-head"><span>${esc(SEARCH_SOURCES[x.source])}</span><span>${esc(x.home || x.project || t("sem projeto"))}</span><span>${esc(when(x.at))}</span><span>${esc(score)}</span></p><p class="issue-msg">${esc(x.query.slice(0, 200))}</p>${hits ? `<p class="issue-titles">${hits}</p>` : ""}</li>`;
  };
  return panel(t("Buscas recentes"), `<ul class="queue">${list.map(item).join("")}</ul>`, { meta: t("{n} nos últimos 7 dias · a busca automática só mostra o que passa de {min}", { n: fmt.format(list.length), min: fmt.format(0.6) }), flush: true });
}

function curatorPanel(c) {
  if (!c) return panel(t("Curador automático"), `<p class="panel-note">${t("O servidor de memória ainda não tem o curador (atualize o app).")}</p>`);
  if (c.enabled === false) return panel(t("Curador automático"), `<p class="panel-note">${t("Desligado no servidor (CURATOR=off).")}</p>`);
  const hosted = String(c.llm?.url || "").startsWith("anthropic:");
  const name = hosted ? "Claude Haiku" : t("LLM local");
  const state = !c.llm ? badge(t("sem LLM configurado"), "neutral") : c.llm.ready ? badge(t("{name} pronto", { name }), "success", { ico: "check" }) : badge(t("{name} indisponível", { name }), "warning", { ico: "alert" });
  const last = c.runs?.[0];
  const lines = last
    ? [
        ...(last.actions || []).map((a) => `<li>${esc(a.action)}: ${esc(a.title || "")}</li>`),
        ...(last.refused || []).map((r) => `<li class="is-bad">${t("Recusado pelas travas:")} ${esc(r.title)} — ${esc((r.problems || []).join("; "))}</li>`),
        ...(last.errors || []).map((x) => `<li class="is-bad">${t("Erro:")} ${esc(x.title || "")} ${esc(x.error)}</li>`),
        ...(last.notes || []).map((n) => `<li>${esc(n)}</li>`),
      ].slice(0, 10)
    : [];
  const body = `<div class="state-row"><span>${t("Modelo")}</span>${state}</div><div class="state-row"><span>${t("Agenda")}</span><span>${esc(t("todo dia às {hour}h · até {n} por noite", { hour: String(c.hour ?? 3).padStart(2, "0"), n: c.maxTasks }))}</span></div>
    ${last ? `<div class="state-row"><span>${t("Última execução")}</span><span>${esc(t("{date} · {actions} ações · {refused} recusadas", { date: day(last.finishedAt || last.startedAt), actions: (last.actions || []).length, refused: (last.refused || []).length }))}</span></div><ul class="log">${lines.join("") || `<li>${t("Nada para fazer.")}</li>`}</ul>` : `<p class="panel-note">${t("Ainda não rodou.")}</p>`}
    <div class="panel-actions">${btn(c.running ? t("Rodando…") : t("Rodar agora"), { attrs: `id="curatorRun"${c.running ? " disabled" : ""}` })}</div>`;
  return panel(t("Curador automático"), body);
}
// A backup older than this is not recent: the Health screen warns until a new one is made.
const BACKUP_DAYS = 7;
function backupPanel(b) {
  if (!b) return "";
  const age = b.lastBackup ? Math.floor((Date.now() - new Date(b.lastBackup).getTime()) / DAY) : null;
  const recent = age != null && age < BACKUP_DAYS;
  const state = recent ? badge(t("Backup em dia"), "success", { ico: "check" }) : badge(t("Sem backup recente"), "warning", { ico: "alert" });
  const when = age == null ? t("nenhum registrado neste banco") : `${day(b.lastBackup)} · ${age === 0 ? t("hoje") : age === 1 ? t("há 1 dia") : t("há {n} dias", { n: age })}`;
  const note = recent ? "" : `<p class="panel-note">${t("Exporte um backup e guarde-o fora deste computador ou servidor. Sem ele, um disco perdido leva todas as memórias.")}</p><div class="panel-actions"><a class="as-btn as-btn-secondary as-btn-sm" href="#/backup"><span class="as-btn-label">${t("Ir para Backup")}</span></a></div>`;
  return panel(t("Backup"), `<div class="state-row"><span>${t("Situação")}</span>${state}</div><div class="state-row"><span>${t("Último backup")}</span><span>${esc(when)}</span></div>${note}`, { id: "backupState" });
}
function systemPanel() {
  const s = S.system || {};
  const a = s.app || {};
  const o = S.overview || {};
  const missing = Math.max(0, (o.total || 0) - (o.indexed ?? o.total ?? 0));
  const rerank = typeof a.reranker === "string" ? a.reranker : a.reranker?.mode || (a.reranker ? t("ativo") : "—");
  const rows = [
    [t("API de memória"), s.ok ? badge(t("online"), "success", { ico: "check" }) : badge(t("fora do ar"), "danger", { ico: "alert" })],
    [t("Latência"), `<span class="mono">${s.latencyMs != null ? `${s.latencyMs} ms` : "—"}</span>`],
    [t("Modelo de vetores"), `<span>${a.modelReady === false ? t("carregando") : a.modelReady ? t("pronto") : "—"}</span>`],
    [t("Reranker"), `<span class="mono">${esc(rerank)}</span>`],
    [t("Trechos pendentes"), `<span class="mono">${o.passages_pending != null ? fmt.format(o.passages_pending) : "—"}</span>`],
    [t("Sem vetor"), `<span class="mono">${fmt.format(missing)}</span>`],
  ];
  return panel(t("Sistema"), `${rows.map(([k, v]) => `<div class="state-row"><span>${k}</span>${v}</div>`).join("")}${missing ? `<div class="panel-actions">${btn(t("Gerar vetores faltantes"), { attrs: 'id="embedMissing"' })}</div>` : ""}`, { meta: a.revision ? esc(a.revision) : "" });
}

/* ================= Editor ================= */
const field = (id, label, control, { full = false, hint = "" } = {}) =>
  `<div class="as-field${full ? " full" : ""}"><label class="as-field-label" for="${id}">${label}</label>${control}${hint ? `<div class="as-field-hint">${hint}</div>` : ""}</div>`;
const input = (id, value = "", attrs = "") => `<div class="as-input-wrap"><input class="as-input" id="${id}" value="${esc(value)}" ${attrs} /></div>`;
let lastFocus = null;
function openEditor(m = null) {
  S.editing = m;
  S.dirty = false;
  lastFocus = document.activeElement;
  const types = Object.keys(TYPE_LABELS);
  const type = m?.type || "fato";
  const allTypes = types.includes(type) ? types : [...types, type];
  $("#drawerTitle").textContent = m ? t("Editar memória") : t("Nova memória");
  $("#drawerState").textContent = m ? String(m.id).slice(0, 8) : "";
  $("#editorDelete").hidden = !m;
  $("#editorError").textContent = "";
  $("#editor").innerHTML = `
    ${field("fTitle", t("Título"), input("fTitle", m?.title, 'maxlength="300" required'), { full: true })}
    <fieldset class="as-field full type-field"><legend class="as-field-label">${t("Tipo")}</legend><div class="type-pick">${allTypes
      .map((ty) => `<label><input type="radio" name="fType" value="${esc(ty)}"${ty === type ? " checked" : ""} /><b>${esc(TYPE_LABELS[ty] || ty)}</b><small>${esc(TYPE_HINTS[ty] || t("Tipo antigo: escolha um dos tipos atuais."))}</small></label>`)
      .join("")}</div></fieldset>
    ${field("fProject", t("Projeto"), input("fProject", m?.project || S.lib.project || "", 'list="projectList" autocomplete="off"') + `<datalist id="projectList">${S.filters.projects.map((p) => `<option value="${esc(p)}">`).join("")}</datalist>`, { hint: t("Vazio grava como global.") })}
    ${field("fStatus", t("Situação"), `<select class="field-select" id="fStatus">${["active", "archived", ...(m?.status && !["active", "archived"].includes(m.status) ? [m.status] : [])].map((s) => `<option value="${esc(s)}"${(m?.status || "active") === s ? " selected" : ""}>${esc(STATUS_LABELS[s] || s)}</option>`).join("")}</select>`)}
    ${field("fSummary", t("Resumo de uma linha"), input("fSummary", m?.summary || "", 'maxlength="240"'), { full: true, hint: t("Aparece na busca e ajuda os agentes a decidir se vale abrir.") })}
    ${field("fContent", t("Conteúdo"), `<textarea class="field-area" id="fContent">${esc(m?.content || "")}</textarea>`, { full: true, hint: t("Um assunto por memória, frases completas e datas absolutas. Até cerca de 2.500 caracteres.") })}
    ${field("fTags", t("Tags"), input("fTags", (m?.tags || []).join(", "), `placeholder="${t("separadas por vírgula")}"`))}
    ${field("fImportance", t("Importância"), `<div class="range-row"><input type="range" id="fImportance" min="1" max="10" step="1" value="${esc(m?.importance ?? 5)}" /><output id="fImportanceOut">${esc(m?.importance ?? 5)}/10</output></div>`)}
    ${field("fSource", t("Origem"), input("fSource", m?.source || "", `placeholder="${t("arquivo, conversa, link")}"`), { full: true })}
    <details class="advanced full"><summary>${t("Dados avançados")}</summary>${field("fMetadata", t("Metadata (JSON)"), `<textarea class="field-area is-code" id="fMetadata" spellcheck="false">${esc(JSON.stringify(m?.metadata || {}, null, 2))}</textarea>`, { full: true })}</details>`;
  $("#fImportance").oninput = (e) => ($("#fImportanceOut").textContent = `${e.target.value}/10`);
  $("#editor").oninput = () => (S.dirty = true);
  $("#drawerBack").hidden = false;
  document.body.style.overflow = "hidden";
  setTimeout(() => $("#fTitle").focus(), 0);
}
function closeDrawer(force = false) {
  if ($("#drawerBack").hidden) return true;
  if (!force && S.dirty && !confirm(t("Descartar as alterações que ainda não foram salvas?"))) return false;
  $("#drawerBack").hidden = true;
  document.body.style.overflow = "";
  S.editing = null;
  S.dirty = false;
  lastFocus?.focus?.();
  return true;
}
$("#drawerClose").onclick = () => closeDrawer();
$("#editorCancel").onclick = () => closeDrawer();
$("#drawerBack").onclick = (e) => {
  if (e.target === $("#drawerBack")) closeDrawer();
};
$("#newMemory").onclick = () => openEditor();
function editorError(message, focus) {
  $("#editorError").textContent = message;
  if (focus) {
    $(focus).setAttribute("aria-invalid", "true");
    $(focus).focus();
  }
}
async function saveEditor() {
  const saveBtn = $("#editorSave");
  if (saveBtn.disabled) return;
  $("#editorError").textContent = "";
  $$("#editor [aria-invalid]").forEach((e) => e.removeAttribute("aria-invalid"));
  let metadata;
  try {
    metadata = JSON.parse($("#fMetadata").value || "{}");
  } catch {
    $("details.advanced").open = true;
    return editorError(t("Confira o JSON em Dados avançados. Nada foi salvo."), "#fMetadata");
  }
  if (!metadata || Array.isArray(metadata) || typeof metadata !== "object") {
    $("details.advanced").open = true;
    return editorError(t("Metadata deve ser um objeto JSON, como {}."), "#fMetadata");
  }
  const body = {
    title: $("#fTitle").value.trim(),
    project: $("#fProject").value.trim() || "global",
    type: $('input[name="fType"]:checked')?.value || "fato",
    summary: $("#fSummary").value.trim(),
    tags: $("#fTags").value.split(",").map((tag) => tag.trim()).filter(Boolean),
    status: $("#fStatus").value,
    importance: Number($("#fImportance").value),
    source: $("#fSource").value.trim(),
    content: $("#fContent").value.trim(),
    metadata,
  };
  if (body.title.length < 2) return editorError(t("Escreva um título com pelo menos 2 caracteres."), "#fTitle");
  if (body.content.length < 2) return editorError(t("Escreva o conteúdo com pelo menos 2 caracteres."), "#fContent");
  saveBtn.disabled = true;
  saveBtn.firstChild.textContent = `${t("Salvando…")} `;
  try {
    let similar = [], warnings = [], savedId = S.editing?.id;
    if (S.editing) {
      const prev = S.editing;
      const patch = Object.fromEntries(
        Object.entries(body).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(k === "tags" ? prev.tags || [] : k === "summary" || k === "source" ? prev[k] || "" : prev[k])),
      );
      if (Object.keys(patch).length) {
        const saved = await api(`/dashboard/api/knowledge/${encodeURIComponent(prev.id)}`, { method: "PATCH", body: JSON.stringify({ ...patch, expectedUpdatedAt: prev.updated_at }) });
        warnings = Array.isArray(saved?.warnings) ? saved.warnings : [];
      }
    } else {
      const created = await api("/dashboard/api/knowledge", { method: "POST", body: JSON.stringify(body) });
      savedId = created?.id;
      similar = Array.isArray(created?.similar) ? created.similar.filter((s) => s.similarity >= 0.88) : [];
      warnings = Array.isArray(created?.warnings) ? created.warnings : [];
    }
    closeDrawer(true);
    S.filters = await api("/dashboard/api/filters").catch(() => S.filters);
    if (similar.length) toast(t("Memória salva. Já existe uma muito parecida: “{title}”.", { title: similar[0].title }), { action: { label: t("Comparar"), run: () => openMemory(similar[0].id) } });
    else {
      const tip = warnings.find((w) => w.code !== "no_date") || warnings[0];
      toast(tip ? t("Memória salva. Dica: {tip}", { tip: tip.message }) : t("Memória salva."));
    }
    if (savedId && S.route === "memorias") go(`#/memorias/${encodeURIComponent(savedId)}`);
    await refreshAfterChange(savedId);
  } catch (e) {
    editorError(t("Não foi possível salvar: {error}. Seu texto continua no editor.", { error: e.message }));
  } finally {
    saveBtn.disabled = false;
    saveBtn.firstChild.textContent = `${t("Salvar")} `;
  }
}
$("#editorSave").onclick = saveEditor;
$("#editorDelete").onclick = async () => {
  const m = S.editing;
  if (!m || !confirm(t("Excluir “{title}” definitivamente? Isso não pode ser desfeito. Para tirar da busca sem apagar, use Arquivar ou Substituída por.", { title: m.title }))) return;
  try {
    await api(`/dashboard/api/knowledge/${encodeURIComponent(m.id)}`, { method: "DELETE" });
    closeDrawer(true);
    toast(t("Memória excluída."));
    if (S.route === "memorias") go("#/memorias");
    await refreshAfterChange();
  } catch (e) {
    editorError(t("Não foi possível excluir: {error}", { error: e.message }));
  }
};
// Keep Tab inside the open drawer.
$("#drawer").addEventListener("keydown", (e) => {
  if (e.key !== "Tab") return;
  const items = $$("#drawer button:not([disabled]):not([hidden]), #drawer input, #drawer select, #drawer textarea, #drawer summary").filter((el) => el.offsetParent !== null);
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
  else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
});

/* ================= Palette ================= */
let paletteState = null, paletteTimer;
function openPalette(opts = {}) {
  paletteState = { pick: false, items: [], index: 0, memories: [], ...opts };
  lastFocus = document.activeElement;
  $("#paletteBack").hidden = false;
  $("#paletteInput").value = "";
  $("#paletteInput").placeholder = opts.pick ? opts.title : t("Tela, ação ou título de memória…");
  renderPalette();
  $("#paletteInput").focus();
}
function closePalette() {
  $("#paletteBack").hidden = true;
  paletteState = null;
  lastFocus?.focus?.();
}
function paletteCommands() {
  return [
    { label: t("Memórias"), hint: "1", run: () => go("#/memorias") },
    { label: t("Saúde da memória"), hint: "2", run: () => go("#/saude") },
    { label: t("Backup"), hint: "3", run: () => go("#/backup") },
    { label: t("Regras globais"), hint: "4", run: () => go("#/regras") },
    { label: t("Nova memória"), hint: "N", run: () => openEditor() },
    { label: t("Exportar tudo em JSON"), hint: t("arquivo"), run: () => (location.href = "/dashboard/api/export?format=json") },
  ];
}
function renderPalette() {
  if (!paletteState) return;
  const q = fold($("#paletteInput").value.trim());
  const commands = paletteState.pick ? [] : paletteCommands().filter((c) => !q || fold(c.label).includes(q));
  const state = paletteState;
  const mems = state.memories
    .filter((m) => m.id !== state.exclude)
    .map((m) => ({ label: m.title, hint: `${m.project} · ${typeLabel(m.type)}`, memory: m, run: () => (state.pick ? state.onPick(m) : openMemory(m.id)) }));
  paletteState.items = [...commands, ...mems];
  paletteState.index = Math.min(paletteState.index, Math.max(0, paletteState.items.length - 1));
  const group = (label) => `<li class="group as-label-text" role="presentation">${label}</li>`;
  let html = "", n = 0;
  const row = (it) => `<li role="option" id="pal-${n}" data-i="${n}" aria-selected="${n++ === paletteState.index}">${it.memory ? icon("document", 14) : icon("chevron", 14)}<span>${esc(it.label)}</span><small>${esc(it.hint)}</small></li>`;
  if (commands.length) html += group(t("Ir para")) + commands.map(row).join("");
  if (mems.length) html += group(paletteState.pick ? t("Escolha a memória vigente") : t("Memórias")) + mems.map(row).join("");
  if (!paletteState.items.length) html = `<li class="group">${q.length >= 2 ? t("Nada encontrado.") : paletteState.pick ? t("Digite parte do título da memória vigente.") : t("Digite para buscar.")}</li>`;
  $("#paletteList").innerHTML = html;
  $("#paletteInput").setAttribute("aria-activedescendant", paletteState.items.length ? `pal-${paletteState.index}` : "");
  $$("#paletteList [data-i]").forEach((li) => (li.onclick = () => runPalette(Number(li.dataset.i))));
}
function runPalette(i) {
  const item = paletteState?.items[i];
  if (!item) return;
  closePalette();
  item.run();
}
$("#paletteInput").oninput = () => {
  paletteState.index = 0;
  renderPalette();
  clearTimeout(paletteTimer);
  const q = $("#paletteInput").value.trim();
  if (q.length < 2) return ((paletteState.memories = []), renderPalette());
  paletteTimer = setTimeout(async () => {
    const d = await api(`/dashboard/api/knowledge?${new URLSearchParams({ q, status: "active", limit: "8" })}`).catch(() => ({ items: [] }));
    if (!paletteState || $("#paletteInput").value.trim() !== q) return;
    paletteState.memories = d.items || [];
    renderPalette();
  }, 200);
};
$("#paletteInput").onkeydown = (e) => {
  if (!paletteState) return;
  const n = paletteState.items.length;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!n) return;
    paletteState.index = (paletteState.index + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
    renderPalette();
    $(`#pal-${paletteState.index}`)?.scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter") {
    e.preventDefault();
    runPalette(paletteState.index);
  }
};
$("#paletteBack").onclick = (e) => {
  if (e.target === $("#paletteBack")) closePalette();
};
$("#openPalette").onclick = () => openPalette();

/* ---------- Global keys and shell controls ---------- */
// A link to the screen already open does not change the hash, so the phone sheet closes here too.
$$(".rail-nav a").forEach((a) => a.addEventListener("click", () => {
  $("#rail").classList.remove("is-open");
  $("#menuBtn").setAttribute("aria-expanded", "false");
}));
$("#menuBtn").onclick = () => {
  const open = !$("#rail").classList.contains("is-open");
  $("#rail").classList.toggle("is-open", open);
  $("#menuBtn").setAttribute("aria-expanded", String(open));
};
document.addEventListener("keydown", (e) => {
  if ($("#app").hidden) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    return paletteState ? closePalette() : openPalette();
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && !$("#drawerBack").hidden) {
    e.preventDefault();
    return saveEditor();
  }
  if (e.key === "Escape") {
    if (paletteState) return closePalette();
    if (!$("#drawerBack").hidden) return closeDrawer();
    if ($("#rail").classList.contains("is-open")) return $("#menuBtn").click();
    return;
  }
  if (typing || e.ctrlKey || e.metaKey || e.altKey || paletteState || !$("#drawerBack").hidden || $("dialog[open]")) return;
  const routes = { 1: "#/memorias", 2: "#/saude", 3: "#/backup", 4: "#/regras" };
  if (routes[e.key]) return go(routes[e.key]);
  if (e.key.toLowerCase() === "n") return (e.preventDefault(), openEditor());
  if (e.key === "/") {
    e.preventDefault();
    ($("#libQ") || $("#rgQ"))?.focus();
  }
});

/* ---------- Language: the static page, the picker and the document language ---------- */
// Texts of dashboard.html carry data-t (their Portuguese text is the key); data-t-attrs lists attributes to translate.
function translateStatic() {
  document.documentElement.lang = LANGS[LANG];
  $$("[data-t]").forEach((el) => (el.textContent = t(el.dataset.t || el.textContent.trim())));
  $$("[data-t-attrs]").forEach((el) => el.dataset.tAttrs.split(" ").forEach((a) => el.setAttribute(a, t(el.getAttribute(a)))));
  $("#editorSave").firstChild.textContent = `${t("Salvar")} `;
  $("#loginFoot").innerHTML = t("Definida em {var} no servidor.", { var: "<code>DASHBOARD_PASSWORD</code>" });
  $$("[data-langs]").forEach((nav) => {
    nav.setAttribute("aria-label", t("Idioma"));
    nav.innerHTML = Object.keys(LANGS)
      .map((k) => `<button type="button" class="lang-btn" lang="${LANGS[k]}" data-lang="${k}" aria-pressed="${k === LANG}">${LANG_NAMES[k]}</button>`)
      .join("");
  });
  $$("[data-lang]").forEach((b) => (b.onclick = () => b.dataset.lang !== LANG && setLang(b.dataset.lang)));
}

translateStatic();
boot();
