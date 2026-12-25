-- No images, face templates or vital signs are ever stored here.
CREATE TABLE challenges (
  id TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE members (
  id TEXT PRIMARY KEY,              -- contact code, shared by the member
  name TEXT NOT NULL,               -- self-declared
  attest_key_id TEXT NOT NULL UNIQUE,
  attest_public_key TEXT NOT NULL,  -- App Attest key: genuine app on a genuine device
  identity_public_key TEXT NOT NULL,-- Secure Enclave key that only signs after Face ID
  counter INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE checks (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  verifier_token_hash TEXT NOT NULL,
  purpose TEXT NOT NULL,
  nonce TEXT NOT NULL,
  gestures TEXT NOT NULL,
  prompt_delay_ms INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','started','verified','rejected')),
  reason TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX checks_created ON checks(created_at);
