"use client";

import { useEffect } from "react";

// A full refresh can discard local form drafts even when the save queue is idle.
// Each editor owns its listener so clearing one draft leaves the others protected.
export function useUnsavedChangesWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
}
