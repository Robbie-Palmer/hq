# Grammarly Docs clipboard handoff

Ticket: `writing-editor-09-grammarly-handoff`

Status: local supervised workflow ready for product testing

## Why this route

The browser-extension spike failed during the supervised run on 30 November
2026. Grammarly authenticated in the loopback editor but did not show its normal
proofreading suggestions. The same draft did receive suggestions after the
author pasted it into a Grammarly Coda document.

The retained workflow uses that working surface. It copies the source to the
system clipboard, opens Grammarly Docs, waits for the author to complete the
review, reads the edited draft from the clipboard, and prints a diff. It does
not host an editor or depend on the browser extension.

## Run the handoff

From the repository root, run:

```bash
mise //packages/writing-editor-domain:grammarly-handoff -- \
  --source ../../path/to/draft.md \
  --grammarly-url 'https://coda.grammarly.com/d/your-review-document' \
  --manual-baseline-seconds 180 \
  --receipt /tmp/grammarly-handoff-receipt.json
```

The task runs in the package directory, so repository paths start with `../../`.
If `--grammarly-url` is omitted, the command opens
`https://app.grammarly.com/`.

The command places the exact source bytes on the clipboard before it opens the
browser. Paste the draft into Grammarly Docs and review every suggestion. When
the review is complete, copy the full edited draft, return to the terminal, and
press Enter.

The command prints an exact unified diff. It never writes the source file or a
copy of the edited draft. The optional receipt contains source hashes, timing,
the review surface, the transfer method, and the outcome. Apply wanted changes
separately after reviewing the diff.

## Import edited prose into MDX

Grammarly Docs can flatten frontmatter, links, code, JSX, and other MDX syntax.
A deterministic converter cannot tell that formatting loss from an intentional
rewrite. Use the repository's `$grammarly-mdx-roundtrip` skill when an agent
imports the edited text.

Give the agent the current source path and the complete text copied from
Grammarly. The skill treats the Grammarly wording as intentional, restores the
document structure from the current source, retains compatible local edits made
after the Grammarly copy, and validates the reconstructed file. Review its diff
before committing the result.

## Boundary

The author starts and supervises every run. The command opens the supplied
Grammarly URL but does not inspect the page, find elements, paste text, accept
suggestions, intercept requests, or read browser state. Grammarly credentials
remain in the author's normal browser profile.

The system clipboard briefly contains the source and then the edited draft.
The command does not clear the clipboard because doing so could erase a newer
value copied by the author or another application. Copy something non-sensitive
after the run if the draft should not remain there.

The command accepts only HTTPS URLs on `app.grammarly.com` and
`coda.grammarly.com`. A failed browser launch prints the target URL so the
author can open it manually on the next run with `--no-open`.

## Product test

The next run should use a representative document with headings, links, inline
code, and known prose errors. Record whether Grammarly shows its normal
proofreading suggestions, whether the clipboard round trip preserves unchanged
text, and how long the review takes against the existing manual baseline.

The extension trial remains documented in
[`grammarly-extension-handoff-spike.md`](grammarly-extension-handoff-spike.md).
