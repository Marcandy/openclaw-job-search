# Use Meta Muse Spark with OpenClaw

Start with local matching. It costs no API calls. The controller checks routine facts first, then reuses a single approved experience answer when the employer, normalized question, text control, resume hash and facts hash match. It rejects ambiguous matches, choices, consent fields and answers that require truncation. Exact reuse works with Muse off.

## Prepare a private answer

Add a user-approved entry to the version 1 context described in [Autonomous batches](AUTONOMOUS_BATCHES.md). Replace both placeholders with the SHA-256 values from the approved policy for the exact resume and facts files. Supply the private context through `--answer-context-file` or the pinned standing context. Keep it out of Git.

```json
{
  "version": 1,
  "entries": [{
    "id": "example-1",
    "kind": "experience",
    "company": "Example",
    "source": "Applicant review of the attached resume",
    "approvedBy": "user",
    "approvedAt": "2026-12-01T12:00:00Z",
    "uses": ["application"],
    "text": "I led a team through a synthetic migration project.",
    "reuse": {
      "label": "Describe a time you led a team.",
      "type": "textarea",
      "topic": "leadership",
      "resumeHash": "<resume SHA-256>",
      "factsHash": "<facts SHA-256>"
    }
  }]
}
```

Only mark a response approved after the applicant verifies its wording and supporting evidence. A previous submission alone grants no approval. Use `text` or `textarea` and one of `achievement`, `leadership`, `collaboration` or `technical`. Omitting `reuse` keeps the existing background-context behavior. Changing either file invalidates the scoped entry. Omitting the entry disables its reuse.

## Check account access

1. Follow [Meta's Model API quickstart](https://dev.meta.ai/docs/cookbook/quickstart-chat-completions) to create an API key. Check billing and data retention for the project. Keep the key in a secret store and inject it as `MODEL_API_KEY` into the process. Never put it in a policy, command line, chat or repository.
2. Run `node tools/check-muse.mjs`. This explicitly makes a synthetic, potentially billable request when a key is present, even with campaign assistance off. Expect status `ok` and one match. A missing key causes zero requests. No browser or application is involved.
3. Under a newly authorized policy for this source digest, set `modelAnswers.enabled` to true and `modelAnswers.museMode` to `shadow`. Set the launch environment variable `MUSE_MODE` to `shadow` too. Missing or mismatched modes disable assistance. Existing authorizations remain bound to their original code and inputs.

## Evaluate before enabling review

In shadow mode, OpenClaw follows its usual answer path. Compare the reported topics against privately reviewed questions. Track matches, elapsed milliseconds, tokens and confirmed receipts separately. Compare similar roles with and without Muse. Include blocked forms. Speed and throughput gains require measurement.

When approved, change both modes to `review`. For eligible paraphrases Muse can select a topic with one matching approved answer. OpenClaw uses the local text and independently reviews relevance and support before use. This review is a model check. If all unresolved questions match, the controller skips the drafting call. A failed review leaves the field blocked. Unmatched questions and provider failures continue through the existing OpenClaw path, which has its own timeouts and data handling.

Only numbered questions reduced to a fixed career vocabulary and available topic names go to [Meta Chat Completions](https://dev.meta.ai/docs/protocols/chat-completions). Local checks exclude sensitive questions and strip employer words. No resume, answer text, field IDs, browser state or applicant facts enter that request. Each form allows up to eight questions in one batch, eight seconds per attempt, one retry on timeout, 429 or server error and fifteen seconds total. The provider has no tools, submission access or ledger access.

Set `MUSE_MODE=off` to stop answer requests and `MUSE_RANK_MODE=off` to stop ranking requests. This preserves local matching, delivery holds, daily limits and receipts. The synthetic check remains an explicit standalone command.

## Compare close job matches

Local scoring, employer checks and early form checks work with both Muse features off. Ranking requires separate opt-in. See the [adversarial evaluation and rollout plan](MUSE_EVALUATION.md).

1. For a new approved policy covering the updated code, set `modelAnswers.enabled` to true and `modelAnswers.museRankMode` to `shadow`. Set `MUSE_RANK_MODE=shadow` in the launch environment. Use the same `MODEL_API_KEY` mechanism as above. Check the approved budget first. A preflight can also incur a charge.
2. Check `museRanking` in the private report. By default the controller can send one batch of up to eight fragments at the first eligible comparison. It skips isolated ties with identical evidence. If the initial queue lacks comparable roles, a later research batch can use that request. The controller excludes attempted postings and never retries a spent request. Review status, attempts, elapsed time, token counts when available and proposed movement. Positions start at zero. Hash the exact posting URL with SHA-256 to link a decision privately. Shadow preserves the local order.
3. After a successful pilot, authorize `assist` in both settings. Core adds two points, peripheral subtracts two and skip leaves the score unchanged. Ties favor the original score. Each queue refresh checks eligibility again. Later arrivals can reuse validated classifications for identical sanitized evidence under the same version. Relative order is recalculated locally. The score cannot change eligibility, salary bucket, resume, answers, destination or delivery authority.
4. Disable ranking with `MUSE_RANK_MODE=off` on the next launch. Missing credentials, mismatched modes, invalid replies and provider failures preserve local ordering. A missing report section can mean too few candidates or insufficient time before authorization expires. See the [offline replay guide](OFFLINE_REPLAY.md) for the shared attempt cap and the opt-in for additional ranking requests.
