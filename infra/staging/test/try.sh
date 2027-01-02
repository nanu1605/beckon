#!/usr/bin/env bash
#
# Tries everything in infra/staging on a machine that plays the owner's: a Caddy that already serves another project, Cloudflare
# in front of it, a storage that checks signatures, and a registry with several versions of the server, of which some do not
# start.
#
#   sudo bash infra/staging/test/try.sh
#
# It needs Docker and age, uses /opt/beckon-staging and adds a line to /etc/hosts for a while, so do not run it where Beckon
# really runs. With BASE_IMAGE it takes a server that is already built.

set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
STAGING=$HERE/..
ROOT=$HERE/../../..
FOLDER=/opt/beckon-staging
WORK=$(mktemp -d)
HOST=$(sed -nE 's/.*"staging_api": "([^"]+)".*/\1/p' "$ROOT/shared/app-identity.json")
[ ! -e "$FOLDER" ] || { echo "Beckon is already on this machine. This test would change it."; exit 1; }

clean() {
  leads_to ""
  docker rm --force try-caddy try-cloudflare try-storage try-registry try-neighbour try-neighbour-data > /dev/null 2>&1 || true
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

# Where the address of the server leads on this machine. The real one is never asked from here.
leads_to() {
  sed '/ # for try.sh$/d' /etc/hosts > "$WORK/hosts"
  [ -z "$1" ] || echo "$1 $HOST # for try.sh" >> "$WORK/hosts"
  cat "$WORK/hosts" > /etc/hosts
}
CLOUDFLARE=127.0.0.2
set_up() { NO_PROXY=$HOST no_proxy=$HOST CURL_CA_BUNDLE=$WORK/caddy/authority.pem PATIENCE=${PATIENCE:-10} bash "$STAGING/set-up.sh" 2>&1; }

ok() { printf 'ok      %s\n' "$1"; }
bad() {
  printf 'FAILED  %s\n' "$1"
  docker ps --all --filter name=try- --format '        {{.Names}}: {{.Status}}'
  docker logs --tail 5 try-cloudflare 2>&1 | cut -c 1-400 || true
  echo "        $HOST leads to: $(getent ahosts "$HOST" | awk '{ print $1 }' | sort -u | tr '\n' ' ')"
  exit 1
}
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
check='const { GOOGLE_CLIENT_ID: google, MAIL_API_KEY: mail, OPENROUTER_API_KEY: voice, OWNER_EMAIL: owner } = process.env; console.log(`google ${google ? "works" : "missing"}\nmail ${mail ? "does not work: the domain is not verified" : "missing"}\nopenrouter ${voice ? `works for ${owner}` : "missing"}`);'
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
# Like the certificates that Cloudflare gives for the way between itself and a server: only Cloudflare trusts them, and they
# are good for all names of a domain.
certificate() { openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 -keyout "$WORK/caddy/$1.key" -out "$WORK/caddy/$1.pem" "${@:2}" 2> /dev/null; }
certificate authority -subj "/O=The Authority"
certificate origin -subj "/O=Another Project" -addext "subjectAltName=DNS:*.${HOST#*.},DNS:${HOST#*.}" -CA "$WORK/caddy/authority.pem" -CAkey "$WORK/caddy/authority.key"
certificate edge -subj "/O=Cloudflare" -addext "subjectAltName=DNS:$HOST" -CA "$WORK/caddy/authority.pem" -CAkey "$WORK/caddy/authority.key"
printf '{\n\tlocal_certs\n}\nimport Caddyfile.*\n' > "$WORK/caddy/Caddyfile"
printf 'other.example {\n\ttls /etc/caddy/origin.pem /etc/caddy/origin.key\n\treverse_proxy server:8080\n}\n' > "$WORK/caddy/Caddyfile.other"
docker run --detach --name try-caddy --network try-web --publish 127.0.0.1:443:443 --volume "$WORK/caddy:/etc/caddy" caddy:2 > /dev/null
# Cloudflare in the mode "Full (strict)". It says who the visitor is, and answers with a number of its own if something is wrong.
cat > "$WORK/caddy/Cloudflare" << END
{
	admin off
	auto_https off
}
https://$HOST {
	bind $CLOUDFLARE
	tls /etc/caddy/edge.pem /etc/caddy/edge.key
	respond /cdn-cgi/trace "colo=BOM"
	reverse_proxy https://127.0.0.1:443 {
		header_up Host {host}
		header_up CF-Connecting-IP 203.0.113.7
		transport http {
			tls_server_name $HOST
			tls_trust_pool file /etc/caddy/authority.pem
		}
	}
	handle_errors {
		respond "error code: 526" 526
	}
}
END
docker run --detach --name try-cloudflare --network host --volume "$WORK/caddy:/etc/caddy" caddy:2 caddy run --config /etc/caddy/Cloudflare --adapter caddyfile > /dev/null
cloudflare_answers() { curl --noproxy '*' --silent --max-time 5 --cacert "$WORK/caddy/authority.pem" --resolve "$HOST:443:$CLOUDFLARE" "https://$HOST/cdn-cgi/trace" > /dev/null; }
for _ in $(seq 1 40); do cloudflare_answers && break; sleep 0.25; done
cloudflare_answers || bad "the stand-in for Cloudflare does not start"
for _ in $(seq 1 20); do [ "$(web other.example / || true)" = "another project" ] && break; sleep 0.5; done
before=$(sha256sum < "$WORK/caddy/Caddyfile")

