/*
 * Session/cell-based result detection.
 *
 * NEDUET's Examination Results page only shows the latest exam session per category.
 * Each row is a discipline and each column is a year of study; a "result" exists when a
 * link (View / CGPA / ...) appears in that (discipline, year) cell.
 *
 * A cell is identified by `${sessionKey}|${disciplineId}|${year}`. Detection compares the
 * freshly parsed cells/links with the stored snapshot and reports newly seen cells.
 * State keeps links forever, and cells are keyed by session, so:
 *   - adding a second link (e.g. CGPA) to an already-notified cell does not re-alert,
 *   - a new semester starts with fresh cell keys and alerts again for its own results,
 *   - a URL that was temporarily removed and comes back does not re-alert.
 */

import { CATALOG } from "./catalog.mjs";

/* ---------------- Catalog lookups ---------------- */

const YEAR_BY_ID = new Map();
const YEAR_NORM_TO_ID = new Map();
const DISCIPLINE_BY_ID = new Map();
const DISCIPLINE_NORM_TO_ID = new Map();

export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Loose comparison key for labels drifting between semesters:
 * case-insensitive, "&" -> "and", "Engg" -> "Engineering", punctuation/space collapsed.
 */
export function normalizeKey(text) {
  return String(text)
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\bengg\b/g, "engineering")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

for (const y of CATALOG.years) {
  YEAR_BY_ID.set(y.id, y);
  YEAR_NORM_TO_ID.set(normalizeKey(y.label), y.id);
}

for (const group of CATALOG.groups) {
  for (const d of group.disciplines) {
    DISCIPLINE_BY_ID.set(d.id, { ...d, group: group.label });
    DISCIPLINE_NORM_TO_ID.set(normalizeKey(d.label), d.id);
  }
}

// Old/alternate NEDUET names -> current catalog id.
const DISCIPLINE_ALIASES = new Map([
  ["construction engineering", "civil-specialization-in-construction-engg"],
  ["urban engineering", "civil-specialization-in-urban-engg"],
]);

for (const [alias, id] of DISCIPLINE_ALIASES) {
  if (DISCIPLINE_BY_ID.has(id)) DISCIPLINE_NORM_TO_ID.set(alias, id);
}

export function resolveYearId(label) {
  if (label === null || label === undefined) return null;
  const direct = YEAR_BY_ID.has(String(label)) ? String(label) : null;
  if (direct) return direct;
  return YEAR_NORM_TO_ID.get(normalizeKey(label)) || null;
}

export function resolveDisciplineId(label) {
  if (label === null || label === undefined) return null;
  const direct = DISCIPLINE_BY_ID.has(String(label)) ? String(label) : null;
  if (direct) return direct;
  const key = normalizeKey(label);
  return DISCIPLINE_NORM_TO_ID.get(key) || DISCIPLINE_ALIASES.get(key) || null;
}

export function disciplineLabel(id) {
  const d = DISCIPLINE_BY_ID.get(id);
  return d ? d.label : String(id || "");
}

export function yearLabel(id) {
  const y = YEAR_BY_ID.get(id);
  return y ? y.label : String(id || "");
}

export function isValidYear(id) {
  return YEAR_BY_ID.has(id);
}

export function isValidDiscipline(id) {
  return DISCIPLINE_BY_ID.has(id);
}

export function cellKeyFor(sessionKey, disciplineId, yearId) {
  return `${sessionKey}|${disciplineId}|${yearId}`;
}

/** "UNDERGRADUATE RESULTS (FALL SEMESTER EXAMINATIONS 2026)" -> "Fall Semester Examinations 2026" */
export function prettySession(title) {
  const raw = String(title || "").trim();
  if (!raw) return "";
  const m = raw.match(/\(([^()]+)\)\s*$/);
  const inner = (m ? m[1] : raw).trim().replace(/\s+/g, " ");
  const minor = new Set(["of", "and", "in", "the", "for", "a", "an", "on", "to", "at", "by", "or", "with", "&"]);
  return inner
    .toLowerCase()
    .split(" ")
    .map((word, i) => {
      if (i > 0 && minor.has(word)) return word;
      return word ? word[0].toUpperCase() + word.slice(1) : word;
    })
    .join(" ");
}

