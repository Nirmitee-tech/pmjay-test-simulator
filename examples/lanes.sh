#!/bin/bash
# Run several simulator instances side by side, one per HIMS test copy, so parallel test runs never share
# cases. Lane N listens on BASE_PORT+N, keeps its data in data/lanes/wN and sends callbacks to HIMS_HOST on
# port HIMS_BASE_PORT+N.
#
#   examples/lanes.sh start | stop | restart | status | env     (LANES="1 3" to act on some lanes only)
#
# Every setting a lane starts with is written out below, so a restart always gives the same lanes. Values that
# belong to one machine (your HIMS certificate, your participant code, your policy file) are read from
# lanes.local.env at the repository root, which git ignores. Copy examples/lanes.local.env.example to start one.
# A setting given on the command line wins over the file (LANES=2 examples/lanes.sh restart).
#
# stop kills only the process that LISTENS on each lane port, so a client connection is never killed.
# "env" prints the settings each lane would start with, without starting anything.
cd "$(dirname "$0")/.." || exit 2
ENV_FILE="${LANES_ENV:-$PWD/lanes.local.env}"
if [ -f "$ENV_FILE" ]; then
  # keep what the caller set on the command line: the file only fills what is unset
  while IFS= read -r line; do
    case "$line" in ''|\#*) continue;; esac
    key="${line%%=*}"
    [ -n "${!key+x}" ] && continue
    eval "export $line"
  done < "$ENV_FILE"
else
  echo "note: $ENV_FILE not found; lanes start with the simulator's defaults (see examples/lanes.local.env.example)" >&2
fi

LANES="${LANES:-1 2}"
BASE_PORT="${BASE_PORT:-9300}"            # lane N listens on BASE_PORT+N
HIMS_HOST="${HIMS_HOST:-localhost}"       # where the HIMS copies run
HIMS_BASE_PORT="${HIMS_BASE_PORT:-8081}"  # lane N calls back to HIMS_BASE_PORT+N
LANES_DATA_DIR="${LANES_DATA_DIR:-$PWD/data/lanes}"  # lane N keeps its cases in LANES_DATA_DIR/wN

# The settings every lane shares. Empty means the simulator's own default (src/server/config.js).
SHARED_VARS="PMJAY_HOST PMJAY_HIMS_CERT PMJAY_POLICIES PMJAY_PLAN_ANSWER PMJAY_POLICY_MEMBERS PMJAY_POLICY_HOLDERS PMJAY_PARTICIPANT_NAMES
  PMJAY_PAYER_CODE PMJAY_PAYER_NAME PMJAY_DUMMY_PAYER_CODE PMJAY_PROVIDER_PARTICIPANT_CODE PMJAY_PROVIDER_REGISTRY_ID
  PMJAY_PROVIDER_ID PMJAY_PROVIDER_NAME PMJAY_DECISION_DELAY_MS PMJAY_STATUS_DELAY_MS PMJAY_DELAY_MS
  PMJAY_CALLBACK_TIMEOUT_MS PMJAY_CLIENT_ID PMJAY_CLIENT_SECRET PMJAY_LOG_FILE PMJAY_PROTOCOL PMJAY_TIMING
  PMJAY_UNDELIVERED_MS"

lane_port() { echo $((BASE_PORT + $1)); }
lane_pid() { lsof -nP -iTCP:"$(lane_port "$1")" -sTCP:LISTEN -t 2>/dev/null | head -1; }

# the env assignments for lane N, one per line, values unquoted (used with env, so spaces are safe)
lane_env() {
  local n=$1 v
  echo "PMJAY_PORT=$(lane_port "$n")"
  echo "PMJAY_DATA_DIR=$LANES_DATA_DIR/w$n"
  echo "PMJAY_CALLBACK_BASE=http://$HIMS_HOST:$((HIMS_BASE_PORT + n))"
  for v in $SHARED_VARS; do [ -n "${!v:-}" ] && echo "$v=${!v}"; done
  return 0
}

check_files() {
  local v
  for v in PMJAY_HIMS_CERT PMJAY_POLICIES PMJAY_PLAN_ANSWER; do
    if [ -n "${!v:-}" ] && [ ! -f "${!v}" ]; then echo "$v points at a missing file: ${!v}"; return 1; fi
  done
}

start() {
  local n=$1 port dir
  port=$(lane_port "$n"); dir="$LANES_DATA_DIR/w$n"
  if [ -n "$(lane_pid "$n")" ]; then echo "w$n: already listening on $port (restart to apply settings)"; return 0; fi
  check_files || return 1
  mkdir -p "$dir"
  # Share the main instance's payer key pair, so every lane answers with a certificate the HIMS already knows.
  for f in payer-1518.key payer-1518.crt; do [ -f "$dir/$f" ] || { [ -f "data/$f" ] && cp -p "data/$f" "$dir/$f"; }; done
  local args=() line
  while IFS= read -r line; do args+=("$line"); done < <(lane_env "$n")
  # env -i: nothing from the calling shell leaks in, so the lane runs on exactly the settings listed
  nohup env -i PATH="$PATH" HOME="$HOME" "${args[@]}" node src/server/index.js > "$dir/server.out" 2>&1 &
  for i in $(seq 1 30); do
    sleep 0.3
    if curl -s -o /dev/null "http://localhost:$port/mock/health"; then echo "w$n: listening on $port"; return 0; fi
  done
  echo "w$n: failed to start:"; tail -5 "$dir/server.out"; return 1
}

stop() {
  local n=$1 pid
  pid=$(lane_pid "$n")
  if [ -z "$pid" ]; then echo "w$n: not running"; return 0; fi
  kill "$pid"
  for i in $(seq 1 20); do [ -z "$(lane_pid "$n")" ] && break; sleep 0.2; done
  [ -z "$(lane_pid "$n")" ] && echo "w$n: stopped" || { echo "w$n: pid $pid still listening"; return 1; }
}

restart() { stop "$1" && start "$1"; }

status() {
  local n=$1 port pid
  port=$(lane_port "$n"); pid=$(lane_pid "$n")
  if [ -z "$pid" ]; then echo "w$n: port $port down"; return 1; fi
  echo "w$n: port $port pid $pid health: $(curl -s -m 3 "http://localhost:$port/mock/health" | head -c 200)"
}

show_env() { echo "w$1:"; lane_env "$1" | sed -E 's/^(PMJAY_CLIENT_SECRET=).*/\1(set)/; s/^/  /'; }

case "${1:-}" in
  start|stop|restart|status) rc=0; for n in $LANES; do "$1" "$n" || rc=1; done; exit $rc ;;
  env) for n in $LANES; do show_env "$n"; done ;;
  *) echo "usage: $0 start|stop|restart|status|env"; exit 2 ;;
esac
