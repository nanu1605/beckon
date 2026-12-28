-- How long a message needs to the app and back, measured while the user waits for a reply, and through which place of
-- Cloudflare it goes, such as "BOM" for Mumbai (decision 0008). At Gate 2, this way took more time than anybody had expected.
ALTER TABLE turns ADD COLUMN way_ms integer, ADD COLUMN way_through text;
