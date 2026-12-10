/* text-converters.js — Binary / Hex / Decimal / Base64 ↔ Text, RGB ↔ Hex color.
 * Pure JS, no dependencies, no external requests.
 *
 * Text is converted through one of three Unicode views, picked per section:
 *   utf8  — the UTF-8 bytes (what files, URLs and network protocols carry). Default.
 *   cp    — one number per Unicode code point (U+00E9 → e9, U+1F600 → 1f600).
 *   utf16 — UTF-16 code units, i.e. what JavaScript / Java / Windows store
 *           (an emoji becomes a surrogate pair: d83d de00).
 * Every section converts live in both directions; whichever side was edited
 * last is the source of truth when an option changes.
 */
(function () {
"use strict";

const $ = id => document.getElementById(id);

// -- Unicode helpers -----------------------------------------------------------
const utf8Enc = new TextEncoder();

// Strict UTF-8 decode; returns null on invalid sequences so the UI can say so.
function decodeUtf8(bytes) {
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch (_) { return null; }
}

// Text → array of integers in the chosen view.
function textToUnits(text, mode) {
    if (mode === "utf8") return Array.from(utf8Enc.encode(text));
    if (mode === "utf16") {
        const out = new Array(text.length);
        for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
        return out;
    }
    const out = [];
    for (const ch of text) out.push(ch.codePointAt(0));
    return out;
}

// Array of integers → { text, error }. Range errors name the offending value.
function unitsToText(units, mode) {
    if (mode === "utf8") {
        const bad = units.findIndex(u => u > 0xff);
        if (bad !== -1) return { error: `value #${bad + 1} (${units[bad]}) is larger than one byte (max 255) — switch to “Code points” or “UTF-16” if you meant a character number` };
        const text = decodeUtf8(new Uint8Array(units));
        if (text === null) return { error: "these bytes are not valid UTF-8 text (an incomplete or invalid multi-byte sequence)" };
        return { text };
    }
    if (mode === "utf16") {
        const bad = units.findIndex(u => u > 0xffff);
        if (bad !== -1) return { error: `value #${bad + 1} is larger than one UTF-16 unit (max ffff) — use “Code points” for characters above U+FFFF` };
        let text = "";
        for (let i = 0; i < units.length; i += 4096) text += String.fromCharCode.apply(null, units.slice(i, i + 4096));
        return { text, warn: hasLoneSurrogate(text) ? "contains an unpaired surrogate — shown as �" : "" };
    }
    let text = "";
    for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (u > 0x10ffff) return { error: `value #${i + 1} is above U+10FFFF, the last Unicode code point` };
        if (u >= 0xd800 && u <= 0xdfff) return { error: `value #${i + 1} (U+${u.toString(16).toUpperCase()}) is a surrogate, not a character — use “UTF-16” mode for surrogate pairs` };
        text += String.fromCodePoint(u);
    }
    return { text };
}

function hasLoneSurrogate(s) {
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
            const n = s.charCodeAt(i + 1);
            if (n >= 0xdc00 && n <= 0xdfff) { i++; continue; }
            return true;
        }
        if (c >= 0xdc00 && c <= 0xdfff) return true;
    }
    return false;
}

// Bits/digits a single unit needs in each view, for padding and for splitting
// separator-less input.
const UNIT_WIDTH = {
    2:  { utf8: 8, utf16: 16, cp: null },   // code points vary 8/16/21 bits
    16: { utf8: 2, utf16: 4,  cp: null },   // code points vary 2–6 digits
    10: { utf8: null, utf16: null, cp: null }
};

// -- Number formatting / parsing -----------------------------------------------
function formatUnits(units, radix, mode, opt) {
    const sep = opt.sep;
    return units.map(u => {
        let s = u.toString(radix);
        if (radix === 2) s = s.padStart(mode === "cp" ? (u > 0xffff ? 21 : u > 0xff ? 16 : 8) : UNIT_WIDTH[2][mode], "0");
        if (radix === 16) {
            const w = mode === "cp" ? (u > 0xffff ? 5 : u > 0xff ? 4 : 2) : UNIT_WIDTH[16][mode];
            s = s.padStart(w, "0");
            if (opt.upper) s = s.toUpperCase();
            if (opt.prefix === "0x") s = "0x" + s;
            else if (opt.prefix === "\\x") s = (mode === "cp" && u > 0xff) ? "\\u{" + s + "}" : (mode === "utf16" ? "\\u" + s : "\\x" + s);
            else if (opt.prefix === "%") s = "%" + s;
            else if (opt.prefix === "U+") s = "U+" + s.toUpperCase().padStart(4, "0");
        }
        return s;
    }).join(sep);
}

