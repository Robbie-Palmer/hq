---
name: grammarly-mdx-roundtrip
description: Import prose edited in Grammarly Docs back into an existing Markdown or MDX source while restoring its structure and preserving newer local edits.
---

# Grammarly MDX round trip

Treat the author's Grammarly edits as the intended prose. Treat the current
source file as the authority for document structure. Grammarly Docs may flatten
frontmatter, headings, links, code, JSX, directives, and other MDX syntax.

## Reconstruct the document

Read the current source and the Grammarly result before editing. The Grammarly
copy may predate local changes, so merge it into the current file rather than
replacing the file wholesale.

- Match rewritten prose to its section by meaning and position.
- Restore frontmatter, heading levels, lists, links, images, code, JSX,
  expressions, footnotes, and directives from the current source.
- Preserve newer local changes that do not conflict with the Grammarly rewrite.
- Keep syntax delimiters and frontmatter quotes in the form required by the
  repository. Do not copy typographic quotes into YAML, code, or MDX syntax.
- Do not rewrite the author's edited prose merely to match the old source.

If a passage cannot be mapped without choosing between two plausible meanings,
leave the source unchanged at that point and ask the author which version they
want.

## Review the import

Inspect the diff section by section. It should contain the author's prose edits,
necessary syntax restoration, and any local changes deliberately retained from
the current source. It must not contain unrelated cleanup or a flattened copy of
the document.

Run the repository's prescribed Markdown, prose, content, or build checks
through its task runner. Keep the source unchanged until the diff is ready for
the author to review when the local workflow requires review before replacement.

Do not commit, push, or publish the reconstructed file unless the user asks for
that action separately.
