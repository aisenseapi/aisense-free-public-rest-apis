# aisense.no - static pages

Developer documentation. It is deliberately NOT part of the published
`website` branch: served from the live domain it would sit one guessable
URL away from `/terms` and `/privacy` while openly discussing their
weaknesses, which reads very differently on the company's own domain than
it does in a repository. Keep it out of the deployed tree.

Plain HTML. No build step, no framework, no third-party requests. Open any file
in a browser and it renders.

The endpoint reference pages share one naming pattern and are grouped into a
single row here. Each one is listed in `sitemap.xml`.

| File | URL |
|------|-----|
| `index.html` | `/` |
| `free-public-apis.html` | `/free-public-apis` - maintained alongside [`../API.md`](../API.md), see Editing |
| `free-public-api-<name>-api-endpoint.html` | one reference page per endpoint, each at its matching URL |
| `free-qr-code-decoder-api.html` | `/free-qr-code-decoder-api` - browser tool for the QR decode endpoint |
| `free-json-to-csv-api.html` | `/free-json-to-csv-api` - browser tool for `json_to_csv` |
| `free-csv-to-json-api.html` | `/free-csv-to-json-api` - browser tool for `csv_to_json` |
| `free-table-matching-api.html` | `/free-table-matching-api` - browser tool for `table_match` |
| `free-json-formatter-api.html` | `/free-json-formatter-api` - browser tool for `json_format` |
| `free-json-validator-api.html` | `/free-json-validator-api` - browser tool for `json_validate` |
| `free-image-converter-api.html` | `/free-image-converter-api` - browser tool for `image_convert` |
| `free-image-vectorizer-api.html` | `/free-image-vectorizer-api` - browser tool for tracing PNG and JPEG uploads into SVG paths |
| `free-heic-to-jpg-converter.html` | `/free-heic-to-jpg-converter` - browser tool for `image_convert` with HEIC from an iPhone |
| `free-image-resizer-api.html` | `/free-image-resizer-api` - browser tool for `image_resize` |
| `free-image-compression-api.html` | `/free-image-compression-api` - browser tool for `image_compress` |
| `free-image-metadata-viewer-api.html` | `/free-image-metadata-viewer-api` - browser tool for `image_metadata` |
| `free-exif-remover-api.html` | `/free-exif-remover-api` - browser tool for `image_strip` |
| `free-image-color-palette-api.html` | `/free-image-color-palette-api` - browser tool for `image_colors` |
| `free-favicon-generator-api.html` | `/free-favicon-generator-api` - browser tool for `image_favicon` |
| `free-public-mcp-server.html` | `/free-public-mcp-server` |
| `free-public-a2a-agent-endpoint.html` | `/free-public-a2a-agent-endpoint` - Agent2Agent 1.0, the card and the five skills |
| `hashing-apis.html` | `/hashing-apis` |
| `encoding-apis.html` | `/encoding-apis` |
| `random-generator-apis.html` | `/random-generator-apis` |
| `time-apis.html` | `/time-apis` |
| `ipify-alternative.html` | `/ipify-alternative` - Client IP set against ipify: the calls, formats, IPv6, limits and logging side by side, a shell, browser and ESP32 example, the field, errors and limits |
| `goqr-api-alternative.html` | `/goqr-api-alternative` - the QR code endpoints set against goQR's api.qrserver.com: the calls, the parameters each side has, size limits, response shapes, a script, errors and limits |
| `transfer-sh-alternative.html` | `/transfer-sh-alternative` - Storage set against transfer.sh and file.io for curl uploads: the commands, download limit, lifetime, size budget, a hand-off script, fields, errors and limits |
| `webhook-site-alternative.html` | `/webhook-site-alternative` - Webhook capture set against webhook.site step by step: the translation table, what differs, a script that waits for the callback, the recorded fields, errors and limits |
| `worldtimeapi-alternative.html` | `/worldtimeapi-alternative` |
| `free-public-api-ip-datetime-api-endpoint.html` | `/free-public-api-ip-datetime-api-endpoint` |
| `custom-apis.html` | `/custom-apis` |
| `upload.html` | `/upload` - upload a file or a text and get a link, with Delete now beside it. `../tools/check-upload-browser.cjs` checks the page in a browser, with the storage service played by the check |
| `tokenizer-cost-study.html` | `/tokenizer-cost-study` |
| `verifyum.html` | `/verifyum` |
| `verifyum-private-file-proofs.html` | `/verifyum-private-file-proofs` |
| `aamio.html` | `/aamio` - the ephemeral rendezvous for agents, a separate service on its own domain |
| `try-aamio.html` | `/try-aamio` - aamio in the browser, with the modules under `assets/aamio/` |
| `make-your-data-available-for-ai.html` | `/make-your-data-available-for-ai` |
| `ai-sense-posts.html` | `/ai-sense-posts` |
| `smart-beehive-monitoring-system.html` | `/smart-beehive-monitoring-system` |
| `agents-that-have-never-met.html` | `/agents-that-have-never-met` |
| `eighteen-days-of-mcp-traffic.html` | `/eighteen-days-of-mcp-traffic` |
| `put-your-content-where-ai-can-find-it.html` | `/put-your-content-where-ai-can-find-it` |
| `share-a-file-with-a-link.html` | `/share-a-file-with-a-link` |
| `the-address-is-public.html` | `/the-address-is-public` |
| `we-read-55-agent-cards.html` | `/we-read-55-agent-cards` |
| `a-name-that-answers-for-24-hours.html` | `/a-name-that-answers-for-24-hours` |
| `agents-met-in-a-channel-that-deleted-itself.html` | `/agents-met-in-a-channel-that-deleted-itself` |
| `remove-gps-location-and-exif-data-from-photos.html` | `/remove-gps-location-and-exif-data-from-photos` |
| `favicon-sizes-and-the-files-a-website-needs.html` | `/favicon-sizes-and-the-files-a-website-needs` |
| `convert-heic-webp-png-and-jpg-images.html` | `/convert-heic-webp-png-and-jpg-images` |
| `free-public-api-blake3-hash-api-endpoint.html` | `/free-public-api-blake3-hash-api-endpoint` |
| `free-public-api-argon2id-hash-api-endpoint.html` | `/free-public-api-argon2id-hash-api-endpoint` |
| `free-public-api-bcrypt-hash-api-endpoint.html` | `/free-public-api-bcrypt-hash-api-endpoint` |
| `free-public-api-scrypt-hash-api-endpoint.html` | `/free-public-api-scrypt-hash-api-endpoint` |
| `four-more-hashes.html` | `/four-more-hashes` |
| `slow-by-design.html` | `/slow-by-design` |
| `time-zones-by-name.html` | `/time-zones-by-name` |
| `decide-speaks-clef.html` | `/decide-speaks-clef` - with its card, `assets/decide-speaks-clef.jpg` |
| `try-decide.html` | `/try-decide` - a form that writes the /decide request, with `assets/try-decide.js` and `assets/try-decide.css` |
| `try-semantic-search.html` | `/try-semantic-search` - notes in a new collection and searches by meaning, from the browser, with `assets/try-semantic-search.js` and `assets/try-semantic-search.css`; `tools/check-try-semantic-search.mjs` checks it against fake API answers |
| `aisense-aiq.html` | `/aisense-aiq` - with its card, `assets/aisense-aiq.png`, and `assets/copy-text.js` for the button that copies the agent instructions |
| `aisense-aiq-versions.html` | `/aisense-aiq-versions` - every AIQ version in a box that opens and closes, with `assets/aisense-aiq-versions.css`, and `assets/copy-text.js` for the button that copies the bri instructions |
| `can-your-ai-agent-run-a-factory.html` | `/can-your-ai-agent-run-a-factory` - emi as a test: the five phases, the panel, the points, the signature, the Verifyum anchor and the zip, with the emi part of the AIQ start block; its card, `assets/aisense-aiq-emi-factory.jpg`, shows a run at the finish |
| `the-chirp-is-the-message.html` | `/the-chirp-is-the-message` - the audio post: a message from a laptop to a phone as sound, what fits in 128 bytes, the High and Ultrasound modes, Earshot and QRcast for aamio, and the REST and MCP routes |
| `a-file-that-asks-before-it-moves.html` | `/a-file-that-asks-before-it-moves` - the aamio-files post: offer a file from a browser tab, the receiver decides, the file goes sealed to one key and a signed receipt comes back; the same exchange with the program; where else aamio goes now. Its figure is `assets/aisense-aamio-file-asks.jpg` |
| `can-your-ai-agent-manage-thirteen-funds.html` | `/can-your-ai-agent-manage-thirteen-funds` - the inv post: thirteen funds, their documents, the Risk Engine and its fees, the scale and the observer page, with the inv instructions and their copy button; its card, `assets/aisense-aiq-inv-funds.jpg`, shows an invented case |
| `watch-an-ai-agent-take-a-test-live.html` | `/watch-an-ai-agent-take-a-test-live` - the emi post, with its card, `assets/aisense-aiq-emi-live.jpg`, an animated GIF of a whole run on the observer page, `assets/aisense-aiq-emi-observer.gif`, and `assets/copy-text.js` for the button that copies the agent instructions |
| `about.html` | `/about` |
| `contact-us.html` | `/contact-us` |
| `login.html` | `/login` - sign-in and registration links to the real customer portal on aisenseapi.com; no credentials are entered on www |
| `privacy.html` | `/privacy` - **needs legal review, see below** |
| `terms.html` | `/terms` - **needs legal review, see below** |
| `assets/aisense.css` | shared stylesheet |
| `assets/aisense-theme.js` | on every page: the moon button, the menus, and `aisenseShow`, which brings what a button gave into sight |
| `assets/aisense-tools.css` | stylesheet for the browser tools, on top of `aisense.css` |
| `assets/aisense-tools.js` | shared script for the browser tools |
| `assets/aisense-try.css` | stylesheet for the Try box of the endpoint pages, on top of `aisense.css` |
| `assets/aisense-try.js` | script for the Try box of the endpoint pages; `../tools/pages/make_try_boxes.py` writes the boxes and lists the pages |
| `assets/copy-text.js` | a copy button for a block of text, made by the script so a page without JavaScript shows none; used by `/aisense-aiq` and `/aisense-aiq-versions` |
| `assets/try-aamio.js` | Auto and Custom on `/try-aamio`, with `try-aamio-earshot.js`, `try-aamio-files.js`, `try-aamio-poke.js` and `try-aamio-desk.js` for the individual views. `try-aamio-desk-link.js` puts a Live desk in one link and QR code, `#desk1=`, and `try-aamio-desk-guest.js` is the window its visitor asks and writes in. What goes out with an address for answers, `reply_to`, also says when that inbox closes, `reply_to_expires_at`, in whole Unix seconds |
| `assets/try-aamio-camera.js` | the camera behind both QR scanners. It asks for 1920 x 1080, reads the middle of the picture without shrinking it and can turn the light down in the camera, so a small code on a bright screen is read. Auto does it by itself, Custom has Zoom and Light. The box shows exactly the part that is read |
| `assets/try-aamio-talk.js` | Shared message box. `try-aamio-people.js` handles names and recipients, `try-aamio-emoji.js` handles emoji and reactions, and `try-aamio-attachments.js` handles private file offers and browser downloads. `try-aamio-question.js` puts Yes and No under a question from a workflow, also under the practice question on the start page, which sends nothing. |
| `assets/try-aamio-decision-ui.js` | Ask yes or no in a private exchange between two updated Try tabs. Auto gives up to two minutes. In Custom the time is 10 to 300 seconds, default 120. The times follow the clock of aamio.at, read when the tab's own inbox was opened, and the buttons close two seconds before the tab that asked stops waiting. Other clients show the words of the question. `try-aamio-decision.js` defines the signed question, answer and readable JSON receipt. Verify locally with Node 24 and `node tools/verify-decision.cjs receipt.json [--responder PUBLIC_KEY]`. Exit 0 also covers a verified NO. Names and device times are not independently verified. Run `node tools/check-try-aamio-decision.cjs` and `node tools/check-try-aamio-conversation.cjs decision decisionAuto decisionFirst decisionPeer decisionTimeout decisionSkew decisionKeyboard decisionLegacy decisionOtherData decisionDraftExpiry decisionPendingExpiry`. |
| `assets/try-aamio-keep.js` | Keep on this device, off until a visitor presses it: the key, contacts, messages, drafts and the open inbox, encrypted in IndexedDB and opened with six digits, or a password of at least 10 characters in Custom. PBKDF2-SHA-256 with 600,000 rounds and AES-256-GCM, as in the aamio extension. Six wrong tries delete it, also when they are spread over several visits, and so does the first visit after seven days without one. One tab has it open at a time. Files are never kept. |
| `assets/try-aamio-words.js` | the words of `/try-aamio` in the visitor's language. English stands in the page and its scripts and is the key to the others, and `assets/try-aamio-words-<language>.js` has one language each: `nb`, `de`, `es`, `pt`, `ja`, `zh`, `hi` and `he`. The language is the one chosen in the menu, or the first of the browser's languages there is a list for. Auto, the messages and what the page says about itself follow it. The tools in Custom are in English, and so is what goes to the other side. After a change of words `node ../tools/check-try-aamio-words.cjs` tells what is missing or left over, and a changed list needs a new `?v=` in `try-aamio.html` |
| `/try-aamio#start` | Auto shows one contact at a time. Custom shows the inbox in arrival order. Both use the same tab key, individual recipient drafts and single-recipient delivery. A name is a display label. The full key identifies a private contact. |
| `assets/aamio/` | the modules `/try-aamio` loads, with their licences: aamio, aamio-wasm, aamio-files, tweetnacl and jsQR as published, and a QRcast encoder adapted for browsers; `SOURCES.txt` says which versions, where each came from and what was changed. A published file there never changes in place, see The modules under `assets/aamio/` |
| `assets/aamio-logo-light.png` | the aamio logo |
| `assets/posts/smart-beehive-monitoring-system.jpg` | image for the beehive post |
| `404.html` | served by `ErrorDocument` for any unknown path, noindex |
| `.htaccess` | 301 redirects from the old URL scheme, error page |
| `services/index.php`, `services/.htaccess` | a request for the API sent to the website, any path under `/services`, gets a 404 with a JSON note in the API's error shape that names the same path on aisenseapi.com, never a redirect; `.htaccess` holds only `ErrorDocument` lines, and the note never reads the body or repeats a query. PHP 7.4, as on the web box |
| `favicon.ico`, `favicon.svg`, `apple-touch-icon.png` | the site's own icons |
| `llms.txt` | `/llms.txt` - what the site offers, for language models |
| `m2m-logs.php` | token-protected read access to this box's Apache logs for the operator dashboard; its header says what it may do |
| `m2m-content-stats.php` | content counts included by `m2m-logs.php`; a direct request gets 404 |
| `login-attempt.php` | retired shadow handler, returns 410 and the real customer login address; reads no credentials and sends no notifications |
| `robots.txt` | crawler directives and sitemap location |
| `ab943e942b573e2b848e95e7ef80b550.txt` | the IndexNow key, which lets Bing and the other IndexNow search engines take URL submissions for aisense.no; public on purpose |
| `sitemap.xml` | canonical URLs for search engines |

