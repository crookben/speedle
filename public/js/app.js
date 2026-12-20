import {
  buildLexicon, lettersChanged, scoreJourney, SCORING, SCORING_VERSION, localDateString,
  addDays, dayNumber, LAUNCH_DATE, ARCHIVE_DAYS,
} from "./ladder.js";
import { createScene } from "./scene.js";
import { initSocial, setUser, mountResultsBoard } from "./social.js";

const $ = (s, el = document) => el.querySelector(s);
const view = $("#view");
const params = new URLSearchParams(location.search);
const PREVIEW = params.get("preview") === "1";
const TODAY = localDateString();
const TOMORROW = addDays(TODAY, 1);
const ARCHIVE_FROM = [addDays(TODAY, -ARCHIVE_DAYS), LAUNCH_DATE].sort()[1];
const DATE = (() => {
  const d = params.get("date");
  if (!d || d === TODAY) return TODAY;
  if (PREVIEW || (/^\d{4}-\d{2}-\d{2}$/.test(d) && d >= ARCHIVE_FROM && d < TODAY)) return d;
  history.replaceState(null, "", "/"); // outside the archive (or not open yet): today's line
  return TODAY;
})();
const IS_ARCHIVE = !PREVIEW && DATE !== TODAY;
const STORE_KEY = `speedle:v1:${DATE}`;
const theDay = IS_ARCHIVE ? "that day's" : "today's";

// Progress carried over from the old *.workers.dev address (see moved.js). Only taken by a browser that has no speedle data here yet, and rebuilt
// field by field so nothing unexpected from a crafted link is ever stored or rendered.
(function importCarried() {
  if (!location.hash.startsWith("#carry=")) return;
  const raw = location.hash.slice(7);
  history.replaceState(null, "", location.pathname + location.search);
  if (localStorage.getItem("speedle:player")) return;
  let data;
  try { data = JSON.parse(decodeURIComponent(raw)); } catch { return; }
  if (!data || typeof data !== "object") return;
  const num = (n) => (Number.isFinite(n) ? n : null);
  const cleanDay = (raw) => {
    const s = JSON.parse(raw);
    if (!s || s.v !== 1 || !Array.isArray(s.journeys) || s.journeys.length > 12 || typeof s.sig !== "string") return null;
    const journeys = s.journeys.map((j) => ({
      path: Array.isArray(j?.path) ? j.path.filter((w) => /^[a-z]{4,5}$/.test(w)).slice(0, 60) : [],
      startedAt: num(j?.startedAt), finishedAt: num(j?.finishedAt),
      pausedMs: num(j?.pausedMs), pausedAt: num(j?.pausedAt),
    }));
    if (journeys.some((j) => !j.path.length)) return null;
    return {
      v: 1, sig: s.sig.slice(0, 400),
      phase: ["home", "play", "arrived", "done"].includes(s.phase) ? s.phase : "home",
      cur: Number.isInteger(s.cur) && s.cur >= 0 && s.cur < journeys.length ? s.cur : 0,
      result: s.result ? { recorded: !!s.result.recorded } : null,
      submitError: false, journeys,
      ...(Number.isFinite(s.score) ? { score: s.score } : {}),
    };
  };
  for (const [k, v] of Object.entries(data)) {
    if (typeof v !== "string") continue;
    try {
      if (k === "speedle:player" && /^[a-zA-Z0-9-]{8,64}$/.test(v)) localStorage.setItem(k, v);
      else if (k === "speedle:seenHow") localStorage.setItem(k, "1");
      else if (/^speedle:v1:\d{4}-\d{2}-\d{2}$/.test(k)) { const day = cleanDay(v); if (day) localStorage.setItem(k, JSON.stringify(day)); }
    } catch {}
  }
})();

const player = (() => {
  let id = localStorage.getItem("speedle:player");
  if (!id) { id = crypto.randomUUID(); localStorage.setItem("speedle:player", id); }
  return id;
})();

let lex, day, state, scene;
let me = { user: null, history: {} }; // the signed-in rider and their recorded scores, from /api/me
let input = "";
let rafId = 0;
let busy = false;

// ---------- helpers ----------
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pad2 = (n) => String(n).padStart(2, "0");
function fmt(ms, tenths = false) {
  ms = Math.max(0, ms);
  const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000);
  const base = `${m}:${pad2(s)}`;
  return tenths ? `${base}<span class="tenths">.${Math.floor((ms % 1000) / 100)}</span>` : base;
}
const dateLabel = new Date(DATE + "T12:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

let toastT;
function toast(msg, err = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("err", err);
  // As a popover the toast sits in the top layer, so it shows above an open sheet.
  if (t.showPopover) { try { t.hidePopover(); } catch {} t.showPopover(); }
  requestAnimationFrame(() => t.classList.add("show"));
  clearTimeout(toastT);
  toastT = setTimeout(() => {
    t.classList.remove("show");
    toastT = setTimeout(() => { try { t.hidePopover?.(); } catch {} }, 300);
  }, err ? 3200 : 1600);
}

function tilesHTML(word, { len, ghost = "", changedAt = -1, target = "", cls = "", cursor = -1 } = {}) {
  const n = len || word.length;
  let h = `<span class="tiles">`;
  for (let i = 0; i < n; i++) {
    const ch = word[i];
    const c = ["tile", cls];
    if (ch && i === changedAt) c.push("changed");
    if (ch && target && target[i] === ch) c.push("match");
    if (i === cursor) c.push("cursor");
    const inner = ch ? esc(ch) : ghost[i] ? `<span class="ghostl">${esc(ghost[i])}</span>` : "";
    h += `<span class="${c.filter(Boolean).join(" ")}">${inner}</span>`;
  }
  return h + `</span>`;
}
const changedIndex = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return i; return -1; };

