# Provider hardening • v0.5.0-rc.1

## Run the mock check

From a checkout with dependencies installed, use the commands below. The installed CLI accepts the same arguments. The simpler `node src/cli.ts demo --allow-fixture` still runs without dependencies or credentials.

```bash
node src/cli.ts provider-check --run-microusd 50000 --dispatch-microusd 10000
node src/cli.ts spend SESSION_DIR
node src/cli.ts replay SESSION_DIR
```

Use the directory printed by the first command. Each new provider-check session owns one lifetime run budget. A follow-up in that session retains the original caps, reservations, lane identity, call count and history. A separately created session receives its own budget. One million micro-USD equals one US dollar. The defaults represent a simulated $0.05 run cap and $0.01 dispatch cap.

The fixture runs the installed Pi codecs over a supplied in-memory HTTP response. The CLI provides synthetic authentication text and never requests an account credential. Model defaults are Claude Sonnet 4.5, GPT-4.1 mini and Gemini 2.5 Flash. The fixture admits one pinned upstream per model, no fallback or redirect, bounded text output and no tools or plugins. The journal and spend receipt record simulated amounts. The real provider call count and actual spend are zero.

## Admission, uncertainty and restart

Each physical mock dispatch first validates the exact method, endpoint, model, wire routing, output limit and lane. The one-shot transport reserves against the dispatch and lifetime ceilings before dispatch, even with concurrent ballots. Its fixture maximum in micro-USD is 256 plus serialized request bytes plus twice the output-token cap. This is a local tariff constructed for testing. The mock Jev decision costs at most 800 micro-USD. An unitemized Jev response retains that full allowance. The SDK gets zero retries and a second physical send on the same lease is refused. A later authorized round needs fresh funds and remaining calls. From v0.9 onward, incomplete provider-check sessions stop at their durable checkpoint; replay and spend remain available. [Recovery contract](compatibility.md)

The single-writer journal writes each reservation to a new file, fsyncs it, renames it and fsyncs the directory before handing the request to the transport. Exposure equals pending maxima, full uncertain charges and known settled charges. A valid final wire charge rounds up to integer micro-USD. Duplicate identical settlements have no financial effect. Conflicting settlements fail. An over-bound receipt records the amount and stops further admission. The local budget cannot erase a charge already asserted upstream.

A partial stream, transport failure, cancellation after admission, absent/inconsistent billing fields or unresolved interrupted operation retains the full maximum. A completed, explicitly billed zero is valid. Chat requires a stop reason and the SSE end marker. Anthropic requires its stop reason and message-stop event. The RC accepts complete non-BYOK wire accounting. A catalog estimate, an SDK default zero or an ambiguous upstream charge cannot release funds. Remaining uncertainty is visible through `spend`. No background billing lookup or automatic retry occurs.

After a normal restart the ledger is rebuilt from the saved session. After a hard kill, the writer lock may still contain the process ID. Confirm that process has exited before manually clearing that session's stale lock. The recovery test kills a disposable writer after its synced reservation, checks the lock owner, reopens the journal and verifies that the reservation still blocks overspending.

The prefix estimate uses the fingerprint of the model, seat, lane, stable system prompt and prior history. Only an exact match can count earlier bytes as potentially reusable. The receipt reports how many completed replies supplied cache-read counts. A reported zero is preserved. If all counters are absent the total is null, even when the estimate is positive. Mock cache fields verify parsing and provenance. They cannot establish a hosted cache hit or monetary savings.

## Smallest proposed live check for the operator

**Pending the operator's authorization.** No live entry point has been enabled. Scope any future approval to two sequential synthetic inference requests and at most one read-only generation receipt lookup for each ID. A receipt lookup must add zero cost under the approved terms. Unknown costs or missing authorization keep the check closed.

| Control | Proposed enforcement before dispatch |
| --- | --- |
| Route | Use only `openai/gpt-4.1-mini` on the OpenAI upstream with `provider.only: ["openai"]`, `allow_fallbacks: false` inside the provider object, and one identical synthetic `session_id` for both requests. Require supported parameters. Disallow alternate models, BYOK, additional routing, retries, tools, plugins and project input. |
| Caches | Set `X-OpenRouter-Cache: false` on both requests. Reject a whole-response cache HIT. Retain provider-side prefix caching. Session affinity is a routing hint; check the actual upstream on both receipts. |
| Messages | Use the exact synthetic system message and two distinct user tails in `test/cache-prefix-plan.mjs`. Start both requests from that same system message. Keep all other settings fixed. Do not append the first completion. |
| Tokens | Offline GPT-4.1 mini tokenization with `o200k_base` counted 1,548 shared system tokens and 7 tokens in either tail. The 2,048 billable-input ceiling leaves 493 tokens for roles, framing and other billable overhead. Confirm an enforceable upper bound for the serialized request before admitting either dispatch. Limit all billable output, including any hidden tokens, to 64 per dispatch. |
| Spend | Require enforceable all-in prices at or below $0.70 per million input and $2.00 per million output, including cached tokens, with zero other fees. At 2,048 input and 64 output, round up to 1,562 micro-USD per dispatch or 3,124 over two. Reserve 1,600 micro-USD each against the conditional $0.0032 total. The earlier $1.00 input ceiling would allow $0.004352 at these new token bounds. These are admission thresholds, not price quotes. |
| Stop rule | Admit the second call only after confirming the first generation's terminal usage, route, bounds and billed cost, and sufficient remaining reservation. Retain the maximum on ambiguous, missing or malformed billing. Stop on inconsistency or an unenforceable price, token, routing or fee bound. |

Join each terminal response to its read-only generation metadata by generation ID. Check model, `provider_name`, input/output counts, and response `usage.cost` against the receipt's `total_cost`. Check response `usage.prompt_tokens_details.cached_tokens` against `native_tokens_cached` for that generation. Record the two counters independently, preserving an explicit zero and recording absent fields as unknown. Withhold a reconciled result if either side is missing or they disagree. Abort further calls if the route, spend or required receipt cannot be reconciled. A positive, reconciled repeat counter establishes a reported cache read for that call only. Two responses cannot establish typical hit rates, savings, latency improvements or council effectiveness. [Prompt caching and sessions](https://openrouter.ai/docs/guides/best-practices/prompt-caching) · [Provider routing](https://openrouter.ai/docs/guides/routing/provider-selection) · [Whole-response cache controls](https://openrouter.ai/docs/guides/features/response-caching) · [Generation receipt fields](https://openrouter.ai/docs/client-sdks/python/components/generationresponsedata)

The frozen offline tokenization and arithmetic are in [the worksheet receipt](../../evidence/v0.7-cache-plan.json). Run `node test/cache-prefix-plan.mjs /absolute/path/to/js-tiktoken` with a locally staged js-tiktoken 1.0.21. The worksheet only tokenizes text and computes bounds. Actual upstream framing, all-in pricing enforcement, receipts and cache counters require separate live qualification.

## v0.6 opportunities available offline

- Build an export from a copied journal into a distinct private file. Preview exactly which topic text, prompts, source excerpts, local paths, identifiers and usage fields would be shared. Keep the original journal private and intact.
- Use an allowlisted decision record with stable pseudonyms and remapped event references. Preserve the objection, evidence, proposal and verdict chain through redaction. Mark removed evidence explicitly.
- Package a single-file offline replay with local navigation and no remote assets. Test with synthetic sentinel strings in each field, Unicode and terminal controls, then verify the rendered preview and exported bytes omit the selected material.
- Exercise replay with networking unavailable and confirm that exporting or previewing never opens a provider session. Sharing remains a separate user action. Public naming remains open.
