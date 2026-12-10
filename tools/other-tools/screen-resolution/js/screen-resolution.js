/* screen-resolution.js — "What is my screen resolution?" — pure JS, no external requests.
 *
 * Browsers report the screen in scaled (CSS / device-independent) pixels:
 *   screen.width × screen.height       — the screen in scaled pixels
 *   window.devicePixelRatio            — physical pixels per scaled pixel
 * so physical resolution = screen.width × devicePixelRatio.
 *
 * Browser zoom also changes devicePixelRatio in Chromium browsers, which would
 * inflate the result. Chromium reports outerWidth in screen pixels but
 * innerWidth in zoomed CSS pixels, so their ratio reveals the zoom level; we
 * correct for it only when the ratio lands squarely on a standard zoom step.
 */
(function () {
"use strict";

const $ = id => document.getElementById(id);

// -- Helpers -------------------------------------------------------------------
const gcd = (a, b) => b ? gcd(b, a % b) : a;
const fmtInt = n => String(Math.round(n));
const dims = (w, h) => `${Math.round(w)} × ${Math.round(h)}`;

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

function estimateZoom() {
    if (!window.outerWidth || !window.innerWidth) return 1;
    const r = window.outerWidth / window.innerWidth;
    let best = 1, diff = Math.abs(r - 1);
    ZOOM_STEPS.forEach(z => { const d = Math.abs(r - z); if (d < diff) { best = z; diff = d; } });
    return diff < 0.012 ? best : 1;
}

// Named aspect ratios. [label, value, note]
const RATIOS = [
    ["1:1", 1], ["5:4", 5 / 4], ["4:3", 4 / 3], ["3:2", 3 / 2], ["16:10", 16 / 10], ["5:3", 5 / 3],
    ["16:9", 16 / 9], ["17:9", 17 / 9], ["2:1 (18:9)", 2], ["19:9", 19 / 9], ["19.5:9", 19.5 / 9],
    ["20:9", 20 / 9], ["21:9", 64 / 27], ["32:10", 32 / 10], ["32:9", 32 / 9]
];

function aspect(w, h) {
    const portrait = h > w;
    const L = Math.max(w, h), S = Math.min(w, h);
    const g = gcd(Math.round(L), Math.round(S));
    const a = Math.round(L) / g, b = Math.round(S) / g;
    const value = L / S;
    let near = null, nearDiff = Infinity;
    RATIOS.forEach(([label, v]) => { const d = Math.abs(value - v) / v; if (d < nearDiff) { near = label; nearDiff = d; } });
    // 21:9 is a marketing name covering 64:27, 43:18 and 12:5 panels.
    if (value >= 2.32 && value <= 2.42) { near = "21:9"; nearDiff = 0; }
    const flip = s => portrait ? s.replace(/^([\d.]+):([\d.]+)/, "$2:$1") : s;
    const exact = `${a}:${b}`;
    const simple = a <= 40;
    let short, note;
    if (nearDiff === 0 || (simple && near && near.startsWith(exact))) {
        short = flip(near.split(" ")[0]); note = "standard ratio";
    } else if (nearDiff < 0.015) {
        short = simple ? flip(exact) : "≈ " + flip(near.split(" ")[0]);
        note = simple ? `close to ${flip(near.split(" ")[0])}` : `exactly ${flip(exact)}`;
    } else {
        short = simple ? flip(exact) : flip(value.toFixed(2) + ":1");
        note = "no standard match";
    }
    return { short, note, decimal: (portrait ? S / L : value).toFixed(3).replace(/0+$/, "").replace(/\.$/, "") };
}

// Common marketing names for resolutions (landscape).
const NAMES = {
    "1280x720": "HD / 720p", "1366x768": "WXGA (HD)", "1600x900": "HD+", "1920x1080": "Full HD / 1080p",
    "1920x1200": "WUXGA", "2560x1080": "UW-FHD", "2560x1440": "QHD / 1440p", "2560x1600": "WQXGA",
    "2880x1800": "Retina 15″", "3024x1964": "Retina 14″", "3456x2234": "Retina 16″", "2560x1664": "Retina 13.6″",
    "3440x1440": "UWQHD", "3840x1600": "UW4K", "3840x2160": "4K UHD", "4096x2160": "DCI 4K",
    "5120x1440": "DQHD (32:9)", "5120x2880": "5K", "6016x3384": "6K", "7680x4320": "8K UHD",
    "1024x768": "XGA", "1280x800": "WXGA", "1280x1024": "SXGA", "1440x900": "WXGA+", "1680x1050": "WSXGA+",
    "2048x1536": "QXGA", "2160x1440": "", "2256x1504": "", "2736x1824": "", "2880x1920": "", "3000x2000": ""
};

function knownName(w, h) {
    const L = Math.max(w, h), S = Math.min(w, h);
    return NAMES[`${L}x${S}`] || "";
}

// -- Refresh rate via requestAnimationFrame ------------------------------------
const COMMON_HZ = [24, 25, 30, 48, 50, 60, 72, 75, 85, 90, 100, 110, 120, 144, 160, 165, 170, 175, 180, 200, 240, 280, 300, 360, 480, 500, 540];
let hz = null, hzMeasuring = false;

function measureHz() {
    if (hzMeasuring) return;
    hzMeasuring = true;
    hz = null;
    render();
    const times = [];
    let start = null;
    function frame(t) {
        if (start === null) start = t;
        times.push(t);
        if (t - start < 1200 && times.length < 600) return requestAnimationFrame(frame);
        hzMeasuring = false;
        const d = [];
        for (let i = 1; i < times.length; i++) d.push(times[i] - times[i - 1]);
        d.sort((a, b) => a - b);
        // Trimmed mean of the middle half — robust to the odd dropped frame.
        const mid = d.slice(Math.floor(d.length / 4), Math.ceil(d.length * 3 / 4));
        const avg = mid.reduce((a, b) => a + b, 0) / (mid.length || 1);
        const raw = avg ? 1000 / avg : 0;
        let snap = null;
        COMMON_HZ.forEach(c => { if (Math.abs(raw - c) / c < 0.03 && (snap === null || Math.abs(raw - c) < Math.abs(raw - snap))) snap = c; });
        hz = { raw, snap };
        render();
    }
    requestAnimationFrame(frame);
}

// -- State snapshot ------------------------------------------------------------
function read() {
    const dpr = window.devicePixelRatio || 1;
    const zoom = estimateZoom();
    const scale = dpr / zoom;                   // the OS display scaling
    const sw = screen.width, sh = screen.height;
    const pw = Math.round(sw * scale), ph = Math.round(sh * scale);
    const mm = q => window.matchMedia(q).matches;
    return {
        dpr, zoom, scale, sw, sh, pw, ph,
        aw: screen.availWidth, ah: screen.availHeight,
        al: screen.availLeft || 0, at: screen.availTop || 0,
        sl: screen.left || 0, st: screen.top || 0,
        // outer* share screen.*'s units in every engine (scaled pixels), so
        // they can be compared with the screen directly.
        ow: window.outerWidth || window.innerWidth, oh: window.outerHeight || window.innerHeight,
        iw: window.innerWidth, ih: window.innerHeight,
        cw: document.documentElement.clientWidth,
        x: window.screenX, y: window.screenY,
        depth: screen.colorDepth,
        gamut: mm("(color-gamut: rec2020)") ? "Rec. 2020" : mm("(color-gamut: p3)") ? "Display P3" : mm("(color-gamut: srgb)") ? "sRGB" : "unknown",
        hdr: mm("(dynamic-range: high)"),
        orient: (screen.orientation && screen.orientation.type) || (sw >= sh ? "landscape-primary" : "portrait-primary"),
        angle: screen.orientation ? screen.orientation.angle : 0,
        touch: navigator.maxTouchPoints || 0,
        fine: mm("(pointer: fine)"),
        extended: "isExtended" in screen ? screen.isExtended : null,
        fullscreen: !!document.fullscreenElement || (window.innerWidth === sw && window.innerHeight === sh),
        mac: /Mac/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || "") && navigator.maxTouchPoints < 2
    };
}

// -- Diagonal / PPI ------------------------------------------------------------
const diagIn = $("diagInput"), diagUnit = $("diagUnit");
const STORE_KEY = "screenRes.diagonal";

function diagonalInches() {
    const v = parseFloat(String(diagIn.value).replace(",", "."));
    if (!(v > 0)) return null;
    return diagUnit.value === "cm" ? v / 2.54 : v;
}

// -- Render --------------------------------------------------------------------
let last = null;

function setText(id, txt) { const e = $(id); if (e && e.textContent !== txt) e.textContent = txt; }

function render() {
    const s = read();
    last = s;
    const ar = aspect(s.pw, s.ph);

    // Headline pill
    setText("pillRes", dims(s.pw, s.ph));
    setText("pillRatio", ar.short);

    // Subtitle: orientation + how much of the screen the window covers
    const land = s.sw >= s.sh ? "Landscape" : "Portrait";
    const cover = (s.ow * s.oh) / (s.sw * s.sh);
    let win;
    if (s.fullscreen) win = "browser is full screen";
    else if (s.ow >= s.aw - 2 && s.oh >= s.ah - 2) win = "browser fills the screen";
    else win = `browser window covers ${Math.min(100, Math.round(cover * 100))}% of the screen`;
    setText("screenSub", `${land} · ${win}`);

    // Resolution
    setText("resVal", dims(s.pw, s.ph));
    setText("resSub", Math.abs(s.scale - 1) < 0.01 ? "no scaling — apps see the same" : `apps see ${dims(s.sw, s.sh)}`);
    const name = knownName(s.pw, s.ph);
    $("resName").hidden = !name;
    setText("resName", name);

    // Aspect
    setText("arVal", ar.short);
    setText("arSub", ar.note);

    // Scaling
    setText("scaleVal", `${Math.round(s.scale * 100)}%`);
    setText("scaleSub", `pixel ratio ${+s.dpr.toFixed(3)}`);

    // Window
    setText("winVal", dims(s.iw, s.ih));
    setText("winSub", Math.abs(s.scale - 1) < 0.01 && s.zoom === 1 ? "page area, in pixels" : `in scaled pixels · ${dims(s.iw * s.dpr, s.ih * s.dpr)} physical`);

    // Refresh rate
    if (hz === null) { setText("hzVal", "measuring…"); setText("hzSub", "keep this tab visible"); }
    else if (!hz.raw) { setText("hzVal", "unknown"); setText("hzSub", "the browser did not draw frames"); }
    else {
        setText("hzVal", `${hz.snap || Math.round(hz.raw)} Hz`);
        setText("hzSub", hz.snap ? `measured ${hz.raw.toFixed(1)} Hz` : "measured — not a standard rate, may be throttled");
    }

    // Zoom warning
    const zw = $("zoomNote");
    zw.hidden = s.zoom === 1;
    if (s.zoom !== 1) setText("zoomNoteText", `Your browser zoom looks like ${Math.round(s.zoom * 100)}%. The numbers above are corrected for it — reset the zoom (Ctrl+0 / ⌘0) to be sure.`);
    $("macNote").hidden = !(s.mac && s.scale > 1);

    renderDiagram(s);
    renderSize(s);
    renderDetails(s);
}

function renderDiagram(s) {
    const box = $("diagScreen");
    box.style.aspectRatio = `${s.sw} / ${s.sh}`;
    // Cap the height (portrait phones) by narrowing instead of squashing.
    box.style.width = `min(100%, ${(62 * s.sw / s.sh).toFixed(2)}vh)`;
    setText("diagW", `${fmtInt(s.pw)} px`);
    setText("diagH", `${fmtInt(s.ph)} px`);

    // Taskbar / dock / menu bar = screen minus available area.
    const avail = $("diagAvail");
    const ax = (s.al - s.sl), ay = (s.at - s.st);
    const hasBar = s.aw < s.sw || s.ah < s.sh;
    avail.hidden = !hasBar;
    if (hasBar) {
        Object.assign(avail.style, {
            left: (Math.max(0, ax) / s.sw * 100) + "%", top: (Math.max(0, ay) / s.sh * 100) + "%",
            width: (s.aw / s.sw * 100) + "%", height: (s.ah / s.sh * 100) + "%"
        });
    }

    // Browser window, positioned where it actually is on this screen.
    const win = $("diagWin");
    let wx = s.x - s.sl, wy = s.y - s.st;
    let ww = s.ow || s.iw, wh = s.oh || s.ih;
    // Clamp to the screen so off-screen / other-monitor positions still draw.
    ww = Math.min(ww, s.sw); wh = Math.min(wh, s.sh);
    wx = Math.max(0, Math.min(wx, s.sw - ww)); wy = Math.max(0, Math.min(wy, s.sh - wh));
    Object.assign(win.style, {
        left: (wx / s.sw * 100) + "%", top: (wy / s.sh * 100) + "%",
        width: (ww / s.sw * 100) + "%", height: (wh / s.sh * 100) + "%"
    });
    setText("diagWinLabel", `Browser window · ${dims(s.iw, s.ih)}`);
    win.classList.toggle("tiny", ww / s.sw < 0.3 || wh / s.sh < 0.25);
}

function renderSize(s) {
    const d = diagonalInches();
    const out = $("sizeOut");
    if (!d) {
        out.hidden = true;
        $("sizeHint").hidden = false;
        return;
    }
    out.hidden = false;
    $("sizeHint").hidden = true;
    const ppi = Math.hypot(s.pw, s.ph) / d;
    const wIn = s.pw / ppi, hIn = s.ph / ppi;
    const metric = diagUnit.value === "cm";
    setText("dimVal", metric ? `${(wIn * 2.54).toFixed(1)} × ${(hIn * 2.54).toFixed(1)} cm` : `${wIn.toFixed(1)} × ${hIn.toFixed(1)} in`);
    setText("dimSub", metric ? `${wIn.toFixed(1)} × ${hIn.toFixed(1)} in` : `${(wIn * 2.54).toFixed(1)} × ${(hIn * 2.54).toFixed(1)} cm`);
    setText("ppiVal", `${Math.round(ppi)} PPI`);
    // A 20/20 eye resolves ~1 arcminute: beyond 1 / (ppi · tan(1′)) inches
    // neighbouring pixels blur together.
    const distIn = 1 / (ppi * Math.tan(Math.PI / 10800));
    setText("ppiSub", metric
        ? `you stop seeing pixels from ${Math.round(distIn * 2.54)} cm away`
        : `you stop seeing pixels from ${Math.round(distIn)} in away`);
    const cls = ppi < 110 ? "standard density" : ppi < 180 ? "high density" : ppi < 300 ? "very high density (“Retina”)" : "phone-class density";
    setText("ppiClass", cls);
    // One CSS pixel spans devicePixelRatio physical pixels (OS scaling × zoom).
    const cssMm = 25.4 / ppi * s.dpr;
    setText("cssPxVal", `${cssMm.toFixed(3)} mm`);
    setText("cssPxSub", `a 100 px wide element is ${(cssMm * 100 / 10).toFixed(1)} cm on screen`);
}

function renderDetails(s) {
    const yesNo = b => b ? "Yes" : "No";
    const rows = [
        ["Screen in scaled pixels", dims(s.sw, s.sh), "what apps and CSS media queries see"],
        ["Available area", dims(s.aw, s.ah), s.aw < s.sw || s.ah < s.sh ? "screen minus taskbar / dock / menu bar" : "no taskbar reserved space detected"],
        ["Browser window (outer)", dims(s.ow, s.oh), "including tabs, toolbars and borders"],
        ["Page area without scrollbar", dims(s.cw, s.ih), "document.documentElement.clientWidth"],
        ["Window position", `${s.x}, ${s.y}`, "top-left corner, from the screen origin"],
        ["Color depth", `${s.depth}-bit`, s.depth >= 30 ? "10 bits or more per channel" : s.depth === 24 ? "8 bits per channel (16.7 million colors)" : ""],
        ["Color gamut", s.gamut, s.gamut === "sRGB" ? "standard web color space" : s.gamut === "unknown" ? "" : "wide color display"],
        ["HDR", yesNo(s.hdr), s.hdr ? "the browser reports a high dynamic range display" : "standard dynamic range"],
        ["Orientation", s.sw >= s.sh ? "landscape" : "portrait", `rotation ${s.angle}°` + (/secondary/.test(s.orient) ? " (upside down)" : "")],
        ["Touch", s.touch ? `Yes — ${s.touch} touch point${s.touch > 1 ? "s" : ""}` : "No", s.fine ? "precise pointer (mouse / trackpad) present" : "no precise pointer"],
        ["Multiple displays", s.extended === null ? "unknown" : yesNo(s.extended), s.extended === null ? "this browser doesn’t say" : "screen.isExtended"],
        ["Browser zoom", s.zoom === 1 ? "100%" : `${Math.round(s.zoom * 100)}%`, s.zoom === 1 ? "or not detectable in this browser" : "corrected for in the numbers above"]
    ];
    const host = $("detailGrid");
    if (host.children.length !== rows.length) {
        host.innerHTML = "";
        rows.forEach(() => {
            const d = document.createElement("div");
            d.className = "sr-detail";
            d.innerHTML = `<div class="sr-detail-label"></div><div class="sr-detail-val"></div><div class="sr-detail-sub"></div>`;
            host.appendChild(d);
        });
    }
    rows.forEach(([l, v, sub], i) => {
        const el = host.children[i];
        if (el.children[0].textContent !== l) el.children[0].textContent = l;
        if (el.children[1].textContent !== v) el.children[1].textContent = v;
        if (el.children[2].textContent !== sub) el.children[2].textContent = sub;
    });
}

// -- Copy ----------------------------------------------------------------------
function summary() {
    const s = last;
    const lines = [
        `Resolution: ${dims(s.pw, s.ph)} (${aspect(s.pw, s.ph).short})`,
        `Scaled resolution: ${dims(s.sw, s.sh)} at ${Math.round(s.scale * 100)}% scaling (pixel ratio ${+s.dpr.toFixed(3)})`,
        `Browser window: ${dims(s.iw, s.ih)}`,
        hz && hz.raw ? `Refresh rate: ${hz.snap || Math.round(hz.raw)} Hz` : null,
        `Color: ${s.depth}-bit, ${s.gamut}${s.hdr ? ", HDR" : ""}`
    ];
    const d = diagonalInches();
    if (d) {
        const ppi = Math.hypot(s.pw, s.ph) / d;
        lines.push(`Diagonal: ${(+d.toFixed(1))}″ — ${Math.round(ppi)} PPI`);
    }
    return lines.filter(Boolean).join("\n");
}

function copy(btn, text) {
    navigator.clipboard.writeText(text).then(() => {
        const o = btn.innerHTML;
        btn.classList.add("copied");
        btn.textContent = "Copied!";
        setTimeout(() => { btn.innerHTML = o; btn.classList.remove("copied"); }, 1500);
    });
}
$("copyAll").addEventListener("click", e => copy(e.currentTarget, summary()));
$("copyPill").addEventListener("click", e => copy(e.currentTarget, `${dims(last.pw, last.ph)}`));

// -- Events --------------------------------------------------------------------
try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (saved && saved.v) { diagIn.value = saved.v; diagUnit.value = saved.u === "cm" ? "cm" : "in"; }
} catch (_) { /* storage unavailable */ }