// Split-flap flip: the tile folds away, and the new letter and state appear at the
// midpoint (when the tile is edge-on), so nothing changes while it's visible.
const FLIP_MID = 200;
function flipTile(tile, letter, classes = "", delay = 0) {
  return setTimeout(() => {
    if (!tile.isConnected) return;
    tile.classList.remove("flip");
    void tile.offsetWidth;
    tile.classList.add("flip");
    setTimeout(() => {
      tile.textContent = letter;
      tile.className = `tile flip ${classes}`.trim();
    }, FLIP_MID);
  }, delay);
}
const tileState = (word, target, i, changed) =>
  [target && target[i] === word[i] ? "match" : "", changed ? "changed" : ""].filter(Boolean).join(" ");

// ---------- state ----------
function freshState() {
  return {
    v: 1, phase: "home", cur: 0, result: null, submitError: false,
    sig: day.journeys.map((j) => j.start + j.end).join(","),
    journeys: day.journeys.map((j) => ({ path: [j.start], startedAt: null, finishedAt: null })),
  };
}
function loadState() {
  if (PREVIEW) return freshState();
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && s.v === 1 && s.sig === day.journeys.map((j) => j.start + j.end).join(",")) return s;
  } catch {}
  return freshState();
}
const save = () => { if (!PREVIEW) localStorage.setItem(STORE_KEY, JSON.stringify(state)); };
const curJ = () => day.journeys[state.cur];
const curS = () => state.journeys[state.cur];
const lastWord = () => { const p = curS().path; return p[p.length - 1]; };
// A journey's clock stops while the tab is hidden (switched away, minimised, closed):
// pausedAt marks when it stopped, pausedMs adds up all the time spent away.
const elapsed = (s) => (s.finishedAt || s.pausedAt || Date.now()) - (s.startedAt || Date.now()) - (s.pausedMs || 0);
const ridingNow = () => (state?.phase === "play" && curS().startedAt && !curS().finishedAt ? curS() : null);
function pauseClock() {
  const s = ridingNow();
  if (!s || s.pausedAt) return;
  s.pausedAt = Date.now();
  save();
}
function resumeClock() {
  const s = ridingNow();
  if (!s || !s.pausedAt || document.hidden) return;
  s.pausedMs = (s.pausedMs || 0) + Math.max(0, Date.now() - s.pausedAt);
  s.pausedAt = null;
  save();
}
document.addEventListener("visibilitychange", () => (document.hidden ? pauseClock() : resumeClock()));
const completed = () => state.journeys.filter((s) => s.finishedAt).length;
const journeyScore = (i) => {
  const s = state.journeys[i];
  return scoreJourney({ steps: s.path.length - 1, par: day.journeys[i].par, ms: elapsed(s) });
};

// ---------- accounts ----------
async function loadMe() {
  try {
    const r = await fetch("/api/me");
    me = r.ok ? await r.json() : { user: null };
  } catch { me = { user: null }; }
  me.history ||= {};
  setUser(me.user);
}

// Signed in, and this day was finished on another device: show it finished here too.
async function restoreFromServer() {
  if (PREVIEW || !me.user || me.history[DATE] === undefined || state.phase === "done") return false;
  try {
    const r = await fetch(`/api/stats?date=${DATE}&player=${player}`);
    if (!r.ok) return false;
    const stats = await r.json();
    const detail = stats.you?.detail;
    if (!Array.isArray(detail) || detail.length !== day.journeys.length) return false;
    state = {
      ...freshState(), phase: "done", cur: day.journeys.length - 1, result: { stats, recorded: true }, score: stats.you.score,
      journeys: detail.map((j) => ({ path: j.path, startedAt: 1, finishedAt: 1 + j.ms, pausedMs: 0 })),
    };
    save();
    return true;
  } catch { return false; }
}

// After signing in: give the account this device's anonymous results (for days it has
// none of its own), then pick up anything played on other devices.
async function afterSignIn(profileOnly = false) {
  if (!profileOnly && !PREVIEW) {
    await fetch("/api/claim", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ player }) }).catch(() => {});
  }
  await loadMe();
  if (profileOnly || !state) return;
  if (await restoreFromServer()) { scene.moveTo(completed()); route(); return; }
  if (state.phase === "done") { renderResults(false); refreshStats(); }
}
async function afterSignOut() {
  me = { user: null, history: {} };
  setUser(null);
  if (state?.phase === "done") renderResults(false);
}