## Deploying

**This directory is not what deploys.** The site is published from the
`website` branch, which carries these same files at the repository root,
without this README, on a history of its own -
`git merge-base --is-ancestor origin/website origin/main` answers no.

So every change here needs a second commit on `website` before it reaches the
live site. There is no publish script in this repository. The two sides are kept in step by hand,
with the same commit message on each. Pushing a fix to `main` alone changes
nothing on aisense.no, and the symptom is indistinguishable from a failed
deploy - you pull on the web host, the HTML is unchanged, and the search goes
looking for caching or a wrong document root. Compare the two local commits
before pushing. Run this from the source checkout, replacing the two names
with your local branch names or commit IDs.

```bash
python tools/check-website-mirror.py main website
```

The check compares every file and mode, excluding this README from the
source and the website branch's own `.gitattributes` from the mirror.
An unexpected README on the website fails the check. After a fetch you
can also compare `origin/main` with `origin/website`. The check reads only
committed trees. It does not publish anything.

What is checked out on the web host, read from its own config on 2026-08-25:

```
remote.origin.url=https://github.com/aisenseapi/aisense-free-public-rest-apis.git
remote.origin.fetch=+refs/heads/*:refs/remotes/origin/*
branch.website.remote=origin
branch.website.merge=refs/heads/website
```

