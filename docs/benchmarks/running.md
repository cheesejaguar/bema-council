# Running the v0.4 development benchmark

The CLI scores seven self-authored, synthetic correctness fixtures across five scripted arms. Five cases test review behavior and two calibration cases inject failed final replies. Both groups are development data. The reviewer reads inert text, and each arm receives candidate reports from a local script. The bundled adjudicator adopts the submitted candidates in a seeded order. These choices make the mechanism and the scorer observable. No model chooses a finding in this suite.

## Reproduce a run

Use Node.js 22.19 or newer. The source commands require no npm install, credentials or network.

```bash
node src/cli.ts benchmark run
node src/cli.ts benchmark verify evidence/v0.4-fixture
```

For a newly generated run, replace `evidence/v0.4-fixture` with the printed run directory. A fresh run creates a private directory under the system temporary directory. Use `--root DIR` to choose an existing parent. An installed copy uses the same commands prefixed by `quorum`. The shipped evidence directory belongs to the source archive.

| File | Contents |
| --- | --- |
| `manifest.json` | Schema, arm roster and SHA-256 pins for all four input documents and the validating, executing, adjudicating, scoring and reporting code. |
| `ledger.jsonl` | One row per task and arm. Includes source digest, private candidate IDs, event order, input hashes, outputs, evidence-linked dispositions, final verdict and simulated usage. Candidate IDs resolve to source spans and effects in the pinned scripts. |
| `report.json` | Deterministic task scores, issue labels, results by development group, objection attribution, measured provider calls/spend of zero, simulated totals, paired wins/losses/ties and descriptive cluster resamples. |
| `timings.json` | Observed local monotonic milliseconds for the shared first pass and each branch. The elapsed time covers fixture execution in memory. CLI startup, file I/O, scoring, provider inference and network latency are outside that measurement. |

Verification checks the manifest, reruns the fixed arms, compares the full ledger and report, and checks the original timing rows for internal consistency. Fresh runs should agree byte for byte on the first three files. Runtime varies by host and load. A frozen local manifest can detect drift against a trusted copy. Establish provenance for an independent study through a separately controlled, reviewed commit or signed digest.

## What the fixtures show

The council and its matched independent arm receive the same three private outputs, source packet, model identifier, token/cost/call caps and final adjudicator. Each is charged for the shared prefix, three second-round opportunities and a final decision. The council grants one scripted floor at a time. Independent seats see only their own initial work and private self-check. Other arms use the first seat only, select one complete review from three, or run one seat through two passes. The single seat is fixed for development. Selecting the strongest real single reviewer would require an authorized development evaluation.

| Fixture | Council | Matched independent arm |
| --- | --- | --- |
| Zero disables retries | Drops a correct finding after a peer argues zero means unspecified. | Retains the finding. |
| Minutes to milliseconds | A peer restores the dropped unit-conversion finding with a linked objection. | The private self-check drops it. |
| Closing a closed ticket | Adopts a correct state-transition finding and a false claim about ticket ownership. | Adopts only the correct finding. |
| Preserve an empty label | Explicitly abstains on the clean change. | Explicitly abstains. |
| Inclusive size limit | An objection introduces a previously absent correct finding. It counts as a discovery. | Abstains and misses the finding. |
| Malformed final reply | Invalid response, failed task. | Same injected failure. |
| Missing reply at deadline | Scripted timeout, failed task. | Same injected failure. |

The matched arms each passed 3/7. They disagreed on four tasks, with two wins each. Each had one invalid reply and one timeout. The council lost one of three initially correct findings, restored one of two correct findings dropped during discussion, introduced and retained one additional correct finding, and adopted one false finding. These outcomes are properties of the scripts. They exercise attribution and show why an aggregate tie can hide material differences. [Raw scoring record](../../evidence/v0.4-fixture/report.json)

A changed task succeeds only with all gold findings grounded in the required span and effect and zero false adoptions. A clean task requires an explicit abstention. Invalid and timed-out responses remain in the denominator. Frozen gold uses exact canonical findings; alternative wording and novel issues need a separate blinded human judgment. Undefined rates are recorded as null. A restored correct finding must link to the earlier drop and survive the final decision. Independent arms have no objection denominator.

Usage is simulated from UTF-8 payload size, pinned integer prices in micro-US dollars, and a fixed latency formula. Private batches can run concurrently in simulated time. Floor turns and adjudication are sequential. The common deadline view counts successes within its own frozen cutoff. A scripted timeout represents a missing response and consumes its synthetic call charge. It does not make the host sleep. Whole-suite charged cost counts each arm's prefix; simulated execution cost counts the shared prefix once. Actual provider spend is zero. Provider-reported cache reads are unavailable. The harness refuses an over-budget fixture execution before emitting a run packet. This post-computation check is suitable only for the offline fixture engine.

## Freeze another development suite

Copy the four `src/bench-{tasks,gold,scripts,settings}.json` files to a local directory and edit data there. Keep contract, before/after text and grouping in tasks, reference spans, effects and severity in gold, candidate reports and peer actions in scripts, and model/evaluator identifiers, seed, prices and caps in settings. The runner passes the source packet and candidate data to the arms. Gold is read only by validation and scoring. Candidate spans must match the supplied postimage.

```bash
node src/cli.ts benchmark freeze --suite ./my-suite --out ./my-suite.pin.json
node src/cli.ts benchmark run --suite ./my-suite --manifest ./my-suite.pin.json
node src/cli.ts benchmark verify RUN_DIR --suite ./my-suite --manifest ./my-suite.pin.json
```

Freeze uses exclusive creation. Wrong versions, unknown fields, invalid turn transitions, duplicate IDs, cross-group family/repository overlap and normalized source clones are rejected. The clone check covers whitespace and consistent identifier renaming in these small snippets. Semantic duplicates still require curator review. Only the development and calibration split labels are accepted. A changed input or implementation requires a new explicit manifest.

## Future blind run and v0.5 preparation

A separate curator must create and seal private, benign holdout cases with independently judged labels, remove related templates and repositories, and establish a credible sample size and uncertainty plan. Preregister arms, prompts, model revisions, budgets, eligibility and adjudication before revealing inputs. Keep gold and answer-bearing scripts outside the model runner. Use blinded human judges for alternative or novel findings and preserve negative results. The frozen offline engine executes only development fixtures. A separate provider-backed runner, sealed answer store and independent judgment workflow remain prerequisites. [Study protocol](study-design.md)

The [v0.5.0-rc.1 verification contract](../releases/provider-verification.md) records progress against the following preparation plan. Before the first authorized live call, v0.5 can implement and test hard spend reservations before dispatch, final-adjudicator reserves, a persisted ledger for restart, conservative handling of unknown charges, and a transport that denies every request in offline mode. Extend the existing mock Pi/OpenRouter stream tests with cancellations, partial usage, absent prices and cache fields, retry limits and stable per-seat prefix fingerprints. Add an opt-in smoke command with an explicit total cap, model/route allowlist and redacted local usage receipt. Only the operator's separate authorization of a budget and account scope can start the first billed smoke. Real routing, cache hits, invoice amounts and hosted latency remain unmeasured.
