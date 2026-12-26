import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { extractUndergrad } from "../netlify/functions/lib/parser.mjs";
import {
  advanceSubscribersForNewSession,
  applyCurrent,
  buildCurrentFromParsed,
  cellKeyFor,
  disciplineLabel,
  nextYearId,
  normalizeKey,
  pendingDeliveries,
  prettySession,
  resolveDisciplineId,
  resolveYearId,
  seedSnapshot,
  sessionSeason,
  slugify,
  yearLabel,
} from "../netlify/functions/lib/detect.mjs";
import { makePage } from "./helpers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = readFileSync(path.join(here, "fixtures", "ned-undergrad-2026-12-17.html"), "utf8");

test("slugify and normalizeKey match the frontend/generator conventions", () => {
  assert.equal(slugify("Economics & Finance"), "economics-and-finance");
  assert.equal(slugify("Computer Science (TIEST)"), "computer-science-tiest");
  assert.equal(slugify("  Bio-Medical Engg. "), "bio-medical-engg");
  assert.equal(normalizeKey("Bio-Medical Engg."), "bio medical engineering");
  assert.equal(normalizeKey("Industrial & Manufacturing Engg."), "industrial and manufacturing engineering");
  assert.equal(normalizeKey("  Fourth   Year "), "fourth year");
});

test("resolveDisciplineId handles current labels, case/punctuation drift and old aliases", () => {
  assert.equal(resolveDisciplineId("Physics"), "physics");
  assert.equal(resolveDisciplineId("Electrical Engg."), "electrical-engg");
  assert.equal(resolveDisciplineId("electrical engineering"), "electrical-engg");
  assert.equal(resolveDisciplineId("Industrial & Manufacturing Engg."), "industrial-and-manufacturing-engg");
  assert.equal(resolveDisciplineId("Computer Science (TIEST)"), "computer-science-tiest");
  // Old 2025 names -> current catalog ids.
  assert.equal(resolveDisciplineId("Construction Engg."), "civil-specialization-in-construction-engg");
  assert.equal(resolveDisciplineId("Urban Engg."), "civil-specialization-in-urban-engg");
  assert.equal(resolveDisciplineId("Not A Real Discipline"), null);
  assert.equal(disciplineLabel("civil-specialization-in-urban-engg"), "Civil (Specialization in Urban Engg.)");
});

test("resolveYearId + prettySession + sessionSeason", () => {
  assert.equal(resolveYearId("Fourth Year"), "fourth-year");
  assert.equal(resolveYearId("first year"), "first-year");
  assert.equal(resolveYearId("Sixth Year"), null);
  assert.equal(yearLabel("third-year"), "Third Year");
  assert.equal(prettySession("UNDERGRADUATE RESULTS (FALL SEMESTER EXAMINATIONS 2026)"), "Fall Semester Examinations 2026");
  assert.equal(prettySession("UNDERGRADUATE RESULTS (SUMMER SESSION EXAMINATIONS 2025)"), "Summer Session Examinations 2025");
  assert.equal(prettySession(""), "");
  // sessionSeason
  assert.equal(sessionSeason("UNDERGRADUATE RESULTS (FALL SEMESTER EXAMINATIONS 2026)"),   "fall");
  assert.equal(sessionSeason("UNDERGRADUATE RESULTS (SPRING SEMESTER EXAMINATIONS 2027)"), "spring");
  assert.equal(sessionSeason("UNDERGRADUATE RESULTS (SUMMER SESSION EXAMINATIONS 2025)"),  "summer");
  assert.equal(sessionSeason("UNDERGRADUATE RESULTS (WINTER SESSION EXAMINATIONS 2025)"),  "winter");
  assert.equal(sessionSeason("UNDERGRADUATE RESULTS (SOME OTHER SESSION 2025)"),           "unknown");
  assert.equal(sessionSeason(""),                                                           "unknown");
});

test("buildCurrentFromParsed recognizes all fixture links and groups cells", () => {
  const parsed = extractUndergrad(fixture);
  const current = buildCurrentFromParsed(parsed);
  assert.equal(current.sessionTitle, "UNDERGRADUATE RESULTS (FALL SEMESTER EXAMINATIONS 2026)");
  assert.equal(current.sessionKey, "undergraduate-results-fall-semester-examinations-2026");
  assert.equal(Object.keys(current.links).length, 10);
  assert.equal(Object.keys(current.cells).length, 9);
  assert.equal(current.unknown.length, 0);

  const physicsCellKey = cellKeyFor(current.sessionKey, "physics", "fourth-year");
  assert.ok(current.cells[physicsCellKey]);
  assert.equal(current.cells[physicsCellKey].linkCount, 2);
  assert.equal(
    current.cells[physicsCellKey].url,
    "https://www.neduet.edu.pk/sites/default/files/users/examination_ace_e/BE/Fall 2026/Result 17-12-2026/2.jpg"
  );
});

