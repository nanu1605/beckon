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
  docker rm --force try-caddy try-storage try-registry try-neighbour try-neighbour-data > /dev/null 2>&1 || true
  if [ -f "$FOLDER/compose.yml" ]; then (cd "$FOLDER" && docker compose --profile jobs down --volumes --remove-orphans > /dev/null 2>&1) || true; fi
  docker network rm try-web beckon-staging-web > /dev/null 2>&1 || true
  if [ -d /run/systemd/system ]; then
    systemctl unset-environment IMAGE_NAME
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
# The timers start the scripts without this shell.
if [ -d /run/systemd/system ]; then systemctl set-environment IMAGE_NAME="$IMAGE_NAME"; fi
docker run --detach --name try-registry --publish 127.0.0.1:5000:5000 registry:3 > /dev/null
publish() { docker tag "$1" "$IMAGE_NAME:staging" && docker push --quiet "$IMAGE_NAME:staging" > /dev/null; }
[ -n "${BASE_IMAGE:-}" ] || { BASE_IMAGE=try-base && docker build --quiet --file "$ROOT/server/Dockerfile" --tag "$BASE_IMAGE" "$ROOT" > /dev/null; }
# Nothing goes to Google or to the email service from here, so a stand-in plays the check of the keys.
# shellcheck disable=SC2016 # this is JavaScript
check='const { GOOGLE_CLIENT_ID: google, MAIL_API_KEY: mail } = process.env; console.log(`google ${google ? "works" : "missing"}\nmail ${mail ? "does not work: the domain is not verified" : "missing"}`);'
version_of_server() {
  printf 'FROM %s\nENV %s\nUSER root\nRUN echo %s | base64 --decode > src/check-keys.ts\nUSER node\n' "$BASE_IMAGE" "$2" "$(printf '%s' "$check" | base64 --wrap=0)" |
    docker build --quiet --tag "try-server:$1" - > /dev/null
}
version_of_server first BECKON_BUILD=first
version_of_server second BECKON_BUILD=second
version_of_server broken "BECKON_BUILD=broken PORT=nonsense"
# One that changes the database and then does not start, and one that works with the same change.
printf 'FROM try-server:broken\nUSER root\nRUN echo "CREATE TABLE only_new (id int);" > migrations/0900_next.sql\nUSER node\n' | docker build --quiet --tag try-server:broken-later - > /dev/null
printf 'FROM try-server:broken-later\nENV BECKON_BUILD=third PORT=8080\n' | docker build --quiet --tag try-server:third - > /dev/null
publish try-server:first

# The other project has a program called "server" and a database called "database", as many have.
docker network create try-web > /dev/null
docker run --detach --name try-neighbour --network try-web --network-alias server caddy:2 caddy respond --listen :8080 "another project" > /dev/null
docker run --detach --name try-neighbour-data --network try-web --network-alias database --env POSTGRES_PASSWORD=theirs postgres:19.0-trixie@sha256:a3b48114862b375a73475637947e96ac529f8833eb805f85e9b3c7257e5f03e8 > /dev/null
mkdir "$WORK/caddy"
printf '{\n\tlocal_certs\n}\nimport Caddyfile.*\n' > "$WORK/caddy/Caddyfile"
printf 'other.example {\n\treverse_proxy server:8080\n}\n' > "$WORK/caddy/Caddyfile.other"
docker run --detach --name try-caddy --network try-web --publish 127.0.0.1:443:443 --volume "$WORK/caddy:/etc/caddy" caddy:2 > /dev/null
for _ in $(seq 1 20); do [ "$(web other.example / || true)" = "another project" ] && break; sleep 0.5; done
before=$(sha256sum < "$WORK/caddy/Caddyfile")

# Without a yes, nothing happens.
said=$(printf '\n\n\n\nno\n' | bash "$STAGING/set-up.sh" 2>&1 || true)
has "$said" "you did not say yes" "it stops without a yes"
{ [ ! -e "$FOLDER" ] && [ "$(sha256sum < "$WORK/caddy/Caddyfile")" = "$before" ]; } || bad "it changed something without a yes"
ok "without a yes, nothing is changed"

# If the very first version does not start, it says so, and the next try takes a newer one.
publish try-server:broken
said=$(printf '\n\n\n\nyes\n' | bash "$STAGING/set-up.sh" 2>&1) && bad "a first version that does not start"
has "$said" "The server does not start" "it says that the first version does not start"
has "$said" "It is not finished yet" "it says how to go on"
[ "$(sha256sum < "$WORK/caddy/Caddyfile")" = "$before" ] || bad "the web server was changed for a server that does not run"
publish try-server:first
ok "a first version that does not start is no dead end"

