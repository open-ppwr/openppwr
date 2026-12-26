#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# rehearse-upgrade.sh --from 1.0.0|1.3.0|1.4.0 --new-image IMAGE [--work DIR] [--keep]
#
# The rehearsal of the upgrade to 2.0.0 (SPEC_2.0.0 section 7.1, points 1-8), run on real, published releases:
#
#   1. a disposable Compose stack is created from the release the data starts in (ghcr.io/open-ppwr/openppwr:<from>, the compose
#      file of that release), and ACME data is produced by that release's own HTTP API (rehearse-seed.mjs);
#   2. every older release is raised to 1.4.0 by its own path (the 1.4.0 compose file, the 1.4.0 image, migrate, restart);
#   3. at 1.4.0 the coverage rows that no journey produces are added (rehearse-topup.mjs) and the reference state is captured:
#      a fingerprint of every row of every table (rehearse-fingerprint.mjs), a logical dump, the dossier archives;
#   4. the installer's own `upgrade` function (scripts/installer/openppwr-installer, sourced as a library) raises the stack to
#      the new image: its check, its environment back-fill, its compose-file refresh. Only the parts that need a Linux host
#      are replaced (see HONEST LIMITS);
#   5. rehearse-verify.mjs compares the state before and after (points 1-6), the negative controls (point 7) run with a
#      mutated copy, and the dump taken before the upgrade is restored into 1.4.0 (point 8).
#
# The stack is private to the run: network, volumes and containers carry the prefix oppwr-reh-<epoch>-<rand> and the label
# oppwr-reh=<same>. Ports are published on 127.0.0.1 only. Cleanup removes objects of this run alone, on every exit path; no
# prune, no foreign container (ws-lab-*, att-demo-*) is touched. One stack at a time.
#
# HONEST LIMITS (also printed in the report):
#   * `upgrade` is run from the installer file itself, but `backup` and the rollback `restore` are replaced by equivalents that
#     work without the host's Docker volume mountpoint (Docker Desktop keeps volumes inside a VM): pg_dump --format=custom and a
#     tar of the evidence volume taken through containers. The encryption of the backup is therefore not exercised.
#   * the PATH copy of the installer (/usr/local/bin) is not written, ClamAV and the worker are not started (memory); scan
#     verdicts are written the way the worker writes them, by SQL as the owner.
#   * the host is Docker Desktop on Windows; `df` on the Docker data directory cannot be read from here (see report).
set -uo pipefail
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
win() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
REPO_W=$(win "$REPO"); HERE_W=$(win "$HERE")

OLD_RESTORE_CONTROL=0; FROM=""; NEW_IMAGE=""; WORK=""; KEEP=0; NEGATIVE=1; SRC_REV=""; MUTATE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --from) FROM=$2; shift 2;; --new-image) NEW_IMAGE=$2; shift 2;; --work) WORK=$2; shift 2;;
    --keep) KEEP=1; shift;; --old-restore-control) OLD_RESTORE_CONTROL=1; shift;; --src-rev) SRC_REV=$2; shift 2;; --mutate) MUTATE=$2; shift 2;; --no-negative-controls) NEGATIVE=0; shift;;
    *) echo "unknown argument $1" >&2; exit 64;;
  esac
done
case "$FROM" in 1.0.0|1.3.0|1.4.0) ;; *) echo 'usage: rehearse-upgrade.sh --from 1.0.0|1.3.0|1.4.0 --new-image IMAGE [--work DIR] [--keep]' >&2; exit 64;; esac
[ -n "$NEW_IMAGE" ] || { echo '--new-image is required (the image of the release under rehearsal, built from a commit)' >&2; exit 64; }
docker image inspect "$NEW_IMAGE" >/dev/null 2>&1 || { echo "image $NEW_IMAGE is not present locally" >&2; exit 2; }

# The commit whose compose file belongs to each published release (the compose file is what `upgrade` swaps in).
ref_of() { case "$1" in 1.0.0) echo v1.0.0;; 1.3.0) echo 8d2b89c;; 1.4.0) echo 58cd6cf;; esac; }
image_of() { echo "ghcr.io/open-ppwr/openppwr:$1"; }

