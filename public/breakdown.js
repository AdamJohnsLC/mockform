// The stats of one Listening or Reading paper. My page and the results page both open it.
var Breakdown = (function () {
  "use strict";
  var NAME = { listening: "Listening", reading: "Reading" }, SAID = ["wrong", "right", "left empty"], CLS = ["no", "yes", "none"];
  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }
  function band(v) { var n = Stats.band(v); return n === null ? "–" : n.toFixed(1); }
  function has(t, m) { return !!(t && t.marks && t.marks[m] && t.marks[m].length); }
  // o.other: what the link to the other paper of this test needs, or nothing.
  function html(t, m, o) {
    var list = t.marks[m], s = Stats.read([{ at: t.at, test: t.test, marks: only(m, list) }]), hard = s.types[0], best = s.types.every(function (e) { return e.rate >= 0.8; }), second = m === "listening" ? "reading" : "listening";
    return '<div class="bd"><button type="button" class="bd-back" data-back>' + esc(o.back) + '</button><header class="bd-head"><div><h1>' + NAME[m] + "</h1><p>" + esc(o.sub) + '</p></div><p class="bd-band"><b>' + band(t[m]) + "</b><span>" + s.right + " of " + s.questions + " right</span></p></header>" +
      (best ? '<p class="bd-first">You got at least 8 out of 10 right in every question type.</p>' : '<p class="bd-first"><b>' + esc(hard.name) + "</b> went worst. " + esc(hard.tip) + "</p>") +
      '<section><h2>By question type</h2><ul class="bd-types">' + s.types.map(row).join("") + "</ul></section>" +
      '<section><h2>Every question</h2><div class="bd-sheet">' + list.map(function (x) { var text = "Question " + x[0] + ", " + Stats.info(m, x[1])[0] + ", " + SAID[x[2]]; return '<i class="' + CLS[x[2]] + '" role="img" title="' + esc(text) + '" aria-label="' + esc(text) + '">' + x[0] + "</i>"; }).join("") + '</div><p class="bd-key"><span><i class="yes"></i>Right</span><span><i class="no"></i>Wrong</span><span><i class="none"></i>Left empty</span></p></section>' +
      (has(t, second) ? '<button type="button" class="bd-other" data-part="' + second + '">' + NAME[second] + " of this test</button>" : "") + "</div>";
  }
  function only(m, list) { var o = {}; o[m] = list; return o; }
  function row(e) { return "<li><span>" + esc(e.name) + '</span><span class="bd-bar" aria-hidden="true"><i style="width:' + (e.rate * 100).toFixed(1) + '%"></i></span><b>' + e.right + " of " + e.n + "</b></li>"; }
  return { html: html, has: has, esc: esc, band: band, NAME: NAME };
})();