// ---------- boot ----------
async function boot() {
  scene = createScene($("#scene"));
  fillHowTo();
  initSocial({
    esc, toast, fmt, date: DATE, dateLabel,
    get dayNumber() { return day?.number ?? dayNumber(DATE); },
    onSignIn: afterSignIn, onSignOut: afterSignOut,
  });
  const meLoaded = loadMe();
  try {
    const [w, d] = await Promise.all([
      fetch("/data/words.json").then((r) => r.json()),
      fetch(`/api/daily?date=${DATE}`).then(async (r) => {
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Couldn't load this line.");
        return r.json();
      }),
    ]);
    lex = buildLexicon(w);
    day = d;
  } catch (e) {
    view.innerHTML = `<section class="panel narrow"><p class="eyebrow">Signal failure</p><h1 class="hero-title" style="font-size:44px">The line's down.</h1><p class="lede">${esc(e.message)}</p><button class="cta" id="reload">Try again</button></section>`;
    $("#reload").onclick = () => location.reload();
    return;
  }
  state = loadState();
  await meLoaded;
  await restoreFromServer();
  scene.setLine(day.journeys.length, completed());
  document.addEventListener("keydown", onKey);
  route();
  if (!PREVIEW && !localStorage.getItem("speedle:seenHow") && state.phase === "home") {
    localStorage.setItem("speedle:seenHow", "1");
    setTimeout(() => { if (!document.querySelector("dialog[open]")) $("#howto").showModal(); }, 500); // not over a club invite
  }
}

// "compact" shrinks the scene so the card fits the screen; "playing" also locks the game card to the viewport.
function setBodyMode() {
  document.body.classList.toggle("compact", state.phase !== "home");
  document.body.classList.toggle("playing", state.phase === "play");
}

function route() {
  cancelAnimationFrame(rafId);
  setBodyMode();
  if (state.phase === "home") renderHome();
  else if (state.phase === "play") renderPlay();
  else if (state.phase === "arrived") renderArrived();
  else renderResults();
}

// ---------- home ----------
let heroTimer;
function renderHome() {
  const n = day.journeys.length;
  const mins = Math.max(1, Math.round(n * 0.75));
  const rows = day.journeys.map((j, i) => {
    const s = state.journeys[i];
    const done = !!s.finishedAt;
    const flap = (w) => `<span class="flap${done ? "" : " hidden"}">${[...w].map((c) => `<i>${done ? esc(c.toUpperCase()) : "·"}</i>`).join("")}</span>`;
    const status = done ? `<span class="status arrived">ARR ${fmt(elapsed(s))}</span>`
      : i === completed() ? `<span class="status boarding">BOARDING</span>` : `<span class="status waiting">ON TIME</span>`;
    return `<div class="board-row"><span class="n">${pad2(i + 1)}</span>
      <span class="route">${flap(j.start)}<span class="arrow">→</span>${flap(j.end)}</span>
      <span class="meta">${j.length} LETTERS · PAR ${j.par}</span>${status}</div>`;
  }).join("");
  view.innerHTML = `
    <section class="panel home">
      <div class="home-main">
        ${PREVIEW ? `<p class="eyebrow" style="color:var(--mint)">Preview mode · nothing is saved</p>` : ""}
        <p class="eyebrow">Line <b>№${day.number}</b> · ${esc(dateLabel)}${IS_ARCHIVE ? ` <span class="arch-tag">Archive</span>` : ""}</p>
        <h1 class="hero-title">
          <span class="row">Get from <span id="heroA"></span></span>
          <span class="row"><span class="to">to</span> <span id="heroB"></span></span>
        </h1>
        <p class="lede">Change one letter per stop, and every stop has to be a real word. Use as few stops as you can, as fast as you can. The clock only stops if you leave the tab.</p>
      </div>
      <div class="board home-board" aria-label="Today's departures">
        <div class="board-head"><span>№</span><span>${IS_ARCHIVE ? "THE DAY'S ROUTES" : "TODAY'S ROUTES"}</span><span class="meta">DETAILS</span><span class="clock" id="clock"></span></div>
        ${rows}
      </div>
      <div class="cta-row home-cta">
        <button class="cta" id="go">
          <span>${completed() ? "Continue" : "Depart"}<small>${plural(n, "journey")} · about ${mins} min</small></span>
          <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
        </button>
        <span class="cta-hint">or press <kbd>Enter</kbd> · <button class="linkbtn" data-cal>${IS_ARCHIVE ? "other days" : "past days"}</button></span>
      </div>
    </section>`;
  $("#go").onclick = depart;
  startHero();
  const tick = () => {
    const c = $("#clock");
    if (!c) return;
    const d = new Date();
    c.textContent = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  };
  tick();
  clearInterval(heroTick); heroTick = setInterval(tick, 1000);
}
let heroTick;