RUN="oppwr-reh-$(date +%s)-$RANDOM"
[ -n "$WORK" ] || WORK="${TMPDIR:-/tmp}/$RUN"
mkdir -p "$WORK"; WORK=$(win "$(cd "$WORK" && pwd)")
LOG="$WORK/steps.log"; : > "$LOG"
step() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | tee -a "$LOG"; }
rnd() { node -e "process.stdout.write(require('crypto').randomBytes(24).toString('hex'))"; }

ROOT="$WORK/root"            # the installation root the installer works on
ENVF="$ROOT/secrets/openppwr.env"
STATE="$ROOT/state"
ART="$WORK/artifacts"        # what the origin release produced: dossier archives, seed manifest, fingerprints
mkdir -p "$ROOT/secrets" "$ROOT/state" "$ROOT/backups" "$ART"

# ---- cleanup: this run's objects only ---------------------------------------------------------------------------------------
CLEANED=0
cleanup() {
  [ "$CLEANED" = 1 ] && return; CLEANED=1
  if [ "$KEEP" = 1 ]; then step "CLEANUP skipped (--keep); run=$RUN"; return; fi
  step "CLEANUP start run=$RUN"
  local c n v
  for c in $(docker ps -aq --filter "label=com.docker.compose.project=$RUN") $(docker ps -aq --filter "label=oppwr-reh=$RUN"); do docker rm -f -v "$c" >/dev/null 2>&1; done
  for n in $(docker network ls -q --filter "label=com.docker.compose.project=$RUN"); do docker network rm "$n" >/dev/null 2>&1; done
  for v in $(docker volume ls -q --filter "label=com.docker.compose.project=$RUN") $(docker volume ls -q --filter "label=oppwr-reh=$RUN"); do docker volume rm -f "$v" >/dev/null 2>&1; done
  step "CLEANUP done containers_left=$(docker ps -a --format '{{.Names}}' | grep -c "^$RUN") networks_left=$(docker network ls --format '{{.Name}}' | grep -c "^$RUN") volumes_left=$(docker volume ls --format '{{.Name}}' | grep -c "^$RUN")"
}
trap cleanup EXIT
trap 'step "SIGNAL received"; exit 130' INT TERM

