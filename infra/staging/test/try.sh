#!/usr/bin/env bash
#
# Tries everything in infra/staging on a machine that plays the owner's: a Caddy that already serves another project, a
# storage that checks signatures, and a registry with three versions of the server, of which the last one does not start.
#
#   sudo bash infra/staging/test/try.sh
#
# It needs Docker and age, and uses /opt/beckon-staging, so do not run it where Beckon really runs. With BASE_IMAGE it takes a
# server that is already built.

set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
STAGING=$HERE/..
ROOT=$HERE/../../..
FOLDER=/opt/beckon-staging
WORK=$(mktemp -d)
HOST=$(sed -nE 's/.*"staging_api": "([^"]+)".*/\1/p' "$ROOT/shared/app-identity.json")
[ ! -e "$FOLDER" ] || { echo "Beckon is already on this machine. This test would change it."; exit 1; }

clean() {
  docker rm --force try-caddy try-storage try-registry > /dev/null 2>&1 || true
  if [ -f "$FOLDER/compose.yml" ]; then (cd "$FOLDER" && docker compose --profile jobs down --volumes --remove-orphans > /dev/null 2>&1) || true; fi
  docker network rm try-web > /dev/null 2>&1 || true
  if [ -d /run/systemd/system ]; then
    systemctl disable --quiet --now beckon-staging-update.timer beckon-staging-backup.timer 2> /dev/null || true
    rm -f /etc/systemd/system/beckon-staging-*
  fi
  rm -rf "$FOLDER" "$WORK"
}
trap clean EXIT

ok() { printf 'ok      %s\n' "$1"; }
bad() { printf 'FAILED  %s\n' "$1"; exit 1; }
has() { grep -F -- "$2" <<< "$1" > /dev/null || { printf '%s\n' "$1" | tail -n 40; bad "$3"; }; }
web() { curl --noproxy '*' --silent --insecure --max-time 5 --resolve "$1:443:127.0.0.1" "https://$1$2"; }
version() { web "$HOST" /health | sed -nE 's/.*"build":"([^"]+)".*/\1/p'; }

# The machine of the owner.
export IMAGE_NAME=localhost:5000/beckon-server
docker run --detach --name try-registry --publish 127.0.0.1:5000:5000 registry:3 > /dev/null
publish() { docker tag "$1" "$IMAGE_NAME:staging" && docker push --quiet "$IMAGE_NAME:staging" > /dev/null; }
[ -n "${BASE_IMAGE:-}" ] || { BASE_IMAGE=try-base && docker build --quiet --file "$ROOT/server/Dockerfile" --tag "$BASE_IMAGE" "$ROOT" > /dev/null; }
version_of_server() { printf 'FROM %s\nENV %s\n' "$BASE_IMAGE" "$2" | docker build --quiet --tag "try-server:$1" - > /dev/null; }
version_of_server first BECKON_BUILD=first
version_of_server second BECKON_BUILD=second
version_of_server broken "BECKON_BUILD=broken PORT=nonsense"
publish try-server:first

docker network create try-web > /dev/null
mkdir "$WORK/caddy"
printf '{\n\tlocal_certs\n}\nother.example {\n\trespond "another project"\n}\n' > "$WORK/caddy/Caddyfile"
docker run --detach --name try-caddy --network try-web --publish 127.0.0.1:443:443 --volume "$WORK/caddy:/etc/caddy" caddy:2 > /dev/null
for _ in $(seq 1 20); do [ "$(web other.example / || true)" = "another project" ] && break; sleep 0.5; done
before=$(sha256sum < "$WORK/caddy/Caddyfile")

# Without a yes, nothing happens.
said=$(printf '\n\n\n\nno\n' | bash "$STAGING/set-up.sh" 2>&1 || true)
has "$said" "Nothing was changed" "it stops without a yes"
{ [ ! -e "$FOLDER" ] && [ "$(sha256sum < "$WORK/caddy/Caddyfile")" = "$before" ]; } || bad "it changed something without a yes"
ok "without a yes, nothing is changed"

