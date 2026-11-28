# Quorum v0.8.0-rc.1 packaging packet

The candidate qualifies one native Linux environment for local evaluation. The public beta still requires the native platform matrix, rights review and consenting design partners in the roadmap.

## Installation and removal

From a trusted extracted archive, choose a private prefix owned by your account. Keep your work and sessions outside its versioned application directories.

```bash
export QUORUM_PREFIX="$PWD/.local"
bash install.sh
"$QUORUM_PREFIX/bin/quorum" demo --allow-fixture
```

For a one-command install, use `QUORUM_PREFIX="$PWD/.local" bash install.sh`. With a populated npm cache, set `npm_config_offline=true` and point `npm_config_cache` at that cache. An empty offline cache fails before activation. The uninstalled source demo also runs directly with `node src/cli.ts demo --allow-fixture` and needs no npm packages.

Use the absolute launcher to select this install. To prefer it in the current shell, run `export PATH="$QUORUM_PREFIX/bin:$PATH"` and check `command -v quorum` and `quorum --version`. The installer leaves shell startup files alone. Using an explicit prefix avoids changing any other installation.

| Operation from the trusted candidate archive | What happens |
| --- | --- |
| `bash install.sh --upgrade` | Checks the current launcher and release ordering. Stages from the lockfile and tests the catalog before switching the launcher. A retained candidate must match the fresh build. Repeating an upgrade to the current candidate verifies its local receipt. |
| `bash install.sh --rollback /absolute/path/to/extracted/previous/quorum` | Rebuilds from the specified trusted older source, compares file contents, types, modes and link destinations with the retained version, then switches the launcher. Tested with the versioned v0.7 RC tree. Keep the previous source and cache. |
| `bash install.sh --uninstall` | Checks the active version against this installer, verifies its installation receipt, and removes its launcher and active application directory. It retains session journals, exports, sibling applications and inactive release trees. Works with an empty npm cache. Stop active Quorum processes before removal. |
| `bash install.sh` after removal | Installs again into the same prefix. Use `quorum replay SESSION_DIR` to read the retained session. |

For disk cleanup of older inactive releases, inspect those directories separately. Uninstall refuses a modified or unrecognized active installation. Preserve your changes before replacing an installation. Receipt-backed removal starts with v0.8. A rolled-back v0.7 installation can be upgraded to v0.8 and then removed using this installer.

## When an install stops

1. Check the absolute launcher's version and replay a known session. A failed preparation leaves the active launcher usable.
2. Inspect `$QUORUM_PREFIX/lib/.quorum-install.lock/pid`. Determine whether that specific installer or a child is still running. Wait for an active install. A PID alone can be reused.
3. Once the writer is confirmed gone, move its stale lock, attributable private staging directory and any incomplete, **inactive** target aside for inspection. The active target is named in the launcher. Preserve unfamiliar and user-owned files. Rerun the intended operation using the same trusted archive and cache. The installer never breaks a lock automatically.
4. If removal stopped after the launcher was detached, preserve any remaining inactive tree and use an empty private prefix for a fresh installation. The saved session path still works there.

The process-death matrix killed the installer before launcher activation and checked recovery. A host power failure during rename or removal needs separate qualification. Stop if the active target or lock owner is ambiguous.

## Reproduce a native row

Use Python 3.12+, Bash, Node, npm, the previously verified v0.7.0-rc.1 source archive, and an npm cache populated for the native target. Run inside the candidate checkout or its verified extraction. The matrix installs only into disposable directories, strips inherited environment variables from installer commands, times the cached fresh install through the demo and prints a JSON receipt. On Linux with libseccomp, use the command below.

```bash
PYTHONDONTWRITEBYTECODE=1 python3 test/record-no-network.py \
  python3 test/installer-matrix.py --cache "$PWD/.npm-cache" \
  --previous-archive ../quorum-0.7.0-rc.1.tar.gz --require-no-sockets
```

On another native target, use its local cache path and an independently isolated offline environment. Run `python3 test/installer-matrix.py` with the same cache and archive arguments. The Linux guard and `--require-no-sockets` are specific to that mechanism. The receipt records whether socket creation was denied. Passing npm’s offline option alone cannot certify kernel isolation. A matching predecessor digest is mandatory before extraction.

| Native target or condition | Evidence |
| --- | --- |
| Debian 13.7, Linux 6.18.57 x86_64, ext4, UID 1000 | Executed with Bash 5.2.37, Node 24.22.3, npm 11.19.1, a populated local npm cache and denied sockets. See the [machine-readable row](../../evidence/v0.8-installer-linux.json). The empty-cache failure and cache-free uninstall are separate cases. |
| Node 22.19.0 minimum | Tested the admission function with version strings below, at and above the boundary. The local machine had Node 24.22.3. Execution on native 22.19.0 is open. |
| Linux ARM64 | Needs the same native lifecycle and crash tests on an identified distribution and filesystem. |
| macOS Intel and Apple Silicon | Both need native execution, including system Bash/BSD utilities, filesystem permissions, hard links and directory sync. |
| WSL | Conditional support gate. Record WSL version, Linux distribution and behavior on its Linux filesystem and each Windows-backed mount claimed. |
| Cold first run and hardware failure | No public-registry acquisition was run. The Linux timing includes cached install and full synthetic demo, on one machine. Native cold setup, power interruption and independent first-run measurements are open. |

## Contents and data flow

The source tarball is generated from a local annotated Git tag. It excludes dependency caches, installed node_modules, journals and local test scratch. The installer copies source and locked package manifests into the prefix, stages npm dependencies with lifecycle scripts disabled and checks the packaged model catalog offline. The candidate saves a mode-0600 package inventory containing relative file names, metadata, link destinations and SHA-256 digests. It verifies ownership and rejects group- or world-writable regular package files and managed directories. Use a trusted single-user prefix. A party with the same account can replace files and receipts.

The demo writes private events under the selected session root. Replay reads the selected journal. The portable decision verifier accepts a single local file. Export requires preview and an explicit matching digest. Only synthetic records and fixtures are used in these release checks. Live provider validation still requires separate authorization. [Decision record](../guides/decision-records.md) · [Verifier interface](../guides/ci-and-pi.md) · [Provider contract](provider-verification.md)

All 88 non-development entries in the lockfile declare a license. The counts are 38 MIT, 37 Apache-2.0, 11 BSD-3-Clause, one Unlicense and one 0BSD. This inventory is derived from local lockfile metadata. The project manifest has no license declaration and the source root has no project license file. The project's license decision and dependency notice/redistribution review remain open before public distribution.

## Verify the release packet

Keep the tarball and its adjacent `.sha256` file in the same directory. Compare the digest with the separately recorded release receipt. An unsigned checksum verifies integrity against that reference.

```bash
shasum -a 256 -c quorum-0.8.0-rc.1.tar.gz.sha256
```

From the Git checkout, pass the recorded hash as the third argument to `bash test/check-archive.bash v0.8.0-rc.1 ../quorum-0.8.0-rc.1.tar.gz SHA256`. This checks the annotated tag, embedded commit and a byte-identical independent archive. The post-tag receipt sits alongside the release evidence in the checkout. Signing and cross-environment reproduction are open gates.