const HERO = [["cold", "cord", "word", "ward", "warm"], ["lead", "head", "held", "hold", "gold"], ["head", "heal", "teal", "tell", "tall", "tail"]];
// The headline plays a real ladder on persistent tiles: only the changed tile flips,
// its letter and highlight swap mid-flip, and the finished word settles into mint.
function startHero() {
  clearTimeout(heroTimer);
  const a = $("#heroA"), b = $("#heroB");
  a.innerHTML = tilesHTML("", { len: 4 });
  b.innerHTML = tilesHTML("", { len: 4 });
  const A = [...a.querySelectorAll(".tile")], B = [...b.querySelectorAll(".tile")];
  let li = 0;
  const run = (ladder) => {
    const target = ladder[ladder.length - 1];
    A.forEach((t, i) => flipTile(t, ladder[0][i], tileState(ladder[0], target, i, false), i * 90));
    B.forEach((t, i) => flipTile(t, target[i], "", 200 + i * 90));
    let si = 1;
    const step = () => {
      if (!a.isConnected) return;
      const prev = ladder[si - 1], w = ladder[si], ci = changedIndex(prev, w);
      A.forEach((t, i) => { if (i !== ci) setTimeout(() => t.classList.remove("changed"), FLIP_MID); });
      flipTile(A[ci], w[ci], tileState(w, target, ci, true));
      if (si < ladder.length - 1) { si++; heroTimer = setTimeout(step, 1100); return; }
      heroTimer = setTimeout(() => {
        A.forEach((t, i) => flipTile(t, w[i], "done", i * 80));
        B.forEach((t, i) => flipTile(t, target[i], "done", 120 + i * 80));
        heroTimer = setTimeout(() => { if (a.isConnected) { li = (li + 1) % HERO.length; run(HERO[li]); } }, 2600);
      }, 800);
    };
    heroTimer = setTimeout(step, 1800);
  };
  run(HERO[li]);
}

function depart() {
  clearTimeout(heroTimer); clearInterval(heroTick);
  if (state.phase === "done") return route();
  state.cur = completed();
  if (state.cur >= day.journeys.length) { state.phase = "done"; save(); return finish(); }
  if (!curS().startedAt) curS().startedAt = Date.now();
  state.phase = "play";
  save();
  route();
}

// ---------- play ----------
function renderPlay() {
  resumeClock(); // back from a closed or hidden tab
  const j = curJ();
  const n = day.journeys.length;
  view.innerHTML = `
    <section class="panel narrow game">
      <div class="game-top">
        <div>
          <p class="eyebrow">Journey <b>${state.cur + 1}</b> of ${n}</p>
          <div class="chips"><span class="chip" id="stopsChip"></span><span class="chip">Par <b>${j.par}</b></span></div>
        </div>
        <div class="timer" id="timer" aria-label="Elapsed time"></div>
      </div>
      <div class="ladder" id="ladder"></div>
      <div class="game-actions">
        <button class="ghost" id="undo" title="Step back a stop (Esc)">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/></svg>
          Back a stop</button>
        <span class="hint">Change one letter · <kbd>Enter</kbd> to go</span>
      </div>
      <div class="kbd" id="kbd"></div>
    </section>`;
  renderKeyboard();
  $("#undo").onclick = undo;
  renderLadder();
  const tick = () => {
    const t = $("#timer");
    if (!t || state.phase !== "play") return;
    t.innerHTML = fmt(elapsed(curS()), true);
    rafId = requestAnimationFrame(tick);
  };
  tick();
}

