#!/usr/bin/env bash
# Safely upgrade a T3 Code headless server that runs as a systemd user service.
#
# Usage:
#   t3-update-fork [TAG | latest]
#   t3-update-fork --dir /path/to/extracted-t3-release-dir
#   t3-update-fork --foreground [TAG | --dir DIR]   (run synchronously; SSH only)
#
# Options:
#   --urgent          Restart without waiting for active native subagents.
#   --force-restart   Restart even when no server files changed.
#
# - One updater runs at a time. Requests made meanwhile coalesce to the newest.
# - The new binary is staged and verified before the running server is touched.
# - The restart waits for native subagents, up to T3_UPDATE_WAIT_CAP_SECS.
# - A release that changes no server files is installed without a restart; the
#   running server keeps serving its own bundled web client until it restarts.
# - A failed health check rolls back to the previous release, and drops the records
#   of fork database migrations the failed release added so the old one can start.
# - The default detached mode survives the restart of the service that called it.
set -euo pipefail

BASE="${T3_SERVER_BASE:-$HOME/.local/share/t3-server}"
RELEASES="$BASE/releases"
CURRENT="$BASE/current"
BIN_LINK="${T3_BIN_LINK:-$HOME/.local/bin/t3}"
STATE_DIR="${T3_UPDATE_STATE_DIR:-$HOME/.local/state}"
STATE_DB="${T3_STATE_DB:-$HOME/.t3/userdata/statev2.sqlite}"
HEALTH_URL="${T3_HEALTH_URL:-http://127.0.0.1:3773/}"
HEALTH_TIMEOUT_SECS="${T3_UPDATE_HEALTH_TIMEOUT_SECS:-180}"
WAIT_CAP_SECS="${T3_UPDATE_WAIT_CAP_SECS:-7200}"
POLL_SECS="${T3_UPDATE_POLL_SECS:-15}"
REPO="Daniel-McGeeMarin/t3code"
SERVICE="t3-server.service"
KEEP_RELEASES=4

LOG="$STATE_DIR/t3-update-fork.log"
MAIN_LOCK="$STATE_DIR/t3-update-fork.lock"
QUEUE_LOCK="$STATE_DIR/t3-update-fork.queue.lock"
PENDING="$STATE_DIR/t3-update-fork.pending"
# Present from the symlink swap until a healthy restart, so an updater killed in
# between cannot make the next one believe the installed release is running.
RESTART_OWED="$STATE_DIR/t3-update-fork.restart-owed"
# The last healthy release and its database migration heads. It lives as long as
# RESTART_OWED, so an updater killed in between leaves the next one a rollback point.
PRE_MIGRATION="$STATE_DIR/t3-update-fork.pre-migration"

# These match FIRST_V2_MIGRATION_ID and FIRST_FORK_ID in the server's Migrations.ts.
FIRST_V2_MIGRATION=55
FIRST_FORK_MIGRATION=10001

# Everything the server bundles. Unlisted packages count as server code, so a new
# package can cause a needless restart but never a missed one.
SERVER_PATHS='^(apps/server/|packages/|native/|patches/|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|scripts/build-cli-archive\.ts$)'
CLIENT_ONLY_PATHS='^packages/(client-runtime|terminal-ghostty)/'

# Settings the detached worker needs, because systemd-run does not inherit them.
WORKER_ENV=(
  PATH T3_SERVER_BASE T3_BIN_LINK T3_UPDATE_STATE_DIR T3_STATE_DB T3_HEALTH_URL
  T3_UPDATE_HEALTH_TIMEOUT_SECS T3_UPDATE_WAIT_CAP_SECS T3_UPDATE_POLL_SECS
  T3_UPDATE_CHANGED_FILES_CMD T3_UPDATE_SUBAGENT_COUNT_CMD
)

# The active request and its staged release.
MODE="" ARG="" URGENT=0 FORCE_RESTART=0
STAGE_DIR="" STAGE_SRC="" STAGE_VERSION="" NEW_REF=""
STAGING_TMP="" PREV_REL="" WAIT_STARTED=""
PRE_FORK_MIGRATION_MAX="" PRE_UPSTREAM_MIGRATION_MAX=""
# The request most recently popped from the queue.
P_MODE="" P_ARG="" P_URGENT=0 P_FORCE_RESTART=0

log() {
  local line
  line="[$(date -Is)] $*"
  printf '%s\n' "$line" >> "$LOG" || true
  printf '%s\n' "$line" 2>/dev/null || true
}