test("seedSnapshot stores cells/links and keeps them; applyCurrent reports only new cells", () => {
  const t1 = "2026-12-17T12:00:00.000Z";
  const t2 = "2026-12-17T12:10:00.000Z";
  const baseLinks = {
    "Physics|Fourth Year": [{ href: "/r/phys-4-a.jpg" }],
  };
  const c1 = buildCurrentFromParsed(extractUndergrad(makePage({ links: baseLinks })));
  const seeded = seedSnapshot(c1, t1);
  assert.equal(seeded.seededAt, t1);
  assert.equal(seeded.lastCheckedAt, t1);
  assert.equal(Object.keys(seeded.cells).length, 1);
  assert.equal(Object.keys(seeded.links).length, 1);

  // Same page again -> nothing new.
  const same = applyCurrent(seeded, c1, t2);
  assert.equal(same.newCellKeys.length, 0);
  assert.equal(same.newLinks.length, 0);
  assert.equal(same.sessionChanged, false);
  assert.equal(same.state.cells[Object.keys(seeded.cells)[0]].firstSeenAt, t1);
  assert.equal(same.state.cells[Object.keys(seeded.cells)[0]].lastSeenAt, t2);

  // Extra link in the same Physics/Fourth Year cell (e.g. CGPA) -> no new cell.
  const withExtra = buildCurrentFromParsed(
    extractUndergrad(
      makePage({
        links: {
          "Physics|Fourth Year": [{ href: "/r/phys-4-a.jpg" }, { href: "/r/phys-4-cgpa.jpg", label: "CGPA" }],
        },
      })
    )
  );
  const extra = applyCurrent(seeded, withExtra, t2);
  assert.equal(extra.newCellKeys.length, 0);
  assert.equal(extra.newLinks.length, 1);
  assert.equal(Object.keys(extra.state.links).length, 2);
  assert.equal(Object.keys(extra.state.cells).length, 1);

  // New cell: Physics / Third Year.
  const withNewCell = buildCurrentFromParsed(
    extractUndergrad(
      makePage({
        links: {
          "Physics|Fourth Year": [{ href: "/r/phys-4-a.jpg" }],
          "Physics|Third Year": [{ href: "/r/phys-3.jpg" }],
        },
      })
    )
  );
  const added = applyCurrent(seeded, withNewCell, t2);
  const expectedKey = cellKeyFor(seeded.sessionKey, "physics", "third-year");
  assert.deepEqual(added.newCellKeys, [expectedKey]);
  assert.equal(added.newLinks.length, 1);
  assert.ok(added.state.cells[expectedKey]);

  // Temporary removal keeps old links in state forever (no re-alert when they return).
  const removed = buildCurrentFromParsed(extractUndergrad(makePage({ links: {} })));
  const removedRes = applyCurrent(seeded, removed, t2);
  assert.equal(Object.keys(removedRes.state.links).length, 1);
  const backAgain = applyCurrent(removedRes.state, c1, t2);
  assert.equal(backAgain.newCellKeys.length, 0);
});

test("new semester starts with fresh cell keys and re-notifies (even if a URL is reused)", () => {
  const t1 = "2026-12-17T12:00:00.000Z";
  const t2 = "2027-06-01T12:00:00.000Z";
  const fall = buildCurrentFromParsed(
    extractUndergrad(makePage({ links: { "Physics|Fourth Year": [{ href: "/r/result.jpg" }] } }))
  );
  const seeded = seedSnapshot(fall, t1);
  const spring = buildCurrentFromParsed(
    extractUndergrad(
      makePage({
        title: "UNDERGRADUATE RESULTS (SPRING SEMESTER EXAMINATIONS 2027)",
        links: { "Physics|Fourth Year": [{ href: "/r/result.jpg" }] },
      })
    )
  );
  const res = applyCurrent(seeded, spring, t2);
  assert.equal(res.sessionChanged, true);
  assert.equal(res.newCellKeys.length, 1);
  assert.equal(res.newCellKeys[0], cellKeyFor(spring.sessionKey, "physics", "fourth-year"));
  // Old session cell is still retained in state.
  assert.equal(Object.keys(res.state.cells).length, 2);
});

