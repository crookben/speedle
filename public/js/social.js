// Accounts, clubs and leaderboards for speedle: the "season ticket" and "leaderboard"
// sheets. Sign-in itself is in account.js (shared by every bencrook.com game).
// Everything typed by players (names, club names) is escaped before it's drawn.
import { account, passkeysSupported, MIN_PASSWORD } from "./account.js";

const $ = (s, el = document) => el.querySelector(s);
let ctx;               // { esc, toast, fmt, date, dayNumber, dateLabel, onSignIn, onSignOut }
let user = null;       // { first, last, name, username, leaderboard } from /api/me
let details = null;    // full account (passkeys, clubs) while the sheet is open
let view = "home";     // signed-out views: home | create | password
let invite = null;     // club code from a ?club= link, waiting to be joined
let boardClub = "";    // which leaderboard tab is showing ("" = everyone)
let mini = { data: null, club: "", loading: null }; // the results screen's leaderboard card

const ICON = {
  key: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.2-8.2M17 6l2.5 2.5M14.5 8.5 17 11"/></svg>`,
  arrow: `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`,
  person: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.5" r="3.6"/><path d="M4.8 20c.9-3.6 3.7-5.6 7.2-5.6s6.3 2 7.2 5.6"/></svg>`,
};

export const signedInUser = () => user;

export function initSocial(options) {
  ctx = options;
  const params = new URLSearchParams(location.search);
  const code = (params.get("club") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
  if (code) {
    invite = code;
    params.delete("club");
    history.replaceState(null, "", location.pathname + (params.size ? `?${params}` : ""));
  }
  $("#acctBtn").onclick = () => openAccount();
  $("#boardBtn").onclick = () => openBoard();
  for (const id of ["account", "board"]) {
    const d = $("#" + id);
    d.addEventListener("click", (e) => { if (e.target === d || e.target.closest("[data-close]")) d.close(); });
  }
  // Buttons inside re-rendered views.
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-board], [data-acct]");
    if (!b) return;
    if (b.hasAttribute("data-board")) openBoard(b.dataset.board || "");
    else { $("#board").close(); openAccount(b.dataset.acct || ""); }
  });
}

// Called once /api/me has answered.
export function setUser(u) {
  if (u?.username !== user?.username) mini = { data: null, club: "", loading: null };
  user = u;
  const b = $("#acctBtn");
  if (user) {
    b.innerHTML = `<span class="initials">${ctx.esc((user.first[0] + user.last[0]).toUpperCase())}</span>`;
    b.title = b.ariaLabel = `${user.name} · account`;
  } else {
    b.innerHTML = ICON.person;
    b.title = b.ariaLabel = "Sign in";
  }
  if (invite) openAccount();
}

function busy(btn, on) {
  if (!btn) return;
  btn.disabled = on;
  btn.classList.toggle("busy", on);
}
// Run an account action from a button, with errors shown as a toast.
async function act(btn, fn) {
  busy(btn, true);
  try { return await fn(); }
  catch (err) { if (!err.cancelled) ctx.toast(err.message, true); return null; }
  finally { busy(btn, false); }
}

// ---------- account sheet ----------
export async function openAccount(which = "") {
  const d = $("#account");
  if (!d.open) d.showModal();
  if (which === "create" || which === "password" || which === "home") view = which;
  if (user) {
    $("#acctBody").innerHTML = `<p class="eyebrow">Season ticket</p><p class="lede small muted">Loading…</p>`;
    try { details = (await account.me()).user; }
    catch (err) { ctx.toast(err.message, true); return; }
    if (!details) { user = null; ctx.onSignOut(); }
  }
  render(which === "clubs" ? "#clubs" : "");
}

function render(scrollTo = "") {
  const body = $("#acctBody");
  body.innerHTML = user && details ? accountHTML() : signedOutHTML();
  bind(body);
  if (scrollTo) $(scrollTo, body)?.scrollIntoView({ block: "start" });
}

async function signedIn(what) {
  details = null;
  await ctx.onSignIn(); // claims this device's results, reloads /api/me, updates the page
  ctx.toast(what);
  if (invite) return openAccount();
  $("#account").close();
}

