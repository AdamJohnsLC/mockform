// Made by scripts/build-marking.mjs in the IELTS BUILDER project from the test pages. Don't edit here.
// The marking rules and the teacher's report. Answers come in, marks go out, and the answer
// key never leaves the server.
const L = (() => {
function normalizeForCompare(text) {
    return String(text).normalize('NFKD').replace(/[\u0300-\u036f\u200b-\u200d\ufeff]/g, '').toLowerCase()
.replace(/[-–—]/g, ' ')           // Hyphens/dashes to spaces
.replace(/[.,\/#!$%\^&\*;:{}=_`~()'"\u2018\u2019\u201c\u201d\u02bc\u00a3\u20ac]/g, '') // Strip punctuation
.replace(/\s{2,}/g, ' ')           // Collapse multiple spaces
.trim();
}

function asFigures(text) {
    const UNITS = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
    const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
    const ORDINALS = 'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth'.split(' ');
    const word = [...UNITS, ...TENS, 'hundred', 'thousand'].sort((a, b) => b.length - a.length).join('|');
    const number = (run) => {
let thousands = 0, n = 0;
for (const w of run.replace(/^a /, 'one ').split(' ')) {
    if (w === 'and') continue;
    const rest = n % 100;
    if (w === 'hundred') { if (n < 1 || n > 9) return run; n *= 100; }
    else if (w === 'thousand') { if (n < 1 || thousands) return run; thousands = n * 1000; n = 0; }
    else if (TENS.includes(w)) { if (rest) return run; n += (TENS.indexOf(w) + 2) * 10; }
    else { const v = UNITS.indexOf(w) + 1; if (v > 9 ? rest : rest % 10 || rest === 10) return run; n += v; }
}
return String(thousands + n);
    };
    return String(text).normalize('NFKD').toLowerCase()
.replace(/[\u0300-\u036f\u200b-\u200d\ufeff\u00ad\u00a3\u20ac$'"`\u2018\u2019\u201c\u201d\u02bc]/g, '')
.replace(/[-\u2010-\u2015\u2212]/g, ' ')
.replace(/\s+/g, ' ').trim()
.replace(new RegExp('\\b(?:(' + TENS.join('|') + ') )?(' + ORDINALS.join('|') + ')\\b', 'g'), (all, ten, one) => {
    const v = ORDINALS.indexOf(one) + 1;
    if (ten && v > 9) return all;
    return (ten ? (TENS.indexOf(ten) + 2) * 10 : 0) + v + (v === 1 ? 'st' : v === 2 ? 'nd' : v === 3 ? 'rd' : 'th');
})
.replace(new RegExp('\\b(?:a (?=hundred|thousand))?(?:' + word + ')(?: (?:and )?(?:' + word + '))*\\b', 'g'), number)
.replace(/per ?cent\b|%/g, ' percent')
.replace(/(\d)[.,](?=\d{3}(?!\d))/g, (all, d) => d)
.replace(/(\d)[,:;](?=\d)/g, (all, d) => d + '.')
.replace(/(\d)\.0{1,2}(?![\d.])/g, (all, d) => d)
.replace(/(^|[^\d.])\.(?=\d)/g, (all, before) => before + '0.')
.replace(/\.(?!\d)|[^\w.\s]|_/g, '')
.replace(/\s+/g, '');
}

function numbersDiffer(a, b) {
    if (!/\d/.test(a) || !/\d/.test(b)) return false;
    const of = (text) => (asFigures(text).match(/\d+(?:\.\d+)*/g) || []).join(' ');
    return of(a) !== of(b);
}

function checkAnswer(userRaw, keyRaw, stemCtx) {
    if (!userRaw || !keyRaw) return false;
    let user = String(userRaw).trim();
    let key = String(keyRaw).trim();

    // 0. The same answer once numbers are written one way: "three pairs" = "3 pairs", "£8.30" = "8.30"
    const plain = asFigures(user);
    if (plain && plain === asFigures(key)) return true;

    // 1. TIME LOGIC: stem-aware comparison across ":", ".", ";", ".0", leading zero, 12h/24h, o'clock, worded times, and ranges
    const timeMatch = compareTimes(user, key, stemCtx);
    if (timeMatch !== null) return timeMatch;

    // 2. DATE LOGIC: "15.06" / "15 June" / "June 15th" are interchangeable
    const dateMatch = compareDates(user, key);
    if (dateMatch !== null) return dateMatch;

    // 3. Handle optional words in answer key: "(the) park" accepts "the park" or "park"
    const optionalPattern = /\(([^)]+)\)/g;
    if (optionalPattern.test(key)) {
// Generate variants: with and without each optional word
const withOptional = key.replace(/\(([^)]+)\)/g, '$1');
const withoutOptional = key.replace(/\(([^)]+)\)\s*/g, '');
const variants = [withOptional, withoutOptional];
const uNorm = normalizeForCompare(user);
if (variants.some(v => !numbersDiffer(v, user) && (normalizeForCompare(v) === uNorm || asFigures(v) === plain))) return true;
    }

    // Different numbers are never the same answer: 2.5 is not 25
    if (numbersDiffer(user, key)) return false;

    // 4. NORMALIZED COMPARISON (case-insensitive, punctuation-stripped, hyphen-normalized)
    const uNorm = normalizeForCompare(user);
    const kNorm = normalizeForCompare(key);
    if (uNorm === kNorm) return true;

    // 5. Also compare with hyphens fully removed (no space) for "week-end" vs "weekend"
    const uNoHyphen = uNorm.replace(/\s/g, '');
    const kNoHyphen = kNorm.replace(/\s/g, '');
    if (uNoHyphen === kNoHyphen) return true;

    return false;
}

function compareTimes(user, key, stemCtx) {
    const WORD_NUMS = {
zero: 0, oh: 0, o: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50
    };
    const HOUR_WORDS = {
one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12
    };
    function parseWordNum(raw) {
const c = raw.trim().toLowerCase().replace(/[-]+/g, ' ').replace(/\s+/g, ' ');
if (/^\d{1,2}$/.test(c)) return parseInt(c, 10);
if (c in WORD_NUMS) return WORD_NUMS[c];
const parts = c.split(' ');
if (parts.length === 2) {
    if ((parts[0] === 'oh' || parts[0] === 'o' || parts[0] === 'zero') && parts[1] in WORD_NUMS) return WORD_NUMS[parts[1]];
    if (WORD_NUMS[parts[0]] >= 20 && WORD_NUMS[parts[1]] < 10) return WORD_NUMS[parts[0]] + WORD_NUMS[parts[1]];
}
return null;
    }
    function parseMer(tok) {
if (!tok) return null;
const c = tok.toLowerCase().replace(/[\s.]/g, '');
return c === 'am' ? 'a' : c === 'pm' ? 'p' : null;
    }
    function parseTime(str, allowBareHour) {
const clean = String(str || '').toLowerCase()
    .replace(/o['’`]?\s?clock/g, 'oclock')
    .replace(/\s+/g, ' ')
    .trim();
if (!clean) return null;
const valid = (h, min, mer, is24h, hadPeriod, hadOclock, hasLeadingZero) => {
    if (h === 24 && min === 0 && !mer) return { h: 0, min: 0, mer: null, is24h: true, hadPeriod, hadOclock, hasLeadingZero: true };
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    if (mer && (h < 1 || h > 12)) return null;
    return { h, min, mer, is24h, hadPeriod, hadOclock, hasLeadingZero: !!hasLeadingZero };
};
if (/^(?:12(?:\s*[:.;]\s*0{1,2})?\s+)?(?:noon|midday)$/.test(clean)) return valid(12, 0, 'p', false, true, false, false);
if (/^(?:(?:12|0{1,2})(?:\s*[:.;]\s*0{1,2})?\s+)?midnight$/.test(clean)) return valid(12, 0, 'a', false, true, false, false);

let m = clean.match(/^(\d{1,2})\s*([:.;])\s*(\d{1,2})\s*(am|pm|a\.?\s*m\.?|p\.?\s*m\.?|oclock|hrs?|hours?)?$/);
if (m) {
    const h = parseInt(m[1], 10);
    const minStr = m[3];
    if (minStr.length === 2 || minStr === '0') {
        const min = parseInt(minStr, 10);
        const marker = m[4] || '';
        const mer = parseMer(marker);
        const hadOclock = marker === 'oclock';
        const hadHrs = /^hrs?$|^hours?$/.test(marker);
        const is24h = h >= 13 || h === 0 || (hadHrs && !mer);
        const hasLeadingZero = m[1].length === 2 && m[1].startsWith('0') && !mer;
        return valid(h, min, mer, is24h, mer !== null, hadOclock, hasLeadingZero);
    }
    return null;
}
m = clean.match(/^(\d{1,2})\s*(am|pm|a\.?\s*m\.?|p\.?\s*m\.?|oclock|hrs?|hours?)$/);
if (m) {
    const h = parseInt(m[1], 10);
    const marker = m[2];
    const mer = parseMer(marker);
    const hadOclock = marker === 'oclock';
    const hadHrs = /^hrs?$|^hours?$/.test(marker);
    const is24h = h >= 13 || h === 0 || (hadHrs && !mer);
    return valid(h, 0, mer, is24h, mer !== null, hadOclock, false);
}
m = clean.match(/^([01]\d|2[0-3])([0-5]\d)(?:\s*(hrs?|hours?))?$/);
if (m) {
    return valid(parseInt(m[1], 10), parseInt(m[2], 10), null, true, false, false, m[1].startsWith('0'));
}
if (allowBareHour) {
    m = clean.match(/^(\d{1,2})$/);
    if (m) {
        const h = parseInt(m[1], 10);
        return valid(h, 0, null, h >= 13 || h === 0, false, false, false);
    }
}
let trailingMer = null;
let body = clean;
const merSuf = body.match(/\s+(am|pm|a\.?\s*m\.?|p\.?\s*m\.?)$/);
if (merSuf) {
    trailingMer = parseMer(merSuf[1]);
    body = body.slice(0, merSuf.index).trim();
}
let wm = body.match(/^(?:a\s+)?half\s+past\s+([a-z]+|\d{1,2})$/);
if (wm) {
    const h = HOUR_WORDS[wm[1]] ?? (/^\d{1,2}$/.test(wm[1]) ? parseInt(wm[1], 10) : null);
    if (h != null && h >= 1 && h <= 12) return valid(h, 30, trailingMer, false, trailingMer !== null, false, false);
}
wm = body.match(/^(?:a\s+)?quarter\s+past\s+([a-z]+|\d{1,2})$/);
if (wm) {
    const h = HOUR_WORDS[wm[1]] ?? (/^\d{1,2}$/.test(wm[1]) ? parseInt(wm[1], 10) : null);
    if (h != null && h >= 1 && h <= 12) return valid(h, 15, trailingMer, false, trailingMer !== null, false, false);
}
wm = body.match(/^(?:a\s+)?quarter\s+to\s+([a-z]+|\d{1,2})$/);
if (wm) {
    const h = HOUR_WORDS[wm[1]] ?? (/^\d{1,2}$/.test(wm[1]) ? parseInt(wm[1], 10) : null);
    if (h != null && h >= 1 && h <= 12) return valid(h === 1 ? 12 : h - 1, 45, trailingMer, false, trailingMer !== null, false, false);
}
wm = body.match(/^([a-z\s-]+?)\s+(?:minutes?\s+)?(past|to)\s+([a-z]+|\d{1,2})$/);
if (wm) {
    const mins = parseWordNum(wm[1]);
    const h = HOUR_WORDS[wm[3]] ?? (/^\d{1,2}$/.test(wm[3]) ? parseInt(wm[3], 10) : null);
    if (mins != null && mins >= 1 && mins <= 59 && h != null && h >= 1 && h <= 12) {
        return wm[2] === 'past'
            ? valid(h, mins, trailingMer, false, trailingMer !== null, false, false)
            : valid(h === 1 ? 12 : h - 1, 60 - mins, trailingMer, false, trailingMer !== null, false, false);
    }
}
wm = body.match(/^([a-z]+)\s+oclock$/);
if (wm && wm[1] in HOUR_WORDS) return valid(HOUR_WORDS[wm[1]], 0, trailingMer, false, trailingMer !== null, true, false);
wm = body.match(/^([a-z]+)\s+([a-z\s-]+)$/);
if (wm && wm[1] in HOUR_WORDS) {
    const mins = parseWordNum(wm[2]);
    if (mins != null && mins >= 0 && mins <= 59) return valid(HOUR_WORDS[wm[1]], mins, trailingMer, false, trailingMer !== null, false, false);
}
if (allowBareHour && body in HOUR_WORDS) return valid(HOUR_WORDS[body], 0, trailingMer, false, trailingMer !== null, false, false);
return null;
    }
    function parseRange(str) {
const sep = String(str || '').trim().match(/^(.+?)\s*(?:[-–—]|\b(?:to|until|till)\b)\s*(.+)$/i);
if (!sep) return null;
const marker = /[:.;]|am|pm|a\.?\s*m|p\.?\s*m|oclock|o['’]?clock|noon|midnight|half\s+past|quarter|hrs?|hours?/i;
if (!marker.test(sep[1]) && !marker.test(sep[2])) return null;
const start = parseTime(sep[1], true);
const end = parseTime(sep[2], true);
if (!start || !end) return null;
if (!start.mer && !start.is24h && end.mer && start.h <= 12 && end.h <= 12 && start.h <= end.h) start.mer = end.mer;
return { start, end };
    }
    const to24 = t => t.mer === 'p' ? (t.h % 12) + 12 : (t.mer === 'a' ? t.h % 12 : t.h);
    function compareParsed(tUser, tKey, ctx) {
if (tUser.min !== tKey.min) return false;
if (ctx && ctx.stemHasPeriod) {
    if (tUser.hadPeriod || tUser.hadOclock) return false;
    if (tUser.h >= 13 || tUser.h === 0 || tUser.is24h) return false;
    return (tUser.h % 12 || 12) === (tKey.h % 12 || 12);
}
const keyHasKnownPeriod = tKey.mer !== null || tKey.is24h;
if (!keyHasKnownPeriod) {
    return (tUser.h % 12 || 12) === (tKey.h % 12 || 12);
}
if (tUser.mer !== null || tUser.is24h || tUser.hasLeadingZero) {
    return to24(tUser) === to24(tKey);
}
return false;
    }

    const kRange = parseRange(key);
    if (kRange) {
const uRange = parseRange(user);
if (!uRange) return false;
return compareParsed(uRange.start, kRange.start, { stemHasPeriod: false }) && compareParsed(uRange.end, kRange.end, stemCtx);
    }

    const tKey = parseTime(key, !!(stemCtx && stemCtx.hasTimeCue));
    if (!tKey) return null;
    const tUser = parseTime(user, true);
    if (!tUser) return false;
    return compareParsed(tUser, tKey, stemCtx);
}

function compareDates(user, key) {
    const months = {
'jan': 1, 'january': 1, 'feb': 2, 'february': 2, 'mar': 3, 'march': 3,
'apr': 4, 'april': 4, 'may': 5, 'jun': 6, 'june': 6, 'jul': 7, 'july': 7,
'aug': 8, 'august': 8, 'sep': 9, 'september': 9, 'oct': 10, 'october': 10,
'nov': 11, 'november': 11, 'dec': 12, 'december': 12
    };
    function parseDate(str) {
const clean = str.toLowerCase()
    .replace(/(\d+)(st|nd|rd|th)/g, '$1')
    .replace(/\b(the|of)\b/g, ' ')     // "the 15th of June" → "15 june"
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
// Range check so "8.15" (a time or price) is not mistaken for a date
const valid = (d, m) => (d >= 1 && d <= 31 && m >= 1 && m <= 12) ? { d: d, m: m } : null;
// dd/mm or dd.mm or dd-mm
let match = clean.match(/^(\d{1,2})[-./](\d{1,2})$/);
if (match) return valid(parseInt(match[1]), parseInt(match[2]));
// dd/mm/yyyy
match = clean.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{2,4})$/);
if (match) return valid(parseInt(match[1]), parseInt(match[2]));
// 15 March or 15 March 2024
match = clean.match(/^(\d{1,2})\s+([a-z]+)(?:\s+\d{2,4})?$/);
if (match && months[match[2]]) return valid(parseInt(match[1]), months[match[2]]);
// March 15 or March 15, 2024
match = clean.match(/^([a-z]+)\s+(\d{1,2})(?:\s+\d{2,4})?$/);
if (match && months[match[1]]) return valid(parseInt(match[2]), months[match[1]]);
return null;
    }
    const dUser = parseDate(user);
    const dKey = parseDate(key);
    if (dUser && dKey) return dUser.d === dKey.d && dUser.m === dKey.m;
    return null;
}
return { checkAnswer, asFigures };
})();

const R = (() => {
function normalizeText(text) {
return String(text).normalize("NFKD").replace(/[\u0300-\u036f\u200b-\u200d\ufeff]/g, "").toLowerCase()
  .replace(/[-–—]/g, " ")  // Convert hyphens/dashes to spaces first
  .replace(/[.,\/#!$%\^&\*;:{}=_`~()'"\u2018\u2019\u201c\u201d\u02bc\u00a3\u20ac]/g, "")  // Remove punctuation (but not hyphens)
  .replace(/\s{2,}/g, " ")  // Collapse multiple spaces
  .trim();
}

function asFigures(text) {
  const UNITS = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
  const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
  const ORDINALS = 'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth'.split(' ');
  const word = [...UNITS, ...TENS, 'hundred', 'thousand'].sort((a, b) => b.length - a.length).join('|');
  const number = (run) => {
      let thousands = 0, n = 0;
      for (const w of run.replace(/^a /, 'one ').split(' ')) {
          if (w === 'and') continue;
          const rest = n % 100;
          if (w === 'hundred') { if (n < 1 || n > 9) return run; n *= 100; }
          else if (w === 'thousand') { if (n < 1 || thousands) return run; thousands = n * 1000; n = 0; }
          else if (TENS.includes(w)) { if (rest) return run; n += (TENS.indexOf(w) + 2) * 10; }
          else { const v = UNITS.indexOf(w) + 1; if (v > 9 ? rest : rest % 10 || rest === 10) return run; n += v; }
      }
      return String(thousands + n);
  };
  return String(text).normalize('NFKD').toLowerCase()
      .replace(/[\u0300-\u036f\u200b-\u200d\ufeff\u00ad\u00a3\u20ac$'"`\u2018\u2019\u201c\u201d\u02bc]/g, '')
      .replace(/[-\u2010-\u2015\u2212]/g, ' ')
      .replace(/\s+/g, ' ').trim()
      .replace(new RegExp('\\b(?:(' + TENS.join('|') + ') )?(' + ORDINALS.join('|') + ')\\b', 'g'), (all, ten, one) => {
          const v = ORDINALS.indexOf(one) + 1;
          if (ten && v > 9) return all;
          return (ten ? (TENS.indexOf(ten) + 2) * 10 : 0) + v + (v === 1 ? 'st' : v === 2 ? 'nd' : v === 3 ? 'rd' : 'th');
      })
      .replace(new RegExp('\\b(?:a (?=hundred|thousand))?(?:' + word + ')(?: (?:and )?(?:' + word + '))*\\b', 'g'), number)
      .replace(/per ?cent\b|%/g, ' percent')
      .replace(/(\d)[.,](?=\d{3}(?!\d))/g, (all, d) => d)
      .replace(/(\d)[,:;](?=\d)/g, (all, d) => d + '.')
      .replace(/(\d)\.0{1,2}(?![\d.])/g, (all, d) => d)
      .replace(/(^|[^\d.])\.(?=\d)/g, (all, before) => before + '0.')
      .replace(/\.(?!\d)|[^\w.\s]|_/g, '')
      .replace(/\s+/g, '');
}

function numbersDiffer(a, b) {
  if (!/\d/.test(a) || !/\d/.test(b)) return false;
  const of = (text) => (asFigures(text).match(/\d+(?:\.\d+)*/g) || []).join(' ');
  return of(a) !== of(b);
}

function isCorrect(userVal, correctVal) {
if (!correctVal || !userVal) return false;
const userRaw = String(userVal).trim();
const u = normalizeText(userVal);
const variants = String(correctVal).split('/').map(s => s.trim()).filter(Boolean);
return variants.some(v => matchVariant(userRaw, u, v));
}

function matchVariant(userRaw, u, key) {
// 0. The same answer once numbers are written one way: "three pairs" = "3 pairs", "£8.30" = "8.30"
const plain = asFigures(userRaw);
if (plain && plain === asFigures(key)) return true;
// 1. Time semantics: "8:00" matches "8.00", "8 am", "8 o'clock"
const timeMatch = compareTimes(userRaw, key);
if (timeMatch !== null) return timeMatch;
// 2. Date semantics: "15/3" matches "15 March", "March 15" matches "15.3", etc.
const dateMatch = compareDates(userRaw, key);
if (dateMatch !== null) return dateMatch;
// Different numbers are never the same answer: 2.5 is not 25
const optional = /\([^)]+\)/.test(key) ? [key.replace(/\(([^)]+)\)/g, "$1"), key.replace(/\(([^)]+)\)\s*/g, "")] : [];
if (optional.some(v => !numbersDiffer(v, userRaw) && (normalizeText(v) === u || asFigures(v) === plain))) return true;
if (numbersDiffer(key, userRaw)) return false;
// 3. Normalised equality
const k = normalizeText(key);
if (u === k) return true;
// 4. Hyphen-collapsed comparison: "week-end" vs "weekend"
if (u.replace(/\s/g, '') === k.replace(/\s/g, '')) return true;
// 5. Optional words "(the) park" → accept both "the park" and "park"
if (/\([^)]+\)/.test(key)) {
  const withOpt = normalizeText(key.replace(/\(([^)]+)\)/g, '$1'));
  const withoutOpt = normalizeText(key.replace(/\(([^)]+)\)\s*/g, ''));
  if (u === withOpt || u === withoutOpt) return true;
}
// 6. T/F/NG and Y/N shorthand for typed answers
if (k === 'true' && (u === 't' || u === 'yes' || u === 'y')) return true;
if (k === 'false' && (u === 'f' || u === 'no' || u === 'n')) return true;
if (k === 'not given' && u === 'ng') return true;
if (k === 'yes' && (u === 'y' || u === 't' || u === 'true')) return true;
if (k === 'no' && (u === 'n' || u === 'f' || u === 'false')) return true;
return false;
}

function compareTimes(user, key) {
function parseTime(str) {
  const clean = String(str).toLowerCase()
    .replace(/o['’]?\s?clock/g, 'oclock')
    .replace(/\s+/g, ' ')
    .trim();
  const valid = (h, min, mer) => (h >= 0 && h <= 23 && min >= 0 && min <= 59) ? { h, min, mer } : null;
  // 8:00 / 8.00 / 20.15, optional am/pm
  let m = clean.match(/^(\d{1,2})[:.](\d{2})\s*(am|pm|a\.m\.?|p\.m\.?)?$/);
  if (m) return valid(parseInt(m[1]), parseInt(m[2]), m[3] ? m[3][0] : null);
  // 8 am / 8am / 8 o'clock — hour only needs a time marker, otherwise "8" is just a number
  m = clean.match(/^(\d{1,2})\s*(am|pm|a\.m\.?|p\.m\.?|oclock)$/);
  if (m) return valid(parseInt(m[1]), 0, m[2] === 'oclock' ? null : m[2][0]);
  return null;
}
const tUser = parseTime(user);
const tKey = parseTime(key);
if (!tUser || !tKey) return null;
if (tUser.min !== tKey.min) return false;
const to24 = t => t.mer === 'p' ? (t.h % 12) + 12 : (t.mer === 'a' ? t.h % 12 : t.h);
if (tUser.mer && tKey.mer) return to24(tUser) === to24(tKey);
// One side lacks am/pm → ambiguous, so "8 pm" matches "8.00" but "20.00" still matches "8 pm".
if (tUser.mer || tKey.mer) return to24(tUser) % 12 === to24(tKey) % 12;
// Neither has am/pm: require exact hours — "8.50" may be a price, not a time
return tUser.h === tKey.h;
}

function compareDates(user, key) {
const months = {
  'jan': 1, 'january': 1, 'feb': 2, 'february': 2, 'mar': 3, 'march': 3,
  'apr': 4, 'april': 4, 'may': 5, 'jun': 6, 'june': 6, 'jul': 7, 'july': 7,
  'aug': 8, 'august': 8, 'sep': 9, 'september': 9, 'oct': 10, 'october': 10,
  'nov': 11, 'november': 11, 'dec': 12, 'december': 12
};
function parseDate(str) {
  const clean = str.toLowerCase()
    .replace(/(\d+)(st|nd|rd|th)/g, '$1')
    .replace(/\b(the|of)\b/g, ' ')     // "the 15th of June" → "15 june"
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Range check so "8.15" (a time or price) is not mistaken for a date
  const valid = (d, m) => (d >= 1 && d <= 31 && m >= 1 && m <= 12) ? { d: d, m: m } : null;
  // dd/mm or dd.mm or dd-mm
  let match = clean.match(/^(\d{1,2})[-./](\d{1,2})$/);
  if (match) return valid(parseInt(match[1]), parseInt(match[2]));
  // dd/mm/yyyy
  match = clean.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{2,4})$/);
  if (match) return valid(parseInt(match[1]), parseInt(match[2]));
  // 15 March or 15 March 2024
  match = clean.match(/^(\d{1,2})\s+([a-z]+)(?:\s+\d{2,4})?$/);
  if (match && months[match[2]]) return valid(parseInt(match[1]), months[match[2]]);
  // March 15 or March 15, 2024
  match = clean.match(/^([a-z]+)\s+(\d{1,2})(?:\s+\d{2,4})?$/);
  if (match && months[match[1]]) return valid(parseInt(match[2]), months[match[1]]);
  return null;
}
const dUser = parseDate(user);
const dKey = parseDate(key);
if (dUser && dKey) return dUser.d === dKey.d && dUser.m === dKey.m;
return null;
}
return { isCorrect };
})();

