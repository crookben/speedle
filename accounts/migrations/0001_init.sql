-- Accounts shared by every game on *.bencrook.com. Games never read these tables
-- directly: they call the accounts Worker over a service binding.

CREATE TABLE users (
  id          TEXT PRIMARY KEY,                 -- random, never shown to other players
  username    TEXT NOT NULL UNIQUE,             -- lowercase a-z 0-9 _, used to sign in
  first_name  TEXT NOT NULL,
  last_name   TEXT NOT NULL,
  leaderboard INTEGER NOT NULL DEFAULT 1,       -- 1 = appear on global leaderboards (opt-out)
  pw_salt     TEXT,                             -- NULL when the account has no password
  pw_hash     TEXT,
  created_at  INTEGER NOT NULL
);

CREATE TABLE passkeys (
  id           TEXT PRIMARY KEY,                -- WebAuthn credential id (base64url)
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key   TEXT NOT NULL,                   -- COSE public key (base64url)
  counter      INTEGER NOT NULL DEFAULT 0,
  transports   TEXT,
  backed_up    INTEGER NOT NULL DEFAULT 0,      -- synced passkey (iCloud Keychain, Google, ...)
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX passkeys_user ON passkeys (user_id);

-- Only a SHA-256 of each session token is stored, so a database leak can't be used to sign in.
CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  method     TEXT NOT NULL,                     -- 'passkey' or 'password'
  passkey_id TEXT,                              -- which passkey signed in (admin checks this)
  auth_at    INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

-- Single-use WebAuthn challenges, valid for a few minutes.
CREATE TABLE challenges (
  id         TEXT PRIMARY KEY,
  challenge  TEXT NOT NULL,
  purpose    TEXT NOT NULL,
  data       TEXT,
  expires_at INTEGER NOT NULL
);

CREATE TABLE clubs (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  code       TEXT NOT NULL UNIQUE,              -- invite code
  owner_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE club_members (
  club_id   TEXT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (club_id, user_id)
);
CREATE INDEX club_members_user ON club_members (user_id);

-- Attempt counters for rate limiting (password sign-ins, sign-ups).
CREATE TABLE throttle (
  key      TEXT PRIMARY KEY,
  count    INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);