function signedOutHTML() {
  const esc = ctx.esc;
  const canPasskey = passkeysSupported();
  const lead = invite ? `<p class="callout">You've been invited to a club. Sign in or create an account to join it.</p>` : "";
  if (view === "create") {
    return `
      <p class="eyebrow">Season ticket · new</p>
      <h2 class="sheet-title">Create an account.</h2>
      ${lead}
      <form class="acct-form" id="createForm" novalidate>
        <div class="two">
          <label class="fld"><span>First name</span><input class="tin" name="first" autocomplete="given-name" maxlength="30" required /></label>
          <label class="fld"><span>Surname</span><input class="tin" name="last" autocomplete="family-name" maxlength="30" required /></label>
        </div>
        <label class="fld"><span>Username</span><input class="tin" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="20" required />
          <small>3–20 letters, numbers or underscores.</small></label>
        <label class="fld" id="pwField" ${canPasskey ? "hidden" : ""}><span>Password</span><input class="tin" type="password" name="password" autocomplete="new-password" minlength="${MIN_PASSWORD}" />
          <small>At least ${MIN_PASSWORD} characters. There's no email on accounts, so a forgotten password can't be reset.</small></label>
        <button class="cta" id="createGo">${canPasskey
          ? `<span>Create with a passkey<small>Recommended · Face ID, Touch ID or your phone</small></span>${ICON.key}`
          : `<span>Create account<small>with a password</small></span>${ICON.arrow}`}</button>
        ${canPasskey ? `<p class="acct-alt"><button type="button" class="linkbtn" id="usePw">Use a password instead</button></p>` : ""}
        <p class="fine">Your first name and surname appear on leaderboards. You can take yourself off the global board at any time, and clubs only see you if you join them.</p>
      </form>
      <p class="acct-alt">Already riding? <button class="linkbtn" data-view="home">Sign in</button></p>`;
  }
  if (view === "password" || !canPasskey) {
    return `
      <p class="eyebrow">Season ticket</p>
      <h2 class="sheet-title">Sign in.</h2>
      ${lead}
      <form class="acct-form" id="pwForm" novalidate>
        <label class="fld"><span>Username</span><input class="tin" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="20" required /></label>
        <label class="fld"><span>Password</span><input class="tin" type="password" name="password" autocomplete="current-password" required /></label>
        <button class="cta" id="pwGo"><span>Sign in<small>with your password</small></span>${ICON.arrow}</button>
      </form>
      <p class="acct-alt">${canPasskey ? `<button class="linkbtn" data-view="home">Use a passkey instead</button> · ` : ""}<button class="linkbtn" data-view="create">Create an account</button></p>`;
  }
  return `
    <p class="eyebrow">Season ticket</p>
    <h2 class="sheet-title">Keep your line.</h2>
    ${lead}
    <p class="lede small">Sign in to keep your scores on every device, join clubs with friends and see the leaderboards. One account works for every game on bencrook.com.</p>
    <div class="acct-actions">
      <button class="cta" id="pkGo"><span>Sign in with a passkey<small>Face ID, Touch ID or your phone</small></span>${ICON.key}</button>
    </div>
    <p class="acct-alt">New here? <button class="linkbtn" data-view="create">Create an account</button> · <button class="linkbtn" data-view="password">Use a password</button></p>
    ${invite ? "" : `<p class="fine">Playing without an account is fine too. Your scores still count, they just stay on this device.</p>`}`;
}

const dateShort = (ms) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