test("pendingDeliveries picks active, un-notified subscribers for current-session cells only", () => {
  const current = buildCurrentFromParsed(
    extractUndergrad(makePage({ links: { "Physics|Third Year": [{ href: "/r/phys-3.jpg" }] } }))
  );
  const state = seedSnapshot(current, "2026-12-17T12:00:00.000Z");
  const key = cellKeyFor(current.sessionKey, "physics", "third-year");

  const subscribers = [
    { id: "a", email: "a@example.com", discipline: "physics", year: "third-year", active: true, notified: [], createdAt: "2026-12-01" },
    { id: "b", email: "b@example.com", discipline: "physics", year: "third-year", active: true, notified: [key], createdAt: "2026-12-02" },
    { id: "c", email: "c@example.com", discipline: "physics", year: "fourth-year", active: true, notified: [], createdAt: "2026-12-03" },
    { id: "d", email: "d@example.com", discipline: "physics", year: "third-year", active: false, notified: [], createdAt: "2026-12-04" },
    { id: "e", email: "e@example.com", discipline: "physics", year: "third-year", active: true, notified: [], createdAt: "2026-12-05" },
  ];
  const pending = pendingDeliveries(state, subscribers);
  assert.deepEqual(pending.map((p) => p.subscriber.id), ["a", "e"]);
  assert.equal(pending[0].cellKey, key);
  assert.equal(pending[0].cell.url, "https://www.neduet.edu.pk/r/phys-3.jpg");
  assert.equal(pending[0].sessionTitle, current.sessionTitle);
});

test("nextYearId returns the next year in catalog order and null at the end", () => {
  assert.equal(nextYearId("first-year"), "second-year");
  assert.equal(nextYearId("second-year"), "third-year");
  assert.equal(nextYearId("third-year"), "fourth-year");
  assert.equal(nextYearId("fourth-year"), "fifth-year");
  assert.equal(nextYearId("fifth-year"), null);
  assert.equal(nextYearId("not-a-year"), null);
});

test("advanceSubscribersForNewSession advances active subscribers and deactivates fifth-year", () => {
  const now = "2027-06-01T10:00:00.000Z";
  const subscribers = [
    { id: "a", email: "a@example.com", discipline: "physics", year: "first-year",  active: true,  notified: [] },
    { id: "b", email: "b@example.com", discipline: "physics", year: "second-year", active: true,  notified: [] },
    { id: "c", email: "c@example.com", discipline: "physics", year: "third-year",  active: true,  notified: [] },
    { id: "d", email: "d@example.com", discipline: "physics", year: "fourth-year", active: true,  notified: [] },
    { id: "e", email: "e@example.com", discipline: "physics", year: "fifth-year",  active: true,  notified: [] },
    { id: "f", email: "f@example.com", discipline: "physics", year: "third-year",  active: false, notified: [] },
  ];

  const { updated, graduated } = advanceSubscribersForNewSession(subscribers, now);

  // 5 active subscribers → 5 updated records (f is inactive, skipped).
  assert.equal(updated.length, 5);
  // Only the fifth-year subscriber graduates.
  assert.equal(graduated.length, 1);
  assert.equal(graduated[0].id, "e");
  assert.equal(graduated[0].active, false);
  assert.equal(graduated[0].graduatedAt, now);

  const byId = Object.fromEntries(updated.map((r) => [r.id, r]));
  assert.equal(byId.a.year, "second-year");
  assert.equal(byId.b.year, "third-year");
  assert.equal(byId.c.year, "fourth-year");
  assert.equal(byId.d.year, "fifth-year");
  assert.equal(byId.e.year, "fifth-year");   // unchanged on the record (just deactivated)
  assert.equal(byId.e.active, false);

  // enrolledYear is set to the year they had when advance first ran.
  assert.equal(byId.a.enrolledYear, "first-year");
  assert.equal(byId.c.enrolledYear, "third-year");
});

test("advanceSubscribersForNewSession preserves enrolledYear on second advance", () => {
  const now = "2027-12-01T10:00:00.000Z";
  // Subscriber already advanced once: enrolledYear was set at that point.
  const sub = { id: "x", email: "x@example.com", discipline: "computer-science", year: "second-year", enrolledYear: "first-year", active: true, notified: [] };
  const { updated } = advanceSubscribersForNewSession([sub], now);
  assert.equal(updated[0].year, "third-year");
  assert.equal(updated[0].enrolledYear, "first-year"); // must not be overwritten
});

test("advanceSubscribersForNewSession handles empty and inactive-only lists", () => {
  assert.deepEqual(advanceSubscribersForNewSession([], "now"), { updated: [], graduated: [] });
  assert.deepEqual(advanceSubscribersForNewSession(null, "now"), { updated: [], graduated: [] });
  const inactive = { id: "z", email: "z@example.com", discipline: "physics", year: "second-year", active: false, notified: [] };
  const result = advanceSubscribersForNewSession([inactive], "now");
  assert.deepEqual(result, { updated: [], graduated: [] });
});
