#!/usr/bin/env bash
# Upgrade proof, 0.46 -> a newer Hexis, in one command. See ../upgrade-from-0.46.md for what it checks.
#
#   test-reports/upgrade-from-0.46/run-all.sh
#
# Needs: git, node 22, pnpm 10, docker (daemon running), curl, openssl. Takes about 12-15 minutes.
# Options (environment):
#   WORK=/tmp/hexis-upgrade-proof   working folder (wiped at the start)
#   NEW_DIR=<path>                  test this checkout instead of cloning NEW_REF (it is built in place)
#   NEW_REF=feat/spaces-and-nodes   branch or commit to clone when NEW_DIR is not set
#   OLD_REF=v0.46.0                 the old release
#   REPO=https://github.com/Bevel-Software/Hexis
#   PORT=3101  PG_PORT=55433        ports used on 127.0.0.1
#   KEEP=1                          leave the new server and postgres running at the end
# Output: $WORK/results.md (every check, PASS/FAIL/NOTE), $WORK/logs/*.log, $WORK/manifest.json.
# Exit code: the number of FAIL lines (0 = all passed).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="${WORK:-/tmp/hexis-upgrade-proof}"
REPO="${REPO:-https://github.com/Bevel-Software/Hexis}"
OLD_REF="${OLD_REF:-v0.46.0}"
NEW_REF="${NEW_REF:-feat/spaces-and-nodes}"
PORT="${PORT:-3101}"; PG_PORT="${PG_PORT:-55433}"
PG_NAME="hexis-upgrade-proof-pg"
START=$(date +%s)
say() { printf '\n== %s (+%ss)\n' "$*" "$(( $(date +%s) - START ))"; }

for c in git node pnpm docker curl openssl; do command -v $c >/dev/null || { echo "missing: $c"; exit 100; }; done
docker info >/dev/null 2>&1 || { command -v start-docker >/dev/null && start-docker >/dev/null 2>&1 & sleep 5; docker info >/dev/null 2>&1 || { echo "docker daemon not running"; exit 100; }; }

say "working folder $WORK"
docker rm -f "$PG_NAME" >/dev/null 2>&1 || true
rm -rf "$WORK"; mkdir -p "$WORK/logs" "$WORK/data/workspaces" "$WORK/data/backups"

# --- sources --------------------------------------------------------------
say "clone and build old ($OLD_REF) and new (${NEW_DIR:-$NEW_REF})"
git clone -q --depth 1 --branch "$OLD_REF" "$REPO" "$WORK/old" 2>/dev/null
if [ -n "${NEW_DIR:-}" ]; then NEW="$(cd "$NEW_DIR" && pwd)"; else
  git clone -q "$REPO" "$WORK/new" && git -C "$WORK/new" checkout -q "$NEW_REF"; NEW="$WORK/new"; fi
OLD="$WORK/old"
echo "old: $(git -C "$OLD" log -1 --format='%h %s')"; echo "new: $(git -C "$NEW" log -1 --format='%h %s')"
build() { (cd "$1" && pnpm install --frozen-lockfile >"$WORK/logs/install-$2.log" 2>&1 && for p in shared mcp-core core-backend; do [ -d packages/$p ] && pnpm --filter "./packages/$p" run build >"$WORK/logs/build-$2-$p.log" 2>&1; done) || { echo "build $2 failed, see $WORK/logs"; exit 101; }; }
build "$OLD" old & B1=$!; build "$NEW" new & B2=$!; wait $B1; wait $B2