function accountHTML() {
  const esc = ctx.esc, u = details;
  const pk = u.passkeys;
  const clubs = u.clubs.map((c) => `
    <div class="acct-row">
      <span class="acct-what"><b>${esc(c.name)}</b><small>${c.members} member${c.members === 1 ? "" : "s"} · code ${esc(c.code)}${c.owner ? " · you started it" : ""}</small></span>
      <span class="acct-btns">
        <button class="ghost sm" data-invite="${esc(c.code)}" data-name="${esc(c.name)}">Invite</button>
        <button class="ghost sm" data-leave="${esc(c.id)}" data-name="${esc(c.name)}">Leave</button>
        ${c.owner ? `<button class="ghost sm danger" data-delclub="${esc(c.id)}" data-name="${esc(c.name)}">Delete</button>` : ""}
      </span>
    </div>`).join("");
  const keys = pk.map((p, i) => `
    <div class="acct-row">
      <span class="acct-what"><b>Passkey ${pk.length > 1 ? i + 1 : ""}${p.current ? ` <em class="pill">this sign-in</em>` : ""}</b>
        <small>${p.synced ? "synced across your devices" : "this device only"} · added ${dateShort(p.created)}${p.lastUsed ? ` · last used ${dateShort(p.lastUsed)}` : ""}</small></span>
      ${pk.length + (u.hasPassword ? 1 : 0) > 1 ? `<span class="acct-btns"><button class="ghost sm" data-rmkey="${esc(p.id)}" data-current="${p.current ? 1 : ""}">Remove</button></span>` : ""}
    </div>`).join("");
  return `
    <p class="eyebrow">Season ticket</p>
    <h2 class="sheet-title">${esc(u.first)} ${esc(u.last)}</h2>
    <p class="acct-user">@${esc(u.username)} · <button class="linkbtn" id="editName">change name</button></p>
    <form class="acct-form" id="nameForm" hidden novalidate>
      <div class="two">
        <label class="fld"><span>First name</span><input class="tin" name="first" value="${esc(u.first)}" autocomplete="given-name" maxlength="30" /></label>
        <label class="fld"><span>Surname</span><input class="tin" name="last" value="${esc(u.last)}" autocomplete="family-name" maxlength="30" /></label>
      </div>
      <div class="acct-btns"><button class="ghost sm" id="nameGo">Save name</button></div>
    </form>

    ${!pk.length ? `<div class="callout"><b>Add a passkey.</b> Sign in with Face ID, Touch ID or your phone instead of a password. Nothing to remember, and it can't be phished or guessed.
      <div class="acct-btns"><button class="cta small" data-addkey><span>Add a passkey</span>${ICON.key}</button></div></div>` : ""}

    ${invite ? `<div class="callout" id="invite"><span class="lede small muted">Looking up your club invite…</span></div>` : ""}

    <section class="acct-sec">
      <h3>Leaderboards</h3>
      <label class="switch-row">
        <span><b>Show me on the global leaderboard</b><small>Each day's top 3 are shown by name, to anyone who visits. Clubs you're in always see your scores.</small></span>
        <input type="checkbox" id="lbToggle" ${u.leaderboard ? "checked" : ""} /><i class="switch" aria-hidden="true"></i>
      </label>
    </section>

    <section class="acct-sec" id="clubs">
      <h3>Clubs</h3>
      ${clubs || `<p class="fine">A club is a private leaderboard for friends, family or work. Everyone in it sees each other's scores.</p>`}
      <form class="inline-form" id="clubNew"><input class="tin" name="name" placeholder="New club name" maxlength="40" aria-label="New club name" /><button class="ghost sm">Start club</button></form>
      <form class="inline-form" id="clubJoin"><input class="tin" name="code" placeholder="Invite code" maxlength="12" autocapitalize="characters" spellcheck="false" aria-label="Invite code" /><button class="ghost sm">Join</button></form>
    </section>

    <section class="acct-sec">
      <h3>Signing in</h3>
      ${keys}
      ${u.hasPassword ? `<div class="acct-row"><span class="acct-what"><b>Password</b><small>${pk.length ? "Passkeys are safer. You can remove the password now you have one." : "Add a passkey, then you can remove the password."}</small></span>
        ${pk.length ? `<span class="acct-btns"><button class="ghost sm" id="rmPw">Remove</button></span>` : ""}</div>` : ""}
      ${pk.length ? `<div class="acct-btns left"><button class="ghost sm" data-addkey>+ Add a passkey</button></div>` : ""}
    </section>

    <div class="acct-foot">
      <button class="ghost" id="signOut">Sign out</button>
      <button class="linkbtn danger" id="delAcct">Delete account</button>
    </div>`;
}

function bind(body) {
  body.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => { view = b.dataset.view; render(); }));
  const f = (sel) => $(sel, body);

  f("#pkGo")?.addEventListener("click", (e) => act(e.currentTarget, async () => {
    await account.signInWithPasskey();
    await signedIn("Signed in");
  }));

  f("#usePw")?.addEventListener("click", () => {
    f("#pwField").hidden = false;
    f("#usePw").parentElement.innerHTML = `<span class="fine">Passkeys are safer than passwords: nothing to remember, and they can't be phished or guessed.</span>`;
    f("#createGo").innerHTML = `<span>Create account<small>with a password</small></span>${ICON.arrow}`;
    f("[name=password]").focus();
  });
  f("#createForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.currentTarget, v = Object.fromEntries(new FormData(form));
    const withPassword = !f("#pwField").hidden;
    act(f("#createGo"), async () => {
      if (withPassword) await account.signUpWithPassword(v);
      else await account.signUpWithPasskey(v);
      await signedIn(`Welcome aboard, ${v.first.trim()}`);
    });
  });
  f("#pwForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.currentTarget));
    act(f("#pwGo"), async () => {
      await account.signInWithPassword(v.username, v.password);
      await signedIn("Signed in");
    });
  });

  if (!details) return;
  // ---- signed in ----
  const update = (d) => { if (d?.user) { details = d.user; render(); refreshResultsBoard(); } };
  f("#editName")?.addEventListener("click", () => { f("#nameForm").hidden = !f("#nameForm").hidden; });
  f("#nameForm")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.currentTarget));
    act(f("#nameGo"), async () => { update(await account.updateProfile(v)); await ctx.onSignIn(true); ctx.toast("Name saved"); });
  });
  f("#lbToggle")?.addEventListener("change", (e) => {
    const on = e.currentTarget.checked;
    act(null, async () => {
      update(await account.updateProfile({ leaderboard: on }));
      await ctx.onSignIn(true);
      refreshResultsBoard();
      ctx.toast(on ? "You're on the global leaderboard" : "You're off the global leaderboard");
    }).then((r) => { if (!r) e.target.checked = !on; });
  });
  body.querySelectorAll("[data-addkey]").forEach((b) => (b.onclick = () => act(b, async () => {
    update(await account.addPasskey());
    ctx.toast("Passkey added");
  })));
  body.querySelectorAll("[data-rmkey]").forEach((b) => (b.onclick = () => {
    if (!confirm(b.dataset.current ? "Remove the passkey you signed in with? You'll be signed out here." : "Remove this passkey? Anything signed in with it is signed out.")) return;
    act(b, async () => {
      const d = await account.removePasskey(b.dataset.rmkey);
      if (b.dataset.current) { await ctx.onSignOut(); details = null; render(); ctx.toast("Passkey removed"); return; }
      update(d); ctx.toast("Passkey removed");
    });
  }));
  f("#rmPw")?.addEventListener("click", (e) => {
    if (!confirm("Remove your password? You'll sign in with your passkey from now on.")) return;
    act(e.currentTarget, async () => { update(await account.removePassword()); ctx.toast("Password removed"); });
  });

  f("#clubNew")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = new FormData(e.currentTarget).get("name");
    act(e.submitter, async () => { update(await account.createClub(name)); ctx.toast("Club started. Invite your friends"); });
  });
  f("#clubJoin")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const code = new FormData(e.currentTarget).get("code");
    act(e.submitter, async () => { update(await account.joinClub(code)); ctx.toast("Joined the club"); });
  });
  body.querySelectorAll("[data-invite]").forEach((b) => (b.onclick = () => shareInvite(b.dataset.invite, b.dataset.name)));
  body.querySelectorAll("[data-leave]").forEach((b) => (b.onclick = () => {
    if (!confirm(`Leave ${b.dataset.name}? Its members won't see your scores any more.`)) return;
    act(b, async () => { update(await account.leaveClub(b.dataset.leave)); if (boardClub === b.dataset.leave) boardClub = ""; ctx.toast("Left the club"); });
  }));
  body.querySelectorAll("[data-delclub]").forEach((b) => (b.onclick = () => {
    if (!confirm(`Delete ${b.dataset.name} for everyone in it?`)) return;
    act(b, async () => { update(await account.deleteClub(b.dataset.delclub)); if (boardClub === b.dataset.delclub) boardClub = ""; ctx.toast("Club deleted"); });
  }));

  f("#signOut")?.addEventListener("click", (e) => act(e.currentTarget, async () => {
    await account.signOut();
    await ctx.onSignOut();
    details = null; view = "home";
    $("#account").close();
    ctx.toast("Signed out");
  }));
  f("#delAcct")?.addEventListener("click", () => {
    const typed = prompt(`This deletes your account, passkeys and club memberships. Your past scores stay in each day's stats without your name.\n\nType your username (${details.username}) to confirm.`);
    if (typed === null) return;
    act(null, async () => {
      await account.deleteAccount(typed);
      await ctx.onSignOut();
      details = null; view = "home";
      $("#account").close();
      ctx.toast("Account deleted");
    });
  });

  if (invite) showInvite();
}

