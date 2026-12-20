// Accounts for every game on *.bencrook.com.
//
// There is no public route: each game forwards /api/account/* here over a service
// binding (so the browser only ever talks to the game's own origin), and calls the
// RPC methods at the bottom to find out who a session belongs to.
//
// - Passkeys are registered for the RP ID "bencrook.com", so one passkey works on
//   every subdomain. Passwords are allowed but the UI steers people to passkeys.
// - The session cookie is HttpOnly, Secure, SameSite=Lax and scoped to
//   Domain=bencrook.com, so signing in on one game signs you in on all of them.
//   Only a SHA-256 of the token is stored.
// - Passwords never reach the server: the browser stretches them with PBKDF2
//   (600,000 rounds, salted with the username) and the server stores an HMAC of
//   that with a per-user salt and a secret pepper. That keeps sign-in inside a
//   free-plan Worker's CPU budget while a stolen database is still useless offline.
import { WorkerEntrypoint } from "cloudflare:workers";
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
} from "@simplewebauthn/server";

const DAY = 86400000;
// Sessions roll: every visit (at most once a day) pushes the expiry back to a full
// SESSION_DAYS, so a device that's used now and then stays signed in for good.
// 400 days is the longest Chrome lets a cookie live; other browsers accept it too.
const SESSION_DAYS = 400;
const RENEW_AFTER_MS = DAY;        // renew once the session is this far into its term
const FRESH_MS = DAY;              // removing a sign-in method or deleting the account needs a sign-in this recent
const CHALLENGE_MS = 5 * 60000;
const COOKIE = "bc_session";
const MAX_CLUBS = 20, MAX_MEMBERS = 300;

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
// Usernames are only for signing in and are never shown to other players.
const RESERVED = new Set(["admin", "administrator", "root", "system"]);
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;  // 32 random bytes
const KEY_RE = /^[A-Za-z0-9_-]{43}$/;    // client-stretched password, 32 bytes
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

// ---- small helpers ---------------------------------------------------------------
const enc = new TextEncoder();
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256hex = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

