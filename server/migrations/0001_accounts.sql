-- Accounts, devices and sign-in (spec 12.2 to 12.5). The tables of later phases come with those phases.

CREATE TABLE users (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email              text NOT NULL,
  name               text,
  address            text NOT NULL DEFAULT '',            -- how the assistant addresses the user, such as "sir"
  character          text NOT NULL DEFAULT 'sterling' CHECK (character IN ('sterling', 'vesper')),
  humour             text NOT NULL DEFAULT 'light' CHECK (humour IN ('serious', 'light', 'playful')),
  hindi_script       text NOT NULL DEFAULT 'roman' CHECK (hindi_script IN ('roman', 'devanagari')),
  time_zone          text NOT NULL DEFAULT 'Asia/Kolkata',
  city               text,
  adult_confirmed_at timestamptz NOT NULL,                -- decision 0005: only for people of 18 or older
  created_at         timestamptz NOT NULL DEFAULT now(),
  deleted_at         timestamptz
);
CREATE UNIQUE INDEX users_email ON users (lower(email)) WHERE deleted_at IS NULL;

CREATE TABLE identities (
  provider   text NOT NULL CHECK (provider IN ('google', 'email')),
  subject    text NOT NULL,                               -- Google's "sub", or the e-mail address in small letters
  user_id    uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject)
);
CREATE INDEX identities_user ON identities (user_id);

CREATE TABLE devices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  kind            text NOT NULL CHECK (kind IN ('pc', 'phone')),
  platform        text NOT NULL CHECK (platform IN ('windows', 'android', 'ios')),
  installation    text NOT NULL,                          -- made by the app when it is installed
  name            text NOT NULL,
  app_version     text NOT NULL,
  public_key      text,                                   -- for the pairing (12.3), Phase 8
  push_token      text,                                   -- Phase 8
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  removed_at      timestamptz,
  removed_because text CHECK (removed_because IN ('moved', 'removed', 'signed_out', 'token_reused')),
  CHECK ((removed_at IS NULL) = (removed_because IS NULL))
);
-- At most one PC and one phone for each account (12.3).
CREATE UNIQUE INDEX devices_one_of_a_kind ON devices (user_id, kind) WHERE removed_at IS NULL;
CREATE INDEX devices_history ON devices (user_id, kind, created_at);
CREATE INDEX devices_installation ON devices (installation) WHERE removed_at IS NULL;

-- One session for each sign-in of a device. Its refresh tokens follow one another.
CREATE TABLE sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id     uuid NOT NULL REFERENCES devices ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  ended_at      timestamptz
);
CREATE INDEX sessions_device ON sessions (device_id);

CREATE TABLE refresh_tokens (
  hash          bytea PRIMARY KEY,                        -- SHA-256 of the token. The token itself is never stored
  session_id    uuid NOT NULL REFERENCES sessions ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  replaced_by   bytea,
  superseded_at timestamptz                               -- its answer was lost, and another token took its place
);
CREATE INDEX refresh_tokens_session ON refresh_tokens (session_id);
CREATE INDEX refresh_tokens_expiry ON refresh_tokens (expires_at);

CREATE TABLE email_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email      text NOT NULL,
  hash       bytea NOT NULL,                              -- of the code, with a key of the server
  attempts   smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);
CREATE INDEX email_codes_email ON email_codes (lower(email), created_at);
CREATE INDEX email_codes_created ON email_codes (created_at);

-- A sign-in that waits for the answer to "Move Beckon to this PC?" (12.3).
CREATE TABLE pending_moves (
  hash       bytea PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  device     jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);

-- Security events and, later, what the owner does in the admin panel. Never any content.
CREATE TABLE audit_log (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at        timestamptz NOT NULL DEFAULT now(),
  event     text NOT NULL,
  user_id   uuid REFERENCES users ON DELETE SET NULL,
  device_id uuid REFERENCES devices ON DELETE SET NULL,
  details   jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_log_user ON audit_log (user_id, at);
