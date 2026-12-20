import words from "../public/data/words.json";
import pairBank from "./pairs.json";
import {
  buildLexicon, buildResult, SCORING_VERSION, generateDay, isWordShape,
  dayNumber, DEFAULT_PER_DAY, MAX_PER_DAY, LAUNCH_DATE, ARCHIVE_DAYS,
} from "../public/js/ladder.js";

// Built once per isolate (startup), not per request.
const lex = buildLexicon(words);

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const bad = (msg, status = 400) => json({ error: msg }, status);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PLAYER_RE = /^[a-zA-Z0-9-]{8,64}$/;

// Today plus the archive (the last ARCHIVE_DAYS days). Players in any timezone may be
// on "today", so allow a day of slack either side of UTC.
function dateIsPlayable(date) {
  if (!DATE_RE.test(date) || date < LAUNCH_DATE) return false;
  const t = Date.parse(date + "T00:00:00Z");
  const now = Date.now();
  return t >= now - (ARCHIVE_DAYS + 2) * 86400000 && t <= now + 86400000;
}

// ---- Accounts ---------------------------------------------------------------
// Sign-in lives in the bencrook-accounts Worker (accounts/), shared by every game on
// *.bencrook.com. The browser talks to it through this Worker's /api/account/*, and
// we ask it (RPC over the ACCOUNTS service binding) who a session cookie belongs to.
const SESSION_COOKIE = "bc_session";
function sessionToken(request) {
  for (const part of String(request.headers.get("cookie") || "").split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === SESSION_COOKIE) return part.slice(i + 1);
  }
  return null;
}
// The signed-in user for this request, or null. Looked up at most once per request.
const usersByRequest = new WeakMap();
function currentUser(request, env) {
  if (!usersByRequest.has(request)) {
    const token = sessionToken(request);
    usersByRequest.set(request, token && env.ACCOUNTS
      ? env.ACCOUNTS.session(token).catch((err) => (console.error(err), null))
      : Promise.resolve(null));
  }
  return usersByRequest.get(request);
}

// The admin is whoever signs in with one of the passkeys listed in ADMIN_PASSKEYS
// (credential ids), and only for a while after signing in with it.
const ADMIN_FRESH_MS = 12 * 3600000;
async function adminCheck(request, env) {
  const user = await currentUser(request, env);
  if (!user) return { ok: false, reason: "signin" };
  const allowed = String(env.ADMIN_PASSKEYS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (user.method !== "passkey" || !allowed.includes(user.passkeyId)) return { ok: false, reason: "denied", user };
  if (Date.now() - user.authAt > ADMIN_FRESH_MS) return { ok: false, reason: "stale", user };
  return { ok: true, user };
}
const isAdmin = async (request, env) => (await adminCheck(request, env)).ok;

async function getSetting(env, key, fallback) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return row ? row.value : fallback;
}

async function perDay(env) {
  const n = parseInt(await getSetting(env, "per_day", String(DEFAULT_PER_DAY)), 10);
  return Math.min(MAX_PER_DAY, Math.max(1, n || DEFAULT_PER_DAY));
}

async function loadDay(env, date) {
  const { results } = await env.DB.prepare(
    "SELECT idx, start, end, par, source FROM puzzles WHERE date = ? ORDER BY idx"
  ).bind(date).all();
  return results;
}

// Today's journeys; auto-generates and stores them the first time a date is requested.
async function ensureDay(env, date) {
  let rows = await loadDay(env, date);
  if (rows.length) return rows;
  const day = generateDay(pairBank, date, await perDay(env));
  await env.DB.batch([
    ...day.map((p, idx) =>
      env.DB.prepare("INSERT OR IGNORE INTO puzzles (date, idx, start, end, par, source) VALUES (?, ?, ?, ?, ?, 'auto')")
        .bind(date, idx, p.start, p.end, p.par)),
    emptyStats(env, date, day.length, "INSERT OR IGNORE"),
  ]);
  return loadDay(env, date);
}

const publicDay = (date, rows) => ({
  date,
  number: dayNumber(date),
  journeys: rows.map((r) => ({ start: r.start, end: r.end, par: r.par, length: r.start.length })),
});

