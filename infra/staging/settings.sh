# shellcheck shell=bash
# Reads and writes the settings in .env. The other scripts load this file.

IMAGE_NAME=${IMAGE_NAME:-ghcr.io/nanu1605/beckon-server}

# The value of a setting, or nothing.
get() { sed -nE "s/^$1='(.*)'$/\1/p" .env; }

# Writes a setting. Compose takes what stands between single quotes as it is.
put() {
  local left
  left=$(grep -v "^$1=" .env || true)
  (umask 077 && printf '%s\n' "$left" "$1='$2'" | sed '/^$/d' > .env.new)
  mv .env.new .env
}

# Only one script at a time may change something. The others wait, or give up with --nonblock.
alone() {
  exec 9> .lock
  flock "$@" 9
}

# The exact image that "staging" means now, such as name@sha256:...
newest() {
  docker pull --quiet "$IMAGE_NAME:staging" > /dev/null || return 1
  docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$IMAGE_NAME:staging" | grep "^$IMAGE_NAME@" | head -n 1
}
