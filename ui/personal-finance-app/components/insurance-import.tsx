import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import type { PolicyQuote } from "personal-finance-contracts/planner-drafts";
import { useState } from "react";
import { approvedTerms, readPolicyTerms } from "../domain/quoteImport";

type ImportProps = Readonly<{
  apply: (terms: Partial<PolicyQuote>) => void;
  recurring: boolean;
}>;
function Review({
  text,
  recurring,
  apply,
}: ImportProps & Readonly<{ text: string }>) {
  const [checked, setChecked] = useState<string[]>([]);
  const review = readPolicyTerms(text);
  const fields = review.suggestions.filter(
    (v) => recurring || v.key === "premium" || v.key === "lump",
  );
  return (
    <>
      {text && !fields.length && (
        <p>No unambiguous supported fields found. Enter the terms manually.</p>
      )}
      {review.conflicts.length > 0 && (
        <p>
          Check conflicting or invalid values for {review.conflicts.join(", ")}.
        </p>
      )}
      {fields.map((v) => (
        <label key={v.key} className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={checked.includes(v.key)}
            onChange={(e) =>
              setChecked(
                e.target.checked
                  ? [...checked, v.key]
                  : checked.filter((k) => k !== v.key),
              )
            }
          />
          <span>
            {v.source} → {v.label} {v.value}
          </span>
        </label>
      ))}
      {fields.length > 0 && (
        <Button
          size="sm"
          disabled={!checked.length}
          onClick={() => {
            apply(approvedTerms(review, checked));
          }}
        >
          Apply reviewed terms
        </Button>
      )}
    </>
  );
}
function DocumentInput({
  text,
  replace,
  loading,
  busy,
  tell,
}: Readonly<{
  text: string;
  replace: (value: string) => void;
  loading: boolean;
  busy: (b: boolean) => void;
  tell: (s: string) => void;
}>) {
  return (
    <>
      <Input
        aria-label="Quote PDF"
        type="file"
        accept="application/pdf"
        disabled={loading}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          e.target.value = "";
          replace("");
          busy(true);
          try {
            const { documentText } = await import("../domain/documentText");
            replace(await documentText(file));
          } catch {
            tell(
              "Could not read a text layer. Paste the relevant lines instead.",
            );
          } finally {
            busy(false);
          }
        }}
      />
      <textarea
        className="w-full rounded border bg-background p-2"
        rows={3}
        aria-label="Paste policy terms"
        value={text}
        disabled={loading}
        onChange={(e) => replace(e.target.value)}
      />
    </>
  );
}
export function InsuranceImport({ apply, recurring }: ImportProps) {
  const [text, setText] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  function replace(value: string) {
    setText(value);
    setMessage("");
  }
  return (
    <details className="rounded-md border p-2 text-sm">
      <summary className="cursor-pointer font-medium">
        Read terms from a PDF or pasted quote
      </summary>
      <div className="space-y-2 pt-3">
        <p className="text-xs text-muted-foreground">
          Text stays in this tab. Check amounts against the original, including
          tax and offsets. Enter exclusions, dates and terms in weeks manually.
        </p>
        <DocumentInput
          text={text}
          replace={replace}
          loading={loading}
          busy={setLoading}
          tell={setMessage}
        />
        <Review
          key={text}
          text={text}
          recurring={recurring}
          apply={(terms) => {
            apply(terms);
            replace("");
            setMessage("Reviewed terms added to the draft.");
          }}
        />
        {(loading || message) && (
          <output>{loading ? "Reading PDF…" : message}</output>
        )}
      </div>
    </details>
  );
}
