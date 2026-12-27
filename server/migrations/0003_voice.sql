-- The voice: what was said, what was used, and which voice speaks (spec 7.4, 8, 12.5, 12.10). No sound is ever stored.

ALTER TABLE users ADD COLUMN greeting text NOT NULL DEFAULT 'spoken' CHECK (greeting IN ('spoken', 'text', 'off'));

-- A conversation ends when nobody has said anything for a while. Its texts are deleted after 30 days.
CREATE TABLE conversations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  last_at    timestamptz NOT NULL DEFAULT now(),
  summary    text                                         -- of everything before the messages that still count word by word
);
CREATE INDEX conversations_user ON conversations (user_id, last_at);
CREATE INDEX conversations_last ON conversations (last_at);

CREATE TABLE messages (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user', 'assistant')),
  how             text NOT NULL CHECK (how IN ('voice', 'typed', 'greeting')),
  text            text NOT NULL,
  summed_up       boolean NOT NULL DEFAULT false,         -- the summary of the conversation holds it already
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conversation ON messages (conversation_id, id);
CREATE INDEX messages_at ON messages (at);

-- One row for each turn, without any content: what it took, and how long the user waited (8.8, 8.9).
CREATE TABLE turns (
  id              uuid PRIMARY KEY,
  user_id         uuid REFERENCES users ON DELETE SET NULL,
  at              timestamptz NOT NULL DEFAULT now(),
  how             text NOT NULL CHECK (how IN ('voice', 'typed', 'greeting')),
  provider        text NOT NULL,
  backup          boolean NOT NULL,
  voice_in_ms     integer NOT NULL,
  voice_out_ms    integer NOT NULL,                       -- without the ready-made first words, which cost nothing
  -- At the server, from the last word of the user on. For something typed, from its arrival on.
  words_ms        integer,                                -- until it was known what the user has said
  first_sound_ms  integer,
  answer_ms       integer,                                -- the answer itself, after the first words
  done_ms         integer,
  -- At the PC, from the last word of the user until the user has heard something.
  heard_first_ms  integer,
  heard_answer_ms integer,
  interrupted     boolean NOT NULL,
  failed          text                                    -- a code, if something went wrong
);
CREATE INDEX turns_at ON turns (at);
CREATE INDEX turns_user ON turns (user_id, at);

-- Every paid request, with what it cost. Kept as long as the tax law wants it, so it outlives the account, without a name.
CREATE TABLE usage_events (
  id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id   uuid REFERENCES users ON DELETE SET NULL,
  turn_id   uuid,
  at        timestamptz NOT NULL DEFAULT now(),
  kind      text NOT NULL CHECK (kind IN ('voice', 'typed', 'greeting', 'summary', 'service')), -- service: for nobody in particular
  lane      smallint NOT NULL,                            -- which kind of model did the work (9.1)
  provider  text NOT NULL,
  model     text NOT NULL,
  used      jsonb NOT NULL,                               -- tokens, seconds or letters, as the provider counts them
  cost_inr  numeric(14, 6) NOT NULL,
  estimated boolean NOT NULL
);
CREATE INDEX usage_events_at ON usage_events (at);
CREATE INDEX usage_events_user ON usage_events (user_id, at);

-- The same in one row a day, so that the allowance can be looked up quickly.
CREATE TABLE usage_daily (
  user_id        uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  day            date NOT NULL,                           -- in the time zone of the user
  voice_ms       bigint NOT NULL DEFAULT 0,
  typed_messages integer NOT NULL DEFAULT 0,
  cost_inr       numeric(14, 6) NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

-- The last ten greetings of each user, so that none is said twice (7.4).
CREATE TABLE greetings (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  at      timestamptz NOT NULL DEFAULT now(),
  text    text NOT NULL
);
CREATE INDEX greetings_user ON greetings (user_id, id);

-- When the voice changed over to its reserve or back (8.7).
CREATE TABLE provider_status (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at            timestamptz NOT NULL DEFAULT now(),
  from_provider text NOT NULL,
  to_provider   text NOT NULL,
  because       text NOT NULL
);

-- What the models cost, in dollars, for the estimates. A price that a provider reports by itself counts more (22).
CREATE TABLE price_table (
  model   text PRIMARY KEY,
  prices  jsonb NOT NULL,                                 -- per million tokens or letters, or per second of sound
  source  text NOT NULL,
  checked date NOT NULL
);
INSERT INTO price_table (model, prices, source, checked) VALUES
  ('microsoft/mai-transcribe-2.5', '{"per_audio_second": 0.0000277778}', 'https://openrouter.ai/api/v1/models?output_modalities=transcription', '2026-12-25'),
  ('deepseek/deepseek-v4.1-flash', '{"input_text": 0.103, "cached_text": 0.008, "output_text": 0.6}', 'https://openrouter.ai/api/v1/models/deepseek/deepseek-v4.1-flash/endpoints', '2026-12-25'),
  ('hexgrad/kokoro-82m', '{"per_million_characters": 0.99}', 'https://openrouter.ai/api/v1/models/hexgrad/kokoro-82m/endpoints', '2026-12-25'),
  ('hexgrad/kokoro-82m@together', '{"per_million_characters": 4}', 'https://openrouter.ai/api/v1/models/hexgrad/kokoro-82m/endpoints', '2026-12-25'),
  ('mistralai/voxtral-small-24b-2507-stt', '{"per_audio_second": 0.00005}', 'https://openrouter.ai/api/v1/models/mistralai/voxtral-small-24b-2507-stt/endpoints', '2026-12-26'),
  -- At Together AI, directly.
  ('openai/whisper-large-v3', '{"per_audio_second": 0.000025}', 'https://www.together.ai/models/openai-whisper-large-v3', '2026-12-26'),
  ('deepseek-ai/DeepSeek-V4.1-Flash', '{"input_text": 0.3, "output_text": 1.2}', 'https://github.com/togethercomputer/skills', '2026-12-26'),
  ('hexgrad/Kokoro-82M', '{"per_million_characters": 4}', 'https://github.com/togethercomputer/skills', '2026-12-26');

INSERT INTO settings (key, value) VALUES
  ('conversation', '{"silence_ms": 600, "follow_up_ms": 8000, "cooling_ms": 60000, "remember_hours": 12, "history_tokens": 4000, "longest_speech_ms": 60000}'),
  ('money', '{"inr_for_a_dollar": 92.86, "checked": "2026-12-24", "fees": {"openrouter": 0.055}, "cap_a_day_inr": 500, "cap_a_user_a_day_inr": 100}'),
  -- What differs from the standard of src/voice/settings.ts. It counts from the next start on.
  ('voice', '{}');
UPDATE settings SET value = value || '{"typed_chat": true, "voice": true}' WHERE key = 'features';