// Parse numbers out of loosely formatted input. Accepts any whitespace / comma /
// colon / semicolon / dash separators and common prefixes (0x, \x, \u, \u{…},
// %, U+, 0b). Returns { units } or { error } with the first offending token.
function parseUnits(input, radix, mode) {
    let s = input.trim();
    if (!s) return { units: [] };

    if (radix === 16) {
        // \u{1f600} and U+1F600 style first, then strip simple prefixes.
        s = s.replace(/\\u\{([0-9a-f]+)\}/gi, " $1 ")
             .replace(/(?:\\x|\\u|0x|U\+|%)/gi, " ");
    } else if (radix === 2) {
        s = s.replace(/0b/gi, " ");
    }
    const tokens = s.split(/[\s,;:\-|]+/).filter(Boolean);
    const digitRe = radix === 2 ? /^[01]+$/ : radix === 16 ? /^[0-9a-f]+$/i : /^[0-9]+$/;

    // A single long run with no separators: split it at the fixed unit width.
    let parts = tokens;
    const w = UNIT_WIDTH[radix][mode];
    if (tokens.length === 1 && w && tokens[0].length > w && digitRe.test(tokens[0])) {
        const t = tokens[0];
        if (t.length % w !== 0) {
            return { error: `${t.length} digits do not split evenly into ${w}-digit ${radix === 2 ? "bytes" : "units"} — add separators or check for a missing digit`, partial: true };
        }
        parts = t.match(new RegExp(`.{${w}}`, "g"));
    }

    const units = [];
    for (let i = 0; i < parts.length; i++) {
        const t = parts[i];
        if (!digitRe.test(t)) return { error: `“${t.length > 24 ? t.slice(0, 24) + "…" : t}” is not a valid ${radix === 2 ? "binary" : radix === 16 ? "hex" : "decimal"} number (item #${i + 1})` };
        if (t.length > 32) return { error: `item #${i + 1} is far too long to be a single value` };
        units.push(parseInt(t, radix));
    }
    return { units, tokens: parts.length };
}

// -- Base64 --------------------------------------------------------------------
function bytesToB64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
}

function formatB64(b64, variant, wrap) {
    if (variant === "url") b64 = b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    if (wrap > 0) b64 = b64.replace(new RegExp(`(.{${wrap}})`, "g"), "$1\n").replace(/\n$/, "");
    return b64;
}

// Accepts standard and URL-safe alphabets, whitespace / line breaks, a
// data:…;base64, prefix, and missing padding.
function b64ToBytes(input) {
    let s = input.trim();
    const dataUrl = s.match(/^data:([^;,]*)(?:;[^,]*)?;base64,/i);
    let declaredMime = null;
    if (dataUrl) { declaredMime = dataUrl[1] || null; s = s.slice(dataUrl[0].length); }
    s = s.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    const bad = s.replace(/=+$/, "").search(/[^A-Za-z0-9+/]/);
    if (bad !== -1) return { error: `character “${s[bad]}” at position ${bad + 1} is not part of Base64` };
    s = s.replace(/=+$/, "");
    if (s.length % 4 === 1) return { error: "length is off by one character — the input is truncated or has an extra character", partial: true };
    s += "=".repeat((4 - (s.length % 4)) % 4);
    let bin;
    try { bin = atob(s); } catch (_) { return { error: "not valid Base64" }; }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { bytes, declaredMime };
}

