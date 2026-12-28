-- A PC can report how something ended after the server has given up waiting for it, or after a new start of the server. With the id of the
-- request, it still finds its line in the page "Activity" (spec 10.4, rule 6).
ALTER TABLE activity ADD COLUMN request_id text;
CREATE INDEX activity_request ON activity (user_id, request_id) WHERE request_id IS NOT NULL;
