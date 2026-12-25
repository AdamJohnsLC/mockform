// Made by scripts/build-marking.mjs in the IELTS BUILDER project from the test pages. Don't edit here.
// The results file: scores, answers and essays in one page that opens anywhere, also offline.
const LISTENING_BAND_TABLE = [
    [39, 9], [37, 8.5], [35, 8], [32, 7.5], [30, 7],
    [26, 6.5], [23, 6], [18, 5.5], [16, 5], [13, 4.5], [11, 4],
    [8, 3.5], [6, 3], [4, 2.5], [2, 2], [1, 1], [0, 0]
];

const READING_BAND_TABLE = [
    [39, 9], [37, 8.5], [35, 8], [33, 7.5], [30, 7],
    [27, 6.5], [23, 6], [18, 5.5], [15, 5], [13, 4.5],
    [10, 4], [8, 3.5], [6, 3], [4, 2.5], [2, 2], [1, 1], [0, 0]
];

function bandText(table, raw) {
    const r = Number(raw) || 0;
    const hit = table.find(([cut]) => r >= cut);
    const val = hit ? String(hit[1]) : "0";
    return val;
}

function esc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function wordCount(s) {
    const t = String(s || '').trim();
    return t ? t.split(/\s+/).length : 0;
}

function getAnswerRow(moduleData, i) {
    if (moduleData.breakdown && moduleData.breakdown[i]) {
        const q = moduleData.breakdown[i];
        return { user: q.userAnswer || '', correct: q.correctAnswer || '', ok: !!q.isCorrect };
    }
    if (moduleData.answers) {
        const ans = Array.isArray(moduleData.answers) ? moduleData.answers[i - 1] : moduleData.answers[i];
        if (ans && typeof ans === 'object') {
            const user = ans.user || ans.answer || '';
            const correct = ans.correct || ans.key || '';
            const ok = ans.isCorrect !== undefined
                ? !!ans.isCorrect
                : String(user).toLowerCase().trim() === String(correct).toLowerCase().trim();
            return { user, correct, ok };
        }
    }
    return null;
}

function answerRows(moduleData) {
    const rows = [];
    for (let i = 1; i <= (moduleData.total || 40); i++) {
        const r = getAnswerRow(moduleData, i) || { user: '', correct: '', ok: false };
        const empty = !String(r.user).trim() || r.user === '(No Answer)';
        rows.push({ q: i, user: empty ? '' : r.user, correct: r.correct, state: moduleData.unmarked ? (empty ? 'none' : 'kept') : r.ok ? 'ok' : empty ? 'none' : 'bad' });
    }
    return rows;
}

function bandSteps(band) {
    let html = '';
    for (let i = 0; i < 9; i++) html += '<span><i' + (i + 0.5 <= band ? ' class="on"' : '') + ' style="--i:' + (i * 2) + '"></i><i' + (i + 1 <= band ? ' class="on"' : '') + ' style="--i:' + (i * 2 + 1) + '"></i></span>';
    return '<div class="steps" aria-hidden="true">' + html + '</div>';
}

function scoreRow(row, title, note, band) {
    const has = band !== '';
    return '<div class="skill' + (has ? '' : ' wait') + '" style="--row:' + row + '"><div><h2>' + title + '</h2><p>' + note + '</p></div>'
        + bandSteps(has ? Number(band) : 0)
        + '<b' + (has ? ' data-count="' + band + '" aria-label="Band ' + band + '">' + band : '><span class="sr">No band yet</span>') + '</b></div>';
}

