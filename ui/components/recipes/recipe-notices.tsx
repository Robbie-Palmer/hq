"use client";

import { CloudAlert, CloudOff } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";

const NoticeHost = createContext<HTMLDivElement | null | undefined>(undefined);
const SyncDisclosure = createContext<ReturnType<
  typeof useSyncDisclosure
> | null>(null);

export function RecipeNotices({ children }: Readonly<{ children: ReactNode }>) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const disclosure = useSyncDisclosure(setHost);
  return (
    <SyncDisclosure.Provider value={disclosure}>
      <NoticeHost.Provider value={host}>{children}</NoticeHost.Provider>
    </SyncDisclosure.Provider>
  );
}

function useSyncDisclosure(register: (node: HTMLDivElement | null) => void) {
  const details = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const openSyncStatus = useCallback(() => {
    setOpen(true);
    details.current?.querySelector("button")?.focus();
  }, []);
  useEffect(() => {
    const element = details.current;
    if (!element || !open) return;
    const close = () => {
      setOpen(false);
    };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !element.contains(event.target))
        close();
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
        element.querySelector("button")?.focus();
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
  }, [open]);
  return useMemo(
    () => ({ details, open, setOpen, openSyncStatus, register }),
    [open, openSyncStatus, register],
  );
}

export function RecipeSyncButton() {
  const disclosure = useContext(SyncDisclosure);
  if (!disclosure) return null;
  const { details, open, setOpen, register } = disclosure;
  return (
    <div
      ref={details}
      className="group invisible size-9 has-[div:not(:empty)]:visible"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls="recipe-sync-panel"
        onClick={() => setOpen(!open)}
        aria-label="Sync status"
        className="grid size-9 cursor-pointer place-items-center rounded-full hover:bg-[var(--paper-warm)]"
      >
        <CloudOff
          aria-hidden="true"
          className="size-5 group-has-[[role=alert]]:hidden"
        />
        <CloudAlert
          aria-hidden="true"
          className="hidden size-5 text-[var(--berry)] group-has-[[role=alert]]:block"
        />
      </button>
      {/* Keep live status text available to screen readers when collapsed.
          Recovery controls only enter the tab order when expanded. */}
      <div
        id="recipe-sync-panel"
        data-sync-panel=""
        ref={register}
        className={
          open
            ? "absolute top-full right-3 max-h-[50dvh] w-[min(22rem,calc(100vw-1.5rem))] space-y-3 overflow-y-auto rounded-xl border border-[var(--line-strong)] bg-[var(--paper)] p-4 text-sm text-[var(--ink-2)] shadow-md"
            : "sr-only [&_button]:hidden"
        }
      />
    </div>
  );
}

export function RecipeNotice({ children }: Readonly<{ children: ReactNode }>) {
  const host = useContext(NoticeHost);
  if (host === undefined) return children;
  return host && createPortal(children, host);
}

export function useSyncWarning(message: string | null) {
  const openSyncStatus = useContext(SyncDisclosure)?.openSyncStatus;
  useEffect(() => {
    if (!message || !openSyncStatus) return;
    let toastId: ReturnType<typeof toast.error> | undefined;
    const timer = setTimeout(() => {
      toastId = toast.error(message, {
        id: "recipe-sync-warning",
        closeButton: true,
        classNames: { actionButton: "recipe-sync-toast-action" },
        action: {
          label: "Open Sync status",
          onClick: (event) => {
            // Let Sonner restore its previous focus before focusing the header.
            event.currentTarget.blur();
            openSyncStatus();
          },
        },
      });
    }, 3000);
    return () => {
      clearTimeout(timer);
      if (toastId !== undefined) toast.dismiss(toastId);
    };
  }, [message, openSyncStatus]);
}
