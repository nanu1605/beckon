-- How often the user has heard the voice break in this reply, as the app says: it got quieter or fell silent because somebody seemed to speak,
-- or its sound did not come in time, and then it went on. Nothing from an app that does not count it yet.

ALTER TABLE turns ADD COLUMN lowered integer, ADD COLUMN paused integer, ADD COLUMN gaps integer;
