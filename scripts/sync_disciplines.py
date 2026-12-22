#!/usr/bin/env python3
"""Regenerate the frontend + backend discipline catalogs from NEDUET's Examination Results page.

Writes public/js/disciplines.js (window.NED_DATA) and
netlify/functions/lib/catalog.mjs (export const CATALOG).

The NED page only shows the *latest* exam session for each category, so the
discipline names can drift when semesters roll over (e.g. a renamed programme
or a new specialization). Run this script whenever NEDUET changes its
undergraduate table, commit both regenerated files, and redeploy.

Usage:
    python3 scripts/sync_disciplines.py
    python3 scripts/sync_disciplines.py --html /tmp/ned.html --date 2026-12-17
    python3 scripts/sync_disciplines.py --out /tmp/disciplines.js

Standard library only (no pip installs). The parser is intentionally the same
shape as the backend poller's parser so both agree on discipline names.
"""
from __future__ import annotations

import argparse
import gzip
import json
import re
import sys
import urllib.parse
import urllib.request
from datetime import date, datetime, timezone
from html.parser import HTMLParser
from pathlib import Path

PAGE_URL = "https://www.neduet.edu.pk/examination_results"
REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUT = REPO_ROOT / "public" / "js" / "disciplines.js"
DEFAULT_CATALOG_OUT = REPO_ROOT / "netlify" / "functions" / "lib" / "catalog.mjs"
USER_AGENT = "ned-result-alerter/1.0 (discipline list sync)"


