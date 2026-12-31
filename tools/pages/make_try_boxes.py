"""Write the Try box into the endpoint pages listed in TRY.

Each page gets a section right after its quick start, its line under On this page, the stylesheet
assets/aisense-try.css after the theme script in the head, and the script assets/aisense-try.js after
main, which says how the box works. The box sends the request of the page's quick start from the
visitor's browser. Search traffic lands on the endpoint pages themselves, so the box sits there, high on
the page, and not on a page of its own (Admin, 15 October 2026).

Every run writes each box whole, so this file is the one place a box is defined, and a page that leaves
TRY loses its box at the next run. build.py runs this after the page generators, since some of these
pages are theirs, and before site_nav.py. A run with nothing changed changes nothing.

Python 3, standard library only:

    python tools/pages/make_try_boxes.py [web dir]
"""
import html
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.dirname(HERE)), 'web')
NL = chr(10)
MIB = 1048576

# Change this whenever aisense-try.css or aisense-try.js changes: they are served with no Cache-Control.
TRY_VERSION = '20261229a'
CSS_START = '<link rel="stylesheet" href="/assets/aisense-try.css?v='
CSS_TAG = CSS_START + TRY_VERSION + '">'
JS_START = '<script src="/assets/aisense-try.js?v='
JS_TAG = JS_START + TRY_VERSION + '" defer></script>'
THEME_START = '<script src="/assets/aisense-theme.js?v='
# A box whose text can be spoken has the line of assets/speech-ui.js under its field. speech-fields.js puts it there, and
# names the boxes that have it. The mark is the one all the files of the speech carry.
SPEECH_VERSION = '20261231e'
SPEECH_CSS_START = '<link rel="stylesheet" href="/assets/speech.css?v='
SPEECH_JS_START = '<script type="module" src="/assets/speech-fields.js?v='
SPOKEN = ('qrcode_encode', 'morse_encode')

ACCEPT_TEXT = ('text/plain', 'Text (Accept: text/plain)')
ACCEPT_JSON = ('application/json', 'JSON envelope (Accept: application/json)')
ACCEPT_BYTES = ('application/octet-stream', 'Bytes as a file (Accept: application/octet-stream)')
THREE = [ACCEPT_TEXT, ACCEPT_JSON, ACCEPT_BYTES]
# base32_decode and base58_decode have no text mode: any Accept but JSON gets the bytes.
TWO = [ACCEPT_BYTES, ACCEPT_JSON]

LEAVE_OUT = 'Leave secrets and personal data out.'


