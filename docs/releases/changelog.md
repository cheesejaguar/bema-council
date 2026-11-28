# Changelog

## Unreleased

- The project is now Bema. Install the `bma` command or upgrade an existing Quorum prefix. Existing `quorum` commands, sessions and portable records remain supported.

## 0.9.0-rc.1 · 2026-11-28

- Fixed a late journal-sync error that could overwrite a published verdict and cause three extra mock requests on restart. A writer stops on storage errors; incomplete provider-check sessions retain their reservations and inspection remains available.
- Private and portable replay reject repeated verdicts for the same closing ballot. A complete closing ballot can still produce its missing verdict locally.
- Added executable storage-error, CLI/schema and pinned-archive downgrade qualification. The v1 decision packet records outstanding native, independent, human and authorization gates.

## 0.8.0-rc.1 · 2026-11-28

- Added verified rollback to a retained release and uninstall of the active, unchanged release. The installer checks ownership and contents and preserves sessions and inactive versions.
- Added an offline native installer matrix, checksummed release verification, and executable process-death tests for the final verdict. The local Linux RC has separate gates from public beta.

## 0.7.0-rc.1 · 2026-11-28

- Verify one local decision file with a versioned JSON summary and four documented exit codes. The local CI fixture and optional Pi slash command exercise the same contract.
- Reject stale objection links and incomplete proposal chains even when a file carries a recomputed checksum. Earlier portable records keep their v1 format.
- Count the proposed provider-check prefix offline and reconcile its new token limits with the conditional spending ceiling. Live qualification is pending.

## 0.6.0-rc.1 · 2026-11-28

- Added an on-demand field preview and explicit, checksum-bound local export of a structured decision record. Export creates one new private JSON file and leaves the journal intact.
- Standalone replay verifies the checksum, finite field schema and linked objections, proposals, evidence, checks, ballots and verdicts. Old journals without a verdict retain that distinction.
- Verified disclosure boundaries with synthetic canaries and replayed logs produced by six archived versions with sockets denied. The v0.5 provider qualification gate remains open. [Walkthrough](../guides/decision-records.md)

## 0.5.0-rc.1 · 2026-11-28

- Added a no-key Pi provider check with durable run and physical-dispatch spend caps, pinned mock routing, conservative settlement, and a separate cache receipt. Unqualified live routes fail closed. Historical sessions remain replayable.
- Added crash/restart, duplicate settlement, cancellation, truncated stream, usage anomaly, hidden retry and route/prefix regressions. The installer recognizes and orders release candidates.
- The candidate has been exercised with synthetic streams only. A separately authorized capped live smoke remains the final v0.5 gate. [RC contract](provider-verification.md)

## 0.4.0 · 2026-11-28

- Added `benchmark freeze`, `run` and `verify` for versioned synthetic development suites. Each run checks the pinned inputs, evaluator, scorer, split boundaries and budgets.
- Added paired council and independent review, a fixed single reviewer, best-of-three and two-pass review. The raw ledger links objections to finding dispositions. A separate scorer reports correct findings lost or rescued, false adoptions, invalid replies, explicit abstentions and timeouts.
- The release packet includes a reproducible fixture run, measured local timing, simulated usage, regression tests and an offline installer/upgrade check. External validity and live-provider performance await a separate blind evaluation.

## 0.3.0 · 2026-11-28

- Added offline `review` for an explicit Git checkout, saved unified diff and one to four selected regular JS/TS files. The host verifies hunk coordinates, postimage content and both Git blob IDs without invoking Git in the checkout.
- The council reports source evidence for a narrowly defined fallback behavior change and abstains when its rule finds nothing. An optional isolated, numeric-only check compares zero handling. An explicit `--patch` can save an unapplied correction outside the checkout.
- Review journals preserve the verified scope and observations for replay and resume. The release includes headless and PTY checks, malformed-input coverage, controlled Git helper fixtures, and installed-CLI smoke verification.

## 0.2.0 · 2026-11-28

- Peers can address a concrete question, record a proposal, and vote on it independently of claiming the floor. The closing verdict links the proposal, ballot batch and applicable check.
- The offline demo replaces a truthiness shortcut after an objection. With fixture permission, Quorum actually runs the fixed length implementation on empty, zero and false examples. Without permission it records an undecided verdict.
- New journal records carry a schema version and round identity. Replay checks floor ownership, local arbitration and verdict provenance. Legacy journals remain readable. Completed resume and recovery from a committed ballot batch avoid duplicate work.
- The host expires late provider responses, records incomplete ballot batches, preserves reservations and discards stale speech callbacks.

## 0.1.1 · 2026-11-28

- `quorum --version` and `-V` identify the active installation.
- `bash install.sh --upgrade` recognizes a previous Quorum launcher, stages the new dependencies, checks the CLI and catalog, and switches the launcher atomically. A failed dependency install leaves the prior launcher usable.
- The installer rejects unknown arguments and stages the launcher on the same filesystem as its destination. The offline install test now covers v0.1.0 session replay and resume after upgrade, repeated upgrades, foreign launchers, and an empty-cache failure.

## 0.1.0 · 2026-11-28

- Initial local coding council with three peers, deterministic floor arbitration, streaming terminal, fixture permission, replay, and a credential-free demo. The verified source checkpoint is `8e9f2c320736`.
