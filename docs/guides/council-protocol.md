# Council protocol · v2

Each session freezes three distinct seats, their model IDs and prefixes, the local permission for built-in checks, and lifetime call and floor budgets. Private investigations in this release consist of independent model ballots over each peer’s own history. Repository access is a later milestone.

## From a question to a verdict

- A ballot batch starts with a three-call reservation. Every seat must respond, including peers who abstain. The clerk records all outcomes in roster order. A timeout, invalid ballot or provider failure names the missing peer and closes the batch without a grant.
- Only a valid bidder can receive the floor. The local precedence is objection, invited peer, address, ordinary request. Fewer prior grants and then seat order break ties. The recorded grant includes its precedence class, prior grant count and seat position. An optional Jev arbiter can return nobody. An unanswered request prevents adoption.
- The speaker can use a standalone `@ask Lin Which input fails?`, `@handoff Ren`, or `@proposal firstOr.length`. The yield commits the question and proposal together with the handoff. With no separate handoff, a question invites its addressee. An invitation creates no obligation to speak.
- A ballot with `intent: abstain` may carry a separate decision vote of `adopt`, `revise`, or `abstain`. A missing vote is neutral. Votes only count from the closing batch and refer to the proposal current when that batch opened. Two of three matching votes are required. A tie, no proposal, or an unfinished objection leaves the verdict undecided.
- The host can observe the fixed truthiness example and, for the exact recorded `firstOr.length` proposal, run `@check firstOr.length`. The three cases check an empty array and present zero and false values. The operator must grant fixture access. Every new proposal invalidates earlier evidence. The built-in candidate requires a passing check for adoption. Other proposals are advisory peer judgments, labeled accordingly.
- A verdict records the outcome, reason and event numbers for the exact proposal, ballots and available check. It authorizes no repository change. Reaching a budget pauses the session with its reason.

## Events, time and recovery

New events carry `v: 2`, a monotonically increasing `seq`, and `roundId`. The round ID is the sequence number of the ballot reservation. Before the first batch or at a new topic it is zero. The reader accepts the unversioned 0.1 prefix; a journal can move forward to v2. Unsupported versions, gaps, a version downgrade inside the log, stale round IDs, ineligible speakers and inconsistent verdicts fail replay. This format detects structural inconsistency. The journal has no signature or tamper-proof storage.

The host allows 60 seconds per ballot or speech and 30 seconds for arbitration. After a deadline or completion it closes the request’s cancellation signal. Late ballots cannot alter the persisted batch, and late text cannot append to a subsequent speaker’s turn. Replay reads events without contacting a provider, invoking an external arbiter, or executing the fixture. For a local grant, it checks the stored result against the frozen policy.

| Last durable state | Resume behavior |
| --- | --- |
| Completed decision or exhausted budget | Show the recorded outcome without appending a new event or spending another call. A new live topic explicitly reopens discussion within the original budget. |
| Complete ballot batch | Continue arbitration from that batch. Reuse prior ballots and their reservations. |
| Operator pause or completed yield | Begin the next round with the stored invitation, questions, votes and budgets. |
| Partially completed provider operation | Log an interruption, retain consumed reservations and partial transcript, and start a fresh round if budgets allow. The outcome of a remote request at crash time can be unknown. |
| Hard process kill with a stale writer lock | Inspect the recorded PID before clearing the lock. Automatic stale-lock recovery and signed records remain future work. |

## v0.2 handoff to v0.3 (historical)

The v0.2 host had explicit proposals, scoped evidence, quorum rules, order-independent floor assignment, and read-only replay. That release accepted a topic string and has two built-in fixture actions. It has no repository diff input, scoped file manifest, sandboxed project-check runner or patch export. The next acceptance case should review a selected diff read-only, identify one issue with evidence, return a proposed patch, and leave the working tree unchanged. Qualify a single explicitly authorized check in a process sandbox before expanding the check surface. Test denial, path boundaries and retention with isolated harmless fixtures.
