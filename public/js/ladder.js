// Shared game logic — imported by the browser (app.js, admin.js) and the Worker.

// Line №1. Set 30 days before the archive opened so every archive day has a number.
export const LAUNCH_DATE = "2026-11-04";
export const ARCHIVE_DAYS = 30; // past days a player can still ride
export const DEFAULT_PER_DAY = 3;
export const MAX_PER_DAY = 12;

// ---- Scoring -------------------------------------------------------------
// Higher is better. Each journey starts at 1,000 and loses points for every second
// on the clock and every stop beyond par. The day's score is the sum.
// If these change, bump SCORING_VERSION and add a migration that rescores stored
// results (see migrations/0004_higher_is_better.sql).
export const SCORING = {
  base: 1000,          // a perfect, instant run
  perExtraStop: 150,   // lost for every stop beyond par
  perSecond: 3,        // lost for every second on the clock
  floor: 50,           // finishing always earns something
};
export const SCORING_VERSION = 3; // 1 = original, 2 = lower-is-better, 3 = higher-is-better again

export function scoreJourney({ steps, par, ms }) {
  const extra = Math.max(0, steps - par);
  const raw = SCORING.base - SCORING.perExtraStop * extra - SCORING.perSecond * (ms / 1000);
  return Math.max(SCORING.floor, Math.round(raw));
}

// ---- Words ---------------------------------------------------------------
export function buildLexicon(json) {
  const lex = {};
  for (const n of [4, 5]) {
    const split = (s) => (s ? s.split(" ") : []);
    lex[n] = {
      valid: new Set(split(json[n].valid)),
      known: new Set(split(json[n].known)),
      common: split(json[n].common),
    };
  }
  return lex;
}

export const isWordShape = (w) => typeof w === "string" && /^[a-z]{4,5}$/.test(w);