# With what the owner has on the first day: only the key for the emails, and first a wrong one.
said=$(printf '%s\n' '' 'wrong key' 're_test_123' '' '' yes | bash "$STAGING/set-up.sh" 2>&1) || { printf '%s\n' "$said"; bad "set-up"; }
has "$said" "It is a word that starts with re_" "a wrong key is noticed"
has "$said" "Server         runs, version first" "the server runs"
has "$said" "Emails         set" "the key is there"
has "$said" "Google         missing" "and what is missing is said"
! grep -F re_test_123 <<< "$said" > /dev/null || bad "a key was printed"
[ "$(stat -c %a "$FOLDER/.env") $(stat -c %a "$FOLDER")" = "600 700" ] || bad "others can read the settings"
[ "$(version)" = first ] || bad "the server cannot be reached through Caddy"
[ "$(web other.example /)" = "another project" ] || bad "the other project is gone"
web "$HOST" /v1/app/config | grep -F '"email_sign_in":true' > /dev/null || bad "signing in by email is off"
ok "the server runs beside the other project, and is reached through its web server"

# Once more, with everything: it asks only for what is missing and changes nothing else. The storage in this answer is played
# by one that speaks no HTTPS, so the first copy cannot work, and it has to say so.
docker run --detach --name try-storage --network beckon-staging_outside --network-alias s3.eu-central-003.backblazeb2.com \
  rclone/rclone:latest serve s3 --auth-key the-key,the-secret --addr :9000 /data > /dev/null
