/**
 * Scripts evaluated inside the page. Kept as plain JS strings (not compiled functions) so no
 * transpiler helper can leak into the browser context.
 */

/** scan(rootSelector) -> RawField[]. Tags every control with data-jh-id (+ data-jh-opt for groups). */
export const SCAN_SCRIPT = String.raw`(function (rootSel) {
  var root = document.querySelector(rootSel) || document.body;
  var txt = function (n) { return ((n && n.textContent) || "").replace(/\s+/g, " ").trim(); };
  var clean = function (s) { return s.replace(/[*✱]/g, "").replace(/\(\s*required\s*\)/ig, "").replace(/\s+/g, " ").trim(); };
  var isReqText = function (s) { return /(\*|✱)\s*$|\(\s*required\s*\)|\*\s/i.test(s); };
  var vis = function (el) {
    if (!el || !el.getClientRects || !el.getClientRects().length) return false;
    var cs = getComputedStyle(el); return cs.visibility !== "hidden" && cs.display !== "none";
  };
  // Required marker drawn by CSS (Ashby "_required_" title class, react-select "requiredInput" shim).
  var reqCtx = function (el) {
    var w = el.closest('[class*="field-entry"], .field-wrapper, fieldset');
    return !!(w && w.querySelector('[class*="_required"], [class*="requiredInput"]'));
  };
  var counter = window.__jhCounter || 0;
  var newId = function () { counter += 1; window.__jhCounter = counter; return "f" + counter; };
  var byIds = function (v) { return v.split(/\s+/).map(function (i) { return txt(document.getElementById(i)); }).join(" ").trim(); };
  function ownLabel(el) {
    var v = el.getAttribute("aria-labelledby"); if (v) { var t = byIds(v); if (t) return t; }
    if (el.labels && el.labels.length) { var l = Array.prototype.map.call(el.labels, txt).join(" ").trim(); if (l) return l; }
    var al = el.getAttribute("aria-label"); if (al) return al;
    return "";
  }
  function optionLabel(el) {
    var l = (el.labels && el.labels[0]) ? txt(el.labels[0]) : "";
    if (!l) { var p = el.closest("label"); if (p) l = txt(p); }
    if (!l) l = el.getAttribute("aria-label") || "";
    if (!l && el.nextSibling) l = txt(el.nextSibling);
    if (!l && el.nextElementSibling) l = txt(el.nextElementSibling);
    return clean(l || el.value || "");
  }
  function questionFor(members, optTexts) {
    var first = members[0];
    var ids = {}; members.forEach(function (m) { if (m.id) ids[m.id] = 1; });
    var anc = first.parentElement;
    for (var d = 0; d < 7 && anc; d++, anc = anc.parentElement) {
      if (anc.tagName === "FIELDSET" || anc.getAttribute("role") === "radiogroup" || anc.getAttribute("role") === "group") {
        var lg = anc.querySelector("legend"); if (lg && txt(lg)) return txt(lg);
        var lb = anc.getAttribute("aria-labelledby"); if (lb) { var t = byIds(lb); if (t) return t; }
        var al = anc.getAttribute("aria-label"); if (al) return al;
      }
      var cands = anc.querySelectorAll("legend, label, [class*=label], [class*=title], [class*=question], h1, h2, h3, h4, h5, h6, p");
      for (var i = 0; i < cands.length; i++) {
        var c = cands[i];
        if (members.some(function (m) { return c.contains(m); })) continue;
        if (c.tagName === "LABEL" && c.htmlFor && ids[c.htmlFor]) continue;
        if (c.querySelector("input, select, textarea")) continue;
        var t2 = txt(c); if (!t2) continue;
        if (optTexts && optTexts.indexOf(clean(t2).toLowerCase()) >= 0) continue;
        return t2;
      }
      if (anc === root) break;
    }
    return "";
  }
  var fields = [];
  var seenGroup = {};
  var els = root.querySelectorAll("input, textarea, select");
  for (var i = 0; i < els.length; i++) {
    var el = els[i];
    var tag = el.tagName.toLowerCase();
    var type = (el.getAttribute("type") || (tag === "input" ? "text" : tag)).toLowerCase();
    if (["hidden", "submit", "button", "image", "reset", "password"].indexOf(type) >= 0) continue;
    if (el.disabled) continue;
    // Hidden helper inputs (e.g. react-select "requiredInput" shims next to a combobox) are not fields.
    if (type !== "file" && el.getAttribute("aria-hidden") === "true") continue;
    var role = el.getAttribute("role");
    if (type === "search" && role !== "combobox") { /* fallthrough as text */ }
    var f = { id: "", kind: "text", inputType: type, label: "", name: el.getAttribute("name") || "", elId: el.id || "",
      placeholder: el.getAttribute("placeholder") || "", required: false, options: [], accept: el.getAttribute("accept") || "",
      maxLength: el.maxLength > 0 && el.maxLength < 100000 ? el.maxLength : 0, multiple: !!el.multiple, autofill: false,
      controls: el.getAttribute("aria-controls") || "" };
    if (type === "radio" || type === "checkbox") {
      var okVis = vis(el) || vis(el.parentElement) || (el.labels && el.labels[0] && vis(el.labels[0]));
      if (!okVis) continue;
      var gname = el.getAttribute("name") || "";
      var same = gname ? Array.prototype.filter.call(root.querySelectorAll('input[type="' + type + '"]'), function (x) { return x.getAttribute("name") === gname && !x.disabled; }) : [el];
      if (type === "checkbox" && same.length < 2) same = [el];
      var gk = type + ":" + (same.length > 1 ? gname : "single" + i);
      if (seenGroup[gk]) continue; seenGroup[gk] = 1;
      var gid = null; same.forEach(function (m) { if (!gid && m.dataset.jhId) gid = m.dataset.jhId; });
      gid = gid || newId();
      var opts = same.map(function (m, idx) { m.dataset.jhId = gid; m.dataset.jhOpt = String(idx); return optionLabel(m); });
      f.id = gid; f.options = opts;
      if (type === "radio") {
        f.kind = "radio";
        var raw = questionFor(same, opts.map(function (o) { return o.toLowerCase(); }));
        f.label = clean(raw); f.required = same.some(function (m) { return m.required || m.getAttribute("aria-required") === "true"; }) || isReqText(raw) || reqCtx(el);
      } else if (same.length > 1) {
        f.kind = "checkboxgroup";
        var raw2 = questionFor(same, opts.map(function (o) { return o.toLowerCase(); }));
        f.label = clean(raw2); f.required = same.some(function (m) { return m.required; }) || isReqText(raw2) || reqCtx(el);
      } else {
        f.kind = "checkbox";
        var raw3 = ownLabel(el) || opts[0] || questionFor([el], []);
        f.label = clean(raw3); f.required = el.required || el.getAttribute("aria-required") === "true" || isReqText(raw3);
      }
      fields.push(f); continue;
    }
    if (type === "file") {
      if (!el.dataset.jhId) el.dataset.jhId = newId();
      f.id = el.dataset.jhId; f.kind = "file";
      var rawf = ownLabel(el);
      // Generic button labels ("Attach", "Upload file") do not say WHAT goes there: use the group label.
      if (!rawf || /^(attach|upload|upload file|choose file|browse|select file|add file|drop files? here)$/i.test(clean(rawf))) {
        var grp = el.closest('[role="group"]');
        var gl = grp ? (grp.getAttribute("aria-labelledby") ? byIds(grp.getAttribute("aria-labelledby")) : (grp.getAttribute("aria-label") || "")) : "";
        rawf = gl || questionFor([el], []) || rawf;
        if (grp && grp.getAttribute("aria-required") === "true") f.required = true;
      }
      f.label = clean(rawf); f.required = f.required || el.required || isReqText(rawf);
      // Resume "autofill" drop zones parse the CV and overwrite fields: never the real upload field.
      f.autofill = !!el.closest('[class*="autofill" i]') || /autofill|auto-fill/i.test(rawf);
      fields.push(f); continue;
    }
    if (!vis(el)) continue;
    if (!el.dataset.jhId) el.dataset.jhId = newId();
    f.id = el.dataset.jhId;
    var rawl = ownLabel(el) || questionFor([el], []);
    f.label = clean(rawl);
    f.required = el.required || el.getAttribute("aria-required") === "true" || isReqText(rawl) || reqCtx(el);
    if (tag === "textarea") f.kind = "textarea";
    else if (tag === "select") {
      f.kind = "select";
      f.options = Array.prototype.map.call(el.options, function (o) { return clean(txt(o)); });
    } else if (role === "combobox" || el.getAttribute("aria-haspopup") === "listbox") f.kind = "combobox";
    else if (type === "number") f.kind = "number";
    else if (type === "date") f.kind = "date";
    fields.push(f);
  }
  // Yes / No button groups (Ashby style)
  var btns = root.querySelectorAll("button");
  var groups = [];
  for (var b = 0; b < btns.length; b++) {
    var bt = btns[b];
    if ((bt.getAttribute("type") || "") === "submit" || !vis(bt)) continue;
    if (!/^(yes|no)$/i.test(txt(bt))) continue;
    var par = bt.parentElement; var g = null;
    for (var k = 0; k < groups.length; k++) if (groups[k].par === par) g = groups[k];
    if (!g) { g = { par: par, btns: [] }; groups.push(g); }
    g.btns.push(bt);
  }
  groups.forEach(function (g) {
    if (g.btns.length < 2) return;
    var gid = null; g.btns.forEach(function (m) { if (!gid && m.dataset.jhId) gid = m.dataset.jhId; });
    gid = gid || newId();
    g.btns.forEach(function (m, idx) { m.dataset.jhId = gid; m.dataset.jhOpt = String(idx); });
    var opts = g.btns.map(txt);
    var raw = questionFor(g.btns, opts.map(function (o) { return o.toLowerCase(); }));
    fields.push({ id: gid, kind: "buttons", inputType: "button", label: clean(raw), name: "", elId: "", placeholder: "", required: isReqText(raw) || reqCtx(g.btns[0]), options: opts, accept: "", maxLength: 0, multiple: false, autofill: false, controls: "" });
  });
  return fields;
})`;

