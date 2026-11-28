#!/usr/bin/env bash
set -euo pipefail
# Use only the trusted local source archives from these releases.
src=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
archives=$(cd -- "${1:?Give the local directory of trusted Quorum source archives}" && pwd -P)
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/home"
offline=(env -i PATH="$PATH" HOME="$scratch/home" python3 "$src/test/record-no-network.py")
for version in 0.1.0 0.1.1 0.2.0 0.3.0 0.4.0 0.5.0-rc.1 0.6.0-rc.1 0.7.0-rc.1 0.8.0-rc.1; do
  work="$scratch/$version"
  mkdir "$work"
  tar -xzf "$archives/quorum-$version.tar.gz" -C "$work"
  "${offline[@]}" node "$work/quorum/src/cli.ts" demo --allow-fixture --root "$work/run" > "$work/demo"
  session=$(sed -n 's/^Session  //p' "$work/demo")
  "${offline[@]}" node "$src/src/cli.ts" record preview "$session" > "$work/preview.json" 2> "$work/disclosures"
  checksum=$(sed -n 's/^Approval SHA-256  //p' "$work/disclosures")
  "${offline[@]}" node "$src/src/cli.ts" record export "$session" --approve "$checksum" --out "$work/decision.quorum.json" > "$work/receipt"
  cmp "$work/decision.quorum.json" "$work/preview.json"
  rm -rf -- "$work/run" "$work/quorum"
  "${offline[@]}" node "$src/src/cli.ts" record replay "$work/decision.quorum.json" > "$work/replay"
  "${offline[@]}" node "$src/src/cli.ts" record verify "$work/decision.quorum.json" > "$work/verified.json"
  node -e 'const r=require(process.argv[1]); const legacy=process.argv[2].startsWith("0.1."); if(r.exitCode!==0||r.version!==1||r.verdicts.adopt!==(legacy?0:1))process.exit(1);' "$work/verified.json" "$version"
  case "$version" in
    0.1.*) grep -Fq 'No verdict recorded' "$work/replay" ;;
    *) grep -Fq 'verdict · adopt' "$work/replay" ;;
  esac
  printf 'PASS  v%s archived producer, byte-identical preview/export, socket-denied replay after journal removal\n' "$version"
done