// Magic-byte sniffing — only formats a browser can display in <img>.
function detectImageMime(b) {
    if (!b || b.length < 4) return null;
    const at = (i, ...v) => v.every((x, k) => b[i + k] === x);
    if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
    if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
    if (b.length >= 6 && at(0, 0x47, 0x49, 0x46, 0x38) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return "image/gif";
    if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
    if (b.length >= 12 && at(4, 0x66, 0x74, 0x79, 0x70) && (at(8, 0x61, 0x76, 0x69, 0x66) || at(8, 0x61, 0x76, 0x69, 0x73))) return "image/avif";
    if (at(0, 0x00, 0x00, 0x01, 0x00)) return "image/x-icon";
    if (at(0, 0x42, 0x4d) && b.length >= 26) return "image/bmp";
    // SVG is text: look for an <svg tag near the start.
    const head = new TextDecoder("utf-8", { fatal: false }).decode(b.subarray(0, 512)).trimStart().toLowerCase();
    if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "image/svg+xml";
    return null;
}

// -- UI helpers ----------------------------------------------------------------
function setStatus(el, msg, cls) {
    el.textContent = msg || "";
    el.className = "conv-status" + (cls ? " " + cls : "");
}

function flash(btn, label) {
    const orig = btn.dataset.label || btn.textContent;
    btn.dataset.label = orig;
    btn.textContent = label;
    btn.classList.add("copied");
    clearTimeout(btn._t);
    btn._t = setTimeout(() => { btn.textContent = orig; btn.classList.remove("copied"); }, 1500);
}

function copyText(btn, text) {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => flash(btn, "Copied!"), () => flash(btn, "Copy failed"));
}

const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;
const UNIT_NAME = { utf8: "byte", utf16: "UTF-16 unit", cp: "code point" };

// Debounce, but run immediately for short input so typing feels instant.
function live(fn, getLen) {
    let t = null;
    return () => {
        clearTimeout(t);
        if (getLen() < 20000) fn(); else t = setTimeout(fn, 200);
    };
}

// -- Numeric sections (binary / hex / decimal) ---------------------------------
function setupNumeric(cfg) {
    const textEl = $(cfg.text), numEl = $(cfg.num), statusEl = $(cfg.status);
    const modeEl = $(cfg.mode);
    let lastSide = "text";

    // Code points vary in width, so "no separator" would be undecodable —
    // fall back to a space in that mode.
    const opts = () => ({
        sep: (cfg.sepEl ? $(cfg.sepEl).value.replace("\\n", "\n") : " ") || (modeEl.value === "cp" ? " " : ""),
        upper: cfg.caseEl ? $(cfg.caseEl).value === "upper" : false,
        prefix: cfg.prefixEl ? $(cfg.prefixEl).value : ""
    });

    function forward() {
        lastSide = "text";
        const text = textEl.value, mode = modeEl.value;
        if (!text) { numEl.value = ""; return setStatus(statusEl, ""); }
        const units = textToUnits(text, mode);
        numEl.value = formatUnits(units, cfg.radix, mode, opts());
        const chars = [...text].length;
        setStatus(statusEl, `${plural(chars, "character")} → ${plural(units.length, UNIT_NAME[mode])}`, "ok");
    }

    function reverse() {
        lastSide = "num";
        const v = numEl.value, mode = modeEl.value;
        if (!v.trim()) { textEl.value = ""; return setStatus(statusEl, ""); }
        const p = parseUnits(v, cfg.radix, mode);
        if (p.error) return setStatus(statusEl, p.error, p.partial ? "" : "err");
        const r = unitsToText(p.units, mode);
        if (r.error) return setStatus(statusEl, r.error, "err");
        textEl.value = r.text;
        setStatus(statusEl, `${plural(p.units.length, UNIT_NAME[mode])} → ${plural([...r.text].length, "character")}` + (r.warn ? " — " + r.warn : ""), r.warn ? "" : "ok");
    }

    textEl.addEventListener("input", live(forward, () => textEl.value.length));
    numEl.addEventListener("input", live(reverse, () => numEl.value.length));

    // Option changes re-run from whichever side the user typed into last.
    [cfg.mode, cfg.sepEl, cfg.caseEl, cfg.prefixEl].filter(Boolean).forEach(id => {
        $(id).addEventListener("change", () => (lastSide === "num" && numEl.value.trim()) ? reverse() : forward());
    });

    $(cfg.clear).addEventListener("click", () => {
        textEl.value = ""; numEl.value = ""; setStatus(statusEl, ""); lastSide = "text"; textEl.focus();
    });
}

