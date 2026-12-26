# Measure discovery and model use offline

Run these commands from the repository root with Node 24.15 or later. They use a frozen screening clock, in-memory SQLite, recorded or synthetic feeds, fake provider replies and simulated receipt transitions. They do not load a runtime, open employer sites or use credentials.

```sh
node tools/replay-batch.mjs
node tools/replay-batch.mjs --reverse
node tools/replay-batch.mjs --forms
node tools/benchmark-muse.mjs
```

The first three commands each print three JSON lines in order. They compare fixed board order, adaptive order, and adaptive order with simulated Muse. All three enforce the date gate. To reproduce the original permissive discovery baseline, run the first command at the replay-only commit c2ce02f in an isolated checkout. Never run an old application launcher.

Each default trial warms the registry with 30 reads, then spends 20 reads against the same 36 synthetic employers. History is identical across arms and excluded from the 20-read evaluation. The reverse trial deliberately flips which employers produce suitable roles. Adaptive discovery probes up to a fifth of the budget on past winners. When none has fresh direct skill evidence, the rest of the budget favors historically cold sources. Labels are synthetic and independent of scoring. They do not constitute a human review of live jobs. The discovery funnel counts local admissions before employer research. The stricter replay metric uses only roles labeled qualified. The top-ten pair gives the number qualified and the actual sample size.

The forms trial gives every ready form one paraphrase of a previously approved experience answer. The local arm simulates drafting and independent review. The assisted arm can match a topic and still requires independent review. Each estimate uses the ceiling of request and response characters divided by four per call. It excludes orchestration, tools, employer research, provider framing and hidden reasoning. It is a payload comparison only. A hold consumes work and never contributes a receipt. Zero receipts yield a null ratio.

## Private snapshots and reports

Pass an explicit snapshot path to `node tools/replay-batch.mjs`. Keep the file outside Git. Follow the shape of `synthetic()` in that file. Provide `clock` as a UTC timestamp, `budget` as a read count, and separate `history` and `current` arrays of board and raw response body pairs. History is screened one day before the clock. Supply labels and simulated outcomes keyed by canonical URL. Use single-page snapshots. Unrecorded requests fail closed. The replay has no access to private application history or employer research. The default snapshots exercise Greenhouse. Separate offline tests cover Ashby, Lever pagination and structured dates.

For new controller reports, pass the same opaque `--batch-id` to related daily-run invocations. It only identifies metrics and grants no authority. The default is the sealed batch ID or the campaign day. Aggregate the individual run reports with `node tools/replay-batch.mjs --reports <run-a.json> <run-b.json>`. Use the full set of reports for one batch. The summary deduplicates local call IDs, per-run funnels and verified destination IDs. It counts blocked questions as a proxy for requests for help. Raw reports remain private.

Missing usage and cost fields stay unknown. Measured amounts cover recorded calls only. Ordinary controller reports cannot observe external assistant usage. To include a separate audited usage export run `node tools/replay-batch.mjs --reports --usage <meter.json> <run-a.json> <run-b.json>`. The meter needs `version: 1`, the matching `batchId`, all `runIds`, a boolean `complete` and an array of additional `calls`. Each call needs a stable provider-local `id`, `runId`, `provider`, `stage`, `model`, one-based `attempt`, `status` and the provider's `usage` object. Use provider `assistant` for orchestration. Exclude prompts and any usage already in the controller reports. Mark complete only when the export covers all otherwise unrecorded work. Without complete coverage and known counts the all-provider ratio remains null. The aggregator cannot reconstruct missing history or authenticate a manually edited report.

## Controls for a future authorized run

- The official publication instant must be within zero through 120 hours inclusive or the shorter configured limit. Exact ATS identity, canonical page, employer and requisition identifier must agree for structured date recovery. Date-only values, edits and activity checks cannot establish freshness. The daily controller rechecks before each submit, including code entry. Uncertain deliveries remain held.
- Fixed order is the default. Set `autonomous.adaptiveDiscovery` to true only for an evaluated policy. Set `autonomous.boardReadBudget` to an integer cap on board requests including pagination. Without a cap the controller can read every due board. Adaptive selection reserves 15% rounded up for new or least recently read sources. Health, cooldowns and first admissions persist locally. Reviewed scopes bypass adaptive reordering. Set `autonomous.dateEvidenceReads` to limit additional structured-page reads per run, eight by default. Zero disables discovery recovery.
- [Muse](MUSE.md) requires matching environment and policy settings for each feature. The default run cap is one ranking request plus two attempts per daily slot, shared across topics, retries and refills. Set `modelAnswers.museMaxAttempts` to reduce the cap. More than one ranking request requires an explicit shared cap and equal `modelAnswers.museRankRequests` and `MUSE_RANK_REQUESTS` values. Other OpenClaw calls keep their own retry and research limits.
- Cache keys cover sanitized content, mode, model, instructions, schema and pinned policy inputs. Only validated classifications and masked quotes are stored. Topic matching also binds the role and answer context. Local code checks the offered candidates on every use. No cached decision grants consent or approves new text.

## Roll back

Set `MUSE_MODE=off` and `MUSE_RANK_MODE=off` to disable both Muse features. Restore fixed order and disable date recovery with `adaptiveDiscovery: false` and `dateEvidenceReads: 0` under `autonomous`. Remove the optional board cap for a full scan. Keep the strict publication gate. For a code rollback, revert the Muse and discovery commits in reverse order while retaining the date guard. Preserve the database, holds and receipts. Changed sources or configuration require newly pinned authorization before live use.