async function hmac(env, data) {
  if (!env.PEPPER || env.PEPPER.length < 32) throw new Error("PEPPER secret is missing");
  const key = await crypto.subtle.importKey("raw", enc.encode(env.PEPPER), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
const fail = (status, message, code) => { throw new HttpError(status, message, code); };

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

const origins = (env) => String(env.ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);

function cookie(env, value, maxAgeSec) {
  const parts = [`${COOKIE}=${value}`, "Path=/", "HttpOnly", "Secure", "SameSite=Lax", `Max-Age=${maxAgeSec}`];
  if (env.COOKIE_DOMAIN) parts.push(`Domain=${env.COOKIE_DOMAIN}`);
  return parts.join("; ");
}
function readToken(cookieHeader) {
  for (const part of String(cookieHeader || "").split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === COOKIE) return part.slice(i + 1);
  }
  return null;
}

// ---- validation ------------------------------------------------------------------
function cleanUsername(v) {
  const s = String(v ?? "").trim().toLowerCase();
  return USERNAME_RE.test(s) ? s : null;
}
function needUsername(v) {
  const u = cleanUsername(v);
  if (!u) fail(400, "Usernames are 3–20 characters: letters, numbers and underscores.");
  return u;
}
// Real names: letters (any alphabet), spaces, hyphens, apostrophes and full stops.
function cleanName(v, label) {
  const s = String(v ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
  if (!s) fail(400, `Enter your ${label}.`);
  if (s.length > 30) fail(400, `Your ${label} can be up to 30 characters.`);
  if (!/^\p{L}[\p{L}\p{M}'’ .-]*$/u.test(s)) fail(400, `Your ${label} can only use letters, spaces, hyphens and apostrophes.`);
  return s;
}
function cleanClubName(v) {
  const s = String(v ?? "").normalize("NFC").replace(/[\p{C}]/gu, "").replace(/\s+/g, " ").trim();
  if (!s) fail(400, "Give the club a name.");
  if (s.length > 40) fail(400, "Club names can be up to 40 characters.");
  return s;
}
const cleanCode = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);

// ---- rate limiting -----------------------------------------------------------------
async function allow(env, key, limit, windowMs) {
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO throttle (key, count, reset_at) VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset_at < ?3 THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at < ?3 THEN ?2 ELSE reset_at END
     RETURNING count`
  ).bind(key, now + windowMs, now).first();
  return row.count <= limit;
}
const ipKey = async (env, request) => "ip:" + hex(await hmac(env, "ip:" + (request.headers.get("cf-connecting-ip") || "unknown"))).slice(0, 32);

async function throttleSignup(env, request) {
  if (!(await allow(env, "signup:" + (await ipKey(env, request)), 10, DAY))) fail(429, "Too many new accounts from here today. Try again tomorrow.");
  await env.DB.prepare("DELETE FROM throttle WHERE reset_at < ?").bind(Date.now() - DAY).run();
}

// ---- sessions ------------------------------------------------------------------------
async function loadSession(env, token) {
  if (!token || !TOKEN_RE.test(token)) return null;
  const row = await env.DB.prepare(
    `SELECT s.id AS sid, s.method, s.passkey_id, s.auth_at, s.expires_at,
            u.id, u.username, u.first_name, u.last_name, u.leaderboard
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`
  ).bind(await sha256hex(token)).first();
  return row && row.expires_at > Date.now() ? row : null;
}

async function startSession(env, userId, method, passkeyId = null) {
  const token = b64url(random(32));
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at < ?").bind(userId, now),
    env.DB.prepare("INSERT INTO sessions (id, user_id, method, passkey_id, auth_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(await sha256hex(token), userId, method, passkeyId, now, now + SESSION_DAYS * DAY),
  ]);
  return cookie(env, token, SESSION_DAYS * 86400);
}

// Push a session's expiry back to a full term, at most once a day. Returns the
// Set-Cookie header that carries the new expiry, or null when nothing changed. The row
// and the cookie must be renewed together, so only call this where the response sets it.
async function renewSession(env, s, token) {
  const now = Date.now();
  if (s.expires_at - now > SESSION_DAYS * DAY - RENEW_AFTER_MS) return null;
  await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE id = ?").bind(now + SESSION_DAYS * DAY, s.sid).run();
  return cookie(env, token, SESSION_DAYS * 86400);
}

function requireFresh(s) {
  if (Date.now() - s.auth_at > FRESH_MS) fail(403, "For safety, sign out and sign back in first, then try again.", "reauth");
}

// ---- WebAuthn challenges ---------------------------------------------------------------
async function saveChallenge(env, purpose, challenge, data = null) {
  const id = b64url(random(16));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM challenges WHERE expires_at < ?").bind(Date.now()),
    env.DB.prepare("INSERT INTO challenges (id, challenge, purpose, data, expires_at) VALUES (?, ?, ?, ?, ?)")
      .bind(id, challenge, purpose, data && JSON.stringify(data), Date.now() + CHALLENGE_MS),
  ]);
  return id;
}
// Single use: the row is deleted as it's read.
async function takeChallenge(env, id, purpose) {
  if (typeof id !== "string" || id.length > 64) fail(400, "That took too long. Try again.");
  const row = await env.DB.prepare("DELETE FROM challenges WHERE id = ? AND purpose = ? RETURNING challenge, data, expires_at").bind(id, purpose).first();
  if (!row || row.expires_at < Date.now()) fail(400, "That took too long. Try again.");
  return { challenge: row.challenge, data: row.data ? JSON.parse(row.data) : null };
}

const rp = (env) => ({ rpName: env.RP_NAME || env.RP_ID, rpID: env.RP_ID });

async function verifyNewPasskey(env, c, response) {
  let v;
  try {
    v = await verifyRegistrationResponse({
      response, expectedChallenge: c.challenge, expectedOrigin: origins(env), expectedRPID: env.RP_ID, requireUserVerification: true,
    });
  } catch (err) {
    console.warn("passkey registration failed:", err.message);
    fail(400, "That passkey couldn't be checked. Try again.");
  }
  if (!v.verified) fail(400, "That passkey couldn't be checked. Try again.");
  const { credential, credentialBackedUp } = v.registrationInfo;
  return {
    id: credential.id, publicKey: b64url(credential.publicKey), counter: credential.counter,
    transports: JSON.stringify(credential.transports || []), backedUp: credentialBackedUp ? 1 : 0,
  };
}
const insertPasskey = (env, userId, p) =>
  env.DB.prepare("INSERT INTO passkeys (id, user_id, public_key, counter, transports, backed_up, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(p.id, userId, p.publicKey, p.counter, p.transports, p.backedUp, Date.now());

// ---- passwords ---------------------------------------------------------------------------
const passwordHash = async (env, salt, key) => b64url(await hmac(env, `pw:${salt}:${key}`));
function needKey(v) {
  if (typeof v !== "string" || !KEY_RE.test(v)) fail(400, "Bad password data.");
  return v;
}
async function keysMatch(a, b) {
  const x = enc.encode(a), y = enc.encode(b);
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
}

// ---- account payload -------------------------------------------------------------------
async function me(env, s) {
  const [pk, pw, clubs] = await env.DB.batch([
    env.DB.prepare("SELECT id, backed_up, created_at, last_used_at FROM passkeys WHERE user_id = ? ORDER BY created_at").bind(s.id),
    env.DB.prepare("SELECT pw_hash IS NOT NULL AS has FROM users WHERE id = ?").bind(s.id),
    env.DB.prepare(
      `SELECT c.id, c.name, c.code, c.owner_id = ?1 AS owner,
              (SELECT COUNT(*) FROM club_members x WHERE x.club_id = c.id) AS members
       FROM club_members m JOIN clubs c ON c.id = m.club_id WHERE m.user_id = ?1 ORDER BY m.joined_at`
    ).bind(s.id),
  ]);
  return {
    user: {
      username: s.username, first: s.first_name, last: s.last_name, leaderboard: !!s.leaderboard,
      signedInWith: s.method,
      hasPassword: !!pw.results[0]?.has,
      passkeys: pk.results.map((p) => ({
        id: p.id, synced: !!p.backed_up, created: p.created_at, lastUsed: p.last_used_at, current: p.id === s.passkey_id,
      })),
      clubs: clubs.results.map((c) => ({ id: c.id, name: c.name, code: c.code, owner: !!c.owner, members: c.members })),
    },
  };
}

async function userClubCount(env, userId) {
  return (await env.DB.prepare("SELECT COUNT(*) AS n FROM club_members WHERE user_id = ?").bind(userId).first()).n;
}

// ---- HTTP API (reached through a game's /api/account/*) -----------------------------------
async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/account/, "") || "/";
  const method = request.method;

  // Every change must come from one of our own game pages. SameSite=Lax already stops
  // other sites; this also stops other bencrook.com subdomains that aren't games.
  let body = {};
  if (method !== "GET") {
    if (!origins(env).includes(request.headers.get("origin"))) fail(403, "Not allowed from here.");
    if (!(request.headers.get("content-type") || "").startsWith("application/json")) fail(415, "Expected JSON.");
    body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") fail(400, "Bad JSON.");
  }

  const s = await loadSession(env, readToken(request.headers.get("cookie")));
  const signedIn = () => s || fail(401, "Sign in first.", "signin");

  if (path === "/me" && method === "GET") {
    if (!s) return json({ user: null });
    const setCookie = await renewSession(env, s, readToken(request.headers.get("cookie")));
    return json(await me(env, s), 200, setCookie ? { "set-cookie": setCookie } : {});
  }

  // ---- create an account with a passkey (two steps) ----
  if (path === "/passkey/register-options" && method === "POST") {
    if (s) fail(400, "You're already signed in.");
    const username = needUsername(body.username);
    const first = cleanName(body.first, "first name"), last = cleanName(body.last, "surname");
    if (RESERVED.has(username)) fail(409, "That username isn't available.");
    if (await env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(username).first()) fail(409, "That username is taken.");
    const userId = b64url(random(16));
    const options = await generateRegistrationOptions({
      ...rp(env), userName: username, userID: enc.encode(userId), userDisplayName: `${first} ${last}`,
      attestationType: "none", authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    return json({ challengeId: await saveChallenge(env, "register", options.challenge, { userId, username, first, last }), options });
  }
  if (path === "/passkey/register" && method === "POST") {
    if (s) fail(400, "You're already signed in.");
    const c = await takeChallenge(env, body.challengeId, "register");
    const p = await verifyNewPasskey(env, c, body.response);
    await throttleSignup(env, request);
    const { userId, username, first, last } = c.data;
    try {
      await env.DB.batch([
        env.DB.prepare("INSERT INTO users (id, username, first_name, last_name, created_at) VALUES (?, ?, ?, ?, ?)")
          .bind(userId, username, first, last, Date.now()),
        insertPasskey(env, userId, p),
      ]);
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) fail(409, "That username was just taken. Pick another.");
      throw err;
    }
    const setCookie = await startSession(env, userId, "passkey", p.id);
    return json({ ok: true }, 200, { "set-cookie": setCookie });
  }

  // ---- sign in with a passkey (two steps, no username needed) ----
  if (path === "/passkey/login-options" && method === "POST") {
    const options = await generateAuthenticationOptions({ rpID: env.RP_ID, userVerification: "required" });
    return json({ challengeId: await saveChallenge(env, "login", options.challenge), options });
  }
  if (path === "/passkey/login" && method === "POST") {
    const c = await takeChallenge(env, body.challengeId, "login");
    const credId = body.response?.id;
    if (typeof credId !== "string" || credId.length > 1400) fail(400, "Bad passkey response.");
    const row = await env.DB.prepare("SELECT id, user_id, public_key, counter, transports FROM passkeys WHERE id = ?").bind(credId).first();
    if (!row) fail(400, "That passkey isn't linked to an account. It may have been removed.");
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response: body.response, expectedChallenge: c.challenge, expectedOrigin: origins(env), expectedRPID: env.RP_ID,
        requireUserVerification: true,
        credential: { id: row.id, publicKey: unb64url(row.public_key), counter: row.counter, transports: JSON.parse(row.transports || "[]") },
      });
    } catch (err) {
      console.warn("passkey sign-in failed:", err.message);
      fail(400, "That passkey couldn't be checked. Try again.");
    }
    if (!v.verified) fail(400, "That passkey couldn't be checked. Try again.");
    await env.DB.prepare("UPDATE passkeys SET counter = ?, backed_up = ?, last_used_at = ? WHERE id = ?")
      .bind(v.authenticationInfo.newCounter, v.authenticationInfo.credentialBackedUp ? 1 : 0, Date.now(), row.id).run();
    const setCookie = await startSession(env, row.user_id, "passkey", row.id);
    return json({ ok: true }, 200, { "set-cookie": setCookie });
  }

  // ---- add another passkey to a signed-in account ----
  if (path === "/passkey/add-options" && method === "POST") {
    const u = signedIn();
    const { results } = await env.DB.prepare("SELECT id, transports FROM passkeys WHERE user_id = ?").bind(u.id).all();
    if (results.length >= 20) fail(400, "That's the most passkeys one account can have.");
    const options = await generateRegistrationOptions({
      ...rp(env), userName: u.username, userID: enc.encode(u.id), userDisplayName: `${u.first_name} ${u.last_name}`,
      attestationType: "none", authenticatorSelection: { residentKey: "required", userVerification: "required" },
      excludeCredentials: results.map((p) => ({ id: p.id, transports: JSON.parse(p.transports || "[]") })),
    });
    return json({ challengeId: await saveChallenge(env, "add", options.challenge, { userId: u.id }), options });
  }
  if (path === "/passkey/add" && method === "POST") {
    const u = signedIn();
    const c = await takeChallenge(env, body.challengeId, "add");
    if (c.data?.userId !== u.id) fail(400, "That took too long. Try again.");
    const p = await verifyNewPasskey(env, c, body.response);
    try { await insertPasskey(env, u.id, p).run(); }
    catch (err) { if (String(err.message).includes("UNIQUE")) fail(409, "That passkey is already saved."); throw err; }
    return json(await me(env, u));
  }
  if (path === "/passkey/remove" && method === "POST") {
    const u = signedIn();
    requireFresh(u);
    const [n, pw] = await env.DB.batch([
      env.DB.prepare("SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?").bind(u.id),
      env.DB.prepare("SELECT pw_hash IS NOT NULL AS has FROM users WHERE id = ?").bind(u.id),
    ]);
    if (n.results[0].n + (pw.results[0].has ? 1 : 0) <= 1) fail(400, "That's your only way to sign in, so it can't be removed.");
    // Anything signed in with that passkey is signed out too.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM passkeys WHERE id = ? AND user_id = ?").bind(String(body.id || ""), u.id),
      env.DB.prepare("DELETE FROM sessions WHERE passkey_id = ? AND user_id = ? AND id != ?").bind(String(body.id || ""), u.id, u.sid),
    ]);
    return json(await me(env, u));
  }

  // ---- passwords (allowed, but passkeys are encouraged) ----
  if (path === "/password/register" && method === "POST") {
    if (s) fail(400, "You're already signed in.");
    const username = needUsername(body.username);
    const first = cleanName(body.first, "first name"), last = cleanName(body.last, "surname");
    const key = needKey(body.key);
    if (RESERVED.has(username)) fail(409, "That username isn't available.");
    await throttleSignup(env, request);
    const userId = b64url(random(16)), salt = b64url(random(16));
    try {
      await env.DB.prepare("INSERT INTO users (id, username, first_name, last_name, pw_salt, pw_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(userId, username, first, last, salt, await passwordHash(env, salt, key), Date.now()).run();
    } catch (err) {
      if (String(err.message).includes("UNIQUE")) fail(409, "That username is taken.");
      throw err;
    }
    return json({ ok: true }, 200, { "set-cookie": await startSession(env, userId, "password") });
  }
  if (path === "/password/login" && method === "POST") {
    const username = cleanUsername(body.username);
    const key = needKey(body.key);
    if (!username) fail(401, "Wrong username or password.");
    if (!(await allow(env, "login:" + username, 10, 15 * 60000)) || !(await allow(env, "login" + (await ipKey(env, request)), 40, 15 * 60000))) {
      fail(429, "Too many tries. Wait 15 minutes and try again.");
    }
    const row = await env.DB.prepare("SELECT id, pw_salt, pw_hash FROM users WHERE username = ?").bind(username).first();
    // Hash even when there's no such user, so timing doesn't reveal which usernames exist.
    const h = await passwordHash(env, row?.pw_salt || "none", key);
    if (!row?.pw_hash || !(await keysMatch(h, row.pw_hash))) fail(401, "Wrong username or password.");
    await env.DB.prepare("DELETE FROM throttle WHERE key = ?").bind("login:" + username).run();
    return json({ ok: true }, 200, { "set-cookie": await startSession(env, row.id, "password") });
  }
  if (path === "/password/remove" && method === "POST") {
    const u = signedIn();
    requireFresh(u);
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?").bind(u.id).first();
    if (!n.n) fail(400, "Add a passkey first, so you can still sign in.");
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET pw_salt = NULL, pw_hash = NULL WHERE id = ?").bind(u.id),
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND method = 'password' AND id != ?").bind(u.id, u.sid),
    ]);
    return json(await me(env, u));
  }

  // ---- profile ----
  if (path === "/profile" && method === "POST") {
    const u = signedIn();
    const first = body.first === undefined ? u.first_name : cleanName(body.first, "first name");
    const last = body.last === undefined ? u.last_name : cleanName(body.last, "surname");
    const board = body.leaderboard === undefined ? u.leaderboard : body.leaderboard ? 1 : 0;
    await env.DB.prepare("UPDATE users SET first_name = ?, last_name = ?, leaderboard = ? WHERE id = ?").bind(first, last, board, u.id).run();
    return json(await me(env, { ...u, first_name: first, last_name: last, leaderboard: board }));
  }
  if (path === "/logout" && method === "POST") {
    if (s) await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(s.sid).run();
    return json({ ok: true }, 200, { "set-cookie": cookie(env, "", 0) });
  }
  if (path === "/delete" && method === "POST") {
    const u = signedIn();
    requireFresh(u);
    if (cleanUsername(body.username) !== u.username) fail(400, "Type your username to confirm.");
    // Passkeys, sessions and club memberships go with the user (ON DELETE CASCADE).
    await env.DB.batch([
      env.DB.prepare("DELETE FROM users WHERE id = ?").bind(u.id),
      env.DB.prepare("DELETE FROM clubs WHERE id NOT IN (SELECT club_id FROM club_members)"),
    ]);
    return json({ ok: true }, 200, { "set-cookie": cookie(env, "", 0) });
  }

  // ---- clubs ----
  if (path === "/clubs/create" && method === "POST") {
    const u = signedIn();
    const name = cleanClubName(body.name);
    if ((await userClubCount(env, u.id)) >= MAX_CLUBS) fail(400, `You can be in up to ${MAX_CLUBS} clubs.`);
    const id = b64url(random(12));
    for (let attempt = 0; ; attempt++) {
      const code = [...random(8)].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
      try {
        await env.DB.batch([
          env.DB.prepare("INSERT INTO clubs (id, name, code, owner_id, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, name, code, u.id, Date.now()),
          env.DB.prepare("INSERT INTO club_members (club_id, user_id, joined_at) VALUES (?, ?, ?)").bind(id, u.id, Date.now()),
        ]);
        break;
      } catch (err) {
        if (attempt < 3 && String(err.message).includes("UNIQUE")) continue;
        throw err;
      }
    }
    return json(await me(env, u));
  }
  if (path === "/clubs/lookup" && method === "GET") {
    signedIn();
    const club = await env.DB.prepare(
      "SELECT name, (SELECT COUNT(*) FROM club_members m WHERE m.club_id = clubs.id) AS members FROM clubs WHERE code = ?"
    ).bind(cleanCode(url.searchParams.get("code"))).first();
    if (!club) fail(404, "No club has that code.");
    return json({ name: club.name, members: club.members });
  }
  if (path === "/clubs/join" && method === "POST") {
    const u = signedIn();
    const club = await env.DB.prepare(
      "SELECT id, (SELECT COUNT(*) FROM club_members m WHERE m.club_id = clubs.id) AS members FROM clubs WHERE code = ?"
    ).bind(cleanCode(body.code)).first();
    if (!club) fail(404, "No club has that code.");
    if (club.members >= MAX_MEMBERS) fail(400, "That club is full.");
    if ((await userClubCount(env, u.id)) >= MAX_CLUBS) fail(400, `You can be in up to ${MAX_CLUBS} clubs.`);
    await env.DB.prepare("INSERT OR IGNORE INTO club_members (club_id, user_id, joined_at) VALUES (?, ?, ?)").bind(club.id, u.id, Date.now()).run();
    return json(await me(env, u));
  }
  if (path === "/clubs/leave" && method === "POST") {
    const u = signedIn();
    const id = String(body.id || "");
    // If the owner leaves, the longest-standing member takes over. Empty clubs are deleted.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM club_members WHERE club_id = ? AND user_id = ?").bind(id, u.id),
      env.DB.prepare(
        `UPDATE clubs SET owner_id = (SELECT user_id FROM club_members WHERE club_id = ?1 ORDER BY joined_at LIMIT 1)
         WHERE id = ?1 AND owner_id = ?2`
      ).bind(id, u.id),
      env.DB.prepare("DELETE FROM clubs WHERE id = ? AND NOT EXISTS (SELECT 1 FROM club_members WHERE club_id = ?)").bind(id, id),
    ]);
    return json(await me(env, u));
  }
  if (path === "/clubs/delete" && method === "POST") {
    const u = signedIn();
    await env.DB.prepare("DELETE FROM clubs WHERE id = ? AND owner_id = ?").bind(String(body.id || ""), u.id).run();
    return json(await me(env, u));
  }

  fail(404, "Not found.");
}

// ---- entry point -------------------------------------------------------------------------
const fullName = (u) => `${u.first_name} ${u.last_name}`;
const idList = (ids) => JSON.stringify([...new Set((Array.isArray(ids) ? ids : []).filter((x) => typeof x === "string"))].slice(0, 2000));

export default class Accounts extends WorkerEntrypoint {
  async fetch(request) {
    try {
      return await handle(request, this.env);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message, code: err.code }, err.status);
      console.error(err);
      return json({ error: "Something went wrong." }, 500);
    }
  }

  // ---- RPC for games (service binding only; not reachable from the internet) ----

  // Who a session token belongs to, or null. With { renew: true } the session is also
  // extended when due, and setCookie is the header the game must send back with its
  // response (games do this on the request every page load makes, e.g. /api/me).
  async session(token, { renew = false } = {}) {
    const s = await loadSession(this.env, token);
    return s && {
      id: s.id, username: s.username, first: s.first_name, last: s.last_name, name: fullName(s),
      leaderboard: !!s.leaderboard, method: s.method, passkeyId: s.passkey_id, authAt: s.auth_at,
      setCookie: renew ? await renewSession(this.env, s, token) : null,
    };
  }

  // Names for a list of user ids. By default only people who appear on global
  // leaderboards; { all: true } (admin views) includes everyone, flagged.
  async names(ids, { all = false } = {}) {
    const { results } = await this.env.DB.prepare(
      `SELECT id, first_name, last_name, leaderboard FROM users
       WHERE id IN (SELECT value FROM json_each(?))${all ? "" : " AND leaderboard = 1"}`
    ).bind(idList(ids)).all();
    return results.map((u) => ({ id: u.id, name: fullName(u), leaderboard: !!u.leaderboard }));
  }

  async clubsOf(userId) {
    const { results } = await this.env.DB.prepare(
      "SELECT c.id, c.name FROM club_members m JOIN clubs c ON c.id = m.club_id WHERE m.user_id = ? ORDER BY m.joined_at"
    ).bind(String(userId)).all();
    return results;
  }

  // A club's members, but only for someone who is in it. Joining a club is how a
  // player agrees to share their scores with its members.
  async clubMembers(userId, clubId) {
    const [club, members] = await this.env.DB.batch([
      this.env.DB.prepare("SELECT c.id, c.name, c.code FROM clubs c JOIN club_members m ON m.club_id = c.id AND m.user_id = ? WHERE c.id = ?").bind(String(userId), String(clubId)),
      this.env.DB.prepare("SELECT u.id, u.first_name, u.last_name FROM club_members m JOIN users u ON u.id = m.user_id WHERE m.club_id = ?").bind(String(clubId)),
    ]);
    if (!club.results.length) return null;
    const c = club.results[0];
    return { id: c.id, name: c.name, code: c.code, members: members.results.map((u) => ({ id: u.id, name: fullName(u) })) };
  }
}
