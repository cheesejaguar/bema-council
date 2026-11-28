# Read-only repository review · v0.3

Quorum accepts a saved Git-format text patch and a checkout containing its postimage. This supports staged, unstaged, or commit-to-commit patches when the selected files match. The byte comparison verifies file content. It does not establish commit ancestry, authorship, or intended behavior.

## Input contract

- Give `review` one `--repo`, one `--diff` and one to four distinct `--file` arguments. Each file must occur exactly once in the patch. Paths are literal, relative JS/TS source paths with ASCII letters, digits, slashes, dots, underscores or hyphens. Hidden and parent components are excluded.
- Use an existing regular `.diff` or `.patch` file. Each section needs Git’s same-path header, an `index` line with two blob IDs and regular-file mode, and one or more unified hunks. Full blob IDs give the strongest identity check. Abbreviated IDs of at least seven hex digits are checked as prefixes. The receipt records the full computed identities and a SHA-256 of the supplied patch.
- The host checks the patch scope before opening any selected source file. It validates the new lines against the checkout, reconstructs the preimage, and checks both Git blob identities. A mismatch aborts before session creation. Capture supports SHA-1 and SHA-256 blob formats.
- The patch limit is 96 KiB. Each preimage and postimage is limited to 64 KiB, with a maximum line length of 2,000 UTF-16 code units and at most 12 supported findings. Use LF-terminated UTF-8 text. Binary changes, renames, creations/deletions, mode changes, symlinks, submodules and combined diffs require another workflow.
- The reader uses regular non-hardlinked files, checks canonical paths and file identity, and opens the final component without following symlinks. Linux additionally checks the opened file descriptor’s resolved path. Capture requires a stable checkout.

## Analysis and checks

The offline reviewer parses each selected file using the pinned TypeScript syntax parser in Quorum’s installation. It compares unique named top-level functions whose only statement returns a parameter with a positive integer fallback. It reports a changed operator from nullish coalescing to logical OR on a changed line with the same parameter and fallback. Explicit types must admit a numeric input under the supported primitive/union rule. JavaScript and untyped inputs receive a conditional behavior finding. Other syntax can still be presented as scoped excerpts; the council abstains when the rule has no finding.

Ada records verified scope and excerpts. Lin raises an objection with a path, old/new line and expression. Ren distinguishes the observed change from the application’s intended contract. Two revision votes request a human decision. These three local roles are deterministic rules. They perform no model inference.

`--check fallback-zero` permits a bundled worker to compare both operators on the value zero. Only bounded integer fallback literals enter the worker. It runs once with a cleared environment, restricted Node file permissions, code generation from strings disabled, no child-process grant, a 32 MiB heap limit and a 2.5-second timeout. This worker is trusted fixed code. Running project-provided tests or arbitrary commands would require a different sandbox and authorization.

## Outputs

A fresh private session goes under the OS temporary directory, or an existing external directory selected with `--root`. Scope, blob identities, short excerpts, findings, and authorized observations are saved in the session header. `replay DIR` and `resume DIR` use that snapshot and do not reopen source files or rerun checks. Locations in the receipt refer to the captured postimage. Copy the session to durable private storage outside the checkout if needed.

`--patch` explicitly requests an unapplied draft in `SESSION/proposal.patch`. The generator restores only the identified operator tokens, with context hunks. It creates the file exclusively in the new session. An unmatched review produces no patch. The draft is available for human inspection even if the operator pauses discussion.

The review entry point performs no Git operation. It checks the repository marker’s type without reading Git configuration or the index. It never loads a project tsconfig, plugin, module, hook, external diff, text conversion, clean/smudge filter, pager, or filesystem monitor. The selected files and saved patch are the content inputs. Use a trusted Quorum installation. Ordinary filesystem access, local session storage, and the caller’s runtime remain part of the trust boundary.