function answerSection(id, title, moduleData, band) {
    const rows = answerRows(moduleData), count = (s) => rows.filter((r) => r.state === s).length;
    const marked = !moduleData.unmarked, sign = { ok: '&#10003;', bad: '&#10007;', none: '&ndash;', kept: '' };
    const word = { ok: 'right', bad: 'wrong', none: marked ? 'wrong, no answer' : 'no answer', kept: 'answered' };
    const chip = (show, label, n) => '<button type="button" data-show="' + show + '" aria-pressed="' + (show === 'all') + '" disabled>' + label + ' <b>' + n + '</b></button>';
    let cards = '';
    for (let from = 1; from <= rows.length; from += 10) {
        const part = rows.slice(from - 1, from + 9);
        cards += '<div class="part"><div class="part-head"><h3>' + (id === 'listening' ? 'Part ' + Math.ceil(from / 10) : 'Questions ' + from + '&ndash;' + (from + part.length - 1)) + '</h3>'
            + (marked ? '<span>' + part.filter((r) => r.state === 'ok').length + ' of ' + part.length + '</span>' : '')
            + '<div class="dots" aria-hidden="true">' + part.map((r, k) => '<i class="' + r.state + '" style="--i:' + (from + k) + '"></i>').join('') + '</div></div>'
            + '<table><thead><tr><th class="q"><span class="sr">Question</span></th><th>Answer</th>' + (marked ? '<th>Right answer</th><th class="m"><span class="sr">Mark</span></th>' : '') + '</tr></thead><tbody>'
            + part.map((r) => '<tr class="' + r.state + '"><td class="q">' + r.q + '</td><td class="said">' + (r.user ? esc(r.user) : '<span class="empty">No answer</span>') + '</td>'
                + (marked ? '<td class="key">' + esc(r.correct).replace(/\//g, '/<wbr>') + '</td><td class="m"><span aria-hidden="true">' + sign[r.state] + '</span><span class="sr">' + word[r.state] + '</span></td>' : '') + '</tr>').join('')
            + '</tbody></table></div>';
    }
    return '<section id="' + id + '" class="sheet' + (marked ? '' : ' unmarked') + '"><div class="sheet-head"><div><h2>' + title + '</h2><p>'
        + (marked ? (moduleData.score || 0) + ' of ' + rows.length + ' right, band ' + band : 'The marks are on the results page.') + '</p></div>'
        + '<div class="filter" role="group" aria-label="Which answers to show">' + chip('all', 'All', rows.length)
        + (marked ? chip('ok', 'Right', count('ok')) + chip('bad', 'Wrong', count('bad')) : '') + chip('none', 'No answer', count('none')) + '</div></div>'
        + '<div class="parts">' + cards + '</div><p class="nothing" hidden>There are none.</p></section>';
}

function essayCard(n, question, text, least) {
    const words = wordCount(text), short = words < least;
    const icon = '<svg viewBox="0 0 24 24" aria-hidden="true"><g class="two"><rect x="8.5" y="8.5" width="11" height="12" rx="2"/><path d="M15.5 8.5V5.500a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></g><path class="tick" d="M5 12.500l5 5L19.500 7"/></svg>';
    return '<article class="task" id="task' + n + '"><div class="task-head"><div><h3>Task ' + n + '</h3><p' + (short ? ' class="short"' : '') + '>' + words + (words === 1 ? ' word' : ' words')
        + (short ? ', at least ' + least + ' are asked for' : '') + '</p></div>'
        + (words ? '<button type="button" class="copy" data-copy="' + n + '" hidden>' + icon + '<span>Copy essay</span></button>' : '') + '</div>'
        + (question ? '<div class="question"><h4>Question</h4><p>' + esc(question) + '</p></div>' : '')
        + '<div class="paper">' + (words ? '<div class="essay" id="essay' + n + '">' + esc(String(text).replace(/\s+$/, '')) + '</div>' : '<p class="empty">Nothing was written.</p>') + '</div></article>';
}

function buildReportHTML(data) {
    const user = data.user, w = data.writing || {}, name = esc((user.first + ' ' + user.last).trim());
    const taken = (m) => !!m && (m.unmarked === true || typeof m.score === 'number');
    const L = taken(data.listening) ? data.listening : null, R = taken(data.reading) ? data.reading : null, W = Object.keys(w).length > 0;
    const lBand = L && !L.unmarked ? bandText(LISTENING_BAND_TABLE, L.score) : '', rBand = R && !R.unmarked ? bandText(READING_BAND_TABLE, R.score) : '';
    const note = (m) => !m ? 'Not taken' : m.unmarked ? 'The marks are on the results page' : m.score + ' of ' + (m.total || 40) + ' right';
    const at = new Date(w.submittedAt || Date.now());
    const when = data.when || (isNaN(at) ? new Date() : at).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(' at ', ', ');
    const test = String(data.testID || '').replace(/^test-(\d+)$/, 'Test $1');
    const nonce = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    const both = wordCount(w.task1) && wordCount(w.task2);
    const link = (id, label) => '<a href="#' + id + '">' + label + '</a>';

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; script-src 'nonce-${nonce}'">
<meta name="color-scheme" content="light dark">
<title>${name}: mock test results</title>
<style>
${data.font ? '@font-face { font-family: "Geist"; src: url("data:font/woff2;base64,' + data.font + '") format("woff2"); font-weight: 100 900; }' : ''}
:root {
  --navy: #12213a; --on: #f2f5fa; --soft-on: #a9b8d0; --bg: #eef1f6; --card: #fff; --ink: #0f1c33; --soft: #56627a;
  --line: #dbe1eb; --step: #dfe5ee; --act: #1f5fbf; --act-ink: #fff; --good: #1c7d55; --bad: #b3362a; --bad-bg: #fbf1ef; --amber: #8a5200; --hot: #ffeeb8;
}
@media screen and (prefers-color-scheme: dark) {
  :root {
    --navy: #0e1a30; --bg: #0a1222; --card: #111c32; --ink: #edf1f8; --soft: #9dabc4; --line: #22304b; --step: #24334f;
    --act: #6fa4ee; --act-ink: #0a1222; --good: #5cc795; --bad: #f08f84; --bad-bg: #251d2c; --amber: #f0b45c; --hot: #4a431f;
  }
}
* { box-sizing: border-box; margin: 0; }
[hidden] { display: none !important; }
html { background: var(--bg); scroll-padding-top: 76px; }
body { color: var(--ink); font: 16px/1.5 "Geist", "Segoe UI", system-ui, sans-serif; font-variant-numeric: tabular-nums; }
button { font: inherit; color: inherit; cursor: pointer; }
:focus-visible { outline: 3px solid var(--act); outline-offset: 2px; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.in { max-width: 1120px; margin: 0 auto; padding: 0 28px; }

.head { padding: 40px 0 132px; background: var(--navy); color: var(--on); }
.head .in { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 28px 48px; }
.head p { color: var(--soft-on); font-size: 17px; }
.head h1 { margin-top: 8px; font-size: clamp(34px, 5vw, 56px); line-height: 1.05; letter-spacing: -.032em; font-weight: 620; overflow-wrap: anywhere; text-wrap: balance; }
.facts { display: flex; flex-wrap: wrap; gap: 14px 36px; }
.facts dt { color: var(--soft-on); font-size: 14px; }
.facts dd { font-size: 18px; font-weight: 600; }

.bar { position: sticky; top: 0; z-index: 2; background: var(--navy); color: var(--on); }
.bar .in { display: flex; align-items: center; gap: 26px; min-height: 60px; }
.bar a { padding: 18px 0 14px; border-bottom: 3px solid transparent; color: var(--soft-on); font-size: 15.5px; text-decoration: none; white-space: nowrap; transition: color .2s, border-color .3s; }
.bar a:hover, .bar a[aria-current] { color: #fff; }
.bar a[aria-current] { border-color: #6fa4ee; }
.bar :focus-visible { outline-color: #fff; }
.bar button { margin-left: auto; min-height: 40px; padding: 0 16px; border: 0; border-radius: 8px; background: rgba(255, 255, 255, .12); color: #fff; font-weight: 550; font-size: 15px; white-space: nowrap; }
.bar button:hover { background: rgba(255, 255, 255, .2); }

main { display: grid; gap: 32px; padding-bottom: 56px; }
.board, .sheet { border-radius: 12px; background: var(--card); box-shadow: 0 18px 50px rgba(9, 18, 36, .1); }
.board { margin-top: -96px; padding: 12px 36px 24px; }
.skill { display: grid; grid-template-columns: 232px minmax(0, 1fr) 96px; align-items: center; gap: 26px; min-height: 92px; border-bottom: 1px solid var(--line); }
.skill h2 { font-size: 21px; font-weight: 620; letter-spacing: -.01em; }
.skill p { color: var(--soft); font-size: 15px; }
.skill > b { font-size: 48px; font-weight: 600; letter-spacing: -.045em; line-height: 1; text-align: right; }
.steps { display: grid; grid-template-columns: repeat(9, 1fr); gap: 7px; }
.steps span { display: grid; grid-template-columns: 1fr 1fr; gap: 3px; }
.steps i { position: relative; height: 26px; border-radius: 3px; background: var(--step); overflow: hidden; }
.steps i.on::after { content: ""; position: absolute; inset: 0; background: var(--act); transform-origin: 0 0; }
.wait .steps i { background: none; box-shadow: inset 0 0 0 1.5px var(--step); }
.axis { display: grid; grid-template-columns: 232px minmax(0, 1fr) 96px; gap: 26px; padding-top: 10px; color: var(--soft); font-size: 13px; }
.axis .steps { grid-column: 2; }
.axis .steps span { display: block; text-align: right; }

.sheet { padding: 30px 36px 36px; }
.sheet-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 16px 28px; margin-bottom: 24px; }
.sheet-head h2 { font-size: 27px; font-weight: 620; letter-spacing: -.02em; line-height: 1.2; }
.sheet-head p, .task-head p { color: var(--soft); font-size: 15.5px; }
.filter { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px; border-radius: 10px; background: var(--bg); }
.filter button { min-height: 40px; padding: 0 14px; border: 0; border-radius: 7px; background: none; color: var(--soft); font-size: 15px; font-weight: 550; transition: background .2s, color .2s; }
.filter button:disabled { cursor: default; }
.filter b { margin-left: 3px; color: var(--ink); font-weight: 650; }
.js .filter button[aria-pressed="true"] { background: var(--card); color: var(--ink); box-shadow: 0 1px 4px rgba(9, 18, 36, .16); }
.parts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 28px 40px; align-items: start; }
.part-head { display: flex; align-items: center; gap: 12px; padding-bottom: 10px; border-bottom: 1.5px solid var(--ink); }
.part-head h3 { font-size: 17px; font-weight: 620; white-space: nowrap; }
.part-head > span { color: var(--soft); font-size: 15px; white-space: nowrap; }
.dots { display: flex; gap: 3px; margin-left: auto; }
.dots i { width: 13px; height: 13px; border-radius: 3px; background: var(--good); }
.dots .bad { background: var(--bad); }
.dots .none { background: none; box-shadow: inset 0 0 0 1.5px var(--bad); }
.dots .kept { background: var(--act); }
table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 15.5px; }
th { padding: 8px 10px 6px 0; text-align: left; color: var(--soft); font-size: 13.5px; font-weight: 500; }
td { padding: 7px 10px 7px 0; border-top: 1px solid var(--line); overflow-wrap: anywhere; vertical-align: top; }
.q { width: 40px; } td.q { padding-left: 8px; color: var(--soft); }
.m { width: 34px; text-align: center; padding-right: 8px; } td.m { font-weight: 700; }
.said { font-weight: 560; }
.key { color: var(--soft); }
tr.bad td, tr.none td { background: var(--bad-bg); }
tr.bad .said, tr.bad .m, tr.none .m { color: var(--bad); }
tr.bad .key, tr.none .key { color: var(--ink); }
tr.ok .m { color: var(--good); }
.unmarked tr.none td { background: none; } .unmarked .dots .none { box-shadow: inset 0 0 0 1.5px var(--line); }
.empty { color: var(--soft); font-weight: 400; }
.nothing { padding: 12px 0; color: var(--soft); }
@media screen {
  [data-show="ok"] tbody tr:not(.ok), [data-show="bad"] tbody tr:not(.bad), [data-show="none"] tbody tr:not(.none), .part.off { display: none; }
}

.task + .task { margin-top: 40px; }
.task-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.task-head h3 { font-size: 20px; font-weight: 620; letter-spacing: -.01em; }
.task-head .short { color: var(--amber); }
.copy { display: inline-flex; align-items: center; justify-content: center; gap: 9px; min-width: 148px; min-height: 46px; padding: 0 18px; border: 0; border-radius: 8px; background: var(--act); color: var(--act-ink); font-weight: 600; white-space: nowrap; transition: background .25s, transform .12s; }
.copy.quiet { background: none; box-shadow: inset 0 0 0 1.5px var(--line); color: var(--ink); }
.copy:active { transform: scale(.97); }
.copy.done { background: var(--good); color: var(--act-ink); box-shadow: none; }
.copy svg { width: 20px; height: 20px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.copy .tick { stroke-width: 2.4; stroke-dasharray: 22; stroke-dashoffset: 22; }
.copy .two { transition: opacity .15s; }
.copy.done .two { opacity: 0; }
.copy.done .tick { stroke-dashoffset: 0; transition: stroke-dashoffset .32s .08s cubic-bezier(.3, .7, .3, 1); }
.question { margin-top: 14px; padding: 14px 18px; border-radius: 8px; background: var(--bg); }
.question h4 { font-size: 14px; font-weight: 550; color: var(--soft); }
.question p { max-width: 78ch; }
.paper { position: relative; margin-top: 14px; padding: 30px 34px 34px; border: 1px solid var(--line); border-radius: 8px; }
.essay { max-width: 70ch; font-size: 17px; line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; }
[data-open] .steps i::after { animation: none !important; }
.foot { padding: 0 28px 44px; text-align: center; color: var(--soft); font-size: 14.5px; }

/* Movement: only where it is wanted, and never needed to read the file. */
@media screen and (prefers-reduced-motion: no-preference) {
  html { scroll-behavior: smooth; }
  .head h1, .head p, .facts { animation: rise .6s cubic-bezier(.2, .7, .2, 1) backwards; }
  .head h1 { animation-delay: .06s; } .facts { animation-delay: .14s; }
  .steps i.on::after { animation: fill .24s cubic-bezier(.3, .7, .3, 1) backwards; animation-delay: calc(var(--i) * 48ms + var(--row, 0) * 170ms + .25s); }
  .moves .sheet { opacity: 0; transform: translateY(26px); }
  .moves .sheet.seen { opacity: 1; transform: none; transition: opacity .5s, transform .6s cubic-bezier(.2, .7, .2, 1); }
  .moves .seen .dots i { animation: pop .34s cubic-bezier(.3, 1.5, .5, 1) backwards; animation-delay: calc(var(--i) * 16ms + .15s); }
  .paper::after { content: ""; position: absolute; inset: -1px; border: 2px solid var(--act); border-radius: 9px; background: color-mix(in srgb, var(--act) 12%, transparent); opacity: 0; pointer-events: none; }
  .took .paper::after { animation: lift .72s cubic-bezier(.3, .6, .2, 1); }
  .took .essay { animation: sweep .9s ease-out; background: linear-gradient(100deg, transparent 0 40%, var(--hot) 50%, transparent 60%) no-repeat; background-size: 260% 100%; }
}
@keyframes rise { from { opacity: 0; transform: translateY(18px); } }
@keyframes fill { from { transform: scaleX(0); } }
@keyframes pop { from { transform: scale(0); } }
@keyframes lift { 0% { opacity: 1; } 100% { opacity: 0; transform: translate(26px, -46px) scale(.96); } }
@keyframes sweep { from { background-position: 130% 0; } to { background-position: -30% 0; } }

@media (max-width: 860px) { .parts { grid-template-columns: minmax(0, 1fr); } .skill, .axis { grid-template-columns: 176px minmax(0, 1fr) 72px; } }
@media (max-width: 620px) {
  .in { padding: 0 16px; }
  .head { padding: 24px 0 116px; } .head .in { grid-template-columns: minmax(0, 1fr); gap: 20px; }
  .facts { gap: 12px 28px; } .facts dd { font-size: 16.5px; }
  .bar .in { gap: 4px; justify-content: space-between; min-height: 52px; } .bar a { padding: 14px 4px 11px; } .bar button { display: none; }
  main { gap: 20px; }
  .board { padding: 4px 18px 16px; }
  .skill { grid-template-columns: minmax(0, 1fr) auto; gap: 10px 16px; padding: 16px 0; min-height: 0; } .skill .steps { grid-column: 1 / -1; grid-row: 2; gap: 4px; } .skill .steps i { height: 18px; } .skill > b { font-size: 40px; }
  .wait .steps { display: none; }
  .axis { display: none; } .skill:nth-child(3) { border-bottom: 0; padding-bottom: 6px; }
  .sheet { padding: 22px 18px 24px; }
  .filter { display: grid; grid-template-columns: 1fr 1fr; width: 100%; } .filter button { min-height: 44px; padding: 0 8px; }
  .sheet-head .copy { width: 100%; }
  .task-head { align-items: flex-start; } .copy { min-width: 136px; padding: 0 14px; }
  .paper { padding: 18px 16px 22px; }
}
@media print {
  @page { margin: 14mm; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body { background: #fff; font-size: 11pt; }
  .bar, .filter, .copy, .foot { display: none !important; }
  .in { max-width: none; padding: 0; }
  .head { padding: 18px 22px 20px; border-radius: 8px; } .head .in { grid-template-columns: minmax(0, 1fr); gap: 16px; } .head h1 { font-size: 26pt; }
  .part-head { gap: 8px; } .part-head h3 { font-size: 11.5pt; } .part-head > span { font-size: 10pt; } .dots { gap: 2px; } .dots i { width: 10px; height: 10px; }
  .board { margin: 0; padding: 0; } .board, .sheet { box-shadow: none; border-radius: 0; }
  main { display: block; } .sheet { padding: 22px 0 0; } .sheet-head { margin-bottom: 14px; }
  #listening, #reading, #writing { break-before: page; }
  .parts { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px 28px; } table { font-size: 10pt; } td { padding: 4px 8px 4px 0; }
  .part, tr, .skill, .question { break-inside: avoid; } .task-head { break-after: avoid; }
  .paper { padding: 14px 0 0; border: 0; } .essay { max-width: none; font-size: 11.5pt; line-height: 1.6; }
}
</style>
</head>
<body>
<nav class="bar" aria-label="In this file"><div class="in">
  ${link('scores', 'Scores')}${L ? link('listening', 'Listening') : ''}${R ? link('reading', 'Reading') : ''}${W ? link('writing', 'Writing') : ''}
  <button type="button" id="print" hidden>Print or save as PDF</button>
</div></nav>
<header class="head"><div class="in">
  <div><p>IELTS mock test results</p><h1>${name}</h1></div>
  <dl class="facts"><div><dt>Candidate number</dt><dd>${esc(user.candidateNumber)}</dd></div><div><dt>Test</dt><dd>${esc(test)}</dd></div><div><dt>Date</dt><dd>${esc(when)}</dd></div></dl>
</div></header>
<main class="in">
  <section id="scores" class="board" aria-label="Scores">
    ${scoreRow(0, 'Listening', note(L), lBand)}
    ${scoreRow(1, 'Reading', note(R), rBand)}
    ${scoreRow(2, 'Writing', W ? 'A teacher gives this band' : 'Not taken', '')}
    <div class="axis" aria-hidden="true"><div class="steps">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => '<span>' + n + '</span>').join('')}</div></div>
  </section>
  ${L ? answerSection('listening', 'Listening', L, lBand) : ''}
  ${R ? answerSection('reading', 'Reading', R, rBand) : ''}
  ${W ? '<section id="writing" class="sheet"><div class="sheet-head"><div><h2>Writing</h2><p>A teacher gives this band.</p></div>'
+ (both ? '<button type="button" class="copy quiet" data-copy="both" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><g class="two"><rect x="8.5" y="8.5" width="11" height="12" rx="2"/><path d="M15.5 8.5V5.500a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></g><path class="tick" d="M5 12.500l5 5L19.500 7"/></svg><span>Copy both essays</span></button>' : '') + '</div>'
+ essayCard(1, w.task1Question, w.task1, 150) + essayCard(2, w.task2Question, w.task2, 250) + '</section>' : ''}
</main>
<footer class="foot">Writing and Speaking bands appear on the results page when a teacher has marked them.</footer>
<p class="sr" role="status" id="said"></p>
<script nonce="${nonce}">
(function () {
  var root = document.documentElement, each = function (s, f, el) { Array.prototype.forEach.call((el || document).querySelectorAll(s), f); };
  var calm = !window.matchMedia || matchMedia('(prefers-reduced-motion: reduce)').matches;
  root.classList.add('js');
  // A teacher opens it beside the marks: straight at the writing, and still.
  var at = root.getAttribute('data-open') && document.getElementById(root.getAttribute('data-open'));
  if (at) {
    calm = true; root.style.scrollBehavior = 'auto';
    var still = true, there = function () { if (still) window.scrollTo(0, at.offsetTop - 72); }; // again once the letters are in and the lines have their length
    ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(function (n) { addEventListener(n, function () { still = false; }, { passive: true }); });
    there(); addEventListener('load', there); if (document.fonts) document.fonts.ready.then(there);
  }
  each(at ? '.copy' : '.copy, #print', function (b) { b.hidden = false; });
  each('.filter button', function (b) { b.disabled = false; });
  document.getElementById('print').onclick = function () { window.print(); };

  // ---- copying ----
  function essay(n) { var el = document.getElementById('essay' + n); return el ? el.textContent : ''; }
  function byHand(text) { // where a page may not use the clipboard directly
    var t = document.createElement('textarea'), at = document.activeElement, ok = false;
    t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(t); t.select(); t.setSelectionRange(0, text.length);
    try { ok = document.execCommand('copy'); } catch (e) {}
    t.remove(); if (at && at.focus) at.focus({ preventScroll: true });
    return ok;
  }
  function put(text) {
    if (!navigator.clipboard || !navigator.clipboard.writeText) return Promise.resolve(byHand(text));
    return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return byHand(text); });
  }
  each('.copy', function (b) {
    var label = b.querySelector('span'), was = label.textContent, which = b.getAttribute('data-copy'), timer;
    b.onclick = function () {
var one = which !== 'both', nl = String.fromCharCode(10);
put(one ? essay(which) : 'Task 1' + nl + nl + essay(1) + nl + nl + nl + 'Task 2' + nl + nl + essay(2)).then(function (ok) {
clearTimeout(timer);
if (!ok) { // select it, so that one key press is enough
  var r = document.createRange(), s = window.getSelection();
  r.selectNodeContents(document.getElementById(one ? 'essay' + which : 'writing')); s.removeAllRanges(); s.addRange(r);
  label.textContent = 'Press Ctrl+C';
} else {
  b.classList.add('done'); label.textContent = 'Copied';
  each(one ? '#task' + which : '.task', function (t) { t.classList.remove('took'); void t.offsetWidth; t.classList.add('took'); });
}
document.getElementById('said').textContent = ok ? 'Copied' : 'Selected. Press Ctrl+C to copy.';
timer = setTimeout(function () { b.classList.remove('done'); label.textContent = was; document.getElementById('said').textContent = ''; }, 2200);
});
    };
  });

  // ---- all, right, wrong or empty answers ----
  each('.filter button', function (b) {
    b.onclick = function () {
var sheet = b.closest('.sheet'), show = b.getAttribute('data-show');
var go = function () {
var any = false;
each('.filter button', function (x) { x.setAttribute('aria-pressed', String(x === b)); }, sheet);
sheet.setAttribute('data-show', show);
each('.part', function (p) { var has = show === 'all' || !!p.querySelector('tbody .' + show); p.classList.toggle('off', !has); any = any || has; }, sheet);
sheet.querySelector('.nothing').hidden = any;
};
if (calm || !document.startViewTransition) go(); else document.startViewTransition(go);
    };
  });

  // ---- where you are, and the movement ----
  if (!window.IntersectionObserver) return;
  var links = {}, here = new IntersectionObserver(function (list) {
    list.forEach(function (e) { if (e.isIntersecting) for (var id in links) { if (id === e.target.id) links[id].setAttribute('aria-current', 'true'); else links[id].removeAttribute('aria-current'); } });
  }, { rootMargin: '-30% 0px -69% 0px' });
  each('.bar a', function (a) { var id = a.getAttribute('href').slice(1); links[id] = a; here.observe(document.getElementById(id)); });
  if (links.scores) links.scores.setAttribute('aria-current', 'true');
  if (calm) return;
  root.classList.add('moves');
  var seen = new IntersectionObserver(function (list) { list.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('seen'); seen.unobserve(e.target); } }); }, { rootMargin: '0px 0px -8% 0px' });
  each('.sheet', function (s) { seen.observe(s); });
  each('[data-count]', function (el, n) {
    var end = Number(el.getAttribute('data-count')), start = 0, long = end * 96 + 200;
    function tick(t) {
if (!start) start = t + 250 + n * 170;
var part = Math.min(1, Math.max(0, (t - start) / long)), v = Math.round(end * part * 2) / 2;
el.textContent = part < 1 ? String(v) : el.getAttribute('data-count');
if (part < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  });
})();
<\/script>
</body>
</html>`;
}

function sanitize(str) {
    return str.replace(/[^a-z0-9]/gi, '_').substring(0, 15);
}

// when: the day and time to print. font: Geist as base64, so the file looks like the site.
export function reportHtml({ cn, first, last, testId, listening, reading, writing, when, font }) {
  const l = listening && { score: listening.score, total: 40, answers: listening.rows.map((r) => ({ question: r.q, user: r.user || "(No Answer)", correct: r.correct || "", isCorrect: r.ok })) };
  const r = reading && { score: reading.score, total: 40, breakdown: Object.fromEntries(reading.rows.map((x) => [x.q, { userAnswer: x.user, correctAnswer: x.correct, isCorrect: x.ok }])) };
  return buildReportHTML({ user: { first, last, candidateNumber: cn }, testID: testId, listening: l || {}, reading: r || {}, writing: writing || {}, when, font });
}
export const fileSafe = (s) => sanitize(s);
