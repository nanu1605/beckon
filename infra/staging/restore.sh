#!/usr/bin/env bash
#
# Opens a copy from the storage and puts it into a database beside the real one, so that one sees whether it is complete.
# Only after that, and only if asked, it takes the place of the real one.
#
#   sudo bash /opt/beckon-staging/restore.sh beckon-....dump.age
#
# It asks for the secret key of the backups. The key is not kept anywhere.

set -euo pipefail
file=$(realpath "${1:?Say which copy: restore.sh beckon-....dump.age}")
cd "$(dirname "$0")"
. ./settings.sh
alone --exclusive
rm -f ./copy.*

read -rsp "The secret key of the backups (AGE-SECRET-KEY-1...): " BACKUP_SECRET_KEY
echo
export BACKUP_SECRET_KEY
umask 077
copy=$(mktemp ./copy.XXXXXXXX)
trap 'rm -f "$copy"' EXIT
docker compose run --rm --no-TTY --env BACKUP_SECRET_KEY beckon-staging-backup node src/backup/main.ts open < "$file" > "$copy" 2> /dev/null ||
  { echo "This key does not open this copy."; exit 1; }
unset BACKUP_SECRET_KEY

# Without /dev/null, these programs would swallow what the owner types next.
sql() {
  docker compose exec --no-TTY --env PGOPTIONS=--client-min-messages=warning beckon-staging-database \
    psql --username beckon --dbname "$1" --no-align --tuples-only --quiet --set ON_ERROR_STOP=1 --command "$2" < /dev/null
}
sql postgres "DROP DATABASE IF EXISTS beckon_copy WITH (FORCE)"
sql postgres "CREATE DATABASE beckon_copy"
docker compose exec --no-TTY beckon-staging-database pg_restore --username beckon --dbname beckon_copy --exit-on-error < "$copy"

count="SELECT (SELECT count(*) FROM users) || ' accounts, ' || (SELECT count(*) FROM devices) || ' devices, newest account of ' || coalesce((SELECT max(created_at)::text FROM users), 'never')"
echo "The copy is complete: $(sql beckon_copy "$count")"
echo "The real database:    $(sql beckon "$count")"
read -rp 'Type "replace" to use the copy from now on, or press Enter to leave everything as it is: ' wish || wish=""
if [ "$wish" = "replace" ]; then
  old="beckon_before_$(date -u +%Y%m%d_%H%M%S)"
  docker compose stop beckon-staging > /dev/null 2>&1
  sql postgres "ALTER DATABASE beckon RENAME TO $old"
  sql postgres "ALTER DATABASE beckon_copy RENAME TO beckon"
  docker compose up --detach --wait --wait-timeout 120 beckon-staging > /dev/null 2>&1
  echo "Done. The database from before is still there, under the name $old."
else
  sql postgres "DROP DATABASE beckon_copy"
  echo "Nothing was changed."
fi