setupNumeric({ radix: 2,  text: "binText", num: "binOutput", status: "binStatus", mode: "binMode", sepEl: "binSep", clear: "binClearBtn" });
setupNumeric({ radix: 16, text: "hexText", num: "hexOutput", status: "hexStatus", mode: "hexMode", sepEl: "hexSep", caseEl: "hexCase", prefixEl: "hexPrefix", clear: "hexClearBtn" });
setupNumeric({ radix: 10, text: "decText", num: "decOutput", status: "decStatus", mode: "decMode", sepEl: "decSep", clear: "decClearBtn" });

// -- Base64 section ------------------------------------------------------------
const b64Text = $("b64Text"), b64Output = $("b64Output"), b64Status = $("b64Status");
const b64Variant = $("b64Variant"), b64Wrap = $("b64Wrap");
const b64Extra = $("b64Extra"), b64Img = $("b64Img"), b64ImgWrap = $("b64ImgWrap");
const b64Info = $("b64Info"), b64DataUrl = $("b64DataUrl");
let b64LastSide = "text";
let b64Bytes = null;        // decoded / loaded bytes, for download + data URL
let b64Mime = null;
let b64FileName = null;
let b64ObjUrl = null;

function b64ClearExtra() {
    b64Extra.hidden = true;
    b64ImgWrap.hidden = true;
    b64Img.removeAttribute("src");
    if (b64ObjUrl) { URL.revokeObjectURL(b64ObjUrl); b64ObjUrl = null; }
    b64Bytes = null; b64Mime = null; b64FileName = null;
    b64Text.readOnly = false;
    b64Text.classList.remove("is-binary");
}

// Shows the image preview / data URL / download row for raw bytes.
function b64ShowExtra(bytes, mime, label) {
    b64Bytes = bytes; b64Mime = mime || "application/octet-stream";
    b64Extra.hidden = false;
    b64Info.textContent = label;
    b64DataUrl.value = `data:${b64Mime};base64,` + bytesToB64(bytes);
    const img = detectImageMime(bytes);
    if (img) {
        if (b64ObjUrl) URL.revokeObjectURL(b64ObjUrl);
        b64ObjUrl = URL.createObjectURL(new Blob([bytes], { type: img }));
        b64Img.src = b64ObjUrl;
        b64ImgWrap.hidden = false;
    } else {
        b64ImgWrap.hidden = true;
    }
}

function b64Forward() {
    b64LastSide = "text";
    b64ClearExtra();
    const text = b64Text.value;
    if (!text) { b64Output.value = ""; return setStatus(b64Status, ""); }
    const bytes = utf8Enc.encode(text);
    b64Output.value = formatB64(bytesToB64(bytes), b64Variant.value, +b64Wrap.value);
    setStatus(b64Status, `${plural([...text].length, "character")} → ${plural(bytes.length, "UTF-8 byte")} → ${plural(b64Output.value.replace(/\s/g, "").length, "Base64 character")}`, "ok");
}

function b64Reverse() {
    b64LastSide = "b64";
    b64ClearExtra();
    const v = b64Output.value;
    if (!v.trim()) { b64Text.value = ""; return setStatus(b64Status, ""); }
    const r = b64ToBytes(v);
    if (r.error) return setStatus(b64Status, r.error, r.partial ? "" : "err");
    const text = decodeUtf8(r.bytes);
    const img = detectImageMime(r.bytes);
    if (text !== null && !img && !/[\x00-\x08\x0e-\x1f]/.test(text)) {
        b64Text.value = text;
        setStatus(b64Status, `${plural(r.bytes.length, "byte")} → ${plural([...text].length, "character")} of UTF-8 text`, "ok");
        return;
    }
    // Binary payload: don't dump mojibake into the textarea.
    const mime = img || r.declaredMime || "application/octet-stream";
    b64Text.value = `[binary data — ${plural(r.bytes.length, "byte")}${img ? ", " + img : ""}. Use “Download” below to save it.]`;
    b64Text.readOnly = true;
    b64Text.classList.add("is-binary");
    b64ShowExtra(r.bytes, mime, `${mime} — ${plural(r.bytes.length, "byte")}`);
    setStatus(b64Status, img ? `decoded an image (${img}) — preview below` : "decoded bytes are not text — download them below", "ok");
}