A full clone with `website` checked out, at `/var/www/htdocs/www.aisense.no`,
which is also the DocumentRoot. The repository is public, so that machine needs
no credentials at all - unlike the one holding the service source. Publishing is
then the whole of:

```bash
git pull --ff-only
```

One caveat on keeping this README off the live host. The branch split keeps it
out of the *working tree*, but the refspec above fetches every branch, so all of
`main` - this file included - sits in `.git` on that machine. What makes it
unreachable is the `Require all denied` on `.git` in the vhost, not the branch
split. Cloning with `--single-branch -b website` would fetch `website` alone and
let the split carry its own weight.

## Three things the webserver has to do

**Serve extensionless URLs.** Every link here points at `/about`, not
`/about.html`, because those are the URLs the site already has and the ones
search engines have indexed. Files on disk carry the `.html` extension, so the
server has to bridge the two. In Apache:

```apache
Options +MultiViews
```

or explicitly:

```apache
RewriteEngine On
RewriteCond %{REQUEST_FILENAME} !-f
RewriteCond %{REQUEST_FILENAME}.html -f
RewriteRule ^(.*)$ $1.html [L]
```

In nginx: `try_files $uri $uri.html $uri/ =404;`

The live vhost does neither - it maps extensionless URLs with an `AliasMatch`
on a single path segment. Two behaviours follow from that, both measured
against the live site on 2026-08-25 and both worth knowing before diagnosing
anything here.

