#!/usr/bin/env bash
#
# Shows how quickly the assistant has answered, and what it has cost. It changes nothing, and nothing in it is private.
#
#   sudo /opt/beckon-staging/times.sh        the last 24 hours
#   sudo /opt/beckon-staging/times.sh 168    the last week

set -euo pipefail
cd "$(dirname "$0")"
hours=${1:-24}
[[ $hours =~ ^[0-9]{1,4}$ ]] || { echo "Say how many hours, such as 24."; exit 1; }
echo "MEASURED IN THE LAST $hours HOURS (you can paste this into the chat)"
docker compose exec --no-TTY beckon-staging node src/times.ts "$hours" < /dev/null