b64Text.addEventListener("input", live(b64Forward, () => b64Text.value.length));
b64Output.addEventListener("input", live(b64Reverse, () => b64Output.value.length));
[b64Variant, b64Wrap].forEach(el => el.addEventListener("change", () => {
    if (b64FileName && b64Bytes) {          // re-format a loaded file's output
        b64Output.value = formatB64(bytesToB64(b64Bytes), b64Variant.value, +b64Wrap.value);
        return;
    }
    (b64LastSide === "b64" && b64Output.value.trim()) ? b64Reverse() : b64Forward();
}));

// The binary placeholder is read-only; clicking it offers a way back to typing.
b64Text.addEventListener("focus", () => {
    if (b64Text.readOnly) setStatus(b64Status, "the text side holds binary data — press Clear to type new text", "");
});

$("b64ClearBtn").addEventListener("click", () => {
    b64ClearExtra();
    b64Text.value = ""; b64Output.value = ""; setStatus(b64Status, ""); b64LastSide = "text"; b64Text.focus();
});

// File → Base64 (any type; images get a preview).
const b64FileInput = $("b64FileInput");
$("b64FileBtn").addEventListener("click", () => b64FileInput.click());
b64FileInput.addEventListener("change", () => {
    const file = b64FileInput.files && b64FileInput.files[0];
    b64FileInput.value = "";               // so picking the same file again re-fires
    if (!file) return;
    file.arrayBuffer().then(buf => {
        const bytes = new Uint8Array(buf);
        b64ClearExtra();
        b64LastSide = "file";
        b64Output.value = formatB64(bytesToB64(bytes), b64Variant.value, +b64Wrap.value);
        b64Text.value = `[file: ${file.name} — ${plural(bytes.length, "byte")}]`;
        b64Text.readOnly = true;
        b64Text.classList.add("is-binary");
        const mime = detectImageMime(bytes) || file.type || "application/octet-stream";
        b64ShowExtra(bytes, mime, `${file.name} — ${mime}, ${plural(bytes.length, "byte")}`);
        b64FileName = file.name;
        setStatus(b64Status, `encoded ${file.name} (${plural(bytes.length, "byte")})`, "ok");
    }, () => setStatus(b64Status, "could not read the file", "err"));
});

$("b64DownloadBtn").addEventListener("click", () => {
    if (!b64Bytes) return;
    const ext = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp",
                  "image/avif": "avif", "image/x-icon": "ico", "image/bmp": "bmp", "image/svg+xml": "svg" }[b64Mime] || "bin";
    const a = document.createElement("a");
    const url = URL.createObjectURL(new Blob([b64Bytes], { type: b64Mime }));
    a.href = url;
    a.download = b64FileName || "decoded." + ext;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
});

b64Img.addEventListener("load", () => {
    b64Info.textContent += ` — ${b64Img.naturalWidth} × ${b64Img.naturalHeight} px`;
}, false);

// -- Copy buttons (generic) ----------------------------------------------------
document.querySelectorAll(".copy-btn[data-target]").forEach(btn => {
    btn.addEventListener("click", () => {
        const el = $(btn.dataset.target);
        // The "[binary data …]" placeholder is not worth copying.
        if (el && !el.classList.contains("is-binary")) copyText(btn, el.value);
    });
});

// -- RGB ↔ Hex color -----------------------------------------------------------
const rEl = $("rgbR"), gEl = $("rgbG"), bEl = $("rgbB");
const pickerEl = $("colorPicker"), hexEl = $("hexColor");
const preview = $("colorPreview"), infoEl = $("colorInfoText"), colorStatus = $("colorStatus");

const clamp = v => Math.max(0, Math.min(255, parseInt(v, 10) || 0));
const toHex = (r, g, b) => [r, g, b].map(v => v.toString(16).padStart(2, "0")).join("");

