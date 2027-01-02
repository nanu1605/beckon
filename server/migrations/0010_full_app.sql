-- The whole Windows app (spec 7.4, 13.4, 13.6): what the user can set about the greeting and the replies.

ALTER TABLE users
  ADD COLUMN reply_length     text NOT NULL DEFAULT 'normal' CHECK (reply_length IN ('short', 'normal')),
  ADD COLUMN greeting_weather boolean NOT NULL DEFAULT true,
  ADD COLUMN greeting_news    boolean NOT NULL DEFAULT false,
  ADD COLUMN greeting_pc      boolean NOT NULL DEFAULT true;

-- This greeting held a headline, or was spoken where something from outside had been read. So words of strangers can stand in it, and it is
-- only shown to the model again where such words are in play anyway.
ALTER TABLE greetings ADD COLUMN outside_text boolean NOT NULL DEFAULT false;
