# Quorum v0.9 local compatibility contract

This release candidate keeps the v2 private journal, v1 portable record and v1 verifier JSON. A successful command exits 0. General invocation errors, incomplete provider checkpoints and invalid private replays exit 1. An operator interrupt handled during a council run exits 130. The headless verifier has its own four-code contract.

| Interface | Executable checks |
| --- | --- |
| Help, version, offline entry points | `--help` and `-h`; exact package version from `--version` and `-V`; demo, scoped fixture diff review, local model catalog, benchmark run/verify and mock provider-check/spend. Unknown command, missing inputs, headless step mode and unqualified live dispatch exit 1. A real PTY interrupt exits 130 and leaves a replayable session. |
| `record verify FILE` | One JSON line, format `quorum-verification`, version 1. Valid record 0, rejected contents 1, usage 2, unreadable file 3. A valid record can lack a verdict or carry an undecided one. Paths and source text are omitted from the output. [Verifier fields](../guides/ci-and-pi.md) |
| Journal replay and resume | Current entries carry `v: 2`, sequential `seq` and `roundId`. Older unversioned journals remain readable. Replay refuses gaps, unknown versions, stale rounds, and a second verdict for one closing ballot. Completed v0.8 demo replay matches byte for byte. Two resumes preserve the original numbered events. |
| Portable records | A real archived v0.8 producer's export matches the shipped v0.6 demo export byte for byte. Both replay aliases read it. A recomputed checksum cannot admit a second verdict for the same ballot. Records from nine archived demo producers also pass the preview/export/replay compatibility job. |
| Installer ordering | The genuine v0.8 archive upgrades to the candidate. The previous installer used with ordinary `--upgrade` rejects the reverse direction with exit 1 and its version-order diagnostic. The launcher, release inventory and replay stay intact; a subsequent check verifies the active package contents. Explicit verified rollback remains available. [Installer operations](packaging.md) |

CLI spellings, numbers and machine-readable fields above are compatibility commitments for this candidate. The tests pin a prior transcript and export for one known fixture. Other human-readable phrasing and TUI layout may evolve.

## Journal write failures

A journal writer stops at the first failed event write, file sync, rename or directory sync. It closes without appending another numbered event at an uncertain sequence. Recovery reopens the numbered files. An incomplete private temporary file has no decision or budget authority.

For a provider-check session, plain `resume` displays an already completed decision, or finishes a complete closing ballot locally when all three peers abstained from the floor. An incomplete provider operation returns exit 1. Inspect it with `quorum replay SESSION_DIR` and `quorum spend SESSION_DIR`. Pending reservations retain their maxima. A new topic inside that incomplete session is refused. A clean operator pause remains resumable when no dispatch is pending. A completed session can accept a separately requested follow-up under its remaining budget.

If a write failed after the final rename, replay uses the verdict actually present. If the closing ballot is present and the verdict was never published, recovery can derive it. When earlier peer responses were never committed, the record stays incomplete. This release cannot reconstruct a verdict already overwritten by an earlier binary.

The v0.8 reproduction targeted directory sync immediately after publication of event 32. Its catch handler replaced the verdict with an interruption. Plain resume increased captured mock sends from 7 to 10. In the candidate, the same case retains the original verdict and capture stays at 7. A second regression check covers a duplicated verdict with a valid checksum.

## Repeat the qualification

Use the pinned local v0.8.0-rc.1 archive, installed checkout dependencies and Python 3.12+. On the measured Linux host the guard denies sockets before starting each suite. The write-fault preloader runs only in disposable fixture subprocesses.

```bash
PYTHONDONTWRITEBYTECODE=1 python3 test/record-no-network.py \
  python3 test/storage-recovery.py
PYTHONDONTWRITEBYTECODE=1 python3 test/record-no-network.py \
  python3 test/compatibility.py --previous-archive ../quorum-0.8.0-rc.1.tar.gz
PYTHONDONTWRITEBYTECODE=1 python3 test/record-no-network.py \
  python3 test/installer-matrix.py --previous-archive ../quorum-0.8.0-rc.1.tar.gz \
  --cache "$PWD/.npm-cache" --require-no-sockets
```

The storage suite injects ENOSPC and EIO into partial event writes, file sync, rename and directory sync. It records the journal digest and physical mock-send count at the fault, compares balances against independent arithmetic over the durable reservations and settlements, and performs two clean restarts per case. Four cases also inject a second error during restart. Two local Jev fixture cases retain an already-settled unknown charge at its full 800 micro-USD maximum. Tests preserve prior-topic decisions and check both sides of final-verdict publication. Incomplete cases require the documented diagnostic and make no claim about unrecorded votes. OS power failure, damaged storage and external billing reconciliation remain separate gates. [Storage fault receipt](../../evidence/v0.9-storage.json) · [CLI contract receipt](../../evidence/v0.9-compatibility.json) · [Installer receipt](../../evidence/v0.9-installer.json)