# --- database and env (secrets stay in $WORK/env, never printed) -----------
say "postgres:16 and env"
umask 077
PGPW=$(openssl rand -hex 16)
cat > "$WORK/env" <<EOF
ADMIN_EMAIL=admin@example.test
ADMIN_PASSWORD=$(openssl rand -hex 12)
BOB_PASSWORD=$(openssl rand -hex 12)
JWT_SECRET=$(openssl rand -hex 32)
SECRETS_ENC_KEY=$(openssl rand -base64 32)
DATABASE_URL=postgres://hexis:$PGPW@127.0.0.1:$PG_PORT/hexis
WORKSPACES_ROOT=$WORK/data/workspaces
BACKUPS_ROOT=$WORK/data/backups
GIT_MODE=managed
PORT=$PORT
UPDATE_CHECK=false
NODE_ENV=production
PUBLIC_BACKEND_URL=http://127.0.0.1:$PORT
PUBLIC_FRONTEND_URL=http://127.0.0.1:$PORT
HX_BASE=http://127.0.0.1:$PORT
WORK=$WORK
EOF
umask 022
docker run -d --name "$PG_NAME" -e POSTGRES_USER=hexis -e POSTGRES_PASSWORD="$PGPW" -e POSTGRES_DB=hexis -p "127.0.0.1:$PG_PORT:5432" postgres:16 >/dev/null
for i in $(seq 1 60); do docker exec "$PG_NAME" pg_isready -U hexis -d hexis >/dev/null 2>&1 && break; sleep 1; done; sleep 2