die() {
  echo "Error: $*" >&2
  exit 1
}

# --- Request queue -----------------------------------------------------------
# The queue lock covers "enqueue and try the main lock" and "find the queue empty
# and release the main lock". Without that pairing a request written just before
# an updater exits would have nobody left to run it.

with_queue_lock() {
  {
    flock 8
    "$@"
  } 8>> "$QUEUE_LOCK"
}

read_pending() {
  P_MODE="" P_ARG="" P_URGENT=0 P_FORCE_RESTART=0
  [[ -s "$PENDING" ]] || return 1
  local key value
  while IFS='=' read -r key value; do
    case "$key" in
      mode) P_MODE="$value" ;;
      arg) P_ARG="$value" ;;
      urgent) [[ "$value" == 1 ]] && P_URGENT=1 ;;
      force_restart) [[ "$value" == 1 ]] && P_FORCE_RESTART=1 ;;
    esac
  done < "$PENDING"
  [[ -n "$P_MODE" && -n "$P_ARG" ]]
}

pop_pending_locked() {
  local found=0
  read_pending || found=1
  rm -f "$PENDING"
  return "$found"
}

drop_snapshot() {
  case "$1" in
    "$RELEASES"/.queued-*/pkg) rm -rf "${1%/pkg}" ;;
  esac
}

try_main_lock() {
  exec 9>> "$MAIN_LOCK"
  flock -n 9 && return 0
  exec 9>&-
  return 1
}

release_main_lock() {
  flock -u 9
  exec 9>&-
}

enqueue_locked() {
  local mode="$1" arg="$2" urgent="$3" force="$4" keep_lock="$5"
  if read_pending; then
    # Only the target is replaced: whoever asked for these is still owed them.
    (( P_URGENT == 1 )) && urgent=1
    (( P_FORCE_RESTART == 1 )) && force=1
    drop_snapshot "$P_ARG"
  fi
  printf 'mode=%s\narg=%s\nurgent=%s\nforce_restart=%s\n' \
    "$mode" "$arg" "$urgent" "$force" > "$PENDING.tmp" || return 2
  mv -f "$PENDING.tmp" "$PENDING" || return 2
  try_main_lock || return 1
  (( keep_lock == 1 )) || release_main_lock
}

pop_or_release_locked() {
  pop_pending_locked && return 0
  release_main_lock
  return 1
}

# --- Staging -----------------------------------------------------------------

resolve_tag() {
  if [[ "$1" != latest ]]; then
    printf '%s\n' "$1"
  elif command -v gh > /dev/null; then
    timeout 30 gh release view --repo "$REPO" --json tagName -q .tagName 2>/dev/null
  else
    return 1
  fi
}

service_active() { systemctl --user is-active --quiet "$SERVICE"; }

installed_release() {
  [[ -L "$CURRENT" ]] || return 0
  basename "$(readlink -f "$CURRENT" 2>/dev/null || true)"
}

# Reinstalling a version adds an epoch suffix to its directory name.
installed_ref() { installed_release | sed -E 's/-[0-9]{10}$//'; }

already_current() {
  local mode="$1" ref="$2"
  [[ "$mode" == tag && -n "$ref" && "$ref" == "$(installed_ref)" ]] || return 1
  [[ ! -e "$RESTART_OWED" ]] && service_active
}

fetch_release() {
  local mode="$1" arg="$2" ref="$3" url bin
  if [[ "$mode" == dir ]]; then
    mv "$arg" "$STAGING_TMP/pkg" || return 1
    drop_snapshot "$arg"
    FETCHED="$STAGING_TMP/pkg"
    return 0
  fi
  if [[ -n "$ref" ]]; then
    url="https://github.com/$REPO/releases/download/$ref/t3-linux-x64.tar.gz"
  else
    url="https://github.com/$REPO/releases/latest/download/t3-linux-x64.tar.gz"
  fi
  log "Downloading $url"
  curl -fsSL --connect-timeout 30 --speed-limit 1024 --speed-time 60 \
    -o "$STAGING_TMP/t3.tar.gz" "$url" || return 1
  mkdir "$STAGING_TMP/extracted" || return 1
  tar -xzf "$STAGING_TMP/t3.tar.gz" -C "$STAGING_TMP/extracted" || return 1
  bin="$(find "$STAGING_TMP/extracted" -maxdepth 2 -type f -name t3 -print -quit)"
  [[ -n "$bin" ]] || { log "ERROR: t3 binary not found in tarball"; return 1; }
  FETCHED="$(dirname "$bin")"
}

