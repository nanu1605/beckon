-- Longer tasks: what is to be done, how far it is, and what has come of it (spec 11, 12.5). Everything of a task is deleted after 30 days.

CREATE TABLE tasks (
  id           uuid PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  state        text NOT NULL CHECK (state IN ('planned', 'running', 'waiting_approval', 'waiting_answer', 'paused', 'done', 'failed', 'stopped')),
  why          text,                                      -- why it is paused: 'asked', 'offline', 'limit', 'no_answer', 'outage'
  source       text NOT NULL CHECK (source IN ('voice', 'typed')),
  goal         text NOT NULL,                             -- what the user wants, as the assistant has understood it
  title        text NOT NULL,
  plan         jsonb NOT NULL DEFAULT '[]',               -- the steps, with how far each of them is
  lane         smallint NOT NULL,                         -- 2 or 3 (9.1)
  hard         boolean NOT NULL DEFAULT false,
  result       text,                                      -- one or two sentences
  made         jsonb NOT NULL DEFAULT '{}',               -- what was made, and what can be undone
  outside_text boolean NOT NULL DEFAULT false,            -- text from a file or the web is in play (10.4)
  -- What the planner has to know to go on after a break: short extracts and results, and never a whole document. Emptied when the task is over.
  work         jsonb,
  actions      integer NOT NULL DEFAULT 0,
  worked_ms    bigint NOT NULL DEFAULT 0,                 -- without the time in which it waited for the user
  cost_inr     numeric(14, 6) NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  changed_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);
CREATE INDEX tasks_user ON tasks (user_id, created_at);
CREATE INDEX tasks_open ON tasks (state) WHERE finished_at IS NULL;

-- One row for everything that a task has done.
CREATE TABLE task_steps (
  task_id uuid NOT NULL REFERENCES tasks ON DELETE CASCADE,
  number  integer NOT NULL,
  step    integer NOT NULL,                               -- of the plan
  label   text NOT NULL,                                  -- of that step
  action  text NOT NULL,
  summary text NOT NULL,                                  -- one sentence, as in the page "Activity"
  state   text NOT NULL,                                  -- the code of the result (10.1)
  at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, number)
);

ALTER TABLE usage_events DROP CONSTRAINT usage_events_kind_check;
ALTER TABLE usage_events ADD CONSTRAINT usage_events_kind_check CHECK (kind IN ('voice', 'typed', 'greeting', 'summary', 'service', 'live', 'look', 'read', 'task', 'hard_task'));
ALTER TABLE usage_events ADD COLUMN task_id uuid;         -- outlives the task, like the whole row
CREATE INDEX usage_events_task ON usage_events (task_id) WHERE task_id IS NOT NULL;
ALTER TABLE usage_daily ADD COLUMN complex_tasks integer NOT NULL DEFAULT 0, ADD COLUMN hard_tasks integer NOT NULL DEFAULT 0;

-- The stronger planner. It says itself what it has cost, and this counts only if it does not.
INSERT INTO price_table (model, prices, source, checked) VALUES
  ('openai/gpt-6.1-terra', '{"input_text": 1, "cached_text": 0.05, "output_text": 5}', 'https://openrouter.ai/api/v1/endpoints/zdr', '2027-01-01');

UPDATE settings SET value = value || '{"tasks": true}' WHERE key = 'features';
