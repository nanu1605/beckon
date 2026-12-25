#!/usr/bin/env bash
#
# Looks at this server and says what is on it, before Beckon puts anything there (spec 12.12).
# It only reads: it installs nothing, starts nothing, stops nothing and changes no setting.
#
#   bash look-and-report.sh          shows what an ordinary user may see
#   sudo bash look-and-report.sh     shows everything
#
# The report is meant to be pasted into a chat, so it holds program names, never command lines,
# and nothing that looks like a web address, a network address or a key.

set -u
export LC_ALL=C
PATH=$PATH:/usr/sbin:/sbin

LAB_PORT=8787
UNSEEN=""

title() { printf '\n%s\n' "$1"; }
line() { printf '  %-13s %s\n' "$1" "$2"; }
have() { command -v "$1" >/dev/null 2>&1; }
running() { pgrep -x "$1" >/dev/null 2>&1; }
unseen() { UNSEEN="$UNSEEN  - $1"$'\n'; }
as_root() { [ "$(id -u)" -eq 0 ]; }

# The last safety net. Each part below already leaves these out; a name chosen by someone else,
# such as a container called after its website, could still carry one.
hide() {
  tr -cd '[:print:]\n' | sed -E \
    -e 's/([0-9]{1,3}\.){3}[0-9]{1,3}(\/[0-9]+)?/(address)/g' \
    -e 's/([0-9A-Fa-f]{0,4}:){2,}[0-9A-Fa-f]{0,4}(\/[0-9]+)?/(address)/g' \
    -e 's/([A-Za-z0-9_-]+\.)+[A-Za-z]{2,}/(name)/g' \
    -e 's/[A-Za-z0-9_+=/-]{32,}/(hidden)/g'
}

busy_percent() {
  { head -n 1 /proc/stat; sleep 2; head -n 1 /proc/stat; } | awk '
    { idle = $5 + $6; all = 0; for (i = 2; i <= 9; i++) all += $i }
    NR == 1 { idle0 = idle; all0 = all }
    NR == 2 && all > all0 { printf "%d", 100 * (1 - (idle - idle0) / (all - all0)) }'
}

