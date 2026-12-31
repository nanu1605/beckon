#!/usr/bin/env bash
#
# Shows what the voice test of Phase 0 has left on this server, and what stays. It takes it away only if it is asked to.
#
#   sudo bash infra/remove-voice-lab.sh             only looks, and changes nothing
#   sudo bash infra/remove-voice-lab.sh --remove    saves the results on this server and then removes the lab, after a "yes"
#
# It finds the lab by the name that Docker has written on everything of it. It never touches anything else, and it names no
# other program. What it prints holds no key, so it can be pasted into the chat.

set -euo pipefail
export LC_ALL=C.UTF-8 GIT_OPTIONAL_LOCKS=0
PROJECT=beckon-voice-lab
OURS="label=com.docker.compose.project=$PROJECT"
REPOSITORY=github.com/nanu1605/beckon

title() { printf '\n%s\n' "$1"; }
line() { printf '  %-14s %s\n' "$1" "$2"; }
stop() { printf '\nStopped: %s\n' "$1" >&2; exit 1; }
in_mb() { awk '{ sum += $1 } END { if (sum < 1000000) print "less than 1 MB"; else printf "%d MB", sum / 1000000 + 0.5 }'; }

[ "$(id -u)" -eq 0 ] || stop 'please start it with "sudo".'
docker info > /dev/null 2>&1 || stop "Docker is not running."
MODE=${1:-}
case $MODE in "" | --remove) ;; *) stop "I know only --remove." ;; esac

# 1. What belongs to the lab.

mapfile -t PROGRAMS < <(docker ps --all --filter "$OURS" --format '{{.Names}}')
mapfile -t STORES < <(docker volume ls --filter "$OURS" --format '{{.Name}}')
mapfile -t NETWORKS < <(docker network ls --filter "$OURS" --format '{{.Name}}')
# Its own images: the newest, and the older ones that updates have left without a name. Those are known by the folder inside them.
images() {
  {
    docker image ls --no-trunc --format '{{.ID}}' "$PROJECT-lab"
    # One of somebody else can vanish while this looks.
    { docker image ls --no-trunc --quiet --filter dangling=true | xargs --no-run-if-empty docker image inspect --format '{{.Id}} {{.Config.WorkingDir}}' 2> /dev/null || true; } | sed -n 's| /app/voice-lab$||p'
  } | sort -u
}
mapfile -t IMAGES < <(images)
# And the program that gave it its address. The lab has fetched it by its number. If it also has a name, it is somebody else's too.
ADDRESS=cloudflare/cloudflared@sha256:1984c699f48667554b8249e4f4953bf3d217ec20a9f6974a3770fb79712087e4
if ! names=$(docker image inspect --format '{{range .RepoTags}}{{println .}}{{end}}' "$ADDRESS" 2> /dev/null) || grep -v @ <<< "$names" | grep . > /dev/null; then ADDRESS=""; fi
# What the lab was built from. Others may use it as well, so it stays.
BASE=node@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
docker image inspect "$BASE" > /dev/null 2>&1 || BASE=""

# The folder that it was started from, if that is a copy of our repository. It goes only if nothing else lies in it, and if that
# can be seen for sure.
FOLDER=$([ "${#PROGRAMS[@]}" -eq 0 ] || docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "${PROGRAMS[@]}" | grep '/voice-lab$' | head -n 1 || true)
FOLDER=${FOLDER%/voice-lab}
[ -n "$FOLDER" ] || FOLDER=$(getent passwd "${SUDO_USER:-root}" | cut -d : -f 6)/beckon
STRANGE=""
if [ -d "$FOLDER/.git" ] && [ ! -L "$FOLDER" ] && git -c safe.directory='*' -C "$FOLDER" remote get-url origin 2> /dev/null | grep -F "$REPOSITORY" > /dev/null; then
  if found=$(git -c safe.directory='*' -C "$FOLDER" status --porcelain --ignored --untracked-files=normal 2> /dev/null); then
    STRANGE=$(cut -c 4- <<< "$found" | grep -vE '^(voice-lab/(\.env|node_modules/|dist/))?$' || true)
  else
    STRANGE="unknown"
  fi
else
  FOLDER=""
fi

# What runs beside it. None of this may change.
others() {
  docker ps --no-trunc --format '{{.ID}} {{.Label "com.docker.compose.project"}}' | awk -v lab="$PROJECT" '$2 != lab { print $1 }' | sort
}
# A long measurement keeps its result only at its end.
measures() { [ "${#PROGRAMS[@]}" -gt 0 ] && docker top "$PROJECT-lab-1" 2> /dev/null | grep -F src/cli/main.ts > /dev/null; }
beckon() { docker inspect --format '{{.State.Health.Status}}' beckon-staging 2> /dev/null | grep . || echo "not here"; }

title "THE VOICE LAB ON THIS SERVER (this can go)"
if [ "$((${#PROGRAMS[@]} + ${#STORES[@]} + ${#NETWORKS[@]} + ${#IMAGES[@]}))" -eq 0 ] && [ -z "$ADDRESS$FOLDER" ]; then
  line "Nothing" "of it is left."
  exit 0
fi
for name in "${PROGRAMS[@]}"; do
  line "Program" "$name, $(docker inspect --format '{{.State.Status}}' "$name"), memory: $(docker stats --no-stream --format '{{.MemUsage}}' "$name")"
  [ "$name" != "$PROJECT-address-1" ] || line "" "This one gives the lab its address on the internet. It goes too."
