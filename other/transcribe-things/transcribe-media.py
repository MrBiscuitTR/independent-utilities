#!/usr/bin/env python3
"""
transcribe-media.py - transcribe a URL (YouTube, podcast/RSS pages, DASH/HLS manifests, anything
yt-dlp supports) or a local file with Whisper large-v3 running locally on your GPU - or, with
-e/--endpoint, with any OpenAI-compatible transcription server instead (no torch, no VRAM).

Same in-memory pipeline as transcribe-anything.py (nothing but the transcript touches disk).
Needs transcribe-anything.py (and, for local Whisper, transcribe-local-videos-audios.py) next to it.
Run with -h for usage and examples.
"""
import argparse
import importlib.util
import sys
import time
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True   # don't leave a __pycache__ next to the scripts when loading them


def _load(filename, name):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ta = _load("transcribe-anything.py", "transcribe_anything")   # fetching / decoding / endpoint (stdlib only)
_wh = None


def whisper():
    """Import the Whisper engine (torch + transformers) only when it's actually needed."""
    global _wh
    if _wh is None:
        _wh = _load("transcribe-local-videos-audios.py", "transcribe_local")
    return _wh


def process_whisper(raw_input, pipe_holder, block_sec):
    import numpy as np
    wh = whisper()
    kind, target = ta.resolve_input(raw_input)
    print(f"Input: {raw_input}")
    pcm, meta = ta.load_pcm(kind, target)

    audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
    del pcm
    duration = len(audio) / wh.SAMPLE_RATE
    search = wh.SEARCH_SEC if block_sec == wh.BLOCK_SEC else min(wh.SEARCH_SEC, max(0.4, block_sec * 0.1))
    blocks = wh.split_blocks(audio, block_sec, search)
    print(f"Duration: {wh.seconds_to_hhmmss(duration)} ({duration:.1f} s) -> {len(blocks)} block(s)\n")

    if not pipe_holder:
        pipe_holder.append(wh.load_model())     # load once, reuse for every input

    out = wh.new_output_path()
    t0 = time.time()
    with open(out, "w", encoding="utf-8") as f:
        f.write(f"Input: {raw_input}\n")
        if kind == "url":
            f.write(f"URL: {meta.get('webpage_url') or target}\n")
            if meta.get("title"):
                f.write(f"Title: {meta['title']}\n")
        else:
            f.write(f"File: {target}\n")
        f.write(f"Started: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n")
        f.write(f"Model: {wh.MODEL_NAME}\n")
        f.write(f"Device: {wh.DEVICE}\n")
        f.write(f"Duration: {wh.seconds_to_hhmmss(duration)} ({duration:.1f} s)\n\n")
        f.flush()
        wh.transcribe_blocks(pipe_holder[0], blocks, f)
    print(f"\nDone in {time.time() - t0:.1f} s. Transcription saved to: {out}")


EXAMPLES = r"""
examples:
  Local Whisper large-v3 (GPU) on a URL or a file:
    python transcribe-media.py "https://www.youtube.com/watch?v=nm15osUkegk"
    python transcribe-media.py "C:\Users\me\My Videos\talk.mp4"
    python transcribe-media.py ./recordings/call.m4a ~/audio/note.ogg "/c/Users/me/a b.mp3"

  A block header every 60 s (Whisper's per-sentence timestamps are always included):
    python transcribe-media.py -t 60 "talk.mp4"

  Use an OpenAI-compatible server instead of local Whisper (URL is normalised):
    python transcribe-media.py -e 10.66.66.2:11435 "https://youtu.be/7-mLTwjTMI0"
    python transcribe-media.py -e http://localhost:8080/v1/audio/transcriptions -m whisper-1 "talk.mp4"
    python transcribe-media.py -e localhost:8080 -t 30 "talk.mp4"

  Inputs accept the same forms as transcribe-anything.py: http(s) URLs, URLs without https://,
  file:// URLs, relative/absolute paths, Windows or Unix slashes, ~, spaces (quote them).

output:
  script_folder/transcriptions/YYYY-MM-DD_HH-MM-SS.txt
"""


def main():
    ta.fix_console()
    p = argparse.ArgumentParser(
        prog="transcribe-media.py",
        description="Transcribe URLs or local audio/video with local Whisper large-v3, "
                    "or with an OpenAI-compatible endpoint (-e). Everything stays in memory.",
        epilog=EXAMPLES, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("inputs", nargs="*", metavar="URL_OR_FILE", help="URL(s) and/or file path(s)")
    p.add_argument("-e", "--endpoint", metavar="URL",
                   help="use this OpenAI-compatible server instead of local Whisper "
                        "(host:port, http://host:port/v1, or the full .../audio/transcriptions URL)")
    p.add_argument("-m", "--model", help="model name for -e (default: an ASR model the server lists)")
    p.add_argument("-t", "--timestamp-frequency", type=ta.positive_seconds, metavar="SECONDS",
                   help="timestamp roughly every SECONDS seconds (default: 300 s blocks for Whisper, "
                        "automatic by context size for -e)")
    args = p.parse_args()
    if not args.inputs:
        p.print_help()
        sys.exit(0)
    if args.model and not args.endpoint:
        p.error("-m/--model only applies together with -e/--endpoint")

    cfg = None
    if args.endpoint:
        try:
            cfg = ta.build_config(args.endpoint, args.model, args.timestamp_frequency)
        except ta.UserError as e:
            print(f"Error: {e}")
            sys.exit(2)
        print(f"Endpoint: {cfg.endpoint}  |  Model: {cfg.model}  |  Timestamps: {cfg.chunk_label}")

    pipe_holder, failed = [], 0
    for n, item in enumerate(args.inputs, 1):
        print(f"\n=== [{n}/{len(args.inputs)}] ===" if len(args.inputs) > 1 else "")
        try:
            if cfg:
                ta.process(item, cfg)
            else:
                process_whisper(item, pipe_holder, args.timestamp_frequency or whisper().BLOCK_SEC)
        except ta.UserError as e:
            failed += 1
            print(f"\nError: {e}")
        except KeyboardInterrupt:
            print("\nStopped by user. Partial transcription saved.")
            sys.exit(130)
        except Exception as e:
            failed += 1
            print(f"\nUnexpected error: {type(e).__name__}: {e}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