function renderKeyboard() {
  const target = curJ().end;
  const rows = ["qwertyuiop", "asdfghjkl", "+zxcvbnm-"];
  $("#kbd").innerHTML = rows.map((r) => `<div class="krow">${[...r].map((k) => {
    if (k === "+") return `<button class="key wide enter" data-k="Enter">Enter</button>`;
    if (k === "-") return `<button class="key wide" data-k="Backspace" aria-label="Delete"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M21 5H8l-6 7 6 7h13z"/><path d="m12 9 6 6m0-6-6 6"/></svg></button>`;
    return `<button class="key${target.includes(k) ? " target" : ""}" data-k="${k}">${k}</button>`;
  }).join("")}</div>`).join("");
  $("#kbd").onclick = (e) => {
    const b = e.target.closest(".key");
    if (b) press(b.dataset.k);
  };
}

function renderLadder(flipLast = false) {
  const j = curJ(), s = curS();
  const L = j.length;
  const path = s.path;
  const arrived = path[path.length - 1] === j.end;
  let h = `<div class="lrow origin"><span class="lab">FROM</span>${tilesHTML(path[0], { target: j.end })}<span class="lab r"></span></div>`;
  // flipLast: the newest word is drawn as the previous word, then its changed tile flips over.
  let flip = null;
  for (let i = 1; i < path.length; i++) {
    if (arrived && i === path.length - 1) break;
    const ci = changedIndex(path[i - 1], path[i]);
    const fresh = flipLast && i === path.length - 1;
    if (fresh) flip = { row: i, ci, letter: path[i][ci], cls: tileState(path[i], j.end, ci, true) };
    const shown = fresh ? path[i - 1] : path[i];
    h += `<div class="lrow step" data-row="${i}"><span class="lab">${pad2(i)}</span>${tilesHTML(shown, { target: j.end, changedAt: fresh ? -1 : ci })}<span class="lab r"></span></div>`;
  }
  if (!arrived) {
    h += `<div class="lrow input" id="inputRow"><span class="lab" style="color:var(--amber)">${pad2(path.length)}</span>${tilesHTML(input, { len: L, ghost: lastWord(), cursor: Math.min(input.length, L - 1) })}<span class="lab r"></span></div>`;
  }
  h += `<div class="track"></div>`;
  h += `<div class="lrow dest"><span class="lab">${arrived ? pad2(path.length - 1) : "TO"}</span>${tilesHTML(j.end)}<span class="lab r">${arrived ? "ARR" : ""}</span></div>`;
  const el = $("#ladder");
  el.innerHTML = h;
  el.scrollTop = el.scrollHeight;
  if (flip) {
    const t = el.querySelectorAll(`[data-row="${flip.row}"] .tile`)[flip.ci];
    flipTile(t, flip.letter, flip.cls);
  }
  if (arrived) el.querySelectorAll(".lrow.dest .tile").forEach((t, i) => flipTile(t, j.end[i], "done", i * 90));
  const steps = path.length - 1;
  const chip = $("#stopsChip");
  chip.innerHTML = `Stops <b>${steps}</b>`;
  chip.classList.toggle("over", steps > j.par);
  $("#undo").disabled = path.length < 2 || arrived;
}

function renderInputRow(popAt = -1) {
  const ir = $("#inputRow");
  if (!ir) return;
  const L = curJ().length;
  ir.querySelector(".tiles").outerHTML = tilesHTML(input, { len: L, ghost: lastWord(), cursor: Math.min(input.length, L - 1) });
  if (popAt >= 0) ir.querySelectorAll(".tile")[popAt]?.classList.add("pop");
}

function reject(msg) {
  toast(msg, true);
  const ir = $("#inputRow");
  if (ir) { ir.classList.remove("shake"); void ir.offsetWidth; ir.classList.add("shake"); }
  navigator.vibrate?.(60);
}

function press(k) {
  if (state.phase !== "play" || busy) return;
  const L = curJ().length;
  if (k === "Enter") return submitWord();
  if (k === "Backspace") { if (input.length) { input = input.slice(0, -1); renderInputRow(); } return; }
  if (k === "Escape") return undo();
  if (/^[a-z]$/.test(k) && input.length < L) {
    input += k;
    renderInputRow(input.length - 1);
  }
}

function submitWord() {
  const j = curJ(), s = curS();
  const L = j.length;
  const prev = lastWord();
  if (input.length < L) return reject("Not enough letters");
  const w = input;
  if (w === prev) return reject("You're already there");
  const d = lettersChanged(prev, w);
  if (d !== 1) return reject("Change exactly one letter");
  if (!lex[L].valid.has(w)) return reject(`${w.toUpperCase()} isn't a word we know`);
  if (s.path.includes(w)) return reject(`Already stopped at ${w.toUpperCase()}`);
  s.path.push(w);
  input = "";
  if (w === j.end) {
    s.finishedAt = Date.now();
    state.phase = "arrived";
    save();
    cancelAnimationFrame(rafId);
    $("#timer").innerHTML = fmt(elapsed(s), true);
    renderLadder();
    busy = true;
    scene.moveTo(completed());
    setTimeout(() => { busy = false; renderArrived(); }, 1100);
    return;
  }
  save();
  renderLadder(true);
}

function undo() {
  const s = curS();
  if (state.phase !== "play" || s.path.length < 2) return;
  s.path.pop();
  input = "";
  save();
  renderLadder();
}

// ---------- arrival ----------
function renderArrived() {
  setBodyMode();
  const i = state.cur, j = curJ(), s = curS();
  const steps = s.path.length - 1;
  const pts = journeyScore(i);
  const last = i === day.journeys.length - 1;
  const route = s.path.map((w) => `<span class="w">${esc(w)}</span>`).join(`<span class="sep">›</span>`);
  view.innerHTML = `
    <section class="panel narrow arrival">
      <p class="eyebrow">Journey <b>${i + 1}</b> of ${day.journeys.length} · arrived</p>
      <div class="big"><span id="pts">0</span><span class="unit">pts</span></div>
      <p class="breakdown">${Math.round(elapsed(s) / 1000)}s on the clock${steps > j.par ? ` · ${steps - j.par} extra stop${steps - j.par === 1 ? "" : "s"}` : " · on par"} · higher is better</p>
      <p class="route-line">${route}</p>
      <div class="stats3">
        <div class="stat"><div class="k">Clock</div><div class="v">${fmt(elapsed(s))}</div></div>
        <div class="stat"><div class="k">Stops</div><div class="v">${steps} <small>/ par ${j.par}</small></div></div>
        <div class="stat"><div class="k">Line total</div><div class="v" id="tot">${state.journeys.slice(0, i + 1).reduce((a, _, k) => a + journeyScore(k), 0).toLocaleString()}</div></div>
      </div>
      <div class="cta-row" style="justify-content:center">
        <button class="cta" id="next"><span>${last ? "See how you did" : "Next journey"}<small>${last ? "Line complete" : `${j.length === day.journeys[i + 1].length ? "" : `${day.journeys[i + 1].length} letters · `}clock starts on board`}</small></span>
          <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button>
      </div>
    </section>`;
  countUp($("#pts"), pts, 700);
  $("#next").onclick = next;
}

