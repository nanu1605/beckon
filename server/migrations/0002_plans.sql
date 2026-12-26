-- Plans and their limits are rows, and nothing in the code repeats them (5.4, 12.7). The numbers are those of
-- decision 0004. They are counted and enforced from Phase 2 on, and sold in Phase 6.

CREATE TABLE plans (
  id                    text PRIMARY KEY CHECK (id IN ('trial', 'standard', 'premium')),
  name                  text NOT NULL,
  price_month_inr       integer,                          -- without GST. NULL: not for sale
  price_year_inr        integer,
  trial_days            integer,
  voice_minutes_a_day   integer NOT NULL CHECK (voice_minutes_a_day >= 0),
  typed_messages_a_day  integer NOT NULL CHECK (typed_messages_a_day >= 0),
  live_answers_a_day    integer NOT NULL CHECK (live_answers_a_day >= 0),
  complex_tasks_a_day   integer NOT NULL CHECK (complex_tasks_a_day >= 0),
  hard_tasks_a_month    integer NOT NULL CHECK (hard_tasks_a_month >= 0)
);

INSERT INTO plans VALUES
  ('trial',    'Trial',    NULL, NULL,  7,    10, 15, 1, 1, 0),
  ('standard', 'Standard', 499,  5489,  NULL, 10, 15, 1, 1, 0),
  ('premium',  'Premium',  1499, 16489, NULL, 20, 50, 2, 3, 7);

CREATE TABLE subscriptions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  plan_id    text NOT NULL REFERENCES plans,
  status     text NOT NULL CHECK (status IN ('active', 'ended')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ends_at    timestamptz NOT NULL
);
CREATE UNIQUE INDEX subscriptions_one_active ON subscriptions (user_id) WHERE status = 'active';
CREATE UNIQUE INDEX subscriptions_one_trial ON subscriptions (user_id) WHERE plan_id = 'trial';

-- Settings for the whole server and switches for features. The admin panel of Phase 6 changes them.
CREATE TABLE settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO settings (key, value) VALUES
  ('min_app_version', '"0.1.0"'),
  ('features', '{"typed_chat": false, "voice": false}'),
  ('device_moves_in_30_days', '3');
