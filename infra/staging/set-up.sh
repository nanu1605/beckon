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
NAME=$(name_of short_name)
if [ -z "$HOST" ] || [ -z "$MAIL_HOST" ] || [ -z "$NAME" ]; then stop "the names of the product could not be read."; fi
for tool in docker openssl flock curl python3; do command -v "$tool" > /dev/null || stop "the program \"$tool\" is missing."; done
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

# What Caddy uses at this moment, and what its file says.
# By number, because with IPv6 the name "localhost" can lead past it.
in_use() { docker exec "$PROXY" wget -qO- http://127.0.0.1:2019/config/ 2> /dev/null; }
in_file() { docker exec "$PROXY" caddy adapt --config "$CONFIG" --adapter caddyfile 2> /dev/null; }

# Cloudflare speaks with the web server in encrypted form too. Mostly the other web sites already have a certificate for that,
# which is good for every name of the domain. Caddy then uses it for Beckon by itself.
covered() {
  local file
  while IFS= read -r file; do
    if docker exec "$PROXY" cat "$file" 2> /dev/null | openssl x509 -noout -checkhost "$HOST" 2> /dev/null | grep "does match" > /dev/null; then return; fi
  done < <(in_use | python3 -I -c 'import json, sys
tls = ((json.load(sys.stdin) or {}).get("apps") or {}).get("tls") or {}
for one in (tls.get("certificates") or {}).get("load_files") or []: print(one["certificate"])' 2> /dev/null)
  return 1
}

# Beckon's lines, and the whole file with them: in the place of former ones, or at the end.
MARK="# Beckon's test server. Added by infra/staging/set-up.sh in github.com/nanu1605/beckon"
own="" # without such a certificate, Caddy makes one for Beckon alone
covered || own=$'\ttls internal\n'
SITE="$MARK
$HOST {
$own	reverse_proxy beckon-staging:8080
}"
with_beckon() {
  MARK=$MARK SITE=$SITE awk '
    $0 == ENVIRON["MARK"] { if (!done) print ENVIRON["SITE"]; done = inside = 1; next }
    inside { if ($0 == "}") inside = 0; next }
    { print }
    END { if (inside) exit 1; if (!done) print "\n" ENVIRON["SITE"] }' "$CADDYFILE"
}
with_beckon > /dev/null || stop "somebody has changed Beckon's lines in $CADDYFILE, and I cannot tell any more where they end. Please send me this message."
connected() { [ "$(with_beckon)" = "$(cat "$CADDYFILE")" ] && in_use | grep -F "\"$HOST\"" > /dev/null; }
# A change means that Caddy reads its whole file again. For the other projects that must change nothing, so the file has to
# say exactly what is in use now. Both come through pipes, because they can hold secrets.
same() { python3 -I -c 'import json, sys; one, two = (json.load(open(path)) for path in sys.argv[1:]); sys.exit(one != two)' <(in_file) <(in_use) 2> /dev/null; }
connected || same || stop "\"$PROXY\" uses other settings than its file $CADDYFILE says, or does not tell. If it read the file again now, other web sites could go offline. So this has to be looked at first."

# Where the web address leads. Strangers do not get in on this machine, only Cloudflare does, so the way has to lead through it.
where() {
  local address
  address=$(getent ahostsv4 "$HOST" | awk '{ print $1; exit }' || true)
  if [ -z "$address" ]; then echo "does not exist yet"
  # Cloudflare itself answers here, whatever stands behind it.
  elif curl --silent --max-time 10 "https://$HOST/cdn-cgi/trace" | grep "^colo=" > /dev/null; then echo "leads to Cloudflare"
  elif hostname -I | tr ' ' '\n' | grep -Fx "$address" > /dev/null; then echo "leads straight to this machine, where nobody gets in. In Cloudflare, the cloud beside it has to be orange"
  else echo "leads somewhere else, and not to Cloudflare"; fi
}
line "Web address" "$HOST $(where)"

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

missing() {
  for name in GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET MAIL_API_KEY BACKUP_BUCKET BACKUP_ENDPOINT BACKUP_KEY_ID BACKUP_SECRET BACKUP_PING_URL OPENROUTER_API_KEY TOGETHER_API_KEY OWNER_EMAIL; do
    have "$name" || return 0
  done
  return 1
}
title "2. YOUR KEYS"
if [ "$ASK_AGAIN" = --ask-again ]; then echo "  Paste each one and press Enter. Where you press only Enter, the present one stays."
elif missing; then echo "  Paste each one and press Enter. If you do not have it yet, press only Enter, and start this again later."
else echo "  All of them are here already."; fi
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
ask BACKUP_PING_URL "Healthchecks.io, address of the check" '^https://hc-ping\.com/[A-Za-z0-9/_-]+$' "an address that starts with https://hc-ping.com/" hidden
ask OPENROUTER_API_KEY "OpenRouter, API key" '^sk-or-v1-[A-Za-z0-9]{32,}$' "a word that starts with sk-or-v1-" hidden
ask TOGETHER_API_KEY "Together AI, API key" '^[A-Za-z0-9_-]{32,}$' "a long word, which mostly starts with tgp_" hidden
ask OWNER_EMAIL "Your email address, for news about the voice" '^[^@]+@[^@]+\.[A-Za-z]{2,}$' "an address like name@example.com"
if [ -n "${NEW[BACKUP_ENDPOINT]:-}" ]; then
  endpoint=${NEW[BACKUP_ENDPOINT]#https://}
  NEW[BACKUP_ENDPOINT]=https://${endpoint%/}
fi
if [ -n "${NEW[MAIL_API_KEY]:-}" ]; then
  NEW[MAIL_PROVIDER]=resend
  NEW[MAIL_FROM]="$NAME <login@$MAIL_HOST>"
fi

# 3. The plan.

title "3. WHAT WILL CHANGE"
already=""
if [ -f "$FOLDER/.env" ]; then
  already=yes
  echo "  - Beckon is already here. Its settings and its programs are brought up to date, and its database stays as it is."
else
  echo "  - The folder $FOLDER with the settings. Only root can read them."
  echo "  - Two containers: Beckon's server and its database, with at most 3 processor cores and 1.2 GB of memory together. For the nightly copy there is a third one for a moment, with 1 core and 1 GB."
  echo "  - A network of their own, \"$NETWORK\". Your web server \"$PROXY\" joins it, and nobody else. Its other networks stay as they are."
fi
if connected; then
  echo "  - Your web server already knows Beckon and stays as it is."
else
  if grep -Fx "$MARK" "$CADDYFILE" > /dev/null; then echo "  - These lines in $CADDYFILE, in the place of Beckon's former ones. \"$PROXY\" reads the file again while it keeps running. Open live connections of your other projects, such as chats, are cut once and connect again:"
  else echo "  - These lines at the end of $CADDYFILE. A copy of the old file goes to $FOLDER, and \"$PROXY\" reads the new one while it keeps running. Open live connections of your other projects, such as chats, are cut once and connect again:"; fi
  printf '%s\n' "$SITE" | sed 's/^/        /'
fi
[ -n "$already" ] || echo "  - Two timers: one fetches the newest tested version every three minutes, and one copies the database every night."
echo "  Nothing else is changed, and none of your other programs is stopped."

echo
while :; do
  read -rp "Shall I do this? Type yes or no: " answer || answer=no
  case ${answer,,} in
    yes) break ;;
    no) stop "you did not say yes." ;;
  esac
done

# 4. The work.

WORKING="4. WORKING (this can take some minutes)"
title "$WORKING"
finished=""
at_the_end() {
  [ -n "$finished" ] || printf '\nIt is not finished yet. You can start it again at any time. Please send me what stands below "4. WORKING", but never a line with AGE-SECRET-KEY.\n'
}
trap at_the_end EXIT
mkdir -p "$FOLDER"
chmod 700 "$FOLDER"
cd "$FOLDER"
alone --exclusive --nonblock || {
  line "" "Something else is at work here: an update, a copy, or this script in another window. Waiting for it ..."
  alone --exclusive
}
install -m 644 "$HERE"/{compose.yml,settings.sh} .
install -m 755 "$HERE"/{update.sh,backup.sh,restore.sh,times.sh} .
[ -f .env ] || (umask 077 && : > .env)
[ -n "$(get DATABASE_PASSWORD)" ] || put DATABASE_PASSWORD "$(openssl rand -hex 24)"
[ -n "$(get TOKEN_KEY)" ] || put TOKEN_KEY "$(openssl rand -base64 32)"
for name in "${!NEW[@]}"; do put "$name" "${NEW[$name]}"; done
put PROXY "$PROXY"
join "$PROXY"
if [ -z "$(get IMAGE)" ]; then
  line "" "Fetching Beckon's server ..."
  image=$(newest || true)
  [ -n "$image" ] || { echo "Beckon's server could not be fetched. Check the internet connection of this machine, and start this again."; exit 1; }
  put IMAGE "$image"
fi

if [ -n "$(get BACKUP_BUCKET)" ] && [ -z "$(get BACKUP_PUBLIC_KEY)" ]; then
  keys=$(docker compose run --rm --no-TTY beckon-staging-backup node src/backup/main.ts new-key < /dev/null 2> .said) ||
    { echo "The key for the backups could not be made:"; tail -n 3 .said; exit 1; }
  rm -f .said
  cat << END

  ----------------------------------------------------------------------------
  This is the only key that opens the backups. This machine does not keep it.
  Save it now in your password manager, and never paste it into a chat. If you
  have saved one before, this one takes its place:

  $(printf '%s\n' "$keys" | sed -n 2p)

  ----------------------------------------------------------------------------
END
  answer=""
  until [ "${answer,,}" = saved ]; do
    # After half an hour without an answer, nobody is there any more, and another window may be waiting.
    read -t 1800 -rp "  Type saved when it is there: " answer || { printf '\nThis key is not in use. The next time, you will get another one.\n'; exit 1; }
  done
  put BACKUP_PUBLIC_KEY "$(printf '%s\n' "$keys" | sed -n 1p)"
  unset keys
  clear 2> /dev/null || true
  title "$WORKING"
fi

line "" "Starting it, with its database ..."
docker compose up --detach --wait --wait-timeout 180 2>&1 | grep -iE "error|unhealthy|failed" || true
if [ "$(docker compose ps --format '{{.Health}}' beckon-staging)" != healthy ]; then
  echo "The server does not start. Its last words:"
  docker compose logs --no-log-prefix --tail 15 beckon-staging
  # As long as no timer looks for newer versions, the next start of this script has to fetch one.
  [ -e /etc/systemd/system/beckon-staging-update.timer ] || put IMAGE ""
  exit 1
fi
line "" "Beckon's server and its database are running."

if ! connected; then
  # The oldest copy is the one without Beckon, and it stays.
  before=Caddyfile.before-beckon
  if grep -Fx "$MARK" "$CADDYFILE" > /dev/null; then before=Caddyfile.before; fi
  install -m 600 "$CADDYFILE" "$before"
  (umask 077 && with_beckon > Caddyfile.new)
  # Not even a lost connection may stop this half-way.
  trap '' HUP INT TERM
  # The file is written in place. A new file with the same name would not be seen inside the container.
  if told=$({ cat Caddyfile.new > "$CADDYFILE" &&
    docker exec "$PROXY" caddy validate --config "$CONFIG" --adapter caddyfile &&
    docker exec "$PROXY" caddy reload --config "$CONFIG" --adapter caddyfile; } 2>&1); then
    line "" "Your web server now passes Beckon's address on. Its old settings are in $FOLDER/$before."
  else
    cat "$before" > "$CADDYFILE"
    echo "Your web server did not accept the new lines, so its old settings are back and in use as before. The reason:"
    grep -iE "error" <<< "$told" | tail -n 1 || echo "it gave none"
    exit 1
  fi
  trap - HUP INT TERM
  rm -f Caddyfile.new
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
  line "" "Making a copy of the database ..."
  exec 9>&- # backup.sh wants to be alone too
  if BACKUP=$(./backup.sh 2>&1); then BACKUP="a copy is in the storage"; else BACKUP="did not work: $(printf '%s' "$BACKUP" | tail -n 1)"; fi
else
  BACKUP="missing. Start this again when you have the storage"
fi

# Whether those that the keys belong to know them.
line "" "Checking your keys ..."
CHECKED=$(docker compose exec --no-TTY beckon-staging node src/check-keys.ts < /dev/null 2> /dev/null || true)
checked() { sed -n "s/^$1 //p" <<< "$CHECKED" | grep . || echo "could not be checked"; }

# What the address answers from outside. From 520 on, the numbers are Cloudflare's own. It can add a second one that says more.
answer() {
  local said code
  said=$(curl --silent --max-time 30 --user-agent "$NAME/set-up" --write-out '\n%{http_code} %header{cf-mitigated}' "https://$HOST/health" || true)
  code="${said##*$'\n'} $(sed -nE 's/^error code: ([0-9]+).*/\1/p' <<< "$said")"
  code=$(xargs --max-args 1 <<< "$code" | uniq | xargs)
  case $code in
    200) if grep -F '"build"' <<< "$said" > /dev/null; then echo works; else echo "another web site answers there"; fi ;;
    521* | 522* | 523*) echo "Cloudflare does not get through to this machine ($code)" ;;
    525* | 526*) echo "Cloudflare does not accept the certificate of your web server ($code)" ;;
    530*) echo "Cloudflare does not know the way to this machine ($code)" ;;
    403*) echo "Cloudflare turns programs away ($code)" ;;
    000*) echo "there is no answer" ;;
    *) echo "it answers with the error $code" ;;
  esac
}
# What helps to find the reason: what the web server answers from inside, whose certificate it shows, how many rules of the
# firewall let only certain addresses in, and where the visitors of the other web sites come from.
details() {
  local inside issuer rules peers
  inside=$(curl --noproxy '*' --silent --insecure --max-time 5 --resolve "$HOST:443:127.0.0.1" --output /dev/null --write-out '%{http_code}' "https://$HOST/health" || true)
  issuer=$(timeout 5 openssl s_client -connect 127.0.0.1:443 -servername "$HOST" < /dev/null 2> /dev/null | openssl x509 -noout -issuer -nameopt multiline 2> /dev/null | sed -nE 's/^ *(organization|common)Name *= //p' | head -n 1 || true)
  rules=$( (nft list ruleset 2> /dev/null || iptables-save 2> /dev/null) | grep -E "(dport|dstport|proto-dst).*443" | grep -cE "saddr|match-set|-s " || true)
  peers=$(docker exec "$PROXY" netstat -tn 2> /dev/null | awk '$4 ~ /:443$/ { if ($5 ~ /^(::ffff:)?(10|127|192\.168|172\.(1[6-9]|2[0-9]|3[01]))\./) near++; else far++ } END { printf "%d from outside and %d from this machine", far, near }' || true)
  echo "inside $inside, certificate of ${issuer:-nobody}, $rules rules for port 443, visitors: $peers"
}
line "" "Looking whether the web address answers ..."
WEB=$(where)
if [ "$WEB" = "leads to Cloudflare" ]; then
  end=$((SECONDS + ${PATIENCE:-30})) # a new address can take a moment
  WEB=$(answer)
  while [ "$WEB" != works ] && [ "$SECONDS" -lt "$end" ]; do sleep 3; WEB=$(answer); done
else
  WEB="$HOST $WEB"
fi

title "RESULT (you can paste this into the chat)"
line "Server" "runs, version $(docker compose exec --no-TTY beckon-staging printenv BECKON_BUILD)"
if [ "$WEB" = works ]; then line "Web address" "works, through Cloudflare"
else
  line "Web address" "does not work yet: $WEB"
  line "Details" "$(details)"
fi
line "Google" "$(checked google)"
line "Emails" "$(checked mail)"
line "Voice" "$(checked openrouter)"
line "Reserve voice" "$(checked together)"
line "Backup" "$BACKUP"
line "Watcher" "$([ -n "$(get BACKUP_PING_URL)" ] && echo "set" || echo "missing")"
line "Updates" "$TIMERS"
line "To do by hand" "if you have not done it yet: the check from outside, which has to ask https://$HOST/health, and the two rules that delete old copies (steps 7 and 4 of docs/guide-phase-1.md)"
finished=yes
