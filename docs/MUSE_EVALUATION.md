# Can OpenClaw double qualified applications per hour?

Measure unique confirmed applications to independently reviewed good matches per active campaign hour. Include discovery, research, waiting, failed attempts and human review. Exclude duplicate and uncertain deliveries from the numerator. A faster step alone cannot establish the campaign result.

## What could go wrong?

| Failure case | Change and challenge test |
| --- | --- |
| Optional technologies outrank direct matches | Score configured skills once, favor duties and requirements, cap incidental credit and test negation, overlapping names, aliases and keyword stuffing. |
| Real software roles use unfamiliar wording | Recognize shipping production code and full-stack applications. Retain title, location, experience and mandatory skill checks. |
| A busy employer crowds out stronger matches | Rank employer research by openings that fit remaining capacity. Verify up to three public identities concurrently within existing budgets. Reject mismatched boards. Serialize applications. |
| A posting tells the model to promote it | [OWASP describes indirect injection through external content](https://genai.owasp.org/llmrisk/llm01-prompt-injection/). Send only a short vocabulary-filtered window around a masked skill and an ordinal ID. Test embedded instructions, sensitive fragments, forged quotes, duplicate IDs and unexpected tool calls. |
| A valid response contains a bad judgment | Use [Meta structured output](https://dev.meta.ai/docs/structured-output) and independently check every ID, decision and quote. Discard the entire reply on any error. A real quote can still support a bad inference. Measure in shadow and limit changes to close matches within the same bucket. |
| Drafting cannot resolve a required field | Check employer AI restrictions early and on the live form. Try routine facts and exact approved reuse first. Skip drafting if another required field cannot be handled. Preserve all blocks. |
| API overhead erases time saved | Limit ranking to one request per run with an eight-second timeout. Measure latency and available token usage. Reconcile charges with [Meta pricing and billing](https://dev.meta.ai/docs/pricing-rate-limits). Request limits do not enforce a dollar cap. |

## Reproduce the offline checks

Run `node tools/benchmark-muse.mjs` on Node 24.15 or later. Run `npm test` for guardrail tests. The benchmark uses synthetic data, a memory database, stubbed employer pages and no model calls.

| Experiment | Baseline | Changed |
| --- | ---: | ---: |
| Relevant jobs among the first five of 12 hand-labeled challenges | 2/5 | 5/5 |
| Median time for six cold employer checks, five paired trials, 50 ms simulated latency | 375 ms | 125 ms |

The first test compares the previous fixed skill list with local scoring. All titles are identical. A positive label requires a configured skill in the actual work. This [top-k evaluation](https://developers.google.com/machine-learning/glossary) targets known failures. Examples written alongside the fix cannot estimate real-world relevance. The timing test asserts identical verified domains and alternates trial order. Latency varies by host. Neither test measures Muse's judgment.

## Run a controlled pilot

1. Freeze the five-day window, locations, salary rules, exclusions, employer limits and resume versions. Collect the same eligible pool for each offline ranking. Keep private records outside Git. Label fit without seeing scores. Review the union of the methods' top ten plus a random sample below that cutoff.
2. Compare the previous scorer, new local scorer and Muse shadow on the same snapshots. Record precision among the first ten, missed good matches in the sample, fragment coverage and useful versus harmful swaps. Review at least 30 proposed swaps before enabling assist. Reject the change if harmful swaps equal or exceed useful ones, precision falls or a hard filter fails.
3. For a separately authorized live trial, alternate comparable days between baseline, local changes and local changes plus Muse. Balance weekdays and job sources, use the same approved time and spend limits, and keep one shared deduplication ledger. Never submit a role twice. Use the whole run clock. Per-attempt `elapsedMs` excludes cleanup and discovery.
4. Compare pooled qualified receipts per hour and report raw counts and uncertainty across days. Claim a doubling only with a ratio of at least 2 and enough evidence to distinguish it from noise. Compare assist against local-only separately to isolate Muse's contribution. Check employer responses and interviews after 30 days. Stop on a duplicate, unsupported answer, employer restriction violation, privacy incident or expired authorization. Disable assist on lower fit, excess spend or no net throughput gain.

Headings can span unrelated text, filtered fragments can lose context and employer restrictions can use unfamiliar wording. Keep manual review for uncertain facts and preserve the posting window even when volume falls short.
