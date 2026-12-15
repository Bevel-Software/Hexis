#!/bin/bash
# Restores the 0.46 state taken at step 3 so the upgrade can be repeated.
# Expects /workspace/scratch/snapshot/{data,hexis-0.46.dump} and the postgres:16 container `hexis-pg`.
set -euo pipefail
S=/workspace/scratch
rm -rf "$S/data" && cp -a "$S/snapshot/data" "$S/data"
docker exec hexis-pg psql -U hexis -d postgres -qc 'DROP DATABASE IF EXISTS hexis WITH (FORCE)' -c 'CREATE DATABASE hexis'
docker exec -i hexis-pg pg_restore -U hexis -d hexis --no-owner < "$S/snapshot/hexis-0.46.dump"
echo restored
