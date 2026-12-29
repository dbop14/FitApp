#!/usr/bin/env bash
# Backs up made-up data, restores it into empty databases and compares. Uses its own servers in a
# temporary folder, never yours. Needs in PATH: mongod 4.4, mongodump, mongorestore, mongoimport,
# mongoexport, PostgreSQL 16 (initdb, pg_ctl, psql, pg_dump, pg_restore), sqlite3, restic and jq.
set -euo pipefail

# test.sh runs both halves at once; test.sh postgres or test.sh sqlite runs one
if [ $# -eq 0 ]; then
  logs=$(mktemp -d)
  trap 'rm -rf "$logs"' EXIT
  bash "$0" postgres >"$logs/postgres" 2>&1 & one=$!
  TEST_MONGO_PORT=27318 TEST_PG_PORT=55433 bash "$0" sqlite >"$logs/sqlite" 2>&1 & two=$!
  result=0
  wait "$one" || result=1
  wait "$two" || result=1
  cat "$logs/postgres" "$logs/sqlite"
  exit "$result"
fi

backup="$(cd "$(dirname "$0")" && pwd)/backup.sh"
work=$(mktemp -d)
mongo_port=${TEST_MONGO_PORT:-27317}
export PGHOST=127.0.0.1 PGPORT=${TEST_PG_PORT:-55432} PGUSER=synapse PGPASSWORD=unused PGDATABASE=synapse
export DATA_DIR="$work/data" LAST_SUCCESS="$work/last-success"
export MONGO_URI="mongodb://127.0.0.1:$mongo_port/?directConnection=true" MONGO_DB=fitapp
export RESTIC_REPOSITORY="$work/repo" RESTIC_PASSWORD=made-up-password RESTIC_CACHE_DIR="$work/cache" BACKUP_KEEP_DAYS=14
unset BACKUP_PING_URL

mongod_pid=
stop() {
  pg_ctl -D "$work/pg" -m immediate stop >/dev/null 2>&1 || true
  [ -z "$mongod_pid" ] || { kill "$mongod_pid" 2>/dev/null; wait "$mongod_pid" 2>/dev/null || true; }
  rm -rf "$work"
}
trap stop EXIT

run() { sh "$backup" "$@" >"$work/out" 2>&1; }
ok() { echo "  ok: $1"; }
die() { echo "  FAILED: $1"; cat "$work/out"; exit 1; }
must() { local what=$1; shift; run "$@" || die "$what"; ok "$what"; }
must_refuse() { # what, expected message, command...
  local what=$1 message=$2; shift 2
  if run "$@"; then die "$what (it succeeded)"; fi
  grep -q "$message" "$work/out" || die "$what (other message)"
  ok "$what"
}
count() { restic snapshots --json | jq length | tr -d '\r'; }
databases() { # everything in both, as text
  mongoexport --quiet --uri="$MONGO_URI" --db="$MONGO_DB" --collection=users --sort='{"_id":1}'
  mongoexport --quiet --uri="$MONGO_URI" --db="$MONGO_DB" --collection=challenges --sort='{"_id":1}'
  psql -qtAc 'SELECT * FROM events ORDER BY id'
}

start_mongod() {
  mongod --dbpath "$work/mongo" --port "$mongo_port" --bind_ip 127.0.0.1 >"$work/mongod.log" 2>&1 &
  mongod_pid=$!
  for _ in $(seq 60); do mongodump --quiet --uri="$MONGO_URI" --db=none --archive=/dev/null 2>/dev/null && break; sleep 0.5; done
}

echo "Starting servers"
mkdir -p "$work/mongo" "$DATA_DIR/uploads" "$DATA_DIR/synapse/media"
start_mongod
initdb -D "$work/pg" -U synapse --auth=trust --encoding=UTF8 --locale=C >/dev/null
pg_ctl -D "$work/pg" -o "-p $PGPORT -c listen_addresses=127.0.0.1" -l "$work/pg.log" -w start >/dev/null
psql -qd postgres -c 'CREATE DATABASE synapse'

photo() { head -c 200000 /dev/urandom >"$DATA_DIR/uploads/photo.jpg"; }
add_users() { printf '{"_id":1,"name":"Test A"}\n{"_id":2,"name":"Test B"}\n' | mongoimport --quiet --uri="$MONGO_URI" --db=fitapp --collection=users; }

if [ "$1" = postgres ]; then
echo "Refusing to make a bad backup"
echo 'signing key' >"$DATA_DIR/synapse/homeserver.yaml"
must_refuse "no repository yet" "FAILED" run
[ ! -e "$RESTIC_REPOSITORY" ] || die "a run must not create a repository"
must "init" init
must_refuse "an empty database" "database fitapp is empty" run
[ "$(count)" = 0 ] || die "nothing may be saved"

echo "Backing up"
add_users
printf '{"_id":1,"title":"Test – ünï"}\n' | mongoimport --quiet --uri="$MONGO_URI" --db=fitapp --collection=challenges
must_refuse "an empty Synapse database" "Synapse database is empty" run
psql -qc "CREATE TABLE events (id int PRIMARY KEY, body text); INSERT INTO events VALUES (1, 'hello'), (2, 'secret-marker');
          CREATE TABLE e2e_one_time_keys_json (id int); INSERT INTO e2e_one_time_keys_json VALUES (1)"
photo
echo media >"$DATA_DIR/synapse/media/file"
databases >"$work/before.txt"
cp -r "$DATA_DIR" "$work/files-before"
BACKUP_KEEP_DAYS='' must_refuse "no retention period" "BACKUP_KEEP_DAYS is not set" run
BACKUP_KEEP_DAYS=0 must_refuse "a retention period of 0" "1 or more" run
must "run" run
[ "$(count)" = 1 ] || die "one backup"
[ -e "$LAST_SUCCESS" ] || die "marked as successful"
[ ! -e "$DATA_DIR/databases" ] || die "no unencrypted dumps left"
if grep -rqa secret-marker "$RESTIC_REPOSITORY"; then die "the repository is encrypted"; fi
ok "encrypted, and no dumps left behind"

echo "Removing old backups"
first=$(restic snapshots --json | jq -r '.[0].id' | tr -d '\r')
at() { date -d "$1" '+%Y-%m-%d %H:%M:%S'; }
old_backup() { (cd "$work" && head -c 300000 /dev/urandom >"old-$2" && restic backup -q --host fitapp --tag fitapp --time "$(at "$1")" "old-$2"); }
old_backup '30 days ago' a
old_backup '13 days ago' b
old_backup '12 days ago' c
old_backup '1 day ago' d
must "expire" expire
[ "$(count)" = 3 ] || die "13 and 30 days old are gone; 12 days, 1 day and the latest stay"
size=$(du -sk "$RESTIC_REPOSITORY" | cut -f1)
[ "$size" -lt 1000 ] || die "their data is gone too ($size KB left)"
BACKUP_KEEP_DAYS=1 must "expire with 1 day" expire
[ "$(count)" = 1 ] && restic snapshots --json | grep -q "$first" || die "only the latest stays"

echo "Failing visibly, and still removing old backups"
old_backup '30 days ago' e
mv "$DATA_DIR/synapse/homeserver.yaml" "$work/homeserver.yaml"
must_refuse "Synapse's files are missing" "Synapse's files are not at" run
mv "$work/homeserver.yaml" "$DATA_DIR/synapse/homeserver.yaml"
[ ! -e "$LAST_SUCCESS" ] || die "no longer marked as successful"
[ "$(count)" = 1 ] || die "the 30-day-old backup is gone"
ok "old backups are removed even when the backup fails"

echo "Restoring"
must_refuse "FitApp still has data" "is not empty. Nothing was restored" restore
kill "$mongod_pid"; wait "$mongod_pid" 2>/dev/null || true
rm -rf "$work/mongo"; mkdir "$work/mongo"
start_mongod
must_refuse "Synapse's database still has data" "Synapse database is not empty" restore
psql -qd postgres -c 'DROP DATABASE synapse' -c 'CREATE DATABASE synapse'
must_refuse "the photos are still there" "uploads is not empty" restore
rm -rf "$DATA_DIR"; mkdir -p "$DATA_DIR/uploads" "$DATA_DIR/synapse"
RESTIC_PASSWORD=wrong must_refuse "a wrong password" "wrong password" restore
must "restore" restore
databases >"$work/after.txt"
diff "$work/before.txt" "$work/after.txt" || die "both databases are the same as before"
diff -r "$work/files-before" "$DATA_DIR" || die "the files are the same as before"
[ "$(psql -tAc 'SELECT count(*) FROM e2e_one_time_keys_json' | tr -d '\r')" = 0 ] || die "one-time keys are left out"
ok "databases and files are the same as before"

else
echo "Synapse on SQLite"
must "init" init
add_users
photo
printf 'database:\n  name: sqlite3\n' >"$DATA_DIR/synapse/homeserver.yaml"
must_refuse "no SQLite file" "does not exist" run
cd "$DATA_DIR/synapse"
sqlite3 homeserver.db "PRAGMA journal_mode=WAL; CREATE TABLE events (id INTEGER PRIMARY KEY, body TEXT);
  CREATE TABLE e2e_one_time_keys_json (id int); INSERT INTO e2e_one_time_keys_json VALUES (1)" >/dev/null
# Synapse keeps writing while the backup runs. The open transaction keeps the last rows in the WAL file.
(for i in $(seq 400); do echo "BEGIN; INSERT INTO events(body) VALUES ('a$i'); INSERT INTO events(body) VALUES ('b$i'); COMMIT;"; sleep 0.02; done; sleep 5) | sqlite3 -cmd '.timeout 5000' homeserver.db &
writer=$!
sleep 1
must "run while Synapse writes" run
kill "$writer" 2>/dev/null || true; wait "$writer" 2>/dev/null || true
restic ls latest | grep -q 'synapse/homeserver.db' && die "the live SQLite files are left out"
cd "$work"
rm -rf "$DATA_DIR"; mkdir -p "$DATA_DIR/uploads" "$DATA_DIR/synapse"
kill "$mongod_pid"; wait "$mongod_pid" 2>/dev/null || true
rm -rf "$work/mongo"; mkdir "$work/mongo"
start_mongod
psql -qd postgres -c 'DROP DATABASE synapse' -c 'CREATE DATABASE synapse'
must "restore" restore
cd "$DATA_DIR/synapse"
rows=$(sqlite3 homeserver.db 'SELECT count(*) FROM events' | tr -d '\r')
[ "$rows" -gt 0 ] && [ $((rows % 2)) = 0 ] || die "whole transactions only ($rows rows)"
[ "$(sqlite3 homeserver.db 'SELECT count(*) FROM e2e_one_time_keys_json' | tr -d '\r')" = 0 ] || die "one-time keys are left out"
ok "a sound copy, with $rows rows"
cd "$work"
fi
echo "All passed: $1"
