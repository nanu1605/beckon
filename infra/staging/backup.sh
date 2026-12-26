#!/usr/bin/env bash
#
# Copies the database, locks the copy with the owner's key, and puts it into the storage outside this server (spec 12.12).
# A timer runs it every night. If it does not work, the service that watches over it hears nothing and sends an email.

set -euo pipefail
cd "$(dirname "$0")"
. ./settings.sh
alone --exclusive
# Whatever a copy that was cut off has left behind.
rm -f ./copy.*

if [ -z "$(get BACKUP_BUCKET)" ]; then
  echo "There is no storage for the copies yet. Run set-up.sh again as soon as you have one."
  exit 1
fi
umask 077
copy=$(mktemp ./copy.XXXXXXXX)
trap 'rm -f "$copy"' EXIT
docker compose exec --no-TTY beckon-staging-database pg_dump --username beckon --format custom beckon > "$copy"
# A copy that cannot be read, or has no accounts in it, is worth nothing.
docker compose exec --no-TTY beckon-staging-database pg_restore --list < "$copy" | grep "TABLE DATA public users" > /dev/null
docker compose run --rm --no-TTY beckon-staging-backup < "$copy" 2> >(grep -v " Container " >&2)
