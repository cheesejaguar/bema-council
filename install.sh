#!/usr/bin/env bash
set -euo pipefail
umask 077
die() { printf '%s\n' "$*" >&2; exit 1; }
case "$#:${1:-}" in
  0:) action=install ;;
  1:--upgrade) action=upgrade ;;
  2:--rollback) action=rollback ;;
  1:--uninstall) action=uninstall ;;
  *) die 'Usage: bash install.sh [--upgrade | --rollback PREVIOUS_SOURCE | --uninstall]' ;;
esac

src=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
helper="$src/src/install-state.mjs"
check() { node "$helper" "$@"; }
check runtime
if [[ $action = rollback ]]; then
  src=$(cd -- "$2" && pwd -P) || die 'Expected an extracted, trusted previous release.'
fi
version_of() {
  node -e '
    const fs = require("node:fs");
    const p = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    if (p.name !== "quorum-council" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.(?:[1-9]\d*))?$/.test(p.version))
      process.exit(1);
    console.log(p.version);
  ' "$1/package.json"
}
version=$(version_of "$src") || die 'Invalid Quorum source manifest.'
prefix=${BEMA_PREFIX:-${QUORUM_PREFIX:-"$HOME/.local"}}
prefix=$(node -e 'console.log(require("node:path").resolve(process.argv[1]))' "$prefix")
[[ ! -L "$prefix" ]] || die 'Choose a real installation prefix.'
if [[ $action = install ]]; then mkdir -p -- "$prefix"; fi
check dir "$prefix"
for child in bin lib; do
  if [[ $action = install && ! -e "$prefix/$child" && ! -L "$prefix/$child" ]]; then mkdir -- "$prefix/$child"; fi
  check dir "$prefix/$child"