# ---- the installer, sourced as a library ----------------------------------------------------------------------------------------
# `inst_in <source dir> <function> [args]` runs one function of the installer of that release (a `git archive` of its commit) with the
# root of this run. A fresh subshell each time: the installer sets `set -eu` and defines its own `fail`, which must not leak here.
# The ONLY functions replaced after sourcing (each one is something this rehearsal does not check; the report lists them): need_root (the
# host here is not Linux root), install (the PATH copy and the chmod/chown of the files are skipped; compose-file copies are done),
# tls_sidecars (no sidecars: the overlay only swaps the log driver), verify (web health only), compose (the services `clamav` and `worker`
# are left out of `up`, memory; the `assessor` is left out for a release that has none). `backup`, `restore`, `rollback`, `upgrade`,
# `upgrade-check`, `backup-key` and every other function are the installer's own, encryption included.
inst_in() {
  local srcdir=$1; shift
  ( OPENPPWR_INSTALLER_LIB=1 OPENPPWR_INSTALL_ROOT="$ROOT"; export OPENPPWR_INSTALLER_LIB OPENPPWR_INSTALL_ROOT
    # git-bash rewrites /CN=... as a Windows path, and openssl (a Windows binary) needs the other arguments rewritten the other way round: a shim for this host only
    openssl() { ( unset MSYS_NO_PATHCONV; MSYS2_ARG_CONV_EXCL="/CN=" command openssl "$@" ); }
    . "$srcdir/scripts/installer/openppwr-installer"; SOURCE_ROOT="$srcdir"
    need_root() { :; }
    install() {
      local d=0 a=() x
      for x in "$@"; do case "$x" in -d) d=1;; -m|-*|0[0-7][0-7][0-7]) ;; *) a+=("$x");; esac; done
      if [ "$d" = 1 ]; then mkdir -p "${a[@]}"; return 0; fi
      case "${a[1]}" in /usr/*) return 0;; esac
      cp "${a[0]}" "${a[1]}"; case "${a[1]}" in */docker-compose.yml) write_overlay;; esac
    }
    tls_sidecars() { return 0; }   # the overlay of this rehearsal only swaps the log driver; there are no sidecars
    verify() { if curl --fail --silent --max-time 10 "http://127.0.0.1:$(sed -n 's/^OPENPPWR_WEB_PORT=//p' "$ENV_FILE")/health" >/dev/null; then printf 'VERIFY_PASS (rehearsal: web health only)\n'; else return 71; fi; }
    compose() {
      local args=() a
      local named=0 kept=0 verb=''
      for a in "$@"; do
        case "$a" in up|stop|run|exec) [ -z "$verb" ] && verb=$a;; esac
        case "$a" in
          clamav|worker) named=$((named+1));;
          assessor) named=$((named+1)); grep -q "^  assessor:" "$COMPOSE_FILE" && { args+=("$a"); kept=$((kept+1)); };;
          verifier) named=$((named+1)); grep -q "^  verifier:" "$COMPOSE_FILE" && { args+=("$a"); kept=$((kept+1)); };;
          *) args+=("$a");;
        esac
      done
      # A command that named only services this rehearsal leaves out must do nothing: with no service named, `up` would start every one of them.
      [ "$verb" = up ] && [ "$named" -gt 0 ] && ! printf '%s\n' "${args[@]}" | grep -qx 'postgres\|migrate\|api\|web\|assessor\|verifier' && return 0
      if [ -f "${TLS_OVERLAY:-$ROOT/docker-compose.internal-tls.yml}" ]; then docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" -f "${TLS_OVERLAY:-$ROOT/docker-compose.internal-tls.yml}" "${args[@]}"
      else docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "${args[@]}"; fi
    }
    "$@" )
}
SRC_CUR=''   # the release tree the installer functions are taken from; set per step
dc() { inst_in "$SRC_CUR" compose "$@"; }
PGIMG=''

plain_dump() { dc exec -T postgres pg_dump -U openppwr_migrator -d openppwr --format=plain > "$1"; sha256sum "$1" | cut -d' ' -f1; }

