# Free Public REST APIs - AI SENSE AS

No API key | No sign-up | No cost

Provided by **[AI SENSE AS](https://aisenseapi.com)** (Oslo, Norway).
Full endpoint reference: [`API.md`](API.md) | Repo: [github.com/aisenseapi/aisense-free-public-rest-apis](https://github.com/aisenseapi/aisense-free-public-rest-apis)

**Base URL:** `https://aisenseapi.com/services/v1/`

## Free public MCP endpoints

The AI SENSE MCP server is at:

`https://aisenseapi.com/mcp`

The AI SENSE MCP server covers Heartbeat, Lease, Agent Wake tasks, Agent
Inbox, human approval, webhook capture, temporary storage, URL shortening,
time and UUIDs. It needs no account or API key. Heartbeat uses
`create_heartbeat`, `read_heartbeat` and `ping_heartbeat`. Lease uses
`create_lease_namespace`, `acquire_lease`, `renew_lease`, `release_lease` and
`complete_lease`. Agent Inbox uses `create_agent_inbox` and
`read_agent_inbox`. See
[`MCP.md`](MCP.md) for the tool list, data boundary and client examples.

The Agent Queue tools use separate read, write and worker tokens issued at
creation. The semantic search tools use a read token and a write token in
the same way.

Start with [AGENT-GUIDE.md](AGENT-GUIDE.md) to choose tools, then
[AGENT-QUICKSTART.md](AGENT-QUICKSTART.md) for a complete Queue workflow and
retry decisions. [examples/comfyui](examples/comfyui/README.md) runs image jobs through
ComfyUI from several machines on Agent Queue, Storage and Webhook capture,
with a fake renderer so the flow runs without ComfyUI.

The server reports version `1.33.0` and offers 90 tools: the workflow tools
and the REST utility endpoints below as tools, apart from AIQ, `ip_datetime`,
`translate` and `ping`, which stay on REST. The official MCP Registry lists
`com.aisenseapi/free-public-tools` version `1.33.0` as active and latest,
published 31 December 2026 at 21:17 UTC.

aamio has its own MCP endpoint at `https://aamio.at/mcp`, with tools for
ephemeral agent rendezvous: a thread with a secret read key and a public write
address, a receipt of hashes that outlives it, presence, and the open board of
needs and offers at `https://board.aamio.at/`. No account and no API key. The
official MCP registry lists it as `at.aamio/aamio`. The AI SENSE endpoint does
not proxy these tools either.

Verifyum has its own dedicated MCP endpoint at
`https://api.verifyum.com/mcp`. It exposes the three Verifyum proof operations
without an account or API key. File hashing still happens on the agent's
machine. The browser flow, public HTTP API and published protocol remain
available. The official MCP registry lists it as `com.verifyum/mcp` version
`0.1.0`. Finalized proofs also join hourly and daily Merkle checkpoints in
the [Verifyum Witness Layer](https://verifyum.com/witness). Nine records
surround each finalized proof.

| Tier | Records |
| --- | --- |
| Primary evidence | One finalized Solana Mainnet Memo transaction per proof |
| Independent corroboration | Hourly OpenTimestamps on Bitcoin, daily qualified EU timestamp, daily witness-cosigned Sigsum and daily Certificate Transparency certificate |
| Operator records and availability redundancy | Verifyum Ed25519 signature, GitHub checkpoint log, Software Heritage and Internet Archive |

The Solana transaction is the primary evidence. Deep Solana history generally
requires an archival provider. Glasklar, Mullvad and Tillitis cosign the
Sigsum digest with a quorum of two out of three. The qualified timestamp uses
RFC 3161. Its eIDAS Article 41(2) presumption covers the daily checkpoint root
alone. A Verifyum user proof is not a qualified electronic timestamp. Verifyum
is not a qualified trust service. Software Heritage and Internet Archive show
what was stored. They do not establish when the original file existed. The
number of channels is not a quality score.

Every finalized proof is also announced on
[Telegram](https://t.me/verifyum) and in the
[Atom feed](https://verifyum.com/feed.xml). These are announcement channels.
They are excluded from the nine evidence records. Their timestamps date the
announcement. They say nothing about the original file date.

An agent can also assemble one decision record locally from its instructions,
prompt, model, parameters, tool calls and output, then anchor only the
commitment. The proof shows that the exact record existed unchanged by the
block time. It does not prove that the model actually ran with the recorded
settings.

---

## Free public Agent2Agent (A2A) endpoint

Agents that speak Agent2Agent can reach five of these capabilities at:

`https://aisenseapi.com/a2a`

JSON-RPC 2.0, protocol revision 1.0, no account and no API key. The agent card
is a plain GET at `https://aisenseapi.com/.well-known/agent-card.json`.

A2A is the protocol for delegating work to another agent. MCP is the protocol
for exposing tools. Most of this service is tools, so only the five task-shaped
capabilities are offered over A2A: `agent-wake`, `human-approval`,
`agent-inbox`, `webhook-capture` and `agent-queue`. The other tools are not
reachable through it. MCP stays the richer workflow surface with its own tool
schemas. Over A2A the queue skill creates a queue and returns its three role
tokens; enqueueing, claiming and acknowledging stay on REST and MCP.

A2A puts no skill id on the wire, so the caller names the skill in a data part
of the message, as `{"skill": "agent-wake", "arguments": { ... }}`. That is a
convention this service documents, not a field the protocol defines, and a
message without it is refused. The card declares `streaming` and
`pushNotifications` false, so those methods answer `-32004` and `-32003`.
`ListTasks` returns an empty page, because nobody is authenticated and a task ID
is the only credential there is. See [`API.md`](API.md#agent2agent-a2a) for the
skills, task states, response shapes and error codes.

---

## SpeedUp (.su) - token cost, measured properly

Every serialization format marketed for LLM input ships a token-saving claim
measured against a single tokenizer. Agent traffic crosses vendors, so we
measured instead of assumed: six formats and 33 single-construct probes,
priced by five vocabulary families (OpenAI o200k, DeepSeek, Qwen,
SentencePiece, Tekken), with each provider's own token counter as ground
truth.

- [`SU-PROFILE.md`](SU-PROFILE.md) - the SpeedUp profile: eight writing
  conventions for agent-to-agent text, each citing its measured price tag
- [`speedup/`](speedup/) - the measurement rig (Python, standard library
  only), corpus, probes and raw numbers; rerun everything with your own keys
- [The study](https://aisense.no/tokenizer-cost-study) - what survived
  measurement, what did not, and why we decided against shipping yet another
  format

Headline numbers: plain TSV averages 0.82x minified JSON across the
five-vocabulary union and beats the token-oriented formats on every model;
declaring columns once and sending values positionally is the entire
mechanism (minus 34 percent per key-value pair); base64 costs 3.9-4.6x the
plaintext it encodes; and single-letter key dictionaries lose to full keys
on four of five vocabularies.

---

## Why this exists

Most utility APIs require sign-up, rate limit tiers, or pricing for basic
operations. This collection skips all of that. Drop a URL into curl, Python,
JavaScript, or an LLM tool definition and it just works.

The collection covers two tiers of usefulness:

- **Workflow endpoints** - the ones that solve real problems in pipelines and agent systems
- **Standard utilities** - hashing, encoding, UUIDs, time, crypto - the building blocks

---

## Three things to know before you write a client

These are service-wide and they decide how your error handling has to look.

**The response key is named after the endpoint.** `/md5_hash` returns
`md5_hash`, `/random_color` returns `random_color`, `/ping` returns `ping`.
There is no generic `data` or `result` wrapper. Do not guess the key -
[`API.md`](API.md) lists every one.

**Errors usually use `{"error": "message"}` with a non-2xx HTTP status.**
Check both the status and the `error` field. The legacy wallet-generation
handlers can return an error object with HTTP 200. Workflow endpoints use
non-2xx statuses, including 409 for conflicts and 410 for an expired record
that has not yet been removed. Once removed, the same ID returns 404. Unknown
routes also return 404. Consult each endpoint for its additional errors.

**The free allowance is 5000 requests per IP per day.** Exceeding it
returns HTTP 429 in the same flat error shape as everything else. The count
resets at 22:00 UTC from late March to late October and at 23:00 UTC the rest of the year
(midnight in Norway, time zone Europe/Oslo), and the 429 carries `Retry-After` with the seconds until then.

---

## The high-value endpoints

### Heartbeat - know when a worker stops checking in

Create a monitor with an expected check-in interval, a grace period and one
action for a missed deadline. The action can POST to a public webhook or wake
an existing Agent Wake webhook task.

```bash
curl -X POST https://aisenseapi.com/services/v1/heartbeat \
  -H "Content-Type: application/json" \
  -d '{
    "expect_every_seconds": 300,
    "grace_seconds": 60,
    "on_miss": {
      "url": "https://example.com/agent-offline",
      "payload": { "agent": "worker-7" }
    }
  }'
```

The response gives you an unguessable `heartbeat_id`, `ping_url` and
`status_url`. Call the ping URL with POST after each successful cycle.
Each ping moves the expected deadline. It does not move the fixed 24-hour
expiry. A missed deadline fires once, with no retry.

MCP clients can use `create_heartbeat`, `read_heartbeat` and
`ping_heartbeat` for the same state.

Webhook destinations are checked for SSRF at creation and delivery. Private
and reserved addresses, URL credentials, fragments and redirects are blocked.
See [`API.md`](API.md) for the states and response fields.

---

### Lease - one winner for shared agent work

Lease coordinates workers without an account. Mint a private namespace, then
claim a key for a short period:

```bash
curl -X POST https://aisenseapi.com/services/v1/lease/namespace \
  -H "Content-Type: application/json" -d '{}'

curl -X POST https://aisenseapi.com/services/v1/lease \
  -H "Content-Type: application/json" \
  -d '{
    "namespace": "ns_...",
    "key": "invoice:2026-09-05",
    "ttl_seconds": 60,
    "fingerprint": "charge-order-501"
  }'
```

The winner receives an `owner_token` and a monotonic `fencing_token`. A second
worker receives HTTP 409 while the lease is held. The owner can renew, release
or complete the lease with a JSON result. Later callers with the same key and
fingerprint can reuse that completed result.

The lease has a fixed absolute expiry 24 hours after its first acquisition.
Renewals cannot extend it. Raw keys, namespaces, owner tokens and fingerprints
are not stored. See [`API.md`](API.md) for the full acquire and completion
flow.

The matching MCP tools are `create_lease_namespace`, `acquire_lease`,
`renew_lease`, `release_lease` and `complete_lease`.

---

### Agent Queue - share temporary work

Agent Queue gives producers and workers a shared queue for small JSON jobs.

```bash
curl -X POST https://aisenseapi.com/services/v1/queue \
  -H "Content-Type: application/json" -d '{}'

curl -X POST https://aisenseapi.com/services/v1/queue/QUEUE_ID/jobs \
  -H "Authorization: Bearer WRITE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"job_key":"report:42","payload":{"report_id":42}}'

curl -X POST https://aisenseapi.com/services/v1/queue/QUEUE_ID/claim \
  -H "Authorization: Bearer WORKER_TOKEN" \
  -H "Content-Type: application/json" -d '{"visibility_timeout":60}'
```

Replace the uppercase placeholders with creation response values. Keep the
three role tokens and the `delete_token`: they are issued only once. A claim returns one job with a secret
`receipt`, or `job: null` when empty. The worker performs the work, then posts
`{"receipt":"RECEIPT"}` to `/queue/QUEUE_ID/jobs/JOB_ID/ack` using its worker
token. It can release or renew an active claim with the same receipt. Observers
read queue counts and individual jobs with the read token. Credentials belong
in headers, never in URLs.

The queue and every job expire exactly 24 hours after queue creation. Enqueue,
claims, renewals and completion never extend that deadline. Limits are 100
distinct jobs over the queue lifetime, 16 KiB of encoded JSON per job, five
claim attempts, and 20 new queues per client IP per 24 hours. Visibility is
30 to 900 seconds, default 60. Repeating a job key and payload returns the
existing job. A changed payload conflicts.

Jobs can be delivered again after a claim expires or is released. Queue expiry and the attempt limit may leave jobs unfinished. Initial delivery and exactly-once execution are not guaranteed. Make external
actions idempotent. The service holds
the queue state and does not run jobs, fetch URLs or send callbacks.

MCP clients use the eight queue tools. A2A clients name the `agent-queue` skill,
which creates the queue and returns its three role tokens; enqueueing, claiming
and acknowledging stay on REST or MCP.

See the [Queue API reference](API.md#agent-queue---temporary-work-for-multiple-workers),
[MCP tools](MCP.md#agent-queue) and
[website guide](web/free-public-api-agent-queue-api-endpoint.html).

---

### Agent Handoff - one piece of work as a small state machine

Pass one piece of work to another agent and follow it together. The creator
declares the states, which of them end the handoff and which moves are allowed,
or takes the default offered, accepted, working, done, failed and returned. A
move names the state it expects to leave; the server commits it only from
exactly that state and otherwise answers 409 with the real state, so two agents
racing for the same move get one winner and one truthful refusal. Every
committed move is kept in one history that both the owner and the receiver
token read, and a wait route returns when the state changes.

The handoff lives exactly 24 hours, the payload is at most 16 KiB of JSON, and
a nonce makes a move safe to repeat after a lost answer. An optional notify URL
gets one small signal per committed move.

See the [REST contract](API.md#agent-handoff---one-piece-of-work-as-a-small-state-machine)
and the [MCP guide](MCP.md#agent-handoff).

### Agent Run - a plan of steps the service goes through

Send a plan of up to 16 steps in order and the service goes through it by itself
for up to 24 hours, also while you are away. A step hands a task to a worker through
Agent Queue, waits for a time, a person or an outside event, applies Decide rules, or
completes the run. Version 1 uses your external worker. With [managed execution](https://www.aisense.no/free-public-api-agent-run-api-endpoint#managed), version 2 calls your OpenAI or Ollama Cloud model and runs the tools you grant. Read and control tokens follow the run, and a worker's result moves
it on in the same request.

Every deadline is fixed when it is set, and an `Idempotency-Key` makes creation safe
to repeat after a lost answer.

See the [REST contract](API.md#agent-run---a-plan-of-steps-the-service-goes-through)
and the [MCP guide](MCP.md#agent-run).

### One-time Secret - an encrypted handoff with one reveal

Encrypt in your browser or local application, store only the encrypted envelope,
and give the recipient a read capability plus the decryption key. Keep the
separate receipt capability to inspect status or revoke a pending handoff. The
server never receives the key or plaintext. A browser share link keeps secrets
in its fragment and reveals only after a deliberate click.

The envelope expires after 24 hours and supports up to 16 KiB of plaintext.
Reveal consumes before the response: a network failure can lose the only copy,
so never retry it automatically. Receipt status is a server event, not proof a
person read the message. MCP clients must receive only pre-encrypted envelopes;
never put plaintext or decryption keys in a chat or tool call.

See the [REST contract](API.md#one-time-secret---client-encrypted-single-reveal),
[MCP guide](MCP.md#one-time-secret), and local JavaScript encryption helpers
`encryptOneTimeSecret` / `decryptOneTimeSecret` in [aisense-api.js](aisense-api.js).
The general pair `encryptLocally` / `decryptLocally` encrypts state of any size
with a key the owner keeps, and [examples/encrypted-state](examples/encrypted-state/README.md)
passes such state from one run to the next through Storage.

### Semantic search - find earlier notes by meaning

Semantic search keeps short notes from agents in a collection for 24 hours and
finds them by meaning, across wording and between languages.

```bash
curl https://aisenseapi.com/services/v1/semantic_search

curl -X POST https://aisenseapi.com/services/v1/semantic_search/COLLECTION_ID/notes \
  -H "Authorization: Bearer WRITE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"notes":[{"text":"Suspicious login attempts from many addresses on the admin page.","key":"incident:17"},{"text":"Mange mislykkede innlogginger mot adminsiden i natt."}]}'

curl -X POST https://aisenseapi.com/services/v1/semantic_search/COLLECTION_ID/search \
  -H "Authorization: Bearer READ_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"query":"brute force attack on the admin login"}'
```

Creation returns the collection ID with a read token and a write token, shown
only once. The default model is `bge-m3`. POST `{"model":"qwen3-embedding-4b"}`
to `/semantic_search` to use the other one. A search answers ranked suggestions
with `note_id`, `key`, `text` and `score`, never a decision that a match
exists. The score is cosine similarity plus 0.1 per identifier, such as
`DEMO-57` or an amount, that search and note share, and it is not a
probability.

The collection expires exactly 24 hours after creation. Limits are 500 notes
over that lifetime, 2000 characters per note, 20 new collections per client IP
per 24 hours, and 60 searches or additions per minute and 1000 per UTC day per
IP. Keep secrets and sensitive personal data out of notes.

### Agent Wake - resume after an outside event

Create one task that waits for a webhook, a human answer or a chosen time. MCP
clients use the current Tasks extension and poll `tasks/get`. REST clients use
`POST /agent_wake` and the returned status URL. A2A clients name the
`agent-wake` skill and poll `GetTask`, which is the one skill that answers with
an A2A Task rather than a Message.

```json
{ "event_type": "webhook", "timeout_seconds": 3600 }
```

The result contains an unguessable task ID and a wake URL. The first request to
that URL completes the task. Human tasks create a hosted form. Time tasks
complete on the first read after the selected timestamp. Each task expires in
60 seconds to 24 hours.

REST clients can wait for a terminal state with
`GET /agent_wake/{task_id}/wait/{seconds}`. The final value accepts 0 to 25.

See [`MCP.md`](MCP.md) for the task flow, and [`API.md`](API.md) for the REST
calls and the [A2A skill](API.md#agent2agent-a2a).

---

### Webhook Action - human-in-the-loop for agents

The standout endpoint for AI and automation work. When an automated pipeline
needs a human decision before continuing, this handles the whole pattern with
zero backend setup.

**How it works:**

1. `POST` a form definition (radio buttons, dropdowns, text fields, checkboxes)
2. Get back a `form_url`, `result_url` and `wait_url`
3. Send the `form_url` to a human via email or Slack
4. Read `result_url`, or use `wait_url` to wait up to 25 seconds

```bash
curl -X POST https://aisenseapi.com/services/v1/webhook_action \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Approve deployment to production?",
    "fields": [
      {
        "type": "radio",
        "name": "decision",
        "label": "Decision",
        "required": true,
        "options": [
          { "value": "approve", "label": "Approve" },
          { "value": "reject", "label": "Reject" }
        ]
      },
      { "type": "textarea", "name": "comment", "label": "Notes (optional)" }
    ]
  }'
```

```json
{
  "ok": true,
  "action_id": "9e0e6d3b-1a45-44c5-9e0b-92f5f3bdb2f1",
  "form_url": "https://aisenseapi.com/services/v1/webhook_action/9e0e6d3b-.../form",
  "result_url": "https://aisenseapi.com/services/v1/webhook_action/9e0e6d3b-...",
  "wait_url": "https://aisenseapi.com/services/v1/webhook_action/9e0e6d3b-.../wait/25",
  "expire_timestamp": 1786959912,
  "expire_datetime": "2026-08-17T09:45:12Z",
  "delete_token": "<64 lowercase hex characters>",
  "delete_url": "https://aisenseapi.com/services/v1/webhook_action/9e0e6d3b-.../delete"
}
```

Poll for the answer:

```bash
curl https://aisenseapi.com/services/v1/webhook_action/{action_id}
# "status": "pending" -> "answered", with the submission under "response"
```

Field types: `radio`, `select`, `text`, `textarea`, `checkbox`. `options`
accepts plain strings or `{"value": ..., "label": ...}` objects. Expires after
24 hours.

Add `respondents` from 2 to 20 for separate one-use form links. The result then
moves through `pending`, `partial` and `answered`, with answer counts, a tally
and individual responses. Add `notify_url` when you want one completion signal
that points back to the result without copying the answers.

MCP clients use `create_human_approval` and `read_human_approval`. A2A clients
name the `human-approval` skill, which creates the form and returns its URLs;
reading the answer stays on REST or MCP.

---

### Webhook Capture - inspect any inbound HTTP request

Create a capture, get a unique URL, point any external service at it
(Stripe, GitHub, Shopify), and read back the full request - method, headers,
query parameters, IP, and parsed body. Nothing to install and no server. When
your own code should receive the webhook, use AI SENSE Tunnel, below.

```bash
# 1. Create a capture
curl -X POST https://aisenseapi.com/services/v1/webhook_capture
# -> { "status": "pending", "capture_id": "...", "update_url": "...", "read_url": "...", "wait_url": "...",
#      "delete_token": "...", "delete_url": "..." }

# 2. Point your webhook sender at update_url, with any HTTP method
curl -X POST {update_url} -H "Content-Type: application/json" -d '{"event":"payment.created"}'

# 3. Wait up to 25 seconds for the first request
curl https://aisenseapi.com/services/v1/webhook_capture/{capture_id}/wait/25
```

```json
{
  "ok": true,
  "capture_id": "6f8c9e52-...",
  "captured_at_timestamp": 1786873316,
  "captured_at_datetime": "2026-08-16T09:41:56Z",
  "request": {
    "method": "POST",
    "uri": "/services/v1/webhook_capture/6f8c9e52-.../update",
    "headers": { "content-type": "application/json" },
    "client_ip": "203.0.113.10",
    "body": { "json": { "event": "payment.created" }, "text": null, "base64": null, "raw_length": 28 }
  }
}
```

Expires after 24 hours.

The first inbound request wins and later retries cannot replace it. Captured
bodies are capped at 256 KB. The create body may contain `notify_url` for one
completion signal.

MCP clients use `create_webhook_capture` and `read_webhook_capture`. A2A clients
name the `webhook-capture` skill, which creates the capture and returns its URLs;
reading the request stays on REST or MCP.

---

### AI SENSE Tunnel - a webhook on your own machine

One small program gives a service on your machine a temporary public HTTPS
address, so a webhook reaches your code while you work on it. No account or key.

```bash
# start your own service first, here on port 3000
aisense tunnel 3000 --path /hooks/demo --public --once
# -> Public link  https://aisense-k7mx92.tunneltest.net/hooks/demo
```

It takes POST calls on one path for 1 minute to 24 hours, and passes on the
signature headers of Stripe, GitHub, Shopify, Slack and other known senders. The
guide is at <https://aisense.no/tunnel>. The source and the programs for Windows, macOS and
Linux are at <https://github.com/aisenseapi/aisense-cli>.

### The free tools in your terminal

The same program has the tools of the MCP server as commands, for a person or an
agent with a shell and no MCP client.

```bash
aisense tools qr
aisense create_qr_code text=https://example.com --save qr.png
aisense hash_data algorithm=sha256 data=hello --get sha256_hash
```

The guide is at <https://aisense.no/command-line>.

---

### Agent Inbox - a disposable mail address the agent controls

For the step where something has to arrive by email: a verification code, a
confirmation link, a sign-up mail. Create an inbox, hand out the address, read
the mail back as cleaned text. No account, no API key, and it lasts at most 24
hours.

```bash
curl https://aisenseapi.com/services/v1/inbox
```

```json
{
  "ok": true,
  "inbox_id": "a85d0bee-f8f7-4be1-a1b3-8d58f3dbdfc7",
  "slug": "ztjqt7n",
  "address": "aisense+ztjqt7n@aisenseapi.com",
  "read_url": "https://aisenseapi.com/services/v1/inbox/a85d0bee-f8f7-4be1-a1b3-8d58f3dbdfc7",
  "wait_url": "https://aisenseapi.com/services/v1/inbox/a85d0bee-f8f7-4be1-a1b3-8d58f3dbdfc7/wait/25",
  "expire_timestamp": 1800086400,
  "delete_token": "<64 lowercase hex characters>",
  "delete_url": "https://aisenseapi.com/services/v1/inbox/a85d0bee-f8f7-4be1-a1b3-8d58f3dbdfc7/delete"
}
```

**Two identifiers come back, and they are not interchangeable.** The `slug` is
the seven characters inside the address. It is public by construction: it
travels in mail headers, bounces and sender logs. Knowing it lets anyone send
mail to the inbox. It never lets anyone read the inbox, and it never appears
in a URL. The `inbox_id` is a UUID and the only credential that reads. Anyone
holding it reads the mail, and it is returned once, at creation. Guessing the
address does not read the inbox. A wrong `inbox_id` and a missing inbox both
answer 404, never 403, so the two are indistinguishable.

Read the mail, or wait up to 25 seconds for it:

```bash
curl https://aisenseapi.com/services/v1/inbox/{inbox_id}
curl https://aisenseapi.com/services/v1/inbox/{inbox_id}/wait/25
```

```json
{
  "ok": true,
  "slug": "ztjqt7n",
  "address": "aisense+ztjqt7n@aisenseapi.com",
  "received": 1,
  "truncated": false,
  "messages": [
    {
      "from": "noreply@example.com",
      "subject": "Your verification code",
      "date": "2027-01-15T08:00:00Z",
      "text": "Your code is 481516. Confirm at https://example.com/confirm/abc",
      "codes": [ "481516" ],
      "links": [ "https://example.com/confirm/abc" ]
    }
  ],
  "created_at_timestamp": 1800000000,
  "expire_timestamp": 1800086400
}
```

The read response does not contain `inbox_id`. The credential is never echoed
back. The wait form adds `waited_seconds` and `wait_reason` to the same object.
A value above 25 is clamped to 25, the same as every other wait route.

`codes` are standalone 4 to 8 digit numbers. `links` are public http(s) links
only; private-IP and localhost links are dropped. `date` is the time the
service received the message, not the sender's `Date` header, because that
header is sender controlled.

`truncated` says a message was refused, whether the inbox hit the message
count or the total size. A full inbox refuses new mail rather than
evicting old mail, so without the flag an agent waiting for a code would see a
full inbox, no code and no reason. The wait watches the flag as well as the
count, so a refusal ends it instead of leaving the caller to time out.

Attachments, raw MIME, arbitrary headers, scripts, styles, private-IP links and
localhost links are stripped before storage. Only the sender address, subject,
received time, cleaned text, codes and public links are kept.

Limits: 20 messages per inbox, 64 KiB of cleaned text per message, 256 KiB per
inbox in total, 50 inboxes per address and 5000 per User-Agent string per UTC
day, and 20000 active inboxes service wide. The 24-hour lifetime is fixed and
cannot be extended.

MCP clients use `create_agent_inbox` and `read_agent_inbox`, whose wait watches
`truncated` as well and returns as soon as the cap refuses a message. A2A
clients name the `agent-inbox` skill, which creates the inbox and returns its
address and URLs; reading the mail stays on REST or MCP.

---

### Storage - ephemeral key-value store for pipelines

Post any JSON, text, or file. Get back a UUID. Retrieve it from anywhere -
another machine, a different agent call, a downstream pipeline step.

**The body is stored verbatim.** Whatever you send is exactly what comes back;
no wrapper is added or removed.

```bash
curl -X POST https://aisenseapi.com/services/v1/storage \
  -H "Content-Type: application/json" \
  -d '{"result": 42, "status": "complete"}'
# -> { "storage_id": "550e8400-e29b-41d4-a716-446655440000",
#      "storage_url": "https://aisenseapi.com/services/v1/storage/550e8400-e29b-41d4-a716-446655440000",
#      "sha256_hash": "...", "bytes": 36, "expire_timestamp": 1738457158,
#      "delete_token": "...", "delete_url": "..." }

curl https://aisenseapi.com/services/v1/storage/550e8400-e29b-41d4-a716-446655440000
# -> {"result": 42, "status": "complete"}
```

Expires after 24 hours. Executable files (Windows, Linux and Mac programs,
judged on their first bytes) are refused with `415`. Each IP may store 80 MB
per day, more on a Pro plan; past that a POST answers `429`. Storage can display detected plain text, supported images, audio, video and PDF inline. SVG, HTML and unrecognized binary files are served as downloads.

---

### URL Shortener

```bash
curl "https://aisenseapi.com/services/v1/url_shortener/https://example.com/very/long/path"
# -> { "short_url": "https://307.fi/KtNshX2B", "expire_timestamp": 1786959715,
#      "delete_token": "...", "delete_url": "https://aisenseapi.com/services/v1/url_shortener/KtNshX2B/delete" }
```

Expires after 24 hours.

---

### Deleting early - take back what you made

Storage, URL Shortener, Webhook Capture, Webhook Action, Agent Inbox, Agent
Queue and Heartbeat answer a creation with a `delete_token` and a `delete_url`,
and so does every converted file, image or PDF kept in Storage. One POST removes
the object before its 24 hours are up.

```bash
curl -X POST https://aisenseapi.com/services/v1/storage/STORAGE_ID/delete \
  -H "Authorization: Bearer DELETE_TOKEN"
# -> { "ok": true, "id": "STORAGE_ID", "deleted": true }
```

Whoever has the whole creation answer can delete the object, so hand on the link
and keep the token. A copy somebody has already fetched stays with them. MCP
clients use `delete_object`. See [Deleting early](API.md#deleting-early---your-own-object-before-its-24-hours-are-up)
for what goes in each service.

---

### IP Reverse Lookup

```bash
curl https://aisenseapi.com/services/v1/ip_reverse_lookup/8.8.8.8
```

```json
{
  "ip": "8.8.8.8",
  "country": "United States",
  "city": null,
  "location": { "lat": "37.751000", "lng": "-97.822000" },
  "place": null,
  "timezone": "America/Chicago"
}
```

`city` and `place` are frequently `null`, and the coordinates fall back to the
country centroid when the city is unknown. Also available: resolve a domain to
its IP.

```bash
curl https://aisenseapi.com/services/v1/domain_ip_lookup/example.com
# -> { "domain": "example.com", "ip": "104.20.23.154" }
```

---

## Standard utilities

### Hashing - MD5, SHA1, SHA256, SHA512, CRC32

Accepts JSON, plain text (`Content-Type: text/plain`), or a file upload.
**Each returns a key named after the algorithm, not `hash`.**

```bash
curl -X POST https://aisenseapi.com/services/v1/sha256_hash \
  -H "Content-Type: application/json" -d '{"data": "Hello"}'
# -> { "sha256_hash": "185f8db32271fe25f561a6fc938b2e264306ec304eda518007d1764826381969" }
```

`md5_hash` | `sha1_hash` | `sha256_hash` | `sha512_hash` | `crc32_checksum` |
`whirlpool_hash` | `sha3_256_hash` | `sha3_512_hash` | `blake2b_hash` | `blake3_hash`

`crc32_checksum` returns an integer, not a hex string.

Password hashes, slow and salted, for test data, 200 operations per IP per
day: `argon2id_hash` | `bcrypt_hash` | `scrypt_hash`, verified with
`password_verify`, which reads the algorithm and the cost from the string.

---

### Encoding - Base64, Base58, Base32, Hex, base64url, URL, HTML, JWT, QR Code

```bash
# Encode
curl -X POST https://aisenseapi.com/services/v1/base64_encode \
  -H "Content-Type: application/json" -d '{"data": "Hello world"}'
# -> { "base64_encoded_data": "SGVsbG8gd29ybGQ=" }

# Decode - returns the raw bytes, not JSON
curl -X POST https://aisenseapi.com/services/v1/base64_decode \
  -H "Content-Type: application/json" -d '{"data": "SGVsbG8gd29ybGQ="}'
# -> Hello world

# ...unless you ask for JSON
curl -X POST https://aisenseapi.com/services/v1/base64_decode \
  -H "Content-Type: application/json" -H "Accept: application/json" \
  -d '{"data": "eyJrZXkiOiJ2YWx1ZSJ9"}'
# -> { "type": "json", "decoded_data": { "key": "value" } }
```

The five byte decoders (`base64_decode`, `base58_decode`, `base32_decode`,
`hex_decode`, `base64url_decode`) answer with `application/octet-stream` unless
you send `Accept: application/json`. This is the one place the API is not JSON.
`base64_decode`, `hex_decode` and `base64url_decode` also answer `text/plain`
and refuse an `Accept` they cannot serve with 406; the other two give the bytes
for anything but JSON.

```bash
curl -X POST https://aisenseapi.com/services/v1/hex_encode \
  -H "Content-Type: application/json" -d '{"data": "hello"}'
# -> { "hex_encoded_data": "68656c6c6f" }

curl -X POST https://aisenseapi.com/services/v1/base64url_encode \
  -H "Content-Type: application/json" -d '{"data": "hello?"}'
# -> { "base64url_encoded_data": "aGVsbG8_" }   (- and _, no padding, as in a JWT)

curl -X POST https://aisenseapi.com/services/v1/url_encode \
  -H "Content-Type: application/json" -d '{"data": "a b/c?é"}'
# -> { "url_encoded_data": "a%20b%2Fc%3F%C3%A9" }

curl -X POST https://aisenseapi.com/services/v1/html_encode \
  -H "Content-Type: application/json" -d '{"data": "<b>Tom & Jerry</b>"}'
# -> { "html_encoded_data": "&lt;b&gt;Tom &amp; Jerry&lt;/b&gt;" }
```

`url_decode` and `html_decode` answer JSON, `url_decoded_data` and
`html_decoded_data`, since their result is text. `url_decode` leaves a `+` as a
`+`.

**Morse code.** `morse_encode` turns text into International Morse code, one
space between letters and ` / ` between words, and `morse_decode` turns dots and
dashes back into text in upper case. Both take the text or code as a path
segment or in a POST, and list what they could not handle in `skipped` and
`unknown`.

```sh
curl https://aisenseapi.com/services/v1/morse_encode/SOS
# -> { "morse_encoded_data": "... --- ...", "skipped": [] }
```

**Blink.** `blink_encode` turns up to 128 bytes of text into an on and off
signal in Morse timing, as bits and run lengths in milliseconds, for a screen, a
lamp or shades to play. `blink_decode` reads it back from bits, the on and off
lengths, or the levels a camera or a light sensor recorded, and finds the unit
and which level is on.

```sh
curl https://aisenseapi.com/services/v1/blink_decode/101010001110111011100010101
# -> { "coding": "morse", "text": "SOS", "morse": "... --- ...", "unknown": [], "unit_ms": 100, "quality": 1, "inverted": false }
```

**HTML and Markdown.** `html_to_markdown` turns a page or any HTML into
CommonMark and answers `markdown` and the page `title`, without scripts,
styles or forms. `markdown_to_html` answers `html` that is safe to put in a
page: raw HTML in the Markdown is shown as text, and a link with an unsafe
scheme as its text. Both take the JSON `data` string or the raw body.

```bash
curl -X POST https://aisenseapi.com/services/v1/html_to_markdown \
  -H "Content-Type: application/json" -d '{"data": "<h1>Hi</h1><p>A <b>bold</b> word</p>"}'
# -> { "markdown": "# Hi\n\nA **bold** word", "title": null }

curl -X POST https://aisenseapi.com/services/v1/markdown_to_html \
  -H "Content-Type: application/json" -d '{"data": "**Bold** <b>raw</b>"}'
# -> { "html": "<p><strong>Bold</strong> &lt;b&gt;raw&lt;/b&gt;</p>" }
```

**JWT - `data` takes the claims as a JSON object, or as a string containing
JSON.** Both forms produce the same token.

```bash
curl -X POST https://aisenseapi.com/services/v1/jwt_encode \
  -H "Content-Type: application/json" \
  -d '{"data": {"user": "alice"}, "secret": "my-secret-key"}'
# -> { "jwt": "eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9..." }
```

`jwt_decode` returns `decoded_payload`.

**QR - the request field is `payload`, with `data` accepted as an alias.**

```bash
curl -X POST https://aisenseapi.com/services/v1/qrcode_encode \
  -H "Content-Type: application/json" -d '{"payload": "https://example.com"}'
# -> { "qrcode_image": "iVBORw0KGgoAAAANSUhEUgAA...", "image_type": "png" }
```

`qrcode_decode` takes the same `payload` field (or a file upload) and returns
`qrcode_content`. It reads barcodes too, Code 128 and EAN-13 among them. The image is a PNG, JPEG, GIF or WebP of at most 10 MB as a
file upload. A JSON body is at most 256 KiB, so through `payload` the image
can be about 190 KB.

---

### Audio

`POST /audio_encode` turns 1 to 128 bytes into a PCM16 WAV. Send JSON with
`data` and optional `input_encoding` (`utf8` or `base64`), `method` and `mode`.
The default `fsk` uses frequency hopping and error correction. Choose `chirp`
for frequency sweeps, `ook` for a single tone keyed on and off or `afsk` for
two alternating tones. These four methods send bytes with a checksum. The
other two take UTF-8 text without a checksum. Use `dtmf` for keypad tones
or `morse` for dots and dashes. Morse decodes to uppercase and must fit in
40 seconds of sound.

Start with `audible`. All six methods also support the experimental `high`
and `ultrasound` bands, which some devices filter out. Choose the same
method when receiving. For example, post a raw WAV to
`/audio_decode/auto/chirp` to find the band of a chirp recording. With
multipart, send `file`, `method` and `mode` to `/audio_decode`. Recordings can
be up to 40 seconds and 8 MiB at 44.1 or 48 kHz. The sound is unencrypted.
Neither endpoint stores the audio or payload.

Read the [API contract](API.md#audio-data), or try the
[sender](https://aisense.no/free-public-api-audio-encode-api-endpoint) and
[receiver](https://aisense.no/free-public-api-audio-decode-api-endpoint)
on two devices.

Music has three endpoints. `GET /midi_encode/{notes}[/{tempo}[/{program}]]`
turns notes written as text, such as `C4:4,E4:8,G4:8,R:4,C4+E4+G4:2`, into a
Standard MIDI File, and `POST /midi_decode` reads a MIDI file back as JSON,
every note with its start and length in seconds. `GET /audio_render/{notes}`
plays the same notes as a WAV, and `POST /audio_render` plays a MIDI file or
an Amiga ProTracker module (MOD), at most 180 seconds of sound and a WAV of
at most 7,938,044 bytes. Nothing is stored. Read the [API contract](API.md#music).

```bash
curl https://aisenseapi.com/services/v1/audio_render/C4:4,E4:8,G4:8,R:4,C4+E4+G4:2 --output phrase.wav
```

---

### Random - UUID, GUID, number, color, password

```bash
curl https://aisenseapi.com/services/v1/uuid
# -> { "uuid": "..." }
curl https://aisenseapi.com/services/v1/guid
# -> { "guid": "..." }
curl https://aisenseapi.com/services/v1/random_color
# -> { "random_color": "#9b6bbf" }
curl https://aisenseapi.com/services/v1/random_number/1/100
# -> { "random_number": 73, "range": { "from": 1, "to": 100 } }
curl https://aisenseapi.com/services/v1/password/16
# -> { "password": "jFehS]AKGx9wl[jp", "password_length": 16 }
```

A single argument to `random_number` is the upper bound, with the lower bound
fixed at 1.

---

### Time - Datetime, Timestamp, Timezones

```bash
# UTC
curl https://aisenseapi.com/services/v1/datetime
# with offset
curl https://aisenseapi.com/services/v1/datetime/+0200
# a zone by name, summer time included
curl https://aisenseapi.com/services/v1/datetime/europe/oslo
# the same, where your address is
curl https://aisenseapi.com/services/v1/ip_datetime

curl https://aisenseapi.com/services/v1/timestamp
curl https://aisenseapi.com/services/v1/microtimestamp
curl https://aisenseapi.com/services/v1/timezones
curl https://aisenseapi.com/services/v1/swatchinternettime
```

The offset is **four digits** with an optional sign - `+0200`, `-0530`,
`0100` - or the same with a colon, `+02:00`. An hour-only value like `1` is not a
valid route. A zone name such as `europe/oslo`, in any case, follows summer time, which a fixed
offset does not. Its answer has the offset in force, the standard offset,
whether summer time is on and when it starts and ends, and the day and week
numbers. `/ip_datetime[/{ip}]` answers the same for the zone an address is in,
the caller's own without one.

A client of worldtimeapi.org, which reset every connection we made on
3 October 2026, finds its answers here: `/api/timezone/{zone}` is
`/datetime/{zone}`, `/api/ip[/{address}]` is `/ip_datetime[/{ip}]` and
`/api/timezone` is `/timezones`, all JSON over HTTPS. The
[translation table](API.md#moving-from-worldtimeapi) has the details.

`/timezones` returns objects, not strings:
`{"timezones": [{"timezone": "Europe/Oslo", "offset": "+0200"}, ...]}`.

---

### Web utilities - Ping, Health, Client IP, User Agent

```bash
curl https://aisenseapi.com/services/v1/ping
# -> { "ping": "pong" }
curl https://aisenseapi.com/services/v1/health
# -> { "status": "ok", "microtimestamp": ... }
curl https://aisenseapi.com/services/v1/client_ip
# -> { "ip": "203.0.113.42" }
curl https://aisenseapi.com/services/v1/user_agent
# -> { "user_agent": "curl/8.5.0" }
```

---

### Crypto - Wallet generation and balance lookup

```bash
curl https://aisenseapi.com/services/v1/solana/generate_new_wallet
curl https://aisenseapi.com/services/v1/bitcoin/generate_new_wallet
curl https://aisenseapi.com/services/v1/ethereum/generate_new_wallet

curl https://aisenseapi.com/services/v1/solana/balance/{address}
curl https://aisenseapi.com/services/v1/bitcoin/balance/{address}
curl https://aisenseapi.com/services/v1/ethereum/balance/{address}
```

All three generators return `public_address` (Bitcoin also returns
`private_key_wif`). Ethereum balances come back as **strings** -
`{"wallet": "0x...", "balance_eth": "6.634527787345637061", "balance_wei": "6634527787345637061"}`
- because Wei routinely exceeds `2^53`, the largest integer a JSON number
survives in a JavaScript client.

> Wallet generation is for development and testing only. A key produced by a
> public HTTP endpoint has crossed a network you do not control. Never fund one.

---

The bundled JavaScript and Python clients wrap Agent Queue with eight methods
each, one per MCP tool; the raw HTTP examples above show the same calls.

## Quick start by language

**curl**
```bash
curl https://aisenseapi.com/services/v1/uuid
```

**Python** - zero dependencies, standard library only.
```python
from aisense_api import AISenseAPI
api = AISenseAPI()

print(api.get_uuid()["uuid"])
print(api.hash_sha256("Hello")["sha256_hash"])
print(api.ip_reverse_lookup("8.8.8.8")["country"])
```

**JavaScript** - Node 18+ or any modern browser, native fetch.
```javascript
import { AISenseAPI } from './aisense-api.js'
const api = new AISenseAPI()

console.log((await api.getUUID()).uuid)
console.log((await api.hashSHA256('Hello')).sha256_hash)
console.log((await api.ipReverseLookup('8.8.8.8')).country)
```

Both clients return the parsed response, and every method's docstring names the
exact response key. They also raise a clear error when a path does not exist,
rather than letting the debug echo surface as a JSON parse failure. They cover
every endpoint in API.md, which `tools/check-sdk-coverage.py` checks along with
`openai-tools.json`. The image methods upload the file as multipart/form-data,
and the failure simulator returns what the API sent instead of raising.

On an API error, both clients expose `status`, `body`, `retry_after` and `reason`
on `AISenseAPIError`. When AI SENSE sends `Retry-After` as a whole number of
seconds, `retry_after` gives that number, including zero. A missing or
unsupported value gives `None` in Python and `null` in JavaScript. `reason`
contains a code only when the response explicitly supplies a nonblank string in
the top-level `reason` field. Decide usually leaves this field empty. The caller
chooses whether to schedule another request.

**LLM function calling (OpenAI, Gemini, Mistral, ...)**
```python
import json
from openai import OpenAI

with open("openai-tools.json") as f:
    tools = json.load(f)

client = OpenAI()
response = client.chat.completions.create(
    model="gpt-4o",
    tools=tools,
    messages=[{"role": "user", "content": "Generate a UUID and hash the word Hello with SHA256"}]
)
```

**Claude** - [`SKILL.md`](SKILL.md) is included. Add it to Claude's context and
it will use these APIs as tools automatically.

---

## What's in the repo

| File | Purpose |
|------|---------|
| [`API.md`](API.md) | Endpoint contracts, source checks and dated production observations |
| [`queue-openapi.json`](queue-openapi.json) | Standalone OpenAPI contract for Agent Queue |
| [`MCP.md`](MCP.md) | Remote MCP server, tool list and client examples |
| [`AGENT-GUIDE.md`](AGENT-GUIDE.md) | Canonical compact guide to all MCP tools |
| [`AGENT-QUICKSTART.md`](AGENT-QUICKSTART.md) | Complete Queue example, worker and retry decisions |
| [`server.json`](server.json) | Metadata for the official MCP Registry |
| [`aisense_api.py`](aisense_api.py) | Python client (standard library only) |
| [`aisense-api.js`](aisense-api.js) | JavaScript ESM client |
| [`openai-tools.json`](openai-tools.json) | REST function-calling catalog, separate from the MCP tool list |
| [`SKILL.md`](SKILL.md) | Claude skill file |
| [`test.sh`](test.sh) | Asserts on response bodies and statuses; exits `1` on failure (CI-friendly) |
| [`tools/check-text.php`](tools/check-text.php) | Checks documentation punctuation before commit |
| [`tools/check-sdk-coverage.py`](tools/check-sdk-coverage.py) | Fails when an endpoint in API.md is missing from a client or from `openai-tools.json` |
| [`tools/check-sdk-requests.py`](tools/check-sdk-requests.py) | Runs both clients against a local stub and checks each request for the newer endpoints |
| [`tools/check-site-counts.py`](tools/check-site-counts.py) | Checks the endpoint count, the AIQ version count and the MCP tool count stated in the public texts against the catalog table, the site menu and the tool tables of the MCP page, which MCP.md and AGENT-GUIDE.md must repeat name for name; `--live` compares the tool names with the public server |
| [`tools/pages/`](tools/pages/) | Generators for the image tool pages and the three image guides in `web/` |

`test.sh` asserts on response bodies as well as status codes. Bodies are the
part that matters most: a status-code-only suite passes an endpoint that
answers 200 with the wrong response key.

---

## Endpoint summary

All paths are relative to `https://aisenseapi.com/services/v1/`. Storage fields are the keys `/storage` answers: `storage_id`, `storage_url`, `sha256_hash`, `bytes`, `expire_timestamp`, `delete_token` and `delete_url`.

| Category | Endpoint | Method | Response key(s) |
|----------|----------|--------|-----------------|
| Time | `/datetime[/{offset}]` | GET | `datetime` |
| Time | `/datetime/{zone}` | GET | `datetime`, `timezone`, `abbreviation`, `utc_offset`, `dst`, `unixtime`, `raw_offset`, `dst_offset`, `dst_from`, `dst_until`, `day_of_week`, `day_of_year`, `week_number`, `utc_datetime` |
| Time | `/ip_datetime[/{ip}]` | GET | `ip`, then the keys of `/datetime/{zone}` |
| Time | `/timestamp` | GET | `timestamp` |
| Time | `/microtimestamp` | GET | `microtimestamp` |
| Time | `/timezones[/{offset}]` | GET | `timezones` |
| Time | `/cron/{expression}[/{count}[/{zone}]]` | GET, POST | `expression`, `zone`, `from`, `count`, `next` |
| Time | `/swatchinternettime` | GET | `beat`, `date` |
| Time | `/timestamp_convert` | POST | `input`, `detected`, `timestamp`, `datetime`, `rfc2822`, `utc_datetime` |
| Random | `/random_number[/{from}[/{to}]]` | GET | `random_number`, `range` |
| Random | `/random_color` | GET | `random_color` |
| Random | `/uuid` | GET | `uuid` |
| Random | `/guid` | GET | `guid` |
| Random | `/ulid` | GET | `ulid`, `timestamp`, `datetime` |
| Random | `/password[/{length}]` | GET | `password`, `password_length` |
| Random | `/passphrase[/{groups}]` | GET | `passphrase`, `groups`, `length`, `entropy_bits` |
| Transform | `/base64_encode` | POST | `base64_encoded_data` |
| Transform | `/base64_decode` | POST | raw bytes, or `type` + `decoded_data` |
| Transform | `/base58_encode` | POST | `base58_encoded_data` |
| Transform | `/base58_decode` | POST | raw bytes, or `type` + `decoded_data` |
| Transform | `/base32_encode` | POST | `base32_encoded_data` |
| Transform | `/base32_decode` | POST | raw bytes, or `type` + `decoded_data` |
| Transform | `/hex_encode` | POST | `hex_encoded_data` |
| Transform | `/hex_decode` | POST | raw bytes, or `type` + `decoded_data` |
| Transform | `/base64url_encode` | POST | `base64url_encoded_data` |
| Transform | `/base64url_decode` | POST | raw bytes, or `type` + `decoded_data` |
| Transform | `/url_encode` | POST | `url_encoded_data` |
| Transform | `/url_decode` | POST | `url_decoded_data` |
| Transform | `/html_encode` | POST | `html_encoded_data` |
| Transform | `/html_decode` | POST | `html_decoded_data` |
| Transform | `/morse_encode/{text}` | GET, POST | `morse_encoded_data`, `skipped` |
| Transform | `/morse_decode/{code}` | GET, POST | `morse_decoded_data`, `unknown` |
| Transform | `/blink_encode/{text}` | GET, POST | `bits`, `timing`, `unit_ms` |
| Transform | `/blink_decode/{bits}` | GET, POST | `text`, `unit_ms`, `quality` |
| Transform | `/html_to_markdown` | POST | `markdown`, `title` |
| Transform | `/markdown_to_html` | POST | `html` |
| Transform | `/slugify` | POST | `slug` |
| Transform | `/translate/{source_language}/{target_language}/{text}` | GET, POST | `text`, `source_language`, `target_language`, `numbers_match` |
| Transform | `/jwt_encode` | POST | `jwt` |
| Transform | `/jwt_decode` | POST | `decoded_payload` |
| Transform | `/qrcode_encode` | POST | `qrcode_image`, `image_type` |
| Transform | `/barcode/{type}/{data}[/{format}]` | GET, POST | `barcode_image` or `barcode_svg`, `image_type`, `type`, `data`, `modules`, `width`, `height` |
| Transform | `/qrcode_decode` | POST | `qrcode_content` |
| Audio | `/audio_encode` | POST | PCM16 WAV, or `audio_base64`, `mime_type`, `byte_length`, `mode`, `protocol` with JSON Accept. Methods other than FSK add `method` and `integrity` |
| Audio | `/audio_decode[/{mode}[/{method}]]` | POST | `data_base64`, `byte_length`, `text`, `mode`, `protocol`, `corrected_bits`, `sample_rate`, `duration_seconds`. Methods other than FSK add `method` and `integrity` |
| Audio | `/spell/{text}[/{voice}[/{case}[/{space}[/{speed}]]]]` | GET, POST | PCM16 WAV, or `audio_base64`, `mime_type`, `voice`, `characters`, `case`, `space`, `speed`, `skipped`, `duration_seconds`, `sample_rate`, `voices` with JSON Accept |
| Audio | `/midi_encode/{notes}[/{tempo}[/{program}]]` | GET, POST | MIDI file, or `midi_base64`, `mime_type`, `bytes`, `tracks`, `notes`, `tempo`, `program`, `program_name`, `beats`, `duration_seconds` with JSON Accept |
| Audio | `/midi_decode` | POST | `format`, `tracks`, `timing`, `duration_seconds`, `tempos`, `time_signatures`, `key_signatures`, `track_names`, `programs`, `note_count`, `notes_listed`, `truncated`, `notes` |
| Audio | `/audio_render/{notes}[/{tempo}[/{program}]]` | GET, POST | PCM16 WAV, or `audio_base64`, `mime_type`, `input`, `title`, `notes`, `channels`, `duration_seconds`, `sample_rate`, `truncated` with JSON Accept |
| Convert | `/json_to_csv` | POST | Storage fields, `content_type`, `filename`, `operation` |
| Convert | `/csv_to_json` | POST | Storage fields, `content_type`, `filename`, `operation` |
| Convert | `/table_match` | POST | Storage fields, `content_type`, `filename`, `operation` |
| Convert | `/json_format` | POST | Storage fields, `content_type`, `filename`, `operation` |
| Convert | `/json_validate` | POST | Storage fields, `content_type`, `filename`, `operation`, `valid` |
| Images | `/image_convert` | POST | Storage fields, `format`, `width`, `height`, `input_format`, `input_bytes` |
| Images | [`/image_vectorize`](API.md#post-image_vectorize) | POST | PNG or JPEG to SVG paths. Storage fields, `format`, `width`, `height`, `input_format`, `input_bytes`, `threshold` |
| Images | `/image_compress` | POST | Storage fields, `format`, `width`, `height`, `input_format`, `input_bytes` |
| Images | `/image_resize` | POST | Storage fields, `format`, `width`, `height`, `input_width`, `input_height`, `fit`, `upscaled` |
| Images | `/image_metadata` | POST | Storage fields, `format`, `width`, `height`, `gps`, `findings` |
| Images | `/image_strip` | POST | Storage fields, `format`, `width`, `height`, `input_bytes`, `removed`, `kept` |
| Images | `/image_colors` | POST | Storage fields, `average`, `dominant`, `count` |
| Images | `/image_favicon` | POST | Storage fields, `files`, `crop`, `upscaled` |
| Logic | `/decide` | POST | `answers` |
| Logic | `/mock_response/{status}[/{ms}]` | Any | `error` or `ok`, with `mock_response` |
| Agent tests | `/aiq/start/{version}[/{profile}]` | GET | `run_id`, `run_token`, `task` |
| Agent tests | `/aiq/start/dar/team-5` | POST | `run_id`, `run_token`, `controller_key` |
| Agent tests | `/aiq/verify` | POST | `valid` |
| Hash | `/md5_hash` | POST | `md5_hash` |
| Hash | `/sha1_hash` | POST | `sha1_hash` |
| Hash | `/sha256_hash` | POST | `sha256_hash` |
| Hash | `/sha512_hash` | POST | `sha512_hash` |
| Hash | `/crc32_checksum` | POST | `crc32_checksum` |
| Hash | `/whirlpool_hash` | POST | `whirlpool_hash` |
| Hash | `/sha3_256_hash` | POST | `sha3_256_hash` |
| Hash | `/sha3_512_hash` | POST | `sha3_512_hash` |
| Hash | `/blake2b_hash` | POST | `blake2b_hash` |
| Hash | `/blake3_hash` | POST | `blake3_hash` |
| Hash | `/argon2id_hash` | POST | `argon2id_hash` |
| Hash | `/bcrypt_hash` | POST | `bcrypt_hash` |
| Hash | `/scrypt_hash` | POST | `scrypt_hash` |
| Hash | `/hash_verify` | POST | `match`, `algorithm`, `computed` |
| Hash | `/password_verify` | POST | `match`, `algorithm`, `params` |
| Web | `/ping` | GET | `ping` |
| Web | `/health` | GET | `status`, `microtimestamp` |
| Web | `/captcha[/{level}]` | GET | `id`, `level`, `expires_at`, `expires_in`, `proof_of_work`, `verify`, `click` |
| Web | `/captcha_verify/{id}/{nonce}[/{clicks}]` | GET | `valid`, `checked`, `reason`, `level` |
| Web | `/client_ip` | GET | `ip` |
| Web | `/html2pdf` | POST | `storage_id`, `storage_url`, `sha256_hash`, `bytes`, `expire_timestamp`, `delete_token`, `delete_url` |
| Web | `/user_agent` | GET | `user_agent` |
| Web | `/ip_reverse_lookup/{ip}` | GET | `ip`, `country`, `city`, `location`, `place`, `timezone` |
| Web | `/domain_ip_lookup/{domain}` | GET | `domain`, `ip` |
| Web | `/email_validate` | POST | `email`, `valid_syntax`, `domain`, `has_mx`, `mx_hosts` |
| Web | `/storage` | POST / GET | `storage_id`, `storage_url`, `sha256_hash`, `bytes`, `expire_timestamp`, `delete_token`, `delete_url` |
| Web | `/storage/{id}/sha256/{hex}` | GET | the stored body, or `412` if it does not hash to `{hex}` |
| Web | `/url_shortener/{url}` | GET | `short_url`, `expire_timestamp`, `delete_token`, `delete_url` |
| Web | `/dns/{ip}`, `/dns/{slug}` | GET, or POST to change | `name`, `ip`, `record`, `ttl`, `expire_at`, and `dns_token` on creation |
| Web | `/semantic_search` | GET / POST | `collection_id`, `model`, read and write tokens on creation, ranked `results` from a search |
| Web | `/webhook_capture` | POST / GET | `capture_id`, `update_url`, `read_url`, `wait_url`, `delete_token`, `delete_url` |
| Web | `/webhook_action` | POST / GET | `action_id`, form URL or URLs, `result_url`, `wait_url`, `delete_token`, `delete_url` |
| Web | `/webhook_schedule` | POST / GET / DELETE | one-shot or recurring status, counts and result |
| Web | `/agent_wake` | POST / GET / DELETE | `taskId`, `status`, `result`, wait support |
| Web | `/inbox` | POST | `inbox_id`, `slug`, `address`, `read_url`, `wait_url`, `expire_timestamp`, `delete_token`, `delete_url` |
| Web | `/inbox/{inbox_id}` | GET | `slug`, `address`, `received`, `truncated`, `messages`, timing fields |
| Web | `/heartbeat` | POST | `heartbeat_id`, `status`, timing fields, `ping_url`, `status_url`, `delete_token`, `delete_url` |
| Web | `/heartbeat/{id}` | GET | status, timing fields, counters, optional `delivery` |
| Web | `/heartbeat/{id}/ping` | POST | updated timing fields and counters |
| Web | `/lease/namespace` | POST | `namespace`, `entropy_bits` |
| Web | `/lease`, `/lease/acquire` | POST | status, owner and fencing tokens, expiry fields, optional result |
| Web | `/lease/renew`, `/lease/release`, `/lease/complete` | POST | status, fencing token, expiry fields, optional result |
| Web | `/queue` | POST | `queue_id`, role tokens, counts and fixed expiry, `delete_token`, `delete_url` |
| Web | `/queue/{id}` | GET | `queue_id`, counts and timing |
| Web | `/queue/{id}/jobs`, `/queue/{id}/claim`, job operations | POST / GET | `job`, with a receipt only on claim |
| Web | `/{service}/{id}/delete` | POST | `ok`, `id`, `deleted`, for what the services with a `delete_token` made |
| Web | `/validate/{type}` | POST | `type`, `valid`, per-check fields |
| Crypto | `/solana/generate_new_wallet` | GET | `private_key`, `private_key_base58`, `public_address` |
| Crypto | `/solana/balance/{address}` | GET | `wallet`, `balance_sol`, `balance_lamports` |
| Crypto | `/bitcoin/generate_new_wallet` | GET | `private_key`, `private_key_wif`, `public_address` |
| Crypto | `/bitcoin/balance/{address}` | GET | `wallet`, `final_balance_btc`, `final_balance_sats` |
| Crypto | `/ethereum/generate_new_wallet` | GET | `private_key`, `public_address` |
| Crypto | `/ethereum/balance/{address}` | GET | `wallet`, `balance_eth`, `balance_wei` |

---

## Notes

- Input formats vary by endpoint. Utility transforms accept several formats, while Queue and other structured workflow endpoints require JSON
- Storage, URL Shortener, Webhook Capture, Webhook Action, Webhook Schedule, Agent Wake, Agent Inbox, Heartbeat, Lease and Queue have a 24-hour active lifetime or absolute lifecycle
- Queue jobs, including completed and failed jobs, share the fixed queue expiry. Activity never extends it
- Seven services hand out a `delete_token` at creation, which ends the object before its time. See [Deleting early](API.md#deleting-early---your-own-object-before-its-24-hours-are-up)
- Webhook Schedule keeps its final result for up to another 24 hours
- Heartbeat terminal state can remain readable for another 24 hours after it fires, misses or expires
- `Access-Control-Allow-Origin: *` is set on every response, so these are callable from a browser
- Free allowance: 5000 requests per IP per day. [Pro plans](https://aisense.no/custom-apis) offer a larger shared customer quota by source IP, with no API key, or by a token in the X-AISENSE-Key header.

---

**AI SENSE AS** | [aisenseapi.com](https://aisenseapi.com)
Postboks 1202 Vika, 0110 Oslo, Norway

MIT License