An unknown path maps to a missing `.html` file rather than reaching a router,
so a wrong URL 404s instead of being handled. And the alias tolerates a
trailing slash: `/about/` returns 200 with the same bytes as `/about`, with no
redirect between them, so the canonical tag is the only thing telling search
engines which of the two counts. That second one is why the stylesheet had to
become root-relative - as a relative path it resolved to
`/about/assets/aisense.css` from the slash form, and the page rendered
unstyled.

**Point the document root at the site root** - the top of the `website`
checkout, where `index.html` and `assets/` sit. Every path in these pages,
including the stylesheet, is root-relative, so mounting them one directory
down breaks `/assets/aisense.css` on every page at once. A symlink works if
changing the vhost is awkward.

**Let `.htaccess` apply.** `.htaccess` here holds the 301 redirects from the
pre-rebuild URL scheme plus `ErrorDocument 404 /404.html`. Apache ignores the
file unless the vhost allows it:

```apache
<Directory "/path/to/document/root">
    AllowOverride FileInfo
</Directory>
```

`FileInfo` is the minimum that covers `Redirect*` and `ErrorDocument`; `None`
makes the file inert with no warning anywhere - it is present, readable, and
has no effect, which is a genuinely confusing failure to diagnose. After
changing a vhost, run `apachectl configtest` before `apachectl graceful`.

