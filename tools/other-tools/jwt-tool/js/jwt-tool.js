/* jwt-tool.js — decode / verify / sign / attack JSON Web Tokens.
 * Pure client-side: all crypto uses the browser's Web Crypto API (SubtleCrypto).
 * Nothing is sent anywhere; no external requests, no libraries.
 */
(function () {
"use strict";

const $ = id => document.getElementById(id);
const subtle = (window.crypto && window.crypto.subtle) || null;

// ===================================================================================
// base64url helpers
// ===================================================================================
function bytesToB64url(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlToBytes(str) {
    const s = str.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
    const pad = s + "=".repeat((4 - s.length % 4) % 4);
    const bin = atob(pad);
    return Uint8Array.from(bin, c => c.charCodeAt(0));
}
const strToB64url = s => bytesToB64url(new TextEncoder().encode(s));
const b64urlToStr = s => new TextDecoder("utf-8", { fatal: false }).decode(b64urlToBytes(s));
function b64urlToStrStrict(s) { return new TextDecoder("utf-8", { fatal: true }).decode(b64urlToBytes(s)); }

// standard base64 (for PEM bodies)
function b64ToBytes(str) {
    const bin = atob(str.replace(/\s+/g, ""));
    return Uint8Array.from(bin, c => c.charCodeAt(0));
}
function bytesToB64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
}

// ===================================================================================
// Algorithm table
// ===================================================================================
const ALGOS = {
    HS256: { fam: "HMAC",   hash: "SHA-256" },
    HS384: { fam: "HMAC",   hash: "SHA-384" },
    HS512: { fam: "HMAC",   hash: "SHA-512" },
    RS256: { fam: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    RS384: { fam: "RSASSA-PKCS1-v1_5", hash: "SHA-384" },
    RS512: { fam: "RSASSA-PKCS1-v1_5", hash: "SHA-512" },
    PS256: { fam: "RSA-PSS", hash: "SHA-256", saltLength: 32 },
    PS384: { fam: "RSA-PSS", hash: "SHA-384", saltLength: 48 },
    PS512: { fam: "RSA-PSS", hash: "SHA-512", saltLength: 64 },
    ES256: { fam: "ECDSA", hash: "SHA-256", curve: "P-256" },
    ES384: { fam: "ECDSA", hash: "SHA-384", curve: "P-384" },
    ES512: { fam: "ECDSA", hash: "SHA-512", curve: "P-521" },
    none:  { fam: "none" }
};
const ALG_GROUPS = [
    ["HMAC (shared secret)", ["HS256", "HS384", "HS512"]],
    ["RSA — PKCS#1 v1.5", ["RS256", "RS384", "RS512"]],
    ["RSA — PSS", ["PS256", "PS384", "PS512"]],
    ["ECDSA", ["ES256", "ES384", "ES512"]],
    ["Unsecured", ["none"]]
];
const isHMAC = alg => ALGOS[alg] && ALGOS[alg].fam === "HMAC";
const isNone = alg => alg === "none";
const needsPrivate = alg => ALGOS[alg] && ["RSASSA-PKCS1-v1_5", "RSA-PSS", "ECDSA"].includes(ALGOS[alg].fam);

function fillAlgSelect(sel, withNone) {
    sel.innerHTML = "";
    ALG_GROUPS.forEach(([label, algs]) => {
        const group = algs.filter(a => withNone || a !== "none");
        if (!group.length) return;
        const og = document.createElement("optgroup");
        og.label = label;
        group.forEach(a => { const o = document.createElement("option"); o.value = a; o.textContent = a; og.appendChild(o); });
        sel.appendChild(og);
    });
}

// ===================================================================================
// Key material → CryptoKey
// ===================================================================================
function hmacSecretBytes(text, isB64) { return isB64 ? b64urlToBytes(text) : new TextEncoder().encode(text); }

function pemBody(pem) {
    const m = pem.match(/-----BEGIN [^-]+-----([\s\S]*?)-----END [^-]+-----/);
    return m ? m[1].replace(/\s+/g, "") : null;
}
function pemLabel(pem) {
    const m = pem.match(/-----BEGIN ([^-]+)-----/);
    return m ? m[1].trim() : "";
}

async function importHmacKey(alg, text, isB64, usage) {
    return subtle.importKey("raw", hmacSecretBytes(text, isB64), { name: "HMAC", hash: ALGOS[alg].hash }, false, [usage]);
}

// Import an RSA/EC key from PEM or JWK for sign (private) or verify (public).
async function importAsymKey(alg, keyText, usage) {
    const a = ALGOS[alg];
    const algParams = a.fam === "ECDSA"
        ? { name: "ECDSA", namedCurve: a.curve }
        : { name: a.fam, hash: a.hash };
    const txt = keyText.trim();
    if (txt.startsWith("{")) {
        const jwk = JSON.parse(txt);
        return subtle.importKey("jwk", jwk, algParams, false, [usage]);
    }
    const body = pemBody(txt);
    if (!body) throw new Error("Could not read the key. Paste a PEM block (-----BEGIN …-----) or a JWK JSON object.");
    const der = b64ToBytes(body);
    const label = pemLabel(txt).toUpperCase();
    // Private = PKCS#8 ("PRIVATE KEY"); public = SPKI ("PUBLIC KEY").
    let format;
    if (usage === "sign") {
        if (label.includes("RSA PRIVATE KEY")) throw new Error("This is a PKCS#1 key (“BEGIN RSA PRIVATE KEY”). Convert it to PKCS#8 first:  openssl pkcs8 -topk8 -nocrypt -in key.pem");
        format = "pkcs8";
    } else {
        if (label.includes("RSA PUBLIC KEY")) throw new Error("This is a PKCS#1 public key (“BEGIN RSA PUBLIC KEY”). Convert it to SPKI first.");
        if (label.includes("CERTIFICATE")) throw new Error("This looks like a certificate, not a public key. Extract the public key:  openssl x509 -pubkey -noout -in cert.pem");
        format = label.includes("PRIVATE") ? "pkcs8" : "spki";
    }
    return subtle.importKey(format, der.buffer.slice(der.byteOffset, der.byteOffset + der.byteLength), algParams, false, [usage]);
}

function signParams(alg) {
    const a = ALGOS[alg];
    if (a.fam === "HMAC") return { name: "HMAC" };
    if (a.fam === "RSASSA-PKCS1-v1_5") return { name: "RSASSA-PKCS1-v1_5" };
    if (a.fam === "RSA-PSS") return { name: "RSA-PSS", saltLength: a.saltLength };
    if (a.fam === "ECDSA") return { name: "ECDSA", hash: a.hash };
    throw new Error("Unsupported algorithm");
}

// ===================================================================================
// Core sign / verify
// ===================================================================================
async function signToken(alg, header, payloadStr, keyOpts) {
    const hdr = Object.assign({}, header, { alg });
    const signingInput = strToB64url(JSON.stringify(hdr)) + "." + strToB64url(payloadStr);
    if (isNone(alg)) return signingInput + ".";
    if (!subtle) throw new Error("This browser has no Web Crypto API, so signing isn't available.");
    let key;
    if (isHMAC(alg)) key = await importHmacKey(alg, keyOpts.secret, keyOpts.b64, "sign");
    else key = await importAsymKey(alg, keyOpts.key, "sign");
    const sig = await subtle.sign(signParams(alg), key, new TextEncoder().encode(signingInput));
    return signingInput + "." + bytesToB64url(new Uint8Array(sig));
}

async function verifyToken(alg, parts, keyOpts) {
    const signingInput = parts[0] + "." + parts[1];
    if (isNone(alg)) return { ok: parts[2] === "" || parts[2] === undefined, note: "alg is “none” — there is no signature to check. A secure server should reject this token." };
    if (!subtle) throw new Error("This browser has no Web Crypto API.");
    const sig = b64urlToBytes(parts[2] || "");
    let key;
    if (isHMAC(alg)) key = await importHmacKey(alg, keyOpts.secret, keyOpts.b64, "verify");
    else key = await importAsymKey(alg, keyOpts.key, "verify");
    const ok = await subtle.verify(signParams(alg), key, sig, new TextEncoder().encode(signingInput));
    return { ok };
}

// ===================================================================================
// Decode helpers
// ===================================================================================
function splitToken(tok) {
    const t = tok.trim().replace(/\s+/g, "");
    if (!t) return null;
    const parts = t.split(".");
    return parts;
}
function prettyJsonFromB64url(seg) {
    const raw = b64urlToStrStrict(seg);
    const obj = JSON.parse(raw);
    return { obj, pretty: JSON.stringify(obj, null, 2) };
}

const CLAIM_INFO = {
    iss: "Issuer — who created and signed the token.",
    sub: "Subject — who the token is about (often a user ID).",
    aud: "Audience — who the token is intended for.",
    exp: "Expiration time — reject at or after this time.",
    nbf: "Not before — reject before this time.",
    iat: "Issued at — when the token was created.",
    jti: "JWT ID — a unique identifier for this token.",
    alg: "Algorithm used to sign the token.",
    typ: "Token type (usually JWT).",
    kid: "Key ID — which key signed it.",
    cty: "Content type of the payload.",
    azp: "Authorized party — the client the token was issued to.",
    scope: "Scopes / permissions granted.",
    scp: "Scopes / permissions granted."
};
const TIME_CLAIMS = ["exp", "nbf", "iat", "auth_time"];

function fmtTime(sec) {
    if (typeof sec !== "number" || !isFinite(sec)) return null;
    const d = new Date(sec * 1000);
    if (isNaN(d.getTime())) return null;
    return d;
}
function relative(d) {
    const diff = d.getTime() - Date.now();
    const past = diff < 0;
    let s = Math.abs(diff) / 1000;
    const units = [["year", 31536000], ["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]];
    for (const [name, size] of units) {
        if (s >= size || name === "second") {
            const n = Math.floor(s / size);
            return `${n} ${name}${n === 1 ? "" : "s"} ${past ? "ago" : "from now"}`;
        }
    }
    return "";
}

// ===================================================================================
// Colored token rendering
// ===================================================================================
function renderColored(el, tok) {
    el.textContent = "";
    const parts = splitToken(tok);
    if (!parts) return;
    const cls = ["jwt-c-header", "jwt-c-payload", "jwt-c-sig"];
    parts.forEach((p, i) => {
        if (i > 0) { const dot = document.createElement("span"); dot.className = "jwt-c-dot"; dot.textContent = "."; el.appendChild(dot); }
        const span = document.createElement("span");
        span.className = cls[Math.min(i, 2)];
        span.textContent = p;
        el.appendChild(span);
    });
}

// ===================================================================================
// DECODE & VERIFY pane
// ===================================================================================
// Canonical HS256 sample; verifies with the secret "your-256-bit-secret".
const SAMPLE = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";

let decodedParts = null, decodedHeader = null;

function doDecode() {
    const tok = $("decInput").value;
    renderColored($("decColored"), tok);
    const err = $("decError");
    $("decHeader").textContent = "";
    $("decPayload").textContent = "";
    $("decClaimsCard").hidden = true;
    decodedParts = null; decodedHeader = null;
    if (!tok.trim()) { err.hidden = true; return; }
    const parts = splitToken(tok);
    if (parts.length < 2) {
        err.hidden = false; err.textContent = "A JWT has at least two dot-separated parts (header.payload). This doesn't.";
        return;
    }
    decodedParts = parts;
    let headerObj = null;
    try {
        const h = prettyJsonFromB64url(parts[0]);
        $("decHeader").textContent = h.pretty;
        headerObj = h.obj; decodedHeader = h.obj;
    } catch (e) {
        $("decHeader").textContent = "(could not decode header: " + e.message + ")";
    }
    try {
        const p = prettyJsonFromB64url(parts[1]);
        $("decPayload").textContent = p.pretty;
        renderClaims(p.obj);
    } catch (e) {
        $("decPayload").textContent = "(could not decode payload: " + e.message + ")";
    }
    err.hidden = true;
    // Auto-pick the algorithm in the verify box from the header.
    if (headerObj && headerObj.alg && ALGOS[headerObj.alg]) {
        $("verAlg").value = headerObj.alg;
        syncVerifyKeyUI();
    }
    $("verifyBadge").hidden = true;
    $("verResult").hidden = true;
}

function renderClaims(payload) {
    const host = $("decClaims");
    host.innerHTML = "";
    if (!payload || typeof payload !== "object") return;
    const rows = [];
    Object.keys(payload).forEach(k => {
        if (!CLAIM_INFO[k] && !TIME_CLAIMS.includes(k)) return;
        let valueHtml = "";
        if (TIME_CLAIMS.includes(k)) {
            const d = fmtTime(payload[k]);
            if (d) {
                let status = "";
                const now = Date.now();
                if (k === "exp") status = d.getTime() < now ? `<span class="jwt-tag err">expired</span>` : `<span class="jwt-tag ok">valid</span>`;
                if (k === "nbf") status = d.getTime() > now ? `<span class="jwt-tag err">not yet valid</span>` : `<span class="jwt-tag ok">active</span>`;
                valueHtml = `${d.toISOString()} <span class="jwt-rel">(${relative(d)})</span> ${status}`;
            } else valueHtml = esc(String(payload[k]));
        } else {
            valueHtml = esc(typeof payload[k] === "object" ? JSON.stringify(payload[k]) : String(payload[k]));
        }
        rows.push(`<div class="jwt-claim"><code class="jwt-claim-k">${esc(k)}</code><div class="jwt-claim-v">${valueHtml}<span class="jwt-claim-d">${esc(CLAIM_INFO[k] || "")}</span></div></div>`);
    });
    if (rows.length) { host.innerHTML = rows.join(""); $("decClaimsCard").hidden = false; }
}
function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

function syncVerifyKeyUI() {
    const alg = $("verAlg").value;
    const label = $("verKeyLabel");
    $("verSecretWrap").hidden = isNone(alg);
    $("verSecretB64Wrap").style.display = isHMAC(alg) ? "" : "none";
    if (isHMAC(alg)) { label.textContent = "Secret"; $("verKey").placeholder = "your-256-bit-secret"; }
    else { label.textContent = "Public key (PEM or JWK)"; $("verKey").placeholder = "-----BEGIN PUBLIC KEY-----\n…\n-----END PUBLIC KEY-----"; }
    $("verAlgNote").textContent = isNone(alg) ? "No key needed." : isHMAC(alg) ? "Same secret that signed it." : "The public half of the signing key.";
}

async function doVerify() {
    const badge = $("verifyBadge"), res = $("verResult");
    if (!decodedParts) { showVerify(false, "Decode a token first."); return; }
    const alg = $("verAlg").value;
    try {
        const r = await verifyToken(alg, decodedParts, { secret: $("verKey").value, b64: $("verSecretB64").checked, key: $("verKey").value });
        if (r.ok) showVerify(true, r.note || "Signature verified — the token is authentic for this key and algorithm.");
        else showVerify(false, r.note || "Signature is invalid for this key and algorithm.");
    } catch (e) {
        showVerify(false, "Could not verify: " + e.message);
    }
    function showVerify(ok, msg) {
        badge.hidden = false;
        badge.textContent = ok ? "✓ Valid" : "✗ Invalid";
        badge.className = "jwt-badge " + (ok ? "ok" : "err");
        res.hidden = false;
        res.textContent = msg;
        res.className = "jwt-verify-result " + (ok ? "ok" : "err");
    }
}

// ===================================================================================
// SIGN pane
// ===================================================================================
function defaultHeader(alg) { return JSON.stringify({ alg, typ: "JWT" }, null, 2); }
function defaultPayload() {
    return JSON.stringify({ sub: "1234567890", name: "John Doe", iat: Math.floor(Date.now() / 1000) }, null, 2);
}

function syncSignKeyUI() {
    const alg = $("signAlg").value;
    const label = $("signKeyLabel"), help = $("signKeyHelp");
    $("signKeyWrap").style.display = isNone(alg) ? "none" : "";
    $("signSecretB64Wrap").style.display = isHMAC(alg) ? "" : "none";
    $("signAlgNote").textContent = isNone(alg) ? "Unsecured token — empty signature." : isHMAC(alg) ? "Shared secret." : "Private key.";
    if (isHMAC(alg)) {
        label.textContent = "Secret";
        $("signKey").placeholder = "your-256-bit-secret";
        help.textContent = "Any text, or tick the box if it's base64url.";
    } else if (needsPrivate(alg)) {
        label.textContent = "Private key (PEM or JWK)";
        $("signKey").placeholder = "-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----";
        help.textContent = "PKCS#8 PEM (“BEGIN PRIVATE KEY”) or a private JWK. Generate one in the Keys tab.";
    }
    // Keep header.alg in sync with the dropdown.
    try {
        const h = JSON.parse($("signHeader").value);
        if (h.alg !== alg) { h.alg = alg; $("signHeader").value = JSON.stringify(h, null, 2); }
    } catch (_) { /* leave malformed header alone */ }
}

async function doSign() {
    const err = $("signError");
    err.hidden = true;
    const alg = $("signAlg").value;
    let header, payloadStr;
    try { header = JSON.parse($("signHeader").value); }
    catch (e) { err.hidden = false; err.textContent = "Header is not valid JSON: " + e.message; return; }
    const payloadRaw = $("signPayload").value.trim();
    try { JSON.parse(payloadRaw); payloadStr = JSON.stringify(JSON.parse(payloadRaw)); }
    catch (e) { err.hidden = false; err.textContent = "Payload is not valid JSON: " + e.message; return; }
    try {
        const tok = await signToken(alg, header, payloadStr, { secret: $("signKey").value, b64: $("signSecretB64").checked, key: $("signKey").value });
        renderColored($("signOut"), tok);
        $("signOut").dataset.token = tok;
    } catch (e) {
        err.hidden = false; err.textContent = "Could not sign: " + e.message;
    }
}

function addClaim(claim) {
    let obj;
    try { obj = JSON.parse($("signPayload").value || "{}"); } catch (_) { $("signJsonErr").hidden = false; $("signJsonErr").textContent = "Fix the JSON before adding a claim."; return; }
    $("signJsonErr").hidden = true;
    const now = Math.floor(Date.now() / 1000);
    const vals = { iat: now, exp: now + 3600, nbf: now, sub: "1234567890", iss: "https://example.com", aud: "my-api", jti: cryptoId() };
    obj[claim] = vals[claim];
    $("signPayload").value = JSON.stringify(obj, null, 2);
}
function cryptoId() {
    const b = new Uint8Array(16);
    (window.crypto || {}).getRandomValues ? crypto.getRandomValues(b) : b.forEach((_, i) => b[i] = Math.floor(Math.random() * 256));
    return Array.from(b).map(x => x.toString(16).padStart(2, "0")).join("");
}

// ===================================================================================
// KEYS pane
// ===================================================================================
function pemWrap(b64, label) {
    const lines = b64.match(/.{1,64}/g) || [""];
    return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----`;
}

async function doGenerate() {
    const err = $("genError"); err.hidden = true;
    if (!subtle) { err.hidden = false; err.textContent = "This browser has no Web Crypto API."; return; }
    const type = $("genType").value;
    $("genOutWrap").hidden = true; $("genSecretCard").hidden = true; $("genPairCards").hidden = true; $("genJwkCards").hidden = true;
    try {
        if (type.startsWith("hmac-")) {
            const bits = parseInt(type.split("-")[1], 10);
            const bytes = new Uint8Array(bits / 8);
            crypto.getRandomValues(bytes);
            $("genSecret").textContent = bytesToB64url(bytes);
            $("genSecretCard").hidden = false;
        } else if (type.startsWith("rsa-") || type.startsWith("ec-")) {
            let algParams, usages = ["sign", "verify"];
            if (type.startsWith("rsa-")) {
                const bits = parseInt(type.split("-")[1], 10);
                algParams = { name: "RSASSA-PKCS1-v1_5", modulusLength: bits, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
            } else {
                algParams = { name: "ECDSA", namedCurve: type.slice(3) };
            }
            const pair = await subtle.generateKey(algParams, true, usages);
            const priv = new Uint8Array(await subtle.exportKey("pkcs8", pair.privateKey));
            const pub = new Uint8Array(await subtle.exportKey("spki", pair.publicKey));
            $("genPriv").textContent = pemWrap(bytesToB64(priv), "PRIVATE KEY");
            $("genPub").textContent = pemWrap(bytesToB64(pub), "PUBLIC KEY");
            const jwkPriv = await subtle.exportKey("jwk", pair.privateKey);
            const jwkPub = await subtle.exportKey("jwk", pair.publicKey);
            $("genPrivJwk").textContent = JSON.stringify(jwkPriv, null, 2);
            $("genPubJwk").textContent = JSON.stringify(jwkPub, null, 2);
            $("genPairCards").hidden = false;
            $("genJwkCards").hidden = false;
        }
        $("genOutWrap").hidden = false;
    } catch (e) {
        err.hidden = false; err.textContent = "Could not generate: " + e.message;
    }
}

// ===================================================================================
// ATTACKS pane
// ===================================================================================
function atkDecode() {
    const parts = splitToken($("atkInput").value);
    const err = $("atkError"); err.hidden = true;
    if (!parts || parts.length < 2) { if ($("atkInput").value.trim()) { err.hidden = false; err.textContent = "Not a valid token."; } return null; }
    try {
        const payload = b64urlToStrStrict(parts[1]);
        $("atkPayload").value = JSON.stringify(JSON.parse(payload), null, 2);
    } catch (e) { err.hidden = false; err.textContent = "Could not decode the payload: " + e.message; }
    return parts;
}
function atkPayloadStr() {
    const raw = $("atkPayload").value.trim();
    JSON.parse(raw); // throws → caller handles
    return JSON.stringify(JSON.parse(raw));
}

function doNone() {
    const e = $("atkPayErr"); e.hidden = true;
    let payloadStr;
    try { payloadStr = atkPayloadStr(); } catch (err) { e.hidden = false; e.textContent = "Payload is not valid JSON: " + err.message; return; }
    const alg = $("noneVariant").value;
    const header = strToB64url(JSON.stringify({ alg, typ: "JWT" }));
    const tok = header + "." + strToB64url(payloadStr) + ".";
    renderColored($("noneOut"), tok);
    $("noneOut").dataset.token = tok; $("noneOut").hidden = false; $("noneCopy").hidden = false;
}

async function doConfusion() {
    const err = $("confError"); err.hidden = true;
    const payErr = $("atkPayErr"); payErr.hidden = true;
    let payloadStr;
    try { payloadStr = atkPayloadStr(); } catch (e2) { payErr.hidden = false; payErr.textContent = "Payload is not valid JSON: " + e2.message; return; }
    const pem = $("confKey").value;
    const body = pemBody(pem);
    if (!body) { err.hidden = false; err.textContent = "Paste the server's public key as a PEM block."; return; }
    try {
        const alg = $("confHash").value;
        // The secret is the raw bytes of the PEM text, as the server would read the key file.
        let keyText = pem.trim();
        if ($("confTrailingNL").checked) keyText += "\n";
        const secretBytes = new TextEncoder().encode(keyText);
        const key = await subtle.importKey("raw", secretBytes, { name: "HMAC", hash: ALGOS[alg].hash }, false, ["sign"]);
        const signingInput = strToB64url(JSON.stringify({ alg, typ: "JWT" })) + "." + strToB64url(payloadStr);
        const sig = await subtle.sign({ name: "HMAC" }, key, new TextEncoder().encode(signingInput));
        const tok = signingInput + "." + bytesToB64url(new Uint8Array(sig));
        renderColored($("confOut"), tok);
        $("confOut").dataset.token = tok; $("confOut").hidden = false; $("confCopy").hidden = false;
    } catch (e3) {
        err.hidden = false; err.textContent = "Could not forge: " + e3.message;
    }
}

async function doResign() {
    const err = $("resignError"); err.hidden = true;
    const payErr = $("atkPayErr"); payErr.hidden = true;
    let payloadStr;
    try { payloadStr = atkPayloadStr(); } catch (e) { payErr.hidden = false; payErr.textContent = "Payload is not valid JSON: " + e.message; return; }
    try {
        const alg = $("resignAlg").value;
        const tok = await signToken(alg, { typ: "JWT" }, payloadStr, { secret: $("resignKey").value, b64: $("resignB64").checked });
        renderColored($("resignOut"), tok);
        $("resignOut").dataset.token = tok; $("resignOut").hidden = false; $("resignCopy").hidden = false;
    } catch (e) {
        err.hidden = false; err.textContent = "Could not re-sign: " + e.message;
    }
}

// ===================================================================================
// Wiring
// ===================================================================================
function copyFrom(el, btn) {
    const text = (el.dataset && el.dataset.token) || el.textContent;
    navigator.clipboard.writeText(text).then(() => {
        const old = btn.textContent;
        btn.textContent = "Copied!"; btn.classList.add("copied");
        setTimeout(() => { btn.textContent = old; btn.classList.remove("copied"); }, 1400);
    });
}

function switchMode(mode) {
    document.querySelectorAll(".jwt-mode").forEach(b => b.classList.toggle("active", b.dataset.mode === mode));
    document.querySelectorAll(".jwt-pane").forEach(p => p.classList.toggle("active", p.id === "pane-" + mode));
}

function init() {
    // Mode tabs
    document.querySelectorAll(".jwt-mode").forEach(b => b.addEventListener("click", () => switchMode(b.dataset.mode)));

    // Copy buttons (event delegation)
    document.addEventListener("click", e => {
        const btn = e.target.closest("[data-copy]");
        if (btn) { const el = $(btn.dataset.copy); if (el) copyFrom(el, btn); }
    });

    // Decode
    fillAlgSelect($("verAlg"), true);
    $("decInput").addEventListener("input", doDecode);
    $("decSample").addEventListener("click", () => { $("decInput").value = SAMPLE; doDecode(); });
    $("decClear").addEventListener("click", () => { $("decInput").value = ""; doDecode(); });
    $("verAlg").addEventListener("change", syncVerifyKeyUI);
    $("verBtn").addEventListener("click", doVerify);
    syncVerifyKeyUI();

    // Sign
    fillAlgSelect($("signAlg"), true);
    $("signAlg").value = "HS256";
    $("signHeader").value = defaultHeader("HS256");
    $("signPayload").value = defaultPayload();
    $("signAlg").addEventListener("change", syncSignKeyUI);
    $("signBtn").addEventListener("click", doSign);
    $("signHdrReset").addEventListener("click", () => { $("signHeader").value = defaultHeader($("signAlg").value); });
    $("signPayload").addEventListener("input", () => {
        try { JSON.parse($("signPayload").value); $("signJsonErr").hidden = true; }
        catch (e) { $("signJsonErr").hidden = false; $("signJsonErr").textContent = "Invalid JSON: " + e.message; }
    });
    document.querySelectorAll(".jwt-chip[data-claim]").forEach(c => c.addEventListener("click", () => addClaim(c.dataset.claim)));
    $("signToDecode").addEventListener("click", () => {
        const tok = $("signOut").dataset.token;
        if (tok) { $("decInput").value = tok; doDecode(); switchMode("decode"); window.scrollTo({ top: 0, behavior: "smooth" }); }
    });
    syncSignKeyUI();

    // Keys
    $("genBtn").addEventListener("click", doGenerate);

    // Attacks
    $("atkInput").addEventListener("input", atkDecode);
    $("noneBtn").addEventListener("click", doNone);
    $("confBtn").addEventListener("click", doConfusion);
    $("resignBtn").addEventListener("click", doResign);

    if (!subtle) {
        const note = document.createElement("div");
        note.className = "jwt-note err";
        note.textContent = "Your browser doesn't expose the Web Crypto API (this usually needs HTTPS or localhost). Decoding works, but signing, verifying and key generation won't.";
        document.querySelector(".jwt-main").prepend(note);
    }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();

// Exposed for tests.
window.JWT = { bytesToB64url, b64urlToBytes, strToB64url, b64urlToStr, signToken, verifyToken, splitToken, ALGOS };

})();