def limit_text(n):
    if n % MIB == 0:
        return '%d MiB' % (n // MIB)
    return '%d KiB' % (n // 1024) if n % 1024 == 0 else '%d bytes' % n


def encoder(endpoint, sample, file=True, limit=MIB):
    if file:
        intro = 'Encode text or a file here. Your browser sends the text in a JSON body, as the quick start does, and a file as the raw body.'
    else:
        intro = 'Encode text here, up to %s. Your browser sends it in a JSON body, as the quick start does.' % limit_text(limit)
    return {'endpoint': endpoint, 'label': 'Text', 'sample': sample, 'button': 'Encode', 'busy': 'Encoding',
            'file': 'raw' if file else None, 'chars': True, 'limit': limit, 'intro': intro + ' ' + LEAVE_OUT}


def hasher(endpoint, verb='Hash', busy='Hashing'):
    intro = ('%s text or a file here. Your browser sends the text in a JSON body, as the quick start does, '
             'and a file as a multipart upload.' % verb)
    return {'endpoint': endpoint, 'label': 'Text', 'sample': 'Hello world', 'button': verb, 'busy': busy,
            'file': 'multipart', 'limit': MIB, 'intro': intro + ' ' + LEAVE_OUT}


def password_hasher(endpoint, limit):
    intro = ('Hash a test password here, up to %s. Your browser sends it in a JSON body, as the quick start does. '
             'Every run answers a new string, because the salt is new each time.' % limit_text(limit))
    return text(endpoint, 'Hash', 'Hashing', 'Test password', 'correct horse battery staple', limit=limit,
                intro=intro + ' ' + LEAVE_OUT)


def decoder(endpoint, label, sample, accept=THREE, limit=MIB):
    upto = '' if limit == MIB else ', up to %s' % limit_text(limit)
    intro = ('Decode a string here%s. Your browser sends it in a JSON body, as the quick start does, with the Accept header you pick. '
             'Bytes as a file shows them as text when they read as text and as hex otherwise, and lets you save them.' % upto)
    return {'endpoint': endpoint, 'label': label, 'sample': sample, 'button': 'Decode', 'busy': 'Decoding',
            'accept': accept, 'limit': limit, 'intro': intro + ' ' + LEAVE_OUT}


# html_answer names the JSON field of the answer that holds HTML, which View as a page opens beside its code;
# html_input says the text is HTML, which Preview the HTML opens the same way before it is sent.
def text(endpoint, verb, busy, label, sample, limit=MIB, intro=None, html_answer=None, html_input=False):
    return {'endpoint': endpoint, 'label': label, 'sample': sample, 'button': verb, 'busy': busy, 'limit': limit,
            'html_answer': html_answer, 'html_input': html_input,
            'intro': intro or '%s text here. Your browser sends it in a JSON body, as the quick start does. %s' % (verb, LEAVE_OUT)}


# The types of /services/v1/validate/{type} the box offers, each with a value that passes. card is left out:
# a box on a public page should not invite card numbers.
VALIDATE_TYPES = [
    ('iban', 'IBAN', 'NO9386011117947'),
    ('orgnr', 'Organisasjonsnummer (orgnr)', '923609016'),
    ('kontonummer', 'Kontonummer', '86011117947'),
    ('phone', 'Phone number (E.164 shape)', '+47 22 12 34 56'),
]


def validator():
    return {'endpoint': 'validate', 'paths': VALIDATE_TYPES, 'label': 'Value', 'sample': VALIDATE_TYPES[0][2],
            'button': 'Check', 'busy': 'Checking', 'limit': 4096,
            'intro': 'Pick a type and check a value here. Your browser sends it in a JSON body to the path of the type, '
                     'as the quick start does. ' + LEAVE_OUT}


def qr_encoder():
    return {'endpoint': 'qrcode_encode', 'key': 'payload', 'image': 'qrcode_image', 'save': 'qrcode.png',
            'label': 'Text', 'sample': 'https://aisense.no/free-public-apis', 'button': 'Make the code', 'busy': 'Making the code',
            'limit': 1800,
            'intro': 'Make a QR code here, from up to 1800 bytes of text. Your browser sends the text in a JSON field named '
                     'payload, as the quick start does, and draws the PNG that comes back. ' + LEAVE_OUT}


# The 22 languages of /translate, by tag, as the page lists them.
LANGUAGES = [('af', 'Afrikaans'), ('zh-Hans', 'Chinese, simplified'), ('zh-Hant', 'Chinese, traditional'), ('da', 'Danish'), ('nl', 'Dutch'),
             ('en', 'English'), ('fr', 'French'), ('de', 'German'), ('he', 'Hebrew'), ('hi', 'Hindi'), ('is', 'Icelandic'), ('it', 'Italian'),
             ('ja', 'Japanese'), ('mr', 'Marathi'), ('nb', 'Norwegian Bokmål'), ('nn', 'Norwegian Nynorsk'), ('pt', 'Portuguese'),
             ('ru', 'Russian'), ('es', 'Spanish'), ('sv', 'Swedish'), ('uk', 'Ukrainian'), ('ur', 'Urdu')]


def translator():
    return {'endpoint': 'translate', 'key': 'text', 'label': 'Text', 'sample': 'Do not pay the 240 kroner before Friday.',
            'button': 'Translate', 'busy': 'Translating', 'limit': 4000,
            'fields': [('source_language', 'From', LANGUAGES, 'en'), ('target_language', 'To', LANGUAGES, 'nb')],
            # The answer is a text to read, so it breaks over lines and is never dragged sideways on a phone.
            'wrap': True,
            'intro': 'Translate a text of up to 1000 characters here. Your browser posts it as JSON with the two languages, as the '
                     'quick start does. ' + LEAVE_OUT}


def barcode_encoder():
    return {'endpoint': 'barcode', 'key': 'data', 'image': 'barcode_image', 'save': 'barcode.png',
            'label': 'Data', 'sample': 'Hello 2026', 'button': 'Make the barcode', 'busy': 'Making the barcode', 'limit': 80,
            'paths': [('code128', 'Code 128, text', 'Hello 2026'), ('ean13', 'EAN-13, 12 or 13 digits', '400638133393')],
            'intro': 'Make a barcode here. Your browser posts the data in a JSON field named data to the type you choose, as the '
                     'quick start does, and draws the PNG that comes back. ' + LEAVE_OUT}


def speller():
    voices = [('kristin', 'kristin, US English, female', 'Gate B 42'), ('cori', 'cori, UK English, female', 'Gate B 42')]
    speeds = [('%.1f' % (tenths / 10), '%.1f' % (tenths / 10) + (', normal' if tenths == 10 else '')) for tenths in range(5, 21)]
    return {'endpoint': 'spell', 'key': 'data', 'audio': 'audio_base64', 'save': 'aisense-spell.wav',
            'label': 'Text', 'sample': 'Gate B 42', 'button': 'Spell it', 'busy': 'Spelling', 'limit': 256, 'paths': voices,
            'paths_label': 'Voice',
            'fields': [('case', 'Upper and lower case', [('off', 'off, not spoken'), ('auto', 'auto, spoken when the text mixes them'),
                                                         ('on', 'on, always spoken')], 'off'),
                       ('space', 'A space is', [('pause', 'a pause'), ('word', 'the spoken word space')], 'pause'),
                       ('speed', 'Speed', speeds, '1.0')],
            'intro': 'Hear text spelled out here, letter by letter, in the voice and at the speed you choose. Your browser posts '
                     'the text in a JSON field named data, with case, space and speed beside it, and plays the WAV that comes back; '
                     'up to 256 characters. ' + LEAVE_OUT}


# The music boxes offer seven tempos and a General MIDI program for each of the renderer's ten voices, with a
# bass beside the guitar and an ensemble beside the violin. The sample is the start of Beethoven's Ode to Joy
# over a bass line, in the notation of midi_encode; the decode box reads the phrase of the quick starts.
TEMPOS = [(str(bpm), '%d beats a minute%s' % (bpm, ', the default' if bpm == 120 else '')) for bpm in (60, 80, 100, 120, 140, 160, 180)]
PROGRAMS = [('0', 'Acoustic Grand Piano'), ('11', 'Vibraphone'), ('19', 'Church Organ'), ('24', 'Acoustic Guitar (nylon)'),
            ('33', 'Electric Bass (finger)'), ('40', 'Violin'), ('48', 'String Ensemble 1'), ('56', 'Trumpet'), ('65', 'Alto Sax'),
            ('73', 'Flute'), ('80', 'Lead 1 (square)'), ('89', 'Pad 2 (warm)')]
MUSIC_FIELDS = [('tempo', 'Tempo', TEMPOS, '120'),
                ('program', 'Instrument', [(number, number + ', ' + name) for number, name in PROGRAMS], '0')]
TUNE = 'E4,E4,F4,G4,G4,F4,E4,D4,C4,C4,D4,E4,E4:4.,D4:8,D4:2 | C3:1,G2:1,C3:1,G2:1'


def midi_encoder():
    return {'endpoint': 'midi_encode', 'key': 'data', 'download': 'midi_base64', 'save': 'aisense-notes.mid',
            'label': 'Notes', 'sample': TUNE, 'button': 'Make the MIDI file', 'busy': 'Making the file', 'limit': 4096,
            'fields': MUSIC_FIELDS,
            'intro': "Write notes here and make a MIDI file of them, up to 4096 characters; the sample is the start of Beethoven's "
                     'Ode to Joy over a bass line. Your browser posts the notes in a JSON field named data, with tempo and program '
                     'beside them, and offers the file that comes back for saving.'}


def midi_decoder():
    return {'endpoint': 'midi_decode', 'file': 'multipart', 'sample_file': '/assets/aisense-try-notes.mid',
            'drop': 'Drop a MIDI file here', 'button': 'Read the sample file', 'busy': 'Reading', 'limit': MIB,
            'intro': 'Read a MIDI file here: drop a .mid file, or read the sample, the phrase and chord of the quick start. '
                     'Your browser uploads the file as a form field named file.'}


def renderer():
    return {'endpoint': 'audio_render', 'key': 'data', 'audio': 'audio_base64', 'save': 'aisense-render.wav',
            'label': 'Notes', 'sample': TUNE, 'button': 'Play it', 'busy': 'Making the sound', 'limit': 4 * MIB,
            'file': 'multipart', 'drop': 'Or drop a MIDI file or a MOD module here', 'drop_limit': 'MIDI up to 1 MiB, MOD up to 4 MiB',
            'fields': MUSIC_FIELDS,
            'intro': "Hear notes here, or a MIDI file or an Amiga MOD module you drop on the box; the sample is the start of Beethoven's "
                     'Ode to Joy over a bass line. Your browser posts the notes in a JSON field named data, with tempo and program '
                     'beside them, or uploads the file as a form field named file, and plays the WAV that comes back, up to 180 seconds.'}


def getter(endpoint, args=None, label=None, button='Send', busy='Calling', intro=None):
    """A one-click GET: the request of the quick start, with the arguments that follow the endpoint editable."""
    spec = {'endpoint': endpoint, 'method': 'GET', 'button': button, 'busy': busy, 'limit': 1024}
    if args is None:
        spec['intro'] = intro or 'Call it here. Your browser sends the GET request of the quick start and shows the answer.'
    else:
        spec['args'] = args
        spec['args_label'] = label
        spec['intro'] = intro or ('Call it here. Your browser sends the GET request of the quick start; change the %s in '
                                  'the path to try others.' % label.lower())
    return spec


def qr_decoder():
    return {'endpoint': 'qrcode_decode', 'file': 'multipart', 'field': 'qrcode_image', 'sample_file': '/assets/aisense-try-qr.png',
            'drop': 'Drop a QR image here', 'button': 'Read the sample code', 'busy': 'Reading', 'limit': 8 * MIB,
            'intro': 'Read a QR code here: drop a PNG, JPEG, GIF or WebP image, or read the sample code, which holds '
                     'https://aisense.no/free-public-apis. Your browser uploads the image as a form field named qrcode_image. ' + LEAVE_OUT}


TRY = {
    'free-public-api-base64-encode-api-endpoint.html': encoder('base64_encode', 'Hello world'),
    'free-public-api-base64-decode-api-endpoint.html': decoder('base64_decode', 'Base64', 'SGVsbG8gd29ybGQ='),
    'free-public-api-base64url-encode-api-endpoint.html': encoder('base64url_encode', 'hello?'),
    'free-public-api-base64url-decode-api-endpoint.html': decoder('base64url_decode', 'base64url', 'aGVsbG8_'),
    'free-public-api-base32-encode-api-endpoint.html': encoder('base32_encode', 'Hello world'),
    'free-public-api-base32-decode-api-endpoint.html': decoder('base32_decode', 'Base32', 'JBSWY3DPEB3W64TMMQ======', accept=TWO),
    # Base58 takes at most 64 KiB in one request (its work grows faster than the input), so its boxes stop there.
    'free-public-api-base58-encode-api-endpoint.html': encoder('base58_encode', 'Hello world', limit=64 * 1024),
    'free-public-api-base58-decode-api-endpoint.html': decoder('base58_decode', 'Base58', 'JxF12TrwXzT5jvT', accept=TWO, limit=64 * 1024),
    'free-public-api-hex-encode-api-endpoint.html': encoder('hex_encode', 'hello'),
    'free-public-api-hex-decode-api-endpoint.html': decoder('hex_decode', 'Hex', '68656C6C6F'),
    'free-public-api-url-encode-api-endpoint.html': text('url_encode', 'Encode', 'Encoding', 'Text', 'a b/c?é'),
    'free-public-api-url-decode-api-endpoint.html': text('url_decode', 'Decode', 'Decoding', 'Encoded text', 'a%20b%2Fc+%C3%A9'),
    'free-public-api-html-encode-api-endpoint.html': text('html_encode', 'Encode', 'Encoding', 'Text', '<b>"Tom" & Jerry</b>'),
    'free-public-api-html-decode-api-endpoint.html': text('html_decode', 'Decode', 'Decoding', 'HTML', '&lt;b&gt; &amp; &eacute; &#233;',
                                                          html_answer='html_decoded_data'),
    # Morse as text, 10 November 2026: 64 KiB of text to encode, 512 KiB of code to decode.
    'free-public-api-morse-encode-api-endpoint.html': text('morse_encode', 'Encode', 'Encoding', 'Text', 'SOS, help!', limit=64 * 1024),
    'free-public-api-morse-decode-api-endpoint.html': text('morse_decode', 'Decode', 'Decoding', 'Morse code', '... --- ... / .... . .-.. .--.', limit=512 * 1024),
    # The hashes take JSON data, text/plain or a multipart file named file; the box sends text as JSON and a file
    # as multipart, up to 1 MiB, which is also BLAKE3's own limit.
    'free-public-api-md5-hash-api-endpoint.html': hasher('md5_hash'),
    'free-public-api-sha1-hash-api-endpoint.html': hasher('sha1_hash'),
    'free-public-api-sha256-hash-api-endpoint.html': hasher('sha256_hash'),
    'free-public-api-sha512-hash-api-endpoint.html': hasher('sha512_hash'),
    'free-public-api-sha3-256-hash-api-endpoint.html': hasher('sha3_256_hash'),
    'free-public-api-sha3-512-hash-api-endpoint.html': hasher('sha3_512_hash'),
    'free-public-api-blake2b-hash-api-endpoint.html': hasher('blake2b_hash'),
    'free-public-api-blake3-hash-api-endpoint.html': hasher('blake3_hash'),
    'free-public-api-whirlpool-hash-api-endpoint.html': hasher('whirlpool_hash'),
    'free-public-api-crc32-checksum-api-endpoint.html': hasher('crc32_checksum', 'Checksum', 'Computing'),
    # The password hashes take text only, 1 to 1024 bytes and at most 72 for bcrypt (API.md: a file is not a
    # password), and every call spends from the 200 password operations an address may make per day.
    'free-public-api-argon2id-hash-api-endpoint.html': password_hasher('argon2id_hash', 1024),
    'free-public-api-bcrypt-hash-api-endpoint.html': password_hasher('bcrypt_hash', 72),
    'free-public-api-scrypt-hash-api-endpoint.html': password_hasher('scrypt_hash', 1024),
    # Text and values. Every JSON body stops at 256 KiB, HTML to Markdown at 1 MiB.
    'free-public-api-slugify-api-endpoint.html': text('slugify', 'Slugify', 'Slugifying', 'Text', 'Blåbærsyltetøy på Ås!', limit=256 * 1024),
    'free-public-api-html-to-markdown-api-endpoint.html': text(
        'html_to_markdown', 'Convert', 'Converting', 'HTML',
        '<title>Release notes</title><h1>Version 2</h1><p>Now with <b>tables</b> and <a href="https://aisense.no">links</a>.</p><script>track()</script>',
        intro='Convert HTML to Markdown here. Your browser sends it in a JSON body, as the quick start does. ' + LEAVE_OUT,
        html_input=True),
    'free-public-api-markdown-to-html-api-endpoint.html': text(
        'markdown_to_html', 'Convert', 'Converting', 'Markdown',
        NL.join(['# Report', '', '- **3** jobs done', '- [ ] one left', '', '| Job | Time |', '|---|--:|', '| sync | 2.1 s |']),
        limit=256 * 1024, intro='Convert Markdown to HTML here. Your browser sends it in a JSON body, as the quick start does. ' + LEAVE_OUT,
        html_answer='html'),
    'free-public-api-timestamp-convert-api-endpoint.html': text(
        'timestamp_convert', 'Convert', 'Converting', 'Date, time or Unix timestamp', '2026-08-19T20:28:10+00:00', limit=1024,
        intro='Convert a date, a time or a Unix timestamp in seconds or milliseconds here. Your browser sends it in a JSON body, as the quick start does.'),
    'free-public-api-translate-api-endpoint.html': translator(),
    'free-public-api-validate-api-endpoint.html': validator(),
    'free-public-api-email-validate-api-endpoint.html': text(
        'email_validate', 'Check', 'Checking', 'Address', 'test@gmail.com', limit=1024,
        intro='Check an address here: its syntax, and the mail servers its domain publishes. Your browser sends it in a '
              'JSON body, as the quick start does. Use a test address, or one you are free to share.'),
    'free-public-api-qr-code-encode-api-endpoint.html': qr_encoder(),
    'free-public-api-qr-code-decode-api-endpoint.html': qr_decoder(),
    'free-public-api-barcode-api-endpoint.html': barcode_encoder(),
    'free-public-api-spell-api-endpoint.html': speller(),
    'free-public-api-midi-encode-api-endpoint.html': midi_encoder(),
    'free-public-api-midi-decode-api-endpoint.html': midi_decoder(),
    'free-public-api-audio-render-api-endpoint.html': renderer(),
    # The cron box posts the expression alone; count, zone and from keep their defaults.
    'free-public-api-cron-api-endpoint.html': dict(text(
        'cron', 'Compute', 'Computing', 'Cron expression', '0 9 * * 1-5', limit=128,
        intro='Ask when an expression fires next, in UTC. Your browser posts it in a JSON field named expression, as the quick start does with POST.'),
        key='expression'),
    # One-click GETs. Left out: what makes an object or a public link (inbox, DNS names, short links, PDF to
    # storage), what makes a secret others could use (the wallet generators), the crypto balances for now, and
    # mock_response, which has a box of its own.
    'free-public-api-uuid-api-endpoint.html': getter('uuid', button='Make a UUID', busy='Making'),
    'free-public-api-ulid-api-endpoint.html': getter('ulid', button='Make a ULID', busy='Making'),
    # Makes a challenge, shows its picture while the page solves the proof of work, and checks the clicks and the nonce once: two calls.
    'free-public-api-captcha-api-endpoint.html': dict(getter('captcha', button='Make a challenge', busy='Making a challenge',
        intro='Try it here. Your browser fetches a challenge and solves its proof of work while you click the three symbols the question names. Then it checks both once.'), captcha='click'),
    'free-public-api-guid-api-endpoint.html': getter('guid', button='Make a GUID', busy='Making'),
    'free-public-api-password-api-endpoint.html': getter('password', '20', 'Length', button='Make a password', busy='Making'),
    'free-public-api-passphrase-api-endpoint.html': getter('passphrase', '4', 'Groups', button='Make a passphrase', busy='Making'),
    'free-public-api-random-number-api-endpoint.html': getter('random_number', '1/100', 'From and to', button='Draw', busy='Drawing'),
    'free-public-api-random-color-api-endpoint.html': getter('random_color', button='Draw a color', busy='Drawing'),
    'free-public-api-datetime-api-endpoint.html': getter(
        'datetime', '', 'Time zone or offset (optional)', button='Ask', busy='Asking',
        intro='Call it here. Your browser sends the GET request of the quick start, which answers in UTC; put a time '
              'zone such as europe/oslo, or an offset such as +0200, in the path to ask for another.'),
    'free-public-api-timestamp-api-endpoint.html': getter('timestamp', button='Ask', busy='Asking'),
    'free-public-api-microtimestamp-api-endpoint.html': getter('microtimestamp', button='Ask', busy='Asking'),
    'free-public-api-swatchinternettime-api-endpoint.html': getter('swatchinternettime', button='Ask', busy='Asking'),
    'free-public-api-timezones-api-endpoint.html': getter('timezones', button='List the time zones', busy='Listing'),
    'free-public-api-client-ip-api-endpoint.html': getter('client_ip', button='Show my IP', busy='Asking'),
    'free-public-api-user-agent-api-endpoint.html': getter('user_agent', button='Show my user agent', busy='Asking'),
    'free-public-api-ip-datetime-api-endpoint.html': getter('ip_datetime', '8.8.8.8', 'IP address', button='Look up', busy='Looking up'),
    'free-public-api-domain-ip-lookup-api-endpoint.html': getter('domain_ip_lookup', 'example.com', 'Domain', button='Look up', busy='Looking up'),
    'free-public-api-ip-reverse-lookup-api-endpoint.html': getter('ip_reverse_lookup', '8.8.8.8', 'IP address', button='Look up', busy='Looking up'),
    'free-public-api-health-api-endpoint.html': getter('health', button='Check', busy='Checking'),
    'free-public-api-ping-api-endpoint.html': getter('ping', button='Ping', busy='Pinging'),
}


def esc(value):
    return html.escape(value, quote=False)


def attr(value):
    return html.escape(value, quote=True)


def section(spec):
    data = [('data-try-endpoint', spec['endpoint']), ('data-try-limit', '%d' % spec['limit']), ('data-try-busy', spec['busy'])]
    for name, key in (('data-try-key', 'key'), ('data-try-file', 'file'), ('data-try-field', 'field'),
                      ('data-try-image', 'image'), ('data-try-audio', 'audio'), ('data-try-download', 'download'),
                      ('data-try-sample', 'sample_file'), ('data-try-method', 'method'), ('data-try-captcha', 'captcha'),
                      ('data-try-html-answer', 'html_answer')):
        if spec.get(key):
            data.append((name, spec[key]))
    parts = ['<section id="try"><h2>Try it</h2><p>%s</p>' % esc(spec['intro']),
             '<div class="try-card try-api" %s%s%s>' % (' '.join('%s="%s"' % (name, attr(value)) for name, value in data),
                                                       ' data-try-chars' if spec.get('chars') else '',
                                                       ' data-try-html-input' if spec.get('html_input') else '')]
    if spec.get('paths'):
        parts.append('<label for="try-path">%s</label><select id="try-path" class="try-path">' % esc(spec.get('paths_label', 'Type'))
                     + ''.join('<option value="%s" data-sample="%s">%s</option>' % (attr(value), attr(sample), esc(label))
                               for value, label, sample in spec['paths']) + '</select>')
    for name, label, options, default in spec.get('fields', []):
        parts.append('<label for="try-field-%s">%s</label><select id="try-field-%s" class="try-field" data-try-name="%s">'
                     % (attr(name), esc(label), attr(name), attr(name))
                     + ''.join('<option value="%s"%s>%s</option>' % (attr(value), ' selected' if value == default else '', esc(text))
                               for value, text in options) + '</select>')
    if 'sample' in spec:
        parts.append('<label for="try-input">%s</label><textarea id="try-input" class="try-input" rows="4" spellcheck="false">%s</textarea>'
                     % (esc(spec['label']), esc(spec['sample'])))
    if 'args' in spec:
        parts.append('<label for="try-args">%s</label><div class="try-url"><code>https://aisenseapi.com/services/v1/%s/</code>'
                     '<input id="try-args" class="try-args" type="text" value="%s" spellcheck="false" autocomplete="off"></div>'
                     % (esc(spec['args_label']), esc(spec['endpoint']), attr(spec['args'])))
    if spec.get('file'):
        parts.append('<div class="try-drop" role="button" tabindex="0"><strong>%s</strong> <small>or click to choose one, %s</small></div>'
                     '<input type="file" class="try-file" hidden>' % (esc(spec.get('drop', 'Or drop a file here')),
                                                                 esc(spec.get('drop_limit', 'up to ' + limit_text(spec['limit'])))))
    if spec.get('accept'):
        parts.append('<label for="try-accept">Answer as</label><select id="try-accept" class="try-accept">'
                     + ''.join('<option value="%s">%s</option>' % option for option in spec['accept']) + '</select>')
    parts.append('<div class="button-row"><button type="button" class="button button-primary try-run">%s</button>%s</div>'
                 % (spec['button'], '<button type="button" class="button button-secondary try-view-input">Preview the HTML</button>'
                    if spec.get('html_input') else ''))
    parts.append('<p class="try-status" aria-live="polite"></p>')
    if spec.get('image'):
        parts.append('<div class="try-image" hidden><img alt="The image the API answered with"></div>')
    if spec.get('audio'):
        parts.append('<div class="try-audio" hidden><audio controls preload="metadata" aria-label="The sound the API answered with"></audio></div>')
    parts.append('<pre class="try-result%s" hidden><code class="try-out"></code></pre>' % (' try-log' if spec.get('wrap') else ''))
    if spec.get('html_answer'):
        parts.append('<p class="try-view" hidden><button type="button" class="button button-secondary try-view-open">View as a page</button></p>')
    if ACCEPT_BYTES in spec.get('accept', []) or spec.get('save'):
        name = spec.get('save', 'decoded_data.bin')
        parts.append('<p class="try-save" hidden><a class="button button-secondary try-save-link" href="#" download="%s">Save %s</a></p>' % (attr(name), esc(name)))
    parts.append('</div></section>')
    return ''.join(parts)


def cut(text, start_marker, end_marker, with_newline_before=False):
    """Text without the span from start_marker through end_marker and the newline after it; unchanged when absent."""
    start = text.find(start_marker)
    if start == -1:
        return text
    end = text.index(end_marker, start) + len(end_marker)
    if with_newline_before and start > 0 and text[start - 1] == NL:
        start -= 1
    elif end < len(text) and text[end] == NL:
        end += 1
    return text[:start] + text[end:]


def strip(text):
    """The page without its Try box, as this script writes it, and without the first Base64 boxes of the same day."""
    text = cut(text, CSS_START, '>')
    text = cut(text, '<style>' + NL + '.try-api textarea', '</style>')
    text = cut(text, '<section id="try">', '</div></section>', with_newline_before=True)
    text = text.replace('<li><a href="#try">Try it</a></li>', '')
    text = cut(text, JS_START, '</script>')
    text = cut(text, SPEECH_CSS_START, '>')
    text = cut(text, SPEECH_JS_START, '</script>')
    for prefix in ('b64d', 'b64e'):
        text = cut(text, '<script>' + NL + '(function () {' + NL + "  var input = document.getElementById('" + prefix + "-input');", '</script>')
    return text


def add(text, spec, name):
    spoken = spec['endpoint'] in SPOKEN
    css = CSS_TAG + (NL + SPEECH_CSS_START + SPEECH_VERSION + '">' if spoken else '')
    js = JS_TAG + (NL + SPEECH_JS_START + SPEECH_VERSION + '"></script>' if spoken else '')
    theme = text.index(THEME_START)
    theme_end = text.index('</script>', theme) + len('</script>')
    if text[theme_end] == NL:
        text = text[:theme_end + 1] + css + NL + text[theme_end + 1:]
    else:
        text = text[:theme_end] + NL + css + text[theme_end:]
    quick = text.index('<section id="quick-start">')
    quick_end = text.index('</section>', quick) + len('</section>')
    text = text[:quick_end] + NL + section(spec) + text[quick_end:]
    toc = re.search(r'<li><a href="#quick-start">[^<]*</a></li>', text)
    if toc is None:
        raise SystemExit(name + ': no quick start line under On this page')
    text = text[:toc.end()] + '<li><a href="#try">Try it</a></li>' + text[toc.end():]
    main_end = text.index('</main>' + NL) + len('</main>' + NL)
    return text[:main_end] + js + NL + text[main_end:]


def main():
    changed = 0
    for name in sorted(os.listdir(WEB)):
        if not name.endswith('.html'):
            continue
        path = os.path.join(WEB, name)
        with open(path, encoding='utf-8', newline='') as handle:
            old = handle.read()
        if name not in TRY and 'data-try-endpoint=' not in old and JS_START not in old:
            continue
        new = strip(old)
        if name in TRY:
            new = add(new, TRY[name], name)
        if new != old:
            with open(path, 'w', encoding='utf-8', newline='') as handle:
                handle.write(new)
            changed += 1
            print('wrote the Try box of', name if name in TRY else name + ' (removed)')
    missing = [name for name in TRY if not os.path.exists(os.path.join(WEB, name))]
    if missing:
        raise SystemExit('pages in TRY that do not exist: ' + ', '.join(missing))
    print('Try boxes: %d pages, %d changed' % (len(TRY), changed))


main()
