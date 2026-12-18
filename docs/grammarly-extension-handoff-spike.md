# Grammarly extension handoff spike

Ticket: `writing-editor-09-grammarly-handoff`

Status: loopback extension route rejected after supervised product run

## Extension-first result

The repository review command runs in a terminal, so the Grammarly browser
extension cannot attach to its prompt. Grammarly's current integration guidance
does support a `textarea` or `contenteditable="true"` element wider than 150
pixels. The extension also needs a field at least 38 pixels high.

The spike adds a loopback review page with a large plain `textarea`. The author
starts the command, supervises each Grammarly choice in their normal browser,
and returns the result to the terminal. The command shows an exact unified diff
but never replaces the source file.

The supervised product run on 30 November 2026 rejected this route. After the
author logged in to the browser extension, Grammarly did not underline or
highlight issues in the loopback field. Selecting text exposed "Rewrite with
Grammarly", which opened an AI rewrite prompt rather than the normal inline
proofreading suggestions. The author then copied the same Markdown into a
Grammarly Coda document. That surface highlighted issues and offered the
expected suggestions.

The extension-first prototype therefore does not remove the manual round trip.
Do not treat the AI rewrite action as a substitute for the proofreading pass.
The local session was stopped without returning a draft, and the repository
source remained unchanged.

Run it from the repository root. The task executes in the package directory, so
repository paths start with `../../`:

```bash
mise //packages/writing-editor-domain:grammarly-handoff -- \
  --source ../../path/to/draft.md \
  --manual-baseline-seconds 180 \
  --receipt /tmp/grammarly-handoff-receipt.json
```

The baseline value is the time for the same author's existing manual Grammarly
pass over a comparable document. The receipt contains hashes, timestamps,
duration, the comparison, and the import outcome. It never contains either
version of the draft.

## Terms check

Reviewed on 24 October 2026:

* [Superhuman Acceptable Use Policy](https://www.grammarly.com/acceptable-use-policy),
  effective 29 October 2025
* [Superhuman Terms of Service](https://www.grammarly.com/terms), effective 29
  October 2025
* [Grammarly integration guidance](https://support.grammarly.com/hc/en-us/articles/10139846131213-How-do-I-integrate-Grammarly-with-my-website-or-application)

The acceptable-use policy requires publicly supported interfaces and forbids
scraping, access-control circumvention, unauthorized access, and attempts to
derive private systems. The terms also forbid reverse engineering and bypassing
technical limits.

The extension workflow uses Grammarly's documented browser product in a field
shape that its support page names. The local command does not drive
Grammarly's site, inspect its DOM, read its suggestions, intercept requests,
accept edits, solve authentication, or run unattended. Browser state and login
remain in the author's browser profile. On that narrow reading, the extension
workflow fits the published rules. The project should recheck the policies if
the implementation changes or Superhuman publishes new terms.

The spike does not implement the proposed Playwright handoff. The failed
extension trial demonstrates a workflow gap, but it does not authorize driving
Grammarly's own site. Any follow-up must retain the supervised, user-started
boundary and repeat the terms review before implementation.

## Failure and retention controls

The server binds to `127.0.0.1` on a random port and gives each run an
unguessable path. It rejects cross-origin submissions, sends `no-store`, and
keeps the draft only in process memory. The command closes the server when the
session ends.

The command never writes the returned draft to the source. Browser-open
failures and aborted sessions close the local server without changing the
source. After an invalid submission, the author can retry or abort. A returned
draft appears only in the terminal diff and is discarded when the command
exits.

Raw before-and-after capture is deliberately absent. A later capture option
must require explicit consent and write only to the private writing-evaluation
DVC data area. It must also add the classification, retention, and deletion
metadata described in
[`ml-pipelines/writing-editor-evaluation/README.md`](../ml-pipelines/writing-editor-evaluation/README.md).
The existing deletion workflow blocks adoption while a request is open and
requires an owner-approved remote garbage-collection window.

## Supervised-run evidence

The representative ADR contained headings, links, inline code, and prose. The
extension authenticated but did not provide its normal inline suggestions in
the loopback field. Grammarly's Coda surface did provide those suggestions
after a manual copy and paste. No draft returned through the prototype, so
there was no imported diff to apply or byte-stability claim to make.

The extension-first handoff is rejected. A quantitative comparison still needs
the duration of the successful Coda pass and a comparable existing manual pass.
Those numbers measure the retained manual workflow, not this rejected
prototype.
