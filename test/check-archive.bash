#!/usr/bin/env bash
# Read-only verification against a local annotated tag and a separately recorded SHA-256.
set -euo pipefail
[[ $# = 3 && $1 =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-rc\.[1-9][0-9]*)?$ && $3 =~ ^[0-9a-f]{64}$ ]] ||
  { echo 'Usage: bash test/check-archive.bash TAG ARCHIVE SHA256' >&2; exit 2; }
src=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
ref="refs/tags/$1"
archive=$2
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
[[ $(git -C "$src" cat-file -t "$ref") = tag ]]
digest=$(shasum -a 256 < "$archive")
[[ ${digest%% *} = "$3" ]]
gzip -dc "$archive" > "$scratch/source.tar"
embedded=$(git get-tar-commit-id < "$scratch/source.tar")
commit=$(git -C "$src" rev-parse "$ref^{commit}")
[[ $embedded = "$commit" ]]
git -C "$src" archive --format=tar.gz --prefix=quorum/ -o "$scratch/reproduced.tar.gz" "$ref"
cmp "$archive" "$scratch/reproduced.tar.gz"
printf 'Verified %s commit %s archive SHA-256 %s\n' "$1" "$commit" "$3"