const P = (() => {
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

function formatCommaScore(val) {
    if (val == null) return "-";
    let s = String(val).trim();
    if (!s || s === "N/A" || s === "Pending" || s === "Pending Evaluation" || s === "Not Included") return "-";
    s = s.replace(/^below\s+/i, "");
    return s.replace(".", ",");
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

function answerTable(moduleData, from, to) {
    let rows = '';
    for (let i = from; i <= to; i++) {
        const r = getAnswerRow(moduleData, i) || { user: '', correct: '', ok: false };
        const noAnswer = !r.user || r.user === '(No Answer)';
        if (moduleData.unmarked) { // the server marks it: this copy only keeps the answers
            rows += '<tr><td class="q col-q">' + i + '</td><td class="col-ans">' + (noAnswer ? '<span class="none">&mdash;</span>' : esc(r.user)) + '</td></tr>';
            continue;
        }
        rows += '<tr class="' + (r.ok ? 'ok' : 'bad') + '">'
            + '<td class="q col-q">' + i + '</td>'
            + '<td class="col-ans">' + (noAnswer ? '<span class="none">&mdash;</span>' : esc(r.user)) + '</td>'
            + '<td class="col-key">' + (r.correct ? esc(r.correct) : '<span class="none">&mdash;</span>') + '</td>'
            + '<td class="mark col-mark">' + (r.ok ? '&#10003;' : '&#10007;') + '</td></tr>';
    }
    return '<div class="table-container"><table><thead><tr>'
        + '<th class="col-q">Q</th>'
        + '<th class="col-ans">Your Answer</th>'
        + (moduleData.unmarked ? '' : '<th class="col-key">Correct Answer</th><th class="col-mark"></th>')
        + '</tr></thead><tbody>'
        + rows + '</tbody></table></div>';
}

function moduleSection(title, moduleData, bandTable, sectionClass) {
    if (!moduleData || Object.keys(moduleData).length === 0) {
        return '<section class="module">'
            + '<div class="module-head ' + sectionClass + '"><h2>' + title + ' Module</h2></div>'
            + '<div style="padding: 24px;"><p class="none">No data recorded.</p></div>'
            + '</section>';
    }
    const total = moduleData.total || 40;
    const half = Math.ceil(total / 2);
    return '<section class="module">'
        + '<div class="module-head ' + sectionClass + '"><h2>' + title + ' Module</h2>'
        + '<div class="module-scores">'
        + (moduleData.unmarked ? '<span class="chip">Marked on the results page</span></div></div>' : '<span class="chip">Score <strong>' + (moduleData.score || 0) + ' / ' + total + '</strong></span>'
        + '<span class="chip band">Band <strong>' + bandText(bandTable, moduleData.score) + '</strong></span>'
        + '</div></div>')
        + '<div class="tables">' + answerTable(moduleData, 1, half) + answerTable(moduleData, half + 1, total) + '</div>'
        + '</section>';
}

function writingSection(w) {
    if (!w || Object.keys(w).length === 0) {
        return '<section class="module">'
            + '<div class="module-head writing"><h2>Writing Module</h2></div>'
            + '<div class="writing-padding"><p class="none">No data recorded.</p></div>'
            + '</section>';
    }
    const block = (label, text, isQuestion) =>
        '<div class="task">'
        + '<div class="task-head"><h3>' + label + '</h3>'
        + (isQuestion ? '' : '<span class="chip"><strong>' + wordCount(text) + '</strong> words</span>')
        + '</div>'
        + '<div class="task-text' + (isQuestion ? ' question' : '') + '">'
        + (text ? esc(text) : '<span class="none">No response.</span>')
        + '</div></div>';
    return '<section class="module">'
        + '<div class="module-head writing"><h2>Writing Module</h2></div>'
        + '<div class="writing-padding">'
        + block('Task 1 — Response', w.task1, false)
        + (w.task2Question ? block('Task 2 — Question', w.task2Question, true) : '')
        + block('Task 2 — Response', w.task2, false)
        + '</div></section>';
}

function buildReportHTML(data) {
    const candidate = esc(data.user.first + ' ' + data.user.last);
    const dateStr = data.when || new Date().toLocaleString();
    const hasListening = data.listening && typeof data.listening.score === 'number';
    const hasReading = data.reading && typeof data.reading.score === 'number';
    const lBand = hasListening ? bandText(LISTENING_BAND_TABLE, data.listening.score) : '-';
    const rBand = hasReading ? bandText(READING_BAND_TABLE, data.reading.score) : '-';

    // Extract writing info safely
    const wCount1 = wordCount(data.writing ? data.writing.task1 : '');
    const wCount2 = wordCount(data.writing ? data.writing.task2 : '');

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>IELTS Simulation Record — ${candidate}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
:root {
  --primary: #0f172a;
  --primary-light: #475569;
  --accent: #2563eb;
  --bg-page: #f8fafc;
  --bg-card: #ffffff;
  --border: #e2e8f0;
  --success: #15803d;
  --success-bg: #f0fdf4;
  --success-border: #bbf7d0;
  --danger: #b91c1c;
  --danger-bg: #fef2f2;
  --danger-border: #fecaca;
  --muted: #64748b;
}

* { margin: 0; padding: 0; box-sizing: border-box; }
body {
  font-family: 'Inter', -apple-system, sans-serif;
  color: var(--primary);
  background: var(--bg-page);
  padding: 40px 20px;
  line-height: 1.6;
}

.sheet {
  max-width: 960px;
  margin: 0 auto;
  background: var(--bg-card);
  border-radius: 16px;
  border: 1px solid var(--border);
  box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.05), 0 8px 10px -6px rgba(0, 0, 0, 0.05);
  padding: 48px;
}

header.report {
  border-bottom: 2px solid var(--border);
  padding-bottom: 24px;
  margin-bottom: 32px;
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 20px;
}

.brand-section h1 {
  font-size: 1.65rem;
  font-weight: 700;
  color: var(--primary);
  letter-spacing: -0.03em;
}

.brand-section .cand {
  font-size: 1.15rem;
  font-weight: 600;
  color: var(--accent);
  margin-top: 4px;
}

.meta-section {
  text-align: right;
  font-size: 0.85rem;
  color: var(--muted);
  line-height: 1.5;
}

.meta-section strong {
  color: var(--primary-light);
}

.summary {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 20px;
  margin-bottom: 40px;
}

.card {
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 20px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  background: var(--bg-page);
  position: relative;
  overflow: hidden;
}

.card::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 4px;
  background: var(--border);
}

.card.listening-card::before { background: var(--accent); }
.card.reading-card::before { background: #0ea5e9; }
.card.writing-card::before { background: #8b5cf6; }

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}

.card-title {
  font-size: 0.8rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.card-body {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
}

.score-display {
  font-size: 1.5rem;
  font-weight: 700;
  color: var(--primary);
}

.score-display span {
  font-size: 0.9rem;
  font-weight: 500;
  color: var(--muted);
}

.band-badge {
  background: var(--accent);
  color: #fff;
  border-radius: 8px;
  padding: 6px 14px;
  text-align: center;
  box-shadow: 0 4px 6px -1px rgba(37, 99, 235, 0.15);
}

.card.reading-card .band-badge {
  background: #0ea5e9;
  box-shadow: 0 4px 6px -1px rgba(14, 165, 233, 0.15);
}

.band-badge small {
  display: block;
  font-size: 0.6rem;
  text-transform: uppercase;
  font-weight: 600;
  letter-spacing: 0.05em;
  opacity: 0.9;
}

.band-badge strong {
  font-size: 1.3rem;
  font-weight: 700;
}

.writing-summary-info {
  font-size: 0.85rem;
  color: var(--primary-light);
  font-weight: 500;
  line-height: 1.4;
}

.module {
  margin-bottom: 40px;
  border: 1px solid var(--border);
  border-radius: 12px;
  overflow: hidden;
  background: #fff;
}

.module-head {
  background: var(--bg-page);
  padding: 16px 24px;
  border-bottom: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}

.module-head h2 {
  font-size: 1.1rem;
  font-weight: 700;
  color: var(--primary);
  display: flex;
  align-items: center;
  gap: 8px;
}

.module-head h2::before {
  content: '';
  display: inline-block;
  width: 4px;
  height: 18px;
  background: var(--accent);
  border-radius: 2px;
}

.module-head.reading h2::before { background: #0ea5e9; }
.module-head.writing h2::before { background: #8b5cf6; }

.module-scores {
  display: flex;
  gap: 10px;
}

.chip {
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 4px 12px;
  font-size: 0.8rem;
  font-weight: 500;
  color: var(--primary-light);
  background: #fff;
}

.chip strong {
  color: var(--primary);
}

.chip.band {
  border-color: #bfdbfe;
  background: #eff6ff;
  color: #1d4ed8;
}

.module-head.reading .chip.band {
  border-color: #bae6fd;
  background: #f0f9ff;
  color: #0369a1;
}

.tables {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 24px;
  padding: 24px;
  align-items: start;
}

.table-container {
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.82rem;
  table-layout: fixed;
}

th {
  background: var(--bg-page);
  text-align: left;
  color: var(--muted);
  font-size: 0.65rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
}

th.col-q, td.col-q { width: 12%; text-align: center; }
th.col-ans, td.col-ans { width: 41%; }
th.col-key, td.col-key { width: 41%; }
th.col-mark, td.col-mark { width: 6%; text-align: center; }

td {
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  word-break: break-word;
  vertical-align: middle;
}

tr:last-child td {
  border-bottom: none;
}

td.q {
  font-weight: 600;
  color: var(--muted);
  text-align: center;
}

td.mark {
  text-align: center;
  font-weight: 700;
  font-size: 0.9rem;
}

tr.ok td {
  background: var(--success-bg);
}

tr.ok td.mark {
  color: var(--success);
}

tr.bad td {
  background: var(--danger-bg);
}

tr.bad td.mark {
  color: var(--danger);
}

.none {
  color: var(--muted);
  font-style: italic;
}

.writing-padding {
  padding: 24px;
}

.task {
  margin-bottom: 24px;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}

.task:last-child {
  margin-bottom: 0;
}

.task-head {
  background: var(--bg-page);
  padding: 12px 18px;
  border-bottom: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.task-head h3 {
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--primary);
}

.task-text {
  padding: 18px;
  white-space: pre-wrap;
  font-size: 0.88rem;
  line-height: 1.6;
  color: var(--primary-light);
}

.task-text.question {
  background: #fafaf9;
  color: #57534e;
  font-style: italic;
  border-left: 3px solid #d6d3d1;
}

footer {
  text-align: center;
  color: var(--muted);
  font-size: 0.75rem;
  margin-top: 40px;
  border-top: 1px solid var(--border);
  padding-top: 20px;
}

@media print {
  body { background: #fff; padding: 0; }
  .sheet { box-shadow: none; border-radius: 0; padding: 0; border: none; max-width: none; }
  tr { page-break-inside: avoid; }
  .module { page-break-inside: avoid; border-radius: 0; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}

@media (max-width: 768px) {
  .summary { grid-template-columns: 1fr; gap: 16px; }
  .tables { grid-template-columns: 1fr; gap: 16px; }
}
</style>
</head>
<body>
<div class="sheet">
  <header class="report">
    <div class="brand-section">
<h1>IELTS Simulation Result Record</h1>
<div class="cand">${candidate}</div>
    </div>
    <div class="meta-section">
Candidate No: <strong>${esc(data.user.candidateNumber)}</strong><br>
Test ID: <strong>${esc(data.testID)}</strong><br>
Date: <strong>${esc(dateStr)}</strong>
    </div>
  </header>
  
  <div class="summary">
    <div class="card listening-card">
<div class="card-header">
<span class="card-title">Listening Module</span>
</div>
<div class="card-body">
${data.listening && data.listening.unmarked ? '<div class="score-display"><span>Marked on the results page</span></div>' : `<div class="score-display">${hasListening ? data.listening.score : '-'} <span>/ 40</span></div>
<div class="band-badge"><small>Band</small><strong>${lBand}</strong></div>`}
</div>
    </div>
    
    <div class="card reading-card">
<div class="card-header">
<span class="card-title">Reading Module</span>
</div>
<div class="card-body">
${data.reading && data.reading.unmarked ? '<div class="score-display"><span>Marked on the results page</span></div>' : `<div class="score-display">${hasReading ? data.reading.score : '-'} <span>/ 40</span></div>
<div class="band-badge"><small>Band</small><strong>${rBand}</strong></div>`}
</div>
    </div>
    
    <div class="card writing-card">
<div class="card-header">
<span class="card-title">Writing Module</span>
</div>
<div class="card-body">
<div class="writing-summary-info">
  Task 1: <strong>${wCount1}</strong> words<br>
  Task 2: <strong>${wCount2}</strong> words
</div>
</div>
    </div>
  </div>
  
  ${moduleSection('Listening', data.listening, LISTENING_BAND_TABLE, 'listening')}
  ${moduleSection('Reading', data.reading, READING_BAND_TABLE, 'reading')}
  ${writingSection(data.writing)}
  
  <footer>Generated by IELTS Simulator — open this file in a browser and press Ctrl+P to print or save as PDF</footer>
</div>
</body>
</html>`;
}

function sanitize(str) {
    return str.replace(/[^a-z0-9]/gi, '_').substring(0, 15);
}
return { bandText, formatCommaScore, buildReportHTML, sanitize, LISTENING_BAND_TABLE, READING_BAND_TABLE };
})();

const NO_CLOCK = { stemHasPeriod: false, stemPeriod: null, hasTimeCue: false };

// key: {"1": "answer/other answer", ...}. answers: {"1": "what was typed", ...}.
// hints (Listening): multi = questions marked together in any order, time = the words around a
// blank that say am or pm (see platform/src/bank/hints.js).
export function markModule(module, key, answers, hints) {
  const rows = [], said = (q) => String(answers && answers[q] != null ? answers[q] : "");
  if (module === "reading") {
    for (let i = 1; i <= 40; i++) rows.push({ q: i, user: said(i), correct: key[i], ok: R.isCorrect(said(i), key[i]) });
  } else {
    const multi = (hints && hints.multi) || [], time = (hints && hints.time) || {}, together = new Set();
    for (const slots of multi) {
      const sets = slots.map((s) => String(key[s] || "").split("/").map((x) => x.trim().toUpperCase()).filter(Boolean)), used = new Set();
      for (const s of slots) {
        together.add(String(s));
        const mine = said(s).trim().toUpperCase(), k = mine ? sets.findIndex((set, n) => !used.has(n) && set.includes(mine)) : -1;
        if (k >= 0) used.add(k);
        rows.push({ q: Number(s), user: said(s), correct: key[s] || "", ok: k >= 0 });
      }
    }
    for (let i = 1; i <= 40; i++) {
      if (together.has(String(i))) continue;
      const t = time[i], ctx = t ? { stemHasPeriod: !!t.p, stemPeriod: t.p || null, hasTimeCue: true } : NO_CLOCK;
      const ok = !!key[i] && String(key[i]).split("/").map((s) => s.trim()).filter(Boolean).some((p) => L.checkAnswer(said(i), p, ctx));
      rows.push({ q: i, user: said(i), correct: key[i], ok });
    }
    rows.sort((a, b) => a.q - b.q);
  }
  // Two blanks next to each other with the same list of answers ("in any order"): each answer
  // counts once, so the same word in both blanks gets one mark. Letters are left out: a box cannot
  // be ticked twice, and two questions in a row can both have the answers B and D.
  const list = (k) => [...new Set(String(k || "").split("/").map(L.asFigures).filter(Boolean))].sort().join("/");
  for (let i = 0; i < rows.length; i++) {
    const mine = list(rows[i].correct);
    if (!rows[i].ok || !mine.includes("/") || /^[a-z](\/[a-z])*$/.test(mine)) continue;
    for (let j = i - 1; j >= 0 && list(rows[j].correct) === mine; j--) {
      if (rows[j].ok && L.asFigures(rows[j].user) === L.asFigures(rows[i].user)) { rows[i].ok = false; break; }
    }
  }
  const score = rows.filter((r) => r.ok).length;
  return { score, rows, band: P.formatCommaScore(P.bandText(module === "listening" ? P.LISTENING_BAND_TABLE : P.READING_BAND_TABLE, score)) };
}

// The same file the test page used to make. when: the time on the candidate's computer.
export function reportHtml({ cn, first, last, testId, listening, reading, writing, when }) {
  const l = listening && { score: listening.score, total: 40, answers: listening.rows.map((r) => ({ question: r.q, user: r.user || "(No Answer)", correct: r.correct || "", isCorrect: r.ok })) };
  const r = reading && { score: reading.score, total: 40, breakdown: Object.fromEntries(reading.rows.map((x) => [x.q, { userAnswer: x.user, correctAnswer: x.correct, isCorrect: x.ok }])) };
  return P.buildReportHTML({ user: { first, last, candidateNumber: cn }, testID: testId, listening: l || {}, reading: r || {}, writing: writing || {}, when });
}
export const fileSafe = (s) => P.sanitize(s);