SERVER_PID=""
start_server() { # dir logname [extra NODE_OPTIONS] [extra env]
  ( set -a; . "$WORK/env"; set +a; export NODE_OPTIONS="${3:-}"; [ -n "${4:-}" ] && export $4
    cd "$1/apps/server" && exec node "$1/apps/server/node_modules/tsx/dist/cli.mjs" src/main.ts ) >"$WORK/logs/$2.log" 2>&1 &
  SERVER_PID=$!
  for i in $(seq 1 90); do [ "$(curl -s -o /dev/null -w '%{http_code}' "127.0.0.1:$PORT/api/ready")" = 200 ] && { echo "ready after ~${i}s"; return 0; }; kill -0 $SERVER_PID 2>/dev/null || break; sleep 1; done
  echo "NOT READY: $2"; tail -40 "$WORK/logs/$2.log"; return 1
}
stop_server() { kill -TERM "$SERVER_PID" 2>/dev/null || true; for i in $(seq 1 30); do kill -0 "$SERVER_PID" 2>/dev/null || return 0; sleep 1; done; kill -KILL "$SERVER_PID" 2>/dev/null || true; }
run_node() { ( set -a; . "$WORK/env"; set +a; cd "$HERE" && node "$@" ); }
warns() { grep -E '"level":(40|50|60)' "$1" | cut -c1-400 || true; grep -vE '^\{' "$1" | grep -E 'Warning|Error' | grep -v 'pg-overlap' | cut -c1-300 || true; }
repo() { ls -d "$WORK"/data/backups/.kb-repositories/*/knowledge-base.git 2>/dev/null | head -1; }

# --- parts 1-3: the old server ---------------------------------------------
say "start OLD and seed (waits for the draft's saves to be bundled into a commit)"
start_server "$OLD" old || exit 102
run_node seed.mjs 2>&1 | tee "$WORK/logs/seed.log" | grep -vE '^ok  write' || true
[ -f "$WORK/manifest.json" ] || { echo "seeding failed, see $WORK/logs/seed.log"; stop_server; exit 103; }
stop_server
grep -q 'shutdown complete' "$WORK/logs/old.log" && echo "old stopped cleanly" || echo "old: no 'shutdown complete' line"
say "snapshot (data folders + pg_dump)"
cp -a "$WORK/data" "$WORK/snapshot-data"
docker exec "$PG_NAME" pg_dump -U hexis -Fc hexis > "$WORK/hexis-0.46.dump"

# --- parts 4-6: the new server ---------------------------------------------
{ echo "# Upgrade proof results"; echo; echo "- old: \`$(git -C "$OLD" log -1 --format='%h %s')\`"; echo "- new: \`$(git -C "$NEW" log -1 --format='%h %s')\`"; echo "- run: $(date -u +%FT%TZ)"; } > "$WORK/results.md"
PROBE="--require $HERE/pg-overlap-probe.cjs --trace-deprecation --stack-trace-limit=200"
rec() { echo "| $1 | $2 | $3 |" >> "$WORK/results.md"; echo "$1 $2"; }
say "start NEW on the same database and folders (1st start)"
{ echo; echo "### Starts"; echo "| Result | Check | Detail |"; echo "|---|---|---|"; } >> "$WORK/results.md"
if start_server "$NEW" new-1 "$PROBE" "HX_NEW_DIR=$NEW"; then rec PASS "1st start: /api/ready" "200"; else rec FAIL "1st start: /api/ready" "see logs/new-1.log"; exit 104; fi
sleep 15
rec NOTE "1st start: warn/error lines" "$(warns "$WORK/logs/new-1.log" | sed 's/|/\\|/g' | tr '\n' ' ' | cut -c1-1500)"
LOGF="$WORK/logs/new-1.log"; N=$(grep -c "pg-overlap #" "$LOGF" || true)
D=$(grep -c "Calling client.query() when the client is already executing" "$LOGF" || true); [ "$N" = 0 ] && [ "$D" = 0 ] && rec PASS "1st start: no overlapping queries on one connection" "probe: 0; pg warning: 0" || rec FAIL "1st start: overlapping queries" "$(grep -A2 'pg-overlap #' "$WORK/logs/new-1.log" | head -6 | sed 's/|/\\|/g' | tr '\n' ' ' | cut -c1-1500)"
R=$(repo); rec NOTE "1st start: commits made by the start" "$(git -C "$R" log --format='%an: %s' main | grep -c 'Bevel Workflow' || true) by Bevel Workflow"

say "checks after the first start"
run_node check.mjs first || true

say "2nd start"
git -C "$R" for-each-ref --format='%(refname) %(objectname)' refs/heads > "$WORK/refs-before"
stop_server
start_server "$NEW" new-2 "$PROBE" "HX_NEW_DIR=$NEW" || { rec FAIL "2nd start: /api/ready" "see logs/new-2.log"; exit 105; }
sleep 15
git -C "$R" for-each-ref --format='%(refname) %(objectname)' refs/heads > "$WORK/refs-after"
{ echo; echo "### Second start"; echo "| Result | Check | Detail |"; echo "|---|---|---|"; } >> "$WORK/results.md"
diff -q "$WORK/refs-before" "$WORK/refs-after" >/dev/null && rec PASS "2nd start: no new commit on any branch" "$(head -c 200 "$WORK/refs-after" | tr '\n' ' ')" || rec FAIL "2nd start: branches moved" "$(diff "$WORK/refs-before" "$WORK/refs-after" | tr '\n' ' ')"
rec NOTE "2nd start: warn/error lines" "$(warns "$WORK/logs/new-2.log" | sed 's/|/\\|/g' | tr '\n' ' ' | cut -c1-1500)"
LOGF="$WORK/logs/new-2.log"; N=$(grep -c "pg-overlap #" "$LOGF" || true)
D=$(grep -c "Calling client.query() when the client is already executing" "$LOGF" || true); [ "$N" = 0 ] && [ "$D" = 0 ] && rec PASS "2nd start: no overlapping queries on one connection" "probe: 0; pg warning: 0" || rec FAIL "2nd start: overlapping queries" "$(grep -A2 'pg-overlap #' "$WORK/logs/new-2.log" | head -6 | sed 's/|/\\|/g' | tr '\n' ' ' | cut -c1-1500)"

say "checks after the second start"
run_node check.mjs post || true

N=$(grep -c '^| FAIL' "$WORK/results.md" || true)
say "done: $N FAIL — $WORK/results.md"
grep '^| FAIL' "$WORK/results.md" || true
if [ -z "${KEEP:-}" ]; then stop_server; docker rm -f "$PG_NAME" >/dev/null; fi
exit "$N"