# Replaces the staged release only on success, so a bad newer request cannot
# discard a good one that is waiting to be applied.
stage_request() {
  local mode="$1" arg="$2" ref="" version="" src="" FETCHED=""
  if [[ "$mode" == tag ]]; then
    ref="$(resolve_tag "$arg")" || ref=""
  fi
  if (( FORCE_RESTART == 1 )) || ! already_current "$mode" "$ref"; then
    STAGING_TMP="$(mktemp -d "$RELEASES/.stage-XXXXXX")" || return 1
    if ! fetch_release "$mode" "$arg" "$ref" \
      || ! chmod +x "$FETCHED/t3" \
      || ! version="$("$FETCHED/t3" --version)"; then
      log "ERROR: could not stage $arg"
      rm -rf "$STAGING_TMP"
      drop_snapshot "$arg"
      return 1
    fi
    src="$FETCHED"
    version="${version%%$'\n'*}"
    version="$(printf '%s' "${version##* }" | tr -cd 'A-Za-z0-9._-')"
    [[ "$version" =~ [A-Za-z0-9] ]] || version="release-$(date +%s)"
  fi
  [[ -z "$STAGE_DIR" ]] || rm -rf "$STAGE_DIR"
  MODE="$mode" ARG="$arg" NEW_REF="${ref:-$version}"
  STAGE_DIR="$STAGING_TMP" STAGE_SRC="$src" STAGE_VERSION="$version"
  STAGING_TMP=""
}

# --- Restart decision --------------------------------------------------------

changed_files() {
  local prev="$1" new="$2" tag='^v[0-9A-Za-z._-]+$'
  if [[ -n "${T3_UPDATE_CHANGED_FILES_CMD:-}" ]]; then
    PREV_REF="$prev" NEW_REF="$new" bash -c "$T3_UPDATE_CHANGED_FILES_CMD"
    return
  fi
  [[ "$MODE" == tag && "$prev" =~ $tag && "$new" =~ $tag ]] || return 1
  command -v gh > /dev/null || return 1
  # GitHub lists at most 300 files, and a comparison that is not a fast-forward
  # omits what the installed side had, so neither can prove the server unchanged.
  timeout 60 gh api "repos/$REPO/compare/$prev...$new" --jq '
    if .status == "ahead" and (.files | length) < 300
    then .files[] | .filename, (.previous_filename // empty)
    else error("comparison is incomplete") end' 2>/dev/null
}

restart_needed() {
  local prev files
  prev="$(installed_ref)"
  if (( FORCE_RESTART == 1 )); then
    log "Restart forced for $NEW_REF"
  elif [[ -e "$RESTART_OWED" ]]; then
    log "An earlier update did not finish its restart; restarting"
  elif ! service_active; then
    log "$SERVICE is not running; starting it on $NEW_REF"
  elif ! files="$(changed_files "$prev" "$NEW_REF")" || [[ -z "$files" ]]; then
    log "Could not list changes from ${prev:-none} to $NEW_REF; assuming server files changed"
  elif grep -vE "$CLIENT_ONLY_PATHS" <<< "$files" | grep -E "$SERVER_PATHS" > /dev/null; then
    log "Server files changed between $prev and $NEW_REF"
  else
    log "Zero server files changed between $prev and $NEW_REF; skipping restart of $SERVICE"
    return 1
  fi
}

# --- Waiting for native subagents --------------------------------------------

state_query() {
  sqlite3 -readonly -batch -init /dev/null -cmd '.timeout 2000' "$STATE_DB" "$1" 2>/dev/null
}

# Prints why the state database cannot be read, or fails when nothing prevents it.
state_db_problem() {
  if ! command -v sqlite3 > /dev/null; then
    echo "sqlite3 is not installed"
  elif [[ ! -f "$STATE_DB" ]]; then
    echo "$STATE_DB does not exist"
  else
    return 1
  fi
}

# Prints the number of active native subagents, or fails when it cannot tell.
active_subagent_count() {
  local count columns sql="SELECT 0" fence=""
  if [[ -n "${T3_UPDATE_SUBAGENT_COUNT_CMD:-}" ]]; then
    count="$(bash -c "$T3_UPDATE_SUBAGENT_COUNT_CMD")" || return 1
  else
    ! state_db_problem > /dev/null || return 1
    columns=" $(state_query "SELECT group_concat(m.name || '.' || c.name, ' ')
      FROM sqlite_master m, pragma_table_info(m.name) c
      WHERE m.type = 'table' AND m.name IN ('orchestration_v2_projection_subagents',
        'orchestration_v2_projection_provider_threads', 'server_boot_generations')") " || return 1
    if [[ "$columns" == *" orchestration_v2_projection_subagents."* ]]; then
      sql+=" + (SELECT COUNT(*) FROM orchestration_v2_projection_subagents s
        WHERE s.status IN ('pending', 'running', 'waiting')
          AND json_extract(s.payload_json, '\$.origin') = 'provider_native'
          AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_threads t
            WHERE t.thread_id = s.thread_id AND t.deleted_at IS NOT NULL))"
    fi
    if [[ "$columns" == *" orchestration_v2_projection_provider_threads."* ]]; then
      if [[ "$columns" == *" server_boot_generations.generation "* \
        && "$columns" == *" orchestration_v2_projection_provider_threads.boot_generation "* ]]; then
        # Background tasks die with their server process; unstamped ones count as active.
        fence="AND (p.boot_generation IS NULL
          OR p.boot_generation = (SELECT MAX(generation) FROM server_boot_generations))"
      fi
      # The CASE matches the partial index that keeps this off a full table scan.
      sql+=" + (SELECT COUNT(*) FROM orchestration_v2_projection_provider_threads p,
          json_each(p.payload_json, '\$.pendingBackgroundTasks') j
        WHERE CASE WHEN json_valid(p.payload_json)
            THEN json_array_length(p.payload_json, '\$.pendingBackgroundTasks') > 0
            ELSE 0 END
          AND json_extract(j.value, '\$.kind') = 'subagent' $fence
          AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_threads t
            WHERE t.thread_id = p.thread_id AND t.deleted_at IS NOT NULL))"
    fi
    # Neither table means this is not the running server's database.
    [[ "$sql" != "SELECT 0" ]] || return 1
    count="$(state_query "$sql")" || return 1
  fi
  [[ "$count" =~ ^[0-9]+$ ]] || return 1
  printf '%s\n' "$((10#$count))"
}