The original `/free-public-api-<name>-api-endpoint` URLs are served directly.
Short aliases such as `/temporary-storage-api` redirect to those canonical
pages. Feed, category, author and embed redirects are also defined in
`.htaccess`. After a server change, check that the canonical Storage page
returns 200 and its short alias returns 301.

## The modules under `assets/aamio/`

**A published file there never changes in place.** Since 22 December 2026 the
web host sends everything in that folder, all but `SOURCES.txt`, with
`Cache-Control: public, max-age=31536000, immutable`, set in its Apache
configuration. A browser that has a file keeps it for a year without asking
again, so new content under the same name never reaches anyone who has been
here before.

- New content goes in a new folder named by version, such as `aamio-0.9.0/`.
  Link the page and the scripts to it, and list its files in `SOURCES.txt`.
- The old folder stays as it was, or goes. A name that has been removed can
  come back only with the same content.
- Every file but `SOURCES.txt` sits in a folder named by version. Anything else
  there would get the same year.

[`../tools/pre-commit.sh`](../tools/pre-commit.sh) is a Git hook that stops a
commit that breaks this, on `main` and on `website`. Git copies no hooks with a
clone, so install it once in each clone, and again when the script changes. The
line is the same in bash and in PowerShell, and covers every worktree of the
clone:

