# transcribe-local-videos-audios.py - transcribe a local audio/video file with Whisper large-v3
#
# Usage: python transcribe-local-videos-audios.py "path/to/video_or_audio"
#
# The audio is decoded once (ffmpeg -> RAM), split into ~5 min blocks at quiet moments, and each
# block is transcribed with the transformers pipeline in batched 30 s windows (much faster than
# sequential decoding). Output goes to script_dir/transcriptions/<timestamp>.txt.
import os
import shutil
import subprocess
import sys
import time
import warnings
from datetime import datetime
from pathlib import Path

import numpy as np
import torch
from transformers import pipeline
from transformers.utils import logging as hf_logging

warnings.filterwarnings("ignore", category=UserWarning)
warnings.filterwarnings("ignore", category=FutureWarning)
hf_logging.set_verbosity_error()

# ---------------- CONFIG ----------------
MODEL_NAME = "openai/whisper-large-v3"
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
BLOCK_SEC = 300                  # 5 minutes per progress/output block
SEARCH_SEC = 20                  # cut blocks at the quietest moment within +/- this window
BATCH_SIZE = 8 if DEVICE == "cuda" else 2    # 30 s windows decoded in parallel (16/32 aren't faster, just use more VRAM)
LANGUAGE = None                  # None = auto-detect, or e.g. "en", "fr", "tr"
SAMPLE_RATE = 16000

SAVE_DIR = Path(__file__).resolve().parent / "transcriptions"
# ----------------------------------------


def get_timestamp():
    return datetime.now().strftime("%Y-%m-%d_%H-%M-%S")