function saveDiag() {
    try {
        if (diagIn.value) localStorage.setItem(STORE_KEY, JSON.stringify({ v: diagIn.value, u: diagUnit.value }));
        else localStorage.removeItem(STORE_KEY);
    } catch (_) { /* ignore */ }
}
diagIn.addEventListener("input", () => { renderSize(last || read()); saveDiag(); });
diagUnit.addEventListener("change", () => {
    // Convert the typed value so the screen size stays the same.
    const v = parseFloat(String(diagIn.value).replace(",", "."));
    if (v > 0) diagIn.value = +(diagUnit.value === "cm" ? v * 2.54 : v / 2.54).toFixed(1);
    renderSize(last || read()); saveDiag();
});
document.querySelectorAll(".sr-preset").forEach(b => b.addEventListener("click", () => {
    diagUnit.value = "in";
    diagIn.value = b.dataset.in;
    renderSize(last || read()); saveDiag();
}));

$("hzAgain").addEventListener("click", measureHz);

let raf = 0;
const schedule = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(render); };
window.addEventListener("resize", schedule);
if (screen.orientation) screen.orientation.addEventListener("change", schedule);
document.addEventListener("fullscreenchange", schedule);

// devicePixelRatio changes (zoom, moving to another monitor) — re-arm each time.
function watchDpr() {
    const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    mq.addEventListener("change", function onChange() {
        mq.removeEventListener("change", onChange);
        watchDpr();
        schedule();
        measureHz();        // a different monitor may refresh at a different rate
    });
}
watchDpr();

// Window moves and screen changes fire no event; a light poll catches them.
setInterval(() => { if (!document.hidden) render(); }, 1000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) measureHz(); });

render();
measureHz();

})();
