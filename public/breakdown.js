// The stats of one Listening or Reading paper. My page and the results page both open it.
// kinds(): question types of one test or of all tests together, under the bands of a result.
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
  function row(e, rate) { return "<li><span>" + esc(e.name) + '</span><span class="bd-bar" aria-hidden="true"><i style="width:' + (e.rate * 100).toFixed(1) + '%"></i></span><b>' + (rate === true ? Math.round(e.rate * 100) + "%<small>" + e.right + " of " + e.n + "</small>" : e.right + " of " + e.n) + "</b></li>"; }

  // box: where it goes. list: every test of this person, newest first. one: the test on view.
  // st: what was chosen, kept by the page ({all, skill, more}). link: something to add at the end.
  function kinds(box, list, one, st, link) {
    var some = function (t) { return has(t, "listening") || has(t, "reading"); }, marked = list.filter(some), papers = ["listening", "reading"];
    if (!some(one)) one = null;
    if (!marked.length) { box.replaceChildren(); return false; }
    var all = !one || (st.all && marked.length > 1), from = all ? marked : [one], can = papers.filter(function (m) { return from.some(function (t) { return has(t, m); }); });
    var m = can.indexOf(st.skill) < 0 ? can[0] : st.skill, used = from.filter(function (t) { return has(t, m); });
    var types = Stats.read(used).types.filter(function (e) { return e.module === m; }), hard = types[0], cut = types.length > 7 && !st.more ? 6 : 99;
    var pill = function (k, v, on, text) { return '<button type="button" data-bk="' + k + '" data-v="' + v + '" aria-pressed="' + on + '">' + esc(text) + "</button>"; };
    var when = function (t) { var d = new Date(t.at); return t.at && !isNaN(d) ? ", " + d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) : ""; };
    box.innerHTML = '<section class="bk"><h2>By question type</h2><div class="bk-pick">' +
      (one && marked.length > 1 ? '<div role="group" aria-label="Which tests">' + pill("all", "", !all, one === list[0] ? "Latest test" : one.test) + pill("all", "1", all, "All " + marked.length + " tests") + "</div>" : "") +
      '<div role="group" aria-label="Skill">' + papers.map(function (x) { return can.indexOf(x) < 0 ? "" : pill("skill", x, x === m, NAME[x]); }).join("") + "</div></div>" +
      '<p class="bk-from">' + (used.length > 1 ? NAME[m] + " in " + used.length + " tests together" : NAME[m] + " in " + esc(used[0].test) + when(used[0])) + (types.length > 1 ? ", hardest first" : "") + ".</p>" +
      '<ul class="bd-types">' + types.slice(0, cut).map(function (e) { return row(e, true); }).join("") + "</ul>" +
      (cut < 99 ? '<button type="button" class="bk-more" data-bk="more" data-v="1">Show all ' + types.length + " types</button>" : "") +
      (hard.rate < 0.8 ? '<p class="bk-tip"><b>' + esc(hard.name) + ":</b> " + esc(hard.tip) + "</p>" : "") + (link || "") + "</section>";
    box.onclick = function (e) {
      var b = e.target.closest("[data-bk]"); if (!b) return;
      st[b.dataset.bk] = b.dataset.bk === "skill" ? b.dataset.v : !!b.dataset.v;
      if (b.dataset.bk !== "more") st.more = false;
      kinds(box, list, one, st, link);
      var again = box.querySelector('[data-bk="' + b.dataset.bk + '"][data-v="' + b.dataset.v + '"]') || box.querySelector(".bk-pick button"); if (again) again.focus({ preventScroll: true });
    };
    return true;
  }
  return { html: html, kinds: kinds, has: has, esc: esc, band: band, NAME: NAME };
})();