system_part() {
  title "SYSTEM"
  line "System" "$(sed -nE 's/^PRETTY_NAME="?([^"]*)"?$/\1/p' /etc/os-release)"
  line "Kernel" "$(uname -r), $(uname -m)"
  line "Running for" "$(uptime -p 2>/dev/null | sed 's/^up //')"
  if [ -e /var/run/reboot-required ]; then line "Restart" "an update is waiting for one"; fi
  line "Processor" "$(nproc) cores, $(busy_percent)% busy just now,$(sed -nE 's/^model name\s*: / /p' /proc/cpuinfo | head -n 1)"
  line "Memory" "$(awk '
    /^MemTotal:/ { total = $2 } /^MemAvailable:/ { free = $2 } /^SwapTotal:/ { swap = $2 } /^SwapFree:/ { left = $2 }
    END { gb = 1048576; printf "%.1f GB, %.1f GB of it free. Swap: %.1f GB, %.1f GB used", total / gb, free / gb, swap / gb, (swap - left) / gb }
  ' /proc/meminfo)"
  df -h --output=size,avail,pcent,target -x tmpfs -x devtmpfs -x overlay -x squashfs -x efivarfs 2>/dev/null |
    awk 'NR > 1 { printf "  %-13s %s, %s free, %s used, at %s\n", "Disk", $1, $2, $3, $4 }'
}

programs_part() {
  title "BIGGEST PROGRAMS (memory in all)"
  ps -eo rss=,comm= 2>/dev/null |
    awk '{ size = $1; $1 = ""; sub(/^ /, ""); sum[$0] += size } END { for (n in sum) printf "%d\t%s\n", sum[n] / 1024, n }' |
    sort -rn | head -n 10 | awk -F '\t' '$1 >= 20 { printf "  %6d MB  %s\n", $1, $2 }'
}

# One line for each container: name, image, status and ports, with a tab between them.
containers() { docker ps --format '{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}' 2>/dev/null; }

DOCKER="not installed"
CONTAINERS=""
# Fills DOCKER with "ready" or with what is missing, and CONTAINERS with the running ones.
docker_part() {
  title "DOCKER"
  if ! have docker; then
    line "Docker" "not installed"
    return
  fi
  line "Docker" "$(docker --version | sed -E 's/^[^0-9]*([0-9][0-9.]*).*/\1/')"
  local compose
  compose=$(docker compose version --short 2>/dev/null)
  line "Compose" "${compose:-not installed}"
  if [ -z "$compose" ]; then DOCKER="Compose is missing"; else DOCKER="ready"; fi
  # Asking a sleeping Docker anything can wake it up, and that would be a change.
  if ! running dockerd; then
    line "State" "installed, but not running"
    DOCKER="installed, but not running"
    return
  fi
  if ! docker info >/dev/null 2>&1; then
    line "Containers" "could not be seen"
    DOCKER="$DOCKER, but this user needs \"sudo\" for it"
    unseen "the containers, because this user may not use Docker"
    return
  fi
  CONTAINERS=$(containers)
  if [ -z "$CONTAINERS" ]; then
    line "Containers" "none running"
    return
  fi
  line "Containers" "$(printf '%s\n' "$CONTAINERS" | wc -l) running (name, image, state)"
  # Only the last part of the image name: the first can be a private web address.
  printf '%s\n' "$CONTAINERS" | awk -F '\t' '
    { sub(/@.*/, "", $2); sub(/.*\//, "", $2); printf "    %-28s %-28s %s\n", $1, $2, $3 }'
}

# One line for each open port: number, protocol, who can reach it and the program, with tabs.
ports() {
  # Ports that Docker hands to a container belong to that container, not to "docker-proxy".
  { printf '%s\n' "$CONTAINERS" | sed 's/^/C\t/'; ss -H -lntup 2>/dev/null; } | awk -F '\t' '
    function reach(addr) {
      if (addr ~ /^(127\.|\[::1\]|\[::ffff:127\.)/) return "this server only"
      return addr ~ /^(0\.0\.0\.0|\*|\[::\]|::)$/ ? "every address" : "one address"
    }
    function port_of(text) { sub(/.*:/, "", text); return text }
    function host_of(text) { sub(/:[^:]*$/, "", text); sub(/%.*/, "", text); return text }
    $1 == "C" {
      n = split($5, part, ", ")
      for (i = 1; i <= n; i++) if (split(part[i], side, "->") == 2) {
        proto = side[2]; sub(/.*\//, "", proto)
        key = port_of(side[1]) "/" proto
        owner[key] = "container " $2
        print port_of(side[1]) "\t" proto "\t" reach(host_of(side[1])) "\t" owner[key]
      }
      next
    }
    {
      split($0, f, " +")
      key = port_of(f[5]) "/" f[1]
      who = match($0, /users:\(\("[^"]+/) ? substr($0, RSTART + 9, RLENGTH - 9) : "not shown"
      if (key in owner) who = owner[key]
      print port_of(f[5]) "\t" f[1] "\t" reach(host_of(f[5])) "\t" who
    }' | sort -t $'\t' -k1,1n -k2,2 -k3,3 -u
}

PORTS=""
# What holds this port, "free", or "could not be seen".
owner_of() {
  if [ -z "$PORTS" ]; then echo "could not be seen"; return; fi
  printf '%s\n' "$PORTS" | awk -F '\t' -v p="$1" '
    $1 == p && $2 == "tcp" { print "used by " ($4 == "not shown" ? "a program that is not shown" : $4); found = 1; exit }
    END { if (!found) print "free" }'
}

ports_part() {
  title "OPEN PORTS (who can reach it, program)"
  if have ss; then PORTS=$(ports); fi
  if [ -z "$PORTS" ]; then
    line "Ports" "could not be seen"
    return
  fi
  printf '%s\n' "$PORTS" | awk -F '\t' 'NF == 4 { printf "  %-13s %-18s %s\n", $1 " " $2, $3, $4 }'
  if printf '%s\n' "$PORTS" | grep -q 'not shown$'; then unseen "which program owns the ports marked \"not shown\""; fi
}

proxy_part() {
  title "REVERSE PROXY (the program that answers for websites)"
  local name found="" port
  for name in nginx caddy traefik haproxy apache2 httpd envoy litespeed lshttpd openlitespeed cloudflared; do
    if running "$name"; then
      found="$found, $name (running)"
    elif have "$name"; then
      found="$found, $name (installed, not running)"
    fi
  done
  line "Found" "$(if [ -n "$found" ]; then echo "${found#, }"; else echo "none"; fi)"
  for port in 80 443; do line "Port $port" "$(owner_of "$port")"; done
}

firewall_part() {
  title "FIREWALL"
  if ! have ufw; then
    line "ufw" "not installed"
  elif as_root; then
    ufw status 2>/dev/null | awk 'NR == 1 { sub(/^Status: /, ""); printf "  %-13s %s\n", "ufw", $0; next } NF && !/^(To|--)/ { print "    " $0 }' | sed 's/ *#.*//'
  else
    line "ufw" "$(if grep -qsi '^ENABLED=yes' /etc/ufw/ufw.conf; then echo "switched on"; else echo "switched off, or not readable"; fi)"
    unseen "the rules of the firewall"
  fi
  if running firewalld; then line "firewalld" "running"; fi
  # Listing rules loads the kernel's firewall module when it is not there yet, so look first.
  if as_root && have nft && grep -qs '^nf_tables ' /proc/modules; then
    line "Otherwise" "incoming traffic that no rule mentions: $(nft list ruleset 2>/dev/null | sed -nE 's/.*hook input .*policy ([a-z]+);.*/\1/p' | sort -u | tr '\n' ' ')"
  fi
  line "Note" "the hosting company may have a firewall of its own, which cannot be seen from here"
}

tunnel_state() {
  local rules
  if as_root && rules=$(sshd -T 2>/dev/null); then
    if printf '%s\n' "$rules" | grep -qE '^(allowtcpforwarding (no|remote)|disableforwarding yes)$'; then echo "forbidden by the ssh settings"; else echo "allowed"; fi
  elif cat /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf 2>/dev/null | grep -qiE '^\s*(AllowTcpForwarding\s+(no|remote)|DisableForwarding\s+yes)'; then
    echo "forbidden by the ssh settings"
  else
    echo "not forbidden in the settings this user may read"
  fi
}

lab_part() {
  title "FOR THE VOICE TEST"
  line "Docker" "$DOCKER"
  line "Port $LAB_PORT" "$(owner_of "$LAB_PORT")"
  line "Memory" "$(awk '/^MemAvailable:/ { print ($2 >= 1048576 ? "enough" : "less than 1 GB free") }' /proc/meminfo)"
  local room=/var/lib/docker
  [ -d "$room" ] || room=/
  line "Disk" "$(df -k --output=avail "$room" 2>/dev/null | awk 'NR == 2 { print ($1 >= 3145728 ? "enough" : "less than 3 GB free") }')"
  line "SSH tunnel" "$(tunnel_state)"
}

report() {
  echo "BECKON: A LOOK AT THIS SERVER"
  echo "$(date '+%-d %B %Y, %H:%M %Z'). Nothing on the server was changed."
  system_part
  programs_part
  docker_part
  ports_part
  proxy_part
  firewall_part
  lab_part
  if [ -n "$UNSEEN" ]; then
    title "COULD NOT BE SEEN"
    printf '%s' "$UNSEEN"
    echo "  Run it again with \"sudo\" in front to see this too."
  fi
  printf '\n%s\n' "End of the report. Read it once before you paste it: a name in it may be private."
}

report | hide
