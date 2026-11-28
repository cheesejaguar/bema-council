#!/usr/bin/env bash
set -euo pipefail
src=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
mkdir -- "$scratch/home" "$scratch/work"
cache=${QUORUM_TEST_CACHE:-"$src/.npm-cache"}
version=$(node -p 'require(process.argv[1]).version' "$src/package.json")
prefix="$scratch/fresh prefix"
clean_env=(env -i PATH="$PATH" HOME="$scratch/home" npm_config_offline=true)
install() {
  "${clean_env[@]}" npm_config_cache="$cache" QUORUM_PREFIX="$prefix" bash "$@"
}
cli() { "${clean_env[@]}" "$prefix/bin/quorum" "$@"; }
reject() {
  if "$@"; then echo "Unexpected success: $*" >&2; exit 1; fi
}
cd "$scratch/work"
install "$src/install.sh"
[[ $(cli --version) = "$version" ]]
[[ $("${clean_env[@]}" "$prefix/bin/bma" --version) = "$version" ]]
"${clean_env[@]}" "$prefix/bin/bma" --help | grep -F "bma review"
cli demo --allow-fixture > fresh.txt
dir=$(sed -n 's/^Session  //p' fresh.txt)
cli replay "$dir" | grep -F 'Floor open'
cli record preview "$dir" > decision.preview 2> disclosures.txt
approval=$(sed -n 's/^Approval SHA-256  //p' disclosures.txt)
cli record export "$dir" --approve "$approval" --out first.quorum.json
cmp decision.preview first.quorum.json
cli record verify first.quorum.json > verify.json
node -e 'const r=require(process.argv[1]);if(r.version!==1||r.exitCode!==0||r.verdicts.adopt!==1)process.exit(1)' "$scratch/work/verify.json"
test -f "$prefix/lib/quorum-$version/src/pi-verify.ts"
cli record replay first.quorum.json > portable-replay.txt
grep -Fq 'verdict · adopt' portable-replay.txt
reject cli record export "$dir" --approve "$approval" --out first.quorum.json
echo 'PASS · installed field preview, checksum approval, exclusive export and standalone replay.'
cli models gpt-4.1-mini | grep -Fx 'openai/gpt-4.1-mini'
reject install "$src/install.sh"
reject install "$src/install.sh" --unknown
install "$src/install.sh" --upgrade
review_case=$(TMPDIR="$scratch" PYTHONDONTWRITEBYTECODE=1 python3 "$src/test/review_fixture.py" --path)
cli review --repo "$review_case/checkout" --diff "$review_case/change.diff" --file src/retry.ts --check fallback-zero --patch --root "$scratch/work" > review.txt
grep -F 'Verdict  revise' review.txt
proposal=$(sed -n 's/^Unapplied proposal  //p' review.txt)
test -s "$proposal"
cli benchmark run --root "$scratch/work" > bench.txt
run=$(sed -n 's/^Run directory  //p' bench.txt)
cli benchmark verify "$run"
cli provider-check --root "$scratch/work" > provider.txt
provider_session=$(sed -n 's/^Session  //p' provider.txt)
cli spend "$provider_session" > receipt.json
node -e 'const r=require(process.argv[1]);if(r.dispatches!==7||r.reported!==840||r.pending||r.actualProviderCalls!==0)process.exit(1)' "$scratch/work/receipt.json"
cli replay "$provider_session" > replay-provider.txt
reject cli ask --live synthetic
reject cli resume "$provider_session" --live
echo "PASS · clean install, version, demo, replay, catalog, scoped review, proposal and repeat upgrade."

# A release checkout has the original revision. A source archive accepts its extracted predecessor.
previous=${QUORUM_PREVIOUS_SOURCE:-}
if [[ -z "$previous" ]] && git -C "$src" cat-file -e '8e9f2c320736^{commit}' 2>/dev/null; then
  previous="$scratch/v0.1.0"
  mkdir "$previous"
  git -C "$src" archive 8e9f2c320736 | tar -xf - -C "$previous"
