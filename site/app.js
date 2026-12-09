"use strict";

/* ---------- State ---------- */

const ALL = "ALL";

const state = {
  index: null,
  /** code -> country entry (O(1) lookup) */
  countriesByCode: new Map(),
  /** { file, prefixes? } | null — combined ggc-all.txt */
  allEntry: null,
  active: null,
  /** code -> string[] (resolved prefixes) */
  cache: new Map(),
  /** code -> Promise<string[]> (in-flight fetches) */
  pending: new Map(),
  /** rendered list entries: { li, btn, haystack } */
  listItems: [],
  noMatchesLi: null,
};

const el = {
  meta: document.getElementById("meta"),
  search: document.getElementById("search"),
  aside: document.querySelector("aside"),
  countries: document.getElementById("countries"),
  content: document.getElementById("content"),
  toast: document.getElementById("toast"),
};

/* ---------- Small utilities ---------- */

let toastTimer = 0;
function toast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove("show"), 1600);
}

async function tryCopy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

async function copy(text) {
  toast((await tryCopy(text)) ? "Copied" : "Copy failed");
}

function fmtDate(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, {
        year: "numeric", month: "short", day: "numeric",
        hour: "2-digit", minute: "2-digit",
      });
}

function getEntry(code) {
  return code === ALL ? state.allEntry : state.countriesByCode.get(code);
}

/* ---------- Rendering ---------- */

function renderMeta() {
  if (!state.index) return;
  const n = state.index.countries.length;
  el.meta.textContent =
    `${n} ${n === 1 ? "country" : "countries"} · updated ${fmtDate(state.index.generated_at)}`;
}

function renderAllDownload() {
  if (!state.allEntry) return;
  const a = document.createElement("a");
  a.className = "all-download";
  a.href = state.allEntry.file;
  a.setAttribute("download", "");
  a.textContent = "Download all (ggc-all.txt)";
  document.querySelector("header").append(a);
}

function renderCountries() {
  const frag = document.createDocumentFragment();
  state.listItems = [];

  if (state.allEntry) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.code = ALL;
    btn.setAttribute("aria-current", "false");

    const label = document.createElement("span");
    label.textContent = "All countries";

    const count = document.createElement("span");
    count.className = "count";
    count.textContent = state.allEntry.prefixes ?? "…";

    btn.append(label, count);
    li.append(btn);
    frag.append(li);
    state.listItems.push({ li, btn, haystack: "all countries ggc-all" });
  }

  for (const c of state.index.countries) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.code = c.code;
    btn.setAttribute("aria-current", "false");

    const label = document.createElement("span");
    label.textContent = `${c.name} (${c.code})`;

    const count = document.createElement("span");
    count.className = "count";
    count.textContent = c.prefixes;

    btn.append(label, count);
    li.append(btn);
    frag.append(li);

    state.listItems.push({
      li,
      btn,
      haystack: `${c.name} ${c.code}`.toLowerCase(),
    });
  }

  const noMatches = document.createElement("li");
  noMatches.className = "placeholder";
  noMatches.textContent = "No matches";
  noMatches.hidden = true;
  frag.append(noMatches);

  el.countries.replaceChildren(frag);
  state.noMatchesLi = noMatches;
}

function applyFilter() {
  const filter = el.search.value.trim().toLowerCase();
  let visible = 0;
  for (const { li, btn, haystack } of state.listItems) {
    const isActive = state.active !== null && btn.dataset.code === state.active;
    const match = isActive || !filter || haystack.includes(filter);
    li.hidden = !match;
    if (match) visible++;
  }
  if (state.noMatchesLi) state.noMatchesLi.hidden = visible !== 0;
  el.aside.scrollTop = 0;
}

function setActive(code) {
  state.active = code;
  let activeBtn = null;
  for (const { btn } of state.listItems) {
    const isActive = btn.dataset.code === code;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-current", isActive ? "true" : "false");
    if (isActive) activeBtn = btn;
  }
  if (activeBtn) activeBtn.scrollIntoView({ block: "nearest" });
}

function showPlaceholder(text) {
  const div = document.createElement("div");
  div.className = "placeholder";
  div.textContent = text;
  el.content.replaceChildren(div);
}

function showError(msg) {
  const div = document.createElement("div");
  div.className = "error";
  div.textContent = msg;
  el.content.replaceChildren(div);
}

/* ---------- Data loading ---------- */

