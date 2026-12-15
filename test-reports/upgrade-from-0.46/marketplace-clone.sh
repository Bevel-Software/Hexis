#!/bin/bash
# usage: mp.sh <keyfile> <outdir> ; clones the caller's marketplace over /git, prints the tree (no secrets printed)
K=$(node -e "console.log(JSON.parse(require('fs').readFileSync('$1','utf8').slice(4)).plaintext)")
rm -rf "$2"


git -c credential.helper= -c http.extraHeader="Authorization: Bearer $K" clone -q "http://127.0.0.1:3101/git/$3" "$2" 2>&1 | sed "s/$K/***/g"
[ -d "$2" ] && (cd "$2" && git log --oneline | head -3 && git ls-files)