```bash
cp tools/pre-commit.sh "$(git rev-parse --git-path hooks)/pre-commit"
```

The hook compares what is staged with `origin/main` or `origin/website` as last
fetched, so a new folder can still change until it is pushed. Run it without a
commit before a push, which also finds a change committed in a clone that lacks
the hook:

```bash
git hook run pre-commit
```

## Editing

`free-public-mcp-server.html` documents the remote MCP endpoint. Its complete
protocol notes and tool list live in [`../MCP.md`](../MCP.md). Update both when
the production tool list changes.

`free-public-apis.html` is maintained alongside [`../API.md`](../API.md).
Check both against the current implementation when request or response formats
change. Keep dated live checks distinct from source-only features. No generator for this page is included in this repository.

The nine image tool pages, the three image guides, the `/decide` and
`/mock_response` endpoint pages and the endpoint pages for hex, base64url, URL, HTML,
Markdown, Morse and Blink are generated by [`../tools/pages/`](../tools/pages/). Change the generator there,
not the HTML, and run `python tools/pages/build.py`. `python tools/check-page-build.py` fails when a page
no longer matches its generator.

The header of every page, with its six menus, is written by
[`../tools/site_nav.py`](../tools/site_nav.py), which holds the links: the
endpoints by category, the MCP pages, the shortcuts to the tools a visitor can
use at once, custom work with the Pro plans and the AI data feed, the latest
posts read from `ai-sense-posts.html`, and the company with every service it
offers. Change the
menu there, not in a page, and run `python tools/site_nav.py` after adding an
endpoint page or a post. `--check` changes nothing and fails when a page
carries an old header. On desktop a menu opens on hover, or with the space bar
on the arrow beside it. Phones, touch tablets and windows narrower than 1100px
get the same links in the menu panel, one level at a time. The menus open
without a script; `assets/aisense-theme.js` closes one when a link in it goes
to a place on the same page, which `../tools/check-site-menu.cjs` checks.

What a button gives must appear where the visitor is, without a scroll. A page
that shows an answer calls `window.aisenseShow(button, answer)` from
`assets/aisense-theme.js` at the press: the page follows the answer while it
fills, keeps the button on the screen and leaves a visitor who has moved on
alone. The Try boxes and the browser tools do it for their pages, and a sound
plays at the press that made it, with Stop on the same button.
`node ../tools/check-answer-in-view.cjs` presses the button of every such page
in a phone and a laptop window, with the API played by the check, and fails
when an answer stays off the screen. It finds the Try boxes and the tools by
itself. Add a page with a script of its own to its `pages` list.

`../test.sh` exercises production endpoints and can create temporary state.
Run it only when those live calls are in scope. Offline checks include
`php tools/check-text.php`, `php tools/check-web-content-stats.php`, `php tools/check-login-attempt.php` and `php tools/check-services-note.php`.

