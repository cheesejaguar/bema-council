#!/usr/bin/env bash
# Local CI fixture. Reads a single supplied release artifact and compares the versioned contract.
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
record=${1:-"$root/evidence/v0.6-demo.quorum.json"}
result=$(node "$root/src/cli.ts" record verify "$record")
node -e '
  const assert=require("node:assert/strict");
  assert.deepEqual(JSON.parse(process.argv[1]),{
    format:"quorum-verification",version:1,status:"verified",exitCode:0,recordVersion:1,
    recordSha256:"292c39f86b866e9b494afc6745d38b3bc1a7ab747d5c70944f278a37b3c9d2ee",
    entries:12,verdicts:{adopt:1,revise:0,undecided:0}
  });' "$result"
printf '%s\n' "$result"