def seconds_to_hhmmss(seconds: float) -> str:
    ms = int(round(seconds * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}" if h else f"{m:02d}:{s:02d}.{ms:03d}"


def new_output_path() -> Path:
    SAVE_DIR.mkdir(parents=True, exist_ok=True)
    stamp = get_timestamp()
    p, i = SAVE_DIR / f"{stamp}.txt", 2
    while p.exists():
        p, i = SAVE_DIR / f"{stamp}_{i}.txt", i + 1
    return p


def fix_console():
    """Never crash on characters the console can't print (e.g. cp1252 or redirected output)."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass


def clean_path(raw: str) -> str:
    """Accept quoted / ~ / relative / forward- or back-slashed paths."""
    s = raw.strip().strip('"').strip("'").strip()
    for cand in (s, os.path.expanduser(s), os.path.expandvars(os.path.expanduser(s)),
                 s.replace("/", os.sep).replace("\\", os.sep)):
        if os.path.isfile(cand):
            return os.path.abspath(cand)
    return os.path.abspath(os.path.expanduser(s))


def load_audio(path: str) -> np.ndarray:
    """Decode any audio/video file to 16 kHz mono float32, in memory."""
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg:
        cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-nostdin",
               "-i", path, "-vn", "-sn", "-dn", "-ac", "1", "-ar", str(SAMPLE_RATE),
               "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"]
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL)
        if p.returncode != 0 or not p.stdout:
            raise RuntimeError("ffmpeg could not decode audio: " +
                               (p.stderr.decode("utf-8", "replace").strip() or "no audio track"))
        return np.frombuffer(p.stdout, dtype="<f4").astype(np.float32)
    import librosa  # slower fallback when ffmpeg isn't on PATH
    y, _ = librosa.load(path, sr=SAMPLE_RATE, mono=True)
    return y.astype(np.float32)


def split_blocks(audio: np.ndarray, block_sec=BLOCK_SEC, search_sec=SEARCH_SEC, sr=SAMPLE_RATE):
    """Split into [(start_sec, samples)], cutting at the quietest 200 ms near each boundary
    (no overlap, so no duplicated text between blocks)."""
    n, target, search, frame = len(audio), int(block_sec * sr), int(search_sec * sr), sr // 5
    cuts, pos = [0], 0
    while n - pos > target + search:
        lo = pos + target - search
        seg = audio[lo:pos + target + search]
        usable = len(seg) // frame * frame
        energy = np.square(seg[:usable].reshape(-1, frame)).mean(axis=1)
        pos = lo + int(energy.argmin()) * frame + frame // 2
        cuts.append(pos)
    cuts.append(n)
    return [(a / sr, audio[a:b]) for a, b in zip(cuts, cuts[1:]) if b > a]


def load_model():
    print(f"Loading {MODEL_NAME} on {DEVICE} ...")
    t0 = time.time()
    pipe = pipeline(
        "automatic-speech-recognition",
        model=MODEL_NAME,
        device=0 if DEVICE == "cuda" else -1,
        dtype=torch.float16 if DEVICE == "cuda" else torch.float32,
    )
    print(f"Model loaded in {time.time() - t0:.1f} seconds\n")
    return pipe


def transcribe_blocks(pipe, blocks, f):
    """Transcribe blocks in order, writing each to `f` as soon as it's done."""
    generate_kwargs = {"task": "transcribe"}
    if LANGUAGE:
        generate_kwargs["language"] = LANGUAGE
    total = len(blocks)

    for i, (start_sec, audio_chunk) in enumerate(blocks, 1):
        chunk_start_str = seconds_to_hhmmss(start_sec)
        print(f"[{i}/{total}] {chunk_start_str} -> ", end="", flush=True)
        try:
            with torch.inference_mode():
                result = pipe(
                    {"raw": audio_chunk, "sampling_rate": SAMPLE_RATE},
                    chunk_length_s=30,
                    batch_size=BATCH_SIZE,
                    return_timestamps=True,
                    generate_kwargs=generate_kwargs,
                )
            text = result["text"].strip()
            f.write(f"[{chunk_start_str}]\n{text}\n\n")

            if result.get("chunks"):
                f.write("Detailed chunks:\n")
                block_end = start_sec + len(audio_chunk) / SAMPLE_RATE
                for c in result["chunks"]:
                    s, e = c.get("timestamp") or (None, None)
                    if s is not None:
                        e_abs = start_sec + e if e is not None else block_end
                        f.write(f"[{seconds_to_hhmmss(start_sec + s)} → {seconds_to_hhmmss(e_abs)}] "
                                f"{c['text'].strip()}\n")
                    else:
                        f.write(f"{c['text'].strip()}\n")
                f.write("\n")
            f.flush()
            print(text[:80] + ("..." if len(text) > 80 else ""))
        except Exception as e:
            print(f"ERROR: {e}")
            f.write(f"[ERROR at {chunk_start_str}] {e}\n\n")
            f.flush()
        finally:
            if DEVICE == "cuda":
                torch.cuda.empty_cache()   # hand cached VRAM back between blocks


def main():
    fix_console()
    if len(sys.argv) < 2:
        print('Usage: python transcribe-local-videos-audios.py "path/to/video_or_audio"')
        sys.exit(1)

    abs_path = clean_path(" ".join(sys.argv[1:]) if len(sys.argv) > 2 else sys.argv[1])
    if not os.path.isfile(abs_path):
        print(f"File not found: {abs_path}")
        sys.exit(1)
    print(f"Input file: {abs_path}")

    output_path = new_output_path()
    print(f"Transcription will be saved to: {output_path}\n")

    try:
        audio = load_audio(abs_path)
        duration = len(audio) / SAMPLE_RATE
        print(f"Duration: {seconds_to_hhmmss(duration)} ({duration:.1f} s)")
        blocks = split_blocks(audio)
        print(f"Will process {len(blocks)} block(s) (~{BLOCK_SEC // 60} min each)\n")

        pipe = load_model()
        t0 = time.time()
        with open(output_path, "w", encoding="utf-8") as f:
            f.write(f"File: {abs_path}\n")
            f.write(f"Started: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n")
            f.write(f"Model: {MODEL_NAME}\n")
            f.write(f"Device: {DEVICE}\n\n")
            f.flush()
            transcribe_blocks(pipe, blocks, f)

        print(f"\nDone in {time.time() - t0:.1f} s! Transcription saved to: {output_path}")

    except KeyboardInterrupt:
        print("\n\nInterrupted by user. Partial transcription saved.")
        sys.exit(130)
    except Exception as e:
        print(f"\nUnexpected error: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
