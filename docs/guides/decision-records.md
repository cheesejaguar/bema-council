# A local decision record

Quorum keeps the full council journal private. A portable record shows how the council reached a decision through proposals, objections, checks and votes. The artifact is one UTF-8 JSON file. Opening a session, running a council or replaying a journal creates no export.

## Try it locally

From the extracted source, use Node 22.19 or later. This walkthrough needs no dependencies, account, credentials or network. Run these commands in the same shell.

```bash
work=$(mktemp -d)
session=$(node src/cli.ts demo --allow-fixture --root "$work" | sed -n 's/^Session  //p')
node src/cli.ts record preview "$session"
```

Read the field inventory and the JSON. The preview includes a ballot where a peer requests an objection, the floor grant for that objection, a replacement proposal, a passing check, and a verdict that references the check. Copy the 64-character **Approval SHA-256** from the preview.

```bash
approval='paste the displayed 64-character digest here'
node src/cli.ts record export "$session" --approve "$approval" --out "$work/decision.quorum.json"
node src/cli.ts record replay "$work/decision.quorum.json"
```

The installed CLI uses the same arguments after `quorum`. The alias `quorum replay NAME.quorum.json` also reads a portable file. `quorum replay SESSION_DIR` remains the private full-journal replay. To try the reader directly on the shipped synthetic example, run `node src/cli.ts record replay evidence/v0.6-demo.quorum.json`.

## What the recipient learns

| Export fields | Meaning |
| --- | --- |
| `format`, `version` | Identify the finite v1 JSON schema. |
| `entries[].id` | A consecutive record-local ID, starting with `n1`. The original session UUID, event numbers, filenames and times are omitted. |
| `kind`, `status` | Fixed categories for a topic, ballot, proposal, objection, evidence, check or verdict. Ordinary discussion text never becomes a category. |
| `links[].relation`, `links[].id` | Typed references to preceding entries in the same topic. A floor grant points to the requested objection. A proposal can point to its predecessor and to the granted objection from the same turn. |
| `votes` | A ballot's counts for adopt, revise, abstain and unrecorded. An abstention from seeking the floor alone does not supply a decision vote. |
| `sha256` | SHA-256 of the canonical compact UTF-8 representation of `format`, `version` and `entries`, in that order. This digest binds local export approval. Export also prints a separate SHA-256 over all file bytes, including whitespace and the embedded checksum. |

A verdict points to its closing ballot, proposal and recorded decision check when available. Topic objection and evidence links show what was recorded in that topic. They do not establish that every objection persuaded the voters. In a scoped repository review, the file also distinguishes a static fallback finding from an observed bundled comparison. Private names, paths, source hashes, code, examples and raw values stay in the journal. A recipient can verify the event relationships; assessing the original source claim requires separately authorized access to its evidence.

The preview sends the field policy and approval digest to stderr and the exact export bytes to stdout. It writes no preview state. Export re-derives the record and checks the digest. If the visible decision changes, preview it again. A change confined to omitted private metadata can leave the export identical. Counts, coarse finding categories and outcomes can themselves be sensitive; review these before choosing a destination.

## Storage and verification

Export requires an existing local destination directory outside the source session and, for a repository review, outside its recorded checkout. It writes a private staging file, syncs it, then creates the final name exclusively by hard link, removes the staging name and syncs the directory. Existing names, including symlinks, are refused. Choose an operator-controlled filesystem that supports hard links. No external sharing action is part of these commands.

The reader accepts the canonical schema and checksum, verifies backward references, topic boundaries, vote bounds, decision-check links and verdict quorum, and renders a plain terminal timeline. The artifact contains no markup, script, embedded resource or external reference. A checksum detects accidental changes. Anyone able to create a new internally consistent record can also calculate a new checksum; authorship requires independent provenance.

Preview accepts a read-only snapshot of up to 8,192 journal events, with a 512 KiB per-event limit and 16 MiB total. The portable file is limited to 4 MiB and 4,096 entries. Source events must be regular single-link files. The standalone reader likewise accepts a regular single-link file. A paused session or an older session without a recorded verdict is reported accordingly.

The compatibility gate ran the actual archived v0.1.0, v0.1.1, v0.2.0, v0.3.0, v0.4.0 and v0.5.0-rc.1 demo producers. It compared preview and export byte for byte, removed each private journal, and replayed the portable file with Linux socket creation and connection blocked. [Compatibility receipts](../../evidence/v0.6.0-rc.1-compat.txt)

## Verify from CI or Pi

The [v0.7 verification workflow](ci-and-pi.md) reads an already-exported file and emits a versioned JSON summary of its checksum and verdict counts. It includes one offline CI fixture and one operator-invoked Pi command.