done
for name in "${STORES[@]}"; do
  place=$(docker volume inspect --format '{{.Mountpoint}}' "$name")
  count() { find "$place" -path "$place/$1" -type f | wc -l; }
  line "Results" "$(du --summarize --block-size=1 "$place" | in_mb). Results: $(count 'runs/*.json'), recordings: $(count 'recordings/*.wav'), replies that were kept: $(count 'clips/*.wav'), ratings: $([ -f "$place/ratings.json" ] && echo "yes" || echo "none")"
  { find "$place/runs" -name '*.json' -printf '%f\n' 2> /dev/null || true; } | sort | sed 's/\.json$//; s/^/                 /' | tail -n 20
done
[ "${#IMAGES[@]}" -eq 0 ] || line "Its program" "${#IMAGES[@]} images for Docker, $(docker image inspect --format '{{.Size}}' "${IMAGES[@]}" | in_mb) at most"
[ -z "$ADDRESS" ] || line "" "and the one for its address, $(docker image inspect --format '{{.Size}}' "$ADDRESS" | in_mb)"
[ "${#NETWORKS[@]}" -eq 0 ] || line "Network" "${NETWORKS[*]}"
if [ -n "$FOLDER" ]; then
  line "Folder" "$FOLDER, $(du --summarize --block-size=1 "$FOLDER" | in_mb), with the settings and the keys of the lab"
  # Their names could tell of something else, so they are not printed.
  [ -z "$STRANGE" ] || line "" "It also holds something that is not from the lab. So the folder would stay, and only the file with the keys would go."
fi
if measures; then line "Just now" "the lab is measuring something. That has to finish first."; fi

title "WHAT STAYS"
line "Beckon" "its test server ($(beckon)), its database, its settings and its copies. They are in another place, /opt/beckon-staging"
line "All the rest" "$(others | wc -l) running containers without the lab's, the web server, Docker itself, and what Docker keeps for building other programs"
[ -z "$BASE" ] || line "Node.js" "the image that the lab was built from, $(docker image inspect --format '{{.Size}}' "$BASE" | in_mb), because something else may use it"

if [ "$MODE" != --remove ]; then
  printf '\nNothing was changed.\n'
  exit 0
fi

# 2. Only with a yes.

! measures || stop "the lab is measuring something. Please wait until that has finished, and start this again. Nothing was changed."
SAVED=/root/beckon-voice-lab-$(date -u +%Y%m%d-%H%M%S).tar.gz
printf '\n'
while :; do
  read -rp "Shall I save the results in $SAVED and then remove the lab? Type yes or no: " answer || answer=no
  case ${answer,,} in
    yes) break ;;
    no) stop "you did not say yes. Nothing was changed." ;;
  esac
done
before=$(others)

title "WORKING"
finished=""
trap '[ -n "$finished" ] || printf "\nIt is not finished yet. Please send me what stands here. You can start it again at any time.\n"' EXIT
[ "${#PROGRAMS[@]}" -eq 0 ] || docker stop "${PROGRAMS[@]}" > /dev/null
if [ "${#STORES[@]}" -gt 0 ]; then
  umask 077
  places=()
  for name in "${STORES[@]}"; do places+=("$(docker volume inspect --format '{{.Mountpoint}}' "$name")"); done
  # A copy that is not complete is none.
  if ! tar --create --gzip --file "$SAVED" --absolute-names "${places[@]}" 2> /dev/null ||
    [ "$(tar --list --gzip --absolute-names --file "$SAVED" | grep -vc '/$')" != "$(find "${places[@]}" -type f | wc -l)" ]; then
    rm -f -- "$SAVED"
    stop "the results could not be saved, so nothing was removed. The lab is only stopped."
  fi
  line "Saved" "$SAVED"
fi
# What Docker says when it refuses can name somebody else's program.
take() { "${@:2}" > /dev/null 2>&1 || line "" "Docker keeps $1, because something else uses it."; }
[ "${#PROGRAMS[@]}" -eq 0 ] || take "its program" docker rm "${PROGRAMS[@]}"
[ "${#STORES[@]}" -eq 0 ] || take "its store for the results" docker volume rm "${STORES[@]}"
[ "${#NETWORKS[@]}" -eq 0 ] || take "its network" docker network rm "${NETWORKS[@]}"
# Docker itself refuses to remove what somebody else uses. Each one that goes can uncover the one that it was made from.
[ -z "$ADDRESS" ] || take "the image for the address" docker image rm "$ADDRESS"
while [ "${#IMAGES[@]}" -gt 0 ]; do
  gone=""
  for image in "${IMAGES[@]}"; do if docker image rm "$image" > /dev/null 2>&1; then gone=yes; fi; done
  [ -n "$gone" ] || break
  mapfile -t IMAGES < <(images)
done
if [ -n "$FOLDER" ]; then
  rm -f -- "$FOLDER/voice-lab/.env"
  [ -n "$STRANGE" ] || rm -rf -- "$FOLDER"
fi

title "RESULT (you can paste this into the chat)"
left=$(docker ps --all --quiet --filter "$OURS"; docker volume ls --quiet --filter "$OURS"; docker network ls --quiet --filter "$OURS"; images)
line "Voice lab" "$([ -z "$left" ] && echo "removed" || echo "something of it is still there")"
[ -z "$FOLDER" ] || line "Its folder" "$([ -e "$FOLDER" ] && echo "still there, without its keys" || echo "removed, with its keys")"
[ "${#STORES[@]}" -eq 0 ] || line "Its results" "saved in $SAVED"
line "Beckon" "$(beckon)"
line "All the rest" "$([ "$(others)" = "$before" ] && echo "runs as before" || echo "is not the same as before. Please send me this")"
line "To do by hand" "delete the lab's two keys, both called \"beckon server\", at openrouter.ai/keys and aistudio.google.com/api-keys. Keep \"Beckon test server\": Beckon needs it"
finished=yes
