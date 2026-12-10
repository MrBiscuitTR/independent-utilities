/* cvss-calculator.js — CVSS v4.0 / v3.1 / v3.0 / v2.0 calculator.
 * Pure JS, no external requests.
 *   v4.0 scores through the bundled official reference implementation (cvss40.js).
 *   v3.1, v3.0 and v2.0 use the equations from the FIRST specification documents:
 *     https://www.first.org/cvss/v3.1/specification-document  (section 7)
 *     https://www.first.org/cvss/v3.0/specification-document  (section 8)
 *     https://www.first.org/cvss/v2/guide                     (section 3.2)
 * The vector string is mirrored into the URL hash so a link reproduces the score.
 */
(function () {
"use strict";

const $ = id => document.getElementById(id);

// ── Metric definitions ────────────────────────────────────────────────────────
// Each value: [code, label, plain-language description]. The first value of an
// optional (non-base) metric is its "Not Defined" value and is left out of the
// vector string.

const CIA3 = (what, high, low) => [
    ["N", "None", `No loss of ${what}.`],
    ["L", "Low", low],
    ["H", "High", high]
];

const REQ = (x, what) => [
    ["X", "Not Defined", x],
    ["H", "High", `Losing ${what} would likely have a catastrophic effect on the organization or the people it serves.`],
    ["M", "Medium", `Losing ${what} would likely have a serious effect.`],
    ["L", "Low", `Losing ${what} would likely have only a limited effect.`]
];

const MOD_NOTE = "Overrides the base value for your specific environment. “Not Defined” keeps the base value.";

function modified(metric, extra) {
    return {
        k: "M" + metric.k,
        name: "Modified " + metric.name,
        desc: MOD_NOTE + (extra || ""),
        vals: [["X", "Not Defined", "Use the base metric value."]].concat(metric.vals),
        optional: true
    };
}

// ── v3.x ──
const V3_BASE = [
    { k: "AV", name: "Attack Vector", sec: "Exploitability",
      desc: "How “remote” the attacker can be. The more remote, the more attackers can reach it and the higher the score.",
      vals: [
        ["N", "Network", "Exploitable remotely over the network, up to and including the internet."],
        ["A", "Adjacent", "The attacker must be on the same shared network: same Wi-Fi / LAN segment, Bluetooth range, local subnet or VPN."],
        ["L", "Local", "The attacker needs local access (a shell, a logged-in session, SSH) or must trick a user into opening something locally."],
        ["P", "Physical", "The attacker must physically touch or manipulate the device."]
      ] },
    { k: "AC", name: "Attack Complexity", sec: "Exploitability",
      desc: "Conditions outside the attacker’s control that must exist for the attack to succeed.",
      vals: [
        ["L", "Low", "No special conditions — the attack works reliably, every time."],
        ["H", "High", "Success depends on things the attacker can’t control: winning a race condition, gathering target-specific secrets, or getting into a man-in-the-middle position."]
      ] },
    { k: "PR", name: "Privileges Required", sec: "Exploitability",
      desc: "The privileges the attacker must already have before exploiting the vulnerability.",
      vals: [
        ["N", "None", "No login, account or prior access needed."],
        ["L", "Low", "Basic user privileges, such as an ordinary user account."],
        ["H", "High", "Administrative or otherwise significant privileges over the vulnerable component."]
      ] },
    { k: "UI", name: "User Interaction", sec: "Exploitability",
      desc: "Whether a person other than the attacker has to do something for the attack to work.",
      vals: [
        ["N", "None", "No user action needed — the attacker can do it alone."],
        ["R", "Required", "A user must take an action first, such as clicking a link, opening a file or installing something."]
      ] },
    { k: "S", name: "Scope", sec: "Exploitability",
      desc: "Whether a successful attack can affect components beyond the vulnerable one (beyond its “security authority”).",
      vals: [
        ["U", "Unchanged", "Only the vulnerable component (and things it manages) can be affected."],
        ["C", "Changed", "The impact crosses a security boundary — for example escaping a sandbox, a VM, a container or the browser into the host or other systems."]
      ] },
    { k: "C", name: "Confidentiality", sec: "Impact",
      desc: "Impact on the confidentiality of information: what the attacker can read.",
      vals: CIA3("confidentiality",
        "Total loss — the attacker can read everything, or gets critical secrets such as admin passwords or private keys.",
        "Some information is disclosed, but the attacker can’t choose what, or the amount/kind isn’t serious.") },
    { k: "I", name: "Integrity", sec: "Impact",
      desc: "Impact on integrity: what the attacker can modify or forge.",
      vals: CIA3("integrity",
        "Total loss — the attacker can modify any data, or can make a modification with serious consequences.",
        "Some data can be modified, but the attacker can’t control the result or the effect is limited.") },
    { k: "A", name: "Availability", sec: "Impact",
      desc: "Impact on availability: whether the attacker can slow down or take down the component.",
      vals: CIA3("availability",
        "Total loss — the attacker can fully deny access (crash it, exhaust it), either while attacking or persistently.",
        "Reduced performance or intermittent interruptions; the service is not fully denied.") }
];

const V3_TEMPORAL = [
    { k: "E", name: "Exploit Code Maturity", optional: true,
      desc: "How mature and available exploit techniques or code are right now.",
      vals: [
        ["X", "Not Defined", "No information — scored the same as High."],
        ["H", "High", "A functional, autonomous exploit exists or no exploit is needed; details are widely available."],
        ["F", "Functional", "Working exploit code is available and works in most situations."],
        ["P", "Proof-of-Concept", "Proof-of-concept code exists but isn’t practical against most systems."],
        ["U", "Unproven", "No exploit code is available, or an exploit is only theoretical."]
      ] },
    { k: "RL", name: "Remediation Level", optional: true,
      desc: "How available a fix is. Official, permanent fixes lower the score.",
      vals: [
        ["X", "Not Defined", "No information — no effect on the score."],
        ["U", "Unavailable", "No solution exists, or it can’t be applied."],
        ["W", "Workaround", "An unofficial, non-vendor workaround exists."],
        ["T", "Temporary Fix", "An official but temporary fix exists: hotfix, tool or vendor workaround."],
        ["O", "Official Fix", "A complete vendor solution (patch or upgrade) is available."]
      ] },
    { k: "RC", name: "Report Confidence", optional: true,
      desc: "How confident we are that the vulnerability exists and the technical details are right.",
      vals: [
        ["X", "Not Defined", "No information — no effect on the score."],
        ["U", "Unknown", "Reports say there is an impact, but the cause is unknown or reports conflict."],
        ["R", "Reasonable", "Significant details are published, but the root cause isn’t fully confirmed."],
        ["C", "Confirmed", "Detailed reports exist, the issue has been reproduced, or the vendor has confirmed it."]
      ] }
];

const V3_ENV = [
    { k: "CR", name: "Confidentiality Requirement", optional: true, sec: "Security requirements",
      desc: "How important confidentiality of the affected asset is to you. Raises or lowers the weight of the Confidentiality impact.",
      vals: REQ("Treated as Medium (no adjustment).", "confidentiality") },
    { k: "IR", name: "Integrity Requirement", optional: true, sec: "Security requirements",
      desc: "How important integrity of the affected asset is to you.",
      vals: REQ("Treated as Medium (no adjustment).", "integrity") },
    { k: "AR", name: "Availability Requirement", optional: true, sec: "Security requirements",
      desc: "How important availability of the affected asset is to you.",
      vals: REQ("Treated as Medium (no adjustment).", "availability") },
    ...V3_BASE.map(m => Object.assign(modified(m), { sec: "Modified base metrics" }))
];

// ── v2.0 ──
const V2_CIA = (what, partial, complete) => [
    ["N", "None", `No impact on ${what}.`],
    ["P", "Partial", partial],
    ["C", "Complete", complete]
];

const V2_BASE = [
    { k: "AV", name: "Access Vector", sec: "Exploitability",
      desc: "How the vulnerability is reached.",
      vals: [
        ["L", "Local", "Requires physical access or a local (shell) account."],
        ["A", "Adjacent Network", "Requires access to the same broadcast or collision domain (local subnet, Bluetooth, …)."],
        ["N", "Network", "Exploitable remotely over the network (“remotely exploitable”)."]
      ] },
    { k: "AC", name: "Access Complexity", sec: "Exploitability",
      desc: "How hard the attack is once the attacker has access.",
      vals: [
        ["H", "High", "Specialized conditions: a race condition with a narrow window, elevated privileges first, or social engineering that knowledgeable users would notice."],
        ["M", "Medium", "Somewhat specialized: only some systems or users are affected, some information must be gathered first, or a non-default config is needed."],
        ["L", "Low", "No specialized conditions — the attack can be performed at will."]
      ] },
    { k: "Au", name: "Authentication", sec: "Exploitability",
      desc: "How many times the attacker must authenticate to exploit it.",
      vals: [
        ["M", "Multiple", "Must authenticate two or more times, even with the same credentials."],
        ["S", "Single", "One login (e.g. command line or web session) is required."],
        ["N", "None", "No authentication needed."]
      ] },
    { k: "C", name: "Confidentiality Impact", sec: "Impact",
      desc: "Impact on confidentiality of information.",
      vals: V2_CIA("confidentiality", "Considerable disclosure, but the attacker can’t control what or the scope is limited.", "Total disclosure — all system data can be read.") },
    { k: "I", name: "Integrity Impact", sec: "Impact",
      desc: "Impact on integrity of the system.",
      vals: V2_CIA("integrity", "Some files or data can be modified, but scope is limited.", "Total compromise — the attacker can modify any file on the system.") },
    { k: "A", name: "Availability Impact", sec: "Impact",
      desc: "Impact on availability of the system.",
      vals: V2_CIA("availability", "Reduced performance or interruptions.", "Total shutdown of the affected resource.") }
];

const V2_TEMPORAL = [
    { k: "E", name: "Exploitability", optional: true,
      desc: "The current state of exploit techniques or code.",
      vals: [
        ["ND", "Not Defined", "No effect on the score."],
        ["U", "Unproven", "No exploit code available, or exploitation is theoretical."],
        ["POC", "Proof-of-Concept", "Proof-of-concept code exists but needs skilled modification to work."],
        ["F", "Functional", "Functional exploit code is available and works in most situations."],
        ["H", "High", "Exploitable by functional, mobile autonomous code, or no exploit is required."]
      ] },
    { k: "RL", name: "Remediation Level", optional: true,
      desc: "How available a fix is.",
      vals: [
        ["ND", "Not Defined", "No effect on the score."],
        ["OF", "Official Fix", "A complete vendor patch or upgrade is available."],
        ["TF", "Temporary Fix", "An official but temporary fix exists."],
        ["W", "Workaround", "An unofficial, non-vendor workaround exists."],
        ["U", "Unavailable", "No solution exists, or it can’t be applied."]
      ] },
    { k: "RC", name: "Report Confidence", optional: true,
      desc: "Confidence in the existence of the vulnerability and the credibility of its details.",
      vals: [
        ["ND", "Not Defined", "No effect on the score."],
        ["UC", "Unconfirmed", "A single unconfirmed source or several conflicting reports."],
        ["UR", "Uncorroborated", "Multiple non-official sources, possibly with some inconsistency."],
        ["C", "Confirmed", "Acknowledged by the vendor or author, or proven by a functional exploit."]
      ] }
];

const V2_REQ = what => [
    ["ND", "Not Defined", "Treated as Medium (no adjustment)."],
    ["L", "Low", `Losing ${what} would have only a limited effect.`],
    ["M", "Medium", `Losing ${what} would have a serious effect.`],
    ["H", "High", `Losing ${what} would have a catastrophic effect.`]
];

const V2_ENV = [
    { k: "CDP", name: "Collateral Damage Potential", optional: true,
      desc: "Potential for loss of life, physical assets, productivity or revenue if exploited.",
      vals: [
        ["ND", "Not Defined", "Treated as None (no effect)."],
        ["N", "None", "No potential for loss."],
        ["L", "Low", "Light physical/property damage, or slight loss of revenue or productivity."],
        ["LM", "Low-Medium", "Moderate physical/property damage, or moderate loss of revenue or productivity."],
        ["MH", "Medium-High", "Significant damage or loss."],
        ["H", "High", "Catastrophic damage or loss."]
      ] },
    { k: "TD", name: "Target Distribution", optional: true,
      desc: "How much of your environment is vulnerable.",
      vals: [
        ["ND", "Not Defined", "Treated as High (no reduction)."],
        ["N", "None", "No target systems exist, or only in lab settings."],
        ["L", "Low", "1–25% of the environment is at risk."],
        ["M", "Medium", "26–75% of the environment is at risk."],
        ["H", "High", "76–100% of the environment is at risk."]
      ] },
    { k: "CR", name: "Confidentiality Requirement", optional: true, desc: "Importance of confidentiality for the affected asset.", vals: V2_REQ("confidentiality") },
    { k: "IR", name: "Integrity Requirement", optional: true, desc: "Importance of integrity for the affected asset.", vals: V2_REQ("integrity") },
    { k: "AR", name: "Availability Requirement", optional: true, desc: "Importance of availability for the affected asset.", vals: V2_REQ("availability") }
];

// ── v4.0 ──
const V4_IMPACT = (sys, what, high, low) => ({
    vals: [
        ["H", "High", high],
        ["L", "Low", low],
        ["N", "None", `No ${what} impact on the ${sys}.`]
    ]
});

const V4_BASE = [
    { k: "AV", name: "Attack Vector", sec: "Exploitability",
      desc: "How “remote” the attacker can be.",
      vals: [
        ["N", "Network", "Exploitable remotely over the network, up to and including the internet."],
        ["A", "Adjacent", "Requires a shared proximity: same physical or logical network (Bluetooth, local subnet, Wi-Fi) or a secure administrative domain such as a VPN."],
        ["L", "Local", "Not network-bound: needs local access (keyboard, console, SSH) or a user to open something locally."],
        ["P", "Physical", "The attacker must physically touch or manipulate the device."]
      ] },
    { k: "AC", name: "Attack Complexity", sec: "Exploitability",
      desc: "Measurable actions the attacker must take to defeat or evade existing built-in security defenses.",
      vals: [
        ["L", "Low", "No target-specific evasion of security mechanisms is needed."],
        ["H", "High", "Success requires evading or circumventing active defenses (ASLR, DEP) or obtaining target-specific secrets such as keys."]
      ] },
    { k: "AT", name: "Attack Requirements", sec: "Exploitability",
      desc: "Deployment and execution conditions of the vulnerable system that enable the attack (but are not security mechanisms).",
      vals: [
        ["N", "None", "Works regardless of how the system is deployed or what state it is in."],
        ["P", "Present", "Depends on specific conditions: winning a race condition, a man-in-the-middle position, or a particular configuration."]
      ] },
    { k: "PR", name: "Privileges Required", sec: "Exploitability",
      desc: "The privileges the attacker must already have.",
      vals: [
        ["N", "None", "No login, account or prior access needed."],
        ["L", "Low", "Basic user privileges, such as an ordinary user account."],
        ["H", "High", "Administrative or otherwise significant privileges."]
      ] },
    { k: "UI", name: "User Interaction", sec: "Exploitability",
      desc: "Whether a human user, other than the attacker, must participate.",
      vals: [
        ["N", "None", "No user interaction needed."],
        ["P", "Passive", "Limited, involuntary interaction — e.g. visiting a malicious page or viewing a crafted message."],
        ["A", "Active", "The user must take specific conscious actions — importing a file, running code, dismissing warnings."]
      ] },
    { k: "VC", name: "Confidentiality (vulnerable system)", sec: "Vulnerable system impact",
      desc: "Confidentiality impact on the vulnerable system itself.",
      ...V4_IMPACT("vulnerable system", "confidentiality", "Total loss — all data readable, or critical secrets such as admin passwords obtained.", "Some data disclosed, without control over what, or limited in seriousness.") },
    { k: "VI", name: "Integrity (vulnerable system)", sec: "Vulnerable system impact",
      desc: "Integrity impact on the vulnerable system itself.",
      ...V4_IMPACT("vulnerable system", "integrity", "Total loss — any data can be modified, or a modification has serious consequences.", "Some data can be modified, without control over the result, or with limited effect.") },
    { k: "VA", name: "Availability (vulnerable system)", sec: "Vulnerable system impact",
      desc: "Availability impact on the vulnerable system itself.",
      ...V4_IMPACT("vulnerable system", "availability", "Total loss — the system can be fully denied, during the attack or persistently.", "Reduced performance or intermittent interruptions.") },
    { k: "SC", name: "Confidentiality (subsequent systems)", sec: "Subsequent system impact",
      desc: "Confidentiality impact on other systems beyond the vulnerable one (what used to be “Scope: Changed” in v3).",
      ...V4_IMPACT("subsequent systems", "confidentiality", "Total loss of confidentiality on downstream systems.", "Some data on downstream systems disclosed.") },
    { k: "SI", name: "Integrity (subsequent systems)", sec: "Subsequent system impact",
      desc: "Integrity impact on other systems beyond the vulnerable one.",
      ...V4_IMPACT("subsequent systems", "integrity", "Total loss of integrity on downstream systems.", "Some data on downstream systems can be modified.") },
    { k: "SA", name: "Availability (subsequent systems)", sec: "Subsequent system impact",
      desc: "Availability impact on other systems beyond the vulnerable one.",
      ...V4_IMPACT("subsequent systems", "availability", "Downstream systems can be fully denied.", "Downstream systems suffer reduced performance or interruptions.") }
];

const SAFETY = ["S", "Safety", "Exploitation could cause injury to people (as defined by IEC 61508). Only used for safety-relevant systems."];

const V4_THREAT = [
    { k: "E", name: "Exploit Maturity", optional: true,
      desc: "How likely the vulnerability is to be attacked, based on exploit techniques, code availability and active exploitation.",
      vals: [
        ["X", "Not Defined", "No information — scored as Attacked (the worst case)."],
        ["A", "Attacked", "Attacks have been reported, or simplified exploit tools are publicly available."],
        ["P", "POC", "Proof-of-concept code is public, but no attacks are known and no easy tooling exists."],
        ["U", "Unreported", "No public proof-of-concept and no known exploitation."]
      ] }
];

const V4_ENV = [
    { k: "CR", name: "Confidentiality Requirement", optional: true, sec: "Security requirements",
      desc: "How important confidentiality of the affected system is to you.", vals: REQ("Treated as High (the worst case).", "confidentiality") },
    { k: "IR", name: "Integrity Requirement", optional: true, sec: "Security requirements",
      desc: "How important integrity of the affected system is to you.", vals: REQ("Treated as High (the worst case).", "integrity") },
    { k: "AR", name: "Availability Requirement", optional: true, sec: "Security requirements",
      desc: "How important availability of the affected system is to you.", vals: REQ("Treated as High (the worst case).", "availability") },
    ...V4_BASE.map(m => {
        const mm = Object.assign(modified(m), { sec: "Modified base metrics" });
        if (m.k === "SI" || m.k === "SA") mm.vals = mm.vals.slice(0, 1).concat([SAFETY], mm.vals.slice(1));
        return mm;
    })
];

const V4_SUPP = [
    { k: "S", name: "Safety", optional: true,
      desc: "Whether exploitation could lead to physical harm to people. Informational — does not change the score.",
      vals: [["X", "Not Defined", "No information."], ["N", "Negligible", "Consequences meet the IEC 61508 “negligible” category — minor injuries at worst."], ["P", "Present", "Consequences meet IEC 61508 marginal, critical or catastrophic categories."]] },
    { k: "AU", name: "Automatable", optional: true,
      desc: "Can an attacker automate exploitation across many targets? Informational.",
      vals: [["X", "Not Defined", "No information."], ["N", "No", "At least one of reconnaissance, weaponization, delivery and exploitation can’t be reliably automated."], ["Y", "Yes", "All four kill-chain steps can be automated — potentially “wormable”."]] },
    { k: "R", name: "Recovery", optional: true,
      desc: "How well the system recovers in terms of performance and availability after an attack. Informational.",
      vals: [["X", "Not Defined", "No information."], ["A", "Automatic", "The system recovers by itself after the attack."], ["U", "User", "A person must intervene to recover the service."], ["I", "Irrecoverable", "The service can’t be recovered by the user, e.g. destroyed hardware."]] },
    { k: "V", name: "Value Density", optional: true,
      desc: "Resources an attacker gains control of with a single exploitation. Informational.",
      vals: [["X", "Not Defined", "No information."], ["D", "Diffuse", "Limited resources per exploit — e.g. a single user’s email client."], ["C", "Concentrated", "Rich in resources — e.g. a central email server or database."]] },
    { k: "RE", name: "Vulnerability Response Effort", optional: true,
      desc: "How hard it is for consumers to respond to (patch or mitigate) the vulnerability. Informational.",
      vals: [["X", "Not Defined", "No information."], ["L", "Low", "Minimal effort, little or no impact — e.g. documentation or a config change."], ["M", "Moderate", "Some effort and some service impact — e.g. a simple remote update."], ["H", "High", "Significant effort, possibly a hard-to-schedule outage — e.g. replacing hardware or a BIOS update."]] },
    { k: "U", name: "Provider Urgency", optional: true,
      desc: "The supplier’s own assessment of urgency. Informational.",
      vals: [["X", "Not Defined", "No information."], ["Clear", "Clear", "Informational only, or very low degree of impact."], ["Green", "Green", "Reduced urgency."], ["Amber", "Amber", "Moderate urgency."], ["Red", "Red", "Highest urgency."]] }
];

// ── Scoring: v3.x ─────────────────────────────────────────────────────────────
const W3 = {
    AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
    AC: { L: 0.77, H: 0.44 },
    PR_U: { N: 0.85, L: 0.62, H: 0.27 },
    PR_C: { N: 0.85, L: 0.68, H: 0.5 },
    UI: { N: 0.85, R: 0.62 },
    CIA: { H: 0.56, L: 0.22, N: 0 },
    E: { X: 1, H: 1, F: 0.97, P: 0.94, U: 0.91 },
    RL: { X: 1, U: 1, W: 0.97, T: 0.96, O: 0.95 },
    RC: { X: 1, C: 1, R: 0.96, U: 0.92 },
    REQ: { X: 1, H: 1.5, M: 1, L: 0.5 }
};

// v3.1 Roundup (spec Appendix A): integer arithmetic to avoid float artefacts.
function roundup31(x) {
    const i = Math.round(x * 100000);
    return i % 10000 === 0 ? i / 100000 : (Math.floor(i / 10000) + 1) / 10;
}
// v3.0 Roundup: smallest number, to one decimal, that is >= input.
const roundup30 = x => Math.ceil(x * 10) / 10;

function scoreV3(m, is31) {
    const ru = is31 ? roundup31 : roundup30;
    const eff = k => (m["M" + k] && m["M" + k] !== "X") ? m["M" + k] : m[k];

    // Base
    const changed = m.S === "C";
    const iss = 1 - (1 - W3.CIA[m.C]) * (1 - W3.CIA[m.I]) * (1 - W3.CIA[m.A]);
    const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15) : 6.42 * iss;
    const expl = 8.22 * W3.AV[m.AV] * W3.AC[m.AC] * (changed ? W3.PR_C : W3.PR_U)[m.PR] * W3.UI[m.UI];
    const base = impact <= 0 ? 0 : ru(Math.min((changed ? 1.08 : 1) * (impact + expl), 10));

    // Temporal
    const tmul = W3.E[m.E] * W3.RL[m.RL] * W3.RC[m.RC];
    const temporal = ru(base * tmul);

    // Environmental
    const mChanged = eff("S") === "C";
    const miss = Math.min(1 - (1 - W3.REQ[m.CR] * W3.CIA[eff("C")]) *
                              (1 - W3.REQ[m.IR] * W3.CIA[eff("I")]) *
                              (1 - W3.REQ[m.AR] * W3.CIA[eff("A")]), 0.915);
    const mImpact = mChanged
        ? 7.52 * (miss - 0.029) - 3.25 * Math.pow(is31 ? miss * 0.9731 - 0.02 : miss - 0.02, is31 ? 13 : 15)
        : 6.42 * miss;
    const mExpl = 8.22 * W3.AV[eff("AV")] * W3.AC[eff("AC")] * (mChanged ? W3.PR_C : W3.PR_U)[eff("PR")] * W3.UI[eff("UI")];
    const env = mImpact <= 0 ? 0 : ru(ru(Math.min((mChanged ? 1.08 : 1) * (mImpact + mExpl), 10)) * tmul);

    return {
        scores: [
            { label: "Base", value: base, main: true },
            { label: "Impact subscore", value: impact <= 0 ? 0 : round1(impact), sub: true },
            { label: "Exploitability subscore", value: round1(expl), sub: true },
            { label: "Temporal", value: temporal },
            { label: "Environmental", value: env },
            { label: "Modified impact subscore", value: mImpact <= 0 ? 0 : round1(mImpact), sub: true }
        ],
        overall: anySet(m, V3_ENV) ? env : anySet(m, V3_TEMPORAL) ? temporal : base,
        overallLabel: anySet(m, V3_ENV) ? "Environmental" : anySet(m, V3_TEMPORAL) ? "Temporal" : "Base"
    };
}

// ── Scoring: v2.0 ─────────────────────────────────────────────────────────────
const W2 = {
    AV: { L: 0.395, A: 0.646, N: 1.0 },
    AC: { H: 0.35, M: 0.61, L: 0.71 },
    Au: { M: 0.45, S: 0.56, N: 0.704 },
    CIA: { N: 0, P: 0.275, C: 0.66 },
    E: { ND: 1, U: 0.85, POC: 0.9, F: 0.95, H: 1 },
    RL: { ND: 1, OF: 0.87, TF: 0.9, W: 0.95, U: 1 },
    RC: { ND: 1, UC: 0.9, UR: 0.95, C: 1 },
    CDP: { ND: 0, N: 0, L: 0.1, LM: 0.3, MH: 0.4, H: 0.5 },
    TD: { ND: 1, N: 0, L: 0.25, M: 0.75, H: 1 },
    REQ: { ND: 1, L: 0.5, M: 1, H: 1.51 }
};

function round1(x) { return Math.round((x + 1e-9) * 10) / 10; }

function scoreV2(m) {
    const expl = 20 * W2.AV[m.AV] * W2.AC[m.AC] * W2.Au[m.Au];
    const baseFrom = impact => round1(((0.6 * impact) + (0.4 * expl) - 1.5) * (impact === 0 ? 0 : 1.176));
    const impact = 10.41 * (1 - (1 - W2.CIA[m.C]) * (1 - W2.CIA[m.I]) * (1 - W2.CIA[m.A]));
    const base = baseFrom(impact);
    const tmul = W2.E[m.E] * W2.RL[m.RL] * W2.RC[m.RC];
    const temporal = round1(base * tmul);
    const adjImpact = Math.min(10, 10.41 * (1 - (1 - W2.CIA[m.C] * W2.REQ[m.CR]) *
                                                (1 - W2.CIA[m.I] * W2.REQ[m.IR]) *
                                                (1 - W2.CIA[m.A] * W2.REQ[m.AR])));
    const adjTemporal = round1(baseFrom(adjImpact) * tmul);
    const env = round1((adjTemporal + (10 - adjTemporal) * W2.CDP[m.CDP]) * W2.TD[m.TD]);
    return {
        scores: [
            { label: "Base", value: base, main: true },
            { label: "Impact subscore", value: round1(impact), sub: true },
            { label: "Exploitability subscore", value: round1(expl), sub: true },
            { label: "Temporal", value: temporal },
            { label: "Environmental", value: env },
            { label: "Adjusted impact", value: round1(adjImpact), sub: true }
        ],
        overall: anySet(m, V2_ENV) ? env : anySet(m, V2_TEMPORAL) ? temporal : base,
        overallLabel: anySet(m, V2_ENV) ? "Environmental" : anySet(m, V2_TEMPORAL) ? "Temporal" : "Base"
    };
}

// ── Scoring: v4.0 (official reference implementation) ─────────────────────────
function scoreV4(m) {
    const vec = new window.Vector();
    Object.keys(vec.metrics).forEach(k => { if (m[k] !== undefined) vec.metrics[k] = m[k]; });
    const c = new window.CVSS40(vec);
    const breakdown = vec.severityBreakdown;
    return {
        scores: [
            { label: vec.nomenclature, value: c.score, main: true },
        ],
        overall: c.score,
        overallLabel: vec.nomenclature,
        extra: [
            ["Nomenclature", vec.nomenclature + " — " + ({ "CVSS-B": "Base only", "CVSS-BT": "Base + Threat", "CVSS-BE": "Base + Environmental", "CVSS-BTE": "Base + Threat + Environmental" })[vec.nomenclature]],
            ["MacroVector", vec.equivalentClasses],
            ...Object.entries(breakdown).map(([k, v]) => [k, v])
        ]
    };
}

function anySet(m, metrics) {
    return metrics.some(d => m[d.k] !== d.vals[0][0]);
}

// ── Versions ──────────────────────────────────────────────────────────────────
const VERSIONS = {
    "4.0": {
        prefix: "CVSS:4.0",
        groups: [
            { id: "base", title: "Base Metrics", open: true, metrics: V4_BASE,
              intro: "The intrinsic qualities of the vulnerability that don’t change over time or between environments. Every one of these is required." },
            { id: "threat", title: "Threat Metrics", metrics: V4_THREAT,
              intro: "Characteristics that change over time — currently only whether the vulnerability is being exploited." },
            { id: "env", title: "Environmental (Modified Base) Metrics", metrics: V4_ENV,
              intro: "Tailor the score to your own environment: how important the affected system is, and how your deployment changes the base metrics." },
            { id: "supp", title: "Supplemental Metrics", metrics: V4_SUPP,
              intro: "Extra context for consumers. These are included in the vector but never change the numeric score." }
        ],
        score: scoreV4,
        severity: [[0, "None"], [0.1, "Low"], [4, "Medium"], [7, "High"], [9, "Critical"]]
    },
    "3.1": {
        prefix: "CVSS:3.1",
        groups: [
            { id: "base", title: "Base Score Metrics", open: true, metrics: V3_BASE,
              intro: "The intrinsic qualities of the vulnerability that don’t change over time or between environments. Every one of these is required." },
            { id: "temporal", title: "Temporal Score Metrics", metrics: V3_TEMPORAL,
              intro: "Characteristics that change over time: exploit availability, fixes and confidence in the report." },
            { id: "env", title: "Environmental Score Metrics", metrics: V3_ENV,
              intro: "Tailor the score to your organization: how important the asset is, and how your setup changes the base metrics." }
        ],
        score: m => scoreV3(m, true),
        severity: [[0, "None"], [0.1, "Low"], [4, "Medium"], [7, "High"], [9, "Critical"]]
    },
    "3.0": {
        prefix: "CVSS:3.0",
        groups: null,   // same metrics as 3.1, filled in below
        score: m => scoreV3(m, false),
        severity: [[0, "None"], [0.1, "Low"], [4, "Medium"], [7, "High"], [9, "Critical"]]
    },
    "2.0": {
        prefix: "",     // v2 vectors traditionally have no prefix
        groups: [
            { id: "base", title: "Base Score Metrics", open: true, metrics: V2_BASE,
              intro: "The intrinsic qualities of the vulnerability. Every one of these is required." },
            { id: "temporal", title: "Temporal Score Metrics", metrics: V2_TEMPORAL,
              intro: "Characteristics that change over time." },
            { id: "env", title: "Environmental Score Metrics", metrics: V2_ENV,
              intro: "Characteristics specific to your environment." }
        ],
        score: scoreV2,
        // NVD's v2 ratings — v2 itself defined no qualitative scale.
        severity: [[0, "Low"], [4, "Medium"], [7, "High"]]
    }
};
VERSIONS["3.0"].groups = VERSIONS["3.1"].groups;

const allMetrics = ver => VERSIONS[ver].groups.flatMap(g => g.metrics);

function defaults(ver) {
    const m = {};
    allMetrics(ver).forEach(d => {
        // Base impact metrics default to None so a fresh form scores 0.0
        // instead of pretending to describe a real vulnerability.
        const none = !d.optional && d.vals.find(v => v[0] === "N" && /impact|confidential|integrity|availability/i.test(d.name));
        m[d.k] = none ? "N" : d.vals[0][0];
    });
    return m;
}

// ── Vector string <-> metrics ─────────────────────────────────────────────────
function toVector(ver, m) {
    const parts = [];
    allMetrics(ver).forEach(d => {
        if (d.optional && m[d.k] === d.vals[0][0]) return;
        parts.push(`${d.k}:${m[d.k]}`);
    });
    const v = parts.join("/");
    return VERSIONS[ver].prefix ? VERSIONS[ver].prefix + "/" + v : v;
}

// Lenient parser: any metric order, optional "(…)" around v2 vectors,
// "CVSS:2.0/" accepted. Returns { ver, metrics } or { error }.
function parseVector(input) {
    let s = input.trim().replace(/^#/, "").replace(/^\((.*)\)$/, "$1").trim();
    if (!s) return { error: "Paste a vector string first." };
    let ver = null;
    const pm = s.match(/^CVSS:(\d\.\d)\//i);
    if (pm) {
        ver = pm[1];
        if (!VERSIONS[ver]) return { error: `CVSS version ${ver} is not supported (use 2.0, 3.0, 3.1 or 4.0).` };
        s = s.slice(pm[0].length);
    } else if (/(^|\/)Au:/.test(s)) {
        ver = "2.0";
    } else {
        return { error: "Missing the version prefix — vectors start with CVSS:4.0/, CVSS:3.1/ or CVSS:3.0/ (v2 vectors start with AV:)." };
    }
    const defs = Object.fromEntries(allMetrics(ver).map(d => [d.k, d]));
    const m = defaults(ver);
    const seen = new Set();
    for (const part of s.split("/").filter(Boolean)) {
        const kv = part.split(":");
        if (kv.length !== 2) return { error: `“${part}” is not a METRIC:VALUE pair.` };
        const [k, v] = kv;
        const d = defs[k];
        if (!d) return { error: `“${k}” is not a CVSS ${ver} metric.` };
        if (seen.has(k)) return { error: `${k} appears more than once.` };
        if (!d.vals.some(x => x[0] === v)) return { error: `${v} is not a valid value for ${k} (${d.name}). Valid: ${d.vals.map(x => x[0]).join(", ")}.` };
        seen.add(k);
        m[k] = v;
    }
    const missing = allMetrics(ver).filter(d => !d.optional && !seen.has(d.k)).map(d => d.k);
    if (missing.length) return { error: `Missing required base metric${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.` };
    return { ver, metrics: m };
}

// ── Rendering ─────────────────────────────────────────────────────────────────
let ver = "3.1";
let metrics = defaults(ver);

function severityOf(score) {
    let label = "None";
    VERSIONS[ver].severity.forEach(([min, name]) => { if (score >= min) label = name; });
    return label;
}

let uid = 0;
function renderForm() {
    const host = $("cvssGroups");
    host.innerHTML = "";
    VERSIONS[ver].groups.forEach(g => {
        const det = document.createElement("details");
        det.className = "cvss-group";
        det.dataset.group = g.id;
        if (g.open) det.open = true;
        const sum = document.createElement("summary");
        sum.className = "cvss-group-title";
        sum.innerHTML = `<span>${g.title}</span><span class="cvss-group-count" data-count="${g.id}"></span>`;
        det.appendChild(sum);
        const intro = document.createElement("p");
        intro.className = "cvss-group-intro";
        intro.textContent = g.intro;
        det.appendChild(intro);

        let grid = null, lastSec = null;
        g.metrics.forEach(d => {
            if (d.sec !== lastSec || !grid) {
                if (d.sec) {
                    const h = document.createElement("h3");
                    h.className = "cvss-sec-title";
                    h.textContent = d.sec;
                    det.appendChild(h);
                }
                grid = document.createElement("div");
                grid.className = "cvss-grid";
                det.appendChild(grid);
                lastSec = d.sec;
            }
            const id = "m_" + d.k + "_" + (++uid);
            const f = document.createElement("div");
            f.className = "cvss-field";
            f.innerHTML = `
                <div class="cvss-label-row">
                    <label class="cvss-label" for="${id}">${d.name} <span class="cvss-abbr">${d.k}</span></label>
                    <button type="button" class="cvss-info-btn" aria-expanded="false" aria-label="What is ${d.name}?" title="What does this mean?">?</button>
                </div>
                <p class="cvss-metric-desc" hidden></p>
                <select id="${id}" class="tool-select cvss-select" data-metric="${d.k}"></select>
                <p class="cvss-value-desc"></p>`;
            f.querySelector(".cvss-metric-desc").textContent = d.desc;
            const sel = f.querySelector("select");
            d.vals.forEach(([code, label]) => {
                const o = document.createElement("option");
                o.value = code;
                o.textContent = `${label} (${code})`;
                sel.appendChild(o);
            });
            sel.value = metrics[d.k];
            f.querySelector(".cvss-value-desc").textContent = d.vals.find(v => v[0] === metrics[d.k])[2];
            sel.addEventListener("change", () => {
                metrics[d.k] = sel.value;
                f.querySelector(".cvss-value-desc").textContent = d.vals.find(v => v[0] === sel.value)[2];
                update();
            });
            const btn = f.querySelector(".cvss-info-btn");
            btn.addEventListener("click", () => {
                const p = f.querySelector(".cvss-metric-desc");
                p.hidden = !p.hidden;
                btn.setAttribute("aria-expanded", String(!p.hidden));
                btn.classList.toggle("active", !p.hidden);
            });
            grid.appendChild(f);
        });
        const reset = document.createElement("button");
        reset.type = "button";
        reset.className = "cvss-reset-group";
        reset.textContent = `Reset ${g.title.replace(/ Metrics| Score Metrics/, "").toLowerCase()} metrics`;
        reset.addEventListener("click", () => {
            const d0 = defaults(ver);
            g.metrics.forEach(d => { metrics[d.k] = d0[d.k]; });
            syncSelects();
            update();
        });
        det.appendChild(reset);
        host.appendChild(det);
    });
}

function syncSelects() {
    document.querySelectorAll(".cvss-select").forEach(sel => {
        const k = sel.dataset.metric;
        sel.value = metrics[k];
        const d = allMetrics(ver).find(x => x.k === k);
        sel.closest(".cvss-field").querySelector(".cvss-value-desc").textContent = d.vals.find(v => v[0] === metrics[k])[2];
    });
}

const fmt1 = v => v.toFixed(1);

function update() {
    const r = VERSIONS[ver].score(metrics);
    const sev = severityOf(r.overall);
    $("scoreValue").textContent = fmt1(r.overall);
    $("scoreLabel").textContent = r.overallLabel + " score";
    const badge = $("scoreSeverity");
    badge.textContent = sev;
    badge.className = "cvss-sev sev-" + sev.toLowerCase();
    $("scoreCard").dataset.sev = sev.toLowerCase();

    const vec = toVector(ver, metrics);
    $("vectorOut").textContent = vec;
    history.replaceState(null, "", "#" + (ver === "2.0" ? "CVSS:2.0/" : "") + vec);

    const bd = $("scoreBreakdown");
    bd.innerHTML = "";
    r.scores.forEach(s => {
        const row = document.createElement("div");
        row.className = "cvss-bd-item" + (s.sub ? " sub" : "");
        const sv = s.sub ? "" : severityOf(s.value);
        row.innerHTML = `<span class="cvss-bd-label"></span><span class="cvss-bd-val"></span>`;
        row.querySelector(".cvss-bd-label").textContent = s.label;
        row.querySelector(".cvss-bd-val").textContent = fmt1(s.value) + (sv ? " · " + sv : "");
        if (sv) row.querySelector(".cvss-bd-val").classList.add("sev-text-" + sv.toLowerCase());
        bd.appendChild(row);
    });
    (r.extra || []).forEach(([k, v]) => {
        const row = document.createElement("div");
        row.className = "cvss-bd-item sub";
        row.innerHTML = `<span class="cvss-bd-label"></span><span class="cvss-bd-val"></span>`;
        row.querySelector(".cvss-bd-label").textContent = k;
        row.querySelector(".cvss-bd-val").textContent = v;
        bd.appendChild(row);
    });

    // "n set" counters on collapsed groups
    VERSIONS[ver].groups.forEach(g => {
        const el = document.querySelector(`[data-count="${g.id}"]`);
        if (!el) return;
        const n = g.metrics.filter(d => d.optional && metrics[d.k] !== d.vals[0][0]).length;
        el.textContent = g.id === "base" ? "" : n ? `${n} set` : "";
    });
}

function setVersion(v, m) {
    ver = v;
    metrics = m || defaults(v);
    document.querySelectorAll(".cvss-vtab").forEach(b => {
        const on = b.dataset.ver === v;
        b.classList.toggle("active", on);
        b.setAttribute("aria-selected", String(on));
    });
    $("versionNote").textContent = {
        "4.0": "CVSS v4.0 (November 2023) — the current version. Scores come from FIRST’s official lookup tables.",
        "3.1": "CVSS v3.1 (June 2019) — still the most widely published version, e.g. on NVD.",
        "3.0": "CVSS v3.0 (June 2015) — same metrics as 3.1; only the rounding and the environmental formula differ slightly.",
        "2.0": "CVSS v2.0 (2007) — legacy. Severity bands are NVD’s (Low / Medium / High); v2 itself defined none."
    }[v];
    renderForm();
    update();
}

// ── Events ────────────────────────────────────────────────────────────────────
document.querySelectorAll(".cvss-vtab").forEach(b => b.addEventListener("click", () => {
    if (b.dataset.ver === ver) return;
    // Switching between 3.0 and 3.1 keeps every metric — they are identical.
    const keep = (ver === "3.0" || ver === "3.1") && (b.dataset.ver === "3.0" || b.dataset.ver === "3.1");
    setVersion(b.dataset.ver, keep ? metrics : null);
    setStatus("");
}));

function setStatus(msg, cls) {
    const el = $("vectorStatus");
    el.textContent = msg;
    el.className = "cvss-status" + (cls ? " " + cls : "");
}

function applyInput() {
    const r = parseVector($("vectorIn").value);
    if (r.error) return setStatus(r.error, "err");
    setVersion(r.ver, r.metrics);
    setStatus(`Loaded a CVSS ${r.ver} vector.`, "ok");
}
$("vectorApply").addEventListener("click", applyInput);
$("vectorIn").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); applyInput(); } });
$("vectorIn").addEventListener("paste", () => setTimeout(applyInput, 0));