/** detectBlockers() -> { captcha: string|null, login: boolean } */
export const BLOCKER_SCRIPT = String.raw`(function () {
  var vis = function (el) { if (!el || !el.getClientRects || !el.getClientRects().length) return false; var cs = getComputedStyle(el); return cs.visibility !== "hidden" && cs.display !== "none"; };
  var captcha = null;
  var frames = document.querySelectorAll("iframe");
  for (var i = 0; i < frames.length && !captcha; i++) {
    var f = frames[i]; var s = (f.getAttribute("src") || "").toLowerCase();
    if (!/recaptcha|hcaptcha|turnstile|challenges\.cloudflare|captcha/.test(s)) continue;
    var r = f.getBoundingClientRect();
    var invisible = /size=invisible/.test(s) || (r.width <= 2 && r.height <= 2);
    if (/bframe/.test(s) && vis(f) && r.width > 50) captcha = "captcha challenge frame";
    else if (!invisible && vis(f)) captcha = "captcha iframe";
  }
  if (!captcha) {
    var els = document.querySelectorAll(".g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]");
    for (var j = 0; j < els.length; j++) {
      var e = els[j];
      if ((e.getAttribute("data-size") || "") === "invisible") continue;
      captcha = "captcha widget"; break;
    }
  }
  if (!captcha) {
    var body = (document.body && document.body.innerText) || "";
    if (/verify (that )?you are (a )?human|i.?m not a robot|are you a robot|press (&|and) hold|security check/i.test(body)) captcha = "human verification text";
  }
  var pw = document.querySelectorAll('input[type="password"]');
  var login = false;
  for (var k = 0; k < pw.length; k++) if (vis(pw[k])) login = true;
  return { captcha: captcha, login: login };
})`;

