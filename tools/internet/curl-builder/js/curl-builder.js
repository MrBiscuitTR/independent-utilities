/* curl-builder.js — GUI curl command builder. Pure JS, no external requests:
 * it only writes a command for you to run; nothing is sent from the page.
 * Option data (official descriptions, versions) lives in curl-options.js.
 */
(function () {
"use strict";

const $ = id => document.getElementById(id);
const OPTS = window.CURL_OPTIONS;
const CATS = Object.fromEntries(window.CURL_CATEGORIES);
const BY_LONG = Object.fromEntries(OPTS.map(o => [o.l, o]));

// =============================================================================
// Shell quoting
// =============================================================================
const SHELLS = {
    bash: { exe: "curl", cont: " \\", name: "Bash / zsh" },
    ps7:  { exe: "curl.exe", cont: " `", name: "PowerShell 7.3+" },
    ps5:  { exe: "curl.exe", cont: " `", name: "Windows PowerShell 5.1" },
    cmd:  { exe: "curl.exe", cont: " ^", name: "Command Prompt" }
};

// POSIX sh: single quotes keep everything literal; a ' is written as '\''.
function qBash(s) {
    if (s === "") return "''";
    if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s)) return s;
    return "'" + s.replace(/'/g, "'\\''") + "'";
}

// PowerShell single-quoted string: '' escapes a quote. PowerShell also treats
// the typographic quotes ‘ ’ ‚ ‛ as single quotes, so those are doubled too.
function psSingle(s) {
    return "'" + s.replace(/['\u2018\u2019\u201A\u201B]/g, m => m + m) + "'";
}
function qPs7(s) {
    if (s === "") return "''";
    if (/^[A-Za-z0-9_./:=+-]+$/.test(s) && !/^[-]{2}%/.test(s)) return s;
    return psSingle(s);
}

// Windows PowerShell 5.1 builds the command line for native programs itself and
// does not escape embedded double quotes, so the string has to be pre-escaped for
// the C runtime that curl.exe uses to split its command line. PowerShell adds its
// own "…" only when it sees whitespace outside an even number of quotes, which
// makes its behaviour depend on the value (e.g. {"a":"b c"} is NOT wrapped).
// To be independent of that guess, values with whitespace are wrapped here:
// "…" with each literal quote written as "" (one quote inside a quoted run) and
// backslashes before a quote or at the end doubled. Every space then sits after
// an odd number of quotes, so PowerShell leaves the argument alone.
// Values without whitespace are never wrapped, so \" escaping is used for them.
// Empty args are dropped by 5.1, so pass "" instead; a bare --% (even quoted) is
// taken as the stop-parsing token, so it is wrapped too.
function qPs5(s) {
    if (s === "") return "'\"\"'";
    let t;
    if (/\s/.test(s) || s === "--%") t = '"' + s.replace(/(\\*)"/g, (m, bs) => bs + bs + '""').replace(/(\\+)$/, "$1$1") + '"';
    else t = s.replace(/(\\*)"/g, (m, bs) => bs + bs + '\\"');
    if (/^[A-Za-z0-9_./:=+-]+$/.test(t)) return t;
    return psSingle(t);
}

// cmd.exe: wrap in "…". Inside, the C runtime turns "" into a literal quote
// while cmd sees balanced quotes, so & | < > ^ stay protected. Backslashes
// before a quote (and at the very end) are doubled for the C runtime.
function qCmd(s) {
    if (s === "") return '""';
    if (/^[A-Za-z0-9_@+=:,./-]+$/.test(s)) return s;
    const t = s.replace(/(\\*)"/g, (m, bs) => bs + bs + '""').replace(/(\\+)$/, "$1$1");
    return '"' + t + '"';
}

const QUOTE = { bash: qBash, ps7: qPs7, ps5: qPs5, cmd: qCmd };

// =============================================================================
// State
// =============================================================================
const state = {
    shell: "bash", layout: "multi", names: "long",
    selected: []      // { uid, l, value }
};
let uidSeq = 0;

// -- Key/value row lists (params, headers, url-encoded form) -----------------
function addKv(listId, k = "", v = "", phK = "Key", phV = "Value") {
    const row = document.createElement("div");
    row.className = "kv-row";
    row.innerHTML = `<input type="text" spellcheck="false"><input type="text" spellcheck="false"><button class="kv-remove" title="Remove" aria-label="Remove row">✕</button>`;
    const [ik, iv] = row.querySelectorAll("input");
    ik.value = k; iv.value = v; ik.placeholder = phK; iv.placeholder = phV;
    row.querySelector(".kv-remove").addEventListener("click", () => { row.remove(); build(); });
    $(listId).appendChild(row);
    return row;
}
const kvPairs = listId => Array.from($(listId).querySelectorAll(".kv-row"))
    .map(r => Array.from(r.querySelectorAll("input")).map(i => i.value))
    .filter(([k]) => k.trim() !== "");

const KV_PH = {
    paramsList: ["name (e.g. page)", "value (e.g. 2)"],
    headersList: ["Header name (e.g. Accept)", "Value (e.g. application/json)"],
    urlencList: ["Field name (e.g. username)", "Value (e.g. alice)"]
};
document.querySelectorAll(".add-row-btn[data-target]").forEach(b => b.addEventListener("click", () => {
    const ph = KV_PH[b.dataset.target] || [];
    addKv(b.dataset.target, "", "", ph[0], ph[1]).querySelector("input").focus();
    build();
}));

// -- Multipart rows -----------------------------------------------------------
function addPart(name = "", kind = "text", value = "", type = "") {
    const row = document.createElement("div");
    row.className = "mp-row";
    row.innerHTML = `
        <input type="text" class="mp-name" placeholder="Field name (e.g. avatar)" spellcheck="false">
        <select class="mp-kind" aria-label="Field type"><option value="text">Text</option><option value="file">File</option></select>
        <input type="text" class="mp-value" spellcheck="false">
        <input type="text" class="mp-type" placeholder="Content type (optional)" spellcheck="false">
        <button class="kv-remove" title="Remove" aria-label="Remove field">✕</button>`;
    const kindEl = row.querySelector(".mp-kind"), valEl = row.querySelector(".mp-value"), typeEl = row.querySelector(".mp-type");
    row.querySelector(".mp-name").value = name; kindEl.value = kind; valEl.value = value; typeEl.value = type;
    const sync = () => {
        valEl.placeholder = kindEl.value === "file" ? "Local file path (e.g. ./photo.jpg)" : "Value (e.g. Hello)";
        typeEl.placeholder = "Content type (optional, e.g. image/jpeg)";
        // --form-string sends text literally, so a per-field type only applies to files.
        typeEl.style.visibility = kindEl.value === "file" ? "" : "hidden";
    };
    kindEl.addEventListener("change", () => { sync(); build(); });
    sync();
    row.querySelector(".kv-remove").addEventListener("click", () => { row.remove(); build(); });
    $("multipartList").appendChild(row);
    return row;
}
$("addPartBtn").addEventListener("click", () => { addPart().querySelector("input").focus(); build(); });

// -- Tabs ---------------------------------------------------------------------
document.querySelectorAll(".section-tab").forEach(tab => tab.addEventListener("click", () => showTab(tab.dataset.tab)));
function showTab(name) {
    document.querySelectorAll(".section-tab").forEach(t => t.classList.toggle("active", t.dataset.tab === name));
    document.querySelectorAll(".tab-pane").forEach(p => p.classList.toggle("active", p.id === "tab-" + name));
}

// -- Body / auth type switches ------------------------------------------------
const bodyType = () => document.querySelector('input[name="bodyType"]:checked').value;
const authType = () => $("authType").value;

function syncBodyUI() {
    const t = bodyType();
    document.querySelectorAll("[data-body]").forEach(el => { el.hidden = !el.dataset.body.split(" ").includes(t); });
    $("bodyText").placeholder = t === "json" ? '{\n  "name": "Alice",\n  "age": 30\n}' : "Body text exactly as it should be sent…";
    $("rawTypeCustom").hidden = $("rawType").value !== "custom";
}
function syncAuthUI() {
    const t = authType();
    document.querySelectorAll("[data-auth]").forEach(el => { el.hidden = !el.dataset.auth.split(" ").includes(t); });
    $("authHint").textContent = AUTH_HINTS[t] || "";
}
const AUTH_HINTS = {
    none: "No credentials are sent.",
    basic: "Username and password, sent with every request (Basic auth). Leave the password empty and curl will ask for it when you run the command — it then never ends up in your shell history.",
    digest: "Digest auth hashes the password instead of sending it. Leave the password empty to be prompted.",
    ntlm: "NTLM — Windows / IIS / SharePoint servers. Use DOMAIN\\user as the username if needed.",
    negotiate: "Kerberos / SPNEGO single sign-on, using the ticket you already have (kinit or your Windows login). No password needed.",
    bearer: "Sends Authorization: Bearer <token> — the usual way to call APIs with an access token or JWT.",
    apikey: "Sends your API key in a header, e.g. X-API-Key. Check the API's docs for the header name.",
    apiquery: "Adds your API key to the URL as a query parameter, e.g. ?api_key=… (less safe: URLs end up in logs).",
    aws: "Signs the request with AWS Signature V4 using your access key and secret — for calling AWS APIs (S3, API Gateway…) directly."
};
document.querySelectorAll('input[name="bodyType"]').forEach(r => r.addEventListener("change", () => { syncBodyUI(); build(); }));
$("authType").addEventListener("change", () => { syncAuthUI(); build(); });
$("rawType").addEventListener("change", syncBodyUI);

// ---- Bearer token quick-decode (read-only; nothing is sent) --------------------------------------
function jwtB64urlToStr(seg) {
    const s = seg.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
    const bin = atob(s + "=".repeat((4 - s.length % 4) % 4));
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
}
function peekJWT() {
    const raw = $("authToken").value.trim().replace(/^Bearer\s+/i, "");
    const cols = $("jwtPeekCols"), empty = $("jwtPeekEmpty"), exp = $("jwtPeekExp");
    const parts = raw.split(".");
    if (parts.length < 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0])) {
        cols.hidden = true; exp.hidden = true; empty.hidden = false;
        empty.textContent = raw ? "This doesn't look like a JWT (it should have dot-separated base64url parts). Bearer tokens aren't always JWTs — that's fine." : "Paste a JWT above to read its header and payload here. This only decodes it — a JWT is not encrypted, so anyone can read these.";
        return;
    }
    try {
        const header = JSON.parse(jwtB64urlToStr(parts[0]));
        const payload = JSON.parse(jwtB64urlToStr(parts[1]));
        $("jwtPeekHeader").textContent = JSON.stringify(header, null, 2);
        $("jwtPeekPayload").textContent = JSON.stringify(payload, null, 2);
        empty.hidden = true; cols.hidden = false;
        if (typeof payload.exp === "number") {
            const d = new Date(payload.exp * 1000);
            const expired = d.getTime() < Date.now();
            exp.hidden = false;
            exp.className = "cb-jwt-exp " + (expired ? "err" : "ok");
            exp.textContent = (expired ? "⚠ Expired " : "✓ Expires ") + d.toISOString() + ".";
        } else exp.hidden = true;
    } catch (e) {
        cols.hidden = true; exp.hidden = true; empty.hidden = false;
        empty.textContent = "Couldn't decode this as a JWT: " + e.message;
    }
}
$("authToken").addEventListener("input", peekJWT);

$("methodSelect").addEventListener("change", () => {
    $("methodCustom").hidden = $("methodSelect").value !== "CUSTOM";
    build();
});

// Rebuild on any input inside the builder.
document.querySelector(".cb-builder").addEventListener("input", e => {
    if (e.target.closest("#optSearchArea")) return;
    build();
});
document.querySelector(".cb-builder").addEventListener("change", e => {
    if (e.target.closest("#optSearchArea")) return;
    build();
});

// -- Shell / layout -----------------------------------------------------------
document.querySelectorAll(".cb-shell").forEach(b => b.addEventListener("click", () => {
    state.shell = b.dataset.shell;
    document.querySelectorAll(".cb-shell").forEach(x => {
        x.classList.toggle("active", x === b);
        x.setAttribute("aria-checked", String(x === b));
    });
    try { localStorage.setItem("curlBuilder.shell", state.shell); } catch (_) {}
    build();
}));
$("layoutSelect").addEventListener("change", () => { state.layout = $("layoutSelect").value; build(); });
$("namesSelect").addEventListener("change", () => { state.names = $("namesSelect").value; build(); });

// =============================================================================
// Option search
// =============================================================================
const stem = w => w.length > 5 && w.endsWith("ing") ? w.slice(0, -3)
    : w.length > 4 && w.endsWith("ed") ? w.slice(0, -2)
    : w.length > 4 && w.endsWith("es") ? w.slice(0, -2)
    : w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w;

// A few everyday words people type that the docs phrase differently.
const SYNONYMS = {
    ssl: ["tls"], https: ["tls", "certificate"], cert: ["certificate"], certs: ["certificate"],
    dl: ["download"], pw: ["password"], pwd: ["password"], pass: ["password"], creds: ["credential"],
    login: ["authentication", "password"], ua: ["agent"], browser: ["agent"], header: ["header"],
    redirection: ["redirect"], follow: ["redirect"], slow: ["speed", "timeout"], hang: ["timeout"],
    wait: ["timeout", "delay"], save: ["output"], quiet: ["silent"], debug: ["verbose", "trace"],
    hosts: ["resolve"], ip: ["resolve", "address"], dns: ["resolve"], tor: ["socks5"], vpn: ["interface"],
    api: ["header", "bearer"], token: ["bearer"], jwt: ["bearer"], gzip: ["compress"], zip: ["compress"],
    insecure: ["insecure"], unsafe: ["insecure"], ignore: ["ignore", "skip"], resume: ["continue"]
};

const WORDS = s => (s || "").toLowerCase().split(/[^a-z0-9.+#]+/).filter(Boolean);
OPTS.forEach(o => {
    o._flag = [o.l, o.s].filter(Boolean).map(x => x.toLowerCase());
    o._f = {
        kw: WORDS(o.kw).map(stem), t: WORDS(o.t).map(stem), p: WORDS(o.p).map(stem),
        o: WORDS(o.o).map(stem), c: WORDS(CATS[o.c]).map(stem), l: WORDS(o.l.replace(/-/g, " ")).map(stem)
    };
});

const FIELD_W = { l: 5, kw: 3, t: 3, c: 1, p: 1.5, o: 0.5 };

const COMMON = new Set(["location", "insecure", "verbose", "show-headers", "silent", "show-error", "fail", "fail-with-body",
    "output", "remote-name", "output-dir", "max-time", "connect-timeout", "retry", "compressed", "user-agent", "cookie",
    "cookie-jar", "proxy", "noproxy", "resolve", "connect-to", "write-out", "http2", "http1.1", "header", "data", "data-raw",
    "data-urlencode", "data-binary", "json", "form", "request", "head", "user", "cacert", "cert", "key", "upload-file",
    "continue-at", "limit-rate", "interface", "netrc", "config", "trace-ascii", "dump-header", "get", "url-query",
    "referer", "ipv4", "ipv6", "tlsv1.2", "tls-max", "create-dirs", "remote-header-name", "parallel", "no-buffer"]);

function scoreOption(o, tokens, raw) {
    const q = raw.trim().toLowerCase();
    const bare = q.replace(/^-+/, "");
    let exact = 0;
    if (q && (o._flag.includes(bare) && (q.startsWith("-") || bare.length > 1))) exact = 100;
    if (q && ("--" + o.l === q || (o.s && "-" + o.s === raw.trim()))) exact = 200;
    let matched = 0, score = exact;
    tokens.forEach(tok => {
        const alts = [tok].concat(SYNONYMS[tok] || []).map(stem);
        // Best field counts fully; each further field that also mentions the word adds a little.
        // Matches via a synonym count a bit less than the word itself.
        let best = 0, fields = 0;
        for (const f in FIELD_W) {
            const hit = o._f[f].some(w => w === alts[0] || (alts[0].length >= 3 && w.startsWith(alts[0]))) ? 1
                : o._f[f].some(w => alts.some(a => w === a || (a.length >= 3 && w.startsWith(a)))) ? 0.8 : 0;
            if (hit) { fields++; best = Math.max(best, FIELD_W[f] * hit); }
        }
        if (best) { matched++; score += best + 0.4 * (fields - 1); }
    });
    // Everyday options win ties against obscure ones (e.g. "tls" → -k before --proxy-tlsv1).
    if (matched && COMMON.has(o.l)) score += 3;
    return { matched, score };
}

const POPULAR = ["location", "insecure", "verbose", "show-headers", "silent", "show-error", "fail-with-body", "output",
                 "remote-name", "max-time", "connect-timeout", "retry", "compressed", "user-agent", "cookie-jar",
                 "cookie", "proxy", "resolve", "write-out", "http2"];

let showLimit = 25;

function search() {
    const raw = $("optSearch").value;
    const cat = $("optCategory").value;
    const showDep = $("optDeprecated").checked;
    const tokens = WORDS(raw).filter(t => !["a", "an", "the", "to", "of", "and", "or", "for", "with", "my", "i", "how", "do", "is", "in", "on", "it"].includes(t));
    let list = OPTS.filter(o => (showDep || !o.d) && (!cat || o.c === cat));
    let results;
    if (!raw.trim()) {
        results = cat ? list : POPULAR.map(l => BY_LONG[l]).filter(Boolean);
        $("optResultsTitle").textContent = cat ? `${CATS[cat]} — ${list.length} options` : "Popular options — or search above, or pick a category";
    } else {
        results = list.map(o => ({ o, ...scoreOption(o, tokens, raw) }))
            .filter(r => r.score > 0 && (r.score >= 100 || r.matched >= Math.max(1, Math.ceil(tokens.length / 2))))
            .sort((a, b) => b.score - a.score || b.matched - a.matched || a.o.l.localeCompare(b.o.l))
            .map(r => r.o);
        $("optResultsTitle").textContent = results.length
            ? `${results.length} matching option${results.length > 1 ? "s" : ""}`
            : "No options match — try other words (e.g. “certificate”, “timeout”, “save”), or pick a category";
    }
    renderResults(results);
}

function flagLabel(o) {
    return (o.s ? `-${o.s}, ` : "") + `--${o.l}` + (o.a ? " " + o.a : "");
}

function renderResults(results) {
    const host = $("optResults");
    host.innerHTML = "";
    results.slice(0, showLimit).forEach(o => host.appendChild(resultCard(o)));
    $("optMore").hidden = results.length <= showLimit;
    $("optMore").textContent = `Show ${Math.min(25, results.length - showLimit)} more (${results.length - showLimit} hidden)`;
}

function resultCard(o) {
    const card = document.createElement("div");
    card.className = "opt-card" + (o.d ? " deprecated" : "");
    const added = state.selected.some(s => s.l === o.l);
    card.innerHTML = `
        <div class="opt-head">
            <code class="opt-flag"></code>
            <span class="opt-badges"></span>
            <button class="opt-add"></button>
        </div>
        <div class="opt-title"></div>
        <p class="opt-plain"></p>
        <details class="opt-official"><summary>Official description</summary><p></p></details>`;
    card.querySelector(".opt-flag").textContent = flagLabel(o);
    card.querySelector(".opt-title").textContent = o.t;
    card.querySelector(".opt-plain").textContent = o.p;
    card.querySelector(".opt-official p").textContent = o.o || "—";
    const badges = card.querySelector(".opt-badges");
    const badge = (txt, cls, title) => { const b = document.createElement("span"); b.className = "opt-badge " + (cls || ""); b.textContent = txt; if (title) b.title = title; badges.appendChild(b); };
    badge(CATS[o.c], "cat");
    if (o.pr) badge(o.pr, "proto", "Protocols this option applies to");
    if (o.v) badge("curl " + o.v + "+", "ver", "Added in curl " + o.v);
    if (o.d) badge("deprecated", "dep");
    const btn = card.querySelector(".opt-add");
    if (o.f) {
        btn.textContent = "Set it above ↑";
        btn.classList.add("managed");
        btn.title = "This is built from the request section";
        btn.addEventListener("click", () => jumpToForm(o.f));
    } else if (added && !o.r) {
        btn.textContent = "Added ✓";
        btn.disabled = true;
    } else {
        btn.textContent = added ? "+ Add another" : "+ Add";
        btn.addEventListener("click", () => { addSelected(o.l); search(); });
    }
    return card;
}

function jumpToForm(where) {
    const target = { method: "methodSelect", headers: null, body: null, auth: null }[where];
    if (where === "headers" || where === "body" || where === "auth") showTab(where);
    const el = target ? $(target) : $("tab-" + where);
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1200);
}

$("optSearch").addEventListener("input", () => { showLimit = 25; search(); });
$("optCategory").addEventListener("change", () => { showLimit = 25; search(); });
$("optDeprecated").addEventListener("change", search);
$("optMore").addEventListener("click", () => { showLimit += 25; search(); });

// -- Selected options ---------------------------------------------------------
function addSelected(l, value) {
    const o = BY_LONG[l];
    if (!o) return;
    state.selected.push({ uid: ++uidSeq, l, value: value !== undefined ? value : "" });
    renderSelected();
    build();
    const last = $("selectedList").lastElementChild;
    const inp = last && last.querySelector("input, select");
    if (inp && value === undefined) inp.focus();
}

function renderSelected() {
    const host = $("selectedList");
    host.innerHTML = "";
    $("selectedEmpty").hidden = state.selected.length > 0;
    $("selectedCount").textContent = state.selected.length ? `(${state.selected.length})` : "";
    state.selected.forEach(sel => {
        const o = BY_LONG[sel.l];
        const row = document.createElement("div");
        row.className = "sel-row";
        row.innerHTML = `
            <div class="sel-head">
                <code class="sel-flag"></code>
                <span class="sel-title"></span>
                <button class="kv-remove" title="Remove this option" aria-label="Remove option">✕</button>
            </div>
            <p class="sel-plain"></p>`;
        row.querySelector(".sel-flag").textContent = (o.s ? `-${o.s} / ` : "") + `--${o.l}`;
        row.querySelector(".sel-title").textContent = o.t;
        row.querySelector(".sel-plain").textContent = o.p;
        if (o.a) {
            const wrap = document.createElement("div");
            wrap.className = "sel-input-wrap";
            let input;
            if (o.ch) {
                input = document.createElement("select");
                input.className = "tool-select sel-input";
                o.ch.forEach(c => { const op = document.createElement("option"); op.value = c; op.textContent = c; input.appendChild(op); });
                if (!sel.value) sel.value = o.ex && o.ch.includes(o.ex) ? o.ex : o.ch[0];
                input.value = sel.value;
            } else {
                input = document.createElement("input");
                input.type = "text";
                input.className = "tool-input sel-input";
                input.spellcheck = false;
                input.placeholder = "e.g. " + (o.ex || "");
                input.value = sel.value;
            }
            input.setAttribute("aria-label", `Value for --${o.l}`);
            input.addEventListener("input", () => { sel.value = input.value; build(); markEmpty(); });
            input.addEventListener("change", () => { sel.value = input.value; build(); markEmpty(); });
            const markEmpty = () => row.classList.toggle("needs-value", !sel.value.trim());
            markEmpty();
            wrap.appendChild(input);
            const hint = document.createElement("p");
            hint.className = "sel-hint";
            hint.innerHTML = `<strong>What to write:</strong> <span></span>`;
            hint.querySelector("span").textContent = o.h || `the ${o.a.replace(/[<>]/g, "")}`;
            wrap.appendChild(hint);
            row.appendChild(wrap);
        }
        if (o.w) {
            const w = document.createElement("p");
            w.className = "sel-warn";
            w.textContent = "⚠ " + o.w;
            row.appendChild(w);
        }
        row.querySelector(".kv-remove").addEventListener("click", () => {
            state.selected = state.selected.filter(s => s !== sel);
            renderSelected(); build(); search();
        });
        host.appendChild(row);
    });
}

document.querySelectorAll(".quick-chip").forEach(chip => chip.addEventListener("click", () => {
    chip.dataset.add.split(" ").forEach(l => { if (!state.selected.some(s => s.l === l)) addSelected(l); });
    search();
}));

// =============================================================================
// Build the command
// =============================================================================
function vcmp(a, b) {
    const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); }
    return 0;
}

// -F values: a path containing ; , or " must itself be double-quoted for curl.
function formFile(path) {
    return /[;,"]/.test(path) ? '"' + path.replace(/(["\\])/g, "\\$1") + '"' : path;
}

function build() {
    const sh = state.shell;
    const args = [];          // { flag: long-name or null (URL), value?, why }
    const warn = [];
    const used = new Set();
    const add = (l, value, why) => { args.push({ l, value, why }); used.add(l); };

    // -- Method & URL --
    let method = $("methodSelect").value;
    if (method === "CUSTOM") method = $("methodCustom").value.trim().toUpperCase() || "GET";
    let url = $("urlInput").value.trim();
    const urlGiven = !!url;
    if (!url) url = "https://api.example.com/endpoint";
    if (urlGiven && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) warn.push({ lvl: "info", msg: `The URL has no scheme, so curl will assume http://. Add https:// if the site uses HTTPS.` });

    const params = kvPairs("paramsList");
    const at = authType();
    if (at === "apiquery" && $("apiQName").value.trim()) params.push([$("apiQName").value.trim(), $("apiQValue").value]);
    if (params.length) {
        const qs = params.map(([k, v]) => encodeURIComponent(k.trim()) + "=" + encodeURIComponent(v)).join("&");
        const hashAt = url.indexOf("#");
        const frag = hashAt >= 0 ? url.slice(hashAt) : "";
        const base = hashAt >= 0 ? url.slice(0, hashAt) : url;
        url = base + (base.includes("?") ? (/[?&]$/.test(base) ? "" : "&") : "?") + qs + frag;
    }

    // -- Body --
    const bt = bodyType();
    const userHeaders = kvPairs("headersList");
    const hasHeader = name => userHeaders.some(([k]) => k.trim().toLowerCase() === name.toLowerCase());
    const bodyArgs = [];
    let hasBody = false, uploadT = false;
    // Optional: write the JSON/raw body to a temp file first and send that (see tempSteps).
    const useTemp = (bt === "json" || bt === "raw") && $("bodyTemp").checked;
    let tempBody = null;
    if (bt === "json") {
        let body = $("bodyText").value;
        if (body.trim()) {
            hasBody = true;
            try { JSON.parse(body); $("bodyError").hidden = true; }
            catch (e) { $("bodyError").hidden = false; $("bodyError").textContent = "This is not valid JSON: " + e.message; }
            if (useTemp) tempBody = body;
            else if (sh === "cmd" && /\n/.test(body)) {
                try { body = JSON.stringify(JSON.parse(body)); warn.push({ lvl: "info", msg: "Command Prompt can't pass line breaks inside an argument, so the JSON body was put on one line." }); } catch (_) { /* reported below */ }
            }
            if ($("jsonShortcut").checked) {
                bodyArgs.push({ l: "json", value: useTemp ? TEMP_REF : body, temp: useTemp, why: (useTemp ? "Send the temporary file as the JSON body" : "Send the JSON body") + " (also sets Content-Type and Accept to application/json)" });
            } else {
                if (!hasHeader("content-type")) bodyArgs.push({ l: "header", value: "Content-Type: application/json", why: "Tell the server the body is JSON" });
                if (useTemp) bodyArgs.push({ l: "data-binary", value: TEMP_REF, temp: true, why: "Send the temporary file's exact bytes as the body (POST unless another method is set)" });
                else bodyArgs.push({ l: "data-raw", value: body, why: "Send the JSON body exactly as written (POST unless another method is set)" });
            }
        } else $("bodyError").hidden = true;
    } else {
        $("bodyError").hidden = true;
    }
    if (bt === "urlenc") {
        kvPairs("urlencList").forEach(([k, v]) => {
            hasBody = true;
            bodyArgs.push({ l: "data-urlencode", value: `${k.trim()}=${v}`, why: `Form field “${k.trim()}”, URL-encoded for you` });
        });
        if (hasBody && $("urlencGet").checked) bodyArgs.push({ l: "get", why: "Put the form fields in the URL query string and send a GET instead" });
    }
    if (bt === "multipart") {
        $("multipartList").querySelectorAll(".mp-row").forEach(r => {
            const name = r.querySelector(".mp-name").value.trim();
            const kind = r.querySelector(".mp-kind").value;
            const val = r.querySelector(".mp-value").value;
            const type = r.querySelector(".mp-type").value.trim();
            if (!name) return;
            hasBody = true;
            if (kind === "file") {
                bodyArgs.push({ l: "form", value: `${name}=@${formFile(val || "file.bin")}${type ? ";type=" + type : ""}`, why: `Upload the file ${val || "(path missing)"} as field “${name}”` });
                if (!val) warn.push({ lvl: "warn", msg: `Multipart field “${name}” is a file but has no path.` });
            } else {
                bodyArgs.push({ l: "form-string", value: `${name}=${val}`, why: `Text field “${name}” (sent literally — @ and < are not treated as files)` });
            }
        });
    }
    if (bt === "raw") {
        let body = $("bodyText").value;
        if (body !== "") {
            hasBody = true;
            const ct = $("rawType").value === "custom" ? $("rawTypeCustom").value.trim() : $("rawType").value;
            if (ct && !hasHeader("content-type")) bodyArgs.push({ l: "header", value: "Content-Type: " + ct, why: "Tell the server what kind of data the body is" });
            if (useTemp) tempBody = body;
            else if (sh === "cmd" && /\n/.test(body)) {
                warn.push({ lvl: "warn", msg: "Command Prompt can't pass line breaks inside an argument — they were replaced with spaces. To keep them, save the body to a file and use the “File” body type." });
                body = body.replace(/\r?\n/g, " ");
            }
            if (useTemp) bodyArgs.push({ l: "data-binary", value: TEMP_REF, temp: true, why: "Send the temporary file's exact bytes as the body" });
            else bodyArgs.push({ l: "data-raw", value: body, why: "Send the body exactly as written" });
        }
    }
    if (bt === "file") {
        const path = $("bodyFile").value.trim();
        hasBody = true;
        if (!path) warn.push({ lvl: "warn", msg: "Enter the path of the file to send." });
        const ct = $("fileType").value.trim();
        if ($("fileMode").value === "upload") {
            uploadT = true;
            bodyArgs.push({ l: "upload-file", value: path || "file.bin", why: "Upload this file as the request body (a PUT request over HTTP)" });
            if (ct && !hasHeader("content-type")) bodyArgs.push({ l: "header", value: "Content-Type: " + ct, why: "Content type of the uploaded file" });
        } else {
            if (ct && !hasHeader("content-type")) bodyArgs.push({ l: "header", value: "Content-Type: " + ct, why: "Content type of the file" });
            bodyArgs.push({ l: "data-binary", value: "@" + (path || "file.bin"), why: "Send the file's exact bytes as the body (POST unless another method is set)" });
        }
    }

    // Method flags
    if (method === "HEAD") {
        add("head", undefined, "Send a HEAD request: headers only, no body");
        if (hasBody) warn.push({ lvl: "warn", msg: "A HEAD request can't carry a body — curl will refuse to combine --head with data." });
    } else if (method === "GET") {
        if (hasBody && !(bt === "urlenc" && $("urlencGet").checked)) {
            add("request", "GET", "Keep the method GET even though a body is sent");
            warn.push({ lvl: "info", msg: "GET with a body is unusual and many servers ignore it. To send values in the URL, use the Params tab instead." });
        }
    } else if (method === "POST") {
        if (!hasBody || uploadT) add("request", "POST", "Use the POST method");
    } else if (method === "PUT" && uploadT) {
        // -T already means PUT
    } else {
        add("request", method, `Use the ${method} method`);
    }

    // URL right after the method, for readability.
    args.push({ l: null, value: url, why: "The address to send the request to" });
    if (/[\[\]{}]/.test(url) && !state.selected.some(s => s.l === "globoff")) {
        add("globoff", undefined, "Added automatically: the URL contains [ ] or { }, which curl would otherwise treat as a URL pattern");
    }

    // -- Auth --
    const user = $("authUser").value, pass = $("authPass").value;
    const cred = () => pass ? `${user}:${pass}` : user;
    if (["basic", "digest", "ntlm"].includes(at) && user) {
        if (at === "digest") add("digest", undefined, "Use Digest authentication");
        if (at === "ntlm") add("ntlm", undefined, "Use NTLM authentication");
        add("user", cred(), pass ? "Username and password" : "Username — curl will ask for the password when you run it");
        if (pass) warn.push({ lvl: "info", msg: "The password is part of the command, so it will end up in your shell history. Leave it empty to be prompted instead, or use a .netrc file (-n)." });
    } else if (at === "negotiate") {
        add("negotiate", undefined, "Use Kerberos / SPNEGO single sign-on");
        add("user", ":", "Empty credentials: use the Kerberos ticket you already have");
    } else if (at === "bearer" && $("authToken").value.trim()) {
        add("header", "Authorization: Bearer " + $("authToken").value.trim(), "Send the access token");
    } else if (at === "apikey" && $("apiKeyValue").value) {
        add("header", `${$("apiKeyName").value.trim() || "X-API-Key"}: ${$("apiKeyValue").value}`, "Send the API key in a header");
    } else if (at === "aws") {
        const prov = ["aws:amz", $("awsRegion").value.trim(), $("awsService").value.trim()].filter(Boolean).join(":");
        add("aws-sigv4", prov, "Sign the request with AWS Signature V4");
        add("user", `${$("awsKey").value || "ACCESS_KEY_ID"}:${$("awsSecret").value || "SECRET_ACCESS_KEY"}`, "AWS access key ID and secret");
    }

    // -- Headers --
    userHeaders.forEach(([k, v]) => {
        const name = k.trim();
        // "Name:" with nothing after it removes a header in curl; "Name;" sends it empty.
        const val = v.trim() === "" ? `${name};` : `${name}: ${v}`;
        add("header", val, v.trim() === "" ? `Send the header ${name} with an empty value` : `Send the header ${name}`);
    });

    bodyArgs.forEach(a => { args.push(a); used.add(a.l); });

    // -- Advanced options --
    const missing = [];
    state.selected.forEach(sel => {
        const o = BY_LONG[sel.l];
        if (o.a) {
            if (!sel.value.trim()) { missing.push("--" + o.l); return; }
            add(o.l, sel.value, o.p.split(/(?<=\.)\s/)[0]);
        } else {
            add(o.l, undefined, o.p.split(/(?<=\.)\s/)[0]);
        }
        if (o.w) warn.push({ lvl: "warn", msg: `--${o.l}: ${o.w}` });
    });
    if (missing.length) warn.push({ lvl: "warn", msg: `Fill in a value for ${missing.join(", ")} — left out of the command until then.` });

    // -- Cross-checks --
    if (used.has("silent") && !used.has("show-error")) warn.push({ lvl: "tip", msg: "With -s, add -S (--show-error) so real errors are still printed." });
    if (used.has("output") && used.has("remote-name")) warn.push({ lvl: "warn", msg: "Both -o and -O are set; curl uses them for different URLs and the second one will have no URL to save." });
    if (used.has("head") && used.has("show-headers")) warn.push({ lvl: "tip", msg: "--head already shows the headers; -i is not needed." });
    if (used.has("location-trusted") && used.has("location")) warn.push({ lvl: "tip", msg: "--location-trusted already follows redirects; -L is redundant." });
    if (sh === "bash" && state.selected.some(s => ["ssl-no-revoke", "ssl-revoke-best-effort", "ssl-auto-client-cert"].includes(s.l)))
        warn.push({ lvl: "info", msg: "Some selected options only work with the Windows (Schannel) build of curl." });
    if ((sh !== "bash") && state.selected.some(s => ["http3", "http3-only", "ciphers", "tls13-ciphers", "curves", "sigalgs", "engine", "cert-status", "false-start", "dns-servers", "dns-interface", "dns-ipv4-addr", "dns-ipv6-addr", "unix-socket", "abstract-unix-socket", "xattr", "mptcp"].includes(s.l)))
        warn.push({ lvl: "info", msg: "Windows' built-in curl.exe uses the Schannel TLS library and a minimal feature set, so some selected options may not be supported. Run curl.exe -V to see what yours has." });
    const tildeArg = args.find(a => a.value && /(^|[@=])~[\/\\]/.test(a.value));
    if (tildeArg && sh === "bash") warn.push({ lvl: "warn", msg: `“~” is not expanded inside quotes or after @ / = — write the full path (or $HOME/…) instead of ${tildeArg.value.match(/~[\/\\][^;\s]*/)[0]}.` });
    const nonAscii = a => !a.temp && a.value && /[^\x00-\x7f]/.test(a.value);
    if (sh !== "bash" && args.some(nonAscii)) {
        const inBody = bodyArgs.some(nonAscii) && (bt === "json" || bt === "raw");
        warn.push({ lvl: "warn", msg: "A value contains non-ASCII characters (é, ü, 日, emoji…). In a Windows console, curl.exe passes these on in the system's legacy code page, not UTF-8, so they may arrive garbled or as “?”." +
            (inBody ? " Sending the body from a temporary file avoids this." : " To send them as UTF-8, save the data in a UTF-8 file and use the “File” body type (--data-binary @file)."),
            action: inBody ? { label: "Use a temporary file", fn: () => { $("bodyTemp").checked = true; build(); } } : null });
    } else if (sh === "bash" && bodyArgs.some(nonAscii) && (bt === "json" || bt === "raw")) {
        // Linux/macOS are fine; Git Bash on Windows runs a Windows curl with the same code-page problem.
        warn.push({ lvl: "info", msg: "On Linux and macOS this is fine. In Git Bash on Windows, though, non-ASCII characters in the body (é, 日, emoji…) can arrive garbled — sending the body from a temporary file avoids that.",
            action: { label: "Use a temporary file", fn: () => { $("bodyTemp").checked = true; build(); } } });
    }
    if (tempBody !== null && sh === "cmd" && tempBody.length > 2500)
        warn.push({ lvl: "warn", msg: "This body is too long to embed in a Command Prompt command line (8191-character limit). Save it to a file yourself and use the “File” body type instead." });
    if (sh === "cmd" && args.some(a => a.value && /%[^%\s]+%/.test(a.value)))
        warn.push({ lvl: "warn", msg: "A value contains %NAME%, which Command Prompt replaces with the environment variable of that name. In a .bat file, write %% instead of %." });
    if ((sh === "ps5" || sh === "ps7") && args.some(a => a.value && /\$\{?[A-Za-z_]/.test(a.value)))
        warn.push({ lvl: "info", msg: "Values are single-quoted, so $variables are passed literally. Use double quotes yourself if you want PowerShell to expand them." });
    if (sh === "bash" && args.some(a => a.value && /\$[A-Za-z_{]/.test(a.value)))
        warn.push({ lvl: "info", msg: "Values are single-quoted, so $variables are passed literally. Use double quotes yourself if you want the shell to expand them." });

    // Minimum curl version
    let minV = null, minWhy = [];
    used.forEach(l => {
        const o = BY_LONG[l];
        if (o && o.v) {
            const c = minV ? vcmp(o.v, minV) : 1;
            if (c > 0) { minV = o.v; minWhy = ["--" + l]; } else if (c === 0) minWhy.push("--" + l);
        }
    });

    render(args, warn, minV, minWhy, tempBody);
}

// -- Temporary body file ------------------------------------------------------
// curl reads "@file" bodies byte-for-byte, so writing the body to a UTF-8 file first
// sidesteps every command-line limitation (Windows code pages, cmd's lack of newlines).
const TEMP_REF = "@<temporary file>";
const TEMP_TOKEN = { bash: '"@$tmp"', ps7: '"@$tmp"', ps5: '"@$tmp"', cmd: '"@%CURL_BODY%"' };

// UTF-16LE + base64, as powershell -EncodedCommand expects.
function psEncoded(script) {
    const bytes = new Uint8Array(script.length * 2);
    for (let i = 0; i < script.length; i++) { const c = script.charCodeAt(i); bytes[i * 2] = c & 255; bytes[i * 2 + 1] = c >> 8; }
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}

// Commands to run before / after curl: [command, explanation] pairs.
function tempSteps(sh, body) {
    if (sh === "bash") return {
        pre: [["tmp=$(mktemp)", "Create an empty temporary file with a random name (e.g. /tmp/tmp.k3J9xQ)"],
              ["printf '%s' " + qBash(body) + ' > "$tmp"', "Write the body into it exactly as typed (UTF-8)"]],
        post: [['rm -f "$tmp"', "Delete the temporary file"]]
    };
    if (sh === "cmd") return {
        pre: [['set "CURL_BODY=%TEMP%\\curl-body-%RANDOM%%RANDOM%.tmp"', "Pick a random temporary file name in your TEMP folder"],
              ["powershell -NoProfile -EncodedCommand " + psEncoded("[IO.File]::WriteAllText($env:CURL_BODY, " + psSingle(body) + ")"),
               "Write the body into it as UTF-8. Command Prompt can't do that safely itself, so PowerShell does; the text is encoded so no character can break the command"]],
        post: [['del "%CURL_BODY%"', "Delete the temporary file"]]
    };
    return {
        pre: [["$tmp = [IO.Path]::GetTempFileName()", "Create an empty temporary file with a random name in your TEMP folder"],
              ["[IO.File]::WriteAllText($tmp, " + psSingle(body) + ")", "Write the body into it exactly as typed (UTF-8, no BOM)"]],
        post: [["Remove-Item $tmp", "Delete the temporary file"]]
    };
}

// -- Render command / explanation ---------------------------------------------
let lastArgv = [];   // the exact argument list curl should receive (used by tests)
function render(args, warn, minV, minWhy, tempBody) {
    const sh = state.shell, S = SHELLS[sh], q = QUOTE[sh];
    lastArgv = [];
    const lines = args.map(a => {
        if (a.l === null) { lastArgv.push(a.value); return q(a.value); }
        const o = BY_LONG[a.l];
        const flag = state.names === "short" && o && o.s ? "-" + o.s : "--" + a.l;
        lastArgv.push(flag);
        if (a.value === undefined) return flag;
        lastArgv.push(a.value);
        return flag + " " + (a.temp ? TEMP_TOKEN[sh] : q(a.value));
    });
    let cmd;
    if (state.layout === "multi") cmd = S.exe + (lines.length ? S.cont + "\n  " + lines.join(S.cont + "\n  ") : "");
    else cmd = [S.exe].concat(lines).join(" ");
    const temp = tempBody !== null && tempBody !== undefined ? tempSteps(sh, tempBody) : null;
    if (temp) cmd = temp.pre.map(x => x[0]).concat(cmd, temp.post.map(x => x[0])).join("\n");
    $("cmdOut").textContent = cmd;

    // Shell notes
    $("shellNote").textContent = {
        bash: "For Linux, macOS, WSL and Git Bash. Values are single-quoted, so nothing inside them is expanded by the shell.",
        ps7: "For PowerShell 7.3 and newer (pwsh). Uses curl.exe, because plain “curl” can be an alias of Invoke-WebRequest.",
        ps5: "For the Windows PowerShell 5.1 that ships with Windows. It mangles double quotes passed to programs, so they are escaped as \\\" — this command will NOT work as-is in PowerShell 7.3+.",
        cmd: "For the classic Command Prompt (cmd.exe). Uses curl.exe, built into Windows 10 1803 and later."
    }[sh];

    // Warnings
    const wHost = $("cmdWarnings");
    wHost.innerHTML = "";
    if (minV) {
        warn.unshift({ lvl: "info", msg: `Needs curl ${minV} or newer (because of ${minWhy.join(", ")}). Check yours with ${S.exe} --version.` });
    }
    warn.forEach(w => {
        const li = document.createElement("li");
        li.className = "cmd-warn " + w.lvl;
        li.textContent = w.msg;
        if (w.action) {
            const b = document.createElement("button");
            b.className = "cmd-warn-action";
            b.textContent = w.action.label;
            b.addEventListener("click", w.action.fn);
            li.appendChild(b);
        }
        wHost.appendChild(li);
    });
    wHost.hidden = warn.length === 0;

    // Explanation
    const ex = $("cmdExplain");
    ex.innerHTML = "";
    const row = (code, text) => {
        const li = document.createElement("li");
        li.innerHTML = `<code></code><span></span>`;
        li.querySelector("code").textContent = code;
        li.querySelector("span").textContent = text;
        ex.appendChild(li);
    };
    if (temp) temp.pre.forEach(([c, t]) => row(c.length > 60 ? c.slice(0, 57) + "…" : c, t));
    row(S.exe, sh === "bash" ? "Run curl" : "Run curl.exe (the real curl, not the PowerShell alias)");
    args.forEach(a => {
        if (a.l === null) return row(a.value.length > 60 ? a.value.slice(0, 57) + "…" : a.value, a.why);
        const o = BY_LONG[a.l];
        const flag = (state.names === "short" && o && o.s ? "-" + o.s : "--" + a.l);
        const v = a.value === undefined ? "" : " " + (a.value.length > 48 ? a.value.slice(0, 45).replace(/\n/g, "⏎") + "…" : a.value.replace(/\n/g, "⏎"));
        row(a.temp ? flag + " " + TEMP_TOKEN[sh] : flag + v, a.why);
    });
    if (temp) temp.post.forEach(([c, t]) => row(c, t));
}

// -- Copy ---------------------------------------------------------------------
function copyCommand(e) {
    const btn = e.currentTarget;
    navigator.clipboard.writeText($("cmdOut").textContent).then(() => {
        btn.textContent = "Copied!"; btn.classList.add("copied");
        setTimeout(() => { btn.textContent = "Copy command"; btn.classList.remove("copied"); }, 1500);
    });
}
$("copyCmd").addEventListener("click", copyCommand);
$("mbCopy").addEventListener("click", copyCommand);
$("mbShow").addEventListener("click", () => $("cmdOut").scrollIntoView({ behavior: "smooth", block: "center" }));

// The floating bar (small screens only, via CSS) hides once the command card is on screen
// or already scrolled past.
function syncMobileBar() {
    const r = document.querySelector(".cb-output").getBoundingClientRect();
    $("mobileBar").classList.toggle("is-hidden", r.top < window.innerHeight - 40);
}
window.addEventListener("scroll", syncMobileBar, { passive: true });
window.addEventListener("resize", syncMobileBar);

$("resetAll").addEventListener("click", () => {
    if (!confirm("Clear the whole request and all added options?")) return;
    location.hash = "";
    location.reload();
});

// =============================================================================
// Init (+ import from the API Request Builder via #import=…)
// =============================================================================
function importFromHash() {
    const m = location.hash.match(/^#import=([A-Za-z0-9_-]+)$/);
    if (!m) return false;
    try {
        const b64 = m[1].replace(/-/g, "+").replace(/_/g, "/");
        const bin = atob(b64 + "=".repeat((4 - b64.length % 4) % 4));
        const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))));
        const methods = Array.from($("methodSelect").options).map(o => o.value);
        if (methods.includes(data.method)) $("methodSelect").value = data.method;
        $("urlInput").value = data.url || "";
        (data.params || []).forEach(([k, v]) => addKv("paramsList", k, v, ...KV_PH.paramsList));
        let headers = data.headers || [];
        const ctype = (headers.find(([k]) => k.toLowerCase() === "content-type") || [])[1] || "";
        const bodyKind = { json: "json", text: "raw", form: "urlenc" }[data.bodyType];
        if (bodyKind === "json") headers = headers.filter(([k]) => k.toLowerCase() !== "content-type");
        // Turn an imported "Authorization: Bearer x" header back into bearer auth.
        const authH = headers.find(([k, v]) => k.toLowerCase() === "authorization" && /^Bearer\s+/i.test(v));
        if (authH) {
            $("authType").value = "bearer";
            $("authToken").value = authH[1].replace(/^Bearer\s+/i, "");
            headers = headers.filter(h => h !== authH);
        }
        headers.forEach(([k, v]) => addKv("headersList", k, v, ...KV_PH.headersList));
        if (bodyKind && data.body) {
            document.querySelector(`input[name="bodyType"][value="${bodyKind}"]`).checked = true;
            if (bodyKind === "urlenc") {
                headers = headers.filter(([k]) => k.toLowerCase() !== "content-type");
                $("headersList").innerHTML = "";
                headers.forEach(([k, v]) => addKv("headersList", k, v, ...KV_PH.headersList));
                new URLSearchParams(data.body).forEach((v, k) => addKv("urlencList", k, v, ...KV_PH.urlencList));
            } else {
                $("bodyText").value = data.body;
                if (bodyKind === "raw") {
                    $("headersList").innerHTML = "";
                    headers.filter(([k]) => k.toLowerCase() !== "content-type").forEach(([k, v]) => addKv("headersList", k, v, ...KV_PH.headersList));
                    const known = Array.from($("rawType").options).map(o => o.value);
                    if (known.includes(ctype)) $("rawType").value = ctype;
                    else if (ctype) { $("rawType").value = "custom"; $("rawTypeCustom").value = ctype; }
                }
            }
        }
        $("importNote").hidden = false;
        history.replaceState(null, "", location.pathname);
        return true;
    } catch (_) {
        return false;
    }
}

// Category dropdown
CATS && window.CURL_CATEGORIES.forEach(([id, name]) => {
    const o = document.createElement("option");
    o.value = id;
    o.textContent = `${name} (${OPTS.filter(x => x.c === id && !x.d).length})`;
    $("optCategory").appendChild(o);
});
$("optTotal").textContent = OPTS.filter(o => !o.d).length;
$("manualVersion").textContent = window.CURL_MANUAL_VERSION;

try {
    const saved = localStorage.getItem("curlBuilder.shell");
    const guess = /Win/i.test(navigator.platform || "") ? "ps5" : "bash";
    const pick = SHELLS[saved] ? saved : guess;
    document.querySelector(`.cb-shell[data-shell="${pick}"]`).click();
} catch (_) { /* default bash */ }

if (!importFromHash()) {
    addKv("paramsList", "", "", ...KV_PH.paramsList);
    addKv("headersList", "Accept", "application/json", ...KV_PH.headersList);
    addKv("urlencList", "", "", ...KV_PH.urlencList);
}
if (!$("multipartList").children.length) { addPart("file", "file", "", ""); addPart("description", "text", "", ""); }
syncBodyUI();
syncAuthUI();
peekJWT();
renderSelected();
search();
build();
syncMobileBar();

// Exposed for tests / power users in the console.
window.CurlBuilder = { quote: QUOTE, state, addSelected, build, argv: () => lastArgv.slice() };

})();
