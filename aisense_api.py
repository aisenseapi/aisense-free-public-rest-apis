"""
aisense_api.py: Python client for the AI SENSE AS Free Public REST APIs
https://aisenseapi.com

No dependencies beyond the standard library (uses urllib). There is no account.
Most requests need nothing beyond the path and, for POST endpoints, the body.
Agent Queue, semantic search, One-time Secret, Agent Handoff and Agent Run calls carry a role token, AIQ calls a run
token and delete_object a delete token, which this client sends as an
Authorization header and never puts in a URL.

Usage:
    from aisense_api import AISenseAPI
    api = AISenseAPI()
    print(api.get_uuid()["uuid"])
    print(api.hash_sha256("Hello")["sha256_hash"])

Every method returns the parsed JSON response as a dict, and each docstring
names the exact response key. The upstream API is not consistent about
naming. /md5_hash returns "md5_hash", /ping returns "ping" and /random_color
returns "random_color", so do not guess the key.

The image methods take the image as bytes or a path and upload it as
multipart/form-data. simulate_failure returns what the API sent, status and
body as text, instead of raising on the failure it asked for.

Five endpoints return raw bytes instead of JSON (base64_decode, base58_decode,
base32_decode, hex_decode and base64url_decode). Those methods return str when
the payload is valid UTF-8, and bytes otherwise.

Failures arrive as {"error": "message"} with a real HTTP status, and this client
raises AISenseAPIError carrying both. Its retry_after is a nonnegative integer
when Retry-After gives a supported delay in seconds. Its reason is the server's
public JSON reason, when supplied. Either field can be None.

Older deployments answered differently, and this client still handles two of
those shapes so that the same code works against either:
  * a plain-text warning line in front of a JSON body, which it strips and
    records in `last_server_notice`;
  * an unknown path answering HTTP 200 with a debug echo instead of a 404,
    which it turns into a clear AISenseAPIError.
Neither shape appeared when this client was last checked against production, on
2026-09-06.
"""

import base64
import json
import os
import re
import urllib.error
import urllib.request
import uuid
from email.message import Message
from typing import Any, Optional, Union

BASE_URL = "https://aisenseapi.com/services/v1"

# An unknown path answers a real 404 with the usual {"error": ...} body.
# Older deployments answered HTTP 200 with a body shaped like
#   ["<your-ip>",1786873281]["\/services\/v1\/random","1","random"]
# Detecting that turns a confusing JSON parse error into a clear message.
_DEBUG_ECHO_PREFIX = '["'
_DEBUG_ECHO_MARKER = '"]["'


class AISenseAPIError(RuntimeError):
    """Raised when the API reports an error or returns an unusable response."""

    def __init__(self, message: str, *, status: Optional[int] = None, body: Optional[str] = None,
                 retry_after: Optional[int] = None, reason: Optional[str] = None):
        super().__init__(message)
        self.status = status
        self.body = body
        self.retry_after = retry_after
        self.reason = reason


def _retry_after_seconds(value: Optional[str]) -> Optional[int]:
    if value is None:
        return None
    delay = value.strip(" \t")
    if not re.fullmatch(r"[0-9]+", delay):
        return None
    digits = delay.lstrip("0") or "0"
    # Use the same safe integer range as the JavaScript client.
    if len(digits) > 16:
        return None
    seconds = int(digits)
    return seconds if seconds <= 2**53 - 1 else None


def _response_error(message: str, status: int, headers: Message, body: str, parsed: Any = None) -> AISenseAPIError:
    reason = parsed.get("reason") if isinstance(parsed, dict) else None
    return AISenseAPIError(
        message, status=status, body=body,
        retry_after=_retry_after_seconds(headers.get("Retry-After")),
        reason=reason if isinstance(reason, str) and reason.strip() else None,
    )


