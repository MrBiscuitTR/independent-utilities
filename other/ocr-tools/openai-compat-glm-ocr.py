#!/usr/bin/env python3
"""OCR an image or PDF via an OpenAI-compatible llama.cpp server (GLM-OCR).
Usage:  python ocr.py "path/to/file.pdf"      (also .png/.jpg/.jpeg, other formats converted)
Output: Markdown on stdout, progress on stderr ->  python ocr.py "doc.pdf" > doc.md
Deps:   stdlib + PyMuPDF (PDFs / non-PNG/JPEG images only).
"""
import base64, json, os, re, sys, urllib.error, urllib.request
from pathlib import Path

API_URL = "http://10.66.66.2:11435/v1/chat/completions"
MODEL = "glm-ocr"
PROMPT = "Text Recognition:"   # or "Table Recognition:" / "Formula Recognition:"
DPI = 200                      # 72 = PDF's native 1:1 point size (too small for OCR)
TIMEOUT = 600                  # seconds per page (first call may wait for llama-swap to load the model)
RAW_MIME = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg"}

"""
# My recommended model, which is also the reference model:
# GLM-OCR 0.9B (MIT, zai-org), official ggml-org GGUF.
  # Reads regions/pages, not whole PDFs. For PDFs use the glmocr SDK (layout model) pointed at llama-swap.
  # Prompts (image first): "Text Recognition:" | "Formula Recognition:" | "Table Recognition:" | "请按下列JSON格式输出图中信息:\n{schema}"
  # Example extraction prompt: 请按下列JSON格式输出图中信息:\n{"invoice_number": "", "date": "", "total": "", "vendor": {"name": "", "address": ""}}
  # ===== #
# My recommended llama.cpp parameters:
  # flash-attn OFF: reported broken output with FA on for this arch (llama.cpp discussion #19721).
  #   -> no quantized V cache possible (needs FA); KV is tiny for a 0.5B decoder anyway.
  # Sampling = official SDK (temp 0.01) + top-k 1 => effectively greedy. Requests can override.
  # repeat-penalty 1.1 matches common GLM-OCR batch scripts; drop to 1.0 if tables lose repeated cells.
  # --parallel 4 because the SDK OCRs layout regions concurrently; kv-unified lets one big page use the whole ctx.
  # No --spec-type: llama.cpp's glm4 path doesn't use GLM-OCR's MTP layer.

    --model "[path]/GLM-OCR-Q8_0.gguf"
    --mmproj "[path]/mmproj-GLM-OCR-Q8_0.gguf"
    --n-gpu-layers 999
    --flash-attn on
    --ctx-size 32768
    --parallel 4
    --kv-unified
    --threads 8
    --jinja
    --temp 0.01
    --top-k 1
    --repeat-penalty 1.1
    --no-warmup


"""

def clean_path(raw: str) -> Path:
    """Handles quoted/unquoted, relative/absolute, ~, %VARS%/$VARS, / or \\, git-bash /c/... paths."""
    s = raw.strip().strip('"').strip("'")
    s = os.path.expandvars(os.path.expanduser(s))
    if os.name == "nt" and re.match(r"^/[a-zA-Z]/", s):   # /c/Users/... -> C:/Users/...
        s = f"{s[1]}:{s[2:]}"
    return Path(s).resolve()


def pages(path: Path):
    """Yields (image_bytes, mime) per page. Everything stays in memory, nothing written to disk."""
    ext = path.suffix.lower()
    if ext in RAW_MIME:                       # send the original bytes untouched
        yield path.read_bytes(), RAW_MIME[ext]
        return
    import pymupdf                            # only imported when actually needed
    if ext == ".pdf":
        with pymupdf.open(str(path)) as doc:
            if doc.needs_pass:
                sys.exit("Error: PDF is password-protected.")
            for page in doc:
                yield page.get_pixmap(dpi=DPI, alpha=False).tobytes("png"), "image/png"
    else:                                     # bmp/gif/tiff/etc. -> lossless PNG
        yield pymupdf.Pixmap(str(path)).tobytes("png"), "image/png"


def ocr(data: bytes, mime: str) -> str:
    payload = {
        "model": MODEL,
        "messages": [{"role": "user", "content": [
            {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{base64.b64encode(data).decode()}"}},
            {"type": "text", "text": PROMPT},   # GLM-OCR: image first, then task prompt
        ]}],
        "max_tokens": 8192,
        "temperature": 0.01,
    }
    req = urllib.request.Request(API_URL, data=json.dumps(payload).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return json.loads(r.read())["choices"][0]["message"]["content"]
    except urllib.error.HTTPError as e:      # surface llama.cpp's actual error message
        raise RuntimeError(f"HTTP {e.code}: {e.read().decode(errors='replace')[:500]}") from None


def main():
    if len(sys.argv) < 2:
        sys.exit(f'Usage: python {Path(sys.argv[0]).name} "path/to/file.pdf|png|jpg"')
    path = clean_path(" ".join(sys.argv[1:]))   # also survives a forgotten quote around single spaces
    if not path.is_file():
        sys.exit(f"Error: not a file: {path}")
    sys.stdout.reconfigure(encoding="utf-8")     # Windows console/redirect would choke on é, ş, ğ...

    print(f"Processing: {path}", file=sys.stderr)
    for i, (data, mime) in enumerate(pages(path), 1):
        print(f"  page {i}...", file=sys.stderr, flush=True)
        try:
            text = ocr(data, mime)
        except Exception as e:
            text = f"[OCR failed on page {i}: {e}]"
            print(f"  {text}", file=sys.stderr)
        print(f"\n<!-- page {i} -->\n{text}", flush=True)


if __name__ == "__main__":
    main()