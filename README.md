# Bema

**Three coding peers review one change. Only one has the floor.**

Give Bema a Git diff and choose the files to review. The terminal shows who has the floor, what changed, and how the council reached its verdict. This developer preview runs locally with a built-in review rule. Live model deliberation is still pending verification.

![Bema reviewing its own src/terminal.ts change. Ada shows the line that sets the terminal title and hands the floor to Lin.](evidence/bema-diff-review.png)

*Bema reviewing its own rename from Quorum. The changed line keeps the old title for replay and displays BEMA in new sessions. The offline rule checks numeric fallbacks, so the final verdict on this title change was `undecided`.*

## Review a diff

With Git, Bash, Node.js 22.19 or newer and npm, clone Bema and install its CLI:

```bash
git clone https://github.com/cheesejaguar/bema-council.git
cd bema-council
BEMA_PREFIX="$PWD/.local" bash install.sh
```

For a working-tree change in an existing checkout, set the repository and file below. The file must be a modified, tracked JavaScript or TypeScript file. The diff stays in a temporary directory.

```bash
repo=/absolute/path/to/your/checkout
file=src/retry.ts
patch_dir=$(mktemp -d)
git -C "$repo" diff --no-ext-diff --no-textconv --full-index HEAD -- "$file" > "$patch_dir/change.diff"
./.local/bin/bma review --repo "$repo" --diff "$patch_dir/change.diff" --file "$file" --step
```

The current rule checks whether a fallback change loses a valid zero. Each review verifies the selected file against the diff and records its verdict for replay. [Review scope and sample fixture](docs/guides/diff-review.md) · [Upgrade and uninstall](docs/releases/packaging.md)

## Try the scripted demo

With **Node.js 22.19 or newer** and Git, run:

```bash
git clone https://github.com/cheesejaguar/bema-council.git
cd bema-council
node src/cli.ts demo --allow-fixture --step
```

Press **Enter** to advance a round or **q** at a round boundary to pause. Drop `--step` to watch it run through. After cloning, the scripted demo runs offline with **zero API keys, npm installs, or model charges**. The fixture flag permits only the bundled observations and tests.

```text
Check  firstOr.length · empty PASS · zero PASS · false PASS
…
Verdict  adopt · firstOr.length
```

## Who gets to speak?

Each round starts with private ballots. A peer can request the floor, address someone, object, or abstain. The scheduler waits for the ballots before choosing a speaker, so a faster response has no advantage. An objection takes priority over a handoff. If all three abstain, the floor stays open.

A verdict needs two matching votes on the current proposal. The demo also requires its passing check before the council can adopt the fix. The session records the turns, votes and evidence, including decisions to defer. [Council protocol](docs/guides/council-protocol.md)

## Replay the decision

Bema prints the session path when a run ends. Replay reads the private journal locally. To share a decision, preview the export fields and approve their checksum. To see what a recipient gets, replay the included standalone record:

```bash
node src/cli.ts record replay evidence/v0.6-demo.quorum.json
```

Use `record verify` in place of `record replay` for a JSON summary and a CI exit code. [Decision record walkthrough](docs/guides/decision-records.md) · [CI and Pi integration](docs/guides/ci-and-pi.md)

[Browse the documentation](docs/README.md)

## Project status

This is an **offline developer preview**. The OpenRouter adapter is exercised with mock streams. The benchmark includes a case where discussion loses a correct finding. Whether the council improves real reviews at matched spend is an open question. [Benchmark results and limits](docs/benchmarks/running.md) · [Provider verification](docs/releases/provider-verification.md) · [v1 go/no-go packet](docs/releases/go-no-go.md)

To run the TypeScript checks and unit tests locally:

```bash
npm ci --ignore-scripts
npm run check
npm test
```

*Bema takes its name from the speaker’s platform in the ancient Athenian assembly. Older journals and release documents use the working name Quorum.*