function next() {
  if (state.phase !== "arrived") return;
  if (state.cur >= day.journeys.length - 1) { state.phase = "done"; save(); return finish(); }
  state.cur++;
  curS().startedAt = Date.now();
  state.phase = "play";
  input = "";
  save();
  route();
}

// ---------- results ----------
async function finish() {
  setBodyMode();
  view.innerHTML = `<section class="panel narrow" style="text-align:center"><p class="eyebrow">Pulling into the terminus…</p></section>`;
  scene.moveTo(day.journeys.length);
  if (!PREVIEW && !state.result) {
    try {
      const r = await fetch("/api/submit", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ date: DATE, player, journeys: state.journeys.map((s) => ({ path: s.path, ms: elapsed(s) })) }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || "Submit failed");
      state.result = { stats: data.stats, recorded: data.recorded };
      state.submitError = false;
      freshStats = true; // the submit response already carries up-to-date stats
    } catch (e) {
      console.error(e);
      state.submitError = true;
    }
    save();
  }
  renderResults();
}

async function refreshStats() {
  if (PREVIEW || !state.result) return;
  try {
    const r = await fetch(`/api/stats?date=${DATE}&player=${player}`);
    if (r.ok) {
      const stats = await r.json();
      if (stats.you) { state.result.stats = stats; save(); renderResults(false); }
    }
  } catch {}
}