done
prefix=$(cd -- "$prefix" && pwd -P)
launcher="$prefix/bin/quorum"
bma="$prefix/bin/bma"
target="$prefix/lib/quorum-$version"
lock="$prefix/lib/.quorum-install.lock"
mkdir -- "$lock" || die "Another install holds $lock"
stage='' pending='' owns_target=0 made_alias=0
cleanup() {
  # If activation succeeded immediately before interruption, keep the active tree.
  if [[ $owns_target = 1 ]] && ! cmp -s "$stage/launcher" "$launcher"; then
    rm -rf -- "$target"
  fi
  if [[ $made_alias = 1 && ! -e "$launcher" && -L "$bma" && $(readlink "$bma") = quorum ]]; then rm -- "$bma"; fi
  if [[ -n "$pending" ]]; then rm -f -- "$pending"; fi
  if [[ -n "$stage" ]]; then rm -rf -- "$stage"; fi
  rm -f -- "$lock/pid"
  rmdir -- "$lock"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
printf '%s\n' "$$" > "$lock/pid"
stage=$(mktemp -d "$prefix/lib/.quorum-install.XXXXXX")
# Preserve the v0.1.0 launcher format so its exact bytes identify a legacy install.
write_launcher() {
  cat <<'LAUNCHER'
#!/usr/bin/env bash
set -euo pipefail
dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
LAUNCHER
  printf 'exec node "$dir/../lib/%s/src/cli.ts" "$@"\n' "$1"
}

ensure_alias() {
  if [[ ! -L "$bma" ]]; then
    node -e 'require("node:fs").symlinkSync("quorum",process.argv[1])' "$bma"
    made_alias=1
  fi
}
if [[ $action != uninstall && ( -e "$bma" || -L "$bma" ) ]]; then
  [[ $action != install && -L "$bma" && $(readlink "$bma") = quorum ]] ||
    die 'The bma command is occupied. Choose another prefix.'
fi
if [[ $action != install ]]; then
  check file "$launcher"
  [[ -f "$launcher" && ! -L "$launcher" && -x "$launcher" ]] || die 'No recognized Quorum installation to upgrade.'
  current=''
  for installed in "$prefix/lib/quorum" "$prefix"/lib/quorum-[0-9]*; do
    [[ -d "$installed" && ! -L "$installed" ]] || continue
    name=${installed##*/}
    [[ $name = quorum || $name =~ ^quorum-[0-9]+\.[0-9]+\.[0-9]+(-rc\.[1-9][0-9]*)?$ ]] || continue
    write_launcher "$name" > "$stage/expected"
    cmp -s "$stage/expected" "$launcher" || continue
    [[ -f "$installed/package.json" && ! -L "$installed/package.json" && -f "$installed/src/cli.ts" ]] || continue
    check dir "$installed"
    check file "$installed/package.json"
    current=$(version_of "$installed") || die 'Invalid installed Quorum manifest.'
    [[ $name = "quorum-$current" || ( $name = quorum && $current = 0.1.0 ) ]] || die 'Installed Quorum version mismatch.'
    break
  done
  [[ -n "$current" ]] || die 'Unrecognized Quorum launcher. Existing files preserved.'
  if [[ $action = uninstall ]]; then
    [[ $current = "$version" ]] || die 'Use the trusted installer for the active version.'
    check verify "$installed"
    # Detach only a verified active release. The lock excludes other installers.
    if [[ -L "$bma" && $(readlink "$bma") = quorum ]]; then rm -- "$bma"; fi
    rm -- "$launcher"
    rm -rf -- "$installed"
    printf 'Uninstalled Bema %s. Sessions and inactive release trees retained.\n' "$version"
    exit 0
  fi
  if [[ $current = "$version" ]]; then
    [[ $action = upgrade ]] || die 'Rollback requires an older release.'
    check verify "$installed"
    ensure_alias
    printf 'Bema %s is already installed.\n' "$version"
    exit 0
  fi
  order=("$current" "$version")
  if [[ $action = rollback ]]; then order=("$version" "$current"); fi
  node -e '
    const [old, next] = process.argv.slice(1).map(v => {
      const [core,rc] = v.split("-rc.");
      return [...core.split(".").map(n=>BigInt(n)),rc===undefined?null:BigInt(rc)];
    });
    const i = old.findIndex((n, i) => n !== next[i]);
    process.exit(i >= 0 && (next[i] === null || (old[i] !== null && next[i] > old[i])) ? 0 : 1);
  ' "${order[0]}" "${order[1]}" || die 'Refusing the requested release order.'
else
  [[ ! -e "$launcher" && ! -L "$launcher" && ! -e "$prefix/lib/quorum" && ! -L "$prefix/lib/quorum" ]] ||
    die 'Install destination is occupied. Use --upgrade for an existing Quorum installation.'
fi
reuse=0
if [[ -e "$target" || -L "$target" ]]; then
  [[ $action = rollback || $action = upgrade ]] || die "Release directory already exists: $target"
  check dir "$target"
  reuse=1
elif [[ $action = rollback ]]; then
  die 'Rollback requires a retained previous release.'
fi

mkdir -- "$stage/app"
cp -R -- "$src/src" "$src/package.json" "$src/package-lock.json" "$stage/app/"
(cd -- "$stage/app" && npm ci --userconfig=/dev/null --globalconfig="$stage/empty-npmrc" --omit=dev --ignore-scripts --no-audit --no-fund)
[[ $(node "$stage/app/src/cli.ts" --version) = "$version" ]] || die 'Staged Quorum version check failed.'
node "$stage/app/src/cli.ts" models gpt-4.1-mini > "$stage/catalog"
grep -Fxq 'openai/gpt-4.1-mini' "$stage/catalog" || die 'Staged Pi catalog check failed.'

check seal "$stage/app"
if (( reuse )); then
  # Rebuild from the trusted source, then verify every existing file before reuse.
  check compare "$stage/app" "$target"
  if [[ -e "$target/.quorum-install-v1.json" || -L "$target/.quorum-install-v1.json" ]]; then
    check verify "$target"
  elif [[ $action != rollback ]]; then
    die 'An existing release has no installation receipt.'
  fi
fi
write_launcher "quorum-$version" > "$stage/launcher"
pending=$(mktemp "$prefix/bin/.quorum-launcher.XXXXXX")
cp -- "$stage/launcher" "$pending"
chmod 755 "$pending"
if [[ $action != install ]]; then
  check file "$launcher"
  cmp -s "$stage/expected" "$launcher" || die 'Active launcher changed during preparation.'
fi
if (( ! reuse )); then
  mkdir -- "$target"
  owns_target=1
  mv -- "$stage/app/"{src,node_modules,package.json,package-lock.json,.quorum-install-v1.json} "$target/"
fi
ensure_alias
upgrade=1
if [[ $action = install ]]; then upgrade=0; fi
# Fresh installs use exclusive creation. Upgrades replace the recognized launcher atomically.
node -e '
  const fs = require("node:fs");
  const [source, destination, upgrade] = process.argv.slice(1);
  if (upgrade === "1") fs.renameSync(source, destination);
  else fs.linkSync(source, destination);
' "$pending" "$launcher" "$upgrade"
owns_target=0
printf 'Installed Bema %s at %s\n' "$version" "$bma"
