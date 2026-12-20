// Client for bencrook.com accounts, shared by every game. It talks to /api/account/*
// on the page's own origin; the game's Worker forwards that to the accounts service.
// Nothing here is specific to speedle, so another game can copy it as-is.

export const MIN_PASSWORD = 10;

const b64 = {
  to: (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  from: (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0)),
};

async function call(path, body) {
  const r = await fetch(`/api/account${path}`, body === undefined
    ? { credentials: "same-origin" }
    : { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(data.error || "Something went wrong. Try again.");
    e.status = r.status; e.code = data.code;
    throw e;
  }
  return data;
}

// ---- passkeys (WebAuthn) ----
export const passkeysSupported = () => !!(window.PublicKeyCredential && navigator.credentials?.create);

function friendly(e) {
  if (e?.name === "NotAllowedError" || e?.name === "AbortError") {
    const x = new Error("Passkey cancelled.");
    x.cancelled = true;
    return x;
  }
  if (e?.name === "InvalidStateError") return new Error("This device already has a passkey for your account.");
  if (e?.name === "SecurityError") return new Error("Passkeys can't be used on this address.");
  return e;
}

async function createPasskey(o) {
  let cred;
  try {
    cred = await navigator.credentials.create({
      publicKey: {
        ...o,
        challenge: b64.from(o.challenge),
        user: { ...o.user, id: b64.from(o.user.id) },
        excludeCredentials: (o.excludeCredentials || []).map((c) => ({ ...c, id: b64.from(c.id) })),
      },
    });
  } catch (e) { throw friendly(e); }
  const r = cred.response;
  return {
    id: cred.id, rawId: b64.to(cred.rawId), type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    clientExtensionResults: cred.getClientExtensionResults?.() ?? {},
    response: {
      clientDataJSON: b64.to(r.clientDataJSON), attestationObject: b64.to(r.attestationObject),
      transports: r.getTransports?.() ?? [],
    },
  };
}

async function usePasskey(o) {
  let cred;
  try {
    cred = await navigator.credentials.get({
      publicKey: {
        ...o,
        challenge: b64.from(o.challenge),
        allowCredentials: (o.allowCredentials || []).map((c) => ({ ...c, id: b64.from(c.id) })),
      },
    });
  } catch (e) { throw friendly(e); }
  const r = cred.response;
  return {
    id: cred.id, rawId: b64.to(cred.rawId), type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    clientExtensionResults: cred.getClientExtensionResults?.() ?? {},
    response: {
      clientDataJSON: b64.to(r.clientDataJSON), authenticatorData: b64.to(r.authenticatorData),
      signature: b64.to(r.signature), userHandle: r.userHandle ? b64.to(r.userHandle) : undefined,
    },
  };
}

// ---- passwords ----
// The password itself never leaves the browser: it's stretched here (PBKDF2-SHA256,
// 600,000 rounds, salted with the username) and the server stores a peppered HMAC of that.
async function stretch(username, password) {
  const te = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", te.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", iterations: 600000, salt: te.encode("bencrook.com accounts v1:" + username.trim().toLowerCase()) },
    key, 256,
  );
  return b64.to(bits);
}

export const account = {
  me: () => call("/me"),

  async signUpWithPasskey({ username, first, last }) {
    const { challengeId, options } = await call("/passkey/register-options", { username, first, last });
    return call("/passkey/register", { challengeId, response: await createPasskey(options) });
  },
  async signInWithPasskey() {
    const { challengeId, options } = await call("/passkey/login-options", {});
    return call("/passkey/login", { challengeId, response: await usePasskey(options) });
  },
  async addPasskey() {
    const { challengeId, options } = await call("/passkey/add-options", {});
    return call("/passkey/add", { challengeId, response: await createPasskey(options) });
  },
  removePasskey: (id) => call("/passkey/remove", { id }),

  async signUpWithPassword({ username, first, last, password }) {
    if (password.length < MIN_PASSWORD) throw new Error(`Passwords need at least ${MIN_PASSWORD} characters.`);
    return call("/password/register", { username, first, last, key: await stretch(username, password) });
  },
  async signInWithPassword(username, password) {
    return call("/password/login", { username, key: await stretch(username, password) });
  },
  removePassword: () => call("/password/remove", {}),

  updateProfile: (changes) => call("/profile", changes),
  signOut: () => call("/logout", {}),
  deleteAccount: (username) => call("/delete", { username }),

  createClub: (name) => call("/clubs/create", { name }),
  lookupClub: (code) => call(`/clubs/lookup?code=${encodeURIComponent(code)}`),
  joinClub: (code) => call("/clubs/join", { code }),
  leaveClub: (id) => call("/clubs/leave", { id }),
  deleteClub: (id) => call("/clubs/delete", { id }),
};
