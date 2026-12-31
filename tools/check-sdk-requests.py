"""The requests both SDKs send, checked against a local stub. No network.

python tools/check-sdk-requests.py

Runs the methods for the Convert, Images, Logic and music endpoints, AIQ, PDF, DNS, deleting early,
semantic search, validation and the time, passphrase, slug, hash and email helpers through
aisense_api.py and, when Node.js 18 or later is on the path, aisense-api.js,
against a server on 127.0.0.1. Each request is compared with what API.md
documents: method, path, content type, JSON body or multipart fields and file,
and the bearer token. Error fixtures also exercise both SDKs' HTTP error fields
and the raw response returned by simulate_failure.
"""

import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import NamedTuple, Optional

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import aisense_api  # noqa: E402

# A PNG signature and filler. The stub never decodes it.
IMAGE = bytes.fromhex("89504e470d0a1a0a") + b"synthetic image bytes \x00\xff\r\n end"
RECORDED = []
SECRET_ENVELOPE = {"version": 1, "algorithm": "AES-256-GCM", "nonce": "AAAAAAAAAAAAAAAA", "ciphertext": "AAAAAAAAAAAAAAAAAAAAAAA"}

DECIDE_QUESTIONS = {"urgent": {"type": "noul", "instructions": "Is this urgent?", "criteria": {"true": "Yes.", "false": "No."}}}
JSON_POSTS = [
    ("/audio_encode", {"data": "Hello", "input_encoding": "utf8", "mode": "audible"}),
    ("/audio_encode", {"data": "Hello", "input_encoding": "utf8", "mode": "high"}),
    ("/audio_encode", {"data": "Hello", "input_encoding": "utf8", "mode": "ultrasound"}),
    ("/audio_encode", {"data": "Hi", "input_encoding": "utf8", "mode": "audible", "method": "chirp"}),
    ("/audio_encode", {"data": "AP8=", "input_encoding": "base64", "mode": "high", "method": "ook"}),
    ("/audio_encode", {"data": "HÅP", "input_encoding": "utf8", "mode": "ultrasound", "method": "morse"}),
    ("/audio_encode", {"data": "AP8=", "input_encoding": "base64", "mode": "ultrasound", "method": "afsk"}),
    ("/audio_encode", {"data": "1#D*", "input_encoding": "utf8", "mode": "audible", "method": "dtmf"}),
    ("/timestamp_convert", {"data": "now", "offset": "+0200"}),
    ("/slugify", {"data": "Blåbær på Ås"}),
    ("/translate", {"text": "Where is the station?", "source_language": "en", "target_language": "nb"}),
    ("/hash_verify", {"data": "Hello", "hash": 4157704578, "algorithm": "crc32"}),
    ("/email_validate", {"data": "post@example.com"}),
    ("/validate/iban", {"data": "NO9386011117947"}),
]
# method, path, kind, expected body or fields, file name, token
EXPECTED = [("GET", "/passphrase/5", None, None, None, None)]
EXPECTED += [("POST", path, "json", body, None, None) for path, body in JSON_POSTS]
EXPECTED += [
    ("POST", "/audio_decode", "form", {"mode": "high"}, "image", None),
    ("POST", "/audio_decode", "form", {"mode": "audible"}, "image", None),
    ("POST", "/audio_decode", "form", {"mode": "ultrasound"}, "image", None),
    ("POST", "/audio_decode", "form", {"mode": "auto"}, "image", None),
    ("POST", "/audio_decode", "form", {"mode": "auto", "method": "chirp"}, "image", None),
    ("POST", "/audio_decode", "form", {"mode": "high", "method": "ook"}, "image", None),
    ("POST", "/audio_decode", "form", {"mode": "ultrasound", "method": "morse"}, "image", None),
    ("POST", "/audio_decode", "form", {"mode": "ultrasound", "method": "afsk"}, "image", None),
    ("POST", "/audio_decode", "form", {"mode": "auto", "method": "dtmf"}, "image", None),
    ("POST", "/midi_encode", "json", {"data": "C4:4,E4:8", "tempo": 90, "program": 24}, None, None),
    ("POST", "/midi_encode", "json", {"tracks": [{"notes": [{"note": "A4", "start": 0, "duration": 2}]}]}, None, None),
    ("POST", "/midi_decode", "form", {}, "image", None),
    ("POST", "/audio_render", "json", {"data": "C4:4,E4:8", "tempo": 90, "program": 24}, None, None),
    ("POST", "/audio_render", "form", {}, "image", None),
    ("GET", "/dns/198.51.100.7", None, None, None, None),
    ("GET", "/dns/abcdefg", None, None, None, None),
    ("POST", "/dns/abcdefg/update/198.51.100.8", "json", {}, None, "dns-token-1"),
    ("POST", "/dns/abcdefg/delete", "json", {}, None, "dns-token-1"),
    ("POST", "/storage/123e4567-e89b-12d3-a456-426614174000/delete", "json", {}, None, "e" * 64),
    ("POST", "/url_shortener/Kt-shX_B/delete", "json", {}, None, "f" * 64),
    ("POST", "/secret", "json", SECRET_ENVELOPE, None, None),
    ("POST", "/secret/" + "a" * 32 + "/reveal", "json", {}, None, "b" * 64),
    ("GET", "/secret/" + "a" * 32 + "/receipt", None, None, None, "c" * 64),
    ("POST", "/secret/" + "a" * 32 + "/burn", "json", {}, None, "c" * 64),
    ("POST", "/handoff", "json", {"payload": {"task": "translate"}, "note": "from the planner"}, None, None),
    ("GET", "/handoff/" + "a" * 32, None, None, None, "b" * 64),
    ("GET", "/handoff/" + "a" * 32 + "/wait/5", None, None, None, "b" * 64),
    ("POST", "/handoff/" + "a" * 32 + "/accepted", "json", {"from": "offered", "nonce": "accept-1"}, None, "c" * 64),
    ("POST", "/run", "json", {"version": 1, "ttl_seconds": 600, "steps": [{"id": "done", "type": "complete"}]}, None, None),
    ("GET", "/run/" + "a" * 32, None, None, None, "b" * 64),
    ("GET", "/run/" + "a" * 32 + "/wait/5", None, None, None, "b" * 64),
    ("POST", "/run/" + "a" * 32 + "/steps/work/result", "json", {"receipt": "r" * 64, "result": {"score": 9}}, None, "c" * 64),
    ("POST", "/run/" + "a" * 32 + "/cancel", "json", {}, None, "d" * 64),
    ("POST", "/semantic_search", "json", {"model": "qwen3-embedding-4b"}, None, None),
    ("GET", "/semantic_search/" + "c" * 32, None, None, None, "read-token-1"),
    ("POST", "/semantic_search/" + "c" * 32 + "/notes", "json", {"notes": [{"text": "Refund ORD-4410", "key": "job:4410"}]}, None, "write-token-1"),
    ("POST", "/semantic_search/" + "c" * 32 + "/search", "json", {"query": "refund", "limit": 2}, None, "read-token-1"),
    ("POST", "/semantic_search/" + "c" * 32 + "/notes/" + "d" * 32 + "/delete", "json", {}, None, "write-token-1"),
    ("POST", "/html2pdf", "json", {"html": "<h1>4817</h1>", "options": {"page-size": "A5"}}, None, None),
    ("POST", "/json_to_csv", "json", {"columns": ["id"], "rows": [{"id": "1"}], "delimiter": ";", "spreadsheet_safe": True}, None, None),
    ("POST", "/csv_to_json", "json", {"data": "id\n1\n", "delimiter": "\t"}, None, None),
    ("POST", "/table_match", "json", {"left": [{"id": "1"}], "right": [{"id": "1"}], "keys": [{"left": "id", "right": "id"}]}, None, None),
    ("POST", "/json_format", "json", {"data": "{\"a\":1}", "mode": "compact", "indent": 4}, None, None),
    ("POST", "/json_validate", "json", {"data": "{"}, None, None),
    ("POST", "/image_convert", "form", {"format": "webp", "quality": "80", "lossless": "true"}, "image", None),
    ("POST", "/image_vectorize", "form", {}, "image", None),
    ("POST", "/image_vectorize", "form", {"threshold": "65"}, "image", None),
    ("POST", "/image_compress", "form", {"quality": "70"}, "image", None),
    ("POST", "/image_resize", "form", {"width": "800", "height": "600", "fit": "cover", "upscale": "false"}, "image", None),
    ("POST", "/image_metadata", "form", {}, "photo.png", None),
    ("POST", "/image_strip", "form", {}, "image", None),
    ("POST", "/image_colors", "form", {"count": "6"}, "image", None),
    ("POST", "/image_favicon", "form", {"crop": "trim", "name": "Example site"}, "image", None),
    ("POST", "/decide", "json", {"state": {"amount": 30}, "questions": DECIDE_QUESTIONS, "model": "nimble"}, None, None),
    ("GET", "/aiq", None, None, None, None),
    ("GET", "/aiq/versions", None, None, None, None),
    ("GET", "/aiq/start/ard/pilot-20", None, None, None, None),
    ("GET", "/aiq/start/cen", None, None, None, None),
    ("POST", "/aiq/start/dar/team-5", "json", {"coordinator_key": "K" * 43}, None, None),
    ("POST", "/aiq/start/dar", "json", {"test_string": "AIQ1.x.y", "coordinator_key": "K" * 43}, None, None),
    ("POST", "/aiq/start/emi", "json", {"test_string": "AIQ1.emi.result"}, None, None),
    ("GET", "/aiq/" + "e" * 32, None, None, None, "run-token-1"),
    ("POST", "/aiq/" + "e" * 32 + "/answer", "json", {"task_id": "t1", "attempt_key": "1", "answer": {"answer": 42}}, None, "run-token-1"),
    ("POST", "/aiq/" + "e" * 32 + "/call/get_order", "json", {"task_id": "t2", "order_id": "A-1"}, None, "run-token-1"),
    ("GET", "/aiq/" + "e" * 32 + "/receipt", None, None, None, "run-token-1"),
    ("POST", "/aiq/verify", "json", {"test_string": "AIQ1.x.y"}, None, None),
    ("GET", "/mock_response/503/1500", None, None, None, None),
]
FAILURE = {"status": 503, "retry_after": "2", "mock_response": "503/1500"}


