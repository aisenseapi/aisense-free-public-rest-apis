#!/usr/bin/env python3
"""Give every page with a share title a share picture.

A link to a page shows as a card on Facebook, LinkedIn, X, Slack and Discord.
The card takes its picture from og:image. A page that names one keeps it. A
page that has og:title and no og:image gets the site's default picture here,
with its size and a text for it, and a large card on X.

    python tools/site_share_image.py            write the tags
    python tools/site_share_image.py --check    exit 1 if a page lacks them

The tags go right after og:url, or after og:description on a page without it,
in the style the page already has: one tag to a line, or all on one line.
Pages without og:title, such as 404.html, are left alone.
"""

import pathlib
import re
import struct
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
IMAGE = "assets/aisense-share.jpg"
VERSION = "20261219"
WIDTH, HEIGHT = 1200, 630
URL = f"https://aisense.no/{IMAGE}?v={VERSION}"
ALT = "AI SENSE: free public REST APIs and tools for AI agents. No account, no API key."

OG_TAGS = [
    f'<meta property="og:image" content="{URL}">',
    f'<meta property="og:image:width" content="{WIDTH}">',
    f'<meta property="og:image:height" content="{HEIGHT}">',
    f'<meta property="og:image:alt" content="{ALT}">',
]
CARD_SMALL = '<meta name="twitter:card" content="summary">'
CARD_LARGE = '<meta name="twitter:card" content="summary_large_image">'
CARD_IMAGE = f'<meta name="twitter:image" content="{URL}">'


def jpeg_size(path):
    """Width and height from the first frame header of a JPEG file."""
    data = path.read_bytes()
    if data[:2] != b"\xff\xd8":
        raise ValueError("not a JPEG file")
    at = 2
    while at + 9 < len(data):
        if data[at] != 0xFF:
            raise ValueError("broken JPEG segment")
        marker = data[at + 1]
        length = struct.unpack(">H", data[at + 2:at + 4])[0]
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            height, width = struct.unpack(">HH", data[at + 5:at + 9])
            return width, height
        at += 2 + length
    raise ValueError("no frame header in the JPEG file")


def after(text, tag_pattern):
    """Where the one tag that matches ends, and whether the page puts each tag on a line of its own."""
    found = list(re.finditer(tag_pattern, text))
    if len(found) != 1:
        return None, None
    end = found[0].end()
    return end, text[end:end + 1] == "\n"


def with_picture(text):
    """The page with the default picture, or None when it needs no change or cannot take it."""
    if "og:title" not in text or "og:image" in text:
        return None
    end, own_lines = after(text, r'<meta property="og:url" content="[^"]*">')
    if end is None:
        end, own_lines = after(text, r'<meta property="og:description" content="[^"]*">')
    if end is None:
        raise ValueError("no single og:url or og:description tag to put the picture after")
    glue = "\n" if own_lines else ""
    text = text[:end] + "".join(glue + tag for tag in OG_TAGS) + text[end:]
    if text.count(CARD_SMALL) == 1 and "twitter:image" not in text:
        at = text.index(CARD_SMALL)
        card_lines = text[at + len(CARD_SMALL):at + len(CARD_SMALL) + 1] == "\n"
        text = text.replace(CARD_SMALL, CARD_LARGE + ("\n" if card_lines else "") + CARD_IMAGE)
    elif "twitter:card" not in text:
        at = text.index(OG_TAGS[-1]) + len(OG_TAGS[-1])
        text = text[:at] + glue + CARD_LARGE + glue + CARD_IMAGE + text[at:]
    else:
        raise ValueError("a twitter:card this tool does not know")
    return text


def main():
    check = "--check" in sys.argv[1:]
    problems = []
    try:
        size = jpeg_size(WEB / IMAGE)
        if size != (WIDTH, HEIGHT):
            problems.append(f"{IMAGE} is {size[0]}x{size[1]}, and the tags say {WIDTH}x{HEIGHT}")
    except (OSError, ValueError) as error:
        problems.append(f"{IMAGE}: {error}")
    changed = 0
    for page in sorted(WEB.glob("*.html")):
        text = page.read_text(encoding="utf-8")
        try:
            new = with_picture(text)
        except ValueError as error:
            problems.append(f"{page.name}: {error}")
            continue
        if new is None:
            continue
        changed += 1
        if check:
            problems.append(f"{page.name}: has a share title and no share picture")
        else:
            page.write_text(new, encoding="utf-8", newline="\n")
    for problem in problems:
        print("  " + problem)
    with_title = sum(1 for page in WEB.glob("*.html") if "og:title" in page.read_text(encoding="utf-8"))
    if check:
        print(f"site_share_image: {len(problems)} problems, {with_title} pages with a share title")
    else:
        print(f"site_share_image: wrote {changed} pages, {len(problems)} problems, {with_title} pages with a share title")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
