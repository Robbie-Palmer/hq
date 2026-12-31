"use client";

import { Button } from "@hq/ui/button";
import { createAuthClient } from "better-auth/react";
import { LogInIcon, LogOutIcon } from "lucide-react";
import { useState } from "react";

const auth = createAuthClient({ basePath: "/api/finance/auth" });

async function signInWithGoogle() {
  const callbackURL = new URL(window.location.href);
  callbackURL.searchParams.delete("error");
  callbackURL.searchParams.delete("error_description");
  const result = await auth.signIn.social({
    provider: "google",
    callbackURL: callbackURL.href,
    errorCallbackURL: callbackURL.href,
  });
  if (result.error || !result.data?.url) throw new Error("Sign-in failed");
}

export function FinanceSessionActions({ demo }: Readonly<{ demo: boolean }>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(
    () =>
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).has("error"),
  );

  async function changeSession() {
    setPending(true);
    setError(false);
    try {
      if (demo) {
        await signInWithGoogle();
      } else {
        const result = await auth.signOut();
        if (result.error) throw new Error("Sign-out failed");
        window.location.reload();
      }
    } catch {
      setError(true);
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        type="button"
        className="min-h-11"
        variant={demo ? "default" : "outline"}
        disabled={pending}
        onClick={changeSession}
      >
        {demo ? (
          <LogInIcon aria-hidden="true" />
        ) : (
          <LogOutIcon aria-hidden="true" />
        )}
        {demo ? "Sign in" : "Sign out"}
      </Button>
      {error && (
        <p role="alert" className="max-w-56 text-sm text-destructive">
          {demo
            ? "Couldn’t sign in with Google. Try again with an approved account."
            : "Couldn’t sign out. Try again."}
        </p>
      )}
    </div>
  );
}
