#!/bin/bash
# usage: run.sh old|new logfile
set -a; . /workspace/scratch/env; set +a
unset PGPW
cd /workspace/$1/apps/server && exec npx tsx src/main.ts >"$2" 2>&1