// ---- Running totals -------------------------------------------------------------
// day_stats holds one row per day: player count, a tally of every score, and a tally
// of finishing times (whole seconds) per journey. A submission adds itself with one
// UPDATE; reading stats is one row. Nothing ever scans the results table on the hot path.

const scorePath = (score) => `$."${score}"`;
const timePath = (idx, ms) => `$[${idx}]."${Math.round(ms / 1000)}"`;
const emptyTimes = (n) => JSON.stringify(Array.from({ length: n }, () => ({})));

function emptyStats(env, date, journeys, verb = "INSERT OR REPLACE") {
  return env.DB.prepare(`${verb} INTO day_stats (date, players, total, scores, times) VALUES (?, 0, 0, '{}', ?)`)
    .bind(date, emptyTimes(journeys));
}

// Recount a day from its results. Used after bulk/admin changes, and the first time a
// day from before running totals is read. Reads every result for the day, so it stays
// off the per-player path.
async function rebuildStats(env, date) {
  const [puz, res] = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS n FROM puzzles WHERE date = ?").bind(date),
    env.DB.prepare("SELECT score, detail FROM results WHERE date = ?").bind(date),
  ]);
  const n = puz.results[0].n;
  const scores = {}, times = Array.from({ length: n }, () => ({}));
  let total = 0;
  for (const r of res.results) {
    scores[r.score] = (scores[r.score] || 0) + 1;
    total += r.score;
    for (const [k, j] of (JSON.parse(r.detail || "[]")).entries()) {
      const i = j.idx ?? k;
      if (!times[i]) continue;
      const s = Math.round(j.ms / 1000);
      times[i][s] = (times[i][s] || 0) + 1;
    }
  }
  const row = { date, players: res.results.length, total, scores: JSON.stringify(scores), times: JSON.stringify(times) };
  await env.DB.prepare("INSERT OR REPLACE INTO day_stats (date, players, total, scores, times) VALUES (?, ?, ?, ?, ?)")
    .bind(row.date, row.players, row.total, row.scores, row.times).run();
  return row;
}

async function statsRow(env, date) {
  const row = await env.DB.prepare("SELECT * FROM day_stats WHERE date = ?").bind(date).first();
  return row || rebuildStats(env, date);
}

function median(tally) {
  const entries = Object.entries(tally).map(([k, c]) => [Number(k), c]).sort((a, b) => a[0] - b[0]);
  const n = entries.reduce((a, [, c]) => a + c, 0);
  if (!n) return null;
  const at = (pos) => { let seen = 0; for (const [v, c] of entries) { seen += c; if (seen > pos) return v; } return entries.at(-1)[0]; };
  return (at(Math.floor((n - 1) / 2)) + at(Math.floor(n / 2))) / 2;
}

// Turn a day_stats row (+ the player's own result) into the response the page draws.
function summarise(row, me, withDetail = false) {
  const n = row.players;
  const out = { v: SCORING_VERSION, date: row.date, players: n, histogram: [], lo: 0, hi: 0, journeys: [] };
  const tally = Object.entries(JSON.parse(row.scores)).map(([k, c]) => [Number(k), c]).filter(([, c]) => c > 0);
  if (n && tally.length) {
    const lo = Math.min(...tally.map(([s]) => s)), hi = Math.max(...tally.map(([s]) => s));
    const BINS = 24;
    const width = Math.max(1, Math.ceil((hi - lo + 1) / BINS));
    const bins = new Array(Math.ceil((hi - lo + 1) / width)).fill(0);
    for (const [s, c] of tally) bins[Math.min(bins.length - 1, Math.floor((s - lo) / width))] += c;
    Object.assign(out, { lo, hi, histogram: bins.map((c, i) => ({ from: lo + i * width, to: lo + (i + 1) * width - 1, count: c })) });
  }
  out.journeys = JSON.parse(row.times).map((t, idx) => {
    const m = median(t);
    return m === null ? null : { idx, medianMs: Math.round(m * 1000) };
  }).filter(Boolean);
  if (me) {
    // Higher is better: you beat everyone who scored less.
    const beaten = tally.reduce((a, [s, c]) => a + (s < me.score ? c : 0), 0);
    out.you = {
      score: me.score, steps: me.steps, par: me.par, ms: me.ms,
      beat: beaten, percentile: n > 1 ? Math.round((beaten / (n - 1)) * 100) : 100,
    };
    // Signed-in players get their own journeys back, so another device can show the finished day.
    if (withDetail) out.you.detail = JSON.parse(me.detail || "[]").map((j) => ({ path: j.path, ms: j.ms }));
  }
  return out;
}

