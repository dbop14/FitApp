#!/bin/sh
# Encrypted backups of FitApp with restic. How to use it: production/README.md, "Backup".
#
#   backup init                  create the backup repository, once
#   backup run                   back up now, then remove old backups
#   backup schedule              run now and every night at 03:30 (what the container does)
#   backup list                  show the backups
#   backup restore [snapshot]    put a backup (default: the latest) into an empty FitApp
#
# One backup holds the FitApp database, the Synapse database, the uploaded photos and Synapse's
# files. TOKEN_ENCRYPTION_KEY is not in it, on purpose.
set -eu

DATA_DIR=${DATA_DIR:-/data}
# The health check in Dockerfile.backup looks at this
LAST_SUCCESS=${LAST_SUCCESS:-/tmp/last-success}
DUMPS="$DATA_DIR/databases"
MONGO_URI=${MONGO_URI:-mongodb://mongoosedb:27017/?directConnection=true}
MONGO_DB=${MONGO_DB:-fitapp}

fail() { echo "❌ $*" >&2; exit 1; }

need() {
  for name in "$@"; do
    eval "value=\${$name:-}"
    [ -n "$value" ] || fail "$name is not set"
  done
}

repo() {
  need RESTIC_REPOSITORY RESTIC_PASSWORD
  restic --retry-lock 10m "$@"
}

keep_days() {
  need BACKUP_KEEP_DAYS
  case $BACKUP_KEEP_DAYS in *[!0-9]* | 0*) fail "BACKUP_KEEP_DAYS must be a whole number of days, 1 or more" ;; esac
}

# The dumps are not encrypted, so they never stay behind. Also the lock: one backup at a time.
start_dumps() {
  mkdir "$DUMPS" 2>/dev/null || fail "Another backup or restore is running. If not, restart this container"
  trap 'rm -rf "$DUMPS"' EXIT
  trap 'exit 1' HUP INT TERM
}

dump_mongo() { # file
  mongodump --uri="$MONGO_URI" --db="$MONGO_DB" --archive="$1" 2>"$DUMPS/mongo.log" || { cat "$DUMPS/mongo.log" >&2; return 1; }
}
# mongodump also succeeds when there is nothing to dump
mongo_is_empty() { ! grep -q 'done dumping' "$DUMPS/mongo.log"; }

