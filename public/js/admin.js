import { buildLexicon, analysePair, distances, localDateString, dayNumber, seededRandom, MAX_PER_DAY, LAUNCH_DATE } from "./ladder.js";
import { account, passkeysSupported } from "./account.js";

// The signal box. Only someone signed in with one of the passkeys in the Worker's
// ADMIN_PASSKEYS (and recently) gets in; the Worker checks every /api/admin call.

const $ = (s, el = document) => el.querySelector(s);
const view = $("#view");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
let lex;
let data = { perDay: 3, days: {} };
let openDate = null;
let draft = [];
let tab = "now";               // "now" (today and tomorrow) or "history"
let histPage = 0;              // history pages of HIST_PAGE days, newest first
const HIST_PAGE = 14;
const boards = new Map();      // date -> full leaderboard, once loaded
const openBoards = new Set();  // dates whose leaderboard is showing

let toastT;
function toast(msg, err = false) {
  const t = $("#toast");
  t.textContent = msg; t.classList.toggle("err", err); t.classList.add("show");
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), 2400);
}

async function api(path, opts = {}) {
  const r = await fetch(path, { ...opts, headers: { "content-type": "application/json", ...(opts.headers || {}) } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(body.error || r.statusText); e.status = r.status; throw e; }
  return body;
}

function addDays(date, n) {
  const d = new Date(date + "T12:00:00"); d.setDate(d.getDate() + n); return localDateString(d);
}
const TODAY = localDateString();
const TOMORROW = addDays(TODAY, 1);
const YESTERDAY = addDays(TODAY, -1);
const pad2 = (n) => String(n).padStart(2, "0");
const fmt = (ms) => `${Math.floor(ms / 60000)}:${pad2(Math.floor((ms % 60000) / 1000))}`;

function range() {
  if (tab === "now") return [TODAY, TOMORROW];
  const to = addDays(YESTERDAY, -histPage * HIST_PAGE);
  const from = addDays(to, -(HIST_PAGE - 1));
  return [from < LAUNCH_DATE ? LAUNCH_DATE : from, to];
}

// ---------- sign-in ----------
async function start() {
  let who;
  try { who = await api("/api/admin/whoami"); }
  catch (err) { return renderGate({ reason: "signin" }, err.message); }
  if (who.ok) return load();
  renderGate(who);
}

function renderGate(who, msg = "") {
  const text = {
    signin: "Sign in with the admin passkey.",
    stale: `Signed in as ${esc(who.name || "")}. Confirm it's you with your passkey to carry on.`,
    denied: who.passkeyId
      ? `Signed in as ${esc(who.name || "")}, but this passkey isn't allowed into the signal box. Its id is <code>${esc(who.passkeyId)}</code>.`
      : `Signed in as ${esc(who.name || "")} with a password. The signal box needs the admin passkey.`,
  }[who.reason] || "Sign in with the admin passkey.";
  view.innerHTML = `
    <section class="panel narrow">
      <p class="eyebrow">Staff only</p>
      <h1 class="admin-title">Signal box</h1>
      <p class="lede small gate-text">${text}</p>
      ${passkeysSupported() ? `<button class="btn" id="pk">${who.reason === "stale" ? "Confirm with passkey" : "Sign in with passkey"}</button>`
        : `<p class="lede small">This browser doesn't support passkeys.</p>`}
      ${msg ? `<p class="lede small" style="color:var(--red);margin-top:12px">${esc(msg)}</p>` : ""}
    </section>`;
  $("#pk")?.addEventListener("click", async () => {
    try { await account.signInWithPasskey(); start(); }
    catch (err) { if (!err.cancelled) renderGate(who, err.message); }
  });
}

// ---------- main ----------
async function load() {
  const [from, to] = range();
  try {
    const [w, d] = await Promise.all([
      lex ? null : fetch("/data/words.json").then((r) => r.json()),
      api(`/api/admin/days?from=${from}&to=${to}`),
    ]);
    if (w) lex = buildLexicon(w);
    data = d;
    render();
  } catch (err) {
    if (err.status === 401) return start();
    toast(err.message, true);
  }
}

function render() {
  const [from, to] = range();
  let rows = "";
  if (tab === "now") for (let d = from; d <= to; d = addDays(d, 1)) rows += dayRow(d);
  else for (let d = to; d >= from; d = addDays(d, -1)) rows += dayRow(d);
  const fmtDay = (d) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  view.innerHTML = `
    <section class="panel">
      <p class="eyebrow">Timetable</p>
      <h1 class="admin-title">Signal box</h1>
      <p class="lede small">Days you hand-pick keep exactly the journeys you set. Any other day gets auto-generated with <b>${data.perDay}</b> journeys, made up of everyday start/end words, 4-letter journeys first and then 5-letter ones, getting harder as the day goes on. An auto day is fixed the first time someone loads it.</p>
      <form class="field" id="settings">
        <label class="eyebrow" style="margin:0" for="perDay">Journeys per auto day</label>
        <input class="in num" type="number" id="perDay" min="1" max="${MAX_PER_DAY}" value="${data.perDay}" />
        <button class="btn sm">Save</button>
        <button type="button" class="ghost sm" id="logout">Sign out</button>
      </form>
    </section>
    <nav class="tabs" role="tablist">
      <button class="tab${tab === "now" ? " on" : ""}" data-tab="now" role="tab">Today &amp; tomorrow</button>
      <button class="tab${tab === "history" ? " on" : ""}" data-tab="history" role="tab">History</button>
    </nav>
    <section class="panel">
      <div class="days">${rows}</div>
      ${tab === "history" ? `<div class="pager">
        <button class="ghost sm" id="newer" ${histPage === 0 ? "disabled" : ""}>← Newer</button>
        <span class="an">${fmtDay(from)} – ${fmtDay(to)}</span>
        <button class="ghost sm" id="older" ${from <= LAUNCH_DATE ? "disabled" : ""}>Older →</button>
      </div>` : ""}
    </section>`;
  $("#settings").onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await api("/api/admin/settings", { method: "PUT", body: JSON.stringify({ perDay: +$("#perDay").value }) }); data.perDay = r.perDay; toast(`Auto days now have ${r.perDay} journeys`); render(); }
    catch (err) { toast(err.message, true); }
  };
  $("#logout").onclick = async () => { await account.signOut().catch(() => {}); start(); };
  view.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => {
    if (tab === b.dataset.tab) return;
    tab = b.dataset.tab; openDate = null; histPage = 0; load();
  }));
  $("#newer")?.addEventListener("click", () => { histPage--; load(); });
  $("#older")?.addEventListener("click", () => { histPage++; load(); });
  view.querySelectorAll("[data-edit]").forEach((b) => (b.onclick = () => openEditor(b.dataset.edit)));
  view.querySelectorAll("[data-preview]").forEach((b) => (b.onclick = () => window.open(`/?date=${b.dataset.preview}&preview=1`, "_blank")));
  view.querySelectorAll("[data-board]").forEach((b) => (b.onclick = () => toggleBoard(b.dataset.board)));
  if (openDate) bindEditor();
}

function dayRow(date) {
  const d = data.days[date];
  const js = d?.journeys || [];
  const source = js.length ? (js[0].source === "admin" ? "admin" : "auto") : "none";
  const tag = { admin: `<span class="tag admin">HAND-PICKED</span>`, auto: `<span class="tag auto">AUTO</span>`, none: `<span class="tag none">AUTO · NOT YET FIXED</span>` }[source];
  const plays = d?.plays ? `<span class="tag plays">${d.plays} PLAYED · AVG ${d.avg?.toLocaleString?.() ?? "-"}</span>` : "";
  const sum = js.length ? js.map((j) => `<span class="pair">${esc(j.start)}→${esc(j.end)} <span class="p">(${j.par})</span></span>`).join(" · ") : `<span class="p">Generated when first played</span>`;
  const label = new Date(date + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const when = date === TODAY ? " · TODAY" : date === TOMORROW ? " · TOMORROW" : "";
  // Past days are read-only here: their results belong to the journeys they had.
  const editable = date >= TODAY;
  return `<div class="day${date === TODAY ? " today" : ""}" id="d-${date}">
    <div class="day-head">
      <div class="day-date">${label}<small>№${dayNumber(date)} · ${date}${when}</small></div>
      <div class="day-sum">${tag}${plays}<br>${sum}</div>
      <div class="day-actions">
        ${d?.plays ? `<button class="ghost sm" data-board="${date}">${openBoards.has(date) ? "Hide board" : "Leaderboard"}</button>` : ""}
        <button class="ghost sm" data-preview="${date}">Preview</button>
        ${editable ? `<button class="btn sm" data-edit="${date}">${openDate === date ? "Editing" : "Edit"}</button>` : ""}
      </div>
    </div>
    ${openBoards.has(date) ? boardHTML(date) : ""}
    ${openDate === date ? editorHTML(date) : ""}
  </div>`;
}

// ---------- full leaderboard (everyone, including anonymous and opted-out riders) ----------
async function toggleBoard(date) {
  if (openBoards.has(date)) { openBoards.delete(date); return render(); }
  openBoards.add(date);
  render();
  try { boards.set(date, await api(`/api/admin/leaderboard?date=${date}`)); }
  catch (err) { boards.set(date, { error: err.message }); }
  render();
}

function boardHTML(date) {
  const b = boards.get(date);
  if (!b) return `<div class="lboard"><p class="an">Loading…</p></div>`;
  if (b.error) return `<div class="lboard"><p class="an"><span class="bad">${esc(b.error)}</span></p></div>`;
  if (!b.rows.length) return `<div class="lboard"><p class="an">No results yet.</p></div>`;
  const named = b.rows.filter((r) => r.account).length, hidden = b.rows.filter((r) => r.hidden).length;
  return `<div class="lboard">
    <p class="an">${b.rows.length} rider${b.rows.length === 1 ? "" : "s"} · ${named} signed in${hidden ? ` · ${hidden} hidden from the global board` : ""}</p>
    <div class="lb-table">
      <div class="lrow2 head"><span>№</span><span>Rider</span><span class="r">Stops</span><span class="r">Clock</span><span class="r">Points</span></div>
      ${b.rows.map((r) => `<div class="lrow2">
        <span class="rk">${r.rank}</span>
        <span class="nm">${r.name ? esc(r.name) : `<span class="anon">Anonymous</span>`}${r.hidden ? ` <span class="tag none">HIDDEN</span>` : ""}</span>
        <span class="r">${r.steps}/${r.par}</span><span class="r">${fmt(r.ms)}</span><span class="r pts">${r.score.toLocaleString()}</span>
      </div>`).join("")}
    </div>
  </div>`;
}

// ---------- editor ----------
async function openEditor(date) {
  if (openDate === date) { openDate = null; return render(); }
  openDate = date;
  const js = data.days[date]?.journeys || [];
  if (js.length) draft = js.map((j) => ({ start: j.start, end: j.end }));
  else {
    try { const r = await api(`/api/admin/day/${date}`); draft = r.auto.map((j) => ({ start: j.start, end: j.end })); }
    catch { draft = [{ start: "", end: "" }]; }
  }
  render();
  $(`#d-${date}`).scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function analysisHTML(p) {
  if (!p.start && !p.end) return `<span class="p">Type two words, or use Suggest</span>`;
  const a = analysePair(lex, p.start, p.end);
  if (!a.ok) return `<span class="bad">${a.problems.map(esc).join(" ")}</span>`;
  let h = `par <b>${a.par}</b> · ${a.parPath.map(esc).join(" › ")}`;
  if (!a.familiar) h += `<br><span class="warn">Only possible via obscure words, so par uses the full dictionary.</span>`;
  else if (a.fullPar < a.par) h += `<br><span class="warn">Can be done in ${a.fullPar} with obscure words (${a.fullPath.map(esc).join(" › ")}). Par stays ${a.par}.</span>`;
  return h;
}

function editorHTML(date) {
  const plays = data.days[date]?.plays || 0;
  return `<div class="editor" id="editor">
    ${draft.map((p, i) => `<div class="erow" data-i="${i}">
      <span class="n">${String(i + 1).padStart(2, "0")}</span>
      <input class="in word" data-f="start" value="${esc(p.start)}" maxlength="5" placeholder="START" spellcheck="false" autocomplete="off" />
      <input class="in word" data-f="end" value="${esc(p.end)}" maxlength="5" placeholder="END" spellcheck="false" autocomplete="off" />
      <span class="an" id="an-${i}">${analysisHTML(p)}</span>
      <span class="day-actions">
        <button class="ghost sm" data-up="${i}" title="Move up" ${i === 0 ? "disabled" : ""}>↑</button>
        <button class="ghost sm" data-sug="${i}" title="Suggest a pair">Suggest</button>
        <button class="ghost sm" data-del="${i}" title="Remove">✕</button>
      </span>
    </div>`).join("")}
    <div class="ed-foot">
      <div class="sugg">
        <button class="ghost sm" id="add" ${draft.length >= MAX_PER_DAY ? "disabled" : ""}>+ Add journey</button>
        Suggest uses
        <select class="in" id="sLen"><option value="4">4 letters</option><option value="5">5 letters</option><option value="">row's length</option></select>
        <select class="in" id="sPar">${[3, 4, 5, 6, 7].map((n) => `<option value="${n}" ${n === 4 ? "selected" : ""}>par ${n}</option>`).join("")}</select>
      </div>
      <div class="day-actions">
        ${data.days[openDate]?.journeys?.[0]?.source === "admin" && !plays ? `<button class="ghost sm" id="reset">Reset to auto</button>` : ""}
        <button class="btn" id="saveDay">Save ${draft.length} journey${draft.length === 1 ? "" : "s"}</button>
      </div>
    </div>
    ${plays ? `<p class="an"><span class="warn">${plays} people have already played this day. Saving replaces their results.</span></p>` : ""}
  </div>`;
}

function bindEditor() {
  const ed = $("#editor");
  if (!ed) return;
  ed.querySelectorAll("input[data-f]").forEach((inp) => {
    inp.oninput = () => {
      const i = +inp.closest(".erow").dataset.i;
      draft[i][inp.dataset.f] = inp.value.toLowerCase().replace(/[^a-z]/g, "");
      $(`#an-${i}`).innerHTML = analysisHTML(draft[i]);
    };
  });
  ed.querySelectorAll("[data-del]").forEach((b) => (b.onclick = () => { draft.splice(+b.dataset.del, 1); if (!draft.length) draft.push({ start: "", end: "" }); render(); }));
  ed.querySelectorAll("[data-up]").forEach((b) => (b.onclick = () => { const i = +b.dataset.up; [draft[i - 1], draft[i]] = [draft[i], draft[i - 1]]; render(); }));
  ed.querySelectorAll("[data-sug]").forEach((b) => (b.onclick = () => {
    const i = +b.dataset.sug;
    const len = +$("#sLen").value || draft[i].start.length || 4;
    const s = suggest(len, +$("#sPar").value);
    if (!s) return toast("No pair found, so try another par", true);
    draft[i] = s; render();
  }));
  $("#add").onclick = () => {
    const s = suggest(+$("#sLen").value || 4, +$("#sPar").value);
    draft.push(s || { start: "", end: "" }); render();
  };
  $("#reset")?.addEventListener("click", async () => {
    try { await api(`/api/admin/day/${openDate}`, { method: "DELETE" }); toast("Reset to auto"); openDate = null; load(); }
    catch (err) { toast(err.message, true); }
  });
  $("#saveDay").onclick = () => saveDay(false);
}

async function saveDay(force) {
  const journeys = [];
  for (const [i, p] of draft.entries()) {
    const a = analysePair(lex, p.start, p.end);
    if (!a.ok) return toast(`Journey ${i + 1}: ${a.problems[0]}`, true);
    journeys.push({ start: a.start, end: a.end, par: a.par });
  }
  const plays = data.days[openDate]?.plays || 0;
  if (plays && !force && !confirm(`${plays} people have played ${openDate}. Replace the journeys and delete their results?`)) return;
  try {
    await api(`/api/admin/day/${openDate}`, { method: "PUT", body: JSON.stringify({ journeys, force: !!plays }) });
    toast(`Saved ${openDate}`);
    openDate = null;
    load();
  } catch (err) { toast(err.message, true); }
}

// A random everyday pair whose familiar-word par equals its full-dictionary par.
let sugSeed = Date.now();
function suggest(len, par) {
  const L = lex[len];
  const rnd = seededRandom(String(sugSeed++));
  const used = new Set(draft.flatMap((p) => [p.start, p.end]));
  for (let t = 0; t < 120; t++) {
    const start = L.common[Math.floor(rnd() * L.common.length)];
    if (used.has(start)) continue;
    const known = distances(start, L.known, par);
    const full = distances(start, L.valid, par);
    const c = L.common.filter((w) => !used.has(w) && known.get(w) === par && full.get(w) === par);
    if (c.length) return { start, end: c[Math.floor(rnd() * c.length)] };
  }
  return null;
}

start();