async function showInvite() {
  const box = $("#invite");
  const code = invite;
  try {
    const club = await account.lookupClub(code);
    if (details.clubs.some((c) => c.code === code)) {
      invite = null;
      box.innerHTML = `<b>You're already in ${ctx.esc(club.name)}.</b>`;
      return;
    }
    box.innerHTML = `<b>Join ${ctx.esc(club.name)}?</b> ${club.members} member${club.members === 1 ? "" : "s"}. Everyone in a club sees each other's scores.
      <div class="acct-btns"><button class="cta small" id="inviteGo"><span>Join club</span>${ICON.arrow}</button><button class="ghost sm" id="inviteNo">Not now</button></div>`;
    $("#inviteGo").onclick = (e) => act(e.currentTarget, async () => {
      const d = await account.joinClub(code);
      invite = null; details = d.user; render();
      ctx.toast(`Joined ${club.name}`);
    });
    $("#inviteNo").onclick = () => { invite = null; box.remove(); };
  } catch (err) {
    invite = null;
    box.innerHTML = `<span class="lede small muted">${ctx.esc(err.message)}</span>`;
  }
}

async function shareInvite(code, name) {
  const url = `${location.origin}/?club=${encodeURIComponent(code)}`;
  const text = `Join my speedle club, ${name}: ${url}`;
  try {
    if (navigator.share && matchMedia("(pointer: coarse)").matches) await navigator.share({ text });
    else { await navigator.clipboard.writeText(url); ctx.toast("Invite link copied"); }
  } catch {}
}