class ErrorCase(NamedTuple):
    path: str
    status: int
    header: Optional[str]
    body: str
    seconds: Optional[int]
    reason: Optional[str] = None


UNAVAILABLE = '{"error":"temporarily unavailable"}'
ERRORS = {
    "paced": ErrorCase("/decide", 503, "2", UNAVAILABLE, 2),
    "no-header": ErrorCase("/decide", 503, None, UNAVAILABLE, None),
    "quota": ErrorCase("/decide", 429, "007", '{"error":"quota","reason":"daily_limit"}', 7, "daily_limit"),
    "zero": ErrorCase("/base64_decode", 503, "0", '{"error":"busy","reason":"try_later"}', 0, "try_later"),
    "bad-header": ErrorCase("/decide", 503, "1.5", '{"error":"busy","more":{"reason":"internal"}}', None),
    "http-date": ErrorCase("/decide", 503, "Fri, 31 Dec 1999 23:59:59 GMT", '{"error":"busy","reason":" "}', None),
    "overflow": ErrorCase("/base64_decode", 503, "9007199254740992", "upstream busy", None),
    "reason-only": ErrorCase("/base64_decode", 429, "1", '{"reason":"daily_limit"}', 1, "daily_limit"),
    "non-ascii": ErrorCase("/decide", 503, "²", UNAVAILABLE, None),
}
for name, case in ERRORS.items():
    payload = {"data": "YQ=="} if case.path == "/base64_decode" else {
        "state": {"amount": 30}, "questions": DECIDE_QUESTIONS, "model": "nimble",
    }
    EXPECTED.append(("POST", f"/errors/{name}{case.path}", "json", payload, None, None))