postgres_is_empty() {
  tables=$(psql -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")
  [ "$tables" = 0 ]
}

# Synapse keeps its data in PostgreSQL or in an SQLite file. Its documentation says to leave the
# one-time keys out of backups, because restoring them breaks encrypted chats.
dump_synapse() {
  if grep -Eq "^[[:space:]]*name:[[:space:]]*[\"']?sqlite3" "$DATA_DIR/synapse/homeserver.yaml"; then
    [ -f "$DATA_DIR/synapse/homeserver.db" ] || fail "Synapse uses SQLite, but $DATA_DIR/synapse/homeserver.db does not exist"
    cd "$DATA_DIR/synapse"
    # Copying the file itself while Synapse writes to it can give a damaged copy.
    copy='../databases/homeserver.db'
    if ! sqlite3 -cmd '.timeout 60000' 'file:homeserver.db?mode=ro' ".backup '$copy'"; then
      # After Synapse has stopped, SQLite can't open the file without writing next to it. Nothing
      # else is writing then, which `immutable` promises.
      [ ! -e homeserver.db-wal ] || fail "Synapse's database could not be read"
      rm -f "$copy"
      sqlite3 'file:homeserver.db?immutable=1' ".backup '$copy'"
    fi
    [ "$(sqlite3 "$copy" 'PRAGMA integrity_check')" = ok ] || fail "Synapse's database is damaged"
    [ "$(sqlite3 "$copy" "SELECT count(*) FROM sqlite_master WHERE name = 'events'")" = 1 ] || fail "Synapse's database is empty"
    if [ "$(sqlite3 "$copy" "SELECT count(*) FROM sqlite_master WHERE name = 'e2e_one_time_keys_json'")" = 1 ]; then
      sqlite3 "$copy" 'DELETE FROM e2e_one_time_keys_json'
    fi
  else
    if postgres_is_empty; then fail "The Synapse database is empty"; fi
    # Not compressed: restic does that, and then stores only what changed.
    pg_dump --format=custom --compress=0 --exclude-table-data=e2e_one_time_keys_json --file="$DUMPS/synapse.dump"
  fi
}

snapshot() {
  start_dumps
  # A missing volume or a wrong database name must not pass as a good backup.
  [ -f "$DATA_DIR/synapse/homeserver.yaml" ] || fail "Synapse's files are not at $DATA_DIR/synapse"
  [ -d "$DATA_DIR/uploads" ] || fail "The uploads are not at $DATA_DIR/uploads"
  dump_mongo "$DUMPS/fitapp.archive"
  mongo_is_empty && fail "The database $MONGO_DB is empty"
  rm "$DUMPS/mongo.log"
  dump_synapse

  cd "$DATA_DIR"
  repo backup --host fitapp --tag fitapp --exclude 'synapse/homeserver.db*' databases uploads synapse
}

# restic's own --keep-within counts from the latest backup, so nothing would expire once backups
# stop working. This counts from now, and always keeps the latest one. A backup that would get too
# old before tomorrow's run goes today; the extra hour is for runs that start a little earlier or later.
expire() {
  keep_days
  all=$(repo snapshots --json --tag fitapp)
  old=$(printf '%s' "$all" | jq -r --argjson days "$BACKUP_KEEP_DAYS" '
    def epoch:
      capture("^(?<t>.{19})([.][0-9]+)?(Z|(?<sign>[+-])(?<h>[0-9]{2}):(?<m>[0-9]{2}))$")
      | (.t + "Z" | fromdateiso8601)
        - ((.h // "0" | tonumber) * 3600 + (.m // "0" | tonumber) * 60) * (if .sign == "-" then -1 else 1 end);
    (. // []) | map({id, at: (.time | epoch)}) | sort_by(.at) | .[:-1][]
    | select(now - .at > ($days - 1) * 86400 - 3600) | .id')
  # shellcheck disable=SC2086 # one argument per snapshot
  [ -z "$old" ] || repo forget $old
  # Without --max-unused 0, restic may leave some deleted data in the repository.
  repo prune --max-unused 0
}

run() {
  keep_days
  need RESTIC_REPOSITORY RESTIC_PASSWORD
  failed=
  repo unlock || failed=1 # only locks left behind by a run that was killed
  # As separate processes: `set -e` does nothing inside a function that is followed by ||.
  sh "$0" snapshot || failed=1
  sh "$0" expire || failed=1
  repo check || failed=1
  if [ -n "$failed" ]; then
    rm -f "$LAST_SUCCESS"
    fail "The backup FAILED. See the messages above"
  fi
  touch "$LAST_SUCCESS"
  echo "✅ Backup finished"
  [ -z "${BACKUP_PING_URL:-}" ] || wget -q -T 30 -O /dev/null "$BACKUP_PING_URL" || echo "⚠️ Could not reach BACKUP_PING_URL" >&2
}

seconds_until_0330() {
  now=$(date +%H:%M:%S)
  h=${now%%:*} m=${now#*:} s=${now##*:}
  m=${m%:*}
  # ${h#0}: the shell reads 08 and 09 as octal
  echo $(((3 * 3600 + 30 * 60 - ${h#0} * 3600 - ${m#0} * 60 - ${s#0} + 86400 - 1) % 86400 + 1))
}

schedule() {
  rm -rf "$DUMPS" # left behind if the container was killed
  while true; do
    sh "$0" run || true # it said why, and the container turns unhealthy
    sleep "$(seconds_until_0330)"
  done
}

restore() { # [snapshot]
  start_dumps
  dump_mongo /dev/null
  mongo_is_empty || fail "The database $MONGO_DB is not empty. Nothing was restored"
  postgres_is_empty || fail "The Synapse database is not empty. Nothing was restored"
  for dir in uploads synapse; do
    [ -d "$DATA_DIR/$dir" ] || fail "$DATA_DIR/$dir does not exist"
    [ -z "$(ls -A "$DATA_DIR/$dir")" ] || fail "$DATA_DIR/$dir is not empty. Nothing was restored"
  done

  repo restore "${1:-latest}" --tag fitapp --target "$DATA_DIR" --verify
  mongorestore --uri="$MONGO_URI" --nsInclude="$MONGO_DB.*" --stopOnError --archive="$DUMPS/fitapp.archive"
  if [ -f "$DUMPS/homeserver.db" ]; then
    cd "$DATA_DIR/synapse"
    cp "$DUMPS/homeserver.db" homeserver.db
    chown "$(stat -c %u:%g homeserver.yaml)" homeserver.db # Synapse doesn't run as root
  else
    pg_restore --no-owner --exit-on-error --dbname="$PGDATABASE" "$DUMPS/synapse.dump"
  fi
  echo "✅ Restore finished"
}

command=${1:-}
[ $# -eq 0 ] || shift
case $command in
  init) repo init ;;
  list) repo snapshots --tag fitapp ;;
  run | schedule | restore | snapshot | expire) "$command" "$@" ;;
  *) fail "Usage: backup init | run | schedule | list | restore [snapshot]" ;;
esac