// The nudge for someone who isn't signed in. Their place stays a mystery until they do.
function joinPitch() {
  return `<div class="join-pitch">
    <p><b>Where did you place today?</b> Create an account to see your rank and get your name on the board. Your scores are kept on every device, and you can race friends in a club.</p>
    <div class="join-btns">
      <button class="cta small" data-acct="create"><span>Create an account</span>${ICON.key}</button>
      <span class="join-alt">or <button class="linkbtn" data-acct="home">sign in</button></span>
    </div>
  </div>`;
}

// ---------- leaderboard sheet ----------
export async function openBoard(clubId) {
  if (clubId !== undefined) boardClub = clubId;
  const d = $("#board");
  if (!d.open) d.showModal();
  const body = $("#boardBody");
  const head = `<p class="eyebrow">Leaderboard · Line <b>№${ctx.dayNumber}</b> · ${ctx.esc(ctx.dateLabel)}</p>`;
  if (!user) boardClub = "";
  body.innerHTML = `${head}<p class="lede small muted">Loading…</p>`;
  let data;
  try {
    const q = user && boardClub ? `&club=${encodeURIComponent(boardClub)}` : "";
    const r = await fetch(`/api/leaderboard?date=${ctx.date}${q}`);
    data = await r.json();
    if (r.status === 404 && boardClub) { boardClub = ""; return openBoard(); }
    if (!r.ok) throw new Error(data.error || "Couldn't load the leaderboard.");
  } catch (err) {
    body.innerHTML = `${head}<p class="lede small">${ctx.esc(err.message)}</p>`;
    return;
  }
  body.innerHTML = head + boardHTML(data);
  body.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => openBoard(b.dataset.tab)));
  body.querySelector("[data-share-club]")?.addEventListener("click", (e) => shareInvite(e.currentTarget.dataset.shareClub, data.club.name));
}