async function playerStats(env, date, player, user) {
  const row = await statsRow(env, date);
  const me = user
    ? await env.DB.prepare("SELECT score, steps, par, ms, detail FROM results WHERE date = ? AND user_id = ?").bind(date, user.id).first()
    : player
      ? await env.DB.prepare("SELECT score, steps, par, ms FROM results WHERE date = ? AND player = ?").bind(date, player).first()
      : null;
  return summarise(row, me, !!user);
}

async function plays(env, date) {
  return (await statsRow(env, date)).players;
}

function resultRow(date, player, rows, journeys) {
  const r = buildResult(lex, rows, journeys);
  return r.error ? r : { date, player, ...r };
}

// ---- Leaderboards -------------------------------------------------------------
// Only signed-in players appear, by their real names (from the accounts service).
// Global: the day's top 3 among people who haven't opted out, plus your own place.
// Anyone can see it, but only signed-in riders are told their own place.
// Club: every member who rode that day, seen only by members. Joining a club is
// the consent to share there.
const GLOBAL_TOP = 3;
const RESULT_COLS = "user_id, score, steps, par, ms";

// Standard competition ranking: equal scores share a place (1, 2, 2, 4).
function ranked(rows) {
  let rank = 0, prev = null;
  return rows.map((r, i) => {
    if (r.score !== prev) { rank = i + 1; prev = r.score; }
    return { ...r, rank };
  });
}
const boardRow = (r, name, user) => ({
  rank: r.rank, name, score: r.score, steps: r.steps, par: r.par, ms: r.ms, you: !!user && r.user_id === user.id,
});

async function clubBoard(env, user, date, clubId) {
  const club = await env.ACCOUNTS.clubMembers(user.id, clubId);
  if (!club) return null;
  const names = new Map(club.members.map((m) => [m.id, m.name]));
  const { results } = await env.DB.prepare(
    `SELECT ${RESULT_COLS} FROM results WHERE date = ? AND user_id IN (SELECT value FROM json_each(?)) ORDER BY score DESC, ms ASC`
  ).bind(date, JSON.stringify([...names.keys()])).all();
  return {
    club: { id: club.id, name: club.name, code: club.code, members: club.members.length },
    rows: ranked(results).map((r) => boardRow(r, names.get(r.user_id), user)),
  };
}

// user may be null (not signed in): then just the top 3.
async function globalBoard(env, user, date) {
  const [top, mine, count] = await env.DB.batch([
    env.DB.prepare(`SELECT ${RESULT_COLS} FROM results WHERE date = ? AND user_id IS NOT NULL ORDER BY score DESC, ms ASC LIMIT 100`).bind(date),
    env.DB.prepare(`SELECT ${RESULT_COLS} FROM results WHERE date = ? AND user_id = ?`).bind(date, user?.id ?? ""),
    env.DB.prepare("SELECT COUNT(*) AS n FROM results WHERE date = ? AND user_id IS NOT NULL").bind(date),
  ]);
  const shown = new Map((await env.ACCOUNTS.names(top.results.map((r) => r.user_id))).map((u) => [u.id, u.name]));
  const rows = ranked(top.results.filter((r) => shown.has(r.user_id))).slice(0, GLOBAL_TOP).map((r) => boardRow(r, shown.get(r.user_id), user));
  let you = null;
  const m = user && mine.results[0];
  if (m) {
    const above = await env.DB.prepare("SELECT COUNT(*) AS n FROM results WHERE date = ? AND user_id IS NOT NULL AND score > ?").bind(date, m.score).first();
    you = { rank: above.n + 1, of: count.results[0].n, score: m.score, hidden: !user.leaderboard, name: user.name };
  }
  return { rows, you };
}