function loadCountry(code) {
  if (state.cache.has(code)) return Promise.resolve(state.cache.get(code));
  if (state.pending.has(code)) return state.pending.get(code);

  const entry = getEntry(code);
  if (!entry) return Promise.reject(new Error(`Unknown country ${code}`));

  const p = (async () => {
    const res = await fetch(entry.file);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${entry.file}`);
    const text = await res.text();
    const prefixes = text.split("\n").map(s => s.trim()).filter(Boolean);
    state.cache.set(code, prefixes);
    return prefixes;
  })();

  state.pending.set(code, p);
  p.finally(() => state.pending.delete(code)).catch(() => {});
  return p;
}

/* ---------- Selection ---------- */

function titleFor(code, entry, count) {
  if (code === ALL) {
    return count == null
      ? "All countries"
      : `All countries · ${count} prefixes`;
  }
  return count == null
    ? `${entry.name} · ${entry.code}`
    : `${entry.name} · ${entry.code} · ${count} prefixes`;
}

async function select(code, opts = {}) {
  const entry = getEntry(code);
  if (!entry) return;

  // No-op when this country is already active. Two exceptions:
  // - opts.force: caller explicitly asks for a re-render
  // - previous attempt errored: cache/pending are empty, so allow a retry
  if (!opts.force && state.active === code &&
      (state.cache.has(code) || state.pending.has(code))) {
    return;
  }

  setActive(code);

  if (!opts.skipUrl) {
    const url = new URL(location.href);
    const wanted = code.toLowerCase();
    if (url.searchParams.get("c") !== wanted) {
      url.searchParams.set("c", wanted);
      history.pushState({ code }, "", url);
    }
  }

  const head = document.createElement("div");
  head.className = "country-head";

  const title = document.createElement("h2");
  title.textContent = titleFor(code, entry, null);

  const actions = document.createElement("div");
  actions.className = "actions";

  const dl = document.createElement("a");
  dl.href = entry.file;
  dl.textContent = "Download .txt";
  dl.setAttribute("download", "");

  const raw = document.createElement("a");
  raw.href = entry.file;
  raw.textContent = "Open raw ↗";
  raw.target = "_blank";
  raw.rel = "noopener";

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.textContent = "Copy all";
  copyBtn.addEventListener("click", async () => {
    const label = copyBtn.textContent;
    copyBtn.disabled = true;
    copyBtn.textContent = "Copying…";
    try {
      const prefixes = await loadCountry(code);
      await copy(prefixes.join("\n"));
    } catch (e) {
      toast(`Copy failed: ${e.message}`);
    } finally {
      copyBtn.disabled = false;
      copyBtn.textContent = label;
    }
  });

  actions.append(dl, raw, copyBtn);
  head.append(title, actions);

  const pre = document.createElement("pre");
  pre.textContent = "Loading…";

  el.content.setAttribute("aria-busy", "true");
  el.content.replaceChildren(head, pre);

  try {
    const prefixes = await loadCountry(code);
    if (state.active !== code) return;
    pre.textContent = prefixes.join("\n");
    title.textContent = titleFor(code, entry, prefixes.length);
  } catch (e) {
    if (state.active !== code) return;
    const err = document.createElement("div");
    err.className = "error";
    err.textContent = `Failed to load ${entry.file}: ${e.message}`;
    pre.replaceWith(err);
  } finally {
    el.content.removeAttribute("aria-busy");
  }
}

/* ---------- Events ---------- */

el.countries.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-code]");
  if (btn) select(btn.dataset.code);
});

let searchRaf = 0;
el.search.addEventListener("input", () => {
  if (searchRaf) return;
  searchRaf = requestAnimationFrame(() => {
    searchRaf = 0;
    applyFilter();
  });
});

function syncFromUrl() {
  const code = (new URLSearchParams(location.search).get("c") || "").toUpperCase();
  if (code && getEntry(code)) {
    select(code, { skipUrl: true });
    return;
  }
  if (code) {
    // Invalid ?c= — drop it so a reload doesn't reproduce the broken state.
    const url = new URL(location.href);
    url.searchParams.delete("c");
    history.replaceState(null, "", url);
  }
  setActive(null);
  showPlaceholder("Select a country to view its prefixes.");
}

window.addEventListener("popstate", () => {
  if (!state.index) return;
  syncFromUrl();
});

/* ---------- Init ---------- */

async function init() {
  try {
    const res = await fetch("index.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.index = await res.json();
  } catch (e) {
    el.meta.textContent = "Failed to load index.json";
    showError(`Failed to load index.json: ${e.message}`);
    return;
  }

  state.countriesByCode = new Map(state.index.countries.map(c => [c.code, c]));
  state.allEntry = state.index.all || null;

  try {
    renderMeta();
    renderAllDownload();
    renderCountries();
    applyFilter();
  } catch (e) {
    el.meta.textContent = "Failed to load index.json";
    showError(`Invalid index.json: ${e.message}`);
    return;
  }

  syncFromUrl();
}

init();