$("resetAll").addEventListener("click", () => { setVersion(ver); setStatus("All metrics reset."); });

function copy(btn, text) {
    navigator.clipboard.writeText(text).then(() => {
        const o = btn.textContent;
        btn.textContent = "Copied!"; btn.classList.add("copied");
        setTimeout(() => { btn.textContent = o; btn.classList.remove("copied"); }, 1500);
    });
}
$("copyVector").addEventListener("click", e => copy(e.currentTarget, $("vectorOut").textContent));
$("copyLink").addEventListener("click", e => copy(e.currentTarget, location.href));
$("copySummary").addEventListener("click", e => {
    const r = VERSIONS[ver].score(metrics);
    copy(e.currentTarget, `CVSS ${ver} ${r.overallLabel} score ${fmt1(r.overall)} (${severityOf(r.overall)}) — ${$("vectorOut").textContent}`);
});

// ── Init: vector from the URL hash if present ─────────────────────────────────
function loadHash() {
    const h = decodeURIComponent(location.hash.slice(1));
    if (!h) return false;
    const r = parseVector(h);
    if (r.error) return false;
    setVersion(r.ver, r.metrics);
    return true;
}
if (!loadHash()) setVersion("3.1");
window.addEventListener("hashchange", () => {
    // Only react to hashes typed/pasted by the user, not our own replaceState.
    const h = decodeURIComponent(location.hash.slice(1));
    const cur = (ver === "2.0" ? "CVSS:2.0/" : "") + toVector(ver, metrics);
    if (h && h !== cur) loadHash();
});

// Exposed for the test-suite / console users.
window.CVSSCalc = { parseVector, toVector, score: (v, m) => VERSIONS[v].score(m), defaults };

})();