# ---- stack -------------------------------------------------------------------------------------------------------------------------
write_env() {   # write_env <image> <version>: the environment file a deployment of that release would hold
  local image=$1 version=$2 port
  port=$((31000 + RANDOM % 2000))
  {
    printf 'OPENPPWR_COMPOSE_PROJECT=%s\nOPENPPWR_IMAGE=%s\nOPENPPWR_BIND_ADDRESS=127.0.0.1\nOPENPPWR_WEB_PORT=%s\n' "$RUN" "$image" "$port"
    printf 'OPENPPWR_DB_PASSWORD=%s\nOPENPPWR_RUNTIME_DATABASE_PASSWORD=%s\nOPENPPWR_BOOTSTRAP_TOKEN=%s\n' "$(rnd)" "$(rnd)" "$(rnd)"
    printf 'OPENPPWR_WORKER_TOKEN=UNCONFIGURED\nOPENPPWR_WORKER_DATABASE_PASSWORD=%s\nOPENPPWR_ROTATION_DATABASE_PASSWORD=%s\n' "$(rnd)" "$(rnd)"
    case "$version" in 1.0.0) ;; *) printf 'OPENPPWR_SUPPLIER_ACCESS_DATABASE_PASSWORD=%s\n' "$(rnd)";; esac
    printf 'OPENPPWR_DEMO_LOGIN=true\nOPENPPWR_AUTH_DATABASE_PASSWORD=%s\nOPENPPWR_MAINTENANCE_DATABASE_PASSWORD=%s\n' "$(rnd)" "$(rnd)"
    printf 'OPENPPWR_DEMO_PASSWORD=%s\nOPENPPWR_DEMO_EMAIL_DOMAIN=dummymail.example\n' "$(rnd)"
    printf 'OPENPPWR_WEB_PUBLIC_READINESS=true\n'   # this rehearsal waits for /health/ready through the web port
  } > "$ENVF"
  chmod 0600 "$ENVF"
}
envval() { sed -n "s/^$1=//p" "$ENVF" | head -1; }
write_overlay() {   # the overlay names only the services the compose file in use defines (the assessor and the verifier exist from 2.0.0 on; the verifier is a database client like the assessor and has the same journald problem on Docker Desktop)
  { echo 'services:'; for s in $(sed -n 's/^  \([a-z-]*\):$/\1/p' "$ROOT/docker-compose.yml" | sed -n '/^\(postgres\|clamav\|migrate\|api\|worker\|assessor\|verifier\|web\)$/p'); do printf '  %s:\n    logging: {driver: json-file, options: {max-size: 5m, max-file: "2"}}\n' "$s"; done; } > "$ROOT/docker-compose.internal-tls.yml"
}
install_compose() {   # install_compose <version>: the compose file of that release, journald replaced (no journald on this host)
  git -C "$REPO_W" show "$(ref_of "$1"):deploy/community/docker-compose.yml" > "$ROOT/docker-compose.yml" || return 1
  # The overlay name is the one the installer already reads for its TLS overlay; here it only swaps the log driver.
  write_overlay
}
wait_ready() {
  local port i; port=$(envval OPENPPWR_WEB_PORT)
  for i in $(seq 1 90); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/health/ready" 2>/dev/null)" = 200 ] && return 0
    [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/health" 2>/dev/null)" = 200 ] && [ "$i" -gt 20 ] && return 0
    sleep 2
  done
  return 1
}
# tool <image> <name> <script> [args...]: a one-off container on the stack's networks, the image's own node, scripts/release mounted
# read-only, the artifact directory writable. Credentials reach it through its environment only and are never printed.
tool() {
  local image=$1 name=$2 script=$3; shift 3
  docker rm -f "$RUN-$name" >/dev/null 2>&1
  docker create --name "$RUN-$name" --label "oppwr-reh=$RUN" --read-only --tmpfs /tmp:rw,noexec,nosuid,size=64m --cap-drop ALL \
    --security-opt no-new-privileges:true --memory 1g --pids-limit 256 --network "${RUN}-data" --workdir /app \
    -v "$ART:/art" -v "$HERE_W:/app/_reh:ro" -v "$REPO_W/docs/api:/app/_reh_api:ro" -v "$REPO_W/docs/examples:/app/_reh_ex:ro" -v "${RUN}-evidence:/var/lib/openppwr" \
    -e REH_FROM_VERSION="$FROM" -e REH_BASE_URL=http://web:8080 -e REH_API_URL=http://api:3000 -e REH_DEMO_DOMAIN="$(envval OPENPPWR_DEMO_EMAIL_DOMAIN)" \
    -e REH_BOOTSTRAP_TOKEN="$(envval OPENPPWR_BOOTSTRAP_TOKEN)" -e REH_DEMO_PASSWORD="$(envval OPENPPWR_DEMO_PASSWORD)" \
    -e REH_OWNER_URL="postgres://openppwr_migrator:$(envval OPENPPWR_DB_PASSWORD)@postgres/openppwr" \
    -e REH_RUNTIME_URL="postgres://openppwr_app:$(envval OPENPPWR_RUNTIME_DATABASE_PASSWORD)@postgres/openppwr" \
    -e REH_WORKER_URL="postgres://openppwr_worker:$(envval OPENPPWR_WORKER_DATABASE_PASSWORD)@postgres/openppwr" \
    -e OPENPPWR_EVIDENCE_STORAGE_ROOT=/var/lib/openppwr/evidence "${TOOL_EXTRA[@]}" \
    --entrypoint /nodejs/bin/node "$image" "/app/_reh/$script" "$@" >/dev/null || return 99
  docker network connect "${RUN}-app" "$RUN-$name" >/dev/null 2>&1 || true
  docker start -a "$RUN-$name"; local rc=$?
  docker rm -f -v "$RUN-$name" >/dev/null 2>&1
  return $rc
}
TOOL_EXTRA=()

# ---- the rehearsal -----------------------------------------------------------------------------------------------------------------
source "$HERE/rehearse-upgrade.steps.sh"
main