# Succeeds when a newer target replaced the staged one.
absorb_pending() {
  local force_before="$FORCE_RESTART"
  [[ -s "$PENDING" ]] && with_queue_lock pop_pending_locked || return 1
  (( P_FORCE_RESTART == 1 )) && FORCE_RESTART=1
  if [[ "$P_MODE" == tag && "$MODE" == tag ]] \
    && [[ "$(resolve_tag "$P_ARG" || true)" == "$NEW_REF" ]]; then
    (( P_URGENT == 1 )) && URGENT=1
    return 1
  fi
  log "Newer request $P_ARG replaces waiting target $NEW_REF"
  if stage_request "$P_MODE" "$P_ARG"; then
    (( P_URGENT == 1 )) && URGENT=1
    return 0
  fi
  FORCE_RESTART="$force_before"
  log "Keeping $NEW_REF as the update target"
  return 1
}

# Returns 0 when the restart may go ahead, 1 when a newer target was staged.
wait_for_subagents() {
  local count last="" elapsed nap problem
  while :; do
    absorb_pending && return 1
    if (( URGENT == 1 )); then
      log "Urgent update; not waiting for native subagents"
      return 0
    fi
    service_active || return 0
    # Holding when the count is unknown is safe: the cap still bounds the wait.
    count="$(active_subagent_count)" || count="an unknown number of"
    [[ "$count" == 0 ]] && return 0
    # Kept across coalesced targets so frequent releases cannot extend the cap.
    [[ -n "$WAIT_STARTED" ]] || WAIT_STARTED="$SECONDS"
    elapsed=$((SECONDS - WAIT_STARTED))
    if (( elapsed >= WAIT_CAP_SECS )); then
      log "Wait cap (${WAIT_CAP_SECS}s) reached with $count active native subagent(s); proceeding with restart"
      return 0
    fi
    if [[ "$count" != "$last" ]]; then
      if [[ "$count" == an* && -z "${T3_UPDATE_SUBAGENT_COUNT_CMD:-}" ]]; then
        problem="$(state_db_problem)" || problem="could not query $STATE_DB"
        log "Cannot count native subagents: $problem"
      fi
      log "Waiting for $count active native subagent(s) before restarting onto $NEW_REF"
      last="$count"
    fi
    nap=$((WAIT_CAP_SECS - elapsed))
    (( nap > POLL_SECS )) && nap="$POLL_SECS"
    while (( nap-- > 0 )) && [[ ! -s "$PENDING" ]]; do sleep 1; done
  done
}