class AISenseAPI:
    def __init__(self, base_url: str = BASE_URL, timeout: int = 10):
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        #: Set when the server prepends a plain-text warning line to a JSON
        #: response, which an older deployment of /qrcode_encode did. None when
        #: the last call was clean, which is every call against production today.
        self.last_server_notice: Optional[str] = None

    # ── Internal helpers ──────────────────────────────────────────────────────

    def _read(
        self,
        path: str,
        method: str,
        payload: Any = None,
        content_type: str = "application/json",
        token: Optional[str] = None,
        extra_headers: Optional[dict] = None,
    ):
        url = f"{self.base_url}{path}"
        data = None
        headers = dict(extra_headers or {})
        if method == "POST":
            data = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
            headers["Content-Type"] = content_type
        if token is not None:
            headers["Authorization"] = f"Bearer {token}"

        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return resp.status, resp.headers, resp.read()
        except urllib.error.HTTPError as err:
            # The API returns a JSON error body with the failing status, so
            # read it rather than letting urllib swallow the reason.
            return err.code, err.headers, err.read()

    def _request(
        self,
        path: str,
        method: str = "GET",
        payload: Any = None,
        token: Optional[str] = None,
        content_type: str = "application/json",
        extra_headers: Optional[dict] = None,
    ) -> dict:
        status, headers, raw = self._read(path, method, payload, content_type, token=token, extra_headers=extra_headers)
        text = raw.decode("utf-8", "replace")

        if text.startswith(_DEBUG_ECHO_PREFIX) and _DEBUG_ECHO_MARKER in text:
            raise _response_error(
                f"{method} {path} is not a known endpoint. The API answered with the "
                f"debug echo an older deployment sent instead of a 404. Check the "
                f"path against API.md.",
                status, headers, text[:200],
            )

        body, self.last_server_notice = _strip_server_notice(text)

        try:
            parsed = json.loads(body)
        except json.JSONDecodeError as err:
            raise _response_error(
                f"{method} {path} returned a body that is not JSON: {body[:200]!r}",
                status, headers, text[:500],
            ) from err

        if isinstance(parsed, dict) and "error" in parsed:
            raise _response_error(
                f"{method} {path} failed: {parsed['error']}", status, headers, text[:500], parsed
            )
        if status >= 400:
            raise _response_error(f"{method} {path} failed with HTTP {status}", status, headers, text[:500], parsed)

        return parsed

    def _request_binary(self, path: str, payload: Any) -> Union[str, bytes]:
        """For endpoints that answer with application/octet-stream, not JSON."""
        status, headers, raw = self._read(path, "POST", payload)
        text = raw.decode("utf-8", "replace")

        if text.startswith(_DEBUG_ECHO_PREFIX) and _DEBUG_ECHO_MARKER in text:
            raise _response_error(f"POST {path} is not a known endpoint.", status, headers, text[:200])

        # Errors still come back as JSON even though success is raw bytes.
        parsed = None
        if text.lstrip().startswith("{"):
            try:
                parsed = json.loads(text)
            except json.JSONDecodeError:
                pass
            if isinstance(parsed, dict) and "error" in parsed:
                raise _response_error(f"POST {path} failed: {parsed['error']}", status, headers, text[:500], parsed)

        if status >= 400:
            raise _response_error(f"POST {path} failed with HTTP {status}", status, headers, text[:500], parsed)

        try:
            return raw.decode("utf-8")
        except UnicodeDecodeError:
            return raw

    def _get(self, path: str, token: Optional[str] = None) -> dict:
        return self._request(path, "GET", token=token)

    def _post(self, path: str, payload: Any, token: Optional[str] = None) -> dict:
        return self._request(path, "POST", payload, token=token)

    def _delete(self, path: str) -> dict:
        return self._request(path, "DELETE")

    def _upload(self, path: str, file: Union[bytes, bytearray, str], fields: Optional[dict] = None,
                extra_headers: Optional[dict] = None) -> dict:
        """POST one file as the multipart field ``file``, with text fields.

        ``file`` is the image bytes, or a path to read them from. Fields that
        are None are not sent, and booleans go as ``true`` or ``false``.
        """
        if isinstance(file, str):
            with open(file, "rb") as handle:
                content = handle.read()
            filename = os.path.basename(file) or "image"
        else:
            content = bytes(file)
            filename = "image"
        filename = filename.replace('"', "").replace("\r", "").replace("\n", "")
        boundary = "aisense-" + uuid.uuid4().hex
        parts = []
        for key, value in (fields or {}).items():
            if value is None:
                continue
            if isinstance(value, bool):
                value = "true" if value else "false"
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode())
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            "Content-Type: application/octet-stream\r\n\r\n".encode()
            + content
            + b"\r\n"
        )
        parts.append(f"--{boundary}--\r\n".encode())
        return self._request(path, "POST", b"".join(parts), content_type=f"multipart/form-data; boundary={boundary}",
                             extra_headers=extra_headers)

    # ── Time ──────────────────────────────────────────────────────────────────

    def get_datetime(self, offset: Optional[str] = None, timezone: Optional[str] = None) -> dict:
        """Current datetime in ISO 8601. Response key: ``datetime``.

        ``offset`` is a four-digit UTC offset such as ``"+0200"``,
        ``"-0530"`` or ``"0100"``, or ``"+02:00"``. Hour-only values like
        ``"1"`` are NOT accepted by the API: they form a path that matches no
        route, so they answer 404.

        ``timezone`` is an IANA name such as ``"europe/oslo"``, in any case, which follows
        summer time; the answer then also has ``timezone``, ``abbreviation``,
        ``utc_offset``, ``dst``, ``unixtime``, ``raw_offset``, ``dst_offset``,
        ``dst_from``, ``dst_until``, ``day_of_week``, ``day_of_year``,
        ``week_number`` and ``utc_datetime``. An unknown name is a 400.
        """
        if timezone is not None:
            return self._get(f"/datetime/{timezone}")
        path = f"/datetime/{offset}" if offset is not None else "/datetime"
        return self._get(path)

    def get_ip_datetime(self, ip: Optional[str] = None) -> dict:
        """The time where an IPv4 or IPv6 address is, or the caller's own.

        Keys: ``ip``, then the same as ``get_datetime(timezone=...)``. An
        address with no zone in the lookup, such as a private one, is a 404.
        """
        return self._get(f"/ip_datetime/{ip}" if ip is not None else "/ip_datetime")

    def get_timestamp(self) -> dict:
        """Current Unix timestamp in seconds. Response key: ``timestamp``."""
        return self._get("/timestamp")

    def get_microtimestamp(self) -> dict:
        """Unix timestamp with microsecond precision. Response key: ``microtimestamp``."""
        return self._get("/microtimestamp")

    def get_timezones(self, offset: Optional[str] = None) -> dict:
        """All timezones, optionally filtered by a four-digit offset (``"+0200"``).

        Response key: ``timezones``, a list of ``{"timezone": ..., "offset": ...}``
        objects, not a list of strings.
        """
        path = f"/timezones/{offset}" if offset is not None else "/timezones"
        return self._get(path)

    def get_swatch_time(self) -> dict:
        """Swatch Internet Time. Response keys: ``beat`` (e.g. ``"@444"``) and ``date``."""
        return self._get("/swatchinternettime")

    def cron_next(self, expression: str, count: Optional[int] = None, zone: Optional[str] = None,
                  from_: Union[str, int, None] = None) -> dict:
        """The next times a five-field cron expression fires. Response keys:
        ``expression``, ``zone``, ``from``, ``count`` and ``next``, each time with
        ``timestamp``, ``datetime`` in the zone, ``utc_datetime`` and ``weekday``.
        ``count`` is 1 to 100 (default 5), ``zone`` an IANA name (default UTC) and
        ``from_`` unix seconds or a date text (default now). It computes only;
        ``schedule_webhook`` is what calls a URL on a schedule."""
        body: dict = {"expression": expression}
        if count is not None:
            body["count"] = count
        if zone is not None:
            body["zone"] = zone
        if from_ is not None:
            body["from"] = from_
        return self._post("/cron", body)

    def timestamp_convert(self, data: Union[str, int], offset: Optional[str] = None) -> dict:
        """One time value in every form: unix seconds or milliseconds, ISO 8601,
        RFC 2822 or ``"now"``. Response keys: ``input``, ``detected``,
        ``timestamp``, ``datetime``, ``rfc2822``, ``utc_datetime``. ``offset``
        is a four-digit UTC offset as for ``get_datetime``. Bad input is a 400."""
        body: dict = {"data": data}
        if offset is not None:
            body["offset"] = offset
        return self._post("/timestamp_convert", body)

    # ── Random ────────────────────────────────────────────────────────────────

    def get_random_number(self, from_: Optional[int] = None, to: Optional[int] = None) -> dict:
        """Random integer. Response keys: ``random_number`` and ``range``.

        No arguments defaults to 1 to 6. A single argument is treated by the API
        as the upper bound, with the lower bound fixed at 1.
        """
        if from_ is None:
            path = "/random_number"
        elif to is None:
            path = f"/random_number/{from_}"
        else:
            path = f"/random_number/{from_}/{to}"
        return self._get(path)

    def get_random_color(self) -> dict:
        """Random hex color. Response key: ``random_color``."""
        return self._get("/random_color")

    def get_uuid(self) -> dict:
        """Generate a UUID v4. Response key: ``uuid``."""
        return self._get("/uuid")

    def get_guid(self) -> dict:
        """Generate a GUID. Response key: ``guid``."""
        return self._get("/guid")

    def get_ulid(self) -> dict:
        """Generate a ULID: 26 characters that sort by their millisecond time, with
        80 random bits behind. Response keys: ``ulid``, ``timestamp`` (milliseconds)
        and ``datetime`` (UTC)."""
        return self._get("/ulid")

    def get_password(self, length: Optional[int] = None) -> dict:
        """Random password, 12 characters by default.

        Response keys: ``password`` and ``password_length``.
        """
        path = f"/password/{length}" if length is not None else "/password"
        return self._get(path)

    def get_passphrase(self, groups: Optional[int] = None) -> dict:
        """Pronounceable passphrase of ``groups`` hyphenated groups, 4 by
        default and 2 to 12. Response keys: ``passphrase``, ``groups``,
        ``length`` and ``entropy_bits``."""
        path = f"/passphrase/{groups}" if groups is not None else "/passphrase"
        return self._get(path)

    # ── Transform ─────────────────────────────────────────────────────────────

    def base64_encode(self, data: str) -> dict:
        """Response key: ``base64_encoded_data``."""
        return self._post("/base64_encode", {"data": data})

    def base64_decode(self, data: str) -> Union[str, bytes]:
        """Decode Base64, returning the payload directly as ``str`` or ``bytes``.

        This client sends no ``Accept`` of its own, so the endpoint answers with
        ``application/octet-stream``: the decoded bytes and nothing else. Send
        ``Accept: application/json`` instead and the same endpoint wraps the
        result as ``{"type": ..., "decoded_data": ...}``. ``type`` is ``"json"``
        when the decoded bytes themselves parse as JSON, and ``"binary"``
        otherwise, which adds ``"encoding": "base64"`` and re-encodes
        ``decoded_data``. Plain text that is not JSON therefore comes back
        tagged ``"binary"``. Raw is the more useful default; use the JSON form
        when you need the tag.

        The hex and base64url decoders read ``Accept`` exactly as this one
        does. The Base58 and Base32 decoders answer JSON on
        ``Accept: application/json`` too, but have no text mode and no 406.
        """
        return self._request_binary("/base64_decode", {"data": data})

    def base58_encode(self, data: str) -> dict:
        """Response key: ``base58_encoded_data``."""
        return self._post("/base58_encode", {"data": data})

    def base58_decode(self, data: str) -> Union[str, bytes]:
        """Decode Base58 and return the raw bytes. The service answers JSON when
        asked with ``Accept: application/json``; this method does not ask.

        This endpoint used to validate its input with the Base32 decoder and
        reject everything with "Invalid Base32 input.", including strings
        produced by :meth:`base58_encode`. It round-trips against
        :meth:`base58_encode` as of 2026-09-06; bad input now answers 400 with
        "Invalid Base58 input."
        """
        return self._request_binary("/base58_decode", {"data": data})

    def base32_encode(self, data: str) -> dict:
        """Response key: ``base32_encoded_data``."""
        return self._post("/base32_encode", {"data": data})

    def base32_decode(self, data: str) -> Union[str, bytes]:
        """Decode Base32 and return the raw bytes. The service answers JSON when
        asked with ``Accept: application/json``; this method does not ask."""
        return self._request_binary("/base32_decode", {"data": data})

    def hex_encode(self, data: str) -> dict:
        """Response key: ``hex_encoded_data``, in lower case."""
        return self._post("/hex_encode", {"data": data})

    def hex_decode(self, data: str) -> Union[str, bytes]:
        """Decode hex in either case, with an optional ``0x`` and spaces, and
        return the raw bytes, as :meth:`base64_decode` does."""
        return self._request_binary("/hex_decode", {"data": data})

    def base64url_encode(self, data: str) -> dict:
        """Response key: ``base64url_encoded_data``: the URL-safe alphabet,
        ``-`` and ``_``, without padding, as JWT writes it."""
        return self._post("/base64url_encode", {"data": data})

    def base64url_decode(self, data: str) -> Union[str, bytes]:
        """Decode base64url, with or without padding, and return the raw bytes,
        as :meth:`base64_decode` does. ``+`` and ``/`` belong to
        :meth:`base64_decode` and answer 400 here."""
        return self._request_binary("/base64url_decode", {"data": data})

    def url_encode(self, data: str) -> dict:
        """Response key: ``url_encoded_data``. RFC 3986 percent-encoding: a
        space is ``%20`` and only ``A-Z a-z 0-9 - _ . ~`` are left as they are."""
        return self._post("/url_encode", {"data": data})

    def url_decode(self, data: str) -> dict:
        """Response key: ``url_decoded_data``. A ``+`` stays a ``+``, and the
        result has to be UTF-8 text."""
        return self._post("/url_decode", {"data": data})

    def html_encode(self, data: str) -> dict:
        """Response key: ``html_encoded_data``. ``& < > " '`` become
        ``&amp; &lt; &gt; &quot; &#039;``."""
        return self._post("/html_encode", {"data": data})

    def html_decode(self, data: str) -> dict:
        """Response key: ``html_decoded_data``. Every named HTML5 entity and
        every numeric one back to its character."""
        return self._post("/html_decode", {"data": data})

    def morse_encode(self, text: str) -> dict:
        """Response keys: ``morse_encoded_data`` and ``skipped``. Text to
        International Morse code, one space between letters and `` / `` between
        words; characters without a code are listed in ``skipped``."""
        return self._post("/morse_encode", {"data": text})

    def morse_decode(self, code: str) -> dict:
        """Response keys: ``morse_decoded_data`` and ``unknown``. Morse code back
        to text in upper case; words split at ``/``, ``|`` or two spaces, and
        sequences that are not a character listed in ``unknown``."""
        return self._post("/morse_decode", {"data": code})

    def blink_encode(self, text: str, unit_ms: Optional[int] = None) -> dict:
        """Response keys: ``coding``, ``morse``, ``bits``, ``timing``, ``unit_ms``,
        ``duration_ms`` and ``skipped``. Up to 128 bytes of text as an on and off
        signal in Morse timing; ``unit_ms`` from 5 to 5000, 100 by default."""
        body: dict = {"data": text}
        if unit_ms is not None:
            body["unit_ms"] = unit_ms
        return self._post("/blink_encode", body)

    def blink_decode(self, signal: dict) -> dict:
        """Response keys: ``coding``, ``text``, ``morse``, ``unknown``, ``unit_ms``,
        ``quality`` and ``inverted``. ``signal`` holds one of ``bits``, ``durations``
        or ``levels`` (with ``rate``, or as [milliseconds, level] pairs), and may add
        ``unit_ms`` and ``invert``."""
        return self._post("/blink_decode", signal)

    def html_to_markdown(self, data: str) -> dict:
        """Response keys: ``markdown`` and ``title``. HTML to CommonMark,
        without scripts, styles or forms."""
        return self._post("/html_to_markdown", {"data": data})

    def markdown_to_html(self, data: str) -> dict:
        """Response key: ``html``. Markdown to HTML that is safe to put in a
        page: raw HTML is shown as text."""
        return self._post("/markdown_to_html", {"data": data})

    def slugify(self, data: str) -> dict:
        """Response key: ``slug``. Scandinavian letters and Latin diacritics
        are transliterated; text with nothing to slug is a 400."""
        return self._post("/slugify", {"data": data})

    def translate(self, text: str, source_language: str, target_language: str) -> dict:
        """Translate 1 to 1000 characters between 22 languages, named by tag
        such as ``en``, ``nb`` or ``zh-Hans``. Response keys: ``text``,
        ``source_language``, ``target_language``, ``numbers_match``. The answer
        is a draft by a language model: keep the original beside it, and
        compare the two when ``numbers_match`` is false."""
        return self._post("/translate", {"text": text, "source_language": source_language,
                                         "target_language": target_language})

    def jwt_encode(self, payload: Union[dict, str], secret: str) -> dict:
        """Encode a payload into an HS256 JWT. Response key: ``jwt``.

        The API takes ``data`` as either a JSON object or a string containing
        JSON, and both produce the same token. A dict is serialised here so the
        behaviour is the same whichever deployment answers. An empty ``data`` or
        an empty ``secret`` answers 400.
        """
        data = payload if isinstance(payload, str) else json.dumps(payload)
        return self._post("/jwt_encode", {"data": data, "secret": secret})

    def jwt_decode(self, token: str, secret: str) -> dict:
        """Decode a JWT. Response key: ``decoded_payload``."""
        return self._post("/jwt_decode", {"data": token, "secret": secret})

    def audio_encode(self, data: str, input_encoding: str = "utf8", mode: str = "audible",
                     method: Optional[str] = None) -> dict:
        """Return audio_base64 (WAV) and metadata for 1..128 bytes.
        Choose fsk (default), chirp, ook or afsk for bytes, morse or dtmf for text.
        """
        body = {"data": data, "input_encoding": input_encoding, "mode": mode}
        if method is not None:
            body["method"] = method
        return self._request("/audio_encode", "POST", body, extra_headers={"Accept": "application/json"})

    def audio_decode(self, file: Union[bytes, bytearray, str], mode: str = "auto",
                     method: Optional[str] = None) -> dict:
        """Decode PCM16 WAV with the sender's method. Auto selects the band only.
        Morse and DTMF return text without a checksum.
        """
        return self._upload("/audio_decode", file, {"mode": mode, "method": method})

    def spell(self, text: str, voice: Optional[str] = None, case: Optional[str] = None,
              space: Optional[str] = None, speed: Optional[float] = None) -> dict:
        """Spell text letter by letter as sound: letters, digits, dash and underscore
        spoken, a pause (or the spoken word space) for a run of whitespace, the case
        marked with upper and lower when the text mixes cases. Response keys:
        ``audio_base64`` (PCM16 WAV, 22050 Hz), ``mime_type``, ``voice``,
        ``characters``, ``case``, ``space``, ``skipped``, ``duration_seconds``,
        ``sample_rate`` and ``voices``. Up to 256 characters; ``voice`` is
        ``"kristin"`` (default) or ``"cori"``; ``case`` is ``"auto"``
        (default), ``"on"`` or ``"off"``; ``space`` is ``"pause"`` (default) or ``"word"``;
        ``speed`` is 0.5 to 2 in steps of 0.1 (default 1), the pitch kept, and comes back as
        ``speed``."""
        body: dict = {"data": text}
        if voice is not None:
            body["voice"] = voice
        if case is not None:
            body["case"] = case
        if space is not None:
            body["space"] = space
        if speed is not None:
            body["speed"] = speed
        return self._request("/spell", "POST", body, extra_headers={"Accept": "application/json"})

    def midi_encode(self, notes: Union[str, list], tempo: Optional[float] = None, program: Optional[int] = None) -> dict:
        """Notes written as text to a Standard MIDI File. ``notes`` is a string such as
        ``"C4:4,E4:8,G4:8,R:4,C4+E4+G4:2"`` (R a rest, + a chord, :4 a quarter note, | a new
        track), or a list of tracks, each ``{"notes": [{"note", "start", "duration",
        "velocity"}], "program", "channel", "name"}`` with start and duration in quarter notes.
        ``tempo`` is 20 to 300 beats a minute (120 by default) and ``program`` a General MIDI
        program 0 to 127 (0, the grand piano, by default). Response keys: ``midi_base64``,
        ``mime_type``, ``bytes``, ``tracks``, ``notes``, ``tempo``, ``program``,
        ``program_name``, ``beats`` and ``duration_seconds``."""
        body: dict = {"tracks": notes} if isinstance(notes, list) else {"data": notes}
        if tempo is not None:
            body["tempo"] = tempo
        if program is not None:
            body["program"] = program
        return self._request("/midi_encode", "POST", body, extra_headers={"Accept": "application/json"})

    def midi_decode(self, file: Union[bytes, bytearray, str]) -> dict:
        """Read a Standard MIDI File, given as bytes or a path, of at most 1 MiB. Response keys:
        ``format``, ``tracks``, ``timing``, ``duration_seconds``, ``tempos``,
        ``time_signatures``, ``key_signatures``, ``track_names``, ``programs``, ``note_count``,
        ``notes_listed``, ``truncated`` and ``notes``, each note with ``track``, ``channel``,
        ``note``, ``name``, ``start_seconds``, ``duration_seconds`` and ``velocity``; at most
        5000 notes are listed."""
        return self._upload("/midi_decode", file)

    def audio_render(self, notes: Union[str, list], tempo: Optional[float] = None, program: Optional[int] = None) -> dict:
        """Notes as sound: a PCM16 mono WAV at 22050 Hz of at most 180 seconds, from notes or tracks
        as for ``midi_encode``. Response keys: ``audio_base64``, ``mime_type``, ``input``,
        ``title``, ``notes``, ``channels``, ``duration_seconds``, ``sample_rate`` and
        ``truncated``, true when a longer or denser song was cut."""
        body: dict = {"tracks": notes} if isinstance(notes, list) else {"data": notes}
        if tempo is not None:
            body["tempo"] = tempo
        if program is not None:
            body["program"] = program
        return self._request("/audio_render", "POST", body, extra_headers={"Accept": "application/json"})

    def audio_render_file(self, file: Union[bytes, bytearray, str]) -> dict:
        """A MIDI file of at most 1 MiB or a ProTracker module (MOD) of at most 4 MiB as sound,
        given as bytes or a path; the format is read from the first bytes. The response keys of ``audio_render``:
        ``title`` is the module's title or the first track name of the MIDI file, and
        ``channels`` the module's channels."""
        return self._upload("/audio_render", file, extra_headers={"Accept": "application/json"})

    def barcode_encode(self, type: str, data: str, format: Optional[str] = None) -> dict:
        """A Code 128 or EAN-13 barcode. Response keys: ``barcode_image`` (Base64 PNG)
        or, with ``format="svg"``, ``barcode_svg``; then ``image_type``, ``type``,
        ``data``, ``modules``, ``width`` and ``height``. ``type`` is ``"code128"``
        (1 to 80 printable ASCII characters) or ``"ean13"`` (12 digits, or 13 with
        the check digit)."""
        body: dict = {"type": type, "data": data}
        if format is not None:
            body["format"] = format
        return self._post("/barcode", body)

    def qrcode_encode(self, payload: str) -> dict:
        """Generate a QR code. Response keys: ``qrcode_image`` (Base64 PNG) and ``image_type``.

        The request field is ``payload``. ``data`` is accepted as well, so the
        QR pair is no longer the one endpoint with a field name of its own.
        """
        return self._post("/qrcode_encode", {"payload": payload})

    def qrcode_decode(self, image_base64: str) -> dict:
        """Decode a Base64-encoded QR code or barcode image, Code 128 and EAN-13
        included. Response key: ``qrcode_content``.

        The request field is ``payload``, and ``data`` is accepted as well.
        The image is a PNG, JPEG, GIF or WebP of at most 10 MB; anything else
        answers 415. An image with no readable code answers 400.
        """
        return self._post("/qrcode_decode", {"payload": image_base64})

    # ── Hash ──────────────────────────────────────────────────────────────────

    def hash_md5(self, data: str) -> dict:
        """Response key: ``md5_hash``."""
        return self._post("/md5_hash", {"data": data})

    def hash_sha1(self, data: str) -> dict:
        """Response key: ``sha1_hash``."""
        return self._post("/sha1_hash", {"data": data})

    def hash_sha256(self, data: str) -> dict:
        """Response key: ``sha256_hash``."""
        return self._post("/sha256_hash", {"data": data})

    def hash_sha512(self, data: str) -> dict:
        """Response key: ``sha512_hash``."""
        return self._post("/sha512_hash", {"data": data})

    def crc32_checksum(self, data: str) -> dict:
        """CRC32 checksum. Response key: ``crc32_checksum``, an integer, not a hex string."""
        return self._post("/crc32_checksum", {"data": data})

    def hash_whirlpool(self, data: str) -> dict:
        """Response key: ``whirlpool_hash``, 128 hex characters."""
        return self._post("/whirlpool_hash", {"data": data})

    def hash_sha3_256(self, data: str) -> dict:
        """Response key: ``sha3_256_hash``."""
        return self._post("/sha3_256_hash", {"data": data})

    def hash_sha3_512(self, data: str) -> dict:
        """Response key: ``sha3_512_hash``."""
        return self._post("/sha3_512_hash", {"data": data})

    def hash_blake2b(self, data: str) -> dict:
        """BLAKE2b-256. Response key: ``blake2b_hash``."""
        return self._post("/blake2b_hash", {"data": data})

    def hash_blake3(self, data: str) -> dict:
        """BLAKE3, input at most 1 MiB. Response key: ``blake3_hash``."""
        return self._post("/blake3_hash", {"data": data})

    def hash_argon2id(self, password: str) -> dict:
        """Argon2id password hash, 64 MiB, 3 passes; a new salted PHC string
        every call. For test data: 200 operations per IP per day. Response
        key: ``argon2id_hash``."""
        return self._post("/argon2id_hash", {"password": password})

    def hash_bcrypt(self, password: str) -> dict:
        """bcrypt password hash, cost 12, input at most 72 bytes. Response
        key: ``bcrypt_hash``."""
        return self._post("/bcrypt_hash", {"password": password})

    def hash_scrypt(self, password: str) -> dict:
        """scrypt password hash, N 2^17, r 8, p 1; a PHC string. Response
        key: ``scrypt_hash``."""
        return self._post("/scrypt_hash", {"password": password})

    def password_verify(self, password: str, hash: str) -> dict:
        """Verify a password against an Argon2id, bcrypt or scrypt string.
        The algorithm is read from the string. Answers ``match``,
        ``algorithm`` and ``params``; a mismatch is a result, not an error."""
        return self._post("/password_verify", {"password": password, "hash": hash})

    def hash_verify(self, data: str, hash: Union[str, int], algorithm: Optional[str] = None) -> dict:
        """Verify data against a digest. Response keys: ``match``,
        ``algorithm`` and ``computed``; a mismatch is a result, not an error.
        Name the ``algorithm`` when you know it, and always for whirlpool,
        sha3_256, sha3_512, blake2b and blake3. A CRC32 can be the integer
        ``crc32_checksum`` answers."""
        body: dict = {"data": data, "hash": hash}
        if algorithm is not None:
            body["algorithm"] = algorithm
        return self._post("/hash_verify", body)

    # ── Web ───────────────────────────────────────────────────────────────────

    def ping(self) -> dict:
        """Connectivity check. Response key: ``ping`` (value ``"pong"``)."""
        return self._get("/ping")

    def health(self) -> dict:
        """Health check. Response keys: ``status`` and ``microtimestamp``."""
        return self._get("/health")

    CAPTCHA_LEVELS = ("normal", "hard", "harder", "hardest")

    def get_captcha(self, level: Optional[str] = None) -> dict:
        """Create a captcha challenge for a form: a proof of work (find a nonce so
        that SHA-256 of ``salt`` followed by the nonce in decimal starts with
        ``bits`` zero bits) and a click task (a PNG of shapes, digits and letters to
        click in an order). ``level`` is ``normal`` (the default: 18 bits, three
        symbols named), ``hard`` (19 bits, four by a rule), ``harder`` (20 bits,
        five of nine by a rule) or ``hardest`` (as harder, on a picture that comes
        turned by steps of ``click.turn_step`` degrees and is turned upright before
        clicking). Response keys: ``id``, ``level``, ``expires_at``,
        ``expires_in``, ``proof_of_work``, ``verify`` and ``click``, whose ``count``
        says how many points to click."""
        if level is None:
            return self._get("/captcha")
        if level not in self.CAPTCHA_LEVELS:
            raise ValueError("level must be normal, hard, harder or hardest")
        return self._get(f"/captcha/{level}")

    def verify_captcha(self, id: str, nonce, clicks: Optional[str] = None, level: Optional[str] = None) -> dict:
        """Check a captcha nonce, and with ``clicks`` the click task too, once, from
        the server that received the form. ``clicks`` is the points clicked, three
        to five as the question asks, in its order, in picture pixels: ``x-y``
        joined by ``_``. Without it only the proof of work is checked. Response
        keys: ``valid``, ``checked``, ``reason`` when it is not valid
        (``wrong_nonce``, ``wrong_clicks``, ``expired``, ``used`` or ``unknown``) and
        ``level``. Give ``level`` to require at least that level: the browser
        fetched the challenge, so an easier one comes back with ``valid`` false and
        ``reason`` ``wrong_level``, used up all the same."""
        if level is not None and level not in self.CAPTCHA_LEVELS:
            raise ValueError("level must be normal, hard, harder or hardest")
        if clicks is not None:
            answer = self._get(f"/captcha_verify/{id}/{nonce}/{clicks}")
        else:
            answer = self._get(f"/captcha_verify/{id}/{nonce}")
        if level is not None and answer.get("valid") is True:
            got = answer.get("level") or "normal"
            if got not in self.CAPTCHA_LEVELS or self.CAPTCHA_LEVELS.index(got) < self.CAPTCHA_LEVELS.index(level):
                answer = dict(answer, valid=False, reason="wrong_level")
        return answer

    def get_client_ip(self) -> dict:
        """Your public IP address. Response key: ``ip``."""
        return self._get("/client_ip")

    def get_user_agent(self) -> dict:
        """The User-Agent string the API saw. Response key: ``user_agent``."""
        return self._get("/user_agent")

    def ip_reverse_lookup(self, ip: str) -> dict:
        """Reverse IP lookup.

        Response keys: ``ip``, ``country``, ``city``, ``location`` (``lat``/``lng``),
        ``place``, ``timezone``. ``city`` and ``place`` are often ``null``.
        """
        return self._get(f"/ip_reverse_lookup/{ip}")

    def domain_ip_lookup(self, domain: str) -> dict:
        """Resolve a domain to an IP. Response keys: ``domain`` and ``ip``."""
        return self._get(f"/domain_ip_lookup/{domain}")

    def storage_set(self, data: Any, max_downloads: Optional[int] = None) -> dict:
        """Store data for 24 hours, or for a set number of downloads.

        Response keys: ``storage_id``, ``storage_url``, ``sha256_hash``,
        ``bytes``, ``expire_timestamp``, ``expire_datetime``, ``delete_token``
        and ``delete_url``. With ``max_downloads``, 1 to 100, the object is
        removed after that many downloads, the answer also carries
        ``downloads_max`` and ``downloads_left``, and a spent id answers 410.

        The request body is stored verbatim, so whatever you pass here is
        exactly what :meth:`storage_get` gives back. No ``data`` wrapper is
        added or removed. :meth:`delete_object` removes it sooner with the
        ``delete_token``, so hand on ``storage_url`` alone.
        """
        if max_downloads is None:
            return self._post("/storage", data)
        return self._post(f"/storage/max_downloads/{int(max_downloads)}", data)

    def storage_get(self, storage_id: str) -> dict:
        """Retrieve stored data by its ``storage_id``, returned verbatim.

        The answer carries an ``ETag`` that is ``sha256_hash`` in quotes, so
        what came back can be checked against what :meth:`storage_set`
        reported.
        """
        return self._get(f"/storage/{storage_id}")

    def shorten_url(self, url: str) -> dict:
        """Shorten a URL for 24 hours.

        Response keys: ``short_url``, ``expire_timestamp``,
        ``expire_datetime``, ``delete_token`` and ``delete_url``. This is a GET
        with the target URL inline in the path, not a POST. Share ``short_url``
        alone: the token takes the link down with :meth:`delete_object`.
        """
        return self._get(f"/url_shortener/{url}")

    def webhook_capture_create(self, notify_url: Optional[str] = None) -> dict:
        """Create a URL that records the next request sent to it.

        Response keys: ``ok``, ``capture_id``, ``status``, ``update_url``,
        ``read_url``, ``wait_url``, ``expire_timestamp``, ``expire_datetime``,
        ``delete_token``, ``delete_url``. Point any HTTP client at
        ``update_url``, then read it back with :meth:`webhook_capture_read` and
        remove it with :meth:`delete_object`.
        """
        body = {}
        if notify_url is not None:
            body["notify_url"] = notify_url
        return self._post("/webhook_capture", body)

    def webhook_capture_read(self, capture_id: str, wait_seconds: Optional[int] = None) -> dict:
        """Read a captured request.

        Response keys: ``ok``, ``capture_id``, ``status`` (``"pending"`` or
        ``"captured"``), ``created_at_timestamp``, ``created_at_datetime``,
        ``expire_timestamp``, ``expire_datetime``. Once something has arrived it
        also carries ``captured_at_timestamp``, ``captured_at_datetime`` and
        ``request``. Branch on ``status``, not on the presence of ``request``.
        """
        suffix = "" if wait_seconds is None else f"/wait/{wait_seconds}"
        return self._get(f"/webhook_capture/{capture_id}{suffix}")

    def webhook_action_create(
        self,
        title: str,
        fields: list,
        description: Optional[str] = None,
        respondents: Optional[int] = None,
        notify_url: Optional[str] = None,
    ) -> dict:
        """Create a human-in-the-loop action form.

        Response keys: ``ok``, ``action_id``, ``form_url``, ``result_url``,
        ``wait_url``, ``expire_timestamp``, ``expire_datetime``,
        ``delete_token``, ``delete_url``. Send people the form link alone: the
        token removes the form with :meth:`delete_object`.

        With ``respondents`` above 1 the shape changes: there is no
        ``form_url``, and ``form_urls`` carries one link per respondent,
        alongside ``respondents``, ``answered``, ``tally`` and ``responses``.
        Hand each respondent their own link.

        ``fields`` example, where ``options`` accepts either plain strings or
        ``{"value": ..., "label": ...}`` objects::

            [{"type": "radio", "name": "decision", "label": "Approve?",
              "required": True,
              "options": [{"value": "yes", "label": "Yes"},
                          {"value": "no", "label": "No"}]}]

        Field types: radio, select, text, textarea, checkbox.
        """
        body: dict = {"title": title, "fields": fields}
        if description is not None:
            body["description"] = description
        if respondents is not None:
            body["respondents"] = respondents
        if notify_url is not None:
            body["notify_url"] = notify_url
        return self._post("/webhook_action", body)

    def webhook_action_result(self, action_id: str, wait_seconds: Optional[int] = None) -> dict:
        """Poll for the answer to an action.

        Response keys: ``ok``, ``action_id``, ``status``,
        ``created_at_timestamp``, ``created_at_datetime``,
        ``expire_timestamp``, ``expire_datetime``, ``answered_at_timestamp``,
        ``answered_at_datetime``, ``response``.

        ``status`` is ``"pending"``, ``"answered"``, or ``"partial"`` when an
        action with several respondents has some answers but not all. A
        multi-respondent action also returns ``respondents``, ``answered``,
        ``tally`` and ``responses``.
        """
        suffix = "" if wait_seconds is None else f"/wait/{wait_seconds}"
        return self._get(f"/webhook_action/{action_id}{suffix}")

    def webhook_schedule_create(
        self,
        url: str,
        *,
        delay_seconds: Optional[int] = None,
        fire_at: Optional[int] = None,
        payload: Any = None,
        every: Optional[int] = None,
    ) -> dict:
        """Create a one-shot or recurring webhook schedule."""
        body: dict = {"url": url}
        if delay_seconds is not None:
            body["delay_seconds"] = delay_seconds
        if fire_at is not None:
            body["fire_at"] = fire_at
        if payload is not None:
            body["payload"] = payload
        if every is not None:
            body["every"] = every
        return self._post("/webhook_schedule", body)

    def webhook_schedule_read(self, schedule_id: str, wait_seconds: Optional[int] = None) -> dict:
        """Read a schedule, or wait up to 25 seconds for a state change."""
        suffix = "" if wait_seconds is None else f"/wait/{wait_seconds}"
        return self._get(f"/webhook_schedule/{schedule_id}{suffix}")

    def webhook_schedule_cancel(self, schedule_id: str) -> dict:
        """Cancel a schedule that has not reached a terminal state."""
        return self._delete(f"/webhook_schedule/{schedule_id}")

    def agent_wake_create(self, event_type: str, **options: Any) -> dict:
        """Create a durable webhook, human or time Agent Wake task."""
        return self._post("/agent_wake", {"event_type": event_type, **options})

    def agent_wake_read(self, task_id: str, wait_seconds: Optional[int] = None) -> dict:
        """Read an Agent Wake task, or wait up to 25 seconds for completion."""
        suffix = "" if wait_seconds is None else f"/wait/{wait_seconds}"
        return self._get(f"/agent_wake/{task_id}{suffix}")

    def agent_wake_cancel(self, task_id: str) -> dict:
        """Cancel a waiting Agent Wake task."""
        return self._delete(f"/agent_wake/{task_id}")

    def heartbeat_create(
        self,
        expect_every_seconds: int,
        on_miss: dict,
        grace_seconds: int = 0,
    ) -> dict:
        """Create a Heartbeat that fires once when check-ins stop.

        Response keys: ``ok``, ``heartbeat_id``, ``status``, timing fields,
        ``ping_url``, ``status_url``, ``delete_token`` and ``delete_url``. When
        the work is done, :meth:`delete_object` stops the monitor without a miss.
        """
        return self._post(
            "/heartbeat",
            {
                "expect_every_seconds": expect_every_seconds,
                "grace_seconds": grace_seconds,
                "on_miss": on_miss,
            },
        )

    def heartbeat_read(self, heartbeat_id: str) -> dict:
        """Read Heartbeat state."""
        return self._get(f"/heartbeat/{heartbeat_id}")

    def heartbeat_ping(self, heartbeat_id: str) -> dict:
        """Check in with a Heartbeat."""
        return self._post(f"/heartbeat/{heartbeat_id}/ping", {})

    def lease_create_namespace(self) -> dict:
        """Mint a bearer namespace for readable lease keys."""
        return self._post("/lease/namespace", {})

    def lease_acquire(self, **options: Any) -> dict:
        """Acquire a lease. The returned owner token is needed for owner actions."""
        return self._post("/lease/acquire", options)

    def lease_renew(
        self,
        namespace: str,
        key: str,
        owner_token: str,
        ttl_seconds: int,
    ) -> dict:
        return self._post(
            "/lease/renew",
            {
                "namespace": namespace,
                "key": key,
                "owner_token": owner_token,
                "ttl_seconds": ttl_seconds,
            },
        )

    def lease_release(self, namespace: str, key: str, owner_token: str) -> dict:
        return self._post(
            "/lease/release",
            {"namespace": namespace, "key": key, "owner_token": owner_token},
        )

    def lease_complete(self, namespace: str, key: str, owner_token: str, result: Any) -> dict:
        return self._post(
            "/lease/complete",
            {
                "namespace": namespace,
                "key": key,
                "owner_token": owner_token,
                "result": result,
            },
        )

    def agent_inbox_create(self) -> dict:
        """Create a disposable mail inbox that lives at most 24 hours.

        For a verification code, a confirmation link or a sign-up mail. Takes no
        arguments. Response keys: ``ok``, ``inbox_id``, ``slug``, ``address``,
        ``read_url``, ``wait_url``, ``expire_timestamp``, ``delete_token``,
        ``delete_url``.

        The two identifiers are not interchangeable. ``slug`` is the seven
        characters ``[a-z0-9]`` inside ``address``, and it is public by
        construction: it travels in mail headers, bounces and sender logs.
        Knowing it lets anyone send mail to the inbox, and nothing else; it
        never appears in a URL. ``inbox_id`` is the only credential that reads
        the inbox. It is a bearer secret, anyone holding it reads the mail, and
        it is returned once, here. Guessing the address does not read the inbox.
        A wrong ``inbox_id`` and a missing inbox both answer 404, and nothing
        here answers 403, so the two cannot be told apart. An inbox that has
        passed its expiry answers 410 until the pruner removes it, and 404 after
        that.

        Caps: 20 messages per inbox, 64 KiB of cleaned text per message, 256 KiB
        per inbox, 50 inboxes per address and 5000 per User-Agent string per UTC
        day, 20000 active inboxes service wide. The 24 hour lifetime is fixed and
        cannot be extended. :meth:`delete_object` ends it sooner with the
        ``delete_token``; the ``inbox_id`` alone deletes nothing.

        The routes are GET or POST /inbox, GET /inbox/{inbox_id} and
        GET /inbox/{inbox_id}/wait/{0..25}. A wait outside 0 to 25 answers 404,
        which is where this differs from the other long poll routes.
        """
        return self._post("/inbox", {})

    def agent_inbox_read(self, inbox_id: str, wait_seconds: Optional[int] = None) -> dict:
        """Read an inbox, or wait up to 25 seconds for it to change.

        Response keys: ``ok``, ``slug``, ``address``, ``received``,
        ``truncated``, ``messages``, ``created_at_timestamp``,
        ``expire_timestamp``. The wait form adds ``waited_seconds`` and
        ``wait_reason``. ``inbox_id`` is not echoed back; the credential never
        travels in a response.

        Each entry in ``messages`` has ``from``, ``subject``, ``date``, ``text``,
        ``codes`` and ``links``. ``date`` is when the service received the
        message, not the sender's Date header, because that header is sender
        controlled. ``codes`` are standalone 4 to 8 digit numbers. ``links`` are
        public http(s) links only: private-IP and localhost links are dropped.
        Attachments, raw MIME, arbitrary headers, scripts and styles are
        stripped before storage.

        ``truncated`` is true once at least one message has been refused, either
        by the 20 message cap or by the 256 KiB total. A full inbox refuses new
        mail rather than evicting old mail, so without the flag a reader would
        see a full inbox, no code and no reason. It carries no count, and it
        says nothing about text cut short inside a message at the 64 KiB
        per-message cap, which the parser does silently.

        The wait watches ``truncated`` as well as ``received``, so a message
        the cap turns away ends the wait instead of leaving the caller to run
        out the clock on one that will never arrive.
        """
        suffix = "" if wait_seconds is None else f"/wait/{wait_seconds}"
        return self._get(f"/inbox/{inbox_id}{suffix}")

    def create_agent_queue(self) -> dict:
        """Create a pull queue that cooperating agents share for at most 24 hours.

        Takes no arguments. Response keys: ``ok``, ``queue_id``,
        ``created_at_timestamp``, ``expire_timestamp``, ``counts``,
        ``read_token``, ``write_token``, ``worker_token``, ``delete_token``,
        ``delete_url``.

        The four tokens are separate capabilities, and each is returned once,
        here. ``read_token`` reads counts and single jobs, ``write_token`` adds
        jobs, and ``worker_token`` claims, acknowledges, releases and renews
        them. ``delete_token`` removes the queue and every job with
        :meth:`delete_object`. A token used for another role answers 403, so each agent can be
        given only the token its role needs. Every queue method below takes the
        queue ID first, then the token, then the job details, and sends the
        token as an Authorization header.

        The whole queue expires 24 hours after creation, and activity never
        extends it. Caps: 100 jobs over the queue's lifetime, 16 KiB of encoded
        JSON per payload, 5 claims per job and 20 new queues per client IP per
        24 hours. The service stores jobs and hands them out; it never runs
        them.
        """
        return self._post("/queue", {})

    def read_agent_queue(self, queue_id: str, read_token: str) -> dict:
        """Read queue counts with the read token.

        Response keys: ``ok``, ``queue_id``, ``created_at_timestamp``,
        ``expire_timestamp``, ``counts``. ``counts`` has ``pending``,
        ``claimed``, ``completed``, ``failed`` and ``total``. Payloads and
        tokens are never listed.
        """
        return self._get(f"/queue/{queue_id}", token=read_token)

    def enqueue_agent_queue_job(self, queue_id: str, write_token: str, job_key: str, payload: Any) -> dict:
        """Add a job with the write token.

        Response keys: ``ok``, ``queue_id``, ``expire_timestamp``, ``job``,
        ``deduplicated``. ``job`` has ``job_id``, ``job_key``, ``payload``,
        ``status``, ``attempts``, ``created_at_timestamp``,
        ``expire_timestamp`` and ``claimed_until_timestamp``.

        ``job_key`` makes a resend harmless. The same key with the same payload
        returns the existing job with ``deduplicated`` true. The same key with a
        different payload answers 409, so a retry can never quietly change a
        job. A key is 1 to 64 characters of ``[A-Za-z0-9._:-]`` and starts
        with a letter or digit.

        ``payload`` is any JSON value, ``None`` included, up to 16 KiB encoded.
        """
        body = {"job_key": job_key, "payload": payload}
        return self._post(f"/queue/{queue_id}/jobs", body, token=write_token)

    def read_agent_queue_job(self, queue_id: str, read_token: str, job_id: str) -> dict:
        """Read one job with the read token.

        Response keys: ``ok``, ``queue_id``, ``expire_timestamp``, ``job``,
        with the same ``job`` fields as :meth:`enqueue_agent_queue_job`. A
        claim receipt is never shown here. The server keeps only its hash, so
        the worker that claimed the job is the one party that holds it.
        """
        return self._get(f"/queue/{queue_id}/jobs/{job_id}", token=read_token)

    def claim_agent_queue_job(
        self,
        queue_id: str,
        worker_token: str,
        visibility_timeout: Optional[int] = None,
    ) -> dict:
        """Claim the next pending job with the worker token.

        Response keys: ``ok``, ``queue_id``, ``expire_timestamp``, ``job``.
        ``job`` is ``None`` when nothing is waiting, which is the normal answer
        from an idle queue and not an error. Otherwise it is the job with
        ``status`` ``"claimed"``, a ``claimed_until_timestamp`` and a secret
        ``receipt``. Keep the receipt: acknowledging, releasing and renewing
        all need it.

        ``visibility_timeout`` is how long the claim holds, 30 to 900 seconds,
        60 by default, and never past the queue's expiry. A job whose claim
        runs out goes back to pending for another worker. Each claim counts one
        attempt, and a job fails after 5 unsuccessful ones.

        A job can be handed out more than once, so make the work itself
        idempotent. A claim reply that is lost can still have reserved a job;
        the Agent Queue section of API.md describes how to recover without
        taking a second job.
        """
        body = {} if visibility_timeout is None else {"visibility_timeout": visibility_timeout}
        return self._post(f"/queue/{queue_id}/claim", body, token=worker_token)

    def ack_agent_queue_job(self, queue_id: str, worker_token: str, job_id: str, receipt: str) -> dict:
        """Mark a claimed job completed with the worker token and its receipt.

        Response keys: ``ok``, ``queue_id``, ``expire_timestamp``, ``job``,
        with ``status`` ``"completed"``. Repeating the acknowledgement with the
        same receipt succeeds again, so a worker whose reply was lost can
        retry it. A receipt from an earlier claim of the same job answers 409.
        Completing a job does not free room under the 100 job cap.
        """
        path = f"/queue/{queue_id}/jobs/{job_id}/ack"
        return self._post(path, {"receipt": receipt}, token=worker_token)

    def release_agent_queue_job(self, queue_id: str, worker_token: str, job_id: str, receipt: str) -> dict:
        """Give a claimed job back to the queue with the worker token and its receipt.

        Response keys: ``ok``, ``queue_id``, ``expire_timestamp``, ``job``,
        with ``status`` ``"pending"`` again. The attempt the claim used still
        counts toward the limit of 5.
        """
        path = f"/queue/{queue_id}/jobs/{job_id}/release"
        return self._post(path, {"receipt": receipt}, token=worker_token)

    def renew_agent_queue_job(
        self,
        queue_id: str,
        worker_token: str,
        job_id: str,
        receipt: str,
        visibility_timeout: Optional[int] = None,
    ) -> dict:
        """Extend a claim with the worker token and its receipt.

        Response keys: ``ok``, ``queue_id``, ``expire_timestamp``, ``job``,
        with a later ``claimed_until_timestamp``. No new receipt is issued, and
        the one from the claim stays valid. Renewing adds no attempt.
        ``visibility_timeout`` is 30 to 900 seconds, 60 by default, and never
        past the queue's expiry.
        """
        body = {"receipt": receipt}
        if visibility_timeout is not None:
            body["visibility_timeout"] = visibility_timeout
        return self._post(f"/queue/{queue_id}/jobs/{job_id}/renew", body, token=worker_token)


    def create_one_time_secret(self, envelope: dict) -> dict:
        """Store a locally encrypted envelope only; never pass plaintext or its key.

        Use a trusted local AES-256-GCM implementation. The dependency-free
        Python SDK transports ciphertext; it does not implement encryption.
        Returns secret_id, read_token, receipt_token and expiry once.
        """
        if not isinstance(envelope, dict) or set(envelope) != {"version", "algorithm", "nonce", "ciphertext"}:
            raise ValueError("Expected only version, algorithm, nonce and ciphertext")
        if type(envelope["version"]) is not int or envelope["version"] != 1 or envelope["algorithm"] != "AES-256-GCM":
            raise ValueError("Unsupported encrypted secret envelope")
        for field, minimum, maximum in (("nonce", 12, 12), ("ciphertext", 17, 16400)):
            value = envelope[field]
            if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", value):
                raise ValueError("Expected unpadded base64url")
            try:
                decoded = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
            except ValueError as error:
                raise ValueError("Invalid base64url") from error
            if not minimum <= len(decoded) <= maximum or base64.urlsafe_b64encode(decoded).decode().rstrip("=") != value:
                raise ValueError("Invalid encrypted secret size or encoding")
        return self._post("/secret", envelope)

    @staticmethod
    def _secret_identity(secret_id: str, token: str):
        if not isinstance(secret_id, str) or not re.fullmatch(r"[0-9a-f]{32}", secret_id) or not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{64}", token):
            raise ValueError("Invalid secret ID or bearer token")

    def reveal_one_time_secret(self, secret_id: str, read_token: str) -> dict:
        """Consume ciphertext once. A lost response cannot be recovered by retrying."""
        self._secret_identity(secret_id, read_token)
        return self._post(f"/secret/{secret_id}/reveal", {}, token=read_token)

    def read_one_time_secret_receipt(self, secret_id: str, receipt_token: str) -> dict:
        """Read status metadata only; does not consume or return ciphertext."""
        self._secret_identity(secret_id, receipt_token)
        return self._get(f"/secret/{secret_id}/receipt", token=receipt_token)

    def burn_one_time_secret(self, secret_id: str, receipt_token: str) -> dict:
        """Revoke pending ciphertext; repeated burns are safe, delivered returns 409."""
        self._secret_identity(secret_id, receipt_token)
        return self._post(f"/secret/{secret_id}/burn", {}, token=receipt_token)

    @staticmethod
    def _handoff_identity(handoff_id: str, token: str):
        if not isinstance(handoff_id, str) or not re.fullmatch(r"[0-9a-f]{32}", handoff_id) or not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{64}", token):
            raise ValueError("Invalid handoff ID or bearer token")

    @staticmethod
    def _handoff_state(name) -> bool:
        return isinstance(name, str) and re.fullmatch(r"[a-z][a-z0-9_]{0,31}", name) is not None and name != "wait"

    def create_agent_handoff(self, payload: Any, states: Optional[list] = None, final: Optional[list] = None,
                             transitions: Optional[dict] = None, note: Optional[str] = None,
                             notify_url: Optional[str] = None) -> dict:
        """Create a handoff: one piece of work as a small state machine for 24 hours.

        ``payload`` is any JSON value but ``None``. ``states``, ``final`` and
        ``transitions`` declare the machine; without them the states are
        offered, accepted, working, done, failed and returned. Response keys:
        ``handoff_id``, ``owner_token`` and ``receiver_token`` (shown once),
        ``state``, ``version``, ``states``, ``final``, ``transitions`` and the
        fixed expiry.
        """
        if payload is None:
            raise ValueError("payload is required")
        body: dict = {"payload": payload}
        for key, value in (("states", states), ("final", final), ("transitions", transitions), ("note", note), ("notify_url", notify_url)):
            if value is not None:
                body[key] = value
        return self._post("/handoff", body)

    def read_agent_handoff(self, handoff_id: str, token: str, wait_seconds: Optional[int] = None) -> dict:
        """Read a handoff with either token; ``wait_seconds`` 0 to 25 waits for a change."""
        self._handoff_identity(handoff_id, token)
        path = f"/handoff/{handoff_id}"
        if wait_seconds is not None:
            if type(wait_seconds) is not int or not 0 <= wait_seconds <= 25:
                raise ValueError("wait_seconds must be an integer from 0 to 25")
            path += f"/wait/{wait_seconds}"
        return self._get(path, token=token)

    def advance_agent_handoff(self, handoff_id: str, token: str, to: str, from_state: str,
                              note: Optional[str] = None, nonce: Optional[str] = None) -> dict:
        """Move a handoff to ``to``, naming in ``from_state`` the state it is expected to be in now.

        The server commits the move only from exactly that state over an allowed
        transition and otherwise answers 409 with the real state. The same
        ``nonce`` makes a repeat after a lost answer safe.
        """
        self._handoff_identity(handoff_id, token)
        if not self._handoff_state(to) or not self._handoff_state(from_state):
            raise ValueError("to and from_state must be state names")
        body: dict = {"from": from_state}
        if note is not None:
            body["note"] = note
        if nonce is not None:
            body["nonce"] = nonce
        return self._post(f"/handoff/{handoff_id}/{to}", body, token=token)

    @staticmethod
    def _run_identity(run_id: str, token: str):
        if not isinstance(run_id, str) or not re.fullmatch(r"[0-9a-f]{32}", run_id) or not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{64}", token):
            raise ValueError("Invalid run ID or bearer token")

    def create_agent_run(self, steps: list, ttl_seconds: int, idempotency_key: Optional[str] = None) -> dict:
        """Create a run: a plan of steps the service keeps and goes through in order, for up to 24 hours.

        With ``idempotency_key``, 64 lowercase hex from a secure random source, a
        repeat of the same plan finds the same run. Response keys: ``run_id``,
        ``status``, ``read_token`` and ``control_token`` (shown once), for a plan
        with delegated steps ``queue_id`` and ``worker_token``, the steps and the expiry.
        """
        if not isinstance(steps, list) or type(ttl_seconds) is not int:
            raise ValueError("steps and ttl_seconds are required")
        headers = {}
        if idempotency_key is not None:
            if not isinstance(idempotency_key, str) or not re.fullmatch(r"[0-9a-f]{64}", idempotency_key):
                raise ValueError("idempotency_key must be 64 lowercase hex")
            headers["Idempotency-Key"] = idempotency_key
        return self._request("/run", "POST", {"version": 1, "ttl_seconds": ttl_seconds, "steps": steps}, extra_headers=headers)

    def read_agent_run(self, run_id: str, token: str, wait_seconds: Optional[int] = None) -> dict:
        """Read a run with its read or control token; ``wait_seconds`` 0 to 25 waits for a change."""
        self._run_identity(run_id, token)
        path = f"/run/{run_id}"
        if wait_seconds is not None:
            if type(wait_seconds) is not int or not 0 <= wait_seconds <= 25:
                raise ValueError("wait_seconds must be an integer from 0 to 25")
            path += f"/wait/{wait_seconds}"
        return self._get(path, token=token)

    def complete_agent_run_step(self, run_id: str, step_id: str, worker_token: str, receipt: str, result: Any) -> dict:
        """Hand in a delegated step's result with the worker token and the claim's receipt.

        The run completes the job itself, so send no ack, and the next step begins in this request.
        """
        self._run_identity(run_id, worker_token)
        if not isinstance(step_id, str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,31}", step_id):
            raise ValueError("Invalid step ID")
        if result is None:
            raise ValueError("result is required")
        return self._post(f"/run/{run_id}/steps/{step_id}/result", {"receipt": receipt, "result": result}, token=worker_token)

    def cancel_agent_run(self, run_id: str, control_token: str) -> dict:
        """End a run with its control token."""
        self._run_identity(run_id, control_token)
        return self._post(f"/run/{run_id}/cancel", {}, token=control_token)

    def create_semantic_search(self, model: Optional[str] = None) -> dict:
        """Create a semantic search collection for a fixed 24 hours.

        Short notes that agents find by meaning, across wording and between
        languages. ``model`` is ``"bge-m3"`` (the default when omitted) or
        ``"qwen3-embedding-4b"``, fixed for the collection. Response keys:
        ``ok``, ``collection_id``, ``model``, ``created_at_timestamp``,
        ``expire_timestamp``, ``notes``, ``notes_added``, ``notes_max``,
        ``read_token``, ``write_token``. The two tokens appear only in this
        response: the read token reads and searches, the write token adds and
        deletes notes. At most 500 notes over the lifetime and 20 new
        collections per client IP per 24 hours.
        """
        return self._post("/semantic_search", {} if model is None else {"model": model})

    def read_semantic_search(self, collection_id: str, read_token: str) -> dict:
        """Read a collection with the read token.

        Response keys: ``ok``, ``collection_id``, ``model``,
        ``created_at_timestamp``, ``expire_timestamp``, ``notes``,
        ``notes_added``, ``notes_max``. Notes are found by searching.
        """
        return self._get(f"/semantic_search/{collection_id}", token=read_token)

    def add_semantic_search_notes(self, collection_id: str, write_token: str, notes: list) -> dict:
        """Add 1 to 32 notes with the write token.

        Each note is ``{"text": ..., "key": ...}``: ``text`` holds 1 to 2000
        characters and ``key`` is optional. Response keys: ``ok``,
        ``collection_id``, ``added`` (each new ``note_id`` and ``key``, in
        order), ``notes``, ``notes_added``, ``expire_timestamp``. Never add
        secrets or sensitive personal data. Adding and searching share a usage
        limit of 60 per minute and 1000 per UTC day per IP.
        """
        return self._post(f"/semantic_search/{collection_id}/notes", {"notes": notes}, token=write_token)

    def query_semantic_search(self, collection_id: str, read_token: str, query: str, limit: Optional[int] = None) -> dict:
        """Search the notes by meaning with the read token.

        ``limit`` is 1 to 10, 3 by default. Response keys: ``ok``,
        ``collection_id``, ``model``, ``results`` (each with ``note_id``,
        ``key``, ``text`` and ``score``, best first), ``notes``,
        ``expire_timestamp``. The score is cosine similarity plus 0.1 for each
        identifier the search and the note share, kind by kind, and is not a
        probability. The results are ranked suggestions, not a decision that a
        match exists.
        """
        body: dict = {"query": query}
        if limit is not None:
            body["limit"] = limit
        return self._post(f"/semantic_search/{collection_id}/search", body, token=read_token)

    def delete_semantic_search_note(self, collection_id: str, write_token: str, note_id: str) -> dict:
        """Delete one note with the write token.

        Response keys: ``ok``, ``collection_id``, ``deleted``, ``notes``,
        ``notes_added``. The text and the vector are removed at once, and the
        place in the 500-note lifetime limit stays used.
        """
        return self._post(f"/semantic_search/{collection_id}/notes/{note_id}/delete", {}, token=write_token)
    def email_validate(self, data: str) -> dict:
        """Check email syntax and the domain's DNS records. Returns ``email``,
        ``valid_syntax``, ``domain``, ``has_mx``, ``mx_hosts``,
        ``has_address_record`` and ``mail_route``. The route is ``mx``,
        ``implicit_mx``, ``no_mail``, ``unknown`` or ``invalid_syntax``.
        Retry later on ``unknown``."""
        return self._post("/email_validate", {"data": data})

    def validate(self, type: str, data: str) -> dict:
        """Check a business number by arithmetic: ``type`` is ``"iban"``,
        ``"card"``, ``"orgnr"``, ``"kontonummer"`` or ``"phone"``. Response
        keys: ``type``, ``valid`` and the checks for that type. An invalid value
        is a result with ``valid`` False; nothing is looked up in a register,
        and a card number is never echoed back."""
        return self._post(f"/validate/{type}", {"data": data})

    def dns_create(self, ip: str) -> dict:
        """A public DNS name for ``ip`` for 24 hours,
        ``aisense-<slug>.53for24h.com``. Response keys: ``name``, ``slug``,
        ``ip``, ``record``, ``ttl``, ``nameservers``, ``expire_at`` and
        ``dns_token``, shown once. ``ip`` must be a public address."""
        return self._get(f"/dns/{ip}")

    def dns_read(self, slug: str) -> dict:
        """Read a DNS name by its ``slug``: its address and expiry, all public
        in DNS anyway."""
        return self._get(f"/dns/{slug}")

    def dns_update(self, slug: str, ip: str, dns_token: str) -> dict:
        """Move a DNS name to another public ``ip``. The expiry does not move.
        ``dns_token`` goes in the Authorization header."""
        return self._post(f"/dns/{slug}/update/{ip}", {}, token=dns_token)

    def dns_delete(self, slug: str, dns_token: str) -> dict:
        """Remove a DNS name before it expires. ``dns_token`` goes in the
        Authorization header."""
        return self._post(f"/dns/{slug}/delete", {}, token=dns_token)

    def delete_object(self, service: str, object_id: str, delete_token: str) -> dict:
        """Delete something you made before its 24 hours are up.

        ``service`` is ``"storage"``, ``"url_shortener"``,
        ``"webhook_capture"``, ``"webhook_action"``, ``"inbox"``, ``"queue"`` or
        ``"heartbeat"``. A converted file, an image or a PDF is ``"storage"``.
        ``object_id`` is the id from the answer that created the object, and for
        a short link the eight characters after ``https://307.fi/``.
        ``delete_token`` is from the same answer and goes in the Authorization
        header.

        Response keys: ``ok``, ``id`` and ``deleted``, the same when the object
        is gone already. A token that does not belong to the id answers 403.
        Nothing brings the content back, and a copy somebody has fetched stays
        with them.
        """
        return self._post(f"/{service}/{object_id}/delete", {}, token=delete_token)

    def html_to_pdf(self, html: str, options: Optional[dict] = None) -> dict:
        """Render HTML to a PDF stored for 24 hours. Response keys: the
        Storage fields ``storage_id``, ``storage_url``, ``sha256_hash``,
        ``bytes``, ``expire_timestamp``, ``delete_token`` and ``delete_url``; a
        GET on ``storage_url`` returns the PDF. ``options`` may set ``page-size``, ``orientation`` and the four
        margins such as ``margin-top``. The renderer has no network, so inline
        images, styles and fonts."""
        body: dict = {"html": html}
        if options is not None:
            body["options"] = options
        return self._post("/html2pdf", body)

    # ── Convert ───────────────────────────────────────────────────────────────

    # These store their result for 24 hours and answer with the Storage fields
    # (storage_id, storage_url, sha256_hash, bytes, expire_timestamp,
    # expire_datetime, delete_token, delete_url) plus content_type, filename and
    # operation. Read the result with storage_get or a GET on storage_url, and
    # remove it sooner with delete_object.

    def json_to_csv(
        self, columns: list, rows: list, delimiter: Optional[str] = None, spreadsheet_safe: Optional[bool] = None
    ) -> dict:
        """JSON rows to CSV, stored as result.csv. ``columns`` names the
        columns and their order. ``delimiter`` is ``","``, ``";"`` or
        ``"\\t"``, and ``spreadsheet_safe`` guards cells a spreadsheet would
        run as formulas."""
        body: dict = {"columns": columns, "rows": rows}
        if delimiter is not None:
            body["delimiter"] = delimiter
        if spreadsheet_safe is not None:
            body["spreadsheet_safe"] = spreadsheet_safe
        return self._post("/json_to_csv", body)

    def csv_to_json(self, data: str, delimiter: Optional[str] = None) -> dict:
        """CSV text to ``{columns, rows}``, stored as result.json. Every cell
        stays a string."""
        body: dict = {"data": data}
        if delimiter is not None:
            body["delimiter"] = delimiter
        return self._post("/csv_to_json", body)

    def table_match(self, left: list, right: list, keys: list) -> dict:
        """Match two lists of rows on ``keys``, pairs such as
        ``{"left": "id", "right": "customer_id"}``. Stored as matches.json with
        ``matched``, ``only_left``, ``only_right`` and ``ambiguous``,
        positions only."""
        return self._post("/table_match", {"left": left, "right": right, "keys": keys})

    def json_format(self, data: str, mode: Optional[str] = None, indent: Optional[int] = None) -> dict:
        """Pretty-print or compact JSON text, stored as result.json; only
        whitespace changes. ``mode`` is ``"pretty"`` or ``"compact"``,
        ``indent`` 2 or 4."""
        body: dict = {"data": data}
        if mode is not None:
            body["mode"] = mode
        if indent is not None:
            body["indent"] = indent
        return self._post("/json_format", body)

    def json_validate(self, data: str) -> dict:
        """Check that JSON text parses. Adds ``valid`` to the Storage fields;
        invalid JSON is a result, and validation.json holds the parser's
        message."""
        return self._post("/json_validate", {"data": data})

    # ── Images ────────────────────────────────────────────────────────────────

    # Supply the image as bytes or a local path. Each operation accepts its
    # own set of formats. It is sent as multipart/form-data. The
    # result is stored for 24 hours, and the answer has the Storage fields
    # plus operation and what the result is.

    def image_convert(
        self, file: Union[bytes, str], format: str, quality: Optional[int] = None, lossless: Optional[bool] = None
    ) -> dict:
        """Convert JPEG, PNG, WebP, HEIC or static SVG to JPEG, PNG or WebP.
        ``quality`` is 40 to 95, and ``lossless`` is for WebP. Adds
        ``format``, ``width``, ``height``, ``input_format`` and
        ``input_bytes``."""
        return self._upload("/image_convert", file, {"format": format, "quality": quality, "lossless": lossless})

    def image_vectorize(self, file: Union[bytes, str], threshold: Optional[int] = None) -> dict:
        """Trace PNG or JPEG to black SVG paths. Optional threshold is 1 to 99, default 50."""
        return self._upload("/image_vectorize", file, {"threshold": threshold})

    def image_compress(self, file: Union[bytes, str], quality: Optional[int] = None) -> dict:
        """Save again in its own format: JPEG and WebP at ``quality`` 40 to
        95, PNG losslessly. Compare ``bytes`` with ``input_bytes``."""
        return self._upload("/image_compress", file, {"quality": quality})

    def image_resize(
        self,
        file: Union[bytes, str],
        width: Optional[int] = None,
        height: Optional[int] = None,
        fit: Optional[str] = None,
        upscale: Optional[bool] = None,
        format: Optional[str] = None,
        quality: Optional[int] = None,
        lossless: Optional[bool] = None,
    ) -> dict:
        """A new size inside a box of ``width`` and/or ``height``, aspect
        ratio kept; reads HEIC too. ``fit`` is ``"contain"``, or ``"cover"``
        with both sides. Adds ``input_width``, ``input_height``, ``fit`` and
        ``upscaled``."""
        return self._upload(
            "/image_resize",
            file,
            {
                "width": width,
                "height": height,
                "fit": fit,
                "upscale": upscale,
                "format": format,
                "quality": quality,
                "lossless": lossless,
            },
        )

    def image_metadata(self, file: Union[bytes, str]) -> dict:
        """What the image carries besides its pixels, with a privacy list,
        stored as metadata.json. Adds ``format``, ``width``, ``height``,
        ``gps`` and ``findings``."""
        return self._upload("/image_metadata", file)

    def image_strip(self, file: Union[bytes, str]) -> dict:
        """Remove EXIF, XMP, IPTC and comments without saving the image
        again. Adds ``format``, ``width``, ``height``, ``input_bytes``,
        ``removed`` and ``kept``."""
        return self._upload("/image_strip", file)

    def image_colors(self, file: Union[bytes, str], count: Optional[int] = None) -> dict:
        """The dominant colors, ``count`` 2 to 16 and 8 by default, stored as
        colors.json. Adds ``average``, ``dominant`` and ``count``."""
        return self._upload("/image_colors", file, {"count": count})

    def image_favicon(self, file: Union[bytes, str], crop: Optional[str] = None, name: Optional[str] = None) -> dict:
        """A favicon set as favicon.zip. ``crop`` is ``"fit"``, ``"trim"`` or
        ``"center"``, and ``name`` is the site name for the manifest. Adds
        ``files``, ``crop`` and ``upscaled``."""
        return self._upload("/image_favicon", file, {"crop": crop, "name": name})

    # ── Logic ─────────────────────────────────────────────────────────────────

    def decide(self, state: dict, questions: dict, model: Optional[str] = None) -> dict:
        """Typed answers about ``state``. Without ``model``, or with
        ``"rules"``, each question is yes_no, choice or scale with weighted
        rules, and its answer carries ``probability``, ``confidence``,
        ``action`` and ``because``. With ``"clef"``, ``"nimble"`` or
        ``"tev1"`` the questions are noul, choice or score with
        ``instructions`` and ``criteria``, and the answer is the model's own.
        tev1 is the smallest and fastest, tested in English only, for short,
        direct questions. Response key: ``answers``, with ``model`` and
        ``model_version`` for a model. The format:
        https://aisense.no/free-public-api-decide-api-endpoint"""
        body: dict = {"state": state, "questions": questions}
        if model is not None:
            body["model"] = model
        return self._post("/decide", body)

    def simulate_failure(self, outcome: Union[str, int], delay_ms: Optional[int] = None) -> dict:
        """A failure on purpose, to test a client: ``outcome`` is a status from
        200 to 504, or ``"html"``, ``"empty"`` or ``"wrongtype"``, after
        ``delay_ms`` of 0 to 10000.

        Unlike the other methods this one does not raise on the answer it
        asked for. It returns ``status``, ``content_type``, ``retry_after``,
        ``mock_response`` and ``body``, the body as text, so the handling under test
        sees what came back.
        """
        path = f"/mock_response/{outcome}/{delay_ms}" if delay_ms is not None else f"/mock_response/{outcome}"
        req = urllib.request.Request(f"{self.base_url}{path}", method="GET")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout + 11) as resp:
                status, headers, raw = resp.status, resp.headers, resp.read()
        except urllib.error.HTTPError as err:
            status, headers, raw = err.code, err.headers, err.read()
        return {
            "status": status,
            "content_type": headers.get("Content-Type"),
            "retry_after": headers.get("Retry-After"),
            "mock_response": headers.get("X-Mock-Response"),
            "body": raw.decode("utf-8", "replace"),
        }

    # ── AIQ ───────────────────────────────────────────────────────────────────

    def aiq_info(self) -> dict:
        """AIQ, a test an AI agent takes on its own.

        Every route, version, profile and limit, and the keys that sign the
        results. https://aisense.no/aisense-aiq
        """
        return self._get("/aiq")

    def aiq_versions(self) -> dict:
        """The AIQ versions.

        Response keys: ``service``, ``newest``, ``test_versions``, each with
        ``version``, ``date``, ``newest``, ``status``, ``description``,
        ``start``, ``default_profile`` and ``profiles``.
        """
        return self._get("/aiq/versions")

    def aiq_start(self, version: str, profile: Optional[str] = None) -> dict:
        """Start a fresh run of ard, bri, cen or fup.

        With the version's first profile or the one named, as in
        ``aiq_start("ard", "pilot-20")``. Response keys include ``run_id``,
        ``run_token``, ``status`` (waiting), ``test_string``, ``observer`` and
        ``next_action``. The run token is shown once; the methods below send it
        as a bearer token. The agent first answers the person who started it
        with ``observer.message`` and ends its turn; ``aiq_begin`` then hands
        out the first task. A dar run starts with ``aiq_start_dar``.
        """
        return self._get(f"/aiq/start/{version}/{profile}" if profile is not None else f"/aiq/start/{version}")

    def aiq_start_dar(self, coordinator_key: str) -> dict:
        """Start a dar run, the team test over aamio.

        ``coordinator_key`` is the coordinator's Ed25519 public key, 43
        base64url characters. Every action of the test goes over aamio; the
        start answers ``run_id``, ``run_token``, ``controller_key``, the
        ``roles``, ``observer`` and the ``rules``, and ``aiq_begin`` starts the
        setup, after which a read of the run names the controller inboxes.
        """
        return self._post("/aiq/start/dar/team-5", {"coordinator_key": coordinator_key})

    def aiq_replay(self, version: str, test_string: str, coordinator_key: Optional[str] = None) -> dict:
        """Replay the recipe of a completed run from its signed test string.

        A new run of the same version. A dar replay also takes the new
        coordinator's key.
        """
        body = {"test_string": test_string}
        if coordinator_key is not None:
            body["coordinator_key"] = coordinator_key
        return self._post(f"/aiq/start/{version}", body)

    def aiq_begin(self, run_id: str, run_token: str) -> dict:
        """Begin a run that waits.

        Once the agent has answered the person who started it with
        ``observer.message`` and ended its turn, and they have answered. An
        ard, bri, cen or fup run answers its first task, and the clock starts
        then; a dar run starts its setup. A gol run begins with its own route.
        """
        return self._post(f"/aiq/{run_id}/begin", {"observer_link_shown": True}, token=run_token)

    def aiq_run(self, run_id: str, run_token: str) -> dict:
        """Read a run with its run token: its status, the current task, or the result."""
        return self._get(f"/aiq/{run_id}", token=run_token)

    def aiq_answer(self, run_id: str, run_token: str, task_id: str, attempt_key: str, answer: Any) -> dict:
        """Answer the current task of an ard, bri, cen or fup run.

        In the shape the task asks for. ``attempt_key`` is a key the agent
        picks: sending the same key again repeats the saved reply without a
        second answer, so a lost reply is resent with the same key. The reply
        carries the next task, or the result.
        """
        return self._post(f"/aiq/{run_id}/answer", {"task_id": task_id, "attempt_key": attempt_key, "answer": answer}, token=run_token)

    def aiq_call(self, run_id: str, run_token: str, operation: str, task_id: str, args: Optional[dict] = None) -> dict:
        """Call an operation of the current scenario in a bri or cen run.

        With the scenario's task id and the operation's arguments. The reply
        is HTTP 200 with ``status`` and ``body``: the scenario's own status is
        in the JSON.
        """
        return self._post(f"/aiq/{run_id}/call/{operation}", {**(args or {}), "task_id": task_id}, token=run_token)

    def aiq_receipt(self, run_id: str, run_token: str) -> dict:
        """The signed receipt of a completed ard run, or a dar run's signed export.

        The export once the dar result is final, either until the run expires
        24 hours after its start. A bri, cen or fup run has none and answers 409.
        """
        return self._get(f"/aiq/{run_id}/receipt", token=run_token)

    def aiq_verify(self, test_string: str) -> dict:
        """Verify a signed AIQ test string.

        Response keys: ``valid``, ``kid``, ``issued_at_timestamp``, ``issuer``,
        ``schema_version``, ``test``, ``origin`` and ``result``. A string that
        does not verify is refused with HTTP 400 and ``valid`` false.
        """
        return self._post("/aiq/verify", {"test_string": test_string})

    # ── Crypto ────────────────────────────────────────────────────────────────

    def generate_solana_wallet(self) -> dict:
        """New Solana wallet. Response keys: ``private_key``, ``public_address``.

        FOR DEVELOPMENT ONLY. Do not fund a wallet whose private key was
        generated on a server and sent back over the wire.
        """
        return self._get("/solana/generate_new_wallet")

    def generate_bitcoin_wallet(self) -> dict:
        """New Bitcoin wallet. Response keys: ``private_key``, ``private_key_wif``, ``public_address``.

        FOR DEVELOPMENT ONLY.
        """
        return self._get("/bitcoin/generate_new_wallet")

    def generate_ethereum_wallet(self) -> dict:
        """New Ethereum wallet. Response keys: ``private_key``, ``public_address``.

        FOR DEVELOPMENT ONLY.
        """
        return self._get("/ethereum/generate_new_wallet")

    def solana_balance(self, address: str) -> dict:
        """Response keys: ``wallet``, ``balance_sol``, ``balance_lamports``."""
        return self._get(f"/solana/balance/{address}")

    def bitcoin_balance(self, address: str) -> dict:
        """Response keys: ``wallet``, ``final_balance_btc``, ``final_balance_sats``."""
        return self._get(f"/bitcoin/balance/{address}")

    def ethereum_balance(self, address: str) -> dict:
        """Ethereum balance.

        Response keys: ``wallet``, ``balance_eth``, ``balance_wei``.

        This used to answer "Failed to retrieve balance data." for every
        address. It returns a balance as of 2026-09-06.
        """
        return self._get(f"/ethereum/balance/{address}")


