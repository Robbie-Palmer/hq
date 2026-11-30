# Writing editor domain

This package implements version 1 of the Agent-first Writing Editor record
contract. It gives rule and model producers runtime-validated records for
findings, local suggestions, grouped proposals, and review decisions.

A finding marks a source span that needs attention when the producer cannot
supply a safe replacement. This is the shape used by detection-only Vale
rules. Findings have stable IDs, source verification, categories, reasons, and
producer provenance. They do not have replacement text and cannot be applied
as edits. A later rewrite producer can use them as input when it creates a
suggestion and proposal.

The contract uses half-open UTF-8 byte spans. A producer must hash the exact
source bytes it inspected and copy the text covered by each span. Consumers
call `verifySuggestionSource` or `verifyProposalSource` before showing or
applying a record. A mismatch is a conflict. Consumers must not remap a stale
span without recording a separate migration. A migrated proposal stores the old
ID in `migratedFromProposalId`.

`createFinding`, `createSuggestion`, and `createProposal` calculate IDs from
canonical JSON and SHA-256. A finding ID covers the producer, source revision,
span, and category. A suggestion ID also covers its replacement. A proposal ID
covers its canonically ordered member IDs. Reasons, confidence, and detailed
provenance remain editable metadata and do not change record identity.

Canonical JSON recursively sorts object keys by UTF-16 code unit and preserves
array order. It uses JavaScript's JSON encoding for finite numbers, strings,
booleans, and null, then hashes the resulting UTF-8 bytes. Identity payloads do
not accept `undefined`, non-finite numbers, or objects with custom prototypes.
The tests contain fixed hashes so another language can verify its encoder.

Decisions embed the complete proposal. This keeps the ordered member IDs,
original suggestions, producer versions, and source revision beside the
accepted, rejected, or changed outcome. They also record when review started
and when the author chose the outcome.

## Repository review

Run a review with:

```sh
mise //packages/writing-editor-domain:review -- review.json
```

The manifest names the source file and revision and contains validated ADR 003
findings and proposals:

```json
{
  "sourcePath": "draft.md",
  "documentId": "draft.md",
  "revision": "git:abc123",
  "findings": [],
  "proposals": []
}
```

`sourcePath` is relative to the manifest. The command verifies the file hash,
UTF-8 byte spans, recorded source text, document ID, and revision before it
shows any record. Detection-only findings appear separately from actionable
proposals. Each proposal includes an exact unified diff.

The command appends each accepted, rejected, or changed outcome to
`<sourcePath>.decisions.jsonl`. Pass `--decisions <path>` to choose another
log. Quitting leaves the source untouched, and the next run skips proposals
already present in the log. After every proposal has a recorded outcome, the
command checks accepted edits for overlap and atomically writes the source.
It does not commit or publish the result.

### Source-first deterministic review

The repository command can run the deterministic producer itself, persist its
output, and then review the proposals against the addressed source:

```sh
mise //packages/writing-editor-domain:review -- \
  --source ../../path/to/document.mdx \
  --revision worktree:my-change \
  --records ../../path/to/evidence/records.json \
  --decisions ../../path/to/evidence/decisions.jsonl \
  --receipt ../../path/to/evidence/receipt.json \
  --config ../../.vale.ini \
  --measure-session
```

Every Unslop rule has an explicit safety classification. A finding identifies
a source span that needs human judgment but does not specify an edit. A
proposal includes an exact replacement that the reviewer can accept, reject,
or change. Only allowlisted replacements become proposals. The command writes
the decision before atomically replacing the source, then emits a receipt that
binds the records and decisions to the before and after content hashes.
`--measure-session` pauses after detection-only findings when there are no
proposals, then stores the full review interval in the receipt. Proposal prompts
already provide that review boundary. The command still never commits or
publishes changes.

## Context-bounded passage rewrites

`retrievePassageContext` selects the requested project, linked ADRs,
terminology nodes, and evidence signals from a knowledge-graph snapshot. Missing
links and stale or unassessed evidence become warnings. Retrieved material is
advisory; the record keeps fact checking and publication authority with the
author.

`createPassageRewrite` accepts the complete source plus one half-open UTF-8
passage span and a proposed replacement for that passage. It decomposes the
replacement into ordered ADR 003 suggestions under one proposal. The proposal
schema rejects edits outside the selected passage and verifies that its member
suggestions recreate the proposed passage byte for byte.

The repository reviewer prints the rewrite reason, evidence-gate decision,
context citations, warnings, authority boundary, and combined diff before it
asks for a decision. A reviewer-changed outcome replaces the selected passage,
not any surrounding text. The command still cannot commit or publish.

`evaluatePassageRewrites` records factual preservation, terminology
preservation, voice preservation, useful-edit yield, and review time. It also
keeps each failing case visible when aggregate rates look acceptable. A passage
producer is eligible for the default loop only when every declared gate passes;
`reject` and `gather-more-evidence` decisions keep it review-only.

## Supervised Grammarly extension handoff

The experimental extension baseline opens a tokenized page on `127.0.0.1` with
the source in a plain `textarea`:

```sh
mise //packages/writing-editor-domain:grammarly-handoff -- \
  --source ../../path/to/document.mdx \
  --manual-baseline-seconds 180 \
  --receipt /tmp/grammarly-handoff-receipt.json
```

The author reviews every suggestion in their normal browser, checks that the
extension is active, and returns the draft to the terminal. The command shows a
unified diff and asks for confirmation before an atomic write. It refuses the
write if the source changed during the browser session.

The loopback server uses no persistent storage and sends `Cache-Control:
no-store`. The optional receipt contains hashes and timing, not draft text. The
command does not automate the Grammarly website, inspect suggestions, or keep
browser credentials. See the
[spike record](../../docs/grammarly-extension-handoff-spike.md) for the terms
review and failure behavior.

The supervised run on 30 November 2026 rejected this route. Grammarly did not
show its normal inline proofreading suggestions in the loopback field, although
the same Markdown did receive suggestions after a manual copy into Grammarly's
Coda surface. Keep the command only as a reproducible spike. It is not the
recommended review workflow.
