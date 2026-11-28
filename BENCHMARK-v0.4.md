# v0.4 design • Does peer review improve the verdict?

The v0.4.0 [offline harness and reproduction guide](BENCHMARK-RUN.md) implement the development side of this protocol. The following design also governs a future authorized blind evaluation. The v0.3 fixture establishes that the review, objection, check and replay paths work. No holdout has been collected or frozen, no model evaluation has run, and no provider spend is authorized.

## Tasks and answer key

Use GitHub ReviewBench on the development side to calibrate the meaning of correctness (logic and behavior) and reliability (error handling, failure paths and concurrency), the specificity of a finding, and the treatment of valid findings beyond a reference list. Two human reviewers independently label a finding as true, relevant to the diff and material to its stated contract. They match reports by root cause, trigger, effect and supporting source span. They reconcile disagreements with a third reviewer. Preserve each original judgment and report agreement. Use the public examples and rubric for development only. [ReviewBench methodology](https://github.com/review-bench/ReviewBench/blob/main/docs/METHODOLOGY.md) · [GitHub’s description](https://github.blog/ai-and-ml/reviewbench-an-open-benchmark-for-ai-code-review/)

A separate curator prepares a private holdout of benign tasks with an explicit behavior contract, bounded source context, before/after text and independently reviewed labels. Include clean changes that merit abstention, single defects and changes with multiple independent defects. Possible families include numeric defaults, boundary validation and a state transition that mishandles a timeout. Exclude exploit and security tasks, secrets, and tasks requiring external services or executing submitted code. A trusted, preapproved fixture can supply a small observation in the common evidence packet. All arms receive identical observations. No arm gets a shell, repository write access or additional retrieval.

Assign whole repositories and task-template families to a single split. Check for exact and near-duplicates across development, holdout and public examples, including renamed variants with the same mechanism. Reject overlap before tuning. Record provenance and exclusions. Keep holdout inputs, expected issue IDs, clean labels and scoring examples outside the development corpus. A curator keeps the gold key outside the participant and final-adjudicator contexts.

Before unsealing, publish nothing and checkpoint a local immutable manifest with SHA-256 values for task inputs, answer key, scoring rules, split assignment, arm settings, prompts, sampling plan and evaluator revision. Store the withheld answers separately. Use development estimates of paired disagreement and clustering to select the sample size for 80% power at a two-sided 5% level for a 10-percentage-point paired improvement. Record the resulting task and independent cluster counts, assumed effect, seeds and test before the first holdout run. An infeasible sample yields an explicitly exploratory result. Any tuning after the holdout is opened requires a fresh holdout for the next confirmatory claim.

## Arms

| Arm | What participants do |
| --- | --- |
| Council | Each seat independently records its initial findings, then participates in bounded peer turns that can include a handoff, objection or abstention. A final adjudicator issues the verdict. |
| Matched independent review | Use exactly the council's seat count, pinned model revision, source packet and initial instructions. After the private first pass each seat privately self-checks in the matching call slots. No seat sees another seat's findings or messages. The identical final adjudicator chooses from the resulting candidates. |
| Strongest single reviewer | Select the strongest appropriate single-agent configuration on development data, lock it, and give it the common evidence and full per-task cap. |
| Independent best-of-N | Produce N independent complete reviews. A locked selector chooses one complete answer. Charge both reviews and selection to the cap. Choose N on development data. |
| Two-pass review | A single reviewer examines the change, then independently revisits its own draft under a fixed critique prompt and returns a final review within the same cap. |

The primary test of peer interaction pairs the council with matched independent review. Both arms use the same model snapshot for every seat, same initial sampling settings and seed where supported, identical per-seat and total call/token/spend limits, source context, check observations, deadline, parallelism allowance and final-adjudicator budget. Hold the final adjudicator's model, prompt, input format, output limit and decision rules fixed. Give it the same source packet, then anonymized candidates and supporting evidence in a reproducible shuffled order. Strip arm names, speaker identities and discussion transcripts. Preserve candidate provenance separately for scoring. Only the council's reviewers receive peers' messages during review. A matched mixed-model roster can be a separately declared secondary experiment.

Fork the same persisted first-pass outputs into the two primary arms to pair initial hypotheses. Account for that prefix at its full per-arm cost and report actual shared execution cost separately. If a provider cannot reproduce identical seeds, this fork still yields identical starting findings. Record both branches' own wall time plus first-pass time. Keep all arm artifacts isolated. Rotate run order within task and repeat only with preregistered seeds and retry rules.

## Scoring and attribution

Primary outcome is task success. On a changed task the verdict must identify every gold correctness/reliability defect, with its material effect and valid source evidence, and adopt zero false findings. On a clean task it must return an explicit no-finding verdict. A timeout, malformed response, missing verdict or exhausted budget counts as a failed task. Council abstention on a task with a defect is a miss. Have independent human judges score anonymized verdicts without seeing the arm, transcript or other judges' labels.

Record grounded precision and recall against the frozen key. Have the judges separately assess deduplicated novel findings pooled from all arms, including true findings outside the key. Report augmented precision and recall for all arms using that same augmented key. Show false positives on clean tasks, abstentions, severity and per-family outcomes. Preserve the frozen primary result.

Assign stable candidate IDs and a shared canonical issue ID after blinded scoring. At each objection capture the pre-objection candidate disposition, target ID, objecting event ID, the evidence supplied, and an explicit accept, reject or restore decision. Keep the immutable private first-pass set and final adopted set. Count each issue once per task and arm.

| Measure | Numerator and denominator |
| --- | --- |
| Correct findings lost | Correct issues raised in any initial private pass and absent from the final verdict, divided by all distinct correct initial issues. |
| Correct findings rescued by objections | Correct issues explicitly restored from a rejected or dropped state via a linked objection and retained in the final verdict, divided by distinct correct issues in the rejected or dropped state during deliberation. Count correct issues first introduced by an objection in a separate row, with their own count and retention rate. |
| False findings adopted | Distinct final adopted issues judged false, divided by distinct final adopted issues. Also report false issues first raised privately, introduced during peer turns, or introduced by the final adjudicator. |

Record counts and denominators alongside rates. A zero denominator is undefined. For independent arms mark objection-specific measures inapplicable. Report other lost and newly discovered correct findings in all arms. An event chain supports attribution to a recorded decision. Estimating an effect of peer access requires the paired arm comparison.

## Budgets, timing and reporting

Before a run, freeze exact model identifiers, prices, routing/fallback settings, output and context limits, maximum calls, retry schedule, per-task ceiling and total authorized ceiling. Reserve enough for final adjudication in both primary arms. Charge every call including retries, failed calls and final selection where billed. Log input/output tokens, provider-reported cache reads/writes, reported spend, estimated spend and currency in separate fields. Unknown amounts stay null. Measure monotonic end-to-end wall time, timeouts and per-phase latency. Keep estimated prefix reuse separate from measured cache activity.

Use matched spend caps for the primary view and present actual realized spend by arm. Prespecify an additional common-deadline view from development timing, using the same adjudication reserve and timeout scoring. Report paired differences in task success with 95% intervals from a paired cluster bootstrap resampling entire repository/template groups; keep all seeds from each task together. Report each arm's sample and cluster sizes, wins/losses/ties, micro/macro finding metrics, cost per successful task and median/p95 latency. Show comparisons to each locked baseline and the separate strongest-baseline comparison. The roadmap's 10-point improvement is a decision target. Small or uncertain differences require a narrower claim or more evidence.

Keep a private raw run ledger with task and configuration hashes, arm, seed, seat, phase, event/parent IDs, candidate IDs, spans, disposition, final verdict, blinded labels, usage, costs, timestamps and errors. Deliver the manifest, run ledger, scorer version, per-task paired table, aggregate table and a failure analysis including negative results. Archive fixture-only harness checks separately. Release of results, paid runs and access to provider accounts each require explicit authorization.
