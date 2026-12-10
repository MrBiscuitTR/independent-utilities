/* ======================================================================
   Unicode Character Table
   Browse the whole code space (U+0000 - U+10FFFF) in pages, jump to any
   named block or code point, and click a cell to copy it.
   Pure client-side; nothing leaves the browser.
   ====================================================================== */
(() => {
"use strict";

const $ = id => document.getElementById(id);

const MAX_CP    = 0x10FFFF;   // last Unicode code point
const SUR_LO    = 0xD800, SUR_HI = 0xDFFF;   // surrogates: not real characters

/* Named Unicode blocks: [start, end, name]. Not exhaustive, but covers the
   common scripts and symbol blocks; paging and "Go to" reach everything else. */
const BLOCKS = [
    [0x0000, 0x007F, "Basic Latin (ASCII)"],
    [0x0080, 0x00FF, "Latin-1 Supplement"],
    [0x0100, 0x017F, "Latin Extended-A"],
    [0x0180, 0x024F, "Latin Extended-B"],
    [0x0250, 0x02AF, "IPA Extensions"],
    [0x02B0, 0x02FF, "Spacing Modifier Letters"],
    [0x0300, 0x036F, "Combining Diacritical Marks"],
    [0x0370, 0x03FF, "Greek and Coptic"],
    [0x0400, 0x04FF, "Cyrillic"],
    [0x0500, 0x052F, "Cyrillic Supplement"],
    [0x0530, 0x058F, "Armenian"],
    [0x0590, 0x05FF, "Hebrew"],
    [0x0600, 0x06FF, "Arabic"],
    [0x0700, 0x074F, "Syriac"],
    [0x0750, 0x077F, "Arabic Supplement"],
    [0x0780, 0x07BF, "Thaana"],
    [0x07C0, 0x07FF, "NKo"],
    [0x0800, 0x083F, "Samaritan"],
    [0x0840, 0x085F, "Mandaic"],
    [0x08A0, 0x08FF, "Arabic Extended-A"],
    [0x0900, 0x097F, "Devanagari"],
    [0x0980, 0x09FF, "Bengali"],
    [0x0A00, 0x0A7F, "Gurmukhi"],
    [0x0A80, 0x0AFF, "Gujarati"],
    [0x0B00, 0x0B7F, "Oriya"],
    [0x0B80, 0x0BFF, "Tamil"],
    [0x0C00, 0x0C7F, "Telugu"],
    [0x0C80, 0x0CFF, "Kannada"],
    [0x0D00, 0x0D7F, "Malayalam"],
    [0x0D80, 0x0DFF, "Sinhala"],
    [0x0E00, 0x0E7F, "Thai"],
    [0x0E80, 0x0EFF, "Lao"],
    [0x0F00, 0x0FFF, "Tibetan"],
    [0x1000, 0x109F, "Myanmar"],
    [0x10A0, 0x10FF, "Georgian"],
    [0x1100, 0x11FF, "Hangul Jamo"],
    [0x1200, 0x137F, "Ethiopic"],
    [0x13A0, 0x13FF, "Cherokee"],
    [0x1400, 0x167F, "Unified Canadian Aboriginal Syllabics"],
    [0x1680, 0x169F, "Ogham"],
    [0x16A0, 0x16FF, "Runic"],
    [0x1700, 0x171F, "Tagalog"],
    [0x1780, 0x17FF, "Khmer"],
    [0x1800, 0x18AF, "Mongolian"],
    [0x1E00, 0x1EFF, "Latin Extended Additional"],
    [0x1F00, 0x1FFF, "Greek Extended"],
    [0x2000, 0x206F, "General Punctuation"],
    [0x2070, 0x209F, "Superscripts and Subscripts"],
    [0x20A0, 0x20CF, "Currency Symbols"],
    [0x20D0, 0x20FF, "Combining Diacritical Marks for Symbols"],
    [0x2100, 0x214F, "Letterlike Symbols"],
    [0x2150, 0x218F, "Number Forms"],
    [0x2190, 0x21FF, "Arrows"],
    [0x2200, 0x22FF, "Mathematical Operators"],
    [0x2300, 0x23FF, "Miscellaneous Technical"],
    [0x2400, 0x243F, "Control Pictures"],
    [0x2440, 0x245F, "Optical Character Recognition"],
    [0x2460, 0x24FF, "Enclosed Alphanumerics"],
    [0x2500, 0x257F, "Box Drawing"],
    [0x2580, 0x259F, "Block Elements"],
    [0x25A0, 0x25FF, "Geometric Shapes"],
    [0x2600, 0x26FF, "Miscellaneous Symbols"],
    [0x2700, 0x27BF, "Dingbats"],
    [0x27C0, 0x27EF, "Miscellaneous Mathematical Symbols-A"],
    [0x27F0, 0x27FF, "Supplemental Arrows-A"],
    [0x2800, 0x28FF, "Braille Patterns"],
    [0x2900, 0x297F, "Supplemental Arrows-B"],
    [0x2980, 0x29FF, "Miscellaneous Mathematical Symbols-B"],
    [0x2A00, 0x2AFF, "Supplemental Mathematical Operators"],
    [0x2B00, 0x2BFF, "Miscellaneous Symbols and Arrows"],
    [0x2C00, 0x2C5F, "Glagolitic"],
    [0x2C60, 0x2C7F, "Latin Extended-C"],
    [0x2C80, 0x2CFF, "Coptic"],
    [0x2D00, 0x2D2F, "Georgian Supplement"],
    [0x2D30, 0x2D7F, "Tifinagh"],
    [0x2E80, 0x2EFF, "CJK Radicals Supplement"],
    [0x2F00, 0x2FDF, "Kangxi Radicals"],
    [0x2FF0, 0x2FFF, "Ideographic Description Characters"],
    [0x3000, 0x303F, "CJK Symbols and Punctuation"],
    [0x3040, 0x309F, "Hiragana"],
    [0x30A0, 0x30FF, "Katakana"],
    [0x3100, 0x312F, "Bopomofo"],
    [0x3130, 0x318F, "Hangul Compatibility Jamo"],
    [0x3190, 0x319F, "Kanbun"],
    [0x31A0, 0x31BF, "Bopomofo Extended"],
    [0x31C0, 0x31EF, "CJK Strokes"],
    [0x31F0, 0x31FF, "Katakana Phonetic Extensions"],
    [0x3200, 0x32FF, "Enclosed CJK Letters and Months"],
    [0x3300, 0x33FF, "CJK Compatibility"],
    [0x3400, 0x4DBF, "CJK Unified Ideographs Extension A"],
    [0x4DC0, 0x4DFF, "Yijing Hexagram Symbols"],
    [0x4E00, 0x9FFF, "CJK Unified Ideographs"],
    [0xA000, 0xA48F, "Yi Syllables"],
    [0xA490, 0xA4CF, "Yi Radicals"],
    [0xA4D0, 0xA4FF, "Lisu"],
    [0xA500, 0xA63F, "Vai"],
    [0xA640, 0xA69F, "Cyrillic Extended-B"],
    [0xA6A0, 0xA6FF, "Bamum"],
    [0xA700, 0xA71F, "Modifier Tone Letters"],
    [0xA720, 0xA7FF, "Latin Extended-D"],
    [0xA800, 0xA82F, "Syloti Nagri"],
    [0xA840, 0xA87F, "Phags-pa"],
    [0xA880, 0xA8DF, "Saurashtra"],
    [0xA8E0, 0xA8FF, "Devanagari Extended"],
    [0xA900, 0xA92F, "Kayah Li"],
    [0xA930, 0xA95F, "Rejang"],
    [0xA960, 0xA97F, "Hangul Jamo Extended-A"],
    [0xA980, 0xA9DF, "Javanese"],
    [0xAA00, 0xAA5F, "Cham"],
    [0xAA60, 0xAA7F, "Myanmar Extended-A"],
    [0xAA80, 0xAADF, "Tai Viet"],
    [0xABC0, 0xABFF, "Meetei Mayek"],
    [0xAC00, 0xD7AF, "Hangul Syllables"],
    [0xD7B0, 0xD7FF, "Hangul Jamo Extended-B"],
    [0xD800, 0xDFFF, "Surrogates (not characters)"],
    [0xE000, 0xF8FF, "Private Use Area"],
    [0xF900, 0xFAFF, "CJK Compatibility Ideographs"],
    [0xFB00, 0xFB4F, "Alphabetic Presentation Forms"],
    [0xFB50, 0xFDFF, "Arabic Presentation Forms-A"],
    [0xFE00, 0xFE0F, "Variation Selectors"],
    [0xFE10, 0xFE1F, "Vertical Forms"],
    [0xFE20, 0xFE2F, "Combining Half Marks"],
    [0xFE30, 0xFE4F, "CJK Compatibility Forms"],
    [0xFE50, 0xFE6F, "Small Form Variants"],
    [0xFE70, 0xFEFF, "Arabic Presentation Forms-B"],
    [0xFF00, 0xFFEF, "Halfwidth and Fullwidth Forms"],
    [0xFFF0, 0xFFFF, "Specials"],
    [0x10000, 0x1007F, "Linear B Syllabary"],
    [0x10100, 0x1013F, "Aegean Numbers"],
    [0x10140, 0x1018F, "Ancient Greek Numbers"],
    [0x101D0, 0x101FF, "Phaistos Disc"],
    [0x10300, 0x1032F, "Old Italic"],
    [0x10330, 0x1034F, "Gothic"],
    [0x10400, 0x1044F, "Deseret"],
    [0x10450, 0x1047F, "Shavian"],
    [0x10600, 0x1077F, "Linear A"],
    [0x10800, 0x1083F, "Cypriot Syllabary"],
    [0x10A00, 0x10A5F, "Kharoshthi"],
    [0x10C00, 0x10C4F, "Old Turkic"],
    [0x12000, 0x123FF, "Cuneiform"],
    [0x13000, 0x1342F, "Egyptian Hieroglyphs"],
    [0x1D000, 0x1D0FF, "Byzantine Musical Symbols"],
    [0x1D100, 0x1D1FF, "Musical Symbols"],
    [0x1D200, 0x1D24F, "Ancient Greek Musical Notation"],
    [0x1D400, 0x1D7FF, "Mathematical Alphanumeric Symbols"],
    [0x1F000, 0x1F02F, "Mahjong Tiles"],
    [0x1F030, 0x1F09F, "Domino Tiles"],
    [0x1F0A0, 0x1F0FF, "Playing Cards"],
    [0x1F100, 0x1F1FF, "Enclosed Alphanumeric Supplement"],
    [0x1F200, 0x1F2FF, "Enclosed Ideographic Supplement"],
    [0x1F300, 0x1F5FF, "Miscellaneous Symbols and Pictographs"],
    [0x1F600, 0x1F64F, "Emoticons"],
    [0x1F650, 0x1F67F, "Ornamental Dingbats"],
    [0x1F680, 0x1F6FF, "Transport and Map Symbols"],
    [0x1F700, 0x1F77F, "Alchemical Symbols"],
    [0x1F780, 0x1F7FF, "Geometric Shapes Extended"],
    [0x1F800, 0x1F8FF, "Supplemental Arrows-C"],
    [0x1F900, 0x1F9FF, "Supplemental Symbols and Pictographs"],
    [0x1FA00, 0x1FA6F, "Chess Symbols"],
    [0x1FA70, 0x1FAFF, "Symbols and Pictographs Extended-A"],
    [0x20000, 0x2A6DF, "CJK Unified Ideographs Extension B"],
    [0x2F800, 0x2FA1F, "CJK Compatibility Ideographs Supplement"],
    [0xE0000, 0xE007F, "Tags"],
    [0xE0100, 0xE01EF, "Variation Selectors Supplement"],
    [0xF0000, 0xFFFFD, "Supplementary Private Use Area-A"],
    [0x100000, 0x10FFFD, "Supplementary Private Use Area-B"]
];

const grid       = $("grid");
const blockSelect= $("blockSelect");
const gotoInput  = $("gotoInput");
const copyMode   = $("copyMode");
const rangeLabel = $("rangeLabel");
const blockName  = $("blockName");
const status     = $("status");

const u = (cp, pad) => "U+" + cp.toString(16).toUpperCase().padStart(pad || 4, "0");
const isSurrogate = cp => cp >= SUR_LO && cp <= SUR_HI;

function blockNameOf(cp) {
    for (const [s, e, name] of BLOCKS) if (cp >= s && cp <= e) return name;
    return "Unassigned / no named block";
}

function setStatus(msg, cls) {
    status.textContent = msg || "";
    status.className = "conv-status ut-status" + (cls ? " " + cls : "");
}

// What gets copied for a code point, per the "Click copies" mode.
function copyValue(cp) {
    switch (copyMode.value) {
        case "cp":   return u(cp);
        case "html": return "&#" + cp + ";";
        case "dec":  return String(cp);
        case "hex":  return "0x" + cp.toString(16).toUpperCase();
        default:     return isSurrogate(cp) ? "" : String.fromCodePoint(cp);
    }
}

// Populate the block dropdown once. "All" is the default: start at U+0000
// and page through the entire code space.
const allOpt = document.createElement("option");
allOpt.value = "all";
allOpt.textContent = "All characters  (U+0000-U+10FFFF)";
blockSelect.appendChild(allOpt);
BLOCKS.forEach(([s, e, name], i) => {
    const opt = document.createElement("option");
    opt.value = i;
    opt.textContent = `${name}  (${u(s)}-${u(e)})`;
    blockSelect.appendChild(opt);
});
blockSelect.value = "all";

/* -- Infinite-scrolling grid -------------------------------------------
   [lo, hi) is the range of code points currently in the DOM. New rows are
   generated as you scroll toward either edge, so the whole space lists
   continuously and a jump just re-seeds the window around the target. */
const CHUNK = 256;
let lo = 0, hi = 0;               // rendered half-open range [lo, hi)
let rangeLo = 0, rangeHi = MAX_CP; // bounds you can scroll between:
                                   // the whole space for "All", one block otherwise
const controlsEl = document.querySelector(".ut-controls-section");

function makeCell(cp) {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "ut-cell";
    cell.dataset.cp = cp;

    const glyph = document.createElement("span");
    glyph.className = "ut-glyph";
    if (isSurrogate(cp)) {
        glyph.textContent = "—";          // em dash: not a real character
        cell.classList.add("ut-na");
        cell.title = u(cp) + " - surrogate, not a character";
    } else {
        glyph.textContent = String.fromCodePoint(cp);
        cell.title = u(cp) + "  (" + cp + ")";
    }

    const label = document.createElement("span");
    label.className = "ut-cp";
    label.textContent = u(cp);

    cell.appendChild(glyph);
    cell.appendChild(label);
    return cell;
}

function appendChunk() {
    if (hi > rangeHi) return false;
    const end = Math.min(hi + CHUNK - 1, rangeHi);
    const frag = document.createDocumentFragment();
    for (let cp = hi; cp <= end; cp++) frag.appendChild(makeCell(cp));
    grid.appendChild(frag);
    hi = end + 1;
    return true;
}

function prependChunk() {
    if (lo <= rangeLo) return false;
    const newLo = Math.max(rangeLo, lo - CHUNK);
    const frag = document.createDocumentFragment();
    for (let cp = newLo; cp < lo; cp++) frag.appendChild(makeCell(cp));
    grid.insertBefore(frag, grid.firstChild);
    lo = newLo;
    return true;
}

const docEl = document.documentElement;
const bottomGap = () => docEl.scrollHeight - (window.scrollY + window.innerHeight);

// Keep ~1200px of content below the fold (within the current bounds).
function fillDown() {
    let guard = 0;
    while (hi <= rangeHi && bottomGap() < 1200 && guard++ < 60) appendChunk();
}
// Keep earlier characters available when scrolling up, preserving scroll position.
function fillUp() {
    let guard = 0;
    while (lo > rangeLo && window.scrollY < 1200 && guard++ < 60) {
        const before = docEl.scrollHeight;
        prependChunk();
        window.scrollBy(0, docEl.scrollHeight - before);
    }
}

// Show which code point / block is currently at the top of the view.
function updateLabel() {
    const cy = (controlsEl ? controlsEl.getBoundingClientRect().bottom : 0) + 6;
    const cx = grid.getBoundingClientRect().left + 20;
    const el = document.elementFromPoint(cx, cy);
    const cell = el && el.closest ? el.closest(".ut-cell") : null;
    if (!cell) return;
    const cp = +cell.dataset.cp;
    rangeLabel.textContent = u(cp);
    blockName.textContent = blockNameOf(cp);
}

// Re-seed the grid at `seed`, bounded to [loBound, hiBound]. For "All" the
// bounds are the whole code space (infinite scroll); for a block they are the
// block's own range, so scrolling stops at its edges.
function goTo(seed, highlight, loBound, hiBound) {
    rangeLo = Math.max(0, loBound == null ? 0 : loBound);
    rangeHi = Math.min(MAX_CP, hiBound == null ? MAX_CP : hiBound);
    const cp = Math.max(rangeLo, Math.min(rangeHi, seed));
    grid.textContent = "";
    lo = hi = cp;
    let guard = 0;
    while (hi <= rangeHi && grid.offsetHeight < window.innerHeight * 1.6 && guard++ < 60) appendChunk();

    const first = grid.firstElementChild;
    if (first) {
        const y = first.getBoundingClientRect().top + window.scrollY -
                  (controlsEl ? controlsEl.offsetHeight : 0) - 8;
        window.scrollTo(0, Math.max(0, y));
    }
    if (highlight) {
        const target = grid.querySelector('.ut-cell[data-cp="' + cp + '"]');
        if (target) target.classList.add("ut-target");
    }
    rangeLabel.textContent = u(cp);          // fallback until the scroll hit-test runs
    blockName.textContent = blockNameOf(cp);
    updateLabel();
}

// Parse the "Go to" field: U+XXXX, 0xXXXX, hex, decimal, or a literal character.
function parseGoto(raw) {
    raw = raw.trim();
    if (!raw) return null;
    let m;
    if ((m = raw.match(/^[uU]\+([0-9a-fA-F]+)$/)) || (m = raw.match(/^0x([0-9a-fA-F]+)$/i))) {
        return parseInt(m[1], 16);
    }
    if (/^\d+$/.test(raw)) return parseInt(raw, 10);          // decimal
    if (/^[0-9a-fA-F]+$/.test(raw)) return parseInt(raw, 16); // bare hex
    return raw.codePointAt(0);                                // first character of the input
}

const blockIndexOf = cp => BLOCKS.findIndex(([s, e]) => cp >= s && cp <= e);

/* -- Events ------------------------------------------------------------- */
blockSelect.addEventListener("change", () => {
    if (blockSelect.value === "all") { goTo(0, false, 0, MAX_CP); return; }
    const b = BLOCKS[+blockSelect.value];
    if (b) goTo(b[0], false, b[0], b[1]);   // bounded to this block only
});

gotoInput.addEventListener("keydown", e => {
    if (e.key !== "Enter") return;
    const cp = parseGoto(gotoInput.value);
    if (cp == null || Number.isNaN(cp)) { setStatus("Could not read that code point.", "err"); return; }
    if (cp < 0 || cp > MAX_CP) { setStatus("Out of range (max U+10FFFF).", "err"); return; }
    // Land inside the character's block if it has one; otherwise browse "All".
    const idx = blockIndexOf(cp);
    if (idx !== -1) {
        blockSelect.value = String(idx);
        goTo(cp, true, BLOCKS[idx][0], BLOCKS[idx][1]);
    } else {
        blockSelect.value = "all";
        goTo(cp, true, 0, MAX_CP);
    }
    setStatus("Jumped to " + u(cp), "ok");
});

let ticking = false;
window.addEventListener("scroll", () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { ticking = false; fillUp(); fillDown(); updateLabel(); });
}, { passive: true });

window.addEventListener("resize", () => { fillDown(); updateLabel(); });

grid.addEventListener("click", e => {
    const cell = e.target.closest(".ut-cell");
    if (!cell) return;
    const cp = +cell.dataset.cp;
    const val = copyValue(cp);
    if (!val) { setStatus(u(cp) + " has nothing to copy.", "err"); return; }
    navigator.clipboard.writeText(val).then(() => {
        grid.querySelectorAll(".ut-copied").forEach(c => c.classList.remove("ut-copied"));
        cell.classList.add("ut-copied");
        setStatus("Copied " + u(cp) + ": " + val, "ok");
        clearTimeout(cell._t);
        cell._t = setTimeout(() => cell.classList.remove("ut-copied"), 1200);
    }, () => setStatus("Copy failed.", "err"));
});

/* -- Start -------------------------------------------------------------- */
goTo(0, false, 0, MAX_CP);

})();
