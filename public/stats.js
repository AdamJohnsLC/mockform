// What the marks of every question say about one person. No page code here: tests use it too.
// A mark is [question number, type, 1 right, 0 wrong, 2 left empty].
var Stats = (function () {
  var TYPES = {
    listening: {
      "gap-fill": ["Form and note completion", "Before the recording starts, read the words on both sides of the gap and decide what is missing: a name, a number, a noun. Write what you hear, then check the spelling and the word limit."],
      table: ["Table completion", "Read the headings first. They tell you the order of the recording and what kind of word each gap needs."],
      flowchart: ["Flow chart", "Follow the steps with your finger on the next gap. Words such as “then” and “after that” tell you the speaker has moved on."],
      mcq: ["Multiple choice", "All the options are usually mentioned. Listen for the one the speaker agrees with at the end, not the first one you recognise."],
      checkbox: ["Choose more than one", "Choose only when you have heard a reason. Two answers often come close together, so keep listening after the first."],
      dnd: ["Matching", "Say each option in your own words before you listen. The recording almost never uses the words on the screen."],
      "map-dnd": ["Map and plan", "Find the starting point and the entrance first. Then follow left, right, opposite and next to, one step at a time."],
    },
    reading: {
      tfng: ["True, False, Not Given", "False means the text says the opposite. If the text is silent on that exact point, it is Not Given, however likely it sounds."],
      ynng: ["Yes, No, Not Given", "These ask for the writer’s opinion, not facts. Look for words that show a view, such as claims, unfortunately or should."],
      headings: ["Matching headings", "Read the first and last sentence of the paragraph, then say its main idea in five words. A heading that fits one detail only is a trap."],
      mcq: ["Multiple choice", "Find the place in the text first and answer in your own words. Only then compare with the options."],
      checkbox: ["Choose more than one", "Check each option against the text separately. Two that sound alike are rarely both right."],
      summary: ["Summary completion", "Decide what kind of word fits, then find the part of the text it covers. The order nearly always follows the text."],
      "text-input": ["Sentences and short answers", "Copy the words exactly as they stand in the text, and count them. One word over the limit is a wrong answer."],
      "para-table": ["Which paragraph has it", "Do these last. By then you know the text, and you can often go straight to the paragraph."],
      "dnd-reuse": ["Matching people and features", "Mark every place a name appears. Then read around each one, because the same name can be used twice."],
      dnd: ["Sentence endings", "Use grammar first: many endings cannot follow the sentence. Check the ones that are left against the text."],
      table: ["Table completion", "The table usually covers one or two paragraphs. Find them by the row titles and stay there."],
    },
  };
  var PLACES = { listening: ["", 10, 20, 30, 40], reading: ["", 13, 26, 40] };
  function info(module, type) { return (TYPES[module] || {})[type] || ["Other questions", "Look at these questions again in the report your teacher has."]; }
  function part(module, n) { var p = PLACES[module]; for (var i = 1; i < p.length; i++) if (n <= p[i]) return i; return p.length - 1; }

  // tests: newest first, as the server sends them.
  function read(tests) {
    var types = {}, parts = {}, seen = 0, right = 0;
    newest(tests).reverse().forEach(function (t) {
      ["listening", "reading"].forEach(function (m) {
        var list = t.marks && t.marks[m], here = {};
        if (!list) return;
        list.forEach(function (x) {
          var name = info(m, x[1])[0], k = m + "|" + name, p = m + "|" + part(m, x[0]);
          var e = types[k] = types[k] || { module: m, type: x[1], name: name, tip: info(m, x[1])[1], n: 0, right: 0, empty: 0, runs: [] };
          var q = parts[p] = parts[p] || { module: m, part: part(m, x[0]), n: 0, right: 0 };
          var h = here[k] = here[k] || { at: t.at, test: t.test, n: 0, right: 0, marks: [] };
          e.n++; q.n++; h.n++; seen++; h.marks.push(x[2]);
          if (x[2] === 1) { e.right++; q.right++; h.right++; right++; }
          if (x[2] === 2) e.empty++;
        });
        Object.keys(here).forEach(function (k) { types[k].runs.push(here[k]); });
      });
    });
    var all = Object.keys(types).map(function (k) {
      var e = types[k], last = e.runs[e.runs.length - 1], before = e.n - last.n;
      e.rate = e.right / e.n;
      // The last test against everything before it, when both have enough questions to mean something.
      e.change = before >= 4 && last.n >= 3 ? last.right / last.n - (e.right - last.right) / before : null;
      return e;
    }).sort(function (a, b) { return a.rate - b.rate || b.n - a.n; });
    return {
      questions: seen, right: right, types: all,
      focus: all.filter(function (e) { return e.n >= 4 && e.rate < 0.8; }).slice(0, 3),
      strong: all.filter(function (e) { return e.n >= 4 && e.rate >= 0.8; }).reverse().slice(0, 3),
      parts: Object.keys(parts).sort().map(function (k) { return parts[k]; }),
    };
  }
  // The newest test first, whatever order they arrive in. A test without a date is the oldest.
  function newest(tests) { return tests.slice().sort(function (a, b) { return (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0); }); }
  function band(v) { var n = parseFloat(String(v || "").replace(",", ".")); return n > 0 && n <= 9 ? n : null; }
  return { read: read, newest: newest, info: info, part: part, band: band };
})();
if (typeof module !== "undefined") module.exports = Stats;