function parseHexColor(raw) {
    const h = raw.trim().replace(/^#/, "");
    if (!/^[0-9a-f]+$/i.test(h)) return null;
    if (h.length === 3 || h.length === 4) return [0, 1, 2].map(i => parseInt(h[i] + h[i], 16));
    if (h.length === 6 || h.length === 8) return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
    return null;
}

function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (d) {
        s = d / (1 - Math.abs(2 * l - 1));
        h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
        h = Math.round(h * 60); if (h < 0) h += 360;
    }
    return [h, Math.round(s * 100), Math.round(l * 100)];
}

let color = [74, 144, 226];
const fmt = {
    hex: () => "#" + toHex(...color),
    rgb: () => `rgb(${color.join(", ")})`,
    hsl: () => { const [h, s, l] = rgbToHsl(...color); return `hsl(${h}, ${s}%, ${l}%)`; }
};

// Writes the color to every control except the one being typed into.
function applyColor(rgb, from) {
    color = rgb.map(clamp);
    const hex = toHex(...color);
    if (from !== "rgb") { rEl.value = color[0]; gEl.value = color[1]; bEl.value = color[2]; }
    if (from !== "hex") hexEl.value = hex;
    if (from !== "picker") pickerEl.value = "#" + hex;
    preview.style.background = "#" + hex;
    infoEl.textContent = `${fmt.hex()} — ${fmt.rgb()} — ${fmt.hsl()}`;
    setStatus(colorStatus, "");
}

[rEl, gEl, bEl].forEach(el => el.addEventListener("input", () => {
    applyColor([rEl.value, gEl.value, bEl.value], "rgb");
    const out = [rEl, gEl, bEl].find(e => e.value !== "" && (+e.value < 0 || +e.value > 255));
    if (out) setStatus(colorStatus, "RGB values go from 0 to 255 — clamped", "err");
}));
[rEl, gEl, bEl].forEach(el => el.addEventListener("blur", () => { el.value = clamp(el.value); }));

pickerEl.addEventListener("input", () => applyColor(parseHexColor(pickerEl.value), "picker"));

hexEl.addEventListener("input", () => {
    // Accept pasted "#4A90E2", "4a90e2", "#abc" — strip anything that is not hex.
    const raw = hexEl.value.replace(/[^0-9a-fA-F]/g, "").slice(0, 8);
    if (raw !== hexEl.value) hexEl.value = raw;
    const rgb = parseHexColor(raw);
    if (rgb) applyColor(rgb, "hex");
    else setStatus(colorStatus, raw ? "enter 3 or 6 hex digits" : "", "");
});
hexEl.addEventListener("blur", () => { hexEl.value = toHex(...color); });

$("colorRandomBtn").addEventListener("click", () => {
    const v = new Uint8Array(3);
    crypto.getRandomValues(v);
    applyColor(Array.from(v), null);
});

$("colorCopyHexBtn").addEventListener("click", e => copyText(e.currentTarget, fmt.hex()));
$("colorCopyRgbBtn").addEventListener("click", e => copyText(e.currentTarget, fmt.rgb()));
$("colorCopyHslBtn").addEventListener("click", e => copyText(e.currentTarget, fmt.hsl()));

applyColor(color, null);

/* ======================================================================
   Character inspector
   Per code point: U+ code point, decimal (Windows Alt code), hex, binary,
   UTF-8 bytes, UTF-16 units, HTML entity. Click a row to copy the char.
   ====================================================================== */
const inspInput = $("inspInput");
const inspBody  = $("inspBody");
const inspStatus = $("inspStatus");
const INSP_MAX = 512;            // cap rows so huge pastes stay responsive

const toHexUpper = (n, pad) => n.toString(16).toUpperCase().padStart(pad, "0");

// Group a binary string into 4-bit nibbles for readability.
function groupBits(bin) {
    const pad = (Math.ceil(bin.length / 4)) * 4;
    bin = bin.padStart(pad, "0");
    return bin.replace(/(.{4})(?=.)/g, "$1 ");
}

