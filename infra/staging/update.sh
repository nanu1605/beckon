#!/usr/bin/env bash
#
# Fetches the server that GitHub has built and tested last, and goes back to the one before if the new one does not work.
# A timer runs it every few minutes. It changes nothing but Beckon's own program: the settings, the limits and these scripts
# change only when the owner runs set-up.sh.
#
#   update.sh           looks for a new version
#   update.sh --back    goes back to the version before, and stays there until there is a newer one

set -euo pipefail
cd "$(dirname "$0")"
. ./settings.sh
# The timer comes back anyway, and the owner wants to see something happen.
if [ "${1:-}" = "--back" ]; then alone --exclusive; else alone --exclusive --nonblock || exit 0; fi

start() { docker compose up --detach --wait --wait-timeout 120 beckon-staging > /dev/null 2>&1; }

join "$(get PROXY)" || echo "The web server \"$(get PROXY)\" cannot be reached. Start set-up.sh again."

now=$(get IMAGE)
if [ "${1:-}" = "--back" ]; then
  new=$(get PREVIOUS_IMAGE)
  [ -n "$new" ] || { echo "There is no version before this one."; exit 1; }
  put REFUSED_IMAGE "$now"
else
  new=$(newest) || { echo "The newest version could not be fetched. The next try is in a few minutes."; new=$now; }
  # Nothing new. Still, the present version has to run, also if something was cut off the last time. Then the first try only
  # starts it, because Compose does not wait for a container that has never run before.
  if [ "$new" = "$now" ] || [ "$new" = "$(get REFUSED_IMAGE)" ]; then start || start || echo "The server does not start."; exit 0; fi
fi

put IMAGE "$new"
if start; then
  put PREVIOUS_IMAGE "$now"
  echo "Now running ${new##*:}, before that ${now##*:}."
  # Older ones are not needed any more. Only Beckon's own images are looked at.
  docker image ls --all --digests --format '{{.Repository}}@{{.Digest}}' "$IMAGE_NAME" | sort -u |
    grep -vxF -e "$new" -e "$now" -e "$IMAGE_NAME@<none>" | xargs --no-run-if-empty docker image rm > /dev/null 2>&1 || true
else
  put REFUSED_IMAGE "$new"
  put IMAGE "$now"
  start || { echo "Neither ${new##*:} nor ${now##*:} starts."; exit 1; }
  echo "${new##*:} does not start, so ${now##*:} runs again."
  exit 1
fi
