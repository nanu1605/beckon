#!/usr/bin/env bash
#
# Puts Beckon's test server on this machine, next to what is already there (spec 12.12).
#
#   sudo bash infra/staging/set-up.sh               the first time, and whenever something is missing or has changed
#   sudo bash infra/staging/set-up.sh --ask-again   to enter a key once more, for example a new one
#
# It looks first, then says exactly what it would change, and does nothing without a "yes". Nothing that it prints is secret,
# except the key for the backups, which it shows once.

set -euo pipefail
export LC_ALL=C.UTF-8
HERE=$(cd "$(dirname "$0")" && pwd)
FOLDER=/opt/beckon-staging
IDENTITY=$HERE/../../shared/app-identity.json
ASK_AGAIN=${1:-}

title() { printf '\n%s\n' "$1"; }
line() { printf '  %-14s %s\n' "$1" "$2"; }
stop() { printf '\nStopped: %s\nNothing was changed.\n' "$1" >&2; exit 1; }
name_of() { sed -nE "s/.*\"$1\": \"([^\"]+)\".*/\1/p" "$IDENTITY"; }

[ "$(id -u)" -eq 0 ] || stop 'please start it with "sudo".'
HOST=$(name_of staging_api)
MAIL_HOST=$(name_of website)
if [ -z "$HOST" ] || [ -z "$MAIL_HOST" ]; then stop "the names of the product could not be read."; fi
for tool in docker openssl flock curl; do command -v "$tool" > /dev/null || stop "the program \"$tool\" is missing."; done
docker compose version > /dev/null 2>&1 || stop "Docker Compose is missing."
docker info > /dev/null 2>&1 || stop "Docker is not running."
# shellcheck source=settings.sh
. "$HERE/settings.sh"

# 1. What is here.

title "1. WHAT IS HERE"
PROXY=$(docker ps --filter publish=443 --format '{{.Names}}' | head -n 1)
[ -n "$PROXY" ] || stop "no web server in a container was found. Tell me what answers on port 443 of this machine."
docker exec "$PROXY" caddy version > /dev/null 2>&1 || stop "the web server in the container \"$PROXY\" is not Caddy, and I know only that one."

