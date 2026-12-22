/*
 * Minimal, dependency-free HTML table parser for the NEDUET Examination Results page.
 *
 * The page is server-rendered Drupal HTML (~105 KB) with nine result tables. Only the
 * table titled "UNDERGRADUATE RESULTS (...)" matters. This module extracts that table's
 * rows/cells/links without pulling in a DOM library, so it runs unchanged in Netlify
 * Functions and in unit tests.
 */

export const PAGE_URL = "https://www.neduet.edu.pk/examination_results";

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "\u2013",
  mdash: "\u2014",
  rsquo: "\u2019",
  lsquo: "\u2018",
  ldquo: "\u201c",
  rdquo: "\u201d",
  hellip: "\u2026",
  copy: "\u00a9",
};

export function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X"
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? match : named;
  });
}

export function normText(text) {
  return decodeEntities(String(text)).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

/** Yield tags and text chunks from an HTML string. Tolerates unquoted attrs and comments. */
function* tokenize(html) {
  const len = html.length;
  let i = 0;
  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      yield { type: "text", value: html.slice(i) };
      break;
    }
    if (lt > i) {
      yield { type: "text", value: html.slice(i, lt) };
      i = lt;
    }
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (html[i + 1] === "!" || html[i + 1] === "?") {
      const end = html.indexOf(">", i + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Scan to the closing ">", respecting quoted attribute values.
    let j = i + 1;
    let quote = null;
    while (j < len) {
      const ch = html[j];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      j++;
    }
    if (j >= len) break; // unterminated tag; ignore rest

    const raw = html.slice(i + 1, j);
    i = j + 1;
    if (!raw) continue;

    const closing = raw[0] === "/";
    const body = closing ? raw.slice(1) : raw;
    const nameMatch = body.match(/^\s*([a-zA-Z][a-zA-Z0-9:-]*)/);
    if (!nameMatch) continue;
    const name = nameMatch[1].toLowerCase();
    const attrText = body.slice(nameMatch[0].length);
    const attrs = {};
    const attrRe = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let m;
    while ((m = attrRe.exec(attrText)) !== null) {
      const key = m[1].toLowerCase();
      const value = m[2] ?? m[3] ?? m[4] ?? "";
      if (!(key in attrs)) attrs[key] = decodeEntities(value);
    }
    yield { type: "tag", name, closing, attrs };
  }
}

/**
 * Parse every <table> into { rows: [{ cells: [{ tag, colspan, text, anchors: [{ href, text }] }] }] }.
 * Nested tables are collected separately; NEDUET's tables are flat.
 */
export function parseTables(html) {
  const tables = [];
  const stack = [];
  let row = null;
  let cell = null;
  let anchor = null;

  const resetCell = () => {
    cell = null;
    anchor = null;
  };

  for (const tok of tokenize(String(html || ""))) {
    if (tok.type === "text") {
      if (cell) cell.text += tok.value;
      if (anchor) anchor.text += tok.value;
      continue;
    }

    const { name, closing, attrs } = tok;
    if (name === "table") {
      if (!closing) {
        const table = { rows: [] };
        stack.push(table);
        tables.push(table);
      } else if (stack.length) {
        stack.pop();
      }
      row = null;
      resetCell();
      continue;
    }

    if (!stack.length) continue;
    const table = stack[stack.length - 1];

    if (name === "br") {
      if (cell) cell.text += " ";
      continue;
    }
    if (name === "tr") {
      if (!closing) {
        row = { cells: [] };
        table.rows.push(row);
        resetCell();
      } else {
        row = null;
        resetCell();
      }
      continue;
    }
    if (name === "td" || name === "th") {
      if (!closing) {
        if (row && !cell) {
          const span = parseInt(attrs.colspan || "1", 10);
          cell = {
            tag: name,
            colspan: Number.isFinite(span) && span > 0 ? span : 1,
            text: "",
            anchors: [],
          };
          row.cells.push(cell);
          anchor = null;
        }
      } else {
        resetCell();
      }
      continue;
    }
    if (name === "a") {
      if (!closing) {
        if (cell) {
          anchor = { href: attrs.href || "", text: "" };
          cell.anchors.push(anchor);
        }
      } else {
        anchor = null;
      }
    }
  }

  return tables;
}

/** Canonical form of a result URL: absolute, no #fragment, percent-decoded (like the Python tools). */
export function canonicalUrl(href, base = PAGE_URL) {
  let url;
  try {
    url = new URL(String(href).trim(), base);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.hash = "";
  let out = url.toString();
  try {
    out = decodeURI(out);
  } catch {
    /* keep encoded form */
  }
  return out;
}

/**
 * Extract the UNDERGRADUATE RESULTS table.
 *
 * Returns:
 *   {
 *     title: "UNDERGRADUATE RESULTS (FALL SEMESTER EXAMINATIONS 2026)",
 *     years: ["First Year", ...],
 *     rows: [{ section, discipline, links: [{ yearLabel, url, label }] }],
 *     links: [{ rawDiscipline, section, yearLabel, url, label }]
 *   }
 *
 * Throws when the table/structure is missing or implausibly small, so callers can abort
 * without touching stored state.
 */
export function extractUndergrad(html, base = PAGE_URL) {
  const tables = parseTables(html);
  let table = null;
  for (const t of tables) {
    if (!t.rows.length) continue;
    const firstRow = t.rows[0];
    if (!firstRow.cells.length) continue;
    if (/undergraduate results/i.test(normText(firstRow.cells[0].text))) {
      table = t;
      break;
    }
  }
  if (!table) {
    throw new Error("UNDERGRADUATE RESULTS table not found (NEDUET layout changed?)");
  }

  let title = "";
  let section = "";
  let years = null;
  const rows = [];
  const links = [];

  for (let ri = 0; ri < table.rows.length; ri++) {
    const cells = table.rows[ri].cells;
    if (!cells.length) continue;
    const texts = cells.map((c) => normText(c.text));

    const allTh = cells.every((c) => c.tag === "th");
    if (allTh && ri === 0) {
      title = texts[0];
      continue;
    }
    if (texts[0].toLowerCase() === "discipline") {
      years = texts.slice(1);
      continue;
    }
    if (cells.length === 1) {
      // Full-width section heading row: <th colspan=6>BACHELOR OF SCIENCES</th>
      // or <td colspan=6><strong>BACHELOR OF ENGINEERING</strong></td>
      section = texts[0];
      continue;
    }

    const rawDiscipline = texts[0];
    if (!rawDiscipline) continue;

    const rowLinks = [];
    let headerIdx = 0;
    for (let ci = 0; ci < cells.length; ci++) {
      const c = cells[ci];
      const span = Math.max(1, c.colspan || 1);
      const yearLabel =
        ci > 0 && span === 1 && years && headerIdx - 1 >= 0 && headerIdx - 1 < years.length
          ? years[headerIdx - 1]
          : null;
      headerIdx += span;
      if (ci === 0) continue;

      for (const anc of c.anchors) {
        const href = (anc.href || "").trim();
        if (!href || href.startsWith("#")) continue;
        const url = canonicalUrl(href, base);
        if (!url) continue;
        const item = {
          rawDiscipline: rawDiscipline,
          section,
          yearLabel,
          url,
          label: normText(anc.text) || "View",
        };
        rowLinks.push(item);
        links.push(item);
      }
    }
    rows.push({ section, discipline: rawDiscipline, links: rowLinks });
  }

  if (!title) throw new Error("Parsed the undergraduate table but found no title row.");
  if (!years || !years.length) throw new Error("Parsed the undergraduate table but found no year columns.");
  if (rows.length < 5) {
    throw new Error(`Parsed the undergraduate table but found only ${rows.length} discipline rows.`);
  }

  return { title, years, rows, links };
}