# Without a yes, nothing happens.
said=$(printf '\n\n\n\n\n\n\nno\n' | set_up || true)
has "$said" "you did not say yes" "it stops without a yes"
{ [ ! -e "$FOLDER" ] && [ "$(sha256sum < "$WORK/caddy/Caddyfile")" = "$before" ]; } || bad "it changed something without a yes"
ok "without a yes, nothing is changed"

# If the very first version does not start, it says so, and the next try takes a newer one.
publish try-server:broken
said=$(printf '\n\n\n\n\n\n\nyes\n' | set_up) && bad "a first version that does not start"
has "$said" "The server does not start" "it says that the first version does not start"
has "$said" "It is not finished yet" "it says how to go on"
[ "$(sha256sum < "$WORK/caddy/Caddyfile")" = "$before" ] || bad "the web server was changed for a server that does not run"
publish try-server:first
ok "a first version that does not start is no dead end"

# With what the owner has on the first day: only the key for the emails, and first a wrong one. The web address leads past
# Cloudflare, straight to this machine.
leads_to "$(hostname -I | cut -d ' ' -f 1)"
said=$(printf '%s\n' '' 'wrong key' 're_test_123' '' '' '' '' '' 'what?' Yes | set_up) || { printf '%s\n' "$said"; bad "set-up"; }
has "$said" "It is a word that starts with re_" "a wrong key is noticed"
has "$said" "Server         runs, version first" "the server runs"
has "$said" "Emails         does not work: the domain is not verified" "the key is checked"
grep -F "MAIL_FROM='Beckon <login@" "$FOLDER/.env" > /dev/null || bad "the sender of the emails"
has "$said" "Google         missing" "and what is missing is said"
has "$said" "Web address    does not work yet: $HOST leads straight to this machine" "it says how the address has to be changed"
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

# Now the address leads through Cloudflare, and the web server still has the lines of a former address.
reload() { docker exec try-caddy caddy reload --config /etc/caddy/Caddyfile > /dev/null 2>&1; }
leads_to "$CLOUDFLARE"
sed -i "s/^$HOST {/former.example {/" "$WORK/caddy/Caddyfile"
printf 'third.example {\n\trespond third\n}\n' >> "$WORK/caddy/Caddyfile"
reload
# As long as somebody else has the new address there, the web server refuses it. Then the old lines come back, and it says why.
printf '%s {\n\trespond taken\n}\n' "$HOST" > "$WORK/caddy/Caddyfile.taken"
reload
before=$(sha256sum < "$WORK/caddy/Caddyfile")
said=$(printf '\n\n\n\n\n\nyes\n' | set_up) && bad "a web server that refuses the new lines"
has "$said" "ambiguous site definition" "it says why the web server refuses"
{ [ "$(sha256sum < "$WORK/caddy/Caddyfile")" = "$before" ] && [ "$(web third.example /)" = third ]; } || bad "the old lines are not back"
rm "$WORK/caddy/Caddyfile.taken"
reload
said=$(printf '\n\n\n\n\n\nyes\n' | set_up) || { printf '%s\n' "$said"; bad "set-up with a former address"; }
has "$said" "in the place of Beckon's former ones" "it says that the former lines go"
has "$said" "Web address    works, through Cloudflare" "the address works through Cloudflare"
{ ! grep former.example "$WORK/caddy/Caddyfile" && [ "$(web third.example /)" = third ] && [ "$(web other.example /)" = "another project" ]; } > /dev/null || bad "the lines of the web server"
# Without a certificate for all names of the domain, Caddy makes one. This Cloudflare is strict and does not take it.
cp "$WORK/caddy/Caddyfile.other" "$WORK/other"
printf 'other.example {\n\treverse_proxy server:8080\n}\n' > "$WORK/caddy/Caddyfile.other"
reload
said=$(printf '\n\n\n\n\n\nyes\n' | PATIENCE=1 set_up)
has "$said" "Cloudflare does not accept the certificate of your web server (526)" "it says what Cloudflare does not like"
has "$said" "Details        inside 200, certificate of Caddy Local Authority" "it says what helps to find the reason"
cat "$WORK/other" > "$WORK/caddy/Caddyfile.other"
reload
has "$(printf '\n\n\n\n\n\nyes\n' | set_up)" "Web address    works, through Cloudflare" "the address works again"
ok "the address works through Cloudflare, and if not, the reason is said"

# Once more, with everything: it asks only for what is missing and changes nothing else. The storage in this answer is played
# by one that speaks no HTTPS, so the first copy cannot work, and it has to say so.
docker run --detach --name try-storage --network beckon-staging_outside --network-alias s3.eu-central-003.backblazeb2.com \
  rclone/rclone:latest serve s3 --auth-key the-key,the-secret --addr :9000 /data > /dev/null