function boardHTML(data) {
  const esc = ctx.esc;
  if (!user) {
    const rows = data.rows.map((r) => `
      <div class="lb-row${r.rank <= 3 ? ` p${r.rank}` : ""}"><span class="rk">${r.rank}</span><span class="nm">${esc(r.name)}</span>
        <span class="meta">${r.steps}/${r.par}</span><span class="meta">${ctx.fmt(r.ms)}</span><span class="pt">${r.score.toLocaleString()}</span></div>`).join("");
    return `<h2 class="sheet-title">Top of the line.</h2>
      ${rows ? `<div class="board lb"><div class="lb-row head"><span>№</span><span>Rider</span><span class="meta">Stops</span><span class="meta">Clock</span><span>Points</span></div>${rows}</div>`
        : `<div class="lb-empty">No one's on today's board yet. It could be you.</div>`}
      ${joinPitch()}`;
  }
  const tabs = `<div class="lb-tabs" role="tablist">
    <button class="lb-tab${data.club ? "" : " on"}" data-tab="" role="tab">Everyone</button>
    ${data.clubs.map((c) => `<button class="lb-tab${data.club?.id === c.id ? " on" : ""}" data-tab="${esc(c.id)}" role="tab">${esc(c.name)}</button>`).join("")}
    <button class="lb-tab add" data-acct="clubs">${data.clubs.length ? "+ Club" : "+ Start a club"}</button>
  </div>`;
  const rows = data.rows.map((r) => `
    <div class="lb-row${r.you ? " you" : ""}${r.rank <= 3 ? ` p${r.rank}` : ""}">
      <span class="rk">${r.rank}</span>
      <span class="nm">${esc(r.name)}${r.you ? ` <em>you</em>` : ""}</span>
      <span class="meta">${r.steps}/${r.par}</span>
      <span class="meta">${ctx.fmt(r.ms)}</span>
      <span class="pt">${r.score.toLocaleString()}</span>
    </div>`).join("");
  const table = data.rows.length ? `<div class="board lb">
      <div class="lb-row head"><span>№</span><span>Rider</span><span class="meta">Stops</span><span class="meta">Clock</span><span>Points</span></div>
      ${rows}</div>`
    : `<div class="lb-empty">${data.club ? "No one in this club has ridden this line yet." : "No signed-in riders on this line yet. Be the first."}</div>`;

  if (data.club) {
    return `<h2 class="sheet-title">${esc(data.club.name)}</h2>${tabs}${table}
      <p class="lb-note">${data.rows.length} of ${data.club.members} member${data.club.members === 1 ? "" : "s"} rode this line. <button class="linkbtn" data-share-club="${esc(data.club.code)}">Invite friends</button></p>`;
  }
  let you = `<p class="lb-note">Ride this line to get a place.</p>`;
  if (data.you) {
    you = `<p class="lb-note">You're <b>#${data.you.rank}</b> of ${data.you.of} signed-in rider${data.you.of === 1 ? "" : "s"} with <b>${data.you.score.toLocaleString()}</b> points.${data.you.hidden ? ` You're hidden from this board, so only you can see your place.` : ""}</p>`;
  }
  return `<h2 class="sheet-title">Top of the line.</h2>${tabs}${table}${you}
    <p class="fine">Only the day's top 3 are shown here. Clubs show everyone who rode.</p>`;
}

// ---------- leaderboard card on the results screen ----------
// Compact: the day's global top 3 (plus your place if you're not in it) and one club
// (up to MINI_CLUB rows, always including you). A club with more riders links to its full list.
const MINI_CLUB = 5;

export function mountResultsBoard(el, refetch = true) {
  if (!el) return;
  if (mini.data?.date === ctx.date) paintMini(el);
  else el.innerHTML = `<div class="mini-head"><span>Leaderboard</span></div><p class="mini-empty">Loading…</p>`;
  if (refetch || mini.data?.date !== ctx.date) loadMini(el);
}