def _strip_server_notice(text: str):
    """Split a leading plain-text warning line off a JSON body.

    An older deployment of /qrcode_encode emitted one in front of its JSON.
    Production does not, so this is a guard for callers pointed at an older
    deployment rather than a workaround for current behaviour. Returns
    ``(json_text, notice_or_None)``.
    """
    stripped = text.lstrip()
    if stripped[:1] in "{[":
        return stripped, None
    brace = text.find("{")
    if brace == -1:
        return stripped, None
    return text[brace:], text[:brace].strip()


# ── Example usage ─────────────────────────────────────────────────────────────

if __name__ == "__main__":
    api = AISenseAPI()

    print("=== Time ===")
    print(api.get_datetime(offset="+0200")["datetime"])
    print(api.get_timestamp()["timestamp"])

    print("\n=== Random ===")
    print(api.get_uuid()["uuid"])
    print(api.get_random_color()["random_color"])
    print(api.get_random_number(1, 100)["random_number"])
    print(api.get_password(16)["password"])

    print("\n=== Transform ===")
    encoded = api.base64_encode("Hello, world!")["base64_encoded_data"]
    print("Base64 encoded:", encoded)
    print("Base64 decoded:", api.base64_decode(encoded))

    token = api.jwt_encode({"user": "alice"}, secret="my-secret")["jwt"]
    print("JWT:", token)
    print("JWT decoded:", api.jwt_decode(token, secret="my-secret")["decoded_payload"])

    print("\n=== Hash ===")
    print(api.hash_sha256("Hello")["sha256_hash"])
    print(api.crc32_checksum("Hello")["crc32_checksum"])

    print("\n=== Web ===")
    print(api.ping()["ping"])
    print(api.get_client_ip()["ip"])
    print(api.ip_reverse_lookup("8.8.8.8")["country"])

    stored = api.storage_set({"hello": "world"})
    print("Stored:", stored["storage_id"])
    print("Retrieved:", api.storage_get(stored["storage_id"]))

    print("\n=== Crypto (dev only) ===")
    print(api.generate_ethereum_wallet()["public_address"])

    print("\n=== Base58, which used to reject its own encoder's output ===")
    encoded_58 = api.base58_encode("Hello")["base58_encoded_data"]
    print(encoded_58, "->", api.base58_decode(encoded_58))

    print("\n=== An unknown path raises with the server's own message ===")
    try:
        api.get_datetime(offset="1")
    except AISenseAPIError as err:
        print(err)

    api.qrcode_encode("https://aisenseapi.com/")
    if api.last_server_notice:
        print("Server sent a warning line before its JSON:", api.last_server_notice[:80], "...")