/**
 * Extract the season from a session title.
 * Returns "fall", "spring", "summer", or "unknown".
 * Used to decide whether to advance subscriber years: only a Fall session starts
 * a new academic year at NEDUET (Fall → Spring is one academic year; advancing on
 * every session change would bump students twice per year).
 *
 * Examples:
 *   "UNDERGRADUATE RESULTS (FALL SEMESTER EXAMINATIONS 2026)"   -> "fall"
 *   "UNDERGRADUATE RESULTS (SPRING SEMESTER EXAMINATIONS 2027)" -> "spring"
 *   "UNDERGRADUATE RESULTS (SUMMER SESSION EXAMINATIONS 2025)"  -> "summer"
 */
export function sessionSeason(title) {
  const upper = String(title || "").toUpperCase();
  if (upper.includes("FALL"))   return "fall";
  if (upper.includes("SPRING")) return "spring";
  if (upper.includes("SUMMER")) return "summer";
  if (upper.includes("WINTER")) return "winter";
  return "unknown";
}

/* ---------------- Current parse -> cells & links ---------------- */

/**
 * Turn `extractUndergrad()` output into recognized cells and canonical links.
 *
 * Returns:
 *   {
 *     sessionTitle, sessionKey,
 *     cells: { [cellKey]: { cellKey, disciplineId, yearId, url, label, linkCount } },
 *     links: { [url]: { url, cellKey, disciplineId, yearId, label } },
 *     unknown: [{ rawDiscipline, yearLabel, url }]
 *   }
 */
export function buildCurrentFromParsed(parsed) {
  const sessionTitle = String(parsed.title || "").trim();
  if (!sessionTitle) throw new Error("Parsed page has no session title.");
  const sessionKey = slugify(sessionTitle);
  if (!sessionKey) throw new Error("Session title does not produce a usable key.");

  const cells = {};
  const links = {};
  const unknown = [];

  for (const item of parsed.links || []) {
    const disciplineId = resolveDisciplineId(item.rawDiscipline);
    const yearId = resolveYearId(item.yearLabel);
    if (!disciplineId || !yearId) {
      unknown.push({
        rawDiscipline: item.rawDiscipline,
        yearLabel: item.yearLabel,
        url: item.url,
      });
      continue;
    }
    const cellKey = cellKeyFor(sessionKey, disciplineId, yearId);
    const label = item.label || "View";
    if (!cells[cellKey]) {
      cells[cellKey] = { cellKey, disciplineId, yearId, url: item.url, label, linkCount: 0 };
    }
    cells[cellKey].linkCount += 1;
    if (!links[item.url]) {
      links[item.url] = { url: item.url, cellKey, disciplineId, yearId, label };
    }
  }

  return { sessionTitle, sessionKey, cells, links, unknown };
}

/* ---------------- Snapshot state ---------------- */

export function emptyState() {
  return {
    version: 1,
    sessionTitle: "",
    sessionKey: "",
    sessionSeason: "unknown",
    seededAt: null,
    lastCheckedAt: null,
    cells: {},
    links: {},
  };
}

/** First-ever run: record what is currently on the page, send nothing. */
export function seedSnapshot(current, now) {
  const state = emptyState();
  state.sessionTitle = current.sessionTitle;
  state.sessionKey = current.sessionKey;
  state.sessionSeason = sessionSeason(current.sessionTitle);
  state.seededAt = now;
  state.lastCheckedAt = now;

  for (const [cellKey, c] of Object.entries(current.cells)) {
    state.cells[cellKey] = {
      disciplineId: c.disciplineId,
      yearId: c.yearId,
      url: c.url,
      label: c.label,
      firstSeenAt: now,
      lastSeenAt: now,
    };
  }
  for (const [url, l] of Object.entries(current.links)) {
    state.links[url] = {
      cellKey: l.cellKey,
      disciplineId: l.disciplineId,
      yearId: l.yearId,
      label: l.label,
      firstSeenAt: now,
      lastSeenAt: now,
    };
  }
  return state;
}

/**
 * Merge the current parse into an existing snapshot (does not mutate `prev`).
 * Existing links/cells stay forever; `lastSeenAt` is refreshed for links present now.
 * Returns `{ state, newCellKeys, newLinks, sessionChanged }`.
 */