let cdTimer;
let freshStats = false;
function renderResults(firstPaint = true) {
  const n = day.journeys.length;
  const legs = state.journeys.map((s, i) => ({
    j: day.journeys[i], s, steps: s.path.length - 1, ms: elapsed(s), pts: journeyScore(i),
  }));
  const local = {
    score: legs.reduce((a, l) => a + l.pts, 0),
    steps: legs.reduce((a, l) => a + l.steps, 0),
    par: legs.reduce((a, l) => a + l.j.par, 0),
    ms: legs.reduce((a, l) => a + l.ms, 0),
  };
  // Stats cached before a scoring change are ignored until refreshStats fetches new ones.
  const stats = state.result?.stats?.v === SCORING_VERSION ? state.result.stats : null;
  if (state.score !== local.score) { state.score = local.score; save(); } // shown in the calendar
  const you = stats?.you || local;
  const medians = new Map((stats?.journeys || []).map((m) => [m.idx, m]));

  let distHTML = "", verdict = "";
  if (stats?.you && stats.players > 1) {
    // Higher is better: lowest scores on the left, best on the right.
    const hist = stats.histogram;
    const ROWS = 8;
    // One dot per rider until the busiest column would overflow, then scale to fit.
    // (Scaling to the busiest column alone drew a lone rider as a full column on quiet days.)
    const max = Math.max(ROWS, ...hist.map((b) => b.count));
    const youBin = hist.findIndex((b) => you.score >= b.from && you.score <= b.to);
    distHTML = `<div class="dist"><div class="dots">${hist.map((b, i) => {
      const on = b.count ? Math.max(1, Math.round((b.count / max) * ROWS)) : 0;
      return `<div class="dcol${i === youBin ? " you" : ""}" title="${b.from}–${b.to} pts">${Array.from({ length: ROWS }, (_, r) =>
        `<i data-on="${r < on ? 1 : 0}" style="transition-delay:${(i * 25 + r * 30)}ms"></i>`).join("")}</div>`;
    }).join("")}</div><div class="daxis"><span>${stats.lo.toLocaleString()}</span><span>points</span><span>${stats.hi.toLocaleString()}</span></div></div>`;
    const p = stats.you.percentile;
    verdict = p >= 50
      ? `You beat <em>${p}%</em> of ${theDay} riders. That's the top ${Math.max(1, 100 - p)}%.`
      : `You beat <em>${p}%</em> of ${theDay} riders. ${IS_ARCHIVE ? "Plenty more lines in the archive." : "Tomorrow's line is a fresh start."}`;
  } else if (stats?.you) {
    verdict = `You're the <em>first rider</em> on ${theDay} line. Come back later to see how you compare.`;
  } else if (PREVIEW) {
    verdict = `Preview run, so <em>not recorded</em>.`;
  } else if (state.submitError) {
    verdict = `Couldn't reach the station to record your score. <button class="ghost" id="retry">Retry</button>`;
  }

  const legRows = legs.map((l, i) => {
    const m = medians.get(i);
    const pips = Array.from({ length: Math.max(l.steps, l.j.par) }, (_, k) => k < l.steps ? `<i class="${k >= l.j.par ? "x" : ""}"></i>` : `<i style="opacity:.15"></i>`).join("");
    return `<div class="leg"><span class="n">${pad2(i + 1)}</span>
      <span class="rt">${esc(l.j.start)}<span class="arrow">→</span>${esc(l.j.end)}</span>
      <span class="pips" title="${l.steps} stops, par ${l.j.par}">${pips}</span>
      <span class="t">${fmt(l.ms)}${m ? `<small>typ ${fmt(m.medianMs)}</small>` : ""}</span>
      <span class="pts">${l.pts.toLocaleString()}</span>
      <span class="leg-path">${l.s.path.map(esc).join(" › ")}</span></div>`;
  }).join("");

  view.innerHTML = `
    <section class="panel wide">
      <div class="res-grid">
        <div class="res-head"><p class="eyebrow">Line <b>№${day.number}</b> · complete</p><p class="eyebrow">${esc(dateLabel)}</p></div>
        <div class="res-left">
          <div class="score" id="score">${firstPaint ? 0 : you.score.toLocaleString()}</div>
          <div class="score-sub">
            <span>stops <b>${you.steps}</b> / par ${you.par}</span>
            <span>clock <b>${fmt(you.ms)}</b></span>
            <span>higher is better</span>
          </div>
          ${distHTML}
          ${verdict ? `<p class="verdict">${verdict}</p>` : ""}
          ${PREVIEW ? "" : `<div class="mini-lb" id="miniBoard" aria-label="Leaderboard"></div>`}
        </div>
        <div class="res-right">
          <div class="legs">
            <div class="legs-head"><span>Your journeys</span><span>tap for route</span></div>
            ${legRows}
          </div>
          <div class="cta-row">
            <button class="cta" id="share"><span>Share your line<small>copies a spoiler-free card</small></span>
              <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7"/><path d="M16 6l-4-4-4 4M12 2v13"/></svg></button>
            <span class="next-line">${IS_ARCHIVE ? `<a href="/">Today's line</a>` : `Next line departs in <b id="cd"></b>`} · <button class="linkbtn" data-cal>ride a past day</button></span>
          </div>
        </div>
      </div>
    </section>`;
  view.querySelectorAll(".leg").forEach((el) => (el.onclick = () => el.classList.toggle("open")));
  mountResultsBoard($("#miniBoard"), firstPaint);
  if (firstPaint) countUp($("#score"), you.score, 1200);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    document.querySelectorAll(".dcol i[data-on='1']").forEach((d) => d.classList.add("on"));
  }));
  $("#share").onclick = () => share(you, stats, legs);
  $("#retry")?.addEventListener("click", () => { state.result = null; finish(); });
  const cd = () => {
    const el = $("#cd");
    if (!el) return clearInterval(cdTimer);
    const now = new Date(), mid = new Date(now); mid.setHours(24, 0, 0, 0);
    const s = Math.floor((mid - now) / 1000);
    el.textContent = `${pad2(Math.floor(s / 3600))}:${pad2(Math.floor((s % 3600) / 60))}:${pad2(s % 60)}`;
  };
  clearInterval(cdTimer); cd(); cdTimer = setInterval(cd, 1000);
  // Coming back to a finished day: fetch the latest comparison (one cheap request).
  if (firstPaint && !freshStats) setTimeout(refreshStats, 400);
  freshStats = false;
}

async function share(you, stats, legs) {
  const lines = [`speedle №${day.number} · ${you.score.toLocaleString()} pts`];
  if (stats?.you && stats.players > 1) lines.push(`🚆 beat ${stats.you.percentile}% of riders`);
  for (const l of legs) {
    const sq = Array.from({ length: l.steps }, (_, k) => (k < l.j.par ? "🟩" : "🟧")).join("");
    lines.push(`${sq} ${fmt(l.ms)}`);
  }
  lines.push(location.origin);
  const text = lines.join("\n");
  try {
    if (navigator.share && matchMedia("(pointer: coarse)").matches) await navigator.share({ text });
    else { await navigator.clipboard.writeText(text); toast("Copied. Paste it anywhere"); }
  } catch {}
}

function countUp(el, to, ms) {
  const t0 = performance.now();
  const f = (t) => {
    const k = Math.min(1, (t - t0) / ms);
    const e = 1 - Math.pow(1 - k, 3);
    el.textContent = Math.round(to * e).toLocaleString();
    if (k < 1 && el.isConnected) requestAnimationFrame(f);
  };
  requestAnimationFrame(f);
}

// ---------- input ----------
function onKey(e) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (document.querySelector("dialog[open]")) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (state.phase === "home" && k === "Enter") { e.preventDefault(); return depart(); }
  if (state.phase === "arrived" && k === "Enter" && !busy) { e.preventDefault(); return next(); }
  if (state.phase === "play" && (k === "Enter" || k === "Backspace" || k === "Escape" || /^[a-z]$/.test(k))) {
    e.preventDefault();
    const b = document.querySelector(`.key[data-k="${k}"]`);
    if (b) { b.classList.add("down"); setTimeout(() => b.classList.remove("down"), 90); }
    press(k);
  }
}

// ---------- archive calendar ----------
// Built from this browser's saved progress, so opening it costs no requests.
function savedDay(date) {
  if (date === DATE && state) return state;
  try { return JSON.parse(localStorage.getItem(`speedle:v1:${date}`)); } catch { return null; }
}
function dayProgress(date) {
  const s = savedDay(date);
  const recorded = me.history?.[date]; // played while signed in, maybe on another device
  if (!s || s.v !== 1 || !Array.isArray(s.journeys)) return recorded !== undefined ? { kind: "played", score: recorded } : { kind: "new" };
  const done = s.journeys.filter((j) => j.finishedAt).length;
  if (recorded !== undefined) return { kind: "played", score: recorded };
  if (s.result || s.phase === "done" || (done && done === s.journeys.length)) return { kind: "played", score: s.score };
  if (done || s.journeys[0]?.startedAt) return { kind: "started", done, of: s.journeys.length };
  return { kind: "new" };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function renderCalendar() {
  const dow = (d) => (new Date(d + "T00:00:00Z").getUTCDay() + 6) % 7; // Monday = 0
  const first = addDays(ARCHIVE_FROM, -dow(ARCHIVE_FROM));
  const last = addDays(TOMORROW, 6 - dow(TOMORROW));
  let played = 0, total = 0, cells = "";
  for (let d = first; d <= last; d = addDays(d, 1)) {
    const [, m, dd] = d.split("-").map(Number);
    const inRange = d >= ARCHIVE_FROM && d <= TOMORROW;
    const label = dd === 1 || d === ARCHIVE_FROM ? `<span class="m">${MONTHS[m - 1]}</span>` : "";
    if (!inRange) { cells += `<span class="cal-day out"><span class="d">${dd}</span></span>`; continue; }
    const long = new Date(d + "T12:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
    if (d === TOMORROW) {
      cells += `<span class="cal-day locked" title="Line №${dayNumber(d)} · opens at midnight">${label}<span class="d">${dd}</span>
        <span class="s"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg></span>
        <span class="tag">tomorrow</span></span>`;
      continue;
    }
    total++;
    const p = dayProgress(d);
    if (p.kind === "played") played++;
    const cls = ["cal-day", p.kind, d === TODAY ? "today" : "", d === DATE ? "here" : ""].filter(Boolean).join(" ");
    const sub = p.kind === "played" ? (p.score != null ? p.score.toLocaleString() : "✓")
      : p.kind === "started" ? (p.done ? `${p.done}/${p.of}` : "riding") : `№${dayNumber(d)}`;
    const what = p.kind === "played" ? `you scored ${p.score != null ? p.score.toLocaleString() : "—"}` : p.kind === "started" ? "in progress" : "not ridden yet";
    cells += `<a class="${cls}" href="${d === TODAY ? "/" : `/?date=${d}`}" title="Line №${dayNumber(d)} · ${long} · ${what}">${label}<span class="d">${dd}</span>
      <span class="s">${sub}</span>${d === TODAY ? `<span class="tag">today</span>` : ""}</a>`;
  }
  $("#calBody").innerHTML = `
    <p class="cal-sum">You've ridden <b>${played}</b> of ${total} lines.</p>
    <div class="cal-grid">${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((w) => `<span class="cal-dow">${w}</span>`).join("")}${cells}</div>
    <div class="cal-key">
      <span><i class="k played"></i>ridden · your score</span>
      <span><i class="k started"></i>in progress</span>
      <span><i class="k new"></i>not ridden</span>
    </div>`;
}
function openCalendar() {
  renderCalendar();
  $("#archive").showModal();
}

// ---------- how to ----------
function fillHowTo() {
  const ladder = ["cold", "cord", "word", "ward", "warm"];
  $("#howLadder").innerHTML = ladder.map((w, i) =>
    tilesHTML(w, { target: "warm", changedAt: i ? changedIndex(ladder[i - 1], w) : -1 })).join("");
  document.querySelectorAll("[data-score]").forEach((el) => {
    const k = el.dataset.score;
    el.textContent = `${SCORING[k].toLocaleString()} point${SCORING[k] === 1 ? "" : "s"}`;
  });
  $("#howBtn").onclick = () => $("#howto").showModal();
  $("#calBtn").onclick = openCalendar;
  $("#archive").addEventListener("click", (e) => { if (e.target === $("#archive")) $("#archive").close(); });
  // "past days" links live inside views that get re-rendered, so delegate.
  document.addEventListener("click", (e) => { if (e.target.closest("[data-cal]")) openCalendar(); });
  $("#howto").addEventListener("click", (e) => { if (e.target === $("#howto")) $("#howto").close(); });
}

boot();
