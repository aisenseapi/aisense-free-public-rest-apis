"""Regenerate the image tool pages, the three image guides, the /decide and
/mock_response endpoint pages, and the endpoint pages for the encodings, Markdown,
Morse and Blink in web/. Then write the Try boxes of the endpoint pages that have
one, the share picture of each page that names none, and the site header.

Run from anywhere: python tools/pages/build.py
Then check that git status shows only the pages you meant to change, and copy
the changed files to the root of the website branch with the same commit
message, as web/README.md describes.
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(os.path.dirname(os.path.dirname(HERE)), 'web')
DATA = os.path.join(HERE, 'data')

RUNS = [
    ['make_image_pages.py', WEB, os.path.join(DATA, 'results-images.json'), os.path.join(DATA, 'results-more.json'),
     os.path.join(DATA, 'results-heic.json'), os.path.join(DATA, 'results-resize.json')],
    ['make_post_photo_location.py', WEB, os.path.join(DATA, 'results-more.json')],
    ['make_post_favicon.py', WEB, os.path.join(DATA, 'results-more.json')],
    ['make_post_convert.py', WEB, DATA],
    ['make_logic_pages.py', WEB, os.path.join(DATA, 'decide-examples.json')],
    ['make_codec_pages.py', WEB],
    ['make_markdown_pages.py', WEB],
    ['make_morse_pages.py', WEB],
    ['make_blink_pages.py', WEB],
    # After the generators, since some of the pages with a Try box are theirs.
    ['make_try_boxes.py', WEB],
]

for script, *args in RUNS:
    subprocess.run([sys.executable, os.path.join(HERE, script)] + args, check=True)

# These two go through every page in web/. The first gives a page without a share picture the default one, and the
# image tools and their guides are built without. The second is last, so every page carries the current header and
# stylesheet link.
for script in ['site_share_image.py', 'site_nav.py']:
    subprocess.run([sys.executable, os.path.join(os.path.dirname(HERE), script)], check=True)
