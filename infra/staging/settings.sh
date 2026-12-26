# shellcheck shell=bash
# Reads and writes the settings in .env. The other scripts load this file.

IMAGE_NAME=${IMAGE_NAME:-ghcr.io/nanu1605/beckon-server}

# The value of a setting, or nothing.
get() { sed -nE "s/^$1='(.*)'$/\1/p" .env; }

# Writes a setting. Compose takes what stands between single quotes as it is.
put() {
  local left
  left=$(grep -v "^$1=" .env || true)
  : > .env.new
  chmod 600 .env.new # a folder can have rules of its own that count more than umask
  printf '%s\n' "$left" "$1='$2'" | sed '/^$/d' > .env.new
  mv .env.new .env
}

# Only one script at a time may change something. The others wait, or give up with --nonblock.
alone() {
  exec 9> .lock
  flock "$@" 9
}

# The exact image that "staging" means now, such as name@sha256:...
newest() {
  local exact
  docker pull --quiet "$IMAGE_NAME:staging" > /dev/null || return 1
  exact=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$IMAGE_NAME:staging" | grep "^$IMAGE_NAME@" | head -n 1)
  # Fetched under its own name, a version is still there for the way back when "staging" has moved on.
  [ -n "$exact" ] && docker pull --quiet "$exact" > /dev/null || return 1
  echo "$exact"
}

NETWORK=beckon-staging-web

# Puts the web server that is already there into Beckon's own network. One that was made anew has forgotten it.
join() {
  docker network inspect "$NETWORK" > /dev/null 2>&1 || docker network create --internal "$NETWORK" > /dev/null
  docker network inspect --format '{{range .Containers}}{{println .Name}}{{end}}' "$NETWORK" | grep -Fx "$1" > /dev/null || docker network connect "$NETWORK" "$1"
}