JS_CALLS = r"""
import { AISenseAPI, AISenseAPIError } from '__SDK__'
const { File } = globalThis.File ? globalThis : await import('node:buffer')
const api = new AISenseAPI(process.argv[2])
const image = Uint8Array.from(Buffer.from(process.argv[3], 'hex'))
const questions = JSON.parse(process.argv[4])
await api.getPassphrase(5)
await api.audioEncode('Hello')
await api.audioEncode('Hello', { mode: 'high' })
await api.audioEncode('Hello', { mode: 'ultrasound' })
await api.audioEncode('Hi', { method: 'chirp' })
await api.audioEncode('AP8=', { method: 'ook', mode: 'high', inputEncoding: 'base64' })
await api.audioEncode('HÅP', { method: 'morse', mode: 'ultrasound' })
await api.audioEncode('AP8=', { method: 'afsk', mode: 'ultrasound', inputEncoding: 'base64' })
await api.audioEncode('1#D*', { method: 'dtmf' })
await api.timestampConvert('now', '+0200')
await api.slugify('Blåbær på Ås')
await api.translate('Where is the station?', 'en', 'nb')
await api.hashVerify('Hello', 4157704578, 'crc32')
await api.emailValidate('post@example.com')
await api.validate('iban', 'NO9386011117947')
await api.audioDecode(image, 'high')
await api.audioDecode(image, 'audible')
await api.audioDecode(image, 'ultrasound')
await api.audioDecode(image, 'auto')
await api.audioDecode(image, 'auto', 'chirp')
await api.audioDecode(image, 'high', 'ook')
await api.audioDecode(image, 'ultrasound', 'morse')
await api.audioDecode(image, 'ultrasound', 'afsk')
await api.audioDecode(image, 'auto', 'dtmf')
await api.midiEncode('C4:4,E4:8', 90, 24)
await api.midiEncode([{ notes: [{ note: 'A4', start: 0, duration: 2 }] }])
await api.midiDecode(image)
await api.audioRender('C4:4,E4:8', 90, 24)
await api.audioRenderFile(image)
await api.dnsCreate('198.51.100.7')
await api.dnsRead('abcdefg')
await api.dnsUpdate('abcdefg', '198.51.100.8', 'dns-token-1')
await api.dnsDelete('abcdefg', 'dns-token-1')
await api.deleteObject('storage', '123e4567-e89b-12d3-a456-426614174000', 'e'.repeat(64))
await api.deleteObject('url_shortener', 'Kt-shX_B', 'f'.repeat(64))
await api.createOneTimeSecret({ version: 1, algorithm: 'AES-256-GCM', nonce: 'AAAAAAAAAAAAAAAA', ciphertext: 'AAAAAAAAAAAAAAAAAAAAAAA' })
await api.revealOneTimeSecret('a'.repeat(32), 'b'.repeat(64))
await api.readOneTimeSecretReceipt('a'.repeat(32), 'c'.repeat(64))
await api.burnOneTimeSecret('a'.repeat(32), 'c'.repeat(64))
await api.createAgentHandoff({ payload: { task: 'translate' }, note: 'from the planner' })
await api.readAgentHandoff('a'.repeat(32), 'b'.repeat(64))
await api.readAgentHandoff('a'.repeat(32), 'b'.repeat(64), 5)
await api.advanceAgentHandoff('a'.repeat(32), 'c'.repeat(64), 'accepted', { from: 'offered', nonce: 'accept-1' })
await api.createAgentRun({ steps: [{ id: 'done', type: 'complete' }], ttlSeconds: 600, idempotencyKey: 'e'.repeat(64) })
await api.readAgentRun('a'.repeat(32), 'b'.repeat(64))
await api.readAgentRun('a'.repeat(32), 'b'.repeat(64), 5)
await api.completeAgentRunStep('a'.repeat(32), 'work', 'c'.repeat(64), 'r'.repeat(64), { score: 9 })
await api.cancelAgentRun('a'.repeat(32), 'd'.repeat(64))
await api.createSemanticSearch('qwen3-embedding-4b')
await api.readSemanticSearch('cccccccccccccccccccccccccccccccc', 'read-token-1')
await api.addSemanticSearchNotes('cccccccccccccccccccccccccccccccc', 'write-token-1', [{ text: 'Refund ORD-4410', key: 'job:4410' }])
await api.querySemanticSearch('cccccccccccccccccccccccccccccccc', 'read-token-1', 'refund', 2)
await api.deleteSemanticSearchNote('cccccccccccccccccccccccccccccccc', 'write-token-1', 'dddddddddddddddddddddddddddddddd')
await api.htmlToPdf('<h1>4817</h1>', { 'page-size': 'A5' })
await api.jsonToCsv(['id'], [{ id: '1' }], { delimiter: ';', spreadsheetSafe: true })
await api.csvToJson('id\n1\n', '\t')
await api.tableMatch([{ id: '1' }], [{ id: '1' }], [{ left: 'id', right: 'id' }])
await api.jsonFormat('{"a":1}', 'compact', 4)
await api.jsonValidate('{')
await api.imageConvert(image, 'webp', { quality: 80, lossless: true })
await api.imageVectorize(image)
await api.imageVectorize(image, 65)
await api.imageCompress(image, 70)
await api.imageResize(image, { width: 800, height: 600, fit: 'cover', upscale: false })
await api.imageMetadata(new File([image], 'photo.png'))
await api.imageStrip(image)
await api.imageColors(image, 6)
await api.imageFavicon(image, { crop: 'trim', name: 'Example site' })
await api.decide({ amount: 30 }, questions, 'nimble')
await api.aiqInfo()
await api.aiqVersions()
await api.aiqStart('ard', 'pilot-20')
await api.aiqStart('cen')
await api.aiqStartDar('K'.repeat(43))
await api.aiqReplay('dar', 'AIQ1.x.y', 'K'.repeat(43))
await api.aiqReplay('emi', 'AIQ1.emi.result')
await api.aiqRun('e'.repeat(32), 'run-token-1')
await api.aiqAnswer('e'.repeat(32), 'run-token-1', 't1', '1', { answer: 42 })
await api.aiqCall('e'.repeat(32), 'run-token-1', 'get_order', 't2', { order_id: 'A-1' })
await api.aiqReceipt('e'.repeat(32), 'run-token-1')
await api.aiqVerify('AIQ1.x.y')
const failure = await api.simulateFailure(503, 1500)
const errors = {}
for (const [name, path] of Object.entries(JSON.parse(process.argv[5]))) {
  const client = new AISenseAPI(process.argv[2] + '/errors/' + name)
  try {
    if (path === '/base64_decode') await client.base64Decode('YQ==')
    else await client.decide({ amount: 30 }, questions, 'nimble')
  } catch (err) {
    if (!(err instanceof AISenseAPIError)) throw err
    errors[name] = { status: err.status, body: err.body, message: err.message, retry_after: err.retry_after, reason: err.reason }
  }
}
console.log(JSON.stringify({ status: failure.status, retry_after: failure.retryAfter, mock_response: failure.mockResponse, body: failure.body, errors }))
"""


