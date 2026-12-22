import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { extractUndergrad } from "../netlify/functions/lib/parser.mjs";
import {
  applyCurrent,
  buildCurrentFromParsed,
  cellKeyFor,
  disciplineLabel,
  normalizeKey,
  pendingDeliveries,
  prettySession,
  resolveDisciplineId,
  resolveYearId,
  seedSnapshot,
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

test("resolveYearId + prettySession", () => {
  assert.equal(resolveYearId("Fourth Year"), "fourth-year");
  assert.equal(resolveYearId("first year"), "first-year");
  assert.equal(resolveYearId("Sixth Year"), null);
  assert.equal(yearLabel("third-year"), "Third Year");
  assert.equal(prettySession("UNDERGRADUATE RESULTS (FALL SEMESTER EXAMINATIONS 2026)"), "Fall Semester Examinations 2026");
  assert.equal(prettySession("UNDERGRADUATE RESULTS (SUMMER SESSION EXAMINATIONS 2025)"), "Summer Session Examinations 2025");
  assert.equal(prettySession(""), "");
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