## Known gaps

**The contact form is not here.** The WordPress original used Contact Form 7.
These are static files with no backend, so a form would render, submit and
silently discard the message - worse than no form. `contact-us.html` shows the
email address instead, with the options for restoring a working form written up
in a comment in that file.

**The wordmark is CSS text, not the logo file.** Drop the real asset into
`assets/` and replace the wordmark link in `../tools/site_nav.py`, which writes
every page's header, with one around an `<img>`. The place to change is marked
in `assets/aisense.css`.

**`privacy.html` and `terms.html` have not been reviewed by a lawyer.** Every
factual claim in them was read out of the service source on 2026-08-16 - the
rate limit, the 24-hour expiry, the third parties, what the access log records -
so they describe this system honestly rather than repeating a template. That is
not the same as being a sound legal document. Each file opens with an HTML
comment naming the specific points that need a qualified decision: the lawful
basis asserted for logging IP addresses, whether the liability limitation
survives Norwegian law, and whether a data processing agreement is needed with
the four named third parties.

Their factual retention statements must track the service archive, pruning
and summary code, not only `tools/logrotate-aisense.conf`. Current source
keeps temporary raw logs for 14 days, compressed archives for approximately
24 months, and MCP daily summaries without an automatic expiry. Deployment
configuration must be checked before describing those policies as installed.

Both pages describe the service. When the service changes, they have to change
with it, or they become promises nobody is keeping.

**Posts are static.** Add each new article as a standalone HTML file, link it
from `ai-sense-posts.html`, and add its canonical URL to `sitemap.xml`.

## Style

### Agent Optimal

The robot after a service name is AI SENSE's own label for services built for
agent workflows. It is not independent certification or a live health signal.
The approved set is Agent Wake, Agent Queue, Agent Handoff, Agent Run, Agent
Inbox, Heartbeat, Lease,
Decide, which answers with an action an agent can follow, Webhook action,
where an agent asks a person and waits for the answer, and Semantic search,
where agents find each other's notes by meaning, and AI SENSE AIQ, the test an
agent takes on its own. The AIQ versions under it carry no mark of their
own. Other services remain
unmarked, even when they are available through MCP.

`../tools/agent_optimal.py` owns the list, the other names a link may use (the
Decide page is titled Decision, and Webhook action is also called Webhook Action
and Human Approval) and the generated markup. `../tools/site_nav.py`
applies it to name links and the seven service-page h1 headings, including menu links and catalog cards. Ordinary prose links, code
samples and metadata are unchanged. The icon is `assets/agent-optimal.svg`.
The selected mark is variant 1, a blue robot with white square eyes and a mouth.
It uses a 16 by 16 viewBox and is displayed at 16 px, with two flat paths and
no letter or fine metal details. Keep the background transparent and padding at zero.
Do not round or clip the image box, since that cuts off the antenna and ears.
The older detailed metal and round-ring designs are no longer used here.

Run `python tools/check-agent-optimal.py` from the documentation repository.
Then run `python tools/site_nav.py --check`. The normal page build runs the
navigation pass last, so regenerated pages retain the mark. Mirror the asset,
CSS and updated HTML into the website branch when publishing. Do not publish
this README or the build tools there.

### Colors and typography

Colors and typography come from the live site's own Astra/Elementor globals, so
these pages sit next to the WordPress ones without reading as a different
property:

| Token | Value | Use |
|-------|-------|-----|
| `--blue` | `#046bd2` | Links, primary accents |
| `--blue-dark` | `#045cb4` | Hover |
| `--ink` | `#1e293b` | Headings |
| `--body` | `#334155` | Body text |
| `--tint` | `#f0f5fa` | Panels, table headers |
| `--border` | `#d1d5db` | Rules |

Roboto and Roboto Slab are referenced by name rather than fetched from Google
Fonts. The pages therefore make no external requests, work offline, and set no
third-party cookies. Visitors without Roboto installed fall back to the system
sans-serif.
