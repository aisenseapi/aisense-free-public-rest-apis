"""Makes the copy of the Terms of Service that a visitor can keep, as a PDF with the version in its name.

    python -I tools/pages/make_terms_pdf.py            the version web/terms.html has now
    python -I tools/pages/make_terms_pdf.py --check    whether the page, the list and the files agree, without a call

A customer accepts one version, and the account links to the copy of that version. So a file that is published never
changes, and a new text needs a new version, also on the same day: 2026-12-31, then 2026-12-31.2. The version stands in
the line under the heading of the page. data/terms.json holds what each version said, as a SHA-256 of its text, and the
SHA-256 of its file. The API keeps the same version in AISENSE_PRO_TERMS_VERSION.

The page is rendered by our own POST /services/v1/html2pdf, and the stored file is deleted there once it is here.
--page takes another file than web/terms.html, for a version that only the history has.
"""

import argparse
import hashlib
import html
import json
import re
import urllib.request
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LIST = ROOT / "tools/pages/data/terms.json"
API = "https://aisenseapi.com/services/v1/html2pdf"
STYLE = """body{font-family:Arial,"Liberation Sans",sans-serif;font-size:10.5pt;line-height:1.5;color:#111}
h1{font-size:21pt;margin:0 0 6pt}h2{font-size:13pt;margin:16pt 0 4pt}p{margin:0 0 7pt}
p,li,.keep{page-break-inside:avoid}a{color:#064a91}code{font-family:"Liberation Mono",monospace;font-size:9.5pt}
.about{color:#444;border-bottom:1px solid #999;padding-bottom:9pt;margin-bottom:12pt}"""


def file_of(version):
    return ROOT / f"web/assets/terms/ai-sense-terms-{version}.pdf"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read(page):
    """The version of a page, its date in words, and its text without what is there for the screen only."""
    main = re.search(r"<main>(.*?)</main>", page, re.S).group(1)
    day, version = re.search(r"Last updated (\d{1,2} [A-Z][a-z]+ \d{4})(?:, version ([0-9.-]+[0-9]))?\.", main).groups()
    date = datetime.strptime(day, "%d %B %Y").strftime("%Y-%m-%d")
    version = version or date
    if not re.fullmatch(re.escape(date) + r"(\.[2-9])?", version):
        raise SystemExit(f"The page says {day} and version {version}. A version is the date, and .2 the second one that day.")
    hero, body = re.split(r"</div>", main, maxsplit=1)
    lede = re.search(r'<p class="lede">(.*?)</p>', hero, re.S).group(1)
    return version, day, lede, body


def said(lede, body):
    """What the text says, whatever the tags around it are."""
    return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", lede + " " + body)).split())


def ask(url, data=None, token=None):
    headers = {"User-Agent": "aisense-terms-pdf/1.0", "Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=headers), timeout=60) as answer:
        return answer.read()


def make(page, versions):
    version, day, lede, body = read(page)
    text = sha(said(lede, body).encode())
    if version in versions:
        if versions[version]["text"] == text:
            return f"{version} is here already"
        raise SystemExit(f"The text is new, and version {version} has been made. Give the page a new version first.")
    whole = lambda part: re.sub(r'href="/', 'href="https://aisense.no/', part)
    # A heading goes to the next page with its first paragraph, which the renderer does for a block of its own only.
    body = re.sub(r"<h2.*?</h2>\s*<p>.*?</p>", lambda found: f'<div class="keep">{found.group(0)}</div>', body, flags=re.S)
    document = (f'<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>AI SENSE Terms of Service, version {version}</title>'
                f"<style>{STYLE}</style></head><body><h1>AI SENSE Terms of Service</h1>"
                f'<p class="about">Version {version}, last updated {day}. A copy of <a href="https://aisense.no/terms">aisense.no/terms</a>.</p>'
                f"<p>{whole(lede)}</p>{whole(body)}</body></html>")
    margins = {"margin-" + side: "18mm" for side in ("top", "bottom", "left", "right")}
    stored = json.loads(ask(API, json.dumps({"html": document, "options": {"page-size": "A4", **margins}}).encode()))
    pdf = ask(stored["storage_url"])
    if sha(pdf) != stored["sha256_hash"] or not pdf.startswith(b"%PDF-"):
        raise SystemExit("The file did not arrive whole. Run it again.")
    ask(stored["delete_url"], b"", stored["delete_token"])
    file_of(version).parent.mkdir(parents=True, exist_ok=True)
    file_of(version).write_bytes(pdf)
    versions[version] = {"text": text, "pdf": sha(pdf)}
    LIST.write_bytes((json.dumps(versions, indent=2) + "\n").encode())
    return f"{version} made, {len(pdf)} bytes"


def check(page, versions):
    version, _, lede, body = read(page)
    wrong = []
    if version not in versions:
        wrong.append(f"version {version} of the page has no copy: run this without --check")
    elif versions[version]["text"] != sha(said(lede, body).encode()):
        wrong.append(f"the text of the page is not what version {version} said: give it a new version, and run this without --check")
    if f'href="/assets/terms/{file_of(version).name}"' not in page:
        wrong.append("the page does not link to the copy of its own version")
    for name, kept in versions.items():
        if not file_of(name).is_file() or sha(file_of(name).read_bytes()) != kept["pdf"]:
            wrong.append(f"{file_of(name).name} is gone or changed. A version that is published stays as it is")
    extra = {file.name for file in file_of("x").parent.glob("*.pdf")} - {file_of(name).name for name in versions}
    wrong += [f"{name} is not in the list" for name in sorted(extra)]
    if wrong:
        raise SystemExit("make_terms_pdf: " + "\n".join(wrong))
    return f"make_terms_pdf: {len(versions)} versions, and the page has the copy of {version}"


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--page", type=Path, default=ROOT / "web/terms.html")
    args = parser.parse_args()
    page = args.page.read_text(encoding="utf-8")
    versions = json.loads(LIST.read_text(encoding="utf-8")) if LIST.is_file() else {}
    print(check(page, versions) if args.check else make(page, versions))


if __name__ == "__main__":
    main()
