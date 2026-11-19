#!/usr/bin/env python3
"""
transcribe-anything.py - transcribe a URL (anything yt-dlp supports) or a local audio/video
file through an OpenAI-compatible /audio/transcriptions endpoint.

Everything happens in memory: yt-dlp -> RAM -> ffmpeg -> 16 kHz mono PCM in RAM -> WAV chunks
in RAM -> endpoint. The only thing written to disk is the transcript (script_dir/transcriptions).

Requirements: Python 3.8+ (stdlib only), ffmpeg on PATH, yt-dlp (only for URLs: pip install yt-dlp)
Run with -h for usage and examples.

Recommended server: llama.cpp's llama-server serving Qwen3-ASR (GGUF), e.g. via llama-swap:

  "qwen3-asr":
      cmd: >-
        llama-server
        --model "[path]/Qwen3-ASR-1.7B-Q8_0.gguf"
        --mmproj "[path]/mmproj-Qwen3-ASR-1.7B-Q8_0.gguf"
        --host 127.0.0.1
        --port [whatever]
        -ngl 99
        -fa on
        -c 8192
        --threads 16
        --parallel 1

  With -c 8192 one request fits ~7 minutes of audio (~13 audio tokens/s + ~3 text tokens/s);
  this script reads the context size from /v1/models and chunks accordingly.
"""

import argparse
import array
import concurrent.futures as cf
import http.server
import importlib.util
import io
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import wave
from datetime import datetime
from pathlib import Path

# ---------------- CONFIG ----------------
ENDPOINT = "http://10.66.66.2:11435/v1"   # OpenAI-compatible base URL (override with -e)
MODEL = "qwen3-asr"                       # override with -m
API_KEY = ""                  # sent as "Authorization: Bearer ..." if non-empty

CHUNK_SEC = 240               # default chunk length when --timestamp-frequency isn't given
SEARCH_SEC = 20               # look +/- this far around each cut for the quietest spot
TOKENS_PER_SEC = 16.5         # qwen3-asr: ~13 audio tokens/s in + ~3.5 text tokens/s out
DEFAULT_MAX_CHUNK_SEC = 420   # used when the endpoint doesn't report a context size
CONCURRENCY = 2               # parallel requests (with --parallel 1 the server queues the 2nd)
REQUEST_TIMEOUT = 900         # seconds; first request may wait for the model to load
RETRIES = 3

YTDLP_FORMAT = "bestaudio/best"   # single stream only (no merging -> can stream to stdout)
MAX_DOWNLOAD_BYTES = 4 * 1024**3  # refuse to buffer more than this in RAM

SAMPLE_RATE = 16000           # PCM s16le mono -> 2 bytes per sample
SAVE_DIR = Path(__file__).resolve().parent / "transcriptions"
# ----------------------------------------

BYTES_PER_SEC = SAMPLE_RATE * 2
META_MARK = "@@TA_META@@"


class UserError(Exception):
    """An error with a clean, user-facing message (no traceback)."""


class ContextError(UserError):
    """The server rejected a chunk as too long for its context."""


class Config:
    def __init__(self, endpoint, model, chunk_sec, search_sec, chunk_label):
        self.endpoint, self.model = endpoint, model
        self.chunk_sec, self.search_sec, self.chunk_label = chunk_sec, search_sec, chunk_label