export function lettersChanged(a, b) {
  if (a.length !== b.length) return -1;
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

const ALPHA = "abcdefghijklmnopqrstuvwxyz";
export function neighbours(word, set) {
  const out = [];
  for (let i = 0; i < word.length; i++) {
    for (const c of ALPHA) {
      if (c === word[i]) continue;
      const w = word.slice(0, i) + c + word.slice(i + 1);
      if (set.has(w)) out.push(w);
    }
  }
  return out;
}

// Breadth-first distances from `start` through words in `set`.
export function distances(start, set, maxDepth = 12) {
  const dist = new Map([[start, 0]]);
  let frontier = [start];
  for (let d = 1; d <= maxDepth && frontier.length; d++) {
    const next = [];
    for (const w of frontier) for (const n of neighbours(w, set)) {
      if (!dist.has(n)) { dist.set(n, d); next.push(n); }
    }
    frontier = next;
  }
  return dist;
}

export function shortestPath(start, end, set) {
  if (start === end) return [start];
  const prev = new Map([[start, null]]);
  let frontier = [start];
  while (frontier.length) {
    const next = [];
    for (const w of frontier) for (const n of neighbours(w, set)) {
      if (prev.has(n)) continue;
      prev.set(n, w);
      if (n === end) {
        const path = [n];
        let p = w;
        while (p) { path.unshift(p); p = prev.get(p); }
        return path;
      }
      next.push(n);
    }
    frontier = next;
  }
  return null;
}

// Analyse a start/end pair: par uses familiar words; "full" uses the whole dictionary.
export function analysePair(lex, start, end) {
  start = String(start || "").toLowerCase().trim();
  end = String(end || "").toLowerCase().trim();
  const problems = [];
  if (!isWordShape(start) || !isWordShape(end)) problems.push("Words must be 4 or 5 letters, a–z only.");
  else if (start.length !== end.length) problems.push("Start and end must be the same length.");
  else if (start === end) problems.push("Start and end must differ.");
  if (problems.length) return { ok: false, start, end, problems };
  const L = lex[start.length];
  if (!L.valid.has(start)) problems.push(`"${start}" isn't in the dictionary.`);
  if (!L.valid.has(end)) problems.push(`"${end}" isn't in the dictionary.`);
  if (problems.length) return { ok: false, start, end, problems };
  const knownSet = new Set(L.known); knownSet.add(start); knownSet.add(end);
  const knownPath = shortestPath(start, end, knownSet);
  const fullPath = shortestPath(start, end, L.valid);
  if (!fullPath) return { ok: false, start, end, problems: ["No ladder connects these words."] };
  const parPath = knownPath || fullPath;
  return {
    ok: true, start, end, length: start.length,
    par: parPath.length - 1,
    parPath,
    fullPar: fullPath.length - 1,
    fullPath,
    familiar: !!knownPath,
  };
}

// Check a player's ladder. Returns { ok, steps } or { ok:false, reason }.
export function checkPath(lex, path, start, end) {
  if (!Array.isArray(path) || path.length < 2 || path.length > 60) return { ok: false, reason: "bad path" };
  if (path[0] !== start || path[path.length - 1] !== end) return { ok: false, reason: "wrong endpoints" };
  const L = lex[start.length];
  const seen = new Set();
  for (let i = 0; i < path.length; i++) {
    const w = path[i];
    if (!isWordShape(w) || w.length !== start.length) return { ok: false, reason: `bad word ${w}` };
    if (i > 0 && !L.valid.has(w)) return { ok: false, reason: `not a word: ${w}` };
    if (i > 0 && lettersChanged(path[i - 1], w) !== 1) return { ok: false, reason: `not one letter: ${path[i - 1]}→${w}` };
    if (seen.has(w)) return { ok: false, reason: `repeat: ${w}` };
    seen.add(w);
  }
  return { ok: true, steps: path.length - 1 };
}

// ---- Daily generation ------------------------------------------------------
export function seededRandom(seedStr) {
  let h = 1779033703 ^ seedStr.length;
  for (let i = 0; i < seedStr.length; i++) {
    h = Math.imul(h ^ seedStr.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The day's shape: 4-letter journeys first, getting longer, then 5-letter ones.
export function dayPlan(count) {
  const plan = [];
  const fours = Math.ceil(count / 2);
  for (let i = 0; i < count; i++) {
    const length = i < fours ? 4 : 5;
    const k = length === 4 ? i : i - fours;
    const span = length === 4 ? fours : count - fours;
    const t = span > 1 ? k / (span - 1) : 0;
    const par = length === 4 ? 3 + Math.round(t * 2) : 4 + Math.round(t * 2);
    plan.push({ length, par });
  }
  return plan;
}

// Build-time: every (start, end) common-word pair whose shortest ladder through
// familiar words equals the shortest ladder through the whole dictionary.
// Returns { 4: { 3: [[start,end],...], 4: [...] }, 5: {...} }.
export function buildPairBank(lex, { minPar = 3, maxPar = 7, perBucket = 600, seed = "bank" } = {}) {
  const rnd = seededRandom(seed);
  const bank = {};
  for (const n of [4, 5]) {
    const L = lex[n];
    const buckets = {};
    for (const start of L.common) {
      const known = distances(start, L.known, maxPar);
      const full = distances(start, L.valid, maxPar);
      for (const end of L.common) {
        const d = known.get(end);
        if (end <= start || d === undefined || d < minPar || full.get(end) !== d) continue;
        (buckets[d] ||= []).push(rnd() < 0.5 ? [start, end] : [end, start]);
      }
    }
    for (const d of Object.keys(buckets)) {
      const arr = buckets[d];
      for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
      buckets[d] = arr.slice(0, perBucket);
    }
    bank[n] = buckets;
  }
  return bank;
}

// Runtime: pick the day's journeys from the pair bank — cheap and deterministic per date.
export function generateDay(bank, date, count) {
  const rnd = seededRandom("speedle:" + date);
  const used = new Set();
  const out = [];
  for (const { length, par } of dayPlan(count)) {
    let chosen = null;
    for (const want of [par, par - 1, par + 1, par + 2]) {
      const pool = bank[length][want] || [];
      for (let tries = 0; tries < 50 && pool.length && !chosen; tries++) {
        const [start, end] = pool[Math.floor(rnd() * pool.length)];
        if (!used.has(start) && !used.has(end)) chosen = { start, end, par: want };
      }
      if (chosen) break;
    }
    if (!chosen) throw new Error(`could not generate ${length}-letter journey for ${date}`);
    used.add(chosen.start); used.add(chosen.end);
    out.push(chosen);
  }
  return out;
}

// ---- Dates -----------------------------------------------------------------
export function dayNumber(date) {
  return Math.round((Date.parse(date + "T00:00:00Z") - Date.parse(LAUNCH_DATE + "T00:00:00Z")) / 86400000) + 1;
}
export function addDays(date, n) {
  return new Date(Date.parse(date + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
}
export function localDateString(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---- Results -------------------------------------------------------------------
// Check a finished day against its journeys (rows: {start, end, par}) and score it.
// Used by the Worker for submissions.
export function buildResult(lex, rows, journeys) {
  let score = 0, steps = 0, par = 0, ms = 0;
  const detail = [];
  for (let i = 0; i < rows.length; i++) {
    const j = journeys[i] || {};
    const p = Array.isArray(j.path) ? j.path.map((w) => String(w).toLowerCase()) : null;
    const check = checkPath(lex, p, rows[i].start, rows[i].end);
    if (!check.ok) return { error: `Journey ${i + 1}: ${check.reason}` };
    // Wall-clock time is measured by the client; floor it at a humanly possible pace.
    const jms = Math.max(Math.round(Number(j.ms) || 0), check.steps * 600);
    const s = scoreJourney({ steps: check.steps, par: rows[i].par, ms: jms });
    detail.push({ idx: i, path: p, steps: check.steps, ms: jms, score: s });
    score += s; steps += check.steps; par += rows[i].par; ms += jms;
  }
  return { score, steps, par, ms, detail };
}