// Printable label for a code point in the "Char" column.
function charCell(cp, ch) {
    if (cp === 32) return { html: "␣", note: "space" };           // ␣
    if (cp === 127) return { html: "␡", note: "DEL" };            // ␡
    if (cp < 32) return { html: String.fromCodePoint(0x2400 + cp), note: "" }; // control pictures
    if (cp >= 0x80 && cp <= 0x9F) return { html: "▯", note: "C1" };       // ▯
    return { html: ch, note: "" };
}

function renderInspector() {
    const text = inspInput.value;
    inspBody.textContent = "";
    if (!text) { setStatus(inspStatus, "", ""); return; }

    const cps = Array.from(text);        // iterates by code point
    const shown = Math.min(cps.length, INSP_MAX);
    const frag = document.createDocumentFragment();

    for (let i = 0; i < shown; i++) {
        const ch = cps[i];
        const cp = ch.codePointAt(0);
        const bytes = Array.from(utf8Enc.encode(ch));
        const utf8hex = bytes.map(b => toHexUpper(b, 2)).join(" ");
        const utf8bin = bytes.map(b => b.toString(2).padStart(8, "0")).join(" ");
        const utf16 = [];
        for (let j = 0; j < ch.length; j++) utf16.push(toHexUpper(ch.charCodeAt(j), 4));

        const cell = charCell(cp, ch);
        const tr = document.createElement("tr");
        tr.dataset.char = ch;
        tr.title = "Click to copy this character";
        tr.innerHTML =
            `<td class="insp-char">${cell.html}${cell.note ? `<div class="insp-ctrl">${cell.note}</div>` : ""}</td>` +
            `<td class="mono">U+${toHexUpper(cp, 4)}</td>` +
            `<td class="mono">${cp}</td>` +
            `<td class="mono">0x${toHexUpper(cp, 2)}</td>` +
            `<td class="mono">${groupBits(cp.toString(2))}</td>` +
            `<td class="mono">${utf8hex}<div class="insp-sub">${utf8bin}</div></td>` +
            `<td class="mono">${utf16.join(" ")}</td>` +
            `<td class="mono">&amp;#${cp};</td>`;
        frag.appendChild(tr);
    }
    inspBody.appendChild(frag);

    if (cps.length > INSP_MAX) {
        setStatus(inspStatus, `Showing first ${INSP_MAX} of ${cps.length.toLocaleString()} characters`, "");
    } else {
        setStatus(inspStatus, plural(cps.length, "character"), "ok");
    }
}

// Click a row to copy its character.
inspBody.addEventListener("click", e => {
    const tr = e.target.closest("tr");
    if (!tr || !tr.dataset.char) return;
    navigator.clipboard.writeText(tr.dataset.char).then(() => {
        inspBody.querySelectorAll("tr.copied").forEach(r => r.classList.remove("copied"));
        tr.classList.add("copied");
        setStatus(inspStatus, `Copied "${tr.dataset.char}"`, "ok");
        clearTimeout(tr._t);
        tr._t = setTimeout(() => tr.classList.remove("copied"), 1200);
    });
});

// Copy the whole breakdown as TSV (header + rows).
$("inspCopyBtn").addEventListener("click", e => {
    const rows = [["Char", "Code point", "Decimal", "Hex", "Binary (code point)",
                   "UTF-8 (hex)", "UTF-8 (binary)", "UTF-16", "HTML"].join("\t")];
    Array.from(inspBody.rows).forEach(tr => {
        const ch = tr.dataset.char;
        const cp = ch.codePointAt(0);
        const bytes = Array.from(utf8Enc.encode(ch));
        const utf8hex = bytes.map(b => toHexUpper(b, 2)).join(" ");
        const utf8bin = bytes.map(b => b.toString(2).padStart(8, "0")).join(" ");
        const utf16 = [];
        for (let j = 0; j < ch.length; j++) utf16.push(toHexUpper(ch.charCodeAt(j), 4));
        rows.push([ch, "U+" + toHexUpper(cp, 4), cp, "0x" + toHexUpper(cp, 2),
                   groupBits(cp.toString(2)), utf8hex, utf8bin, utf16.join(" "), "&#" + cp + ";"].join("\t"));
    });
    copyText(e.currentTarget, rows.join("\n"));
});

inspInput.addEventListener("input", live(renderInspector, () => inspInput.value.length));
renderInspector();

})();
