import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  canonicalUrl,
  decodeEntities,
  extractUndergrad,
  normText,
  parseTables,
  PAGE_URL,
} from "../netlify/functions/lib/parser.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = readFileSync(path.join(here, "fixtures", "ned-undergrad-2026-12-17.html"), "utf8");

test("decodeEntities + normText handle numeric, named and non-breaking entities", () => {
  assert.equal(decodeEntities("A &amp; B &#8212; &#x27;x&#x27; &nbsp;ok"), "A & B \u2014 'x' \u00a0ok");
  assert.equal(normText("  UNDERGRADUATE\n  RESULTS&nbsp; (FALL) "), "UNDERGRADUATE RESULTS (FALL)");
});

test("parseTables ignores comments/scripts and collects cells, colspans and anchors", () => {
  const html = `
    <!-- <table><tr><td>commented out</td></tr></table> -->
    <table>
      <tr><th colspan="2">Title</th></tr>
      <tr><td><a href="/a">One</a> and <a href="/b">Two</a></td><td><p>&nbsp;</p></td></tr>
    </table>`;
  const tables = parseTables(html);
  assert.equal(tables.length, 1);
  assert.equal(tables[0].rows.length, 2);
  assert.equal(tables[0].rows[0].cells[0].colspan, 2);
  const cell = tables[0].rows[1].cells[0];
  assert.equal(cell.anchors.length, 2);
  assert.deepEqual(cell.anchors.map((a) => [a.href, normText(a.text)]), [["/a", "One"], ["/b", "Two"]]);
});

test("canonicalUrl makes absolute, decodes, drops fragments and rejects non-http(s)", () => {
  assert.equal(
    canonicalUrl("/sites/default/files/Result%2017-12-2026/2.jpg#page=1", PAGE_URL),
    "https://www.neduet.edu.pk/sites/default/files/Result 17-12-2026/2.jpg"
  );
  assert.equal(canonicalUrl("mailto:x@example.com"), null);
  assert.equal(canonicalUrl("javascript:alert(1)"), null);
});

test("extractUndergrad parses the real 2026-12-17 fixture", () => {
  const parsed = extractUndergrad(fixture);
  assert.equal(parsed.title, "UNDERGRADUATE RESULTS (FALL SEMESTER EXAMINATIONS 2026)");
  assert.deepEqual(parsed.years, ["First Year", "Second Year", "Third Year", "Fourth Year", "Fifth Year"]);
  assert.equal(parsed.rows.length, 36);
  assert.equal(parsed.links.length, 10);

  const titles = parsed.rows.map((r) => r.discipline);
  assert.equal(new Set(titles).size, 36);
  assert.ok(titles.includes("Civil (Specialization in Construction Engg.)"));
  assert.ok(titles.includes("Civil (Specialization in Urban Engg.)"));

  // Section headings come from both <th colspan=6> (thead) and <td colspan=6> (tbody).
  const cs = parsed.rows.find((r) => r.discipline === "Computer Science");
  const mech = parsed.rows.find((r) => r.discipline === "Mechanical Engg.");
  assert.equal(cs.section, "BACHELOR OF SCIENCES");
  assert.equal(mech.section, "BACHELOR OF ENGINEERING");

  // Physics / Fourth Year has two View links; both map to the Fourth Year column.
  const physics = parsed.rows.find((r) => r.discipline === "Physics");
  assert.equal(physics.links.length, 2);
  assert.ok(physics.links.every((l) => l.yearLabel === "Fourth Year"));
  assert.deepEqual(
    physics.links.map((l) => l.url),
    [
      "https://www.neduet.edu.pk/sites/default/files/users/examination_ace_e/BE/Fall 2026/Result 17-12-2026/2.jpg",
      "https://www.neduet.edu.pk/sites/default/files/users/examination_ace_e/BE/Fall 2026/Result 17-12-2026/1.jpg",
    ]
  );

  const telecom = parsed.links.find((l) => l.rawDiscipline === "Telecommunications Engg.");
  assert.equal(telecom.yearLabel, "Third Year");
  assert.equal(telecom.label, "View");
});

test("extractUndergrad throws when the table or its structure is missing", () => {
  assert.throws(() => extractUndergrad("<html><body><p>Maintenance</p></body></html>"), /table not found/i);

  const noTitle = `<table><tr><th colspan="2">Discipline</th><th>First Year</th></tr>
    <tr><td>Physics</td><td>&nbsp;</td></tr></table>`;
  assert.throws(() => extractUndergrad(noTitle), /table not found|title|year/i);

  const tooSmall = `<table>
    <tr><th colspan="2">UNDERGRADUATE RESULTS (FALL SEMESTER EXAMINATIONS 2026)</th></tr>
    <tr><th>Discipline</th><th>First Year</th></tr>
    <tr><td>Physics</td><td>&nbsp;</td></tr>
  </table>`;
  assert.throws(() => extractUndergrad(tooSmall), /discipline rows/i);
});