# --- Applying ----------------------------------------------------------------

point_current_at() {
  ln -sfn "releases/$1" "$BASE/current.next" && mv -Tf "$BASE/current.next" "$CURRENT"
}

# Chooses the release a failed update returns to and records the migrations it knows.
record_rollback_point() {
  local key value prev="" fork="" upstream="" number='^[0-9]+$'
  if [[ -e "$RESTART_OWED" && -s "$PRE_MIGRATION" ]]; then
    while IFS='=' read -r key value; do
      case "$key" in
        prev_release) prev="$value" ;;
        fork_max) fork="$value" ;;
        upstream_max) upstream="$value" ;;
      esac
    done < "$PRE_MIGRATION"
    # The installed release never passed its health check and may already have migrated.
    if [[ -n "$prev" && -x "$RELEASES/$prev/t3" ]]; then
      log "An earlier update did not finish; $prev remains the rollback target"
      PREV_REL="$prev"
      [[ "$fork" =~ $number && "$upstream" =~ $number ]] || fork="" upstream=""
      PRE_FORK_MIGRATION_MAX="$fork" PRE_UPSTREAM_MIGRATION_MAX="$upstream"
      return 0
    fi
  fi

  PREV_REL="$(installed_release)" fork="" upstream=""
  if state_db_problem > /dev/null \
    || ! fork="$(state_query "SELECT COALESCE(MAX(migration_id), $((FIRST_FORK_MIGRATION - 1)))
      FROM effect_sql_migrations WHERE migration_id >= $FIRST_FORK_MIGRATION")" \
    || ! upstream="$(state_query "SELECT COALESCE(MAX(migration_id), 0) FROM effect_sql_migrations
      WHERE migration_id >= $FIRST_V2_MIGRATION AND migration_id < $FIRST_FORK_MIGRATION")" \
    || [[ ! "$fork" =~ $number || ! "$upstream" =~ $number ]]; then
    log "WARNING: could not read migration history; a rollback cannot revert new migrations"
    fork="" upstream=""
  fi
  PRE_FORK_MIGRATION_MAX="$fork" PRE_UPSTREAM_MIGRATION_MAX="$upstream"
  printf 'prev_release=%s\nfork_max=%s\nupstream_max=%s\n' "$PREV_REL" "$fork" "$upstream" \
    > "$PRE_MIGRATION.tmp" && mv -f "$PRE_MIGRATION.tmp" "$PRE_MIGRATION"
}

clear_rollback_point() { rm -f "$RESTART_OWED" "$PRE_MIGRATION"; }

state_write() {
  sqlite3 -batch -init /dev/null -cmd '.timeout 5000' "$STATE_DB" "$1" 2>> "$LOG"
}

# Fork migrations explicitly verified to be strictly additive and safe to replay after receipt
# removal. Unverified fork migrations (such as 10008) are never auto-reverted.
REPLAY_SAFE_FORK_MIGRATIONS="10009"

# The server refuses a database whose history lists a migration it does not know. Only verified
# replay-safe fork migrations may have their receipts dropped here. Requires a stopped service.
revert_fork_migrations() {
  local names="SELECT group_concat(migration_id || '_' || name, ', ') FROM effect_sql_migrations"
  local new_fork new_upstream unsafe_fork
  local added="migration_id >= $FIRST_FORK_MIGRATION AND migration_id > $PRE_FORK_MIGRATION_MAX"
  [[ -n "$PRE_FORK_MIGRATION_MAX" ]] || return 0
  ! state_db_problem > /dev/null || return 0
  if ! new_upstream="$(state_write "$names WHERE migration_id >= $FIRST_V2_MIGRATION
      AND migration_id < $FIRST_FORK_MIGRATION AND migration_id > $PRE_UPSTREAM_MIGRATION_MAX")" \
    || ! new_fork="$(state_write "$names WHERE $added")" \
    || ! unsafe_fork="$(state_write "$names WHERE $added AND migration_id NOT IN ($REPLAY_SAFE_FORK_MIGRATIONS)")"; then
    log "ROLLBACK WARNING: could not read migration history from $STATE_DB"
  elif [[ -n "$new_upstream" ]]; then
    log "ROLLBACK WARNING: new upstream migration(s) committed (> $PRE_UPSTREAM_MIGRATION_MAX); cannot auto-revert upstream migration history: $new_upstream"
  elif [[ -n "$unsafe_fork" ]]; then
    log "ROLLBACK WARNING: new fork migration(s) are not verified replay-safe; refusing auto-revert: $unsafe_fork"
  elif [[ -z "$new_fork" ]]; then
    return 0
  elif state_write "DELETE FROM effect_sql_migrations WHERE $added AND migration_id IN ($REPLAY_SAFE_FORK_MIGRATIONS)"; then
    log "Reverted fork migration record(s): $new_fork"
  else
    log "ROLLBACK WARNING: could not revert fork migration record(s): $new_fork"
  fi
}