# Where Caddy reads its settings, inside the container and on this machine.
CONFIG=$(docker inspect --format '{{join .Config.Cmd " "}}' "$PROXY" | sed -nE 's/.*--config[ =]([^ ]+).*/\1/p')
CONFIG=${CONFIG:-/etc/caddy/Caddyfile}
CADDYFILE=$(docker inspect --format '{{range .Mounts}}{{.Destination}}{{"\t"}}{{.Source}}{{"\n"}}{{end}}' "$PROXY" | awk -F '\t' -v config="$CONFIG" '
  $1 != "" && (config == $1 || index(config, $1 "/") == 1) && length($1) > best { best = length($1); path = $2 substr(config, length($1) + 1) }
  END { print path }')
[ -f "$CADDYFILE" ] || stop "the settings of \"$PROXY\" are inside its container, where a change would be lost."
[ "$(docker exec "$PROXY" cat "$CONFIG" | sha256sum)" = "$(sha256sum < "$CADDYFILE")" ] ||
  stop "\"$PROXY\" still works with an older version of $CADDYFILE. It has to be restarted once before I can add anything."
line "Web server" "Caddy, in the container \"$PROXY\", with its settings in $CADDYFILE"

NETWORK=$(docker inspect --format '{{range $name, $more := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$PROXY" | grep -vx -e bridge -e host -e '' | head -n 1 || true)
[ -n "$NETWORK" ] || stop "\"$PROXY\" is in no network of its own, so nothing can be connected to it by name."

# Whether the web address leads here. Without that, there is no certificate.
address=$(getent ahostsv4 "$HOST" | awk '{ print $1; exit }' || true)
if [ -z "$address" ]; then WHERE="does not exist yet"
elif hostname -I | tr ' ' '\n' | grep -Fx "$address" > /dev/null; then WHERE="leads to this machine"
else WHERE="leads to another machine. In Cloudflare, the cloud beside it has to be grey"; fi
line "Web address" "$HOST $WHERE"

if [ -f "$FOLDER/.env" ]; then line "Beckon" "is already here"
else
  if docker volume inspect beckon-staging_database > /dev/null 2>&1; then stop "there is a database of Beckon, but its settings in $FOLDER are gone."; fi
  line "Beckon" "is not here yet"
fi

# 2. The keys.

declare -A NEW=()
present() { if [ -f "$FOLDER/.env" ]; then (cd "$FOLDER" && get "$1"); fi; }
have() { [ -n "${NEW[$1]:-$(present "$1")}" ]; }

# ask NAME "question" "pattern" "how it looks" [hidden]
ask() {
  local value
  if [ -n "$(present "$1")" ] && [ "$ASK_AGAIN" != --ask-again ]; then return; fi
  while :; do
    if [ "${5:-}" = hidden ]; then
      read -rsp "  $2 (stays invisible): " value || value=""
      echo
    else
      read -rp "  $2: " value || value=""
    fi
    value=$(printf '%s' "$value" | tr -d '[:space:]')
    [ -n "$value" ] || return 0
    if [[ $value =~ $3 ]]; then
      NEW[$1]=$value
      line "" "received"
      return
    fi
    line "" "This does not look right. It is $4. Try again, or press only Enter."
  done
}

title "2. YOUR KEYS"
echo "  Paste each one and press Enter. If you do not have it yet, press only Enter, and start this again later."
ask GOOGLE_CLIENT_ID "Google, client ID" '^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$' "a long name that ends with .apps.googleusercontent.com"
if have GOOGLE_CLIENT_ID; then ask GOOGLE_CLIENT_SECRET "Google, client secret" '^[A-Za-z0-9_-]{20,}$' "a word that starts with GOCSPX-" hidden; fi
have GOOGLE_CLIENT_SECRET || unset 'NEW[GOOGLE_CLIENT_ID]'
ask MAIL_API_KEY "Resend, API key" '^re_[A-Za-z0-9_]+$' "a word that starts with re_" hidden
ask BACKUP_BUCKET "Backblaze, name of the bucket" '^[A-Za-z0-9-]{6,63}$' "the name that you gave it"
if have BACKUP_BUCKET; then
  ask BACKUP_ENDPOINT "Backblaze, endpoint" '^(https://)?s3\.[a-z0-9-]+\.backblazeb2\.com/?$' "an address like s3.eu-central-003.backblazeb2.com"
  ask BACKUP_KEY_ID "Backblaze, keyID" '^[A-Za-z0-9]{12,40}$' "a word of letters and digits"
  ask BACKUP_SECRET "Backblaze, applicationKey" '^[A-Za-z0-9/+]{20,60}$' "a word of about 31 letters and digits" hidden
fi
if ! have BACKUP_ENDPOINT || ! have BACKUP_KEY_ID || ! have BACKUP_SECRET; then
  unset 'NEW[BACKUP_BUCKET]' 'NEW[BACKUP_ENDPOINT]' 'NEW[BACKUP_KEY_ID]' 'NEW[BACKUP_SECRET]'
fi
ask BACKUP_PING_URL "Healthchecks.io, address of the check" '^https://hc-ping\.com/[A-Za-z0-9/_-]+$' "an address that starts with https://hc-ping.com/"
if [ -n "${NEW[BACKUP_ENDPOINT]:-}" ]; then
  endpoint=${NEW[BACKUP_ENDPOINT]#https://}
  NEW[BACKUP_ENDPOINT]=https://${endpoint%/}
fi
if [ -n "${NEW[MAIL_API_KEY]:-}" ]; then
  NEW[MAIL_PROVIDER]=resend
  NEW[MAIL_FROM]="Beckon <login@$MAIL_HOST>"
fi

# 3. The plan.

SITE="
# Beckon's test server. Added by infra/staging/set-up.sh in github.com/nanu1605/beckon
$HOST {
	reverse_proxy beckon-staging:8080
}"
connected() { grep -F "$HOST" "$CADDYFILE" > /dev/null; }

title "3. WHAT WILL CHANGE"
echo "  - The folder $FOLDER with the settings. Only root can read them."
echo "  - Two containers: Beckon's server and its database, with at most 3 processor cores and 5 GB of memory together."
if connected; then
  echo "  - $CADDYFILE already knows Beckon and stays as it is."
else
  echo "  - These lines at the end of $CADDYFILE. A copy of the old file stays beside it, and \"$PROXY\" reads the new one while it keeps running:"
  printf '%s\n' "$SITE" | sed '1d; s/^/        /'
fi
echo "  - Two timers: one fetches the newest tested version every three minutes, and one copies the database every night."
echo "  Nothing else is touched, and nothing is stopped."

# Reading the file again would also bring in what somebody has written there and not used yet.
pending() {
  command -v python3 > /dev/null || return 1
  local file running
  file=$(docker exec "$PROXY" caddy adapt --config "$CONFIG" --adapter caddyfile 2> /dev/null) || return 1
  running=$(docker exec "$PROXY" wget -qO- http://localhost:2019/config/ 2> /dev/null) || return 1
  python3 -I -c 'import json, sys; sys.exit(0 if json.loads(sys.argv[1]) != json.loads(sys.argv[2]) else 1)' "$file" "$running" 2> /dev/null
}
if ! connected && pending; then
  echo "  ATTENTION: $CADDYFILE has other changes that are not in use yet. They would come into use too."
fi

echo
read -rp "Shall I do this? Type yes: " answer || answer=""
[ "$answer" = yes ] || stop "you did not say yes."

# 4. The work.

title "4. WORKING"
mkdir -p "$FOLDER"
chmod 700 "$FOLDER"
cd "$FOLDER"
alone --exclusive
install -m 644 "$HERE"/{compose.yml,settings.sh} .
install -m 755 "$HERE"/{update.sh,backup.sh,restore.sh} .
[ -f .env ] || (umask 077 && : > .env)
[ -n "$(get DATABASE_PASSWORD)" ] || put DATABASE_PASSWORD "$(openssl rand -hex 24)"
[ -n "$(get TOKEN_KEY)" ] || put TOKEN_KEY "$(openssl rand -base64 32)"
for name in "${!NEW[@]}"; do put "$name" "${NEW[$name]}"; done
put PROXY_NETWORK "$NETWORK"
if [ -z "$(get IMAGE)" ]; then
  image=$(newest || true)
  [ -n "$image" ] || { echo "Beckon's server could not be fetched. Check the internet connection of this machine, and start this again."; exit 1; }
  put IMAGE "$image"
fi

if [ -n "$(get BACKUP_BUCKET)" ] && [ -z "$(get BACKUP_PUBLIC_KEY)" ]; then
  keys=$(docker compose run --rm --no-TTY backup node src/backup/main.ts new-key < /dev/null 2> /dev/null)
  cat << END

  ----------------------------------------------------------------------------
  This is the only key that opens the backups. This machine does not keep it.
  Save it now in your password manager, and never paste it into a chat:

  $(printf '%s\n' "$keys" | sed -n 2p)

  ----------------------------------------------------------------------------
END
  read -rp "  Type saved when it is there: " answer || answer=""
  [ "$answer" = saved ] || { echo "Then I stop here. Start this again when you can save the key: you will get a new one."; exit 1; }
  put BACKUP_PUBLIC_KEY "$(printf '%s\n' "$keys" | sed -n 1p)"
  unset keys
  clear 2> /dev/null || true
fi

docker compose up --detach --wait --wait-timeout 180 2>&1 | grep -iE "error|unhealthy|failed" || true
if [ "$(docker compose ps --format '{{.Health}}' server)" != healthy ]; then
  echo "The server does not start. Its last words:"
  docker compose logs --no-log-prefix --tail 15 server
  exit 1
fi
line "" "Beckon's server and its database are running."

if ! connected; then
  cp -p "$CADDYFILE" "$CADDYFILE.before-beckon"
  # The file is written in place. A new file with the same name would not be seen inside the container.
  printf '%s\n' "$SITE" >> "$CADDYFILE"
  if docker exec "$PROXY" caddy validate --config "$CONFIG" --adapter caddyfile > /dev/null 2>&1 &&
    docker exec "$PROXY" caddy reload --config "$CONFIG" --adapter caddyfile > /dev/null 2>&1; then
    line "" "Your web server now passes Beckon's address on. The old settings are in $CADDYFILE.before-beckon."
  else
    cat "$CADDYFILE.before-beckon" > "$CADDYFILE"
    echo "Your web server did not accept the new lines, so its old settings are back and in use as before."
    exit 1
  fi
fi

if [ -d /run/systemd/system ]; then
  install -m 644 "$HERE"/systemd/beckon-staging-* /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --quiet --now beckon-staging-update.timer beckon-staging-backup.timer
  TIMERS="every three minutes"
else
  TIMERS="not possible on this machine"
fi

if [ -n "$(get BACKUP_PUBLIC_KEY)" ]; then
  exec 9>&- # backup.sh wants to be alone too
  if BACKUP=$(./backup.sh 2>&1); then BACKUP="the first copy is in the storage"; else BACKUP="did not work: $(printf '%s' "$BACKUP" | tail -n 1)"; fi
else
  BACKUP="missing. Start this again when you have the storage"
fi

# The certificate can take a minute.
WEB="does not answer yet"
for _ in $(seq 1 30); do
  if curl --fail --silent --max-time 5 --output /dev/null "https://$HOST/health"; then WEB="works, with its certificate"; break; fi
  [ "$WHERE" = "leads to this machine" ] || break
  sleep 3
done
[ "$WEB" = "works, with its certificate" ] || WEB="$WEB. The address $WHERE"

set_or_missing() { if [ -n "$(get "$1")" ]; then echo "set"; else echo "missing"; fi; }
title "RESULT (you can paste this into the chat)"
line "Server" "runs, version $(docker compose exec --no-TTY server printenv BECKON_BUILD)"
line "Web address" "$WEB"
line "Google" "$(set_or_missing GOOGLE_CLIENT_ID)"
line "Emails" "$(set_or_missing MAIL_API_KEY)"
line "Backup" "$BACKUP"
line "Watcher" "$(set_or_missing BACKUP_PING_URL)"
line "Updates" "$TIMERS"
