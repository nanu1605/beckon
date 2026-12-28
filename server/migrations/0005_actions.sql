-- Actions on the PC, and what belongs to them (spec 10, 12.5). Memory, reminders and routines stay until the user deletes them.

-- Text from a web page, a file, the screen or the clipboard is in play in this conversation (10.4). It stays so to its end, because
-- its summary can hold such text too.
ALTER TABLE conversations ADD COLUMN outside_text boolean NOT NULL DEFAULT false;

-- Until the first action of a turn was done, from the user's last word on (8.8): as the server sees it, and at the PC.
ALTER TABLE turns ADD COLUMN acted_ms integer, ADD COLUMN heard_acted_ms integer;

-- Everything that the assistant has done or was asked to do (10.4). Kept for 30 days.
CREATE TABLE activity (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  at      timestamptz NOT NULL DEFAULT now(),
  source  text NOT NULL CHECK (source IN ('voice', 'typed', 'phone', 'routine', 'task', 'app')),
  action  text NOT NULL,
  summary text NOT NULL,                                  -- one sentence, such as "Opened Google Chrome."
  code    text NOT NULL,                                  -- of the result (10.1)
  undo_id text                                            -- where the PC keeps what it needs to undo it
);
CREATE INDEX activity_user ON activity (user_id, id);
CREATE INDEX activity_at ON activity (at);

CREATE TABLE reminders (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('reminder', 'timer')),
  text       text NOT NULL,                               -- empty for a timer without a name
  due_at     timestamptz NOT NULL,                        -- the next time, or one that has passed and that nobody has seen yet
  repeat     text CHECK (repeat IN ('daily', 'weekdays', 'weekly', 'monthly', 'yearly')),
  begins     timestamp,                                   -- when a repeated one came first, by the user's clock. The others are counted from here
  state      text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'done', 'cancelled')),
  shown_at   timestamptz,                                 -- when the user has seen it last, and which time that was for
  shown_for  timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((repeat IS NULL) = (begins IS NULL))
);
CREATE INDEX reminders_waiting ON reminders (user_id, due_at) WHERE state = 'waiting';

-- What the assistant remembers about the user, because they have asked for it or said yes to it.
CREATE TABLE memories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  text       text NOT NULL,
  source     text NOT NULL CHECK (source IN ('asked', 'confirmed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX memories_user ON memories (user_id, created_at);

-- Named sets of actions.
CREATE TABLE routines (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  name       text NOT NULL,
  phrases    text[] NOT NULL DEFAULT '{}',
  steps      jsonb NOT NULL,                              -- [{"action": "app.open", "parameters": {"name": "Outlook"}}]
  schedule   text,                                        -- such as "weekdays 09:00", or one local date and time
  next_run   timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX routines_name ON routines (user_id, lower(name));
CREATE INDEX routines_next ON routines (next_run) WHERE next_run IS NOT NULL;

-- Answers from the web, questions about the screen, and long documents are paid for as well.
ALTER TABLE usage_events DROP CONSTRAINT usage_events_kind_check;
ALTER TABLE usage_events ADD CONSTRAINT usage_events_kind_check CHECK (kind IN ('voice', 'typed', 'greeting', 'summary', 'service', 'live', 'look', 'read'));
ALTER TABLE usage_daily ADD COLUMN live_answers integer NOT NULL DEFAULT 0;

-- Each says itself what it has cost, together with its search. These count only if it does not.
INSERT INTO price_table (model, prices, source, checked) VALUES
  ('anthropic/claude-haiku-5.5', '{"input_text": 0.1, "output_text": 0.5}', 'https://openrouter.ai/api/v1/endpoints/zdr', '2026-12-28'),
  ('openai/gpt-6-luna', '{"input_text": 0.1, "output_text": 0.5}', 'https://openrouter.ai/api/v1/endpoints/zdr', '2026-12-28');

UPDATE settings SET value = value || '{"actions": true}' WHERE key = 'features';