# With what the owner has on the first day: only the key for the emails, and first a wrong one.
said=$(printf '%s\n' '' 'wrong key' 're_test_123' '' '' 'what?' Yes | bash "$STAGING/set-up.sh" 2>&1) || { printf '%s\n' "$said"; bad "set-up"; }
has "$said" "It is a word that starts with re_" "a wrong key is noticed"
has "$said" "Server         runs, version first" "the server runs"
has "$said" "Emails         does not work: the domain is not verified" "the key is checked"
grep -F "MAIL_FROM='Beckon <login@" "$FOLDER/.env" > /dev/null || bad "the sender of the emails"
has "$said" "Google         missing" "and what is missing is said"
! grep -F re_test_123 <<< "$said" > /dev/null || bad "a key was printed"
rights=$(stat -c %a "$FOLDER/.env" "$FOLDER" "$FOLDER/Caddyfile.before-beckon" | tr '\n' ' ')
[ "$rights" = "600 700 600 " ] || bad "others can read the settings: $rights"
[ "$(version)" = first ] || bad "the server cannot be reached through Caddy"
for _ in $(seq 1 40); do [ "$(web other.example /)" = "another project" ] || bad "a visitor of the other project landed somewhere else"; done
docker restart --time 2 try-caddy > /dev/null
for _ in $(seq 1 20); do [ "$(web other.example / || true)" = "another project" ] && break; sleep 0.5; done
{ [ "$(web other.example /)" = "another project" ] && [ "$(version)" = first ]; } || bad "after a restart of the web server, something is gone"
if docker exec beckon-staging node -e "require('node:dns').lookup('database', (error) => process.exit(error ? 1 : 0))"; then bad "Beckon can reach the database of the other project"; fi
web "$HOST" /v1/app/config | grep -F '"email_sign_in":true' > /dev/null || bad "signing in by email is off"
ok "the server runs beside the other project, and is reached through its web server"

# Once more, with everything: it asks only for what is missing and changes nothing else. The storage in this answer is played
# by one that speaks no HTTPS, so the first copy cannot work, and it has to say so.
docker run --detach --name try-storage --network beckon-staging_outside --network-alias s3.eu-central-003.backblazeb2.com \
  rclone/rclone:latest serve s3 --auth-key the-key,the-secret --addr :9000 /data > /dev/null