class Stub(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _body(self) -> bytes:
        if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
            data = b""
            while True:
                size = int(self.rfile.readline().strip() or b"0", 16)
                if size == 0:
                    self.rfile.readline()
                    return data
                data += self.rfile.read(size)
                self.rfile.readline()
        return self.rfile.read(int(self.headers.get("Content-Length") or 0))

    def _answer(self):
        RECORDED.append({
            "method": self.command, "path": self.path, "type": self.headers.get("Content-Type") or "",
            "auth": self.headers.get("Authorization"), "key": self.headers.get("Idempotency-Key"), "body": self._body(),
            "accept": self.headers.get("Accept"),
        })
        status, payload, extra = 200, b'{"ok":true}', {}
        if self.path.startswith("/services/v1/mock_response/"):
            status, payload = 503, b'{"error":"Service Unavailable","mock_response":{"status":503,"delay_ms":1500}}'
            extra = {"Retry-After": "2", "X-Mock-Response": "503/1500"}
        elif self.path.startswith("/services/v1/errors/"):
            case = ERRORS[self.path.split("/")[4]]
            status, payload = case.status, case.body.encode()
            if case.header is not None:
                extra["Retry-After"] = case.header
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        for key, value in extra.items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    do_GET = do_POST = _answer


def multipart(record: dict) -> tuple:
    """The text fields and the file parts of a multipart/form-data body."""
    boundary = record["type"].split("boundary=", 1)[1].strip('"').encode()
    fields, files = {}, {}
    for part in record["body"].split(b"--" + boundary)[1:]:
        if part.startswith(b"--"):
            break
        head, _, content = part[2:].partition(b"\r\n\r\n")
        content = content[:-2] if content.endswith(b"\r\n") else content
        disposition = next(l for l in head.decode().split("\r\n") if l.lower().startswith("content-disposition"))
        params = dict(p.strip().split("=", 1) for p in disposition.split(";")[1:])
        name = params["name"].strip('"')
        if "filename" in params:
            files[name] = (params["filename"].strip('"'), content)
        else:
            fields[name] = content.decode()
    return fields, files


def compare(client: str, records: list, failure: dict) -> list:
    problems = []
    if len(records) != len(EXPECTED):
        return [f"{client}: {len(records)} requests, expected {len(EXPECTED)}"]
    for record, (method, path, kind, body, filename, token) in zip(records, EXPECTED):
        where = f"{client} {method} {path}"
        if path in ("/audio_encode", "/midi_encode", "/audio_render") and record["accept"] != "application/json":
            problems.append(f"{where}: must request the JSON envelope")
        if (record["method"], record["path"]) != (method, "/services/v1" + path):
            problems.append(f"{where}: sent {record['method']} {record['path']}")
            continue
        if record["auth"] != (f"Bearer {token}" if token else None):
            problems.append(f"{where}: Authorization {record['auth']!r}")
        if record["key"] != ("e" * 64 if path == "/run" else None):
            problems.append(f"{where}: Idempotency-Key {record['key']!r}")
        if kind == "json":
            if not record["type"].startswith("application/json"):
                problems.append(f"{where}: Content-Type {record['type']!r}")
            elif json.loads(record["body"] or b"null") != body:
                problems.append(f"{where}: body {record['body'][:200]!r}")
        elif kind == "form":
            if not record["type"].startswith("multipart/form-data"):
                problems.append(f"{where}: Content-Type {record['type']!r}")
                continue
            fields, files = multipart(record)
            if fields != body:
                problems.append(f"{where}: fields {fields!r}")
            if list(files) != ["file"] or files["file"] != (filename, IMAGE):
                problems.append(f"{where}: file part {[(k, v[0], len(v[1])) for k, v in files.items()]!r}")
        elif record["body"]:
            problems.append(f"{where}: unexpected body {record['body'][:80]!r}")
    if {k: failure.get(k) for k in FAILURE} != FAILURE or "Service Unavailable" not in str(failure.get("body")):
        problems.append(f"{client} simulate_failure returned {failure!r}")
    for name, case in ERRORS.items():
        parsed = json.loads(case.body) if case.body.startswith("{") else {}
        message = f"failed: {parsed['error']}" if "error" in parsed else f"failed with HTTP {case.status}"
        expected = {"status": case.status, "body": case.body, "message": f"POST {case.path} {message}",
                    "retry_after": case.seconds, "reason": case.reason}
        actual = failure["errors"].get(name)
        if actual != expected or (case.seconds is not None and type(actual["retry_after"]) is not int):
            problems.append(f"{client} {name}: expected {expected!r}, got {actual!r}")
    return problems


def run_python(base: str, folder: pathlib.Path) -> dict:
    api = aisense_api.AISenseAPI(base_url=base)
    photo = folder / "photo.png"
    photo.write_bytes(IMAGE)
    api.get_passphrase(5)
    api.audio_encode("Hello")
    api.audio_encode("Hello", mode="high")
    api.audio_encode("Hello", mode="ultrasound")
    api.audio_encode("Hi", method="chirp")
    api.audio_encode("AP8=", method="ook", mode="high", input_encoding="base64")
    api.audio_encode("HÅP", method="morse", mode="ultrasound")
    api.audio_encode("AP8=", method="afsk", mode="ultrasound", input_encoding="base64")
    api.audio_encode("1#D*", method="dtmf")
    api.timestamp_convert("now", "+0200")
    api.slugify("Blåbær på Ås")
    api.translate("Where is the station?", "en", "nb")
    api.hash_verify("Hello", 4157704578, "crc32")
    api.email_validate("post@example.com")
    api.validate("iban", "NO9386011117947")
    api.audio_decode(IMAGE, "high")
    api.audio_decode(IMAGE, "audible")
    api.audio_decode(IMAGE, "ultrasound")
    api.audio_decode(IMAGE, "auto")
    api.audio_decode(IMAGE, method="chirp")
    api.audio_decode(IMAGE, "high", "ook")
    api.audio_decode(IMAGE, "ultrasound", "morse")
    api.audio_decode(IMAGE, "ultrasound", "afsk")
    api.audio_decode(IMAGE, method="dtmf")
    api.midi_encode("C4:4,E4:8", 90, 24)
    api.midi_encode([{"notes": [{"note": "A4", "start": 0, "duration": 2}]}])
    api.midi_decode(IMAGE)
    api.audio_render("C4:4,E4:8", 90, 24)
    api.audio_render_file(IMAGE)
    api.dns_create("198.51.100.7")
    api.dns_read("abcdefg")
    api.dns_update("abcdefg", "198.51.100.8", "dns-token-1")
    api.dns_delete("abcdefg", "dns-token-1")
    api.delete_object("storage", "123e4567-e89b-12d3-a456-426614174000", "e" * 64)
    api.delete_object("url_shortener", "Kt-shX_B", "f" * 64)
    api.create_one_time_secret(SECRET_ENVELOPE)
    api.reveal_one_time_secret("a" * 32, "b" * 64)
    api.read_one_time_secret_receipt("a" * 32, "c" * 64)
    api.burn_one_time_secret("a" * 32, "c" * 64)
    api.create_agent_handoff({"task": "translate"}, note="from the planner")
    api.read_agent_handoff("a" * 32, "b" * 64)
    api.read_agent_handoff("a" * 32, "b" * 64, wait_seconds=5)
    api.advance_agent_handoff("a" * 32, "c" * 64, "accepted", "offered", nonce="accept-1")
    api.create_agent_run([{"id": "done", "type": "complete"}], 600, idempotency_key="e" * 64)
    api.read_agent_run("a" * 32, "b" * 64)
    api.read_agent_run("a" * 32, "b" * 64, wait_seconds=5)
    api.complete_agent_run_step("a" * 32, "work", "c" * 64, "r" * 64, {"score": 9})
    api.cancel_agent_run("a" * 32, "d" * 64)
    api.create_semantic_search("qwen3-embedding-4b")
    api.read_semantic_search("c" * 32, "read-token-1")
    api.add_semantic_search_notes("c" * 32, "write-token-1", [{"text": "Refund ORD-4410", "key": "job:4410"}])
    api.query_semantic_search("c" * 32, "read-token-1", "refund", 2)
    api.delete_semantic_search_note("c" * 32, "write-token-1", "d" * 32)
    api.html_to_pdf("<h1>4817</h1>", {"page-size": "A5"})
    api.json_to_csv(["id"], [{"id": "1"}], delimiter=";", spreadsheet_safe=True)
    api.csv_to_json("id\n1\n", "\t")
    api.table_match([{"id": "1"}], [{"id": "1"}], [{"left": "id", "right": "id"}])
    api.json_format('{"a":1}', "compact", 4)
    api.json_validate("{")
    api.image_convert(IMAGE, "webp", quality=80, lossless=True)
    api.image_vectorize(IMAGE)
    api.image_vectorize(IMAGE, threshold=65)
    api.image_compress(IMAGE, 70)
    api.image_resize(IMAGE, width=800, height=600, fit="cover", upscale=False)
    api.image_metadata(str(photo))
    api.image_strip(IMAGE)
    api.image_colors(IMAGE, 6)
    api.image_favicon(IMAGE, crop="trim", name="Example site")
    api.decide({"amount": 30}, DECIDE_QUESTIONS, "nimble")
    api.aiq_info()
    api.aiq_versions()
    api.aiq_start("ard", "pilot-20")
    api.aiq_start("cen")
    api.aiq_start_dar("K" * 43)
    api.aiq_replay("dar", "AIQ1.x.y", "K" * 43)
    api.aiq_replay("emi", "AIQ1.emi.result")
    api.aiq_run("e" * 32, "run-token-1")
    api.aiq_answer("e" * 32, "run-token-1", "t1", "1", {"answer": 42})
    api.aiq_call("e" * 32, "run-token-1", "get_order", "t2", {"order_id": "A-1"})
    api.aiq_receipt("e" * 32, "run-token-1")
    api.aiq_verify("AIQ1.x.y")
    failure = api.simulate_failure(503, 1500)
    errors = {}
    for name, case in ERRORS.items():
        client = aisense_api.AISenseAPI(base_url=f"{base}/errors/{name}")
        try:
            if case.path == "/base64_decode":
                client.base64_decode("YQ==")
            else:
                client.decide({"amount": 30}, DECIDE_QUESTIONS, "nimble")
        except aisense_api.AISenseAPIError as err:
            errors[name] = {"status": err.status, "body": err.body, "message": str(err),
                            "retry_after": err.retry_after, "reason": err.reason}
    return {**failure, "errors": errors}


def run_node(base: str, folder: pathlib.Path):
    node = shutil.which("node")
    if node is None:
        return None
    script = folder / "calls.mjs"
    script.write_text(JS_CALLS.replace("__SDK__", (ROOT / "aisense-api.js").as_uri()), encoding="utf-8")
    test_paths = {name: case.path for name, case in ERRORS.items()}
    done = subprocess.run([node, str(script), base, IMAGE.hex(), json.dumps(DECIDE_QUESTIONS), json.dumps(test_paths)],
                          capture_output=True, text=True, encoding="utf-8", timeout=60)
    if done.returncode != 0:
        raise RuntimeError("node failed: " + done.stderr.strip()[-500:])
    return json.loads(done.stdout.strip().splitlines()[-1])


def main() -> int:
    server = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}/services/v1"
    problems = []
    try:
        with tempfile.TemporaryDirectory() as tmp:
            folder = pathlib.Path(tmp)
            failure = run_python(base, folder)
            problems += compare("aisense_api.py", RECORDED[:], failure)
            RECORDED.clear()
            js = run_node(base, folder)
            if js is None:
                print("  skip  aisense-api.js: no node on the path")
            else:
                problems += compare("aisense-api.js", RECORDED[:], js)
    finally:
        server.shutdown()
    for line in problems:
        print("  FAIL  " + line)
    print(f"check-sdk-requests: {len(EXPECTED)} requests per client, {len(problems)} problems")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
