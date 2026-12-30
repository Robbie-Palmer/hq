import { Button } from "@hq/ui/button";
import { ArrowLeft, Loader2 } from "lucide-react";
import { RecipeNotice } from "@/components/recipes/recipe-notices";

export function RecipeLoading() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <Loader2 className="animate-spin text-[var(--terracotta)]" />
    </div>
  );
}

export function RecipeLoadError({
  title,
  message,
}: Readonly<{ title: string; message: string }>) {
  return (
    <div className="container mx-auto max-w-xl px-4 py-20 text-center">
      <h1 className="rt-display text-5xl">{title}</h1>
      <p className="rt-body mt-3 text-[var(--ink-2)]">{message}</p>
      <Button asChild variant="outline" className="mt-6 rounded-full">
        <a href="/recipes">
          <ArrowLeft /> Back to recipes
        </a>
      </Button>
    </div>
  );
}

export function RecipeQueryStatus({
  error,
  hasData,
  subject,
}: Readonly<{
  error: unknown;
  hasData: boolean;
  subject: string;
}>) {
  if (!error) return null;
  if (hasData) {
    return (
      <RecipeNotice>
        <output className="block">
          Couldn’t refresh {subject}. Showing saved data.
        </output>
      </RecipeNotice>
    );
  }
  return (
    <output className="rt-body container mx-auto my-4 block max-w-5xl rounded-lg border border-[var(--terracotta)]/30 bg-[var(--terracotta)]/5 px-4 py-3 text-sm text-[var(--ink-2)]">
      {subject.charAt(0).toUpperCase()}
      {subject.slice(1)} could not be loaded.
    </output>
  );
}