# ---------------- helpers ----------------
def seconds_to_hhmmss(seconds: float) -> str:
    ms = int(round(seconds * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}" if h else f"{m:02d}:{s:02d}.{ms:03d}"


def mib(n: int) -> str:
    return f"{n / 1048576:.1f} MiB"


def tail(text: str, lines: int = 8) -> str:
    return "\n".join(text.strip().splitlines()[-lines:])


def fix_console():
    """Never crash on characters the console can't display (e.g. cp1252 + redirected output)."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass


# ---------------- input resolution ----------------
_SCHEME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9+.\-]*://")
_BARE_DOMAIN_RE = re.compile(r"^(?:www\.)?[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}(?::\d+)?(?:[/?#]|$)")
_MEDIA_EXTS = {"wav", "flac", "ogg", "oga", "opus", "aac", "wma", "aiff", "aif", "amr", "mka", "mkv", "mov",
               "avi", "webm", "wmv", "flv", "mpg", "mpeg", "ts", "m2ts", "mts", "3gp", "caf", "alac", "txt"}


def _path_candidates(s: str):
    """Different ways the user might have meant a path (quotes, ~, %VARS%, / vs \\, drive styles)."""
    seen = []

    def add(p):
        if p and p not in seen:
            seen.append(p)

    for base in (s, os.path.expanduser(s), os.path.expandvars(os.path.expanduser(s))):
        add(base)
        if os.name == "nt":
            add(base.replace("/", "\\"))
            m = re.match(r"^/(?:mnt/)?([A-Za-z])(/.*)?$", base)          # /c/Users/... (Git Bash, WSL)
            if m:
                add(f"{m.group(1).upper()}:{(m.group(2) or '/')}")
        else:
            add(base.replace("\\", "/"))
            m = re.match(r"^([A-Za-z]):[\\/](.*)$", base)               # C:\Users\... on WSL
            if m:
                add(f"/mnt/{m.group(1).lower()}/" + m.group(2).replace("\\", "/"))
    return seen


def resolve_input(raw: str):
    """Return ("url", url) or ("file", absolute_path). Raises UserError."""
    s = raw.strip().strip('"').strip("'").strip()
    if not s:
        raise UserError("Empty input.")

    if s.lower().startswith("file:"):
        parsed = urllib.parse.urlparse(s)
        s = urllib.request.url2pathname(parsed.netloc + parsed.path if parsed.netloc else parsed.path)

    if _SCHEME_RE.match(s):
        return "url", s

    for cand in _path_candidates(s):
        if os.path.isfile(cand):
            return "file", os.path.abspath(cand)
        if os.path.isdir(cand):
            raise UserError(f"That is a folder, not a file: {os.path.abspath(cand)}")

    looks_like_file = s.rsplit(".", 1)[-1].lower() in _MEDIA_EXTS or "\\" in s
    if _BARE_DOMAIN_RE.match(s) and not looks_like_file:   # "youtube.com/watch?v=..." without https://
        return "url", "https://" + s

    raise UserError(f"File not found (and not a URL): {s}")


# ---------------- media acquisition (all in memory) ----------------
def _ytdlp_cmd():
    if importlib.util.find_spec("yt_dlp") is not None:
        # -P (3.11+): don't put the current directory on sys.path, so a stray yt_dlp.py there can't hijack us
        return [sys.executable] + (["-P"] if sys.version_info >= (3, 11) else []) + ["-m", "yt_dlp"]
    exe = shutil.which("yt-dlp")
    if exe:
        return [exe]
    raise UserError("yt-dlp is required for URLs. Install it with: pip install yt-dlp")


def _ffmpeg():
    exe = shutil.which("ffmpeg")
    if not exe:
        raise UserError("ffmpeg was not found on PATH. Install it (e.g. `winget install ffmpeg`).")
    return exe


def download_to_memory(url: str):
    """Stream the media through yt-dlp's stdout into RAM. Returns (bytes, metadata dict)."""
    cmd = _ytdlp_cmd() + [
        "--ignore-config",            # user config could add --exec, output files, etc.
        "--no-cache-dir", "--no-part", "--no-mtime",
        "--no-playlist", "--playlist-items", "1",   # playlist URL -> first entry only
        "--match-filter", "!is_live",               # a live stream would never end
        "--no-warnings", "--no-simulate",
        "-f", YTDLP_FORMAT,
        # fragmented formats (HLS/DASH) use ffmpeg -> stdout instead of temp fragment files on disk
        "--downloader", "m3u8,dash:ffmpeg",
        "--print", "before_dl:" + META_MARK + "%(.{id,title,duration,webpage_url,extractor_key,format_id,ext})j",
        "-o", "-",
        "--", url,
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    err_chunks = []
    t = threading.Thread(target=lambda: err_chunks.append(proc.stderr.read()), daemon=True)
    t.start()

    buf = bytearray()
    last = 0.0
    try:
        while True:
            chunk = proc.stdout.read(1 << 20)
            if not chunk:
                break
            buf += chunk
            if len(buf) > MAX_DOWNLOAD_BYTES:
                proc.kill()
                raise UserError(f"Download exceeds {mib(MAX_DOWNLOAD_BYTES)}; aborting.")
            now = time.monotonic()
            if now - last > 0.25:
                print(f"\rDownloading... {mib(len(buf))}", end="", flush=True)
                last = now
    except BaseException:
        proc.kill()
        raise
    finally:
        proc.wait()
        t.join(5)
    print(f"\rDownloaded {mib(len(buf))}            ")

    stderr = b"".join(err_chunks).decode("utf-8", "replace")
    meta = {}
    for line in stderr.splitlines():
        if line.startswith(META_MARK):
            try:
                meta = json.loads(line[len(META_MARK):])
            except ValueError:
                pass
    stderr_clean = "\n".join(l for l in stderr.splitlines() if not l.startswith(META_MARK))

    if proc.returncode not in (0, 101) or not buf:   # 101 = stopped early by playlist/match limits
        if not buf and not stderr_clean.strip():
            raise UserError("Nothing was downloaded (live stream, or no downloadable media at that URL).")
        raise UserError("yt-dlp failed:\n" + tail(stderr_clean or "(no output)"))
    return bytes(buf), meta


def _serve_bytes_locally(data: bytes):
    """Serve `data` on 127.0.0.1 with HTTP Range support, so ffmpeg can seek in it
    (needed e.g. for MP4s whose index sits at the end of the file). Nothing touches disk."""
    token = secrets.token_urlsafe(16)
    size = len(data)

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/" + token:
                self.send_error(404)
                return
            start, end = 0, size - 1
            m = re.match(r"bytes=(\d*)-(\d*)$", self.headers.get("Range", ""))
            if m and (m.group(1) or m.group(2)):
                if m.group(1):
                    start = int(m.group(1))
                    end = min(int(m.group(2)), size - 1) if m.group(2) else size - 1
                else:
                    start = max(0, size - int(m.group(2)))
                if start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.end_headers()
                    return
                self.send_response(206)
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            else:
                self.send_response(200)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(end - start + 1))
            self.end_headers()
            try:
                self.wfile.write(memoryview(data)[start:end + 1])
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

        def log_message(self, *args):
            pass

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}/{token}"