// One board (the leaderboard sheet): global, or a club if clubId is given.
async function leaderboard(env, user, date, clubId) {
  if (!user) {
    if (clubId) return bad("Sign in to see clubs.", 401);
    return json({ date, clubs: [], club: null, signedIn: false, ...(await globalBoard(env, null, date)) });
  }
  const clubs = await env.ACCOUNTS.clubsOf(user.id);
  if (clubId) {
    const c = await clubBoard(env, user, date, clubId);
    if (!c) return bad("You're not in that club.", 404);
    return json({ date, clubs, ...c });
  }
  return json({ date, clubs, club: null, ...(await globalBoard(env, user, date)) });
}

// Both at once for the results screen: global, plus one club (the one asked for, or the first).
async function leaderboards(env, user, date, clubId) {
  if (!user) return json({ date, clubs: [], club: null, signedIn: false, global: await globalBoard(env, null, date) });
  const clubs = await env.ACCOUNTS.clubsOf(user.id);
  const pick = clubs.find((c) => c.id === clubId) || clubs[0];
  const [global, club] = await Promise.all([globalBoard(env, user, date), pick ? clubBoard(env, user, date, pick.id) : null]);
  return json({ date, clubs, global, club });
}

// Admin: everyone, including anonymous riders and people who opted out (flagged).
async function adminLeaderboard(env, date) {
  const { results } = await env.DB.prepare(
    `SELECT ${RESULT_COLS}, player, created_at FROM results WHERE date = ? ORDER BY score DESC, ms ASC LIMIT 2000`
  ).bind(date).all();
  const ids = results.map((r) => r.user_id).filter(Boolean);
  const names = new Map((ids.length && env.ACCOUNTS ? await env.ACCOUNTS.names(ids, { all: true }) : []).map((u) => [u.id, u]));
  return json({
    date,
    rows: ranked(results).map((r) => {
      const u = r.user_id && names.get(r.user_id);
      return { rank: r.rank, name: u ? u.name : null, hidden: u ? !u.leaderboard : false, account: !!u,
        score: r.score, steps: r.steps, par: r.par, ms: r.ms, at: r.created_at };
    }),
  });
}