docker exec try-storage mkdir -p /data/copies
password=$(grep DATABASE_PASSWORD "$FOLDER/.env")
said=$(printf '%s\n' 123-abc.apps.googleusercontent.com GOCSPX-abcdefghijklmnop beckon-copies s3.eu-central-003.backblazeb2.com/ \
  003abcdef0123450000000001 K003abcdefghijklmnopqrstuvwxyz0 https://hc-ping.com/not-a-real-one yes '' Saved | bash "$STAGING/set-up.sh" 2>&1) || { printf '%s\n' "$said"; bad "set-up, second time"; }
has "$said" "Google         works" "the second time, Google is added"
has "$said" "Backup         did not work: " "it says that the storage does not work"
has "$said" "AGE-SECRET-KEY-1" "the key for the backups is shown"
! grep -rE "AGE-SECRET-KEY-1[A-Z0-9]{20}" "$FOLDER" > /dev/null || bad "the secret key stayed on the machine"
{ grep "^BACKUP_PUBLIC_KEY='age1" "$FOLDER/.env" && grep "^BACKUP_ENDPOINT='https://s3.eu-central-003.backblazeb2.com'" "$FOLDER/.env"; } > /dev/null || bad "the settings of the storage"
{ [ "$(grep DATABASE_PASSWORD "$FOLDER/.env")" = "$password" ] && [ "$(grep -c "^$HOST" "$WORK/caddy/Caddyfile")" = 1 ]; } || bad "the second time changed too much"
web "$HOST" /v1/app/config | grep -F '"google_client_id":"123-abc' > /dev/null || bad "the server does not know Google"
ok "it can be run again, and only adds what is missing"

# The limits of the specification.
for expected in "beckon-staging 2000000000 3221225472 true" "beckon-staging-database 1000000000 2147483648 false"; do
  [ "$(docker inspect --format '{{slice .Name 1}} {{.HostConfig.NanoCpus}} {{.HostConfig.Memory}} {{.HostConfig.ReadonlyRootfs}}' "${expected%% *}")" = "$expected" ] || bad "limits: $expected"
done
[ -z "$(docker port beckon-staging-database)$(docker port beckon-staging)" ] || bad "a port is open"
ok "the limits hold, and no port is open"

# The live connection of an app goes through the web server too.
cd "$FOLDER"
. ./settings.sh
sql() { docker compose exec --no-TTY beckon-staging-database psql --username beckon --dbname beckon --no-align --tuples-only --quiet --command "$1"; }
# shellcheck disable=SC2016 # this is JavaScript
token=$(docker compose exec --no-TTY beckon-staging node --input-type=module --eval '
  const [{ readConfig }, { openDatabase, inTransaction }, { createSessions }] = await Promise.all(["config", "db/database", "auth/sessions"].map((name) => import(`./src/${name}.ts`)));
  const { databaseUrl, tokenKey } = readConfig(process.env);
  const database = openDatabase(databaseUrl, () => undefined);
  const { access_token } = await inTransaction(database, async (client) => {
    const { rows: [user] } = await client.query("INSERT INTO users (email, adult_confirmed_at) VALUES ($1, now()) RETURNING id", ["asha@example.com"]);
    const { rows: [device] } = await client.query("INSERT INTO devices (user_id, kind, platform, installation, name, app_version) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id", [user.id, "pc", "windows", "try", "PC", "0.1.0"]);
    return createSessions(database, tokenKey, () => undefined).start(client, user.id, device.id);
  });
  console.log(access_token);
  process.exit();')
said=$(curl --noproxy '*' --silent --include --insecure --http1.1 --max-time 2 --resolve "$HOST:443:127.0.0.1" --header "Authorization: Bearer $token" --header "Connection: Upgrade" \
  --header "Upgrade: websocket" --header "Sec-WebSocket-Version: 13" --header "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" "https://$HOST/v1/connect" | tr -d '\0' || true)
has "$said" "101 Switching Protocols" "the live connection of an app"
sql "DELETE FROM users"
ok "the live connection of an app gets through the web server"

# The nightly copy.
put BACKUP_PING_URL ""
keys=$(docker compose run --rm --no-TTY beckon-staging-backup node src/backup/main.ts new-key 2> /dev/null)
secret=$(sed -n 2p <<< "$keys")
put BACKUP_ENDPOINT http://try-storage:9000
put BACKUP_BUCKET copies
put BACKUP_KEY_ID the-key
put BACKUP_SECRET the-secret
put BACKUP_PUBLIC_KEY "$(sed -n 1p <<< "$keys")"
echo "left behind" > copy.12345678
sql "INSERT INTO users (email, adult_confirmed_at) VALUES ('asha@example.com', now())"
./backup.sh > "$WORK/said" 2>&1 || { cat "$WORK/said"; bad "the copy"; }
file=$(docker exec try-storage ls /data/copies/daily)
docker exec try-storage cat "/data/copies/daily/$file" > "$WORK/$file"
if grep -a asha "$WORK/$file" > /dev/null; then bad "the copy can be read without the key"; fi
printf '%s\n' "$secret" > "$WORK/key"
age --decrypt --identity "$WORK/key" "$WORK/$file" > "$WORK/open.dump"
docker compose exec --no-TTY beckon-staging-database pg_restore --list < "$WORK/open.dump" | grep "TABLE DATA public users" > /dev/null || bad "the copy is not complete"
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
for broken in broken broken-later; do
  publish "try-server:$broken"
  if ./update.sh > "$WORK/said"; then bad "a version that does not start: $broken"; fi
  grep "does not start, so" "$WORK/said" > /dev/null || bad "it does not say that it went back: $broken"
  [ "$(version)" = second ] || bad "the way back: $broken"
done
./update.sh > "$WORK/said"
[ ! -s "$WORK/said" ] || bad "the broken version is tried again and again"
publish try-server:third
./update.sh > /dev/null
[ "$(version)" = third ] || bad "a version that changes the database"
kept=$(docker image ls --all --digests --format '{{.Repository}}@{{.Digest}}' "$IMAGE_NAME" | sort -u | grep -c sha256)
[ "$kept" = 2 ] || bad "$kept versions are kept, and not two"
docker stop --time 1 try-registry > /dev/null
./update.sh --back > /dev/null
[ "$(version)" = second ] || bad "going back by hand, without the registry"
docker start try-registry > /dev/null
sleep 1
./update.sh > "$WORK/said"
[ "$(version)" = second ] || bad "a version that was sent away came back"
# Something was cut off, and the web server was made anew.
docker stop beckon-staging > /dev/null
docker network disconnect beckon-staging-web try-caddy
./update.sh > /dev/null
[ "$(version)" = second ] || bad "the server stays off after something was cut off"
[ "$(sql "SELECT count(*) FROM users")" = 1 ] || bad "the data is gone"
ok "new versions come by themselves, and one that does not work goes back by itself"

# If the web server does not use exactly what its file says, nothing is touched. Somebody has written something new there, and
# another site was added while the web server was running.
rm -rf "$WORK/before"
sed -i "/Beckon's test server/,\$d" "$WORK/caddy/Caddyfile"
docker exec try-caddy caddy reload --config /etc/caddy/Caddyfile > /dev/null 2>&1
printf 'new.example {\n\trespond "not in use yet"\n}\n' >> "$WORK/caddy/Caddyfile"
before=$(sha256sum < "$WORK/caddy/Caddyfile")
said=$(printf 'yes\n' | bash "$STAGING/set-up.sh" 2>&1 || true)
has "$said" "uses other settings than its file" "a file that is not in use is noticed"
{ [ "$(sha256sum < "$WORK/caddy/Caddyfile")" = "$before" ] && [ "$(web other.example /)" = "another project" ]; } || bad "something was touched"
ok "a web server with other settings than its file is left alone"

if [ -d /run/systemd/system ]; then
  systemctl is-active --quiet beckon-staging-update.timer beckon-staging-backup.timer || bad "the timers"
  systemctl start beckon-staging-update.service || bad "the timer's program"
  ok "the timers run"
fi
echo "everything works"