fi
if [[ -n "$previous" ]]; then
  previous_version=$(node -p 'require(process.argv[1]).version' "$previous/package.json")
  prefix="$scratch/migration prefix"
  install "$previous/install.sh"
  cli demo --turns 1 > legacy.txt
  legacy=$(sed -n 's/^Session  //p' legacy.txt)
  cli replay "$legacy" > before.txt
  if [[ "$previous_version" = 0.6.0-rc.1 ]]; then
    cli demo --allow-fixture > old-demo.txt
    old_session=$(sed -n 's/^Session  //p' old-demo.txt)
    cli record preview "$old_session" > old-preview.json 2> old-disclosures.txt
    old_digest=$(sed -n 's/^Approval SHA-256  //p' old-disclosures.txt)
    cli record export "$old_session" --approve "$old_digest" --out previous.quorum.json
  fi
  cp -- "$prefix/bin/quorum" original-launcher
  good_cache=$cache
  cache="$scratch/empty-cache"
  reject install "$src/install.sh" --upgrade
  cmp original-launcher "$prefix/bin/quorum"
  cli replay "$legacy" > after-failure.txt
  cmp before.txt after-failure.txt
  cache=$good_cache
  mv -- "$prefix/bin/quorum" "$prefix/bin/quorum.original"
  printf 'user-managed launcher\n' > "$prefix/bin/quorum"
  chmod 755 "$prefix/bin/quorum"
  reject install "$src/install.sh" --upgrade
  grep -Fxq 'user-managed launcher' "$prefix/bin/quorum"
  mv -- "$prefix/bin/quorum.original" "$prefix/bin/quorum"
  install "$src/install.sh" --upgrade
  [[ $(cli -V) = "$version" ]]
  if [[ -f previous.quorum.json ]]; then
    cmp previous.quorum.json old-preview.json
    bash "$src/test/verify-ci.bash" previous.quorum.json > expected-summary.json
    cli record verify previous.quorum.json > installed-summary.json
    cmp expected-summary.json installed-summary.json
    echo 'PASS · old installed v0.6 exporter to upgraded installed v0.7 verifier, exact fixture summary.'
  fi
  cli replay "$legacy" > after.txt
  cmp before.txt after.txt
  cli resume "$legacy" | grep -F 'Turn budget reached.'
  install "$src/install.sh" --upgrade
  echo "PASS · failed upgrade preserved v$previous_version, foreign launcher refused, migration replay identical and resume respected old budget."
else
  echo 'Legacy upgrade test requires QUORUM_PREVIOUS_SOURCE pointing to an extracted v0.1.0 checkout.' >&2
fi
if [[ "$version" = *-rc.* ]]; then
  # Only disposable manifests simulate a later candidate and the corresponding stable release.
  candidate="$scratch/version-fixture"
  mkdir "$candidate"
  cp -R "$src/src" "$src/install.sh" "$src/package.json" "$src/package-lock.json" "$candidate/"
  for next_version in "${version%-rc.*}-rc.10" "${version%-rc.*}"; do
    node -e 'const fs=require("node:fs");for(const f of ["package.json","package-lock.json"]){const p=process.argv[1]+"/"+f;const m=JSON.parse(fs.readFileSync(p));m.version=process.argv[2];if(m.packages)m.packages[""].version=m.version;fs.writeFileSync(p,JSON.stringify(m));}' "$candidate" "$next_version"
    install "$candidate/install.sh" --upgrade
    [[ $(cli --version) = "$next_version" ]]
    reject install "$src/install.sh" --upgrade
  done
  echo 'PASS · later numeric RC and stable order, reverse upgrades refused (temporary version fixtures).'
fi
test -z "$(ls -A "$scratch/home")"
echo 'PASS · disposable home empty; registry offline.'