export function applyCurrent(prev, current, now) {
  const state = structuredClone(prev || emptyState());
  state.version = 1;
  state.cells = state.cells || {};
  state.links = state.links || {};

  const sessionChanged = Boolean(state.sessionKey && state.sessionKey !== current.sessionKey);
  state.sessionTitle = current.sessionTitle;
  state.sessionKey = current.sessionKey;
  state.sessionSeason = sessionSeason(current.sessionTitle);
  state.lastCheckedAt = now;

  const newCellSet = new Set();
  const newLinks = [];

  for (const [url, info] of Object.entries(current.links)) {
    const existing = state.links[url];
    const cellKey = info.cellKey;

    if (!state.cells[cellKey]) {
      state.cells[cellKey] = {
        disciplineId: info.disciplineId,
        yearId: info.yearId,
        url,
        label: info.label || "View",
        firstSeenAt: now,
        lastSeenAt: now,
      };
      newCellSet.add(cellKey);
    } else {
      state.cells[cellKey].lastSeenAt = now;
      if (info.label) state.cells[cellKey].label = info.label;
    }

    if (existing) {
      existing.lastSeenAt = now;
      existing.label = info.label || existing.label;
      // A URL reused in a new session now belongs to the new session's cell.
      existing.cellKey = cellKey;
      existing.disciplineId = info.disciplineId;
      existing.yearId = info.yearId;
    } else {
      state.links[url] = {
        cellKey,
        disciplineId: info.disciplineId,
        yearId: info.yearId,
        label: info.label || "View",
        firstSeenAt: now,
        lastSeenAt: now,
      };
      newLinks.push(url);
    }
  }

  return {
    state,
    newCellKeys: [...newCellSet],
    newLinks,
    sessionChanged,
    sessionSeason: state.sessionSeason,
  };
}

/**
 * Active subscribers that should receive an email for the current session's cells.
 * Includes late subscribers (signed up after the result appeared) and failed sends
 * (not yet in `notified`). Only cells belonging to the current session are considered.
 */
export function pendingDeliveries(state, subscribers) {
  const sessionKey = state && state.sessionKey;
  if (!sessionKey) return [];
  const pending = [];
  for (const sub of subscribers || []) {
    if (!sub || !sub.active) continue;
    const cellKey = cellKeyFor(sessionKey, sub.discipline, sub.year);
    const cell = state.cells && state.cells[cellKey];
    if (!cell) continue;
    if (Array.isArray(sub.notified) && sub.notified.includes(cellKey)) continue;
    pending.push({
      subscriber: sub,
      cellKey,
      cell: { ...cell, cellKey },
      sessionTitle: state.sessionTitle,
      sessionKey,
    });
  }
  // Stable order: oldest subscriptions first.
  pending.sort((a, b) => String(a.subscriber.createdAt || "").localeCompare(String(b.subscriber.createdAt || "")));
  return pending;
}

/* ---------------- Year advancement across semesters ---------------- */

/**
 * Ordered list of year ids, matching CATALOG.years order.
 * Used to compute the next year when a new semester is detected.
 */
const YEAR_ORDER = CATALOG.years.map((y) => y.id);

/**
 * Return the next year id after `yearId`, or null if already at the last year (graduated).
 */
export function nextYearId(yearId) {
  const idx = YEAR_ORDER.indexOf(yearId);
  if (idx === -1 || idx >= YEAR_ORDER.length - 1) return null;
  return YEAR_ORDER[idx + 1];
}

/**
 * Advance active subscribers by one year when a new semester has started.
 *
 * Rules:
 *   - Only active subscribers are advanced.
 *   - `enrolledYear` is set once on the first advance (captures the year the user signed up for).
 *   - `year` moves to the next catalog year.
 *   - Subscribers at the last year (Fifth Year) are deactivated — they have graduated.
 *   - Subscribers whose current year is not in the catalog are left unchanged.
 *
 * Returns `{ updated: [record], graduated: [record] }`.
 *   `updated`   — records that were modified and must be persisted by the caller.
 *   `graduated` — subset of updated that were deactivated.
 */
export function advanceSubscribersForNewSession(subscribers, now) {
  const updated = [];
  const graduated = [];

  for (const sub of subscribers || []) {
    if (!sub || !sub.active) continue;

    const next = nextYearId(sub.year);

    // Preserve the original year they enrolled for.
    const enrolledYear = sub.enrolledYear || sub.year;

    if (next === null) {
      // Fifth-year student has completed their programme — deactivate.
      const record = { ...sub, enrolledYear, active: false, graduatedAt: now };
      updated.push(record);
      graduated.push(record);
    } else {
      updated.push({ ...sub, enrolledYear, year: next });
    }
  }

  return { updated, graduated };
}

export { CATALOG };