def _run_ffmpeg(input_args, stdin_data=None) -> bytes:
    cmd = [_ffmpeg(), "-hide_banner", "-loglevel", "error"] + \
          (["-nostdin"] if stdin_data is None else []) + input_args + [
        "-vn", "-sn", "-dn", "-ac", "1", "-ar", str(SAMPLE_RATE),
        "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1",
    ]
    proc = subprocess.run(cmd, input=stdin_data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          stdin=None if stdin_data is not None else subprocess.DEVNULL)
    if proc.returncode != 0 or not proc.stdout:
        msg = proc.stderr.decode("utf-8", "replace").strip() or "no audio decoded"
        if "does not contain any stream" in msg or "matches no streams" in msg:
            msg = "the media has no audio track"
        raise UserError("ffmpeg could not decode audio: " + tail(msg, 4))
    return proc.stdout


def decode_bytes(data: bytes) -> bytes:
    try:
        return _run_ffmpeg(["-protocol_whitelist", "pipe", "-i", "pipe:0"], stdin_data=data)
    except UserError:
        # Some containers need seeking (e.g. MP4 with the index at the end) - retry via loopback HTTP.
        srv, url = _serve_bytes_locally(data)
        try:
            return _run_ffmpeg(["-protocol_whitelist", "http,tcp", "-i", url])
        finally:
            srv.shutdown()
            srv.server_close()


def decode_file(path: str) -> bytes:
    return _run_ffmpeg(["-protocol_whitelist", "file", "-i", "file:" + path])


def load_pcm(kind: str, target: str):
    """Fetch/decode an input to 16 kHz mono s16le PCM. Returns (pcm, metadata)."""
    meta = {}
    if kind == "url":
        print(f"URL: {target}")
        data, meta = download_to_memory(target)
        if meta.get("title"):
            print(f"Title: {meta['title']}")
        print("Decoding audio...")
        return decode_bytes(data), meta
    print(f"File: {target}")
    print("Decoding audio...")
    return decode_file(target), meta