docker exec try-storage mkdir -p /data/copies
password=$(grep DATABASE_PASSWORD "$FOLDER/.env")
said=$(printf '%s\n' 123-abc.apps.googleusercontent.com GOCSPX-abcdefghijklmnop beckon-copies s3.eu-central-003.backblazeb2.com/ \
  003abcdef0123450000000001 K003abcdefghijklmnopqrstuvwxyz0 https://hc-ping.com/not-a-real-one \
  "sk-or-v1-$(printf 'a%.0s' {1..64})" '' owner@example.com yes '' Saved | set_up) || { printf '%s\n' "$said"; bad "set-up, second time"; }
has "$said" "Google         works" "the second time, Google is added"
has "$said" "Voice          works for owner@example.com" "the key for the voice reaches the server, and so does the address of the owner"
has "$said" "Reserve voice  could not be checked" "the reserve is still missing"
! grep -F sk-or-v1- <<< "$said" > /dev/null || bad "the key for the voice was printed"
has "$said" "Beckon is already here" "the second time, it does not say that everything is new"
has "$said" "already knows Beckon and stays as it is" "the web server needs no change any more"
has "$said" "Backup         did not work: " "it says that the storage does not work"
has "$said" "AGE-SECRET-KEY-1" "the key for the backups is shown"
! grep -rE "AGE-SECRET-KEY-1[A-Z0-9]{20}" "$FOLDER" > /dev/null || bad "the secret key stayed on the machine"
{ grep "^BACKUP_PUBLIC_KEY='age1" "$FOLDER/.env" && grep "^BACKUP_ENDPOINT='https://s3.eu-central-003.backblazeb2.com'" "$FOLDER/.env"; } > /dev/null || bad "the settings of the storage"
{ [ "$(grep DATABASE_PASSWORD "$FOLDER/.env")" = "$password" ] && [ "$(grep -c "^$HOST" "$WORK/caddy/Caddyfile")" = 1 ]; } || bad "the second time changed too much"
web "$HOST" /v1/app/config | grep -F '"google_client_id":"123-abc' > /dev/null || bad "the server does not know Google"
ok "it can be run again, and only adds what is missing"

# The limits of decision 0014.
for expected in "beckon-staging 2000000000 805306368 true" "beckon-staging-database 1000000000 469762048 false"; do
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

# From here on, this script fetches the new versions itself. The timer would sometimes be quicker, and then there is nothing left to do.
if [ -d /run/systemd/system ]; then
  systemctl is-active --quiet beckon-staging-update.timer beckon-staging-backup.timer || bad "the timers"
  systemctl stop beckon-staging-update.timer
fi

# New versions. A part of Docker can hold the lock a moment longer than the script that has started it. The timer simply comes back then.
update() { flock .lock true; ./update.sh "$@"; }
update > "$WORK/said"
[ ! -s "$WORK/said" ] || bad "an update without a new version"
publish try-server:second
update > /dev/null
[ "$(version)" = second ] || bad "the new version"
for broken in broken broken-later; do
  publish "try-server:$broken"
  if update > "$WORK/said"; then bad "a version that does not start: $broken. It said: $(cat "$WORK/said")"; fi
  grep "does not start, so" "$WORK/said" > /dev/null || bad "it does not say that it went back: $broken"
  [ "$(version)" = second ] || bad "the way back: $broken"
done
update > "$WORK/said"
[ ! -s "$WORK/said" ] || bad "the broken version is tried again and again"
publish try-server:third
update > /dev/null
[ "$(version)" = third ] || bad "a version that changes the database"
kept=$(docker image ls --all --digests --format '{{.Repository}}@{{.Digest}}' "$IMAGE_NAME" | sort -u | grep -c sha256)
[ "$kept" = 2 ] || bad "$kept versions are kept, and not two"
docker stop --time 1 try-registry > /dev/null
update --back > /dev/null
[ "$(version)" = second ] || bad "going back by hand, without the registry"
docker start try-registry > /dev/null
sleep 1
update > "$WORK/said"
[ "$(version)" = second ] || bad "a version that was sent away came back"
# Whoever stops the database lets it finish what it is doing.
docker stop beckon-staging-database > /dev/null
docker logs --tail 5 beckon-staging-database 2>&1 | grep "database system is shut down" > /dev/null || bad "the database was cut off"
# Something was cut off, and the web server was made anew.
docker stop beckon-staging > /dev/null
docker network disconnect beckon-staging-web try-caddy
update > /dev/null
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
said=$(printf 'yes\n' | set_up || true)
has "$said" "uses other settings than its file" "a file that is not in use is noticed"
{ [ "$(sha256sum < "$WORK/caddy/Caddyfile")" = "$before" ] && [ "$(web other.example /)" = "another project" ]; } || bad "something was touched"
ok "a web server with other settings than its file is left alone"

if [ -d /run/systemd/system ]; then
  systemctl start beckon-staging-update.service || bad "the timer's program"
  ok "the timers run"
fi
echo "everything works"