install_staged() {
  TARGET_NAME="$STAGE_VERSION"
  [[ ! -e "$RELEASES/$TARGET_NAME" ]] || TARGET_NAME="$STAGE_VERSION-$(date +%s)"
  mv -T "$STAGE_SRC" "$RELEASES/$TARGET_NAME" || return 1
  point_current_at "$TARGET_NAME" || return 1
  mkdir -p "$(dirname "$BIN_LINK")" && ln -sfn "$CURRENT/t3" "$BIN_LINK" \
    || log "WARNING: could not update $BIN_LINK"
  log "Swapped $CURRENT -> releases/$TARGET_NAME"
}

wait_healthy() {
  local started="$SECONDS"
  while (( SECONDS - started < HEALTH_TIMEOUT_SECS )); do
    if service_active && curl -fsS -m 2 -o /dev/null "$HEALTH_URL" 2>/dev/null; then
      return 0
    fi
    if (( SECONDS - started >= 5 )) && ! service_active \
      && [[ "$(systemctl --user show -p ActiveState --value "$SERVICE")" != activating ]]; then
      return 1
    fi
    sleep 1
  done
  return 1
}

prune_releases() {
  local rel count=0 current
  current="$(installed_release)"
  while IFS= read -r rel; do
    count=$((count + 1))
    if (( count > KEEP_RELEASES )) && [[ "$rel" != "$current" && "$rel" != "$PREV_REL" ]]; then
      rm -rf "${RELEASES:?}/$rel"
    fi
  done < <(ls -1t "$RELEASES")
}

restart_service() {
  log "Restarting $SERVICE onto $TARGET_NAME (previous: ${PREV_REL:-none})"
  systemctl --user daemon-reload >> "$LOG" 2>&1 || true
  systemctl --user reset-failed "$SERVICE" 2>/dev/null || true
  if systemctl --user restart "$SERVICE" >> "$LOG" 2>&1 && wait_healthy; then
    clear_rollback_point
    log "OK: $SERVICE is healthy on $TARGET_NAME"
    prune_releases
    return 0
  fi

  log "ERROR: $SERVICE failed health check on $TARGET_NAME; rolling back"
  if [[ -z "$PREV_REL" || ! -x "$RELEASES/$PREV_REL/t3" ]]; then
    log "ROLLBACK FAILED: no previous release; manual intervention required"
    return 1
  fi
  systemctl --user stop "$SERVICE" >> "$LOG" 2>&1 || log "WARNING: could not stop $SERVICE"
  point_current_at "$PREV_REL" || log "ERROR: could not point $CURRENT at $PREV_REL"
  revert_fork_migrations
  systemctl --user reset-failed "$SERVICE" 2>/dev/null || true
  systemctl --user restart "$SERVICE" >> "$LOG" 2>&1 || true
  if wait_healthy && [[ "$(installed_release)" == "$PREV_REL" ]]; then
    clear_rollback_point
    log "ROLLBACK OK: $SERVICE restored to $PREV_REL"
  else
    log "ROLLBACK FAILED: manual intervention required"
  fi
  return 1
}

