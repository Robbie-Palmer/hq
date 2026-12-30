"use client";

import { CloudAlert, CloudOff } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";

const NoticeHost = createContext<HTMLDivElement | null | undefined>(undefined);
const RegisterHost = createContext<
  ((node: HTMLDivElement | null) => void) | null
>(null);

export function RecipeNotices({ children }: Readonly<{ children: ReactNode }>) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <RegisterHost.Provider value={setHost}>
      <NoticeHost.Provider value={host}>{children}</NoticeHost.Provider>
    </RegisterHost.Provider>
  );
}

export function RecipeSyncButton() {
  const register = useContext(RegisterHost);
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const element = details.current;
    if (!element) return;
    const close = () => {
      element.open = false;
    };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !element.contains(event.target))
        close();
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && element.open) {
        close();
        element.querySelector("summary")?.focus();
      }
    };
    const observer = new MutationObserver(() => {
      if (!element.querySelector("[data-sync-panel] > *")) close();
    });
    observer.observe(element, { childList: true, subtree: true });
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);
  return (
    <details
      ref={details}
      className="group invisible size-9 has-[div:not(:empty)]:visible"
    >
      <summary
        aria-label="Sync status"
        className="grid size-9 cursor-pointer list-none place-items-center rounded-full hover:bg-[var(--paper-warm)] [&::-webkit-details-marker]:hidden"
      >
        <CloudOff
          aria-hidden="true"
          className="size-5 group-has-[[role=alert]]:hidden"
        />
        <CloudAlert
          aria-hidden="true"
          className="hidden size-5 text-[var(--berry)] group-has-[[role=alert]]:block"
        />
      </summary>
      <div
        data-sync-panel=""
        ref={register}
        className="absolute top-full right-3 max-h-[50dvh] w-[min(22rem,calc(100vw-1.5rem))] space-y-3 overflow-y-auto rounded-xl border border-[var(--line-strong)] bg-[var(--paper)] p-4 text-sm text-[var(--ink-2)] shadow-md"
      />
    </details>
  );
}

export function RecipeNotice({ children }: Readonly<{ children: ReactNode }>) {
  const host = useContext(NoticeHost);
  if (host === undefined) return children;
  return host && createPortal(children, host);
}

export function useSyncWarning(message: string | null) {
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(
      () => toast.error(message, { id: "recipe-sync-warning" }),
      3000,
    );
    return () => clearTimeout(timer);
  }, [message]);
}
