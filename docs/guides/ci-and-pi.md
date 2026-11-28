# Verify a local decision file

From an extracted checkout, run the verifier directly with Node 22.19 or later. The verifier takes one local portable decision record. It needs neither npm dependencies nor an account.

```bash
node src/cli.ts record verify evidence/v0.6-demo.quorum.json
```

The command writes a single JSON line to stdout. The process exit code matches `exitCode`. In an installed prefix, use `quorum record verify FILE`. Quoting paths with spaces follows the usual shell rules. Use `-- ./-example` or `-- -example` for a filename starting with a dash. Stdin and URL inputs are unsupported.

| Exit | Status | Meaning |
| --- | --- | --- |
| 0 | verified | Canonical record with valid schema, links and body checksum. A valid record can have zero verdicts or contain a revise or undecided verdict. |
| 1 | rejected | Readable input failed record validation, file-type or size checks, or changed during reading. |
| 2 | usage | Expected one local filename. |
| 3 | unreadable | File or directory unavailable, including missing files and permission failures. |

For the archived demo, stdout is exactly this object on one line.

```json
{"format":"quorum-verification","version":1,"status":"verified","exitCode":0,"recordVersion":1,"recordSha256":"292c39f86b866e9b494afc6745d38b3bc1a7ab747d5c70944f278a37b3c9d2ee","entries":12,"verdicts":{"adopt":1,"revise":0,"undecided":0}}
```

Failures include only `format`, `version`, `status` and `exitCode`. Consumers should check the format and version before interpreting the rest. Consumers that require an adopted decision must check the verdict counts separately. The SHA-256 field identifies the canonical JSON body before adding its checksum and export whitespace. A match establishes internal integrity. Authorship, provenance and the correctness of the council's conclusion require separate evidence.

The reader opens one regular, single-link UTF-8 file, up to 4 MiB and 4,096 entries. It checks file identity, canonical bytes, field allowlists, vote counts and typed backward references in each topic. Embedded strings and links stay data. Verification opens no journal and performs no action on the referenced checks or evidence. Source paths, untrusted fields and excerpts are omitted from diagnostics. A kernel or filesystem may update access time on read.

## One offline CI fixture

```bash
bash test/verify-ci.bash
```

This job verifies the shipped v0.6 export and compares every field in its expected summary. A CI runner can invoke it as a shell step; it requires Bash and Node. For an arbitrary operator-selected file, use the CLI directly. No checkout hooks or hosted workflow are required.

## Pi slash command

With Pi already installed, load the extension for one session from a trusted Quorum checkout or installed prefix. Its only registered capability is an operator command.

```bash
pi -e "$PWD/src/pi-verify.ts"
# Or, after installing Quorum into a local prefix
version=$("$QUORUM_PREFIX/bin/quorum" --version)
pi -e "$QUORUM_PREFIX/lib/quorum-$version/src/pi-verify.ts"
```

From the checkout's Pi working directory, type the following.

```text
/quorum-verify evidence/v0.6-demo.quorum.json
```

Pi passes the rest of the line as a literal path relative to its current working directory. Type spaces literally without shell quotes. Use `./-example` for a leading dash. The extension invokes the same local verifier and displays the JSON in one Pi notification. Failures use Pi's error level. The numeric code is in the notification; issuing a slash command leaves Pi running.

The release check loads the extension using Pi 1.7.0's real extension loader and invokes its registered command with an observed UI callback. It checks all four statuses, zero model tools and zero hooks under blocked network and denied Node filesystem writes. This covers the extension boundary. An interactive Pi session, a model and a provider are outside that test. [Pi 1.7 extension API](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/docs/extensions.md)

To repeat the loader check on Linux, point `PI_HOST` at a local copy of the 1.7.0 npm package with its dependencies installed. Run from the checkout with Node 24 and libseccomp available. The extension and record must both be readable. The test disables Pi’s TypeScript disk cache and gives the Node process read permissions only. The [release receipt](../../evidence/v0.7.0-rc.1.txt) records the tested package integrity.

```bash
env -i PATH="$PATH" JITI_FS_CACHE=0 python3 test/record-no-network.py \
  node --permission --allow-fs-read="$PWD" --allow-fs-read="$PI_HOST" \
  --allow-fs-read="$(dirname "$(dirname "$PI_HOST")")" --allow-fs-read=/proc/self/fd \
  test/verify-pi.mjs "$PI_HOST" src/pi-verify.ts evidence/v0.6-demo.quorum.json
```

## Installer qualification

The [v0.8 prerelease packet](../releases/packaging.md) lists measured targets, simulated runtime boundaries and outstanding native beta gates.