process_request() {
  local status=0
  URGENT="$P_URGENT" FORCE_RESTART="$P_FORCE_RESTART" WAIT_STARTED=""
  log "Processing update request for $P_ARG"
  stage_request "$P_MODE" "$P_ARG" || return 1
  while :; do
    if [[ -z "$STAGE_SRC" ]]; then
      log "Already on target version $NEW_REF; skipping restart"
      return 0
    fi
    if ! restart_needed; then
      # Nothing is pruned here: the running release may no longer be current.
      install_staged || status=1
      break
    fi
    wait_for_subagents || continue
    # A dropped SSH session must not stop the update between swap and rollback.
    trap '' HUP PIPE
    if record_rollback_point && touch "$RESTART_OWED" && install_staged; then
      restart_service || status=1
    else
      status=1
    fi
    trap - HUP PIPE
    break
  done
  rm -rf "$STAGE_DIR"
  STAGE_DIR="" STAGE_SRC=""
  (( status == 0 )) || log "ERROR: update to $NEW_REF failed"
  return "$status"
}

# Requires the main lock on fd 9. Reports the outcome of the last request.
drain_queue() {
  local status=0
  trap 'rm -rf ${STAGE_DIR:+"$STAGE_DIR"} ${STAGING_TMP:+"$STAGING_TMP"}' EXIT
  rm -rf "$RELEASES"/.stage-*
  while with_queue_lock pop_or_release_locked; do
    status=0
    # Closing fd 9 keeps the lock in this shell only, so a child that outlives a
    # killed updater cannot hold it.
    process_request 9>&- || status=1
  done
  return "$status"
}

spawn_worker() {
  local self name unit env_args=()
  self="$(realpath -s "$0")"
  unit="t3-update-fork-$(date +%s)-$$"
  for name in "${WORKER_ENV[@]}"; do
    [[ -z "${!name:-}" ]] || env_args+=("--setenv=$name=${!name}")
  done
  systemd-run --user --unit="$unit" --collect "${env_args[@]}" "$self" --_internal-worker \
    || die "could not start the updater; the request stays queued for the next run"
  echo "Update to $1 scheduled in unit $unit (log: $LOG)"
}

main() {
  local mode=tag arg=latest foreground=0 worker=0 urgent=0 force=0 label snapshot name status=0
  [[ "${T3_UPDATE_URGENT:-0}" != 1 ]] || urgent=1
  [[ "${T3_UPDATE_FORCE_RESTART:-0}" != 1 ]] || force=1
  while (( $# > 0 )); do
    case "$1" in
      --foreground) foreground=1 ;;
      --urgent) urgent=1 ;;
      --force-restart) force=1 ;;
      --_internal-worker) worker=1 ;;
      --dir)
        mode=dir
        arg="${2:?--dir requires a directory path}"
        shift
        ;;
      -h | --help)
        sed -n '2,/^set -/{/^set -/d;s/^# \{0,1\}//;p}' "$0"
        exit 0
        ;;
      -* | "") die "unknown option '$1' (see --help)" ;;
      *)
        mode=tag
        arg="$1"
        ;;
    esac
    shift
  done
  for name in HEALTH_TIMEOUT_SECS WAIT_CAP_SECS POLL_SECS; do
    [[ "${!name}" =~ ^(0|[1-9][0-9]*)$ ]] || die "T3_UPDATE_$name must be a whole number of seconds"
  done
  (( POLL_SECS > 0 )) || POLL_SECS=1
  mkdir -p "$RELEASES" "$STATE_DIR"

  if (( worker == 1 )); then
    if ! with_queue_lock try_main_lock; then
      log "Another updater is running and will pick up the queued request"
      exit 0
    fi
    drain_queue || exit 1
    exit 0
  fi

  label="$arg"
  if [[ "$mode" == dir ]]; then
    [[ -x "$arg/t3" ]] || die "$arg/t3 not found or not executable"
    # Copied now because callers may delete the directory once this returns.
    snapshot="$(mktemp -d "$RELEASES/.queued-XXXXXX")"
    mkdir "$snapshot/pkg"
    cp -a "$arg/." "$snapshot/pkg/" || { rm -rf "$snapshot"; die "could not copy $arg"; }
    arg="$snapshot/pkg"
  elif [[ ! "$arg" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]*$ ]]; then
    die "'$arg' is not a release tag"
  fi

  with_queue_lock enqueue_locked "$mode" "$arg" "$urgent" "$force" "$foreground" || status=$?
  case "$status" in
    0) ;;
    1)
      log "Update already in progress; coalesced target $label into pending queue"
      exit 0
      ;;
    *) die "could not write $PENDING" ;;
  esac
  if (( foreground == 1 )); then
    drain_queue || exit 1
  else
    spawn_worker "$label"
  fi
}

# One line, so replacing this file during a long wait cannot change what runs.
main "$@"; exit