// ---- Routes -----------------------------------------------------------------
async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  // Accounts: passed straight through to the shared accounts service.
  if (path.startsWith("/api/account/")) {
    if (!env.ACCOUNTS) return bad("Accounts aren't set up.", 503);
    if (path === "/api/account/delete" && method === "POST") {
      const user = await currentUser(request, env);
      const res = await env.ACCOUNTS.fetch(request);
      // A deleted account's results stay in the day's stats but no longer point at anyone.
      if (res.ok && user) await env.DB.prepare("UPDATE results SET user_id = NULL WHERE user_id = ?").bind(user.id).run();
      return res;
    }
    return env.ACCOUNTS.fetch(request);
  }

  // Anything that changes data must come from this site's own pages (not another site,
  // and not another bencrook.com subdomain). Browsers say so in Sec-Fetch-Site.
  if (method !== "GET") {
    const site = request.headers.get("sec-fetch-site");
    if (site ? site !== "same-origin" : request.headers.get("origin") !== url.origin) return bad("Not allowed from here.", 403);
  }

  // Who's signed in, and the scores they've recorded recently (for the calendar on any device).
  if (path === "/api/me" && method === "GET") {
    // Every page load asks this, so it's where the session gets renewed (see accounts).
    const token = sessionToken(request);
    const user = token && env.ACCOUNTS
      ? await env.ACCOUNTS.session(token, { renew: true }).catch((err) => (console.error(err), null))
      : null;
    if (!user) return json({ user: null });
    const since = new Date(Date.now() - (ARCHIVE_DAYS + 3) * 86400000).toISOString().slice(0, 10);
    const { results } = await env.DB.prepare("SELECT date, score FROM results WHERE user_id = ? AND date >= ?").bind(user.id, since).all();
    const res = json({
      user: { first: user.first, last: user.last, name: user.name, username: user.username, leaderboard: user.leaderboard },
      history: Object.fromEntries(results.map((r) => [r.date, r.score])),
    });
    if (user.setCookie) res.headers.set("set-cookie", user.setCookie);
    return res;
  }

  // After signing in, adopt the results this device recorded anonymously, for any day
  // the account doesn't already have a result for.
  if (path === "/api/claim" && method === "POST") {
    const user = await currentUser(request, env);
    if (!user) return bad("Sign in first.", 401);
    const body = await request.json().catch(() => ({}));
    if (!PLAYER_RE.test(body.player || "")) return bad("Bad player id.");
    const r = await env.DB.prepare(
      `UPDATE results SET user_id = ?1 WHERE player = ?2 AND user_id IS NULL
         AND date NOT IN (SELECT date FROM results WHERE user_id = ?1)`
    ).bind(user.id, body.player).run();
    return json({ claimed: r.meta.changes });
  }

  if ((path === "/api/leaderboard" || path === "/api/leaderboards") && method === "GET") {
    const date = url.searchParams.get("date") || "";
    if (!DATE_RE.test(date)) return bad("Bad date.");
    const user = await currentUser(request, env);
    const args = [env, user, date, url.searchParams.get("club")];
    return path === "/api/leaderboard" ? leaderboard(...args) : leaderboards(...args);
  }

  if (path === "/api/daily" && method === "GET") {
    const date = url.searchParams.get("date") || "";
    if (!dateIsPlayable(date) && !(DATE_RE.test(date) && (await isAdmin(request, env)))) {
      return bad("That day isn't playable.", 403);
    }
    return json(publicDay(date, await ensureDay(env, date)));
  }

  if (path === "/api/submit" && method === "POST") {
    const body = await request.json().catch(() => null);
    if (!body) return bad("Bad JSON.");
    const { date, player, journeys } = body;
    if (!dateIsPlayable(date)) return bad("That day isn't playable.", 403);
    if (!PLAYER_RE.test(player || "")) return bad("Bad player id.");
    const rows = await loadDay(env, date);
    if (!rows.length || !Array.isArray(journeys) || journeys.length !== rows.length) return bad("Journeys don't match today's line.");
    const r = resultRow(date, player, rows, journeys);
    if (r.error) return bad(r.error);

    const user = await currentUser(request, env);
    await statsRow(env, date); // make sure the day's totals row exists
    // First finished run per player (and per account) per day counts; replays are ignored. The totals
    // UPDATE only applies when the INSERT actually added a row (changes() = 1).
    const timeArgs = r.detail.map((d) => timePath(d.idx, d.ms));
    const timeSet = timeArgs.map((_, k) => `?${4 + k}, COALESCE(json_extract(times, ?${4 + k}), 0) + 1`).join(", ");
    const [ins] = await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO results (date, player, score, steps, par, ms, detail, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(date, player, r.score, r.steps, r.par, r.ms, JSON.stringify(r.detail), user?.id ?? null),
      env.DB.prepare(
        `UPDATE day_stats SET players = players + 1, total = total + ?2,
           scores = json_set(scores, ?3, COALESCE(json_extract(scores, ?3), 0) + 1)
           ${timeArgs.length ? `, times = json_set(times, ${timeSet})` : ""}
         WHERE date = ?1 AND changes() = 1`
      ).bind(date, r.score, scorePath(r.score), ...timeArgs),
    ]);
    return json({ recorded: !!ins.meta.changes, journeys: r.detail, stats: await playerStats(env, date, player, user) });
  }

  if (path === "/api/stats" && method === "GET") {
    const date = url.searchParams.get("date") || "";
    if (!DATE_RE.test(date)) return bad("Bad date.");
    return json(await playerStats(env, date, url.searchParams.get("player"), await currentUser(request, env)));
  }

  // ---- Admin ----
  if (path.startsWith("/api/admin/")) {
    const admin = await adminCheck(request, env);
    if (path === "/api/admin/whoami" && method === "GET") {
      // Tells the sign-in screen what's missing; the passkey id is the signed-in person's own.
      return json({ ok: admin.ok, reason: admin.reason, name: admin.user?.name, passkeyId: admin.user?.passkeyId ?? null });
    }
    if (!admin.ok) return bad(admin.reason === "stale" ? "Confirm it's you with your passkey." : "Admins only.", 401);

    if (path === "/api/admin/leaderboard" && method === "GET") {
      const date = url.searchParams.get("date") || "";
      if (!DATE_RE.test(date)) return bad("Bad date.");
      return adminLeaderboard(env, date);
    }

    if (path === "/api/admin/settings" && method === "GET") {
      return json({ perDay: await perDay(env) });
    }
    if (path === "/api/admin/settings" && method === "PUT") {
      const body = await request.json().catch(() => ({}));
      const n = parseInt(body.perDay, 10);
      if (!(n >= 1 && n <= MAX_PER_DAY)) return bad(`Journeys per day must be 1–${MAX_PER_DAY}.`);
      await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('per_day', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(String(n)).run();
      return json({ perDay: n });
    }

    if (path === "/api/admin/days" && method === "GET") {
      const from = url.searchParams.get("from"), to = url.searchParams.get("to");
      if (!DATE_RE.test(from) || !DATE_RE.test(to)) return bad("Bad range.");
      const [p, s] = await env.DB.batch([
        env.DB.prepare("SELECT date, idx, start, end, par, source FROM puzzles WHERE date BETWEEN ? AND ? ORDER BY date, idx").bind(from, to),
        env.DB.prepare("SELECT date, players, total FROM day_stats WHERE date BETWEEN ? AND ?").bind(from, to),
      ]);
      const days = {};
      for (const row of p.results) (days[row.date] ||= { journeys: [], plays: 0 }).journeys.push(row);
      const stats = new Map(s.results.map((row) => [row.date, row]));
      for (const date of Object.keys(days)) {
        const row = stats.get(date) || (await rebuildStats(env, date)); // days from before running totals
        if (row.players) Object.assign(days[date], { plays: row.players, avg: Math.round(row.total / row.players) });
      }
      return json({ perDay: await perDay(env), days });
    }

    const m = path.match(/^\/api\/admin\/day\/(\d{4}-\d{2}-\d{2})$/);
    if (m && method === "PUT") {
      const date = m[1];
      const body = await request.json().catch(() => ({}));
      const list = Array.isArray(body.journeys) ? body.journeys : [];
      if (!list.length || list.length > MAX_PER_DAY) return bad(`Set 1–${MAX_PER_DAY} journeys.`);
      // The admin page computes par in the browser (BFS is too heavy for a request);
      // here we only check the words themselves.
      for (const [i, j] of list.entries()) {
        const s = String(j.start || "").toLowerCase(), e = String(j.end || "").toLowerCase();
        const par = parseInt(j.par, 10);
        if (!isWordShape(s) || !isWordShape(e) || s.length !== e.length || s === e) return bad(`Journey ${i + 1}: bad words.`);
        if (!lex[s.length].valid.has(s) || !lex[e.length].valid.has(e)) return bad(`Journey ${i + 1}: not in dictionary.`);
        if (!(par >= 1 && par <= 30)) return bad(`Journey ${i + 1}: bad par.`);
      }
      const played = await plays(env, date);
      if (played && !body.force) return bad(`${played} people have already played ${date}. Save again with "force" to replace it anyway.`, 409);
      // Old results belong to the old words, so they go too.
      await env.DB.batch([
        env.DB.prepare("DELETE FROM puzzles WHERE date = ?").bind(date),
        env.DB.prepare("DELETE FROM results WHERE date = ?").bind(date),
        ...list.map((j, idx) =>
          env.DB.prepare("INSERT INTO puzzles (date, idx, start, end, par, source) VALUES (?, ?, ?, ?, ?, 'admin')")
            .bind(date, idx, j.start.toLowerCase(), j.end.toLowerCase(), parseInt(j.par, 10))
        ),
        emptyStats(env, date, list.length),
      ]);
      return json({ ok: true, journeys: await loadDay(env, date) });
    }
    if (m && method === "DELETE") {
      const date = m[1];
      if (await plays(env, date)) return bad("People have already played this day; it can't be reset to auto.", 409);
      await env.DB.batch(["puzzles", "results", "day_stats"].map((t) => env.DB.prepare(`DELETE FROM ${t} WHERE date = ?`).bind(date)));
      return json({ ok: true });
    }
    if (m && method === "GET") {
      // ?ensure=1 fixes an auto day now; otherwise just preview what auto would pick.
      const stored = url.searchParams.get("ensure") ? await ensureDay(env, m[1]) : await loadDay(env, m[1]);
      return json({ stored, auto: generateDay(pairBank, m[1], await perDay(env)) });
    }

  }

  return bad("Not found.", 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        console.error(err);
        return bad("Something went wrong.", 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