class TableParser(HTMLParser):
    """Collect every <table> as rows -> cells -> {tag, colspan, text, anchors}."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.tables: list[dict] = []
        self._stack: list[dict] = []
        self._row = None
        self._cell = None
        self._anchor = None

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "table":
            t = {"rows": []}
            self._stack.append(t)
            self.tables.append(t)
        elif not self._stack:
            return
        elif tag == "br":
            if self._cell is not None:
                self._cell["text"].append(" ")
        elif tag == "tr" and self._row is None:
            self._row = {"cells": []}
            self._stack[-1]["rows"].append(self._row)
        elif tag in ("td", "th") and self._row is not None and self._cell is None:
            self._cell = {
                "tag": tag,
                "colspan": int(a.get("colspan", 1) or 1),
                "text": [],
                "anchors": [],
            }
            self._row["cells"].append(self._cell)
        elif tag == "a" and self._cell is not None:
            self._anchor = {"href": a.get("href", ""), "text": []}
            self._cell["anchors"].append(self._anchor)

    def handle_endtag(self, tag):
        if tag == "a" and self._anchor is not None:
            self._anchor = None
        elif tag in ("td", "th"):
            self._cell = None
        elif tag == "tr":
            self._row = None
        elif tag == "table" and self._stack:
            self._stack.pop()
            self._row = None
            self._cell = None
            self._anchor = None

    def handle_data(self, data):
        if self._cell is not None:
            self._cell["text"].append(data)
        if self._anchor is not None:
            self._anchor["text"].append(data)


def norm_text(parts) -> str:
    return re.sub(r"\s+", " ", "".join(parts).replace("\xa0", " ")).strip()


def slugify(text: str) -> str:
    text = text.lower().replace("&", " and ")
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")


def pretty_group(raw: str) -> str:
    """BACHELOR OF SCIENCES -> Bachelor of Sciences"""
    minor = {"of", "and", "in", "the", "for"}
    words = raw.split()
    return " ".join(w.lower() if w.lower() in minor else w.capitalize() for w in words)


def extract_undergrad(html: str) -> dict:
    parser = TableParser()
    parser.feed(html)

    table = None
    for t in parser.tables:
        if not t["rows"] or not t["rows"][0]["cells"]:
            continue
        first = norm_text(t["rows"][0]["cells"][0]["text"])
        if "undergraduate results" in first.lower():
            table = t
            break
    if table is None:
        raise RuntimeError(
            "UNDERGRADUATE RESULTS table not found - NEDUET may have changed its page layout."
        )

    title = ""
    section = ""
    years: list[str] = []
    groups: list[dict] = []
    seen: set[str] = set()

    for ri, row in enumerate(table["rows"]):
        cells = row["cells"]
        if not cells:
            continue
        texts = [norm_text(c["text"]) for c in cells]

        if all(c["tag"] == "th" for c in cells):
            if ri == 0:
                title = texts[0]
            elif len(cells) == 1:
                section = texts[0]
            elif texts[0].lower() == "discipline":
                years = texts[1:]
            continue

        if len(cells) == 1 and (cells[0]["colspan"] > 1 or cells[0]["tag"] == "th"):
            # Full-width section heading row, e.g. BACHELOR OF ENGINEERING
            section = texts[0]
            continue

        discipline = texts[0]
        if not discipline or discipline in seen:
            continue
        seen.add(discipline)

        label = pretty_group(section) if section else "Undergraduate"
        if not groups or groups[-1]["label"] != label:
            groups.append({"label": label, "disciplines": []})
        groups[-1]["disciplines"].append({"id": slugify(discipline), "label": discipline})

    if not groups:
        raise RuntimeError("Parsed the undergraduate table but found 0 disciplines.")
    if not years:
        raise RuntimeError("Parsed the undergraduate table but found no year columns.")
    if not title:
        raise RuntimeError("Parsed the undergraduate table but found no title row.")

    return {"sessionTitle": title.strip(), "years": years, "groups": groups}


def fetch(url: str) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/xhtml+xml",
            "Accept-Encoding": "gzip",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        raw = r.read()
        if r.headers.get("Content-Encoding", "").lower() == "gzip":
            raw = gzip.decompress(raw)
        return raw.decode("utf-8", errors="replace")


def build_js(data: dict) -> str:
    lines = [
        f"// Generated from the live NEDUET Examination Results page on {data['snapshotDate']}.",
        "// Refresh this file if NEDUET adds/renames undergraduate programmes:",
        "//   python3 scripts/sync_disciplines.py",
        f"// Source: {data['sourceUrl']}",
        "window.NED_DATA = " + json.dumps(data, indent=2, ensure_ascii=False) + ";",
        "",
    ]
    return "\n".join(lines)


def build_catalog_mjs(data: dict) -> str:
    """The backend catalog (same data as public/js/disciplines.js, as an ES module)."""
    lines = [
        f"// Generated from the live NEDUET Examination Results page on {data['snapshotDate']}.",
        "// Refresh it together with public/js/disciplines.js by running: python3 scripts/sync_disciplines.py",
        f"// Source: {data['sourceUrl']}",
        "export const CATALOG = " + json.dumps(data, indent=2, ensure_ascii=False) + ";",
        "",
    ]
    return "\n".join(lines)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--html", help="Use a saved HTML snapshot instead of fetching the live page")
    ap.add_argument("--date", help="Snapshot date to record (YYYY-MM-DD); defaults to today (UTC)")
    ap.add_argument("--out", help="Output JS file for the frontend (default: public/js/disciplines.js)")
    ap.add_argument(
        "--catalog-out",
        help="Output ES module for the backend (default: netlify/functions/lib/catalog.mjs)",
    )
    args = ap.parse_args()

    if args.out or args.catalog_out:
        out_js = Path(args.out) if args.out else None
        out_catalog = Path(args.catalog_out) if args.catalog_out else None
    else:
        out_js = DEFAULT_OUT
        out_catalog = DEFAULT_CATALOG_OUT

    if args.html:
        html = Path(args.html).read_text(encoding="utf-8", errors="replace")
    else:
        try:
            html = fetch(PAGE_URL)
        except Exception as exc:  # network / HTTP errors
            print(f"error: could not fetch {PAGE_URL}: {exc}", file=sys.stderr)
            return 1

    try:
        parsed = extract_undergrad(html)
    except RuntimeError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    snapshot = args.date or datetime.now(timezone.utc).date().isoformat()
    try:
        date.fromisoformat(snapshot)
    except ValueError:
        print(f"error: --date must be YYYY-MM-DD (got {snapshot!r})", file=sys.stderr)
        return 1

    data = {
        "sourceUrl": PAGE_URL,
        "snapshotDate": snapshot,
        "sessionTitle": parsed["sessionTitle"],
        "years": [{"id": slugify(y), "label": y} for y in parsed["years"]],
        "groups": parsed["groups"],
    }

    written: list[Path] = []
    if out_js is not None:
        out_js.parent.mkdir(parents=True, exist_ok=True)
        out_js.write_text(build_js(data), encoding="utf-8")
        written.append(out_js)
    if out_catalog is not None:
        out_catalog.parent.mkdir(parents=True, exist_ok=True)
        out_catalog.write_text(build_catalog_mjs(data), encoding="utf-8")
        written.append(out_catalog)

    counts = ", ".join(f"{g['label']}: {len(g['disciplines'])}" for g in data["groups"])
    for path in written:
        print(f"Wrote {path}")
    print(f"Session: {data['sessionTitle']}")
    print(f"Years ({len(data['years'])}): {', '.join(y['label'] for y in data['years'])}")
    print(f"Groups: {counts} (total {sum(len(g['disciplines']) for g in data['groups'])})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