# ---------------- chunking ----------------
def split_pcm(pcm: bytes, chunk_sec: float = CHUNK_SEC, search_sec: float = SEARCH_SEC):
    """Split PCM into ~chunk_sec pieces, cutting at the quietest 200 ms within +/- search_sec of
    each boundary. Returns [(start_sec, pcm_bytes), ...]."""
    samples = array.array("h")
    samples.frombytes(pcm[: len(pcm) // 2 * 2])
    if sys.byteorder == "big":
        samples.byteswap()
    n = len(samples)
    target, search, frame = int(chunk_sec * SAMPLE_RATE), int(search_sec * SAMPLE_RATE), SAMPLE_RATE // 5

    cuts, pos = [0], 0
    while n - pos > target + search:
        lo, hi = pos + target - search, pos + target + search
        best, best_peak = pos + target, None
        for i in range(lo, hi - frame + 1, frame):
            seg = samples[i:i + frame]
            peak = max(max(seg), -min(seg))
            if best_peak is None or peak < best_peak:
                best, best_peak = i + frame // 2, peak
        cuts.append(best)
        pos = best
    cuts.append(n)
    return [(a / SAMPLE_RATE, pcm[a * 2:b * 2]) for a, b in zip(cuts, cuts[1:]) if b > a]


def to_wav(pcm: bytes) -> bytes:
    bio = io.BytesIO()
    with wave.open(bio, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SAMPLE_RATE)
        w.writeframes(pcm)
    return bio.getvalue()


# ---------------- endpoint ----------------
_API_SUFFIX_RE = re.compile(
    r"/(?:audio/(?:transcriptions|translations|speech)|chat/completions|completions|models|embeddings|responses)$",
    re.I)
_VERSION_RE = re.compile(r"^(.*?/v\d+(?:alpha\d*|beta\d*)?)(?:/|$)", re.I)


def normalize_endpoint(raw: str) -> str:
    """Accept '10.0.0.2:8080', 'localhost:8080/v1', 'http://host/v1/audio/transcriptions/', ...
    and return a clean base URL ending in the API version, e.g. 'http://10.0.0.2:8080/v1'."""
    s = raw.strip().strip('"').strip("'").strip()
    if not s:
        raise UserError("Empty endpoint.")
    if not _SCHEME_RE.match(s):
        hostport = s.split("/", 1)[0]
        host = hostport.rsplit(":", 1)[0].strip("[]").lower() if not hostport.startswith("[") \
            else hostport[1:].split("]", 1)[0]
        is_local = host == "localhost" or re.fullmatch(r"[\d.]+", host) or ":" in host or "." not in host
        has_port = re.search(r":\d+$", hostport) and not hostport.endswith(":443")
        s = ("http://" if is_local or has_port else "https://") + s
    p = urllib.parse.urlsplit(s)
    if p.scheme.lower() not in ("http", "https") or not p.netloc:
        raise UserError(f"Not a valid http(s) endpoint: {raw}")
    path = re.sub(r"/{2,}", "/", p.path).rstrip("/")
    path = _API_SUFFIX_RE.sub("", path).rstrip("/")
    m = _VERSION_RE.match(path + "/")
    path = m.group(1) if m else path + "/v1"
    return f"{p.scheme.lower()}://{p.netloc.lower()}{path}"


def _headers(extra=None):
    h = {"Accept": "application/json"}
    if API_KEY:
        h["Authorization"] = f"Bearer {API_KEY}"
    h.update(extra or {})
    return h


def probe_endpoint(endpoint: str, model: str, model_explicit: bool):
    """Ask /models which models exist and how big the context is. Never fatal.
    Returns (model_to_use, context_tokens_or_None)."""
    try:
        req = urllib.request.Request(endpoint + "/models", headers=_headers())
        with urllib.request.urlopen(req, timeout=15) as r:
            listing = json.loads(r.read().decode("utf-8", "replace"))
    except Exception:
        return model, None
    entries = listing.get("data", []) if isinstance(listing, dict) else listing
    entries = [e for e in entries if isinstance(e, dict) and e.get("id")]
    ids = [e["id"] for e in entries]

    if ids and model not in ids:
        if model_explicit:
            print(f"Note: the endpoint doesn't list a model named '{model}'; trying it anyway.")
        else:
            asr = [e["id"] for e in entries if (e.get("capabilities") or {}).get("audio_transcriptions")] + \
                  [i for i in ids if re.search(r"asr|whisper|transcri|speech", i, re.I)]
            if asr:
                print(f"Note: '{model}' isn't offered by this endpoint; using '{asr[0]}' (pick one with -m).")
                model = asr[0]

    entry = next((e for e in entries if e["id"] == model), {})
    meta = (entry.get("meta") or {}).get("llamaswap") or {}
    ctx = entry.get("context_length") or entry.get("context_window") or entry.get("max_model_len") or meta.get("n_ctx")
    try:
        ctx = int(ctx) if ctx else None
    except (TypeError, ValueError):
        ctx = None
    return model, ctx


def build_config(endpoint=None, model=None, timestamp_frequency=None) -> Config:
    endpoint = normalize_endpoint(endpoint or ENDPOINT)
    model, ctx = probe_endpoint(endpoint, model or MODEL, model_explicit=bool(model))
    max_chunk = ctx * 0.85 / TOKENS_PER_SEC if ctx else DEFAULT_MAX_CHUNK_SEC
    max_chunk = float(max(10, int(max_chunk - SEARCH_SEC)))   # leave room for the "find a pause" slack

    if timestamp_frequency:
        chunk = float(timestamp_frequency)
        if chunk > max_chunk:
            print(f"Note: --timestamp-frequency {chunk:g} s is more than one request fits "
                  f"({'context ' + str(ctx) + ' tokens' if ctx else 'default limit'}); using {max_chunk:.0f} s.")
            chunk = max_chunk
        search = min(SEARCH_SEC, max(0.4, chunk * 0.1))   # stay close to the requested interval
        label = f"every ~{chunk:g} s (cut at the nearest pause, +/- {search:g} s)"
    else:
        chunk, search = min(CHUNK_SEC, max_chunk), SEARCH_SEC
        label = f"auto, ~{chunk:.0f} s per request" + (f" (context {ctx} tokens)" if ctx else "")
    return Config(endpoint, model, chunk, search, label)


_ASR_PREFIX = re.compile(r"^\s*language\s+([^<\n]*?)\s*<asr_text>", re.I)
_CONTEXT_HINTS = ("context", "exceed", "too long", "too large", "n_ctx", "maximum", "too many tokens")


def transcribe_wav(wav: bytes, cfg: Config):
    """POST one WAV to the endpoint. Returns (text, language_or_None)."""
    boundary = uuid.uuid4().hex
    fields = [("model", cfg.model), ("response_format", "json")]
    body = b"".join(
        f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode() for k, v in fields
    ) + (
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\n'
        f"Content-Type: audio/wav\r\n\r\n"
    ).encode() + wav + f"\r\n--{boundary}--\r\n".encode()
    headers = _headers({"Content-Type": f"multipart/form-data; boundary={boundary}"})
    url = cfg.endpoint + "/audio/transcriptions"

    for attempt in range(1, RETRIES + 1):
        try:
            req = urllib.request.Request(url, data=body, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT) as r:
                raw = r.read().decode("utf-8", "replace")
            break
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")[:500]
            if e.code in (400, 413) and any(h in detail.lower() for h in _CONTEXT_HINTS):
                raise ContextError(f"HTTP {e.code}: {detail}")
            if (e.code < 500 and e.code != 429) or attempt == RETRIES:
                raise UserError(f"Endpoint returned HTTP {e.code}: {detail}")
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            if attempt == RETRIES:
                raise UserError(f"Could not reach endpoint {url}: {getattr(e, 'reason', e)}")
        time.sleep(2 * attempt)

    try:
        text = json.loads(raw).get("text", "")
    except (ValueError, AttributeError):
        text = raw
    lang = None
    m = _ASR_PREFIX.match(text)
    if m:
        lang = m.group(1).strip() or None
        text = text[m.end():]
    text = text.replace("</asr_text>", "").strip()
    if lang and lang.lower() == "none":
        lang = None
    return text, lang


def transcribe_pcm(pcm: bytes, cfg: Config, depth: int = 0):
    """Transcribe one chunk; if the server says it's too long, split it in half (at a pause) and retry."""
    try:
        return transcribe_wav(to_wav(pcm), cfg)
    except ContextError:
        secs = len(pcm) / BYTES_PER_SEC
        if secs < 10 or depth >= 4:
            raise
        texts, lang = [], None
        for _, part in split_pcm(pcm, secs / 2, min(10, secs / 8)):
            t, l = transcribe_pcm(part, cfg, depth + 1)
            texts.append(t)
            lang = lang or l
        return " ".join(t for t in texts if t), lang


# ---------------- main flow ----------------
def output_path() -> Path:
    SAVE_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    p, i = SAVE_DIR / f"{stamp}.txt", 2
    while p.exists():
        p, i = SAVE_DIR / f"{stamp}_{i}.txt", i + 1
    return p


def process(raw_input: str, cfg: Config) -> Path:
    started = datetime.now()
    kind, target = resolve_input(raw_input)
    print(f"Input: {raw_input}")
    pcm, meta = load_pcm(kind, target)

    duration = len(pcm) / BYTES_PER_SEC
    chunks = split_pcm(pcm, cfg.chunk_sec, cfg.search_sec)
    del pcm
    print(f"Duration: {seconds_to_hhmmss(duration)} ({duration:.1f} s) -> {len(chunks)} chunk(s)\n")

    results = [None] * len(chunks)
    out = output_path()
    interrupted = False
    t0 = time.monotonic()
    pool = cf.ThreadPoolExecutor(max_workers=max(1, CONCURRENCY))
    try:
        futures = [pool.submit(transcribe_pcm, c, cfg) for _, c in chunks]
        for i, fut in enumerate(futures):
            start_sec = chunks[i][0]
            try:
                results[i] = fut.result()
                preview = results[i][0][:80] + ("..." if len(results[i][0]) > 80 else "")
                print(f"[{i + 1}/{len(chunks)}] {seconds_to_hhmmss(start_sec)} -> {preview or '(silence)'}")
            except UserError as e:
                results[i] = (f"[ERROR] {e}", None)
                print(f"[{i + 1}/{len(chunks)}] {seconds_to_hhmmss(start_sec)} -> ERROR: {e}")
    except KeyboardInterrupt:
        interrupted = True
        print("\nInterrupted - saving what was transcribed so far.")
    finally:
        if sys.version_info >= (3, 9):
            pool.shutdown(wait=False, cancel_futures=True)
        else:
            pool.shutdown(wait=False)

        langs = []
        for r in results:
            if r and r[1] and r[1] not in langs:
                langs.append(r[1])
        header = [f"Input: {raw_input}"]
        if kind == "url":
            header.append(f"URL: {meta.get('webpage_url') or target}")
            if meta.get("title"):
                header.append(f"Title: {meta['title']}")
        else:
            header.append(f"File: {target}")
        header += [
            f"Started: {started.strftime('%Y-%m-%d %H:%M:%S')}",
            f"Model: {cfg.model}",
            f"Endpoint: {cfg.endpoint}",
            f"Duration: {seconds_to_hhmmss(duration)} ({duration:.1f} s)",
            f"Timestamps: {cfg.chunk_label}",
        ]
        if langs:
            header.append(f"Language: {', '.join(langs)}")
        if interrupted:
            header.append("Status: INTERRUPTED (partial transcript)")

        body = [f"[{seconds_to_hhmmss(st)}]\n{r[0]}\n" for (st, _), r in zip(chunks, results) if r is not None]
        with open(out, "x", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(header) + "\n\n" + "\n".join(body))

    if interrupted:
        raise KeyboardInterrupt
    print(f"\nDone in {time.monotonic() - t0:.1f} s. Transcription saved to: {out}")
    return out


# ---------------- CLI ----------------
EXAMPLES = r"""
examples:
  YouTube, or any of the ~1800 sites yt-dlp supports:
    python transcribe-anything.py "https://www.youtube.com/watch?v=nm15osUkegk"
    python transcribe-anything.py "https://vimeo.com/76979871"

  URL without https:// (added automatically):
    python transcribe-anything.py youtube.com/watch?v=7-mLTwjTMI0

  Windows absolute path (quote it if it has spaces):
    python transcribe-anything.py "C:\Users\me\My Videos\talk.mp4"

  Same path with forward slashes, or Git Bash / WSL style:
    python transcribe-anything.py "C:/Users/me/My Videos/talk.mp4"
    python transcribe-anything.py "/c/Users/me/My Videos/talk.mp4"

  Relative paths (to the current folder):
    python transcribe-anything.py lecture.mp3
    python transcribe-anything.py ..\audio\interview.wav
    python transcribe-anything.py ./recordings/call.m4a

  Linux / macOS / home folder:
    python transcribe-anything.py "/home/me/podcasts/episode 12.opus"
    python transcribe-anything.py ~/Downloads/voice-note.ogg

  file:// URL:
    python transcribe-anything.py "file:///C:/Users/me/My%20Videos/talk.mp4"

  Several inputs at once (one transcript file each):
    python transcribe-anything.py "https://youtu.be/7-mLTwjTMI0" "C:\rec\a.mp3" ./b.mp4

  A timestamp every 30 seconds (each cut moves to the nearest pause):
    python transcribe-anything.py --timestamp-frequency 30 "https://youtu.be/7-mLTwjTMI0"

  Another OpenAI-compatible server and/or model (URL is normalised, any of these work):
    python transcribe-anything.py -e localhost:8080 "talk.mp4"
    python transcribe-anything.py -e http://10.0.0.5:9000/v1/audio/transcriptions -m whisper-1 "talk.mp4"

output:
  script_folder/transcriptions/YYYY-MM-DD_HH-MM-SS.txt  (input, source, title, model, then
  "[mm:ss.mmm]" + text for every chunk). Nothing else is written to disk.
"""


def positive_seconds(value: str) -> float:
    try:
        v = float(value)
    except ValueError:
        raise argparse.ArgumentTypeError(f"expected a number of seconds, got '{value}'")
    if not 1 <= v <= 86400:
        raise argparse.ArgumentTypeError("must be between 1 and 86400 seconds")
    return v


def build_parser():
    p = argparse.ArgumentParser(
        prog="transcribe-anything.py",
        description="Transcribe URLs or local audio/video files with an OpenAI-compatible "
                    f"transcription endpoint (default: {MODEL} @ {ENDPOINT}). Everything stays in memory.",
        epilog=EXAMPLES,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    p.add_argument("inputs", nargs="*", metavar="URL_OR_FILE",
                   help="URL(s) and/or file path(s): relative, absolute, Windows or Unix style")
    p.add_argument("-t", "--timestamp-frequency", type=positive_seconds, metavar="SECONDS",
                   help="put a timestamp roughly every SECONDS seconds (one request per timestamp). "
                        "Default: automatic, as long as the model's context allows")
    p.add_argument("-e", "--endpoint", metavar="URL",
                   help=f"OpenAI-compatible endpoint, e.g. host:port, http://host:port/v1 or the full "
                        f".../audio/transcriptions URL (default: {ENDPOINT})")
    p.add_argument("-m", "--model", help=f"model name (default: {MODEL}, or an ASR model the endpoint lists)")
    return p


def main():
    fix_console()
    parser = build_parser()
    args = parser.parse_args()
    if not args.inputs:
        parser.print_help()
        sys.exit(0)

    try:
        cfg = build_config(args.endpoint, args.model, args.timestamp_frequency)
    except UserError as e:
        print(f"Error: {e}")
        sys.exit(2)
    print(f"Endpoint: {cfg.endpoint}  |  Model: {cfg.model}  |  Timestamps: {cfg.chunk_label}")

    failed = 0
    for n, item in enumerate(args.inputs, 1):
        print(f"\n=== [{n}/{len(args.inputs)}] ===" if len(args.inputs) > 1 else "")
        try:
            process(item, cfg)
        except UserError as e:
            failed += 1
            print(f"\nError: {e}")
        except KeyboardInterrupt:
            print("\nStopped by user.")
            sys.exit(130)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
