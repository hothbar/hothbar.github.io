#!/usr/bin/env python3
"""Stamp CSS and JS links in the HTML pages with a hash of each file's contents.

Cloudflare and browsers cache /assets files for hours. Linking to
/assets/style.css?v=<hash> means a changed file gets a new URL, so visitors
never see new HTML with an old stylesheet.

Run it after changing anything in assets/ that a page links to:
    python3 scripts/version-assets.py
With --check it changes nothing and exits 1 if any link is out of date
(the pull request check runs it this way).
"""
import hashlib
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
LINK = re.compile(r'(["\'])(/assets/[\w./-]+\.(?:css|js))(?:\?v=[0-9a-f]*)?\1')


def file_hash(url_path):
    data = (ROOT / url_path.lstrip("/")).read_bytes()
    return hashlib.sha256(data).hexdigest()[:10]


def main():
    check = "--check" in sys.argv
    stale = []
    for page in sorted(ROOT.glob("*.html")):
        text = page.read_text(encoding="utf-8")
        updated = LINK.sub(lambda m: f"{m[1]}{m[2]}?v={file_hash(m[2])}{m[1]}", text)
        if updated != text:
            stale.append(page.name)
            if not check:
                page.write_text(updated, encoding="utf-8")
    if check and stale:
        print("Asset versions are out of date in: " + ", ".join(stale))
        print("Run: python3 scripts/version-assets.py")
        return 1
    print(("Updated: " + ", ".join(stale)) if stale else "All asset links are up to date.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
