/* Shared helpers for the node:test suite. */

export function memoryStores() {
  const subs = new Map();
  let snapshot = null;
  let lastRun = null;
  const writes = { snapshot: 0, lastRun: 0, subs: 0 };
  return {
    subs,
    writes,
    get snapshot() {
      return snapshot;
    },
    get lastRun() {
      return lastRun;
    },
    async getSubscriber(id) {
      const r = subs.get(id);
      return r ? structuredClone(r) : null;
    },
    async listSubscribers() {
      return [...subs.values()].map((r) => structuredClone(r));
    },
    async createSubscriber(record) {
      if (subs.has(record.id)) return { modified: false };
      subs.set(record.id, structuredClone(record));
      writes.subs += 1;
      return { modified: true };
    },
    async saveSubscriber(record) {
      subs.set(record.id, structuredClone(record));
      writes.subs += 1;
    },
    async getState() {
      return snapshot ? structuredClone(snapshot) : null;
    },
    async setState(state) {
      snapshot = structuredClone(state);
      writes.snapshot += 1;
    },
    async setLastRun(status) {
      lastRun = structuredClone(status);
      writes.lastRun += 1;
    },
  };
}

const DEFAULT_YEARS = ["First Year", "Second Year", "Third Year", "Fourth Year", "Fifth Year"];
const DEFAULT_DISCIPLINES = [
  "Physics",
  "Computer Science",
  "Architecture",
  "Chemistry",
  "Data Science",
  "Electrical Engg.",
  "Software Engg.",
];

/**
 * Build a minimal NEDUET-like page containing one UNDERGRADUATE RESULTS table.
 * `links` maps "Discipline|Year Label" -> [{ href, label }].
 */
export function makePage({
  title = "UNDERGRADUATE RESULTS (FALL SEMESTER EXAMINATIONS 2026)",
  links = {},
  disciplines = DEFAULT_DISCIPLINES,
  years = DEFAULT_YEARS,
} = {}) {
  const rows = disciplines
    .map((d) => {
      const cells = years
        .map((y) => {
          const ls = links[`${d}|${y}`] || [];
          const inner = ls.length
            ? ls.map((l) => `<p class="text-align-center"><a href="${l.href}">${l.label || "View"}</a></p>`).join("")
            : `<p class="text-align-center">&nbsp;</p>`;
          return `<td>${inner}</td>`;
        })
        .join("");
      return `<tr><td>${d}</td>${cells}</tr>`;
    })
    .join("");
  const titleHtml = title.replace(" (", "<br>(");
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>fixture</title></head><body>
<table class="table styled-table">
  <thead>
    <tr><th colspan="${years.length + 1}">${titleHtml}</th></tr>
    <tr><th>Discipline</th>${years.map((y) => `<th>${y}</th>`).join("")}</tr>
    <tr><th colspan="${years.length + 1}">BACHELOR OF SCIENCES</th></tr>
  </thead>
  <tbody>${rows}</tbody>
</table>
</body></html>`;
}

export function fakeFetch(htmlOrFn, { status = 200 } = {}) {
  const fn = typeof htmlOrFn === "function" ? htmlOrFn : async () => htmlOrFn;
  return async (url, init) => {
    const html = await fn(url, init);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => html,
    };
  };
}

export function jsonRequest(url, body, method = "POST", headers = {}) {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