/** pageState() -> { text, hasForm, invalid: string[] } */
export const STATE_SCRIPT = String.raw`(function (rootSel) {
  var text = ((document.body && document.body.innerText) || "").replace(/\s+/g, " ").trim();
  var form = document.querySelector(rootSel);
  var vis = function (el) { return !!(el && el.getClientRects && el.getClientRects().length); };
  var invalid = [];
  document.querySelectorAll("[role=alert], .error, .errors, .field-error, [class*=error-message], [class*=ErrorMessage], :invalid").forEach(function (e) {
    if (e.tagName === "FORM" || e.tagName === "FIELDSET") return;
    var t = ((e.validationMessage && e.tagName !== "FORM") ? e.validationMessage : "") || (e.textContent || "");
    t = t.replace(/\s+/g, " ").trim();
    if (t && vis(e) && invalid.length < 8) invalid.push(t.slice(0, 120));
  });
  return { text: text.slice(0, 20000), hasForm: !!form && vis(form), invalid: invalid };
})`;

/** visibleOptions(listboxId) -> string[]: option texts of the open dropdown (only rendered, visible ones). */
export const OPTIONS_SCRIPT = String.raw`(function (listboxId) {
  var vis = function (el) { if (!el || !el.getClientRects || !el.getClientRects().length) return false; var cs = getComputedStyle(el); return cs.visibility !== "hidden" && cs.display !== "none"; };
  var scope = listboxId ? document.getElementById(listboxId) : null;
  var nodes = scope ? scope.querySelectorAll('[role="option"]') : document.querySelectorAll('[role="listbox"] [role="option"], [class*="select__option"], [role="option"]');
  var out = [];
  for (var i = 0; i < nodes.length; i++) { if (!vis(nodes[i])) continue; var t = (nodes[i].textContent || "").replace(/\s+/g, " ").trim(); if (t && out.indexOf(t) < 0) out.push(t); }
  return out;
})`;

/** pickRoot(selectors[]) -> { n, sel }: the visible candidate holding the most form controls (tagged data-jh-root). */
export const ROOT_SCRIPT = String.raw`(function (sels) {
  var best = null, bestN = 0, bestSel = -1;
  document.querySelectorAll("[data-jh-root]").forEach(function (e) { e.removeAttribute("data-jh-root"); });
  for (var s = 0; s < sels.length; s++) {
    var els; try { els = document.querySelectorAll(sels[s]); } catch (e) { continue; }
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el.getClientRects().length) continue;
      var n = el.querySelectorAll('input:not([type="hidden"]), textarea, select').length;
      if (n > bestN) { best = el; bestN = n; bestSel = s; }
    }
  }
  if (!best) return { n: 0, sel: -1 };
  best.setAttribute("data-jh-root", "1");
  return { n: bestN, sel: bestSel };
})`;
