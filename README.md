# Bema

**Three coding peers review one change. Only one has the floor.**

`return items[0] || fallback` looks reasonable until the first item is `0`. In Bema’s offline demo, Ada proposes that line, Lin objects with a counterexample, and Ren asks for three tests. You can follow the handoffs live, then replay the exact proposal, ballots, and check behind the verdict.

![Four frames from Bema’s offline terminal demo. Ada hands the floor to Lin, Lin objects that zero is a valid value, and Ren checks empty, zero, and false.](evidence/bema-demo.gif)

## Try it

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

## Review a diff

From the checkout, install the `bma` command into a local prefix with Bash, Node and npm:

```bash
BEMA_PREFIX="$PWD/.local" bash install.sh
```

Try the read-only review on a disposable Git fixture. This example also uses Python 3.

```bash
sample=$(python3 test/review_fixture.py --path)
./.local/bin/bma review --repo "$sample/checkout" --diff "$sample/change.diff" \
  --file src/retry.ts --check fallback-zero --patch
```

Look for **Verdict  revise** and the file and line where the change turns a valid zero into the fallback. For your own checkout, supply its path, a saved Git-format diff, and the files you want reviewed. The current offline check covers a narrow JavaScript/TypeScript fallback pattern and can abstain. The optional patch is saved in the session for you to inspect. [Review scope and checks](docs/guides/diff-review.md) · [Upgrade and uninstall](docs/releases/packaging.md)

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