docker exec try-storage mkdir -p /data/copies
password=$(grep DATABASE_PASSWORD "$FOLDER/.env")
said=$(printf '%s\n' 123-abc.apps.googleusercontent.com GOCSPX-abcdefghijklmnop beckon-copies s3.eu-central-003.backblazeb2.com/ \
  003abcdef0123450000000001 K003abcdefghijklmnopqrstuvwxyz0 https://hc-ping.com/not-a-real-one yes saved | bash "$STAGING/set-up.sh" 2>&1) || { printf '%s\n' "$said"; bad "set-up, second time"; }
has "$said" "Google         set" "the second time, Google is added"
has "$said" "Backup         did not work: " "it says that the storage does not work"
has "$said" "AGE-SECRET-KEY-1" "the key for the backups is shown"
! grep -rE "AGE-SECRET-KEY-1[A-Z0-9]{20}" "$FOLDER" > /dev/null || bad "the secret key stayed on the machine"
{ grep "^BACKUP_PUBLIC_KEY='age1" "$FOLDER/.env" && grep "^BACKUP_ENDPOINT='https://s3.eu-central-003.backblazeb2.com'" "$FOLDER/.env"; } > /dev/null || bad "the settings of the storage"
{ [ "$(grep DATABASE_PASSWORD "$FOLDER/.env")" = "$password" ] && [ "$(grep -c "^$HOST" "$WORK/caddy/Caddyfile")" = 1 ]; } || bad "the second time changed too much"
web "$HOST" /v1/app/config | grep -F '"google_client_id":"123-abc' > /dev/null || bad "the server does not know Google"
ok "it can be run again, and only adds what is missing"

# The limits of the specification.
for expected in "beckon-staging-server-1 2000000000 3221225472 true" "beckon-staging-database-1 1000000000 2147483648 false"; do
  [ "$(docker inspect --format '{{slice .Name 1}} {{.HostConfig.NanoCpus}} {{.HostConfig.Memory}} {{.HostConfig.ReadonlyRootfs}}' "${expected%% *}")" = "$expected" ] || bad "limits: $expected"
done
[ -z "$(docker port beckon-staging-database-1)$(docker port beckon-staging-server-1)" ] || bad "a port is open"
ok "the limits hold, and no port is open"

# The nightly copy.
cd "$FOLDER"
. ./settings.sh
put BACKUP_PING_URL ""
keys=$(docker compose run --rm --no-TTY backup node src/backup/main.ts new-key 2> /dev/null)
secret=$(sed -n 2p <<< "$keys")
put BACKUP_ENDPOINT http://try-storage:9000
put BACKUP_BUCKET copies
put BACKUP_KEY_ID the-key
put BACKUP_SECRET the-secret
put BACKUP_PUBLIC_KEY "$(sed -n 1p <<< "$keys")"
sql() { docker compose exec --no-TTY database psql --username beckon --dbname beckon --no-align --tuples-only --quiet --command "$1"; }
sql "INSERT INTO users (email, adult_confirmed_at) VALUES ('asha@example.com', now())"
./backup.sh > "$WORK/said" 2>&1 || { cat "$WORK/said"; bad "the copy"; }
file=$(docker exec try-storage ls /data/copies/daily)
docker exec try-storage cat "/data/copies/daily/$file" > "$WORK/$file"
if grep -a asha "$WORK/$file" > /dev/null; then bad "the copy can be read without the key"; fi
printf '%s\n' "$secret" > "$WORK/key"
age --decrypt --identity "$WORK/key" "$WORK/$file" > "$WORK/open.dump"
docker compose exec --no-TTY database pg_restore --list < "$WORK/open.dump" | grep "TABLE DATA public users" > /dev/null || bad "the copy is not complete"
[ -z "$(find . -name 'copy.*')" ] || bad "an open copy was left behind"
put BACKUP_SECRET wrong
if ./backup.sh > "$WORK/said" 2>&1; then bad "a copy with a wrong key"; fi
grep "the storage refused the copy: 403" "$WORK/said" > /dev/null || { cat "$WORK/said"; bad "the reason is missing"; }
put BACKUP_SECRET the-secret
ok "the copy is locked, arrives, and opens with the owner's key and the usual program"

# Everything is lost, and comes back.
sql "DELETE FROM users"
said=$(printf 'AGE-SECRET-KEY-1WRONG\n' | bash restore.sh "$WORK/$file" 2>&1 || true)
has "$said" "This key does not open this copy" "a wrong key"
said=$(printf '%s\n\n' "$secret" | bash restore.sh "$WORK/$file" 2>&1) || { printf '%s\n' "$said"; bad "looking at a copy"; }
has "$said" "The copy is complete: 1 accounts" "one can look at a copy"
[ "$(sql "SELECT count(*) FROM users")" = 0 ] || bad "looking at a copy changed the database"
said=$(printf '%s\nreplace\n' "$secret" | bash restore.sh "$WORK/$file" 2>&1) || { printf '%s\n' "$said"; bad "restoring"; }
[ "$(sql "SELECT email FROM users")" = asha@example.com ] || bad "the account did not come back"
[ "$(version)" = first ] || bad "the server is not back"
ok "a copy can be looked at, and can take the place of the database"

# New versions.
./update.sh > "$WORK/said"
[ ! -s "$WORK/said" ] || bad "an update without a new version"
publish try-server:second
./update.sh > /dev/null
[ "$(version)" = second ] || bad "the new version"
publish try-server:broken
if ./update.sh > "$WORK/said"; then bad "a version that does not start"; fi
grep "does not start, so" "$WORK/said" > /dev/null || bad "it does not say that it went back"
[ "$(version)" = second ] || bad "the way back"
./update.sh > "$WORK/said"
[ ! -s "$WORK/said" ] || bad "the broken version is tried again and again"
./update.sh --back > /dev/null
[ "$(version)" = first ] || bad "going back by hand"
publish try-server:second
./update.sh > "$WORK/said"
[ "$(version)" = first ] || bad "a version that was sent away came back"
[ "$(sql "SELECT count(*) FROM users")" = 1 ] || bad "the data is gone"
ok "new versions come by themselves, and one that does not work goes back by itself"

# Settings of the web server that are broken stay as they are.
docker exec try-caddy caddy version > /dev/null
sed -i "/Beckon's test server/,\$d" "$WORK/caddy/Caddyfile"
printf 'broken {\n' >> "$WORK/caddy/Caddyfile"
before=$(sha256sum < "$WORK/caddy/Caddyfile")
said=$(printf '%s\n' '' yes | bash "$STAGING/set-up.sh" 2>&1 || true)
has "$said" "did not accept the new lines" "a broken file is noticed"
[ "$(sha256sum < "$WORK/caddy/Caddyfile")" = "$before" ] || bad "the old settings are not back"
[ "$(web other.example /)" = "another project" ] || bad "the other project is gone"
ok "if the web server refuses the new lines, its old settings come back"

if [ -d /run/systemd/system ]; then
  systemctl is-active --quiet beckon-staging-update.timer beckon-staging-backup.timer || bad "the timers"
  systemctl start beckon-staging-update.service || bad "the timer's program"
  ok "the timers run"
fi
echo "everything works"