export function refreshResultsBoard() {
  const el = $("#miniBoard");
  if (el) loadMini(el);
}

async function loadMini(el) {
  const q = user && mini.club ? `&club=${encodeURIComponent(mini.club)}` : "";
  const req = (mini.loading = fetch(`/api/leaderboards?date=${ctx.date}${q}`)
    .then(async (r) => (r.ok ? r.json() : null)).catch(() => null));
  const data = await req;
  if (req !== mini.loading) return; // a newer request took over
  if (!data) { if (!mini.data) el.innerHTML = ""; return; }
  mini.data = data;
  if (data.club) mini.club = data.club.club.id;
  if (el.isConnected) paintMini(el);
}

function miniRow(r, name = r.name) {
  return `<div class="mini-row${r.you ? " you" : ""}${r.rank === 1 ? " p1" : ""}">
    <span class="rk">${r.rank}</span><span class="nm">${ctx.esc(name)}${r.you ? ` <em>you</em>` : ""}</span><span class="pt">${r.score.toLocaleString()}</span></div>`;
}
const gapRow = `<div class="mini-row gap" aria-hidden="true"><span></span><span>· · ·</span><span></span></div>`;

function paintMini(el) {
  const esc = ctx.esc, d = mini.data;
  const g = d.global;
  if (!user) {
    const rows = g.rows.map((r) => miniRow(r)).join("");
    el.innerHTML = `
      <div class="mini-head"><span>Leaderboard</span></div>
      <div class="mini-sec"><p class="mini-title">Everyone · top 3</p>${rows || `<p class="mini-empty">No one's on today's board yet. It could be you.</p>`}</div>
      ${joinPitch()}`;
    return;
  }
  let global = g.rows.map((r) => miniRow(r)).join("");
  if (g.you && !g.rows.some((r) => r.you)) {
    global += gapRow + miniRow({ rank: g.you.rank, score: g.you.score, you: true }, g.you.hidden ? "You (hidden)" : g.you.name);
  }
  if (!global) global = `<p class="mini-empty">No signed-in riders yet.</p>`;

  let club;
  if (!d.clubs.length) {
    club = `<p class="mini-nudge">Race your friends: <button class="linkbtn" data-acct="clubs">start a club</button></p>`;
  } else {
    const c = d.club;
    const rows = c?.rows || [];
    const me = rows.findIndex((r) => r.you);
    const shown = rows.length <= MINI_CLUB ? rows
      : me >= MINI_CLUB - 1 ? [...rows.slice(0, MINI_CLUB - 2), null, rows[me]] : rows.slice(0, MINI_CLUB);
    const more = rows.length - shown.filter(Boolean).length;
    const title = d.clubs.length > 1
      ? `<div class="mini-chips" role="tablist">${d.clubs.map((x) => `<button class="mini-chip${x.id === c?.club.id ? " on" : ""}" data-mini-club="${esc(x.id)}" role="tab">${esc(x.name)}</button>`).join("")}</div>`
      : `<p class="mini-title">${esc(d.clubs[0].name)}</p>`;
    club = `${title}
      ${rows.length ? shown.map((r) => (r ? miniRow(r) : gapRow)).join("") : `<p class="mini-empty">No one in this club has ridden yet.</p>`}
      ${more > 0 ? `<button class="linkbtn mini-more" data-board="${esc(c.club.id)}">+${more} more</button>` : ""}`;
  }

  el.innerHTML = `
    <div class="mini-head"><span>Leaderboard</span></div>
    <div class="mini-sec"><p class="mini-title">Everyone · top 3</p>${global}</div>
    <div class="mini-sec">${club}</div>`;
  el.querySelectorAll("[data-mini-club]").forEach((b) => (b.onclick = () => {
    mini.club = b.dataset.miniClub;
    el.querySelectorAll(".mini-chip").forEach((x) => x.classList.toggle("on", x === b));
    loadMini(el);
  }));
  el.querySelector(".mini-chip.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